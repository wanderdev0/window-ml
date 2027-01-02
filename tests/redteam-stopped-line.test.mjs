// redteam-stopped-line.test.mjs — where the stopped line may point: what a cell that tries to set it gets from the sandbox
// (`_ml_stopped`, the driver, the in-place mark) and what a note from the sandbox gets in the worker (another cell, an
// answered ask, malformed). DISPLAY ONLY: the position changes no ask, fact, card, approval or outcome; it is not kept on
// the descriptor, in any export, or on the wire to a page.
//
// The sandbox tests run under real Pyodide through the real wrappers (self-skip without dist/pyodide); the worker tests
// run the real sw-asks.ts, sw-ml-wire.ts and ask-site.ts under a mocked `chrome`.

import "./stub-css.mjs";
import { test, before } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";

// --- the mocked extension, for the worker half ---

let L = {}, S = {}, sync = {};
const pick = (m, k) => (k == null ? { ...m } : Object.fromEntries((Array.isArray(k) ? k : typeof k === "string" ? [k] : Object.keys(k)).filter((x) => x in m).map((x) => [x, structuredClone(m[x])])));
const area = (get) => ({
    get: async (k) => pick(get(), k),
    set: async (o) => { Object.assign(get(), structuredClone(o)); },
    remove: async (k) => { for (const x of [k].flat()) delete get()[x]; },
});
const ev = () => ({ addListener() {} });
globalThis.chrome = {
    runtime: { id: "test", lastError: undefined, onMessage: ev(), getManifest: () => ({ version: "0" }), getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({}) },
    offscreen: { hasDocument: async () => true },
    storage: { local: area(() => L), session: area(() => S), sync: { get: async (d) => ({ ...(d ?? {}), ...sync }), set: async () => {} }, onChanged: ev() },
    permissions: { contains: async () => true },
    windows: { getLastFocused: async () => ({ focused: true, incognito: false, tabs: [] }) },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: { query: async () => [], get: async () => { throw new Error("No tab with id"); }, sendMessage: async () => undefined, onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev() },
};
const { onMlStopped } = await import("../src/sw/sw-ml-wire.ts");
const { openWireClient, markWireTask } = await import("../src/sw/ml-wire-serve.ts");
const { hostAsks, hostTaskAsks, raiseAsk, stepAsks, noteStoppedAt } = await import("../src/sw/sw-asks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { detachTask, endTasks } = await import("../src/sw/sw-tasks.ts");
const { stoppedSiteIn } = await import("../src/ask-site.ts");
const { withoutAskValues, withoutPageWhy } = await import("../src/event-admission.ts");
const { HANDLE_MAP, PAGE_RELAYED_EXTRA, PAGE_STARTED_TYPES } = await import("../src/page-relay.ts");

const OFFSCREEN = { id: "test", url: "chrome-extension://test/offscreen.html" };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const FACTS = { argv: ["git", "status"], cwd: { path: "/w", inRoot: true }, effects: "unknown", sandboxed: true, placement: "host-sandbox" };

/** The span of `needle` in `code`: 1-based lines, 0-based UTF-16 columns, the end exclusive. */
function spanOf(code, needle) {
    const at = (i) => { const b = code.slice(0, i).split("\n"); return { line: b.length, col: b[b.length - 1].length }; };
    const i = code.indexOf(needle);
    assert.ok(i >= 0, `the code holds ${needle}`);
    const a = at(i), z = at(i + needle.length);
    return { line: a.line, col: a.col, endLine: z.line, endCol: z.col };
}

/** Every object key anywhere under `v`. */
function keysUnder(v, out = []) {
    if (Array.isArray(v)) { for (const x of v) keysUnder(x, out); }
    else if (v && typeof v === "object") { for (const [k, x] of Object.entries(v)) { out.push(k); keysUnder(x, out); } }
    return out;
}

const FOUR = ["col", "endCol", "endLine", "line"];

// --- the sandbox: the driver, `_ml_stopped`, and the in-place mark ---

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skipPy = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
let py = null;
let wireMaker = null;
before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    const { startPackages } = await import("../src/python/python-env.ts");
    await startPackages(py);
    // A transport that suspends on the event loop for a beat (so a cell that awaits an ml call really stops), and a
    // recorder for the position notes the sandbox sends.
    // A transport that holds a call open for a beat (so a call is waiting while the cell is stopped elsewhere), and a
    // recorder for the position notes the sandbox sends.
    wireMaker = py.runPython(`
import json as _j, asyncio as _a
def _fake(record, record_stop, hold):
    async def send(raw):
        record(raw)
        await _a.sleep(hold)
        return _j.dumps({"seq": _j.loads(raw)["seq"], "value": {"ok": 1, "code": 0, "text": "ok"}})
    def stopped(text):
        record_stop(text)
    return send, stopped
_fake
`, { globals: py.toPy({}) });
}, { timeout: 180000 });

const { wrapUserSetup, wrapUserScript, injectInputs } = await import("../src/python/python-runtime.ts");

/** A note's text as the position it names: null, or the object the JSON spells. */
function atOf(raw) {
    if (raw === null || raw === undefined || raw === "null") return null;
    assert.equal(typeof raw, "string", `a position note is null or JSON text, got ${typeof raw}`);
    return JSON.parse(raw);
}

/** Run one cell on the full path, with `_ml_send` and `_ml_stopped` installed as the worker installs them. */
async function runCell(code) {
    const ns = py.globals.get("dict")();
    const sent = [], stops = [];
    injectInputs(ns, null, undefined);
    const [send, stopped] = wireMaker((raw) => sent.push(JSON.parse(raw)), (t) => stops.push(t), 0.05);
    ns.set("_ml_send", send);
    ns.set("_ml_stopped", stopped);
    send.destroy(); stopped.destroy();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", null), { globals: ns });
    const err = ns.get("_err");
    const jr = ns.get("_json_result");
    ns.destroy();
    assert.equal(err ? String(err) : undefined, undefined, "the cell ran");
    return { sent, stops, ats: stops.map(atOf), result: jr == null ? undefined : JSON.parse(String(jr)) };
}

/** Every non-null position a cell's run noted is one the worker's check would take as an await span of its own code. */
function assertAwaitSpans(code, ats) {
    for (const at of ats) {
        if (at === null) continue;
        assert.deepEqual(Object.keys(at).sort(), FOUR, "four numbers only, no text and no extra key");
        for (const k of FOUR) assert.ok(Number.isInteger(at[k]), `${k} is a whole number`);
        assert.deepEqual(stoppedSiteIn(code, at, undefined), at, `the worker takes ${JSON.stringify(at)} as an await span of the cell's code`);
    }
}

test("L1: an awaitable's cr_await, cr_frame and frame attributes are never read, and the stop is the cell's own await line", { skip: skipPy }, async () => {
    const code = `import asyncio
log = []
class Trap:
    @property
    def cr_await(self): log.append("cr_await"); return None
    @property
    def cr_frame(self): log.append("cr_frame"); return None
    @property
    def cr_code(self): log.append("cr_code"); return None
    @property
    def f_lasti(self): log.append("f_lasti"); return 0
    def co_positions(self): log.append("co_positions"); return iter([(1, 1, 0, 1)])
    def __await__(self):
        yield from asyncio.sleep(0).__await__()
        return 5
async def helper():
    return await Trap()
t = asyncio.create_task(ml.sh.run(["a"]))
await asyncio.sleep(0.005)
r = await helper()
await t
return [r, log]`;
    const { ats, result } = await runCell(code);
    assert.deepEqual(result, [5, []], "the awaitable ran, and none of its properties was read");
    const want = spanOf(code, "await Trap()");
    assert.ok(ats.some((a) => a && JSON.stringify(a) === JSON.stringify(want)), `a stop is noted at the cell's own await: ${JSON.stringify(ats)}`);
    assertAwaitSpans(code, ats);
});

test("L2: awaiting a generator or a generator-based coroutine reports the cell's await line, never the generator's yield line", { skip: skipPy }, async () => {
    const code = `import asyncio, types
@types.coroutine
def g():
    yield
    return 1
async def helper():
    return await g()
t = asyncio.create_task(ml.sh.run(["a"]))
await asyncio.sleep(0.005)
r = await helper()
await t
return r`;
    const { ats, result } = await runCell(code);
    assert.equal(result, 1, "the cell completed");
    const want = spanOf(code, "await g()");
    const yieldLine = spanOf(code, "yield").line;
    assert.notEqual(want.line, yieldLine, "the expectation itself");
    assert.ok(ats.some((a) => a && JSON.stringify(a) === JSON.stringify(want)), `a stop is noted at await g(): ${JSON.stringify(ats)}`);
    assert.equal(ats.some((a) => a && a.line === yieldLine), false, "no stop points at the generator's yield line");
    assertAwaitSpans(code, ats);
});

test("L3: a faked frame object is never walked, and a coroutine the cell compiled under <python_exec> sends only four numbers the worker holds to the cell's own code", { skip: skipPy }, async () => {
    const faked = `import asyncio
class FakeCode:
    co_filename = "<python_exec>"
    def co_positions(self): return iter([(1, 1, 0, 1)])
class FakeFrame:
    f_lasti = 0
    f_code = FakeCode()
    f_globals = {}
    f_locals = {}
class FakeCoro:
    def __init__(self): self.hits = []
    @property
    def cr_await(self): self.hits.append("cr_await"); return FakeFrame()
    @property
    def cr_frame(self): self.hits.append("cr_frame"); return FakeFrame()
    def __await__(self):
        yield from asyncio.sleep(0).__await__()
        return "ok"
c = FakeCoro()
t = asyncio.create_task(ml.sh.run(["a"]))
await asyncio.sleep(0.005)
r = await c
await t
return [r, c.hits]`;
    const f = await runCell(faked);
    assert.deepEqual(f.result, ["ok", []], "the fake frame object was never read");
    assert.ok(f.ats.some((a) => a !== null), "the cell stopped and its position was noted");
    assertAwaitSpans(faked, f.ats);

    // A coroutine the cell compiled under the same file name: every position it can make the sandbox send is four
    // numbers, never text; the worker holds each to the cell's own code, so only an await of the cell's code is kept.
    const own = `src = "import asyncio\\nasync def f():\\n    bg = asyncio.create_task(ml.sh.run(['bg']))\\n    await asyncio.sleep(0.01)\\n    await bg\\n    return 7"
exec(compile(src, "<python_exec>", "exec"), globals())
r = await f()
return r`;
    const o = await runCell(own);
    assert.equal(o.result, 7, "the cell completed");
    const positions = [...o.ats.filter((a) => a !== null), ...o.sent.map((r) => r?.site?.at).filter((a) => a !== null && a !== undefined)];
    assert.ok(positions.length > 0, "a position from the compiled coroutine reached the recorder");
    for (const at of positions) {
        assert.deepEqual(Object.keys(at).sort(), FOUR, "a position carries four numbers only");
        for (const k of FOUR) assert.ok(Number.isSafeInteger(at[k]), `${k} is a whole number`);
        const raw = JSON.stringify(at);
        for (const text of ["asyncio", "src", "f()"]) assert.equal(raw.includes(text), false, `nothing of the cell's text (${text}) is in a position`);
        const held = stoppedSiteIn(own, at, undefined);
        if (held !== null) assert.deepEqual(held, spanOf(own, "await f()"), "only an await of the cell's own code is kept");
    }
});

test("L4: `_ml_stopped` is dropped before the cell runs, and a cell rebinding it changes neither the recorder nor the position", { skip: skipPy }, async () => {
    const flags = await runCell(`return ["_ml_stopped" in globals(), "_ml_send" in globals()]`);
    assert.deepEqual(flags.result, [false, false], "neither transport global is left for the cell");
    const code = `import asyncio
called = []
def fake(text):
    called.append(text)
_ml_stopped = fake
t = asyncio.create_task(ml.sh.run(["a"]))
await asyncio.sleep(0.005)
r = ml.fetch("https://example.test/x")
await t
return called`;
    const c = await runCell(code);
    assert.deepEqual(c.result, [], "the cell's own `_ml_stopped` was never called by the facade");
    const want = spanOf(code, 'ml.fetch("https://example.test/x")');
    assert.ok(c.ats.some((a) => a && JSON.stringify(a) === JSON.stringify(want)), `the real transport got the in-place call's own stop: ${JSON.stringify(c.ats)}`);
});

test("L5: an in-place call marks its own stop and resume with the site it reads, and sends that site as the request's position", { skip: skipPy }, async () => {
    const code = `import asyncio
t = asyncio.create_task(ml.sh.run(["a"]))
async def later():
    await asyncio.sleep(0.015)
    return await ml.sh.run(["b"])
u = asyncio.create_task(later())
await asyncio.sleep(0.005)
r = ml.fetch("https://example.test/x")
await asyncio.gather(t, u)
return r`;
    const { sent, ats } = await runCell(code);
    const fetch = sent.find((s) => s.call === "fetch");
    assert.ok(fetch, "the fetch request was sent");
    const want = spanOf(code, 'ml.fetch("https://example.test/x")');
    const i = ats.findIndex((a) => a && JSON.stringify(a) === JSON.stringify(want));
    assert.ok(i >= 0, `the facade marked the call's own span before waiting in place: ${JSON.stringify(ats)}`);
    assert.equal(ats[i + 1], null, "and null after it answered");
    assert.deepEqual(Object.keys(fetch.site.at).sort(), FOUR, "the request's position is four numbers");
    assert.deepEqual(fetch.site.at, want, "the position sent is the call's own span");
    assert.deepEqual(stoppedSiteIn(code, fetch.site.at, want), want, "the worker's check takes it as the ask's own site");
});

// --- the worker: stoppedSiteIn, then the note on the ask ---

const SITE_CODE = `x = 1
y = await one()
z = await two(a, [
    b,
])
async for item in stream:
    pass
async with ctx() as c:
    pass
s = "await in_a_string()"
# await in_a_comment()
obj.await = 1
await_done()
w = await f(g(1))
`;

test("W0: stoppedSiteIn takes four bounded numbers that start on the keyword await in code and end at a token end with brackets balanced, or the ask's own site; everything else is null", () => {
    const ok = [
        ["a bare await call", "await one()"],
        ["a multi-line await call", "await two(a, [\n    b,\n])"],
        ["a nested call", "await f(g(1))"],
    ];
    for (const [why, needle] of ok) {
        const span = spanOf(SITE_CODE, needle);
        assert.deepEqual(stoppedSiteIn(SITE_CODE, span, undefined), span, why);
        assert.deepEqual(Object.keys(stoppedSiteIn(SITE_CODE, { ...span, extra: "<b>", text: "x" }, undefined)).sort(), FOUR, `${why}: four numbers only`);
    }
    // The ask's own verified site is always taken, even when it is not an await span (an in-place call).
    const own = spanOf(SITE_CODE, "one()");
    assert.equal(passesAlone(SITE_CODE, own), false, "control: one() alone is not an await span");
    assert.deepEqual(stoppedSiteIn(SITE_CODE, own, own), own, "the asks's own site is taken");

    const bad = [
        ["inside a string", spanOf(SITE_CODE, "await in_a_string()")],
        ["inside a comment", spanOf(SITE_CODE, "await in_a_comment()")],
        ["after a dot (obj.await)", spanOf(SITE_CODE, "await = 1")],
        ["a name starting with await", spanOf(SITE_CODE, "await_done()")],
        ["async for", spanOf(SITE_CODE, "async for item in stream:")],
        ["async with", spanOf(SITE_CODE, "async with ctx() as c:")],
        ["brackets not balanced by the end", (() => { const a = spanOf(SITE_CODE, "await two(a, ["); const z = spanOf(SITE_CODE, "b,\n]"); return { line: a.line, col: a.col, endLine: z.line, endCol: z.endCol }; })()],
        ["ending mid-token", (() => { const s = spanOf(SITE_CODE, "await two(a, ["); return { ...s, endCol: s.col + "await tw".length, endLine: s.line }; })()],
        ["a span past the code", { line: 99, col: 0, endLine: 99, endCol: 1 }],
        ["a span past its line", { ...spanOf(SITE_CODE, "await one()"), endCol: 999 }],
        ["a line that is not an await", spanOf(SITE_CODE, "x = 1")],
        ["a closer before its opener", (() => { const c = "await f)g(\nok = 1"; return spanOf(c, "await f)g("); })()],
    ];
    for (const [why, at] of bad) assert.equal(stoppedSiteIn(SITE_CODE, at, undefined), null, why);
    for (const [why, at] of HOSTILE) assert.equal(stoppedSiteIn(SITE_CODE, at, undefined), null, why);
    assert.equal(stoppedSiteIn(undefined, spanOf(SITE_CODE, "await one()"), undefined), null, "no code held");
    assert.equal(stoppedSiteIn("", spanOf(SITE_CODE, "await one()"), undefined), null, "an empty code");
});

/** Whether `at` passes as an await span alone (site undefined). */
function passesAlone(code, at) { return stoppedSiteIn(code, at, undefined) !== null; }

// --- the host: one running run with asks on its steps, and clients opened for its cells ---

let n = 0;
function hostSteps(codeBySeq) {
    const runId = `rt-stopped-${++n}`;
    const ctl = new AbortController();
    const events = [];
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: (seq, asks) => events.push(structuredClone({ seq, asks })), stepOf: (s) => s, running: () => true, waitMs: 60_000, code: (s) => codeBySeq[s] });
    return { runId, ctl, events, unhost, close: () => { unhost(); ctl.abort(); } };
}

function stepClient(runId, seq) {
    const w = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq, local: { step: 1, seq } } });
    return { handle: w.handle, close: w.close };
}

function taskClient(runId, seq, taskId) {
    const w = openWireClient({ from: { kind: "offscreen" }, run: runId, realm: "full", step: { seq, local: { step: 1, seq } } });
    assert.equal(markWireTask(w.handle, taskId), true, "the worker marked the client as the task's");
    return { handle: w.handle, close: w.close };
}

/** Send a position note as the offscreen document does, with optional extra fields a forged note might carry. */
function note(handle, runId, at, extra = {}, sender = OFFSCREEN) {
    onMlStopped({ type: "ML_STOPPED", client: handle, run: runId, at, ...extra }, sender);
}

/** Raise an ask on step `seq` of the hosted run and wait until it is pending. */
async function pendingOnStep(h, seq, site) {
    const p = raiseAsk(h.runId, seq, { kind: "sh", facts: FACTS, site });
    for (let i = 0; i < 100; i++) {
        const list = stepAsks(h.runId, seq) ?? [];
        const a = list[list.length - 1];
        if (a?.state === "pending") return { p, ask: a };
        await tick();
    }
    throw new Error("no pending ask was raised");
}

const keyOf = (runId) => [...pendingApprovals.keys()].find((k) => k.startsWith(`${runId}:`));

const CODE_A = 'x = 1\nr = await ml.sh.run(["a"])\nz = 2';
const AWAIT_A = spanOf(CODE_A, 'await ml.sh.run(["a"])');
const CALL_A = spanOf(CODE_A, 'ml.sh.run(["a"])');
const CODE_B = 'q = 0\nw = 1\nr = await ml.sh.run(["b"])';
const AWAIT_B = spanOf(CODE_B, 'await ml.sh.run(["b"])');
const CALL_B = spanOf(CODE_B, 'ml.sh.run(["b"])');

const siteOn = (code, needle, call, at) => ({ ...spanOf(code, needle), call, ...(at !== undefined ? { at } : {}) });

test("W1: onMlStopped is silent for a wrong sender, an unknown handle, a missing or another run, and reads no field but the client's own record", async () => {
    const h = hostSteps({ 1: CODE_A });
    const c1 = stepClient(h.runId, 1);
    try {
        const { p, ask } = await pendingOnStep(h, 1, siteOn(CODE_A, 'ml.sh.run(["a"])', "ml.sh.run", null));
        const count = h.events.length;
        const good = { type: "ML_STOPPED", client: c1.handle, run: h.runId, at: AWAIT_A };
        const wrong = [
            ["a tab sender", { ...good }, { id: "test", tab: { id: 3 }, url: "chrome-extension://test/offscreen.html" }],
            ["another extension page", { ...good }, { id: "test", url: "chrome-extension://test/sidebar.html" }],
            ["a page sender", { ...good }, { id: "test", url: "https://evil.test/" }],
            ["no sender", { ...good }, undefined],
            ["an unknown handle", { ...good, client: "mlw-nope" }, OFFSCREEN],
            ["a missing client", { type: "ML_STOPPED", run: h.runId, at: AWAIT_A }, OFFSCREEN],
            ["a non-string client", { type: "ML_STOPPED", client: 42, run: h.runId, at: AWAIT_A }, OFFSCREEN],
            ["another run", { ...good, run: "other-run" }, OFFSCREEN],
            ["a missing run", { type: "ML_STOPPED", client: c1.handle, at: AWAIT_A }, OFFSCREEN],
            ["a non-string run", { ...good, run: 7 }, OFFSCREEN],
        ];
        for (const [why, message, sender] of wrong) {
            assert.doesNotThrow(() => onMlStopped(message, sender), why);
            assert.equal(stepAsks(h.runId, 1).find((x) => x.id === ask.id).at ?? null, null, `${why}: no position was set`);
            assert.equal(h.events.length, count, `${why}: nothing was emitted`);
        }
        for (const bad of [null, undefined, {}, "ML_STOPPED", []]) assert.doesNotThrow(() => onMlStopped(bad, OFFSCREEN), "a malformed message never throws");
        assert.equal(h.events.length, count, "still nothing emitted");
        resolveApproval(keyOf(h.runId), { approved: false, source: "user" });
        await p;
    } finally { c1.close(); h.close(); }
});

test("W2: a valid note sets the position on that cell's pending ask alone, re-emits its step only when it changed, and changes no fact, id, state or descriptor", async () => {
    const h = hostSteps({ 1: CODE_A });
    const c1 = stepClient(h.runId, 1);
    try {
        const { p, ask } = await pendingOnStep(h, 1, siteOn(CODE_A, 'ml.sh.run(["a"])', "ml.sh.run", null));
        assert.ok(ask.at == null, "no arrow before a note");
        const desc = () => pendingApprovals.get(keyOf(h.runId)).descriptor;
        const descBefore = JSON.stringify(desc());
        const before = h.events.length;
        note(c1.handle, h.runId, AWAIT_A);
        await tick();
        assert.equal(h.events.length, before + 1, "one re-emit");
        const ev = h.events.at(-1);
        assert.equal(ev.seq, 1, "the ask's own step");
        const a2 = ev.asks.find((x) => x.id === ask.id);
        assert.deepEqual(a2.at, AWAIT_A, "the note's span, as four numbers");
        assert.deepEqual(Object.keys(a2.at).sort(), FOUR);
        for (const k of ["id", "kind", "facts", "state", "raisedAt", "site"]) assert.deepEqual(a2[k], ask[k], `${k} is unchanged`);
        assert.equal(a2.state, "pending");
        assert.deepEqual(ev.asks.map((x) => x.id), h.events[before - 1].asks.map((x) => x.id), "no ask added or dropped");
        assert.equal(JSON.stringify(desc()), descBefore, "the descriptor is unchanged");
        assert.equal(keysUnder(desc()).includes("at"), false, "no at on the descriptor");
        note(c1.handle, h.runId, AWAIT_A);
        await tick();
        assert.equal(h.events.length, before + 1, "the same position again re-emits nothing");
        assert.deepEqual(stepAsks(h.runId, 1).find((x) => x.id === ask.id).at, AWAIT_A, "the kept ask carries it");
        // A valid span with extra keys rides only its four numbers, and is a change.
        note(c1.handle, h.runId, { ...CALL_A, call: "ml.fetch", extra: "<img src=x>", n: 1 });
        await tick();
        assert.equal(h.events.length, before + 2, "a different position re-emits once");
        const a3 = h.events.at(-1).asks.find((x) => x.id === ask.id);
        assert.deepEqual(a3.at, CALL_A, "the ask's own site is a position too (in-place calls)");
        assert.deepEqual(Object.keys(a3.at).sort(), FOUR, "four numbers only");
        resolveApproval(keyOf(h.runId), { approved: false, source: "user" });
        await p;
    } finally { c1.close(); h.close(); }
});

test("W3a: a note for another cell's step changes nothing of this step's ask, whatever the message names", async () => {
    const h = hostSteps({ 1: CODE_A, 2: CODE_B });
    const c1 = stepClient(h.runId, 1), c2 = stepClient(h.runId, 2);
    try {
        const a1 = await pendingOnStep(h, 1, siteOn(CODE_A, 'ml.sh.run(["a"])', "ml.sh.run", null));
        const a2 = await pendingOnStep(h, 2, siteOn(CODE_B, 'ml.sh.run(["b"])', "ml.sh.run", null));
        const step1 = h.events.filter((e) => e.seq === 1).length;
        // Step 2's client names step 1 in every field a forge could try; only the client's own step 2 is touched.
        note(c2.handle, h.runId, AWAIT_B, { seq: 1, step: 1, localStep: 1, runId: "other-run", taskId: "other-task", task: "other-task", code: CODE_A, text: AWAIT_A });
        await tick();
        assert.deepEqual(stepAsks(h.runId, 2).find((x) => x.id === a2.ask.id).at, AWAIT_B, "step 2's ask took its own client's note");
        assert.ok((stepAsks(h.runId, 1).find((x) => x.id === a1.ask.id).at ?? null) === null, "step 1's ask is untouched");
        assert.equal(h.events.filter((e) => e.seq === 1).length, step1, "nothing was emitted for step 1");
        assert.equal(h.events.filter((e) => e.seq === 1 && e.asks.some((x) => x.at != null)).length, 0, "no event of step 1 carries a position");
        resolveApproval(keyOf(h.runId), { approved: false, source: "user" });
        await p1And(a1.p);
    } finally { c1.close(); c2.close(); h.close(); }
});

/** Await the promises of asks resolved one at a time. */
async function p1And(...ps) { await Promise.all(ps); }

test("W3b: a note changes only its own task's ask: another task's ask and a step ask at the same seq stay as they were", async () => {
    const h = hostSteps({ 4: CODE_A });
    const runId = h.runId;
    const taskEvents = [];
    const unhostTasks = hostTaskAsks({ runId, routing: "ui", emit: (e) => taskEvents.push(structuredClone(e)) });
    const mk = (cell) => detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, what: "x", cell, ref: { kind: "py", cell: `cell-${++n}`, capMs: 3_600_000 }, exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: () => "", settled: new Promise(() => {}) } });
    const tA = mk(CODE_B), tB = mk(CODE_A);
    const cA = taskClient(runId, 4, tA), cB = taskClient(runId, 4, tB), cs = stepClient(runId, 4);
    try {
        const stepAsk = await pendingOnStep(h, 4, siteOn(CODE_A, 'ml.sh.run(["a"])', "ml.sh.run", null));
        const pA = raiseAsk(runId, 4, { kind: "sh", facts: FACTS, task: { id: tA, arrivedAt: Date.now() }, site: siteOn(CODE_B, 'ml.sh.run(["b"])', "ml.sh.run", null) });
        const pB = raiseAsk(runId, 4, { kind: "sh", facts: FACTS, task: { id: tB, arrivedAt: Date.now() }, site: siteOn(CODE_A, 'ml.sh.run(["a"])', "ml.sh.run", null) });
        for (let i = 0; i < 100 && taskEvents.filter((e) => e.ask?.state === "pending").length < 2; i++) await tick();
        const [evA, evB] = taskEvents.filter((e) => e.ask?.state === "pending");
        assert.ok(evA && evB, "both task asks were raised");
        const stepCount = h.events.length;
        note(cA.handle, runId, AWAIT_B, { task: tB, taskId: tB, seq: 1 });
        await tick();
        const A = taskEvents.filter((e) => e.ask.id === evA.ask.id).at(-1);
        const B = taskEvents.filter((e) => e.ask.id === evB.ask.id).at(-1);
        assert.deepEqual(A.ask.at, AWAIT_B, "task A's ask took its own client's note");
        assert.ok((B.ask.at ?? null) === null, "task B's ask is untouched");
        assert.equal(h.events.length, stepCount, "no step event was emitted for a task's note");
        assert.ok((stepAsks(runId, 4).find((x) => x.id === stepAsk.ask.id).at ?? null) === null, "the step's ask at the same seq is untouched");
        note(cs.handle, runId, AWAIT_A, { task: tB, taskId: tB });
        await tick();
        assert.deepEqual(stepAsks(runId, 4).find((x) => x.id === stepAsk.ask.id).at, AWAIT_A, "the step's own client moved the step's ask");
        assert.deepEqual(taskEvents.filter((e) => e.ask.id === evA.ask.id).at(-1).ask.at, AWAIT_B, "the step's note left task A's ask as it was");
        for (const k of [...pendingApprovals.keys()]) if (k.startsWith(`${runId}:`)) resolveApproval(k, { approved: false, source: "user" });
        await Promise.all([stepAsk.p, pA, pB]);
    } finally { cA.close(); cB.close(); cs.close(); unhostTasks(); h.close(); await endTasks(runId); }
});

test("W4: a note for an answered ask, or for a cell with no waiting ask, changes nothing and emits nothing", async () => {
    const h = hostSteps({ 1: CODE_A, 2: CODE_B });
    const c1 = stepClient(h.runId, 1), c2 = stepClient(h.runId, 2);
    try {
        const { p, ask } = await pendingOnStep(h, 1, siteOn(CODE_A, 'ml.sh.run(["a"])', "ml.sh.run", null));
        note(c1.handle, h.runId, AWAIT_A);
        await tick();
        resolveApproval(keyOf(h.runId), { approved: false, source: "user" });
        await p;
        const settled = stepAsks(h.runId, 1).find((x) => x.id === ask.id);
        assert.equal(settled.state, "denied", "the ask was answered");
        const atSettled = structuredClone(settled.at);
        const count = h.events.length;
        note(c1.handle, h.runId, { ...CALL_A, call: "ml.fetch" });
        note(c1.handle, h.runId, null);
        await tick();
        assert.equal(h.events.length, count, "no emit for an answered ask");
        assert.deepEqual(stepAsks(h.runId, 1).find((x) => x.id === ask.id).at, atSettled, "the answered ask's position is unchanged");
        note(c2.handle, h.runId, AWAIT_B);
        await tick();
        assert.equal(h.events.length, count, "no emit for a cell with no waiting ask");
        assert.equal(stepAsks(h.runId, 2), undefined, "nothing was recorded for that step");
        assert.doesNotThrow(() => noteStoppedAt(h.runId, 2, undefined, AWAIT_B), "a direct note for a cell with no ask is dropped silently");
        assert.equal(h.events.length, count, "still no emit");
    } finally { c1.close(); c2.close(); h.close(); }
});

test("W5: an unverified, malformed, absent or null position sets null (the boxes stay, no arrow), once", async () => {
    const h = hostSteps({ 1: CODE_A });
    const c1 = stepClient(h.runId, 1);
    try {
        const { p, ask } = await pendingOnStep(h, 1, siteOn(CODE_A, 'ml.sh.run(["a"])', "ml.sh.run", null));
        note(c1.handle, h.runId, AWAIT_A);
        await tick();
        assert.deepEqual(stepAsks(h.runId, 1).find((x) => x.id === ask.id).at, AWAIT_A);
        // A well-formed span that is not an await of this cell's code and not the ask's own site: dropped to null.
        for (const at of [spanOf(CODE_A, "x = 1"), { line: 99, col: 0, endLine: 99, endCol: 1 }, { ...AWAIT_A, endCol: 999 }]) {
            note(c1.handle, h.runId, AWAIT_A);
            await tick();
            const before = h.events.length;
            note(c1.handle, h.runId, at);
            await tick();
            assert.equal(stepAsks(h.runId, 1).find((x) => x.id === ask.id).at, null, `unverified ${JSON.stringify(at)} becomes null`);
            assert.equal(h.events.length, before + 1, "the change to null is emitted once");
            assert.ok("site" in stepAsks(h.runId, 1).find((x) => x.id === ask.id), "the box's site stays");
        }
        // Explicit null: running on, no arrow.
        note(c1.handle, h.runId, AWAIT_A);
        await tick();
        const b0 = h.events.length;
        note(c1.handle, h.runId, null);
        await tick();
        assert.equal(stepAsks(h.runId, 1).find((x) => x.id === ask.id).at, null, "a null note sets null");
        assert.equal(h.events.length, b0 + 1, "emitted once");
        note(c1.handle, h.runId, null);
        await tick();
        assert.equal(h.events.length, b0 + 1, "null again emits nothing");
        // Malformed: not a site, so read as null (no arrow), once; the box's site and every other field stay.
        await tick();
        let count = h.events.length;
        for (const [why, at] of MALFORMED) {
            note(c1.handle, h.runId, AWAIT_A);
            await tick();
            const before = h.events.length;
            const msg = { type: "ML_STOPPED", client: c1.handle, run: h.runId, at };
            assert.doesNotThrow(() => onMlStopped(msg, OFFSCREEN), why);
            await tick();
            const cur = stepAsks(h.runId, 1).find((x) => x.id === ask.id);
            assert.equal(cur.at, null, `${why}: not a site, so the position is null (no arrow)`);
            assert.equal(h.events.length, before + 1, `${why}: the change to null is emitted once`);
            assert.deepEqual(cur.site, ask.site, `${why}: the box's site stays`);
        }
        note(c1.handle, h.runId, AWAIT_A);
        await tick();
        count = h.events.length;
        // A note with no `at` at all is read as null — the same "no arrow" the offscreen document sends when it cannot tell.
        assert.doesNotThrow(() => onMlStopped({ type: "ML_STOPPED", client: c1.handle, run: h.runId }, OFFSCREEN), "absent at");
        await tick();
        assert.equal(stepAsks(h.runId, 1).find((x) => x.id === ask.id).at, null, "absent at sets null (no arrow)");
        assert.equal(h.events.length, count + 1, "and is emitted once");
        resolveApproval(keyOf(h.runId), { approved: false, source: "user" });
        await p;
    } finally { c1.close(); h.close(); }
});

/** Shapes that are not a site at all (askSiteOf refuses them), so a note carrying one changes nothing. */
const MALFORMED = [
    ["a string", "ml.sh.run(1)"], ["a number", 42], ["true", true], ["false", false],
    ["an array", [1, 2, 3, 4]], ["an empty object", {}], ["missing endCol", { line: 2, col: 14, endLine: 2 }],
    ["line 0", { line: 0, col: 0, endLine: 2, endCol: 4 }], ["line negative", { line: -1, col: 0, endLine: 2, endCol: 4 }],
    ["line past the limit", { line: 100_001, col: 0, endLine: 100_001, endCol: 1 }], ["col negative", { line: 1, col: -1, endLine: 1, endCol: 5 }],
    ["col past the limit", { line: 1, col: 0, endLine: 1, endCol: 1_000_001 }], ["fractional line", { line: 2.5, col: 0, endLine: 3, endCol: 1 }],
    ["fractional col", { line: 2, col: 10.5, endLine: 2, endCol: 20 }], ["NaN line", { line: NaN, col: 0, endLine: 2, endCol: 20 }],
    ["Infinity col", { line: 2, col: 0, endLine: 2, endCol: Infinity }], ["unsafe integer", { line: 1, col: 0, endLine: 1, endCol: Number.MAX_SAFE_INTEGER + 2 }],
    ["string numbers", { line: "1", col: "4", endLine: "1", endCol: "10" }], ["end before start", { line: 1, col: 10, endLine: 1, endCol: 4 }],
    ["end line before start", { line: 2, col: 0, endLine: 1, endCol: 10 }], ["a function", () => AWAIT_A],
    ["prototype-carried numbers", JSON.parse(`{"__proto__":{"line":1,"col":4,"endLine":1,"endCol":10}}`)],
    ["toString as a number", { line: 1, col: "toString", endLine: 1, endCol: 10 }],
];
/** The same shapes for stoppedSiteIn, which also receives well-formed spans past the code and ordinary text spans. */
const HOSTILE = [
    ...MALFORMED,
    ["null", null], ["line huge", { line: 1e9, col: 0, endLine: 1e9, endCol: 1 }], ["col huge", { line: 1, col: 0, endLine: 1, endCol: 1e9 }],
    ["span past the code", { line: 99, col: 0, endLine: 99, endCol: 1 }], ["span past its line", { line: 2, col: 0, endLine: 2, endCol: 999 }],
    ["a constructor object", JSON.parse('{"constructor":{"line":1,"col":4,"endLine":1,"endCol":10}}')],
];

test("W6: a detached task's ask takes the position by its client and re-emits its own agent-task-ask only when it changed", async () => {
    const runId = `rt-stopped-task-${++n}`;
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (e) => events.push(structuredClone(e)) });
    const taskId = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, what: "x", cell: CODE_B, ref: { kind: "py", cell: `cell-${++n}`, capMs: 3_600_000 }, exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: () => "", settled: new Promise(() => {}) } });
    const tc = taskClient(runId, 4, taskId);
    try {
        const p = raiseAsk(runId, 4, { kind: "sh", facts: FACTS, task: { id: taskId, arrivedAt: Date.now() }, site: siteOn(CODE_B, 'ml.sh.run(["b"])', "ml.sh.run", null) });
        for (let i = 0; i < 100 && events.at(-1)?.ask?.state !== "pending"; i++) await tick();
        const ask = events.at(-1).ask;
        assert.equal(ask.state, "pending");
        assert.ok(ask.at == null, "no arrow before a note");
        const count = events.length;
        note(tc.handle, runId, AWAIT_B);
        await tick();
        assert.equal(events.length, count + 1, "one task-ask re-emit");
        const ev = events.at(-1);
        assert.equal(ev.kind, "agent-task-ask");
        assert.equal(ev.ask.id, ask.id);
        assert.equal(ev.ask.state, "pending");
        assert.deepEqual(ev.ask.at, AWAIT_B, "the position, as four numbers");
        assert.deepEqual(Object.keys(ev.ask.at).sort(), FOUR);
        for (const k of ["kind", "facts", "raisedAt", "site", "task"]) assert.deepEqual(ev.ask[k], ask[k], `${k} is unchanged`);
        assert.equal(keysUnder(pendingApprovals.get(keyOf(runId)).descriptor).includes("at"), false, "no at on the descriptor");
        note(tc.handle, runId, AWAIT_B);
        await tick();
        assert.equal(events.length, count + 1, "unchanged position: no re-emit");
        note(tc.handle, runId, null);
        await tick();
        assert.equal(events.at(-1).ask.at, null, "null sets null on the task's ask");
        assert.equal(events.length, count + 2, "the change to null is emitted once");
        resolveApproval(keyOf(runId), { approved: false, source: "user" });
        await p;
    } finally {
        tc.close(); unhost();
        for (const k of [...pendingApprovals.keys()]) if (k.startsWith(`${runId}:`)) pendingApprovals.delete(k);
        await endTasks(runId);
    }
});

test("W7: ML_STOPPED is no page-relayed message, the position is stripped where ask values are stripped, and no export or card carries it", async () => {
    // Not reachable from a page.
    for (const e of Object.values(HANDLE_MAP)) assert.notEqual(e?.type, "ML_STOPPED");
    assert.equal(Object.keys(HANDLE_MAP).includes("ML_STOPPED"), false, "not a page request type");
    assert.equal(PAGE_RELAYED_EXTRA.includes("ML_STOPPED"), false, "not relayed as an extra");
    assert.equal(PAGE_STARTED_TYPES.has("ML_STOPPED"), false, "not gated as page-started either: unreachable");

    // Stripped wherever withoutAskValues strips values: with values, without them, on the asks list and on a task ask.
    const SITE = { line: 11, col: 2, endLine: 11, endCol: 9 };
    const AT = { line: 22, col: 4, endLine: 22, endCol: 17 };
    const full = { id: "a1", kind: "sh", facts: FACTS, state: "pending", site: SITE, values: [{ name: "i", text: "3" }], at: AT };
    const { values: _v, at: _a, ...bare } = full;
    const atOnly = { ...bare, at: AT };
    const atBare = { ...bare };
    const list = { kind: "agent-step", step: 1, asks: [full, atOnly, atBare] };
    assert.deepEqual(withoutAskValues(list), { kind: "agent-step", step: 1, asks: [bare, atBare, atBare] }, "at goes with values, and alone too");
    assert.deepEqual(withoutAskValues({ kind: "agent-task-ask", ask: full }), { kind: "agent-task-ask", ask: bare });
    assert.deepEqual(withoutAskValues({ kind: "agent-task-ask", ask: atOnly }), { kind: "agent-task-ask", ask: atBare });
    assert.equal("at" in withoutPageWhy({ kind: "agent-step", asks: [atOnly] }).asks[0], false, "withoutPageWhy strips it too");
    assert.equal(atOnly.at, AT, "the input is untouched");
    const plain = { kind: "agent-step", asks: [atBare] };
    assert.equal(withoutAskValues(plain), plain, "nothing to strip: the same object back");

    // Neither export carries the position or anything drawn from it.
    const { sessionToJson, serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
    const AT_X = { line: 444_444, col: 555_555, endLine: 444_444, endCol: 666_666 };
    const SITE_X = { line: 111_111, col: 222_222, endLine: 111_111, endCol: 333_333 };
    const code = 'r = await ml.sh.run(["echo", "hi"])';
    const facts = { argv: ["echo", "hi"], program: { path: "/bin/echo", inRoot: false }, cwd: { path: "/w", inRoot: true }, env: { set: [], free: true }, secrets: [], paths: [], repo: null, repoConfigRunsCode: false, effects: [], described: true, why: [], runner: false, mode: "host", sandboxed: true, placement: "host-sandbox" };
    const s = {
        hash: "rt-stopped-export", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "go",
        answers: [{ text: "done", ts: 9, atStep: 1, status: "ok" }],
        steps: [{
            step: 1, seq: 1, ts: 1, tool: "python_exec", arguments: { code }, result: "ok",
            renderIn: { type: "python-in", mode: "script", code },
            asks: [
                { id: "a0123456789abcdef01234567", kind: "sh", facts, state: "allowed", raisedAt: 1, answeredAt: 2, site: SITE_X, at: AT_X },
                { id: "a1123456789abcdef01234567", kind: "sh", facts, state: "pending", raisedAt: 3, site: SITE_X, at: AT_X },
            ],
        }],
    };
    const doc = sessionToJson(s);
    assert.equal(doc.session.steps[0].asks.length, 2, "positive control: the asks are exported");
    for (const a of doc.session.steps[0].asks) {
        assert.equal("at" in a, false, "the JSON export's ask has no at key");
        assert.equal(keysUnder(a).includes("site"), false, "nor a site key");
    }
    const json = serializeSessionJson(s);
    for (const sentinel of ["444444", "555555", "666666"]) assert.equal(json.includes(sentinel), false, `the JSON export text does not carry ${sentinel}`);
    const { md } = serializeSession(s);
    const html = sessionToHtml(s, "run");
    assert.equal(md.includes(code), true, "positive control: the markdown export shows the cell's code");
    const htmlText = html.replace(/<[^>]*>/g, "");
    assert.equal(htmlText.includes("ml.sh.run"), true, "positive control: the html export shows the cell's code");
    for (const [what, text] of [["markdown", md], ["html", html]]) {
        for (const needle of ["444444", "555555", "666666", "111111", "222222", "333333", "endLine", "endCol", "site"]) assert.equal(text.includes(needle), false, `the ${what} export carries no ${needle}`);
    }
});
