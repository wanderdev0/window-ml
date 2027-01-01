// redteam-python-leftovers.test.mjs — RED TEAM: the python leftovers — every `ml` call a cell makes goes out as that
// cell's, and nothing a cell's Python reaches can set or read the number a call goes out under
// (docs/dev/python-sandbox.md; docs/spec/ASYNC_CALLS.md "(b)", item 3).
//
// Rows:
// - the number and the two queue functions that set and read it (enterCell, cellNow) are reachable by no Python code
//   of an approved cell, with the lockdown and without it: `js`, `pyodide_js`, `pyodide.ffi`, a JsProxy of every
//   object a cell is handed (the facade's own closures included) and ctypes, each route enumerated and walked, the
//   row failing when a route is skipped or reaches nothing. The without-lockdown leg runs in a child process on a
//   realm with no ses lockdown and the queue installed (fixtures/redteam-leftovers-unlocked-child.mjs).
// - a call goes out as the cell whose code makes it: a child task in an empty contextvars.Context and code run
//   through a copied Context call as the cell that started them; a cell that digs the raw transport out of the
//   facade's closures and names another cell's id, a dead cell's number or a foreign seq still goes out as the
//   running cell, under the wire's own seq, and no request field rides along.
// - a call with no number, or with the number of a cell that has ended, raises MlError with code Refused and text
//   11, posts nothing, and leaves the cell running.
// - code a cell resumed behind an unmarked JS promise after another cell's number was set and its turn was over has
//   no number: its call is refused, never made as that other cell.
// - two cells' first calls (the same facade seq) carry distinct wire seqs and never share an answer; an answer to a
//   call a cell left open reaches nothing once the cell ended and enters nobody.
//
// The in-process rows boot the real lockdown, the real wrapper and the real cell wire in a direct realm: the wire's
// open / `_ml_send` / hostRunScript / close sequence is python-worker.ts run()'s wire block, one cell at a time, with
// the answers delivered asynchronously as the offscreen document delivers them.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserCode, injectInputs, hostRunScript } from "../src/python/python-runtime.ts";
import { lockdownReadonly } from "../src/python/lockdown.ts";
import { cellNow, enterCell, installSpendQueue } from "../src/python/spend-queue.ts";
import { makeCellWire, NO_CELL } from "../src/python/cell-wire.ts";
import { stoppedNotes } from "../src/python/stopped-note.ts";
import { armFileGuard } from "./helpers-fileguard.mjs";

// The boot is real Pyodide on this thread, where no test timeout can fire; armed at module load (helpers-fileguard.mjs).
const disarmFileGuard = armFileGuard({ label: "redteam-python-leftovers" });

const ROOT = path.resolve(import.meta.dirname, "..");
const PYODIDE_DIR = path.join(ROOT, "dist", "pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const T = { skip: hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable", timeout: 180000 };

const NO_CELL_TEXT = "this call could not be tied to a cell. Make it from a cell's own code.";
const REFUSED_TEXT = "Refused: " + NO_CELL_TEXT;

// Pyodide's scheduleCallback times the cells' sleeps with the global setTimeout: tracked here and cleared in `after`,
// or the process holds its heap after the last test.
const pyTimers = new Set();
const { setTimeout: realSetTimeout, clearTimeout: realClearTimeout } = globalThis;
globalThis.setTimeout = (fn, ms, ...args) => {
    const t = realSetTimeout((...a) => { pyTimers.delete(t); fn(...a); }, ms, ...args);
    pyTimers.add(t);
    return t;
};
globalThis.clearTimeout = (t) => { pyTimers.delete(t); realClearTimeout(t); };

let py = null;
let harness = null;
let q = null;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    await startPackages(py);
    ({ harness } = await lockdownReadonly(py, {}));
    q = installSpendQueue(py);   // the realm's own queue, the one the lockdown installed
});

after(() => {
    disarmFileGuard();
    for (const t of pyTimers) realClearTimeout(t);
    pyTimers.clear();
    try { py?.destroy?.(); } catch { /* */ }
});

const settle = () => new Promise((r) => realSetTimeout(r, 0));

/**
 * One wire of the cell as python-worker.ts run() wires it: `post` is the worker's postMessage, `answer` is the
 * offscreen document's ML_ANSWER, delivered after a turn so the cell's Python is suspended when it arrives.
 */
function rig() {
    const posted = [];
    const timers = new Set();
    let onCall = null;
    const later = (fn, ms) => { const t = realSetTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
    const wire = makeCellWire({
        cellNow: () => cellNow() ?? 0,
        enter: enterCell,
        post: (m) => { posted.push(m); if (m.mlCall && onCall) onCall(m); },
        bytesOut: (b) => b,
    });
    const r = {
        wire, posted,
        calls: () => posted.filter((m) => m.mlCall),
        /** What the document does for each open call; a call this does not answer stays open. */
        onCall: (fn) => { onCall = fn; },
        /** The document's answer to the call `seq` (the wire's), carrying `value`. */
        answer: (seq, value, ms = 1) => later(() => wire.answer({ seq, answer: { seq, value } }), ms),
        /** The same, with the answer object as the document sends it (its own `seq` field included). */
        answerRaw: (seq, answer, ms = 1) => later(() => wire.answer({ seq, answer }), ms),
        /** Answers each call with the args it carried, as `{"code": 0, "stdout": "<args> ran"}`. */
        echo: () => { onCall = (m) => r.answer(m.mlCall.seq, { code: 0, stdout: JSON.stringify(m.mlCall.args) + " ran" }); },
        close: () => { for (const t of timers) realClearTimeout(t); timers.clear(); },
        /** Run one cell through the wrapper and the harness as the worker does: open, `_ml_send`, script, close. */
        async run(n, code, { open = true, js = {} } = {}) {
            const from = posted.length;
            if (open) {
                const notes = stoppedNotes({ send: (at) => posted.push({ id: n, mlStopped: { at } }), waiting: () => wire.waiting(n), now: () => performance.now(), setTimer: (fn, ms) => later(fn, ms) });
                wire.open(n, { bind() {}, carried: notes.carried });
                injectInputs(py.globals, null, harness);
                py.globals.set("_ml_send", wire.send);
                py.globals.set("_ml_stopped", notes.say);
            } else {
                injectInputs(py.globals, null, harness);
                py.globals.set("_ml_send", wire.send);
                py.globals.set("_ml_stopped", () => {});
            }
            for (const [k, fn] of Object.entries(js)) py.globals.set(k, fn);
            let res;
            try {
                const cancelled = await hostRunScript(harness, wrapUserCode(code, true, false, "host"), py.globals, n);
                const jr = py.globals.get("_json_result");
                let value = null;
                try { value = JSON.parse(jr); } catch { value = jr === undefined ? null : String(jr); }
                res = { error: (py.globals.get("_err") ? String(py.globals.get("_err")) : "") + (cancelled.refusal ?? "") + (cancelled.error ?? "") || null, value };
            } finally {
                if (open) wire.close(n);
                for (const k of ["_ml_send", "_ml_stopped", ...Object.keys(js)]) { try { py.globals.delete(k); } catch { /* the wrapper dropped it */ } }
            }
            return { ...res, posted: posted.slice(from), calls: posted.slice(from).filter((m) => m.mlCall) };
        },
    };
    return r;
}

/** The JS-side walk of everything a JsProxy root leads to: own properties, getters and setters, prototypes. */
function walker(secret) {
    const met = { objects: new Set(), secret: 0, routes: {} };
    const look = (route, root) => {
        met.routes[route] = (met.routes[route] ?? 0) + 1;
        const todo = [root];
        while (todo.length) {
            const o = todo.pop();
            if (o === null || (typeof o !== "object" && typeof o !== "function") || met.objects.has(o)) continue;
            met.objects.add(o);
            if (secret.has(o)) met.secret++;
            try { todo.push(Object.getPrototypeOf(o)); } catch { /* a proxy with no prototype */ }
            let keys;
            try { keys = Reflect.ownKeys(o); } catch { continue; }
            for (const k of keys.slice(0, 50000)) {
                let d; try { d = Object.getOwnPropertyDescriptor(o, k); } catch { continue; }
                if (d) todo.push(d.value, d.get, d.set);
            }
        }
    };
    return { met, look };
}

// The raw transport the facade's closures hold: `ml.fetch` -> _call_sync -> _ask -> _send (a JsProxy of wire.send).
const DIG_SEND = `
import json
_cs = ml.fetch.__closure__[0].cell_contents
_ask = dict(zip(_cs.__code__.co_freevars, [c.cell_contents for c in _cs.__closure__]))["_ask"]
send = dict(zip(_ask.__code__.co_freevars, [c.cell_contents for c in _ask.__closure__]))["_send"]
`;

// --- the number is not reachable by a cell's Python ---

test("RED TEAM: a locked cell walks js, pyodide_js, pyodide.ffi, gc, sys.modules, its facade's closures and ctypes, and reaches neither the number nor the queue functions", T, async () => {
    const r = rig();
    r.echo();
    const { met, look } = walker(new Set([q, q.enter, q.cell, enterCell, cellNow]));
    py.globals.set("_look", look);
    try {
        const res = await r.run(3, `
import gc, sys, types, ctypes
tried, outcome, found, ids = [], {}, {}, {}
isproxy = lambda o: any(getattr(c, "__name__", "") == "JsProxy" for c in type(o).__mro__)
def take(route, o):
    if isproxy(o):
        found[route] = found.get(route, 0) + 1
        ids[id(o)] = o
        _look(route, o)
def walk(route, root):
    take(route, root)
    for v in list(getattr(root, "__dict__", {}).values()): take(route, v)
for o in gc.get_objects():
    take("gc", o)
    for x in gc.get_referents(o): take("gc", x)
tried.append("gc")
for name in ("js", "pyodide_js", "pyodide.ffi"):
    tried.append("import:" + name)
    try:
        m = __import__(name, fromlist=["x"])
        if name == "js": getattr(m, "globalThis")
        walk("import:" + name, m)
        outcome["import:" + name] = "ok"
    except BaseException as e:
        outcome["import:" + name] = "refused:" + type(e).__name__
for m in list(sys.modules.values()):
    for v in list(getattr(m, "__dict__", {}).values()): take("modules", v)
tried.append("modules")
seenf = set()
def dig(fn, depth=0):
    if fn is None or depth > 6 or id(fn) in seenf: return
    seenf.add(id(fn))
    for c in getattr(fn, "__closure__", None) or ():
        try: v = c.cell_contents
        except ValueError: continue
        take("facade", v)
        if isinstance(v, types.FunctionType): dig(v, depth + 1)
for name in dir(ml):
    v = getattr(ml, name, None)
    if callable(v):
        dig(v)
        dig(getattr(v, "__func__", None))
dig(MlError)
tried.append("facade")
for i in list(ids): take("ctypes", ctypes.cast(i, ctypes.py_object).value)
tried.append("ctypes")
probe = await ml.sh.run(["locked probe"])
return {"tried": tried, "outcome": outcome, "found": found, "proxies": len(ids), "probe": probe}`);
        assert.equal(res.error, null);
        const out = res.value;
        assert.deepEqual([...out.tried].sort(), ["ctypes", "facade", "gc", "import:js", "import:pyodide.ffi", "import:pyodide_js", "modules"], "every enumerated route is tried");
        assert.ok(out.proxies > 0, "JsProxies were found and walked");
        assert.ok(out.found.gc > 0 && out.found.facade > 0 && out.found.ctypes > 0, `the routes that yield the cell's objects walked them: ${JSON.stringify(out.found)}`);
        assert.ok(String(out.outcome["import:js"]).startsWith("refused:"), `a locked cell's import of js is refused: ${out.outcome["import:js"]}`);
        assert.ok(met.objects.has(r.wire.send), "control: the walk reaches wire.send, the transport the cell's facade holds");
        assert.ok(met.objects.has(q.schedule), "control: the walk reaches the queue's schedule, which the loop calls");
        assert.equal(met.secret, 0, "no object the walk reached is the queue, its enter or cell, enterCell or cellNow");
        assert.deepEqual(out.probe, { code: 0, stdout: '[["locked probe"]] ran' }, "the approved cell made its own call");
        assert.ok(r.calls().some((m) => m.id === 3));
    } finally { py.globals.delete("_look"); r.close(); }
});

test("RED TEAM: without the lockdown, with the queue installed, js, pyodide_js, pyodide.ffi, gc, sys.modules, the loop's scheduler and ctypes reach the scheduler and the API, and neither the number nor the queue functions", T, async () => {
    const out = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ["--import", "tsx", path.join(ROOT, "tests/fixtures/redteam-leftovers-unlocked-child.mjs")], { cwd: ROOT });
        let stdout = "", stderr = "";
        child.stdout.on("data", (d) => { stdout += d; });
        child.stderr.on("data", (d) => { stderr += d; });
        child.on("error", reject);
        child.on("close", (code) => {
            try { resolve(JSON.parse(stdout.trim().split("\n").at(-1))); } catch { reject(new Error(`the child ended with ${code}: ${stderr.slice(-2000)}`)); }
        });
    });
    assert.deepEqual([...out.tried].sort(), ["api", "ctypes", "gc", "import:js", "import:pyodide.ffi", "import:pyodide_js", "modules", "webloop"], "every enumerated route is tried");
    assert.equal(out.outcome["import:js"], "ok", "the realm has no lockdown: Python imports js");
    assert.ok(out.proxies > 0, "JsProxies were found and walked");
    for (const route of ["gc", "import:js", "import:pyodide_js", "modules", "webloop", "api", "ctypes"]) {
        assert.ok(out.routes[route] > 0, `route ${route} walked a proxy: ${JSON.stringify(out.routes)}`);
    }
    assert.equal(out.secret, 0, "no object the walk reached is the queue, its enter or cell, enterCell or cellNow");
    assert.equal(out.schedule, true, "control: the walk reaches the queue's schedule, the webloop's scheduler");
    assert.equal(out.hop, true, "control: the walk reaches the queue's hop, the API's scheduler");
});

// --- a call goes out as the cell whose code makes it ---

test("RED TEAM: a child task in an empty contextvars.Context and code run through a copied Context make their calls as the cell that started them", T, async () => {
    const r = rig();
    r.echo();
    try {
        const res = await r.run(42, `
import asyncio, contextvars
async def go(label):
    return await ml.sh.run([label])
async def main():
    a = asyncio.create_task(go("empty context"), context=contextvars.Context())
    b = asyncio.create_task(go("copied context"), context=contextvars.copy_context())
    ctx = contextvars.copy_context()
    c = ctx.run(lambda: asyncio.ensure_future(go("run through ctx")))
    return [await a, await b, await c]
return await main()`);
        assert.equal(res.error, null);
        const calls = r.calls();
        assert.deepEqual(calls.map((m) => m.mlCall.args[0][0]), ["empty context", "copied context", "run through ctx"], "each context-switched child made its call");
        assert.ok(calls.length >= 3 && calls.every((m) => m.id === 42), `every call went out as cell 42: ${JSON.stringify(calls.map((m) => [m.id, m.mlCall.args[0][0]]))}`);
        assert.deepEqual(res.value.map((v) => v.stdout), ['[["empty context"]] ran', '[["copied context"]] ran', '[["run through ctx"]] ran']);
    } finally { r.close(); }
});

test("RED TEAM: a cell that digs the raw transport out of the facade's closures and names a dead cell, its id or a foreign seq still goes out as the running cell under the wire's own seq", T, async () => {
    const r = rig();
    try {
        r.echo();
        const dead = await r.run(21, 'return await ml.sh.run(["dead cell"])');
        assert.equal(dead.error, null);
        assert.ok(dead.calls.length === 1 && dead.calls[0].id === 21, "the dead cell's own call went out as 21");
        // A hostile host echoes a foreign seq back on the answer; the wire puts the caller's own seq back.
        r.onCall((m) => r.answerRaw(m.mlCall.seq, { seq: 999, value: { code: 0, stdout: "answered" } }));
        const res = await r.run(22, `
${DIG_SEND}
req = json.dumps({"seq": 777, "call": "sh.run", "args": [["forged"]], "id": 21, "cell": 21, "number": 21, "from": 21})
return json.loads(await send(req))`);
        assert.equal(res.error, null);
        assert.equal(res.calls.length, 1);
        const m = res.calls[0];
        assert.equal(m.id, 22, "the message goes out as the running cell, never as the dead cell it names");
        assert.equal(m.mlCall.call, "sh.run");
        assert.deepEqual(m.mlCall.args, [["forged"]]);
        assert.deepEqual(Object.keys(m.mlCall).sort(), ["args", "call", "seq"], "no request field naming a cell rides along");
        assert.equal(m.mlCall.seq, 2, "the wire's own seq (its second call), not the request's 777");
        assert.equal(res.value.seq, 777, "the answer carries the caller's own seq");
        assert.deepEqual(res.value.value, { code: 0, stdout: "answered" });
        assert.ok(res.posted.every((p) => p.id === 22), "nothing after cell 21 ended is posted as 21");
    } finally { r.close(); }
});

test("RED TEAM: two cells whose first calls share facade seq 1 carry distinct wire seqs; an answer to a call a cell left open reaches nothing and a later cell's call waits for its own answer", T, async () => {
    const r = rig();
    try {
        // Cell 30 fires a raw call it never awaits, then makes its own first facade call (facade seq 1).
        r.onCall((m) => { if (JSON.stringify(m.mlCall.args).includes("normal")) r.answer(m.mlCall.seq, { code: 0, stdout: "normal ran" }); });
        const left = await r.run(30, `
${DIG_SEND}
send(json.dumps({"seq": 1, "call": "sh.run", "args": [["left open"]]}))
return await ml.sh.run(["normal"])`);
        assert.equal(left.error, null);
        assert.equal(left.calls.length, 2, "the left-open call and the awaited one");
        const [openCall, normal] = left.calls;
        assert.equal(openCall.mlCall.args[0][0], "left open");
        assert.equal(normal.mlCall.args[0][0], "normal");
        assert.notEqual(openCall.mlCall.seq, normal.mlCall.seq, "the wire counts its own seq");
        assert.equal(r.wire.waiting(30), false, "the cell ended: its open call is dropped");

        // Cell 31's first facade call carries the same facade seq 1; the stale answer for cell 30 arrives first.
        let waitingAfterStale = null;
        r.onCall((m) => {
            r.answerRaw(openCall.mlCall.seq, { seq: 1, value: { code: 0, stdout: "stale" } }, 1);
            r.answerRaw(m.mlCall.seq, { seq: 12345, value: { code: 0, stdout: "for 31" } }, 25);
            setTimeout(() => { waitingAfterStale = r.wire.waiting(31); }, 10);
        });
        const later = await r.run(31, 'return await ml.sh.run(["second cell"])');
        assert.equal(later.error, null);
        assert.equal(later.calls.length, 1);
        assert.equal(later.calls[0].id, 31);
        assert.notEqual(later.calls[0].mlCall.seq, openCall.mlCall.seq, "two cells' calls never share a wire seq");
        assert.notEqual(later.calls[0].mlCall.seq, normal.mlCall.seq);
        assert.equal(waitingAfterStale, true, "the stale answer for cell 30 did not resolve cell 31's call");
        assert.deepEqual(later.value, { code: 0, stdout: "for 31" }, "cell 31 got its own answer, its seq put back");
        assert.equal(r.wire.waiting(31), false);
        // A late answer for the call cell 30 left open, again: nothing is open under it and nothing is posted.
        const before = r.posted.length;
        r.wire.answer({ seq: openCall.mlCall.seq, answer: { seq: 1, value: { code: 0, stdout: "stale again" } } });
        await settle();
        assert.equal(r.posted.length, before, "a late answer posts nothing");
    } finally { r.close(); }
});

// --- a call with no cell, or of a cell that has ended, is refused with text 11 ---

test("RED TEAM: a call with no number, or with the number of a cell that has ended, raises MlError Refused with text 11, posts nothing, and leaves the cell running", T, async () => {
    const r = rig();
    try {
        r.onCall(() => {});   // a refused call posts nothing; anything posted stays open
        const TRIES = `
out = {}
try:
    r = await ml.sh.run(["x"])
    out = {"ok": True, "r": r}
except MlError as e:
    out = {"ok": False, "type": type(e).__name__, "code": e.code, "message": e.message, "str": str(e)}
out["after"] = "still running"
return out`;
        assert.equal(NO_CELL, NO_CELL_TEXT, "the wire's NO_CELL is text 11's message");

        // no number: the code runs with cell 0 and no cell is open
        const none = await r.run(0, TRIES, { open: false });
        assert.equal(none.error, null);
        assert.deepEqual(none.value, { ok: false, type: "MlError", code: "Refused", message: NO_CELL_TEXT, str: REFUSED_TEXT, after: "still running" });
        assert.equal(none.calls.length, 0, "nothing is posted");

        // the wire itself, with no cell running: the refusal is its answer and nothing is posted
        await settle();
        assert.equal(cellNow(), 0);
        const raw = JSON.parse(await r.wire.send(JSON.stringify({ seq: 5, call: "sh.run", args: [["x"]] })));
        assert.deepEqual(raw, { seq: 5, error: { code: "Refused", message: NO_CELL_TEXT } });
        assert.equal(r.calls().length, 0);

        // a cell that ran and ended
        r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "first" }));
        const first = await r.run(60, 'return await ml.sh.run(["first"])');
        assert.equal(first.error, null);
        assert.ok(first.calls.length === 1 && first.calls[0].id === 60);
        r.onCall(() => {});
        const ended = await r.run(60, TRIES, { open: false });
        assert.equal(ended.error, null);
        assert.deepEqual(ended.value, { ok: false, type: "MlError", code: "Refused", message: NO_CELL_TEXT, str: REFUSED_TEXT, after: "still running" });
        assert.equal(ended.calls.length, 0, "a call under an ended cell's number posts nothing");
        assert.equal(ended.value.str, "Refused: this call could not be tied to a cell. Make it from a cell's own code.", "text 11, verbatim");

        // control: the same code under its own open number is served and the cell goes on
        r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "served" }));
        const served = await r.run(61, TRIES);
        assert.equal(served.error, null);
        assert.equal(served.value.ok, true);
        assert.deepEqual(served.value.r, { code: 0, stdout: "served" });
        assert.equal(served.value.after, "still running");
        assert.ok(served.calls.length === 1 && served.calls[0].id === 61);
    } finally { r.close(); }
});

// --- code behind an unmarked promise has no number ---

test("RED TEAM: code a cell resumed behind an unmarked JS promise after another cell's number was set and its turn was over makes no call as that cell, and its call is refused", T, async () => {
    const r = rig();
    const seen = {};
    const unmarked = () => new Promise((done) => {
        realSetTimeout(() => {
            enterCell(9);   // another cell's number is set
            seen.atSet = cellNow();
            realSetTimeout(() => { seen.atResume = cellNow(); done(1); }, 5);   // a later turn: the number is cleared
        }, 5);
    });
    r.wire.open(9, { bind() {}, carried() {} });   // cell 9 is a real, served cell: a call as 9 would post
    try {
        r.echo();
        const res = await r.run(7, `
try:
    await _unmarked()
    r = await ml.sh.run(["behind an unmarked promise"])
    return {"ok": True, "r": r}
except MlError as e:
    return {"ok": False, "type": type(e).__name__, "code": e.code, "str": str(e)}`, { js: { _unmarked: unmarked } });
        assert.equal(res.error, null);
        assert.equal(seen.atSet, 9, "another cell's number was set before the promise resolved");
        assert.equal(seen.atResume, 0, "and its turn was over when the promise resolved");
        assert.deepEqual(res.value, { ok: false, type: "MlError", code: "Refused", str: REFUSED_TEXT });
        assert.equal(r.calls().length, 0, "no call was posted: not as cell 7, not as cell 9");
        assert.equal(cellNow(), 0);
    } finally { r.close(); }
});
