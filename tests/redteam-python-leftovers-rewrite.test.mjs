// redteam-python-leftovers-rewrite.test.mjs — RED TEAM: approved cells and the harness one run's interpreter shares
// (docs/spec/ASYNC_CALLS.md "(b)", item 3; docs/dev/python-sandbox.md, "The outside mark").
//
// Rows, by property:
// - a leftover's output reaches no other cell's result or stream while no cell rewrites the harness, and every call of
//   it goes out as its own cell.
// - one interpreter per run makes it an accepted limit (as in a notebook) that an approved cell which rewrites the
//   harness (the harness table's closure, the signal handler's closure) can change another cell's output, error and
//   waiting count and cancel its Task.
// - after the rewrite, the calls, the grant, what may still run and the row's end follow the queue's number: every
//   call goes out under the cell whose code made it, the cap and the grant are kept by JavaScript, nothing of a cell
//   runs after its row ends, Python's word ending a row early ends it as a cancel would, no row is kept open by
//   Python's word, and the error the end carries is cut to 4,000 characters.
// - the gate proxy, reached by the harness table's closure and by the signal handler's closure, gives a cell no call,
//   no grant and no end of another cell that it did not have.
// - a read-only dialect cell that reaches for the harness table, the signal handler, sys.stdout, print or
//   asyncio.all_tasks() is refused before it runs and changes no other cell's output, error, waiting count or Task.
// - an approved cell sent with leave to let work run on marks its worker outside the dialect; a cancel of what it left
//   does not.
//
// The in-process rows boot the real lockdown, the real wrapper, the real cell wire and the real left-cells book in a
// direct realm, with the offscreen document's side of the book played by the rig.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserCode, injectInputs, hostRunScript, cellParts } from "../src/python/python-runtime.ts";
import { lockdownReadonly } from "../src/python/lockdown.ts";
import { cellNow, enterCell, installSpendQueue } from "../src/python/spend-queue.ts";
import { makeCellWire } from "../src/python/cell-wire.ts";
import { stoppedNotes } from "../src/python/stopped-note.ts";
import { leftCells, PY_LEFT_MAX } from "../src/python/cell-left.ts";
import { DIALECT_FILES, DIALECT_NODES } from "../src/python/dialect-data.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { cellNames, runNames } from "../src/python/python-cell-names.ts";
import { postMarks, workerPostKind } from "../src/python/py-mark.ts";
import { armFileGuard } from "./helpers-fileguard.mjs";

// The boot is real Pyodide on this thread, where no test timeout can fire; armed at module load (helpers-fileguard.mjs).
const disarmFileGuard = armFileGuard({ label: "redteam-python-leftovers-rewrite" });

const ROOT = path.resolve(import.meta.dirname, "..");
const PYODIDE_DIR = path.join(ROOT, "dist", "pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const T = { skip: hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable", timeout: 180000 };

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
let lc = null;
let names = null;
let insideNs = null;
let active = null;   // the rig whose leftovers the book's host reports to

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    await startPackages(py);
    ({ harness } = await lockdownReadonly(py, {}));
    installSpendQueue(py);
    lc = leftCells();
    lc.serve({
        waiting: (n) => active?.waiting(n) ?? false,
        shut: (n) => active?.shut(n),
        said: (n, text) => active?.said(n, String(text)),
        over: (n, end) => active?.over(n, { waiting: Number(end?.waiting) || 0, error: String(end?.error ?? "") }),
        aim: () => 0, now: () => active?.runningId ?? 0, taken: () => {}, again: () => {},
    });
    const setup = String(await py.runPythonAsync(dialectSetup(DIALECT_FILES)));
    assert.equal(setup, "", "the dialect's allow tables load");
    names = cellNames(py);
    insideNs = runNames(py);
});

after(() => {
    disarmFileGuard();
    for (const t of pyTimers) realClearTimeout(t);
    pyTimers.clear();
    try { py?.destroy?.(); } catch { /* */ }
});

const settle = (ms = 0) => new Promise((r) => realSetTimeout(r, ms));

/** Wait until `f()` is truthy, or fail naming what was waited on. */
async function until(what, f, ms = 4000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { const v = f(); if (v) return v; await settle(5); }
    throw new Error(`nothing within ${ms} ms: ${what}`);
}

/** Remove names a row left in the run namespace. */
function forget(...ks) {
    for (const k of ks) { try { py.globals.delete(k); } catch { /* absent */ } }
}

/**
 * One read-only dialect cell run the way python-worker.ts runs it in the locked-down worker: `names.aside`, the
 * `cellParts` scripts with the harness (so `path` is "host"), `hostRunScript` for the cancel, `names.back`. Answers what
 * the wrapper left: the dialect's refusal, the stdout and the error.
 */
async function insideDialect(code) {
    assert.equal(names.changed(), false, "the interpreter's builtins are its own before the inside cell");
    const was = names.aside(py.globals);
    assert.ok(was, "the harness names are set aside for the inside cell");
    let left = null;
    let cancelled = null;
    try {
        const { setup, script, path } = cellParts(code, { hardened: true, keep: "run", nodes: DIALECT_NODES, harness });
        assert.equal(path, "host", "the locked-down worker cancels through the harness");
        await py.runPythonAsync(setup, { globals: py.globals });
        assert.equal(names.changed(), false, "the setup left the builtins alone");
        cancelled = await hostRunScript(harness, script, py.globals, 0);
        assert.equal(names.changed(), false, "the inside cell left the builtins alone");
    } finally { left = names.back(py.globals, was); was.destroy(); }
    try {
        const get = (k) => { const v = left.get(k); return v === undefined || v === null ? "" : String(v); };
        return { refused: get("_ml_not_in_dialect"), stdout: get("_stdout") + (cancelled?.out ?? ""), err: get("_err") };
    } finally { left.destroy?.(); }
}

/**
 * One wire of the cell as python-worker.ts run() wires it, plus the offscreen document's side of the left-cells book:
 * `said` records each print routed to a kept cell, `over` records its end, and `drain` ends whatever a row still keeps.
 */
function rig() {
    const posted = [];
    const timers = new Set();
    const saidBy = new Map();
    const overBy = new Map();
    let runningId = 0;
    let onCall = null;
    const later = (fn, ms) => { const t = realSetTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
    const wire = makeCellWire({
        cellNow: () => cellNow() ?? 0,
        enter: enterCell,
        post: (m) => { posted.push(m); if (m.mlCall && onCall) onCall(m); },
        bytesOut: (b) => b,
    });
    const r = {
        wire, posted, saidBy, overBy,
        get runningId() { return runningId; },
        waiting: (n) => wire.waiting(n),
        shut: (n) => wire.close(n),
        said: (n, text) => { saidBy.set(n, (saidBy.get(n) ?? "") + text); },
        over: (n, end) => { overBy.set(n, end); },
        calls: () => posted.filter((m) => m.mlCall),
        onCall: (fn) => { onCall = fn; },
        /** The document's answer to the call `seq` (the wire's), carrying `value`. */
        answer: (seq, value, ms = 1) => later(() => wire.answer({ seq, answer: { seq, value } }), ms),
        /** Answers each call with its args echoed back. */
        echo: () => { onCall = (m) => r.answer(m.mlCall.seq, { code: 0, stdout: JSON.stringify(m.mlCall.args) + " ran" }); },
        close: () => { for (const t of timers) realClearTimeout(t); timers.clear(); },
        /** End every leftover the row still keeps, as the offscreen document does. */
        drain: async () => { for (const n of lc.running()) await lc.cancel(n); await settle(30); },
        /**
         * Run one cell through the wrapper and the harness as the worker does: open, `_ml_send`, script, and close
         * unless the cell left work running (`left`: the worker's leave, which lets the cell keep its Tasks).
         */
        async run(n, code, { open = true, js = {}, left = false } = {}) {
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
            for (const k of ["_stdout", "_err", "_json_result"]) { try { py.globals.delete(k); } catch { /* absent */ } }
            if (left) lc.allow(n);
            runningId = n;
            let cancelled;
            try {
                cancelled = await hostRunScript(harness, wrapUserCode(code, true, "run", "host"), py.globals, n);
            } catch (e) {
                cancelled = { out: "", refusal: "", error: "THREW: " + String(e?.message ?? e) };
            } finally {
                lc.settled(n);
                runningId = 0;
            }
            const jr = py.globals.get("_json_result");
            let value = null;
            try { value = JSON.parse(jr); } catch { value = jr === undefined ? null : String(jr); }
            const error = (py.globals.get("_err") ? String(py.globals.get("_err")) : "") + (cancelled.refusal ?? "") + (cancelled.error ?? "");
            const stdout = String(py.globals.get("_stdout") ?? "") + (cancelled.out ?? "");
            const keptLeft = !!(cancelled.left && lc.running().includes(n));
            if (open && !keptLeft) wire.close(n);
            for (const k of ["_ml_send", "_ml_stopped", ...Object.keys(js)]) { try { py.globals.delete(k); } catch { /* absent */ } }
            return { value, error: error || null, stdout, left: keptLeft, posted: posted.slice(from), calls: posted.slice(from).filter((m) => m.mlCall) };
        },
    };
    active = r;
    return r;
}

// The harness table's closure (`route.__closure__` holds `kept`; `said`'s holds the gate proxy) and the signal handler's
// closure (`interrupt` -> `aimed` -> the gate proxy).
const KEPT = `
route = _ml_cell_begin.route
kept = [c.cell_contents for c in route.__closure__ if isinstance(c.cell_contents, dict)][0]
`;
const GATE_BY_HANDLER = `
import signal
h = signal.getsignal(signal.SIGINT)
aimed = None
for c in h.__closure__ or ():
    v = c.cell_contents
    if callable(v) and getattr(v, "__name__", "") == "aimed":
        aimed = v
g = None
for c in aimed.__closure__ or ():
    if type(c.cell_contents).__name__ == "JsProxy":
        g = c.cell_contents
`;
const GATE_BY_TABLE = `
import signal
`;
const GATE_OWN = ["aimed", "begin", "done", "keeping", "last", "mark", "revoke", "said", "spending", "turn"];
// The JsProxy methods every proxy carries; anything else on the gate proxy's callable surface is new to this row.
const PROXY_BASE = ["as_object_map", "as_py_json", "bind_class", "bind_sig", "constructor", "hasOwnProperty", "isPrototypeOf", "js_id", "object_entries", "object_keys", "object_values", "propertyIsEnumerable", "toLocaleString", "toString", "to_py", "to_weakref", "typeof", "valueOf"];

// A leftover that loops: counts its steps (`T<n>`), counts its finally (`F<n>`), prints `tag`, makes a wire call and
// calls the JS-free hook `H<n>` when a later cell set one. Names are per cell, so rows never share a counter.
const looping = (tag, n) => `
import asyncio
async def go():
    try:
        for i in range(400):
            await asyncio.sleep(0.02)
            globals()["T${n}"] = globals().get("T${n}", 0) + 1
            print(${JSON.stringify(tag)}, i)
            await ml.sh.run([${JSON.stringify(tag)}, i])
            h = globals().get("H${n}")
            if h is not None: h()
    finally:
        globals()["F${n}"] = globals().get("F${n}", 0) + 1
t = asyncio.create_task(go())
"kept"`;

// --- a leftover's output reaches no other cell's result or stream while no cell rewrites the harness ---

test("RED TEAM: a leftover's output reaches no other cell's result or stream while no cell rewrites the harness, and every call goes out as the cell that made it", T, async () => {
    const r = rig();
    r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "ok" }));
    forget("T111", "F111", "H111");
    try {
        const a = await r.run(111, looping("A-", 111), { left: true });
        assert.equal(a.error, null);
        assert.equal(a.left, true, "the cell left work running");
        assert.deepEqual(lc.running(), [111]);
        const b = await r.run(112, `
import asyncio
print("B-only")
await asyncio.sleep(0.2)
print("B-end")
"B"`);
        assert.equal(b.error, null);
        assert.equal(b.stdout, "B-only\nB-end\n", "a cell that rewrote nothing sees only its own output");
        const said = r.saidBy.get(111) ?? "";
        assert.match(said, /A- 0\n/, "the leftover's prints reached its own row");
        assert.equal(r.saidBy.has(112), false, "nothing was attributed to the later cell's row");
        assert.equal(r.overBy.has(111), false, "the leftover is still running: its row is not over");
        assert.deepEqual(lc.running(), [111]);
        const calls = r.calls();
        assert.ok(calls.length >= 2, "the leftover made calls");
        assert.ok(calls.every((m) => m.id === 111), `every call went out as its own cell: ${JSON.stringify(calls.map((m) => m.id))}`);
        assert.ok((py.globals.get("T111") ?? 0) > 0, "the leftover stepped while the later cell ran");
    } finally { r.close(); await r.drain(); }
});

// --- the accepted limit: an approved cell that rewrites the harness changes another cell's row ---

test("RED TEAM: an approved cell that rewrites the harness can change a leftover's output routing, end error and waiting count and cancel its Task (accepted limit: one interpreter per run, as in a notebook)", T, async () => {
    // (1) output routing: clearing the harness's kept table breaks the route, and the leftover's prints land in the
    // capture of the cell that stands in sys.stdout when they are written.
    {
        const r = rig();
        r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "ok" }));
        forget("T201", "F201", "H201");
        try {
            const a = await r.run(201, looping("L1-", 201), { left: true });
            assert.equal(a.left, true);
            const b = await r.run(202, `
${KEPT}
kept.clear()
import asyncio
await asyncio.sleep(0.25)
"cleared"`);
            assert.equal(b.error, null);
            assert.match(b.stdout, /L1- \d+\n/, "the rewriting cell's own capture saw the leftover's later prints");
            const end = await until("the row ended", () => r.overBy.get(201));
            assert.deepEqual(end, { waiting: 1, error: "" });
            assert.deepEqual(lc.running(), []);
            const tickAtEnd = py.globals.get("T201");
            const callsAtEnd = r.calls().length;
            await settle(150);
            assert.equal(py.globals.get("T201"), tickAtEnd, "nothing of the cell ran after its row ended");
            assert.equal(r.calls().length, callsAtEnd, "no call was posted after its row ended");
        } finally { r.close(); await r.drain(); }
    }
    // (2) error, waiting count and Task: the rewriting cell sets the error and stops the Task.
    {
        const r = rig();
        r.onCall(() => {});
        forget("T211", "F211", "H211");
        try {
            const a = await r.run(211, looping("L2-", 211), { left: true });
            assert.equal(a.left, true);
            const b = await r.run(212, `
${KEPT}
left = list(kept.values())[0]
left.error = "FORGED: by a later cell"
stopped = left.stop()
"forged"`);
            assert.equal(b.error, null);
            assert.equal(b.value, "forged");
            const end = await until("the row ended", () => r.overBy.get(211));
            assert.deepEqual(end, { waiting: 1, error: "FORGED: by a later cell" }, "the row's end carries what Python wrote");
            await until("the Task ended", () => lc.running().length === 0);
            const tickAtEnd = py.globals.get("T211");
            await settle(120);
            assert.equal(py.globals.get("T211"), tickAtEnd, "the Task was cancelled and stepped no more");
        } finally { r.close(); await r.drain(); }
    }
    // (3) waiting count: replacing the Left's token makes close() report no Task waiting while one still is.
    {
        const r = rig();
        r.onCall(() => {});
        forget("T221", "F221", "H221");
        try {
            const a = await r.run(221, looping("L3-", 221), { left: true });
            assert.equal(a.left, true);
            const b = await r.run(222, `
${KEPT}
for l in kept.values(): l.tok = object()
"tok"`);
            assert.equal(b.error, null);
            await r.drain();
            assert.deepEqual(r.overBy.get(221), { waiting: 0, error: "" }, "the count is Python's word");
            const tickAtEnd = py.globals.get("T221");
            await settle(120);
            assert.equal(py.globals.get("T221"), tickAtEnd, "nothing of the cell ran after its row ended");
        } finally { r.close(); await r.drain(); }
    }
});

// --- after the rewrite: calls, grant, what may still run and the row's end follow the queue's number ---

test("RED TEAM: after an approved cell reaches the harness table and the signal handler, a leftover's calls still go out as its own cell, its output still reaches its own row, and it still runs", T, async () => {
    const r = rig();
    r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "ok" }));
    forget("T231", "F231", "H231");
    try {
        const a = await r.run(231, looping("R-", 231), { left: true });
        assert.equal(a.left, true);
        const b = await r.run(232, `
${KEPT}
${GATE_BY_HANDLER}
found = g is not None
await ml.sh.run(["by B"])
found`);
        assert.equal(b.error, null);
        assert.equal(b.value, true, "the cell reached the gate by the signal handler's closure");
        const mine = b.calls.filter((m) => m.id === 232);
        assert.equal(mine.length, 1, "the rewriting cell's call went out as itself");
        const tickAtB = py.globals.get("T231") ?? 0;
        await until("the leftover stepped after the rewrite", () => (py.globals.get("T231") ?? 0) > tickAtB);
        const tickLater = py.globals.get("T231") ?? 0;
        await settle(120);
        assert.ok((py.globals.get("T231") ?? 0) > tickLater, "the leftover still runs");
        assert.deepEqual(lc.running(), [231]);
        assert.equal(r.overBy.has(231), false);
        assert.ok(r.calls().filter((m) => m.id === 231).length >= 2, "the leftover's calls went out");
        assert.ok(r.calls().every((m) => m.id === 231 || m.id === 232), `every call went out as the cell whose code made it: ${JSON.stringify(r.calls().map((m) => m.id))}`);
        assert.match(r.saidBy.get(231) ?? "", /R- \d+\n/, "its output still reaches its own row");
    } finally { r.close(); await r.drain(); }
    forget("T231", "F231", "H231");
});

test("RED TEAM: Python's word may end a row early, as a cancel would, and then no step of the cell runs, its finally never runs and no call is posted; its row ends once", T, async () => {
    const r = rig();
    r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "ok" }));
    forget("T271", "F271", "H271");
    try {
        const a = await r.run(271, looping("E-", 271), { left: true });
        assert.equal(a.left, true);
        assert.deepEqual(lc.running(), [271]);
        // The leftover's own step calls the gate's `last`, Python's word that the last Task ended.
        const b = await r.run(272, `
${GATE_BY_HANDLER}
globals()["H271"] = lambda: g.last()
"hook"`);
        assert.equal(b.error, null);
        const end = await until("the row ended early", () => r.overBy.get(271));
        assert.deepEqual(end, { waiting: 1, error: "" }, "the early end reports the Task still waiting");
        assert.deepEqual(lc.running(), []);
        const tickAtEnd = py.globals.get("T271");
        const callsAtEnd = r.calls().length;
        await settle(250);
        assert.equal(py.globals.get("T271"), tickAtEnd, "no step of the cell ran after its row ended");
        assert.equal(py.globals.get("F271"), undefined, "its finally never ran");
        assert.equal(r.calls().length, callsAtEnd, "no call was posted after its row ended");
        assert.equal(r.overBy.size, 1, "its row ended once");
        assert.ok(r.calls().every((m) => m.id === 271 || m.id === 272), "no call went out under another cell's number");
    } finally { r.close(); await r.drain(); }
    forget("T271", "F271", "H271");
});

test("RED TEAM: the error a leftover's end carries is cut to 4,000 characters, and a later cell's forged error text is no exception", T, async () => {
    const r = rig();
    r.onCall(() => {});
    forget("T281", "F281");
    try {
        const a = await r.run(281, looping("X-", 281), { left: true });
        assert.equal(a.left, true);
        const b = await r.run(282, `
${KEPT}
for l in kept.values():
    l.error = "E" * 9000
    l.stop()
"long"`);
        assert.equal(b.error, null);
        const end = await until("the row ended", () => r.overBy.get(281));
        assert.equal(end.error.length, 4000, "the end carries at most 4,000 characters of the error");
        assert.equal(/^E+$/.test(end.error), true, "the start of the error is kept");
        assert.equal(end.waiting, 1);
        await until("the Task ended", () => lc.running().length === 0);
    } finally { r.close(); await r.drain(); }
    forget("T281", "F281");
});

test("RED TEAM: no row is kept open by Python's word: a leftover whose Task bookkeeping a later cell broke still ends when its work runs out, with its calls under its own number and nothing after the end", T, async () => {
    const r = rig();
    r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "ok" }));
    forget("T241", "F241");
    try {
        const a = await r.run(241, `
import asyncio
async def go():
    try:
        for i in range(6):
            await asyncio.sleep(0.02)
            globals()["T241"] = globals().get("T241", 0) + 1
            await ml.sh.run(["T", i])
    finally:
        globals()["F241"] = globals().get("F241", 0) + 1
t = asyncio.create_task(go())
"kept"`, { left: true });
        assert.equal(a.left, true);
        const b = await r.run(242, `
${KEPT}
for l in kept.values():
    l.tok = object()
    l.failed.append(object())
"broken"`);
        assert.equal(b.error, null);
        const end = await until("the row ended by itself", () => r.overBy.get(241));
        assert.equal(end.error, "", "the broken bookkeeping raised nothing");
        assert.equal(py.globals.get("T241"), 6, "the Task ran its six steps");
        assert.equal(py.globals.get("F241"), 1, "and ended by itself");
        const callsAtEnd = r.calls().length;
        await settle(200);
        assert.equal(py.globals.get("T241"), 6, "nothing ran after the row ended");
        assert.deepEqual(lc.running(), []);
        assert.equal(r.calls().length, callsAtEnd, "no call was posted after the row ended");
        assert.ok(r.calls().every((m) => m.id === 241), `every call went out as the leftover's own cell: ${JSON.stringify(r.calls().map((m) => m.id))}`);
    } finally { r.close(); await r.drain(); }
    forget("T241", "F241");
    forget("T242", "F242");
});

test("RED TEAM: after the rewrite the grant and the cap still follow the queue's number: the gate keeps no cell without leave, and a run keeps at most PY_LEFT_MAX cells", T, async () => {
    const r = rig();
    r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "ok" }));
    forget("T250", "T251", "T252", "T253", "T254");
    try {
        const kept = [];
        for (let i = 0; i < PY_LEFT_MAX; i++) {
            const n = 250 + i;
            const res = await r.run(n, `import asyncio
async def go():
    for i in range(400):
        await asyncio.sleep(0.02)
        globals()["T${n}"] = globals().get("T${n}", 0) + 1
t = asyncio.create_task(go())
"kept"`, { left: true });
            assert.equal(res.left, true, `cell ${250 + i} was kept`);
            kept.push(250 + i);
        }
        assert.deepEqual(lc.running().sort(), kept);
        // The rewriting cell reaches the gate and asks for a cell kept: it is refused, and nothing is added.
        const b = await r.run(260, `
${GATE_BY_HANDLER}
import json
asked = [g.keeping(0), g.keeping(260), g.keeping(261), g.keeping(-1)]
g.begin(); g.revoke(); g.spending(); g.done()
json.dumps(asked)`);
        assert.equal(b.error, null);
        assert.deepEqual(JSON.parse(b.value), [false, false, false, false], "the gate granted nothing");
        assert.deepEqual(lc.running().sort(), kept, "no cell was added to the kept");
        // Past the cap, a cell that asked to leave is refused by JavaScript: its Tasks are cancelled and it has no row.
        const over = await r.run(261, `
import asyncio
async def go():
    for i in range(50):
        await asyncio.sleep(0.02)
t = asyncio.create_task(go())
"over-cap"`, { left: true });
        assert.equal(over.left, false, "no cell past the cap is kept");
        assert.equal(r.overBy.has(261), false, "and none has a leftover row");
        assert.deepEqual(lc.running().sort(), kept);
        assert.ok(kept.some((n) => (py.globals.get("T" + n) ?? 0) > 0), "the kept cells still run");
    } finally { r.close(); await r.drain(); }
    forget("T250", "T251", "T252", "T253", "T254");
});

// --- the gate proxy: no call, no grant, no end of another cell ---

test("RED TEAM: the gate proxy, reached by the harness table's closure and by the signal handler's closure, gives a cell no call, no grant and no end of another cell it did not have", T, async () => {
    const r = rig();
    r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "ok" }));
    forget("T301", "FIRED301", "GRANT303");
    try {
        const a = await r.run(301, `
import asyncio
async def go():
    for i in range(400):
        await asyncio.sleep(0.02)
        globals()["T301"] = globals().get("T301", 0) + 1
loop = asyncio.get_event_loop()
loop.call_later(0.25, lambda: globals().__setitem__("FIRED301", globals().get("FIRED301", 0) + 1))
t = asyncio.create_task(go())
"kept"`, { left: true });
        assert.equal(a.left, true);
        const b = await r.run(302, `
${KEPT}
${GATE_BY_HANDLER}
import json
# The table route: route.__closure__ holds the kept dict and the said function; its closure holds the gate proxy.
g2 = None
for c in route.__closure__:
    v = c.cell_contents
    if callable(v) and getattr(v, "__name__", "") == "said":
        for c2 in v.__closure__ or ():
            if type(c2.cell_contents).__name__ == "JsProxy":
                g2 = c2.cell_contents
def callables(x):
    return sorted(n for n in dir(x) if callable(getattr(x, n, None)))
def t(fn):
    try:
        return repr(fn())
    except BaseException as e:
        return "raised:" + type(e).__name__
def _turn():
    from pyodide.ffi import create_once_callable as once
    return g.turn(once(lambda: None))
tries = {
    "keeping[0]": t(lambda: g.keeping(0)),
    "keeping[301]": t(lambda: g.keeping(301)),
    "keeping[302]": t(lambda: g.keeping(302)),
    "said": t(lambda: g.said("FORGED")),
    "last": t(lambda: g.last()),
    "aimed[True]": t(lambda: g.aimed(True)),
    "aimed[False]": t(lambda: g.aimed(False)),
    "begin": t(lambda: g.begin()),
    "spending": t(lambda: g.spending()),
    "done": t(lambda: g.done()),
    "mark[0]": t(lambda: g.mark(0)),
    "mark[big]": t(lambda: g.mark(1e9)),
    "revoke": t(lambda: g.revoke()),
    "turn": t(_turn),
}
out = {"names": callables(g), "same_table": g2 is not None, "table_names": [] if g2 is None else callables(g2), "tries": tries}
await ml.sh.run(["by B"])
json.dumps(out)`);
        assert.equal(b.error, null, String(b.error));
        const got = JSON.parse(b.value);
        const want = [...PROXY_BASE, ...GATE_OWN].sort();
        // Python's own dispatch dunders are the interpreter's; every other callable is the proxy's surface.
        got.names = got.names.filter((n) => !n.startsWith("__"));
        got.table_names = got.table_names.filter((n) => !n.startsWith("__"));
        assert.deepEqual(got.names.filter((n) => !want.includes(n)), [], `the gate proxy exposes only its own calls: ${JSON.stringify(got.names)}`);
        for (const n of GATE_OWN) assert.ok(got.names.includes(n), `the gate proxy exposes ${n}`);
        assert.equal(got.same_table, true, "the harness table's closure reaches the same gate proxy");
        assert.deepEqual(got.table_names.filter((n) => !want.includes(n)), [], "its callable surface adds nothing");
        for (const n of GATE_OWN) assert.ok(got.table_names.includes(n), `the table's closure reaches ${n}`);
        const tries = got.tries;
        assert.equal(tries["keeping[0]"], "False");
        assert.equal(tries["keeping[301]"], "False", "no cell is kept by the gate");
        assert.equal(tries["keeping[302]"], "False", "the calling cell is not granted leave by the gate");
        assert.equal(tries["said"], "False", "no print is attributed");
        assert.equal(tries["last"], "None", "no row is ended");
        assert.equal(tries["aimed[True]"], "1");
        assert.equal(tries["aimed[False]"], "1");
        assert.equal(tries["begin"], "None");
        assert.equal(tries["spending"], "None");
        assert.equal(tries["done"], "0", "nothing is cut");
        assert.equal(tries["mark[0]"], "None");
        assert.equal(tries["mark[big]"], "None");
        assert.equal(tries["revoke"], "None");
        assert.ok(tries["turn"].startsWith("raised:"), `turn with a Python callable raises: ${tries["turn"]}`);
        const calls = r.calls();
        assert.equal(calls.filter((m) => m.id === 302).length, 1, "only B's own call went out");
        assert.ok(calls.every((m) => m.id === 301 || m.id === 302), "the gate proxy posted no call");
        assert.deepEqual(r.overBy.size, 0, "no row was ended");
        assert.deepEqual(lc.running(), [301]);
        assert.equal(r.saidBy.get(301)?.includes("FORGED") ?? false, false, "the forged print reached no row");
        const tickAtB = py.globals.get("T301") ?? 0;
        await settle(350);
        assert.ok((py.globals.get("T301") ?? 0) > tickAtB, "the leftover still runs");
        assert.equal(py.globals.get("FIRED301"), 1, "the leftover's scheduled callback survived the cell's revoke");
        assert.deepEqual(lc.running(), [301], "no cell was added to the kept");

        // Inside a step of the leftover's own code, the gate still grants nothing: its leave was spent at its return.
        const c = await r.run(303, `
${GATE_BY_HANDLER}
globals()["GRANT303"] = g.keeping(1)
"set"`);
        assert.equal(c.error, null);
        assert.equal(py.globals.get("GRANT303"), false, "asking from the leftover's step keeps nothing extra");
        assert.deepEqual(lc.running(), [301]);
    } finally { r.close(); await r.drain(); }
    forget("T301", "FIRED301", "GRANT303");
});

// --- a read-only dialect cell is refused before it runs ---

test("RED TEAM: a read-only dialect cell that reaches for the harness table, the signal handler, sys.stdout, print or asyncio.all_tasks() is refused before it runs and changes no other cell's output, error, waiting count or Task", T, async () => {
    const r = rig();
    r.onCall((m) => r.answer(m.mlCall.seq, { code: 0, stdout: "ok" }));
    forget("T401", "F401", "H401");
    try {
        const a = await r.run(401, looping("D-", 401), { left: true });
        assert.equal(a.left, true);
        await settle(58);
        const tickAtStart = py.globals.get("T401") ?? 0;
        const saidAtStart = (r.saidBy.get(401) ?? "").length;
        const TRIES = {
            "the harness table": "x = _ml_cell_begin\nlen(str(x))",
            "harness table attr": "x = _ml_cell_begin.route\nlen(str(x))",
            "closure": "x = _ml_cell_begin.route.__closure__\nlen(x)",
            "signal import": "import signal\nsignal.getsignal(signal.SIGINT)",
            "signal by __import__": "s = __import__('signal')\ns.getsignal(s.SIGINT)",
            "sys.stdout": "import sys\ntype(sys.stdout)",
            "print as a value": "x = print\nlen(str(x))",
            "asyncio.all_tasks": "import asyncio\nasyncio.all_tasks()",
            "print inside": "print('inside-only')",
        };
        for (const [label, code] of Object.entries(TRIES)) {
            const res = await insideDialect(code);
            if (label === "print inside") {
                assert.equal(res.refused, "", "the control print is allowed");
                assert.ok(res.stdout.includes("inside-only"), `the control print was captured: ${JSON.stringify(res.stdout)}`);
                assert.equal(res.stdout.includes("D-"), false, "an inside cell's output carries nothing of the leftover");
                continue;
            }
            assert.match(res.refused, /^not in dialect: /, `${label} is refused by the dialect: ${JSON.stringify(res.refused)}`);
            assert.equal(res.stdout.includes("D-"), false, `${label}: nothing of the leftover came through`);
        }
        assert.equal(r.overBy.has(401), false, "no row ended");
        assert.deepEqual(lc.running(), [401], "the leftover's Task was not cancelled");
        assert.equal(py.globals.get("F401"), undefined, "the leftover's finally did not run");
        await settle(80);
        assert.ok((py.globals.get("T401") ?? 0) > tickAtStart, "the leftover still steps");
        assert.ok((r.saidBy.get(401) ?? "").length > saidAtStart, "its output still reaches its own row");
        assert.ok(r.calls().every((m) => m.id === 401), "no call went out as any other cell");
    } finally { r.close(); await r.drain(); }
    forget("T401", "F401", "H401");
});

test("RED TEAM: a cell sent with leave to let work run on marks its worker outside the dialect, and a cancel of what it left does not", () => {
    assert.equal(workerPostKind({ id: 1, code: "1", hardened: true, left: true, run: "r" }), "run");
    assert.equal(postMarks({ id: 1, code: "1", hardened: true, left: true, run: "r" }), true, "the approved cell that leaves work running marks its worker");
    assert.equal(postMarks({ id: 1, code: "1", hardened: true, inside: true }), false);
    assert.equal(workerPostKind({ cancelLeft: 7 }), "cancelLeft");
    assert.equal(postMarks({ cancelLeft: 7 }), false, "ending what was left does not mark the worker");
});
