// tests/python-spend-queue.test.mjs — the loop's queue under the lockdown (spend-queue.ts): what a cell queued is cut at
// the spend's deadline, and what was cut is destroyed before a later cell can reach it.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { makeSpendQueue, installSpendQueue, enterCell, cellNow, SWEEP_BATCH, CLEAR_TURNS } from "../src/python/spend-queue.ts";
import { wrapUserCode, injectInputs, hostRunScript } from "../src/python/python-runtime.ts";
import { lockdownReadonly } from "../src/python/lockdown.ts";
import { onSpending } from "../src/python/cell-gate.ts";
import { makeCellWire, NO_CELL } from "../src/python/cell-wire.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

// The cells leave tasks asleep for 10 to 30 s, and Pyodide's scheduleCallback times them with the global setTimeout:
// tracked here and cleared in `after`, or the process holds its ~3 GB heap that long after the last test.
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
let spendStarted = 0;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    await startPackages(py);
    ({ harness } = await lockdownReadonly(py, {}));
    onSpending(() => { spendStarted = Date.now(); });
}, { timeout: 180000 });

after(async () => {
    for (const t of pyTimers) realClearTimeout(t);
    pyTimers.clear();
    onSpending(null);
    try { await py?.destroy?.(); } catch { /* */ }
});

/** Run a cell through the real boot harness; the spend is timed from its own mark to the cancel's return. */
async function cell(code, number) {
    py.runPython("globals().pop('_queue_ms', None)");
    injectInputs(py.globals, null, harness);
    spendStarted = 0;
    const cancelled = await hostRunScript(harness, wrapUserCode(code, true, false, "host"), py.globals, number);
    const queueMs = py.globals.get("_queue_ms");
    const finished = Date.now();
    const jr = py.globals.get("_json_result");
    let value = null;
    try { value = JSON.parse(jr); } catch { value = jr === undefined ? null : String(jr); }
    return {
        error: (py.globals.get("_err") ? String(py.globals.get("_err")) : "") + (cancelled.refusal ?? "") + (cancelled.error ?? "") || null,
        value: cancelled.refusal ? null : value,
        queueMs: typeof queueMs === "number" ? queueMs : null,
        spendMs: spendStarted ? finished - spendStarted : null,
    };
}

// --- the queue on its own: a fake scheduler and a fake clock ---

/** A queue over a FIFO that runs only when pumped, a clock the test moves, and a log of what was released. */
function fakeQueue() {
    const fifo = [];
    const released = [];
    let t = 0;
    const q = makeSpendQueue((cb) => fifo.push(cb), (ptr) => released.push(`ref ${ptr}`), () => t);
    const pump = () => { while (fifo.length) fifo.shift()(); };
    const cb = (name, ran) => Object.assign(() => ran.push(name), { destroy: () => released.push(`destroy ${name}`) });
    return { q, pump, cb, released, at: (ms) => { t = ms; }, fifo };
}

test("an entry queued before the deadline is cut once it has passed and never runs; one queued after it runs", () => {
    const { q, pump, cb, at } = fakeQueue();
    const ran = [];
    q.schedule(cb("before", ran));
    q.mark(1);
    q.schedule(cb("also before", ran));
    at(1001);
    q.schedule(cb("after", ran));
    pump();
    assert.deepEqual(ran, ["after"]);
    assert.equal(q.done(), 2, "the deadline's count");
});

test("control: before the deadline every entry runs, in order, and nothing is counted", () => {
    const { q, pump, cb, at } = fakeQueue();
    const ran = [];
    q.mark(1);
    q.schedule(cb("a", ran));
    q.schedule(cb("b", ran));
    at(999);
    pump();
    assert.deepEqual(ran, ["a", "b"]);
    assert.equal(q.done(), 0);
});

test("the cancel's chain survives the cut: its one-shot, the wakeup that queues, and the wakeup's second turn", () => {
    const { q, pump, cb, at } = fakeQueue();
    const ran = [];
    q.schedule(cb("cell's", ran));
    q.mark(1);
    // The one-shot queues the wakeup; the wakeup queues its second turn (as Pyodide's JSPI call does), which runs Python.
    q.turn(Object.assign(() => q.schedule(Object.assign(() => q.hop(() => ran.push("wakeup's python")), { destroy() {} })), { destroy() {} }));
    at(1001);
    pump();
    assert.deepEqual(ran, ["wakeup's python"]);
    assert.equal(q.done(), 1);
});

test("a link of the chain is recognised only by the one before it: a hop from the one-shot, or a callback from the wakeup, is cut", () => {
    const { q, pump, cb, at, fifo } = fakeQueue();
    const ran = [];
    q.mark(1);
    // Step the chain one turn at a time before the deadline, so what each link queues is queued before it and waits.
    q.turn(Object.assign(() => q.hop(() => ran.push("hop queued by the one-shot")), { destroy() {} }));
    fifo.shift()();   // the one-shot: its hop is queued, not run
    q.turn(Object.assign(() => q.schedule(Object.assign(() => q.schedule(cb("callback queued by the wakeup", ran)), { destroy() {} })), { destroy() {} }));
    fifo.pop()();     // the second one-shot: queues the wakeup
    fifo.pop()();     // the wakeup: queues a callback
    at(1001);
    pump();
    assert.deepEqual(ran, [], "neither ran: only the wakeup itself and its own second turn are the chain's");
    assert.equal(q.done(), 2, "both were cut by the deadline");
});

test("a link of the chain is only the FIRST entry the one before it queues: what it queues after the wakeup is cut", () => {
    const { q, pump, cb, at, fifo } = fakeQueue();
    const ran = [];
    q.mark(1);
    // A cell that gets code run inside the one-shot (a done callback on the cancel's Future) queues behind the wakeup;
    // the wakeup's own second turn is likewise the first hop it queues, never a second.
    const wakeup = Object.assign(() => { q.hop(() => ran.push("wakeup's python")); q.hop(() => ran.push("second hop")); }, { destroy() {} });
    q.turn(Object.assign(() => { q.schedule(wakeup); q.schedule(cb("queued after the wakeup", ran)); }, { destroy() {} }));
    fifo.shift()();   // the one-shot: queues the wakeup, then the callback
    fifo.shift()();   // the wakeup: queues its second turn, then another hop; all before the deadline
    at(1001);
    pump();
    assert.deepEqual(ran, ["wakeup's python"]);
    assert.equal(q.done(), 2, "the callback and the second hop were cut by the deadline");
});

test("done cuts everything still queued, counting only what the deadline cut", () => {
    const { q, pump, cb, at } = fakeQueue();
    const ran = [];
    q.mark(1);
    q.schedule(cb("x", ran));
    at(10);
    assert.equal(q.done(), 0, "the deadline had not passed");
    pump();
    assert.deepEqual(ran, [], "cut by done all the same");
    assert.equal(q.doomed(), 1);
});

test("the sweep destroys cut callbacks and releases the reference each cut second turn held, in batches", async () => {
    const fifo = [];
    const released = [];
    const q = makeSpendQueue((cb) => fifo.push(cb), (ptr) => released.push(ptr), () => 0);
    for (let i = 0; i < SWEEP_BATCH + 3; i++) q.schedule(Object.assign(() => {}, { destroy: () => released.push("cb") }));
    q.calling(77, () => q.hop(() => {}));
    q.hop(() => {});   // a turn queued outside a call holds nothing
    q.done();
    fifo.length = 0;   // the cut entries' own callbacks: no-ops now
    const swept = q.sweep();
    fifo.shift()();
    assert.equal(released.length, SWEEP_BATCH, "one batch per turn");
    while (fifo.length) fifo.shift()();
    await swept;
    assert.deepEqual([released.filter((r) => r === "cb").length, released.filter((r) => r === 77).length], [SWEEP_BATCH + 3, 1]);
    assert.equal(q.doomed(), 0);
});

// --- the flood, on the real boot harness ---
// 250000 builtin callbacks queued behind a task the cell left (the hard red team's hunt 2, #1171): before the queue
// they kept the spend busy 3.3 to 3.8 s past its 1 s deadline.

const FLOOD = (name, n = 250000) => `
global _queue_ms
import asyncio, time
_loop = asyncio.get_event_loop()
_sink = {}
async def _left():
    try:
        await asyncio.sleep(10)
    except BaseException:
        pass
asyncio.ensure_future(_left()).set_name("${name}")
await asyncio.sleep(0)
_queue_started = time.monotonic()
for _ in range(${n}):
    _loop.call_soon(_sink.clear)
_queue_ms = (time.monotonic() - _queue_started) * 1000
"queued"`;

test("a flood of queued callbacks is cut at the deadline: the spend returns within its bound and the cell is refused, naming both", { skip, timeout: 60000 }, async () => {
    const control = await cell(FLOOD("ordinary-leftover", 0));
    assert.deepEqual([control.error, control.value], [null, "queued"], "control: an ordinary leftover is spent and the value returned");
    const r = await cell(FLOOD("flooded-leftover"));
    // Pin 15's bound: the deadline, plus this run's control slack, plus half the cell's queueing time (250 ms floor).
    // The cell times its own queueing loop; a quiet 250k row queues in a few hundred ms and the floor covers it.
    assert.ok(Number.isFinite(r.queueMs) && r.queueMs >= 0, `the cell must report its queueing time, got ${r.queueMs}`);
    const residualMs = Math.max(250, r.queueMs / 2);
    const allowedSpendMs = 1000 + control.spendMs + residualMs;
    console.log(`  spend with 250000 queued callbacks: ${r.spendMs} ms (control ${control.spendMs} ms, queueing ${r.queueMs} ms)`);
    assert.ok(r.spendMs < allowedSpendMs,
        `the spend took ${r.spendMs} ms; the 1 s deadline, this run's ${control.spendMs} ms control slack, and pin 15's ${residualMs} ms residual allow ${allowedSpendMs} ms`);
    assert.ok(r.spendMs < 5000, `the queue cut took ${r.spendMs} ms, approaching the 15 s kill instead of cutting promptly`);
    assert.match(r.error, /^RuntimeError: \d+ callbacks this cell queued were dropped at the spend's deadline, so flooded-leftover \(.*_left\) never took its cancel; the result is refused rather than returned beside it\.\n$/);
    assert.equal(r.value, null);
    const next = await cell(`1`);
    assert.deepEqual([next.error, next.value], [null, 1], "the worker and namespace survive; the dropped task is not spent again");
});

test("the largest flood under the kill, with a heavier callback per entry: cut and named, or a MemoryError, never a hang", { skip, timeout: 180000 }, async () => {
    // Pin 15's stress case: 8 s of queueing is the largest flood that fits inside the 15 s kill. Each entry holds its own
    // 256-byte buffer, so the heap is reached sooner than with a shared one. A worker that dies of memory instead is named
    // by the offscreen (python-reap.test.mjs, "a worker that dies of memory"); here the interpreter must either cut and
    // name the flood or raise Python's own MemoryError.
    const heap0 = process.memoryUsage();
    const r = await cell(`
import asyncio, time
_loop = asyncio.get_event_loop()
async def _left():
    try:
        await asyncio.sleep(30)
    except BaseException:
        pass
asyncio.ensure_future(_left()).set_name("heavy-leftover")
await asyncio.sleep(0)
_end = time.monotonic() + 8
_n = 0
while time.monotonic() < _end:
    for _ in range(1000):
        _loop.call_soon(bytearray(256).clear)
    _n += 1000
"queued"`);
    const heap1 = process.memoryUsage();
    console.log(`  heavy flood: spend ${r.spendMs} ms; rss +${heap1.rss - heap0.rss} bytes, JS heap +${heap1.heapUsed - heap0.heapUsed} bytes; ${String(r.error).slice(0, 80)}`);
    assert.match(String(r.error), /callbacks this cell queued were dropped at the spend's deadline, so heavy-leftover|MemoryError/, `got ${JSON.stringify(r).slice(0, 400)}`);
    const next = await cell(`1`);
    assert.deepEqual([next.error, next.value], [null, 1], "the worker and namespace survive");
});

test("a flood with no task left is cut silently when the cancel returns: the value is returned", { skip, timeout: 60000 }, async () => {
    const r = await cell(`
import asyncio
_loop = asyncio.get_event_loop()
for _ in range(250000):
    _loop.call_soon(dict.clear, {})
"done"`);
    assert.deepEqual([r.error, r.value], [null, "done"]);
});

/** A cell that counts what of an earlier cell's it can reach by walking the heap. */
const PROBE = `
import gc, asyncio, contextvars
_found = {"dict": 0, "callback": 0, "context": 0}
for _o in gc.get_objects():
    if type(_o) is dict and _o.get("marker") == "A-SECRET":
        _found["dict"] += 1
    elif isinstance(_o, asyncio.Handle) and getattr(_o, "_callback", None).__class__.__name__ == "builtin_function_or_method" and getattr(_o._callback, "__self__", None).__class__ is dict and _o._callback.__self__.get("marker") == "A-SECRET":
        _found["callback"] += 1
    elif type(_o) is contextvars.Context and any(v == "A-CONTEXT" for v in _o.values()):
        _found["context"] += 1
_found`;

test("the next cell reaches none of what the cut dropped: no callable, no context, nothing they held", { skip, timeout: 60000 }, async () => {
    const a = await cell(`
import asyncio, contextvars
_loop = asyncio.get_event_loop()
_cv = contextvars.ContextVar("ml_probe")
def _queue():
    secret = {"marker": "A-SECRET"}
    _cv.set("A-CONTEXT")
    # Under the monitoring tool a C callback raises no event, so 100000 of them ran inside the budget (measured); a
    # million are cut, as are 400000.
    for _ in range(1000000):
        _loop.call_soon(secret.clear)
async def _left():
    try:
        await asyncio.sleep(10)
    except BaseException:
        pass
asyncio.ensure_future(_left()).set_name("reach-leftover")
await asyncio.sleep(0)
_queue()
del _queue, _cv
"queued"`);
    assert.match(String(a.error), /callbacks this cell queued were dropped at the spend's deadline/, "the flood was cut (else this proves nothing)");
    const b = await cell(PROBE);
    assert.deepEqual(b.value, { dict: 0, callback: 0, context: 0 });
    // Positive control: the same walk finds a context and a dict that are still alive.
    const held = await cell(`
import contextvars
_keep_cv = contextvars.ContextVar("ml_probe_held")
_keep_ctx = contextvars.copy_context()
_keep_ctx.run(_keep_cv.set, "A-CONTEXT")
_keep_dict = {"marker": "A-SECRET"}
${PROBE}`);
    assert.deepEqual([held.value.dict, held.value.context], [1, 1], `control: the walk finds what is alive, got ${JSON.stringify(held.value)}`);
    await cell(`del _keep_cv, _keep_ctx, _keep_dict\n1`);
});

test("the dropped task's handler never runs: not in the spend, not when a later cell collects it", { skip, timeout: 60000 }, async () => {
    const r = await cell(`
import asyncio, sys, types
_m = types.ModuleType("_sq_ran")
_m.ran = []
sys.modules["_sq_ran"] = _m
async def _left():
    try:
        await asyncio.sleep(10)
    except BaseException:
        _m.ran.append("handler")
    finally:
        _m.ran.append("finally")
asyncio.ensure_future(_left()).set_name("handler-leftover")
await asyncio.sleep(0)
_loop = asyncio.get_event_loop()
for _ in range(250000):
    _loop.call_soon(dict.clear, {})
"queued"`);
    assert.match(String(r.error), /handler-leftover .* never took its cancel/);
    const later = await cell(`import gc, sys\ngc.collect()\nsys.modules["_sq_ran"].ran`);
    assert.deepEqual(later.value, []);
});

test("the dropped task's coroutine is closed in the spend, before anything collects it, with none of its handlers run", { skip, timeout: 60000 }, async () => {
    const r = await cell(`
import asyncio, sys, types
_m = types.ModuleType("_sq_closed")
_m.ran = []
sys.modules["_sq_closed"] = _m
async def _left():
    try:
        await asyncio.sleep(10)
    except BaseException:
        _m.ran.append("handler")
    finally:
        _m.ran.append("finally")
_m.coro = _left()
asyncio.ensure_future(_m.coro).set_name("closed-leftover")
await asyncio.sleep(0)
_loop = asyncio.get_event_loop()
for _ in range(1000000):
    _loop.call_soon(dict.clear, {})
"queued"`);
    assert.match(String(r.error), /closed-leftover .* never took its cancel/, "the cut dropped the task's cancel (else this proves nothing)");
    // No gc.collect(): the cell still holds the coroutine, so only the spend's close() can have ended it.
    const later = await cell(`import sys, inspect\n_m = sys.modules["_sq_closed"]\n[inspect.getcoroutinestate(_m.coro), _m.coro.cr_frame is None, _m.ran]`);
    assert.deepEqual(later.value, ["CORO_CLOSED", true, []]);
});

test("a cell that rebinds webloop's scheduler does not hold the cancel: the cancel puts the queue back first", { skip, timeout: 60000 }, async () => {
    const r = await cell(`
import asyncio, pyodide.webloop as _w
async def _left():
    try:
        await asyncio.sleep(10)
    except BaseException:
        pass
asyncio.ensure_future(_left()).set_name("rebind-leftover")
await asyncio.sleep(0)
_w.scheduleCallback = lambda *a: None
"rebound"`);
    assert.deepEqual([r.error, r.value], [null, "rebound"], "the leftover was spent through the queue");
    assert.ok(r.spendMs < 1500, `the spend took ${r.spendMs} ms`);
    const next = await cell(`import asyncio\nawait asyncio.sleep(0)\n2`);
    assert.deepEqual([next.error, next.value], [null, 2], "the loop works for the next cell");
});

// --- a callback the cancel cut: what its frame held ---
// The cancel raises on every line, backward jump and function start past the deadline, so a handler that spins cannot
// hold the spend. The same rule stops every handler in the cut frame at its first event, a `with`'s exit included: it
// starts on the `with` line, which raises again before `__exit__` is called. Measured on 35bd1d69 and c582a1f3 alike, so
// the gh-152375 fix in the core does not change it.

const CUT_HOLDS = "open: the spend raises on every event past its deadline, so a cut callback's `with` exit never runs and the lock stays held for the next cell (on every core; not gh-152375). Wanted: the locks and context managers the cut frames held are released, while a spinning handler still cannot hold the spend";

/** A cell that leaves a task asleep and queues `body` as a plain callback, spinning inside `with _m.lock:`. */
const CUT_WITH = (name, body) => `
import asyncio, sys, types, threading
_m = types.ModuleType("_ml_cut_with")
_m.lock = threading.Lock()
sys.modules["_ml_cut_with"] = _m
def _cb():
    ${body}
async def _left():
    try:
        await asyncio.sleep(10)
    except BaseException:
        pass
asyncio.ensure_future(_left()).set_name("${name}")
await asyncio.sleep(0)
asyncio.get_event_loop().call_soon(_cb)
"queued"`;

/**
 * Run `cutCell`, then read the lock from the next cell. The cut callback's SpendLate rejects the promise the loop's
 * scheduler holds, which nothing awaits: the worker ignores it (python-worker.ts `onUncaught` acts only on a dead
 * interpreter), so the row collects the rejections and asserts each is that SpendLate. node:test's own listener is set
 * aside meanwhile: it failed the row mid-spend and started the next row while this one's hooks were still on.
 */
async function cutThenLock(cutCell) {
    const thrown = [];
    const onErr = (e) => thrown.push(e?.type ?? String(e?.message ?? e));
    const runner = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", onErr);
    try {
        const a = await cell(cutCell);
        assert.match(String(a.error), /callbacks this cell queued were dropped at the spend's deadline/, "the spin was cut (else this proves nothing)");
        const b = await cell(LOCK_STATE);
        await new Promise((r) => realSetTimeout(r, 50));
        return { b, thrown };
    } finally {
        process.off("unhandledRejection", onErr);
        for (const l of runner) process.on("unhandledRejection", l);
    }
}

const LOCK_STATE = `import sys\n_m = sys.modules.pop("_ml_cut_with")\n[_m.lock.locked(), _m.lock.acquire(timeout=0)]`;

test("a callback cut inside `with lock:` releases the lock: the next cell acquires it", { skip, timeout: 60000, todo: CUT_HOLDS }, async () => {
    const { b, thrown } = await cutThenLock(CUT_WITH("cut-with", `with _m.lock:\n        while True: pass`));
    assert.ok(thrown.every((t) => t === "_MlSpendLate"), `only the cut's own SpendLate reached the process: ${JSON.stringify(thrown)}`);
    assert.deepEqual([b.error, b.value], [null, [false, true]], "the lock is free and the next cell takes it");
});

test("a callback cut inside a try/finally inside `with lock:` releases the lock too", { skip, timeout: 60000, todo: CUT_HOLDS }, async () => {
    const { b, thrown } = await cutThenLock(CUT_WITH("cut-with-try", `with _m.lock:\n        try:\n            while True:\n                pass\n        finally:\n            _m.lock.locked()`));
    assert.ok(thrown.every((t) => t === "_MlSpendLate"), `only the cut's own SpendLate reached the process: ${JSON.stringify(thrown)}`);
    assert.deepEqual([b.error, b.value], [null, [false, true]], "the lock is free and the next cell takes it");
});

test("after a callback the cancel cut, the spend is disarmed: no monitoring tool, trace or profile hook, and plain Python runs", { skip, timeout: 60000 }, async () => {
    const STATE = `import sys\n[[sys.monitoring.get_tool(i), sys.monitoring.get_events(i)] for i in range(6)] + [sys.gettrace() is None, sys.getprofile() is None]`;
    const CLEAN = [...Array(6)].map(() => [null, 0]).concat([true, true]);
    const pre = await cell(STATE);
    assert.deepEqual(pre.value, CLEAN, "control: nothing is armed before the cut");
    const { b, thrown } = await cutThenLock(CUT_WITH("cut-disarm", `with _m.lock:\n        while True: pass`));
    assert.ok(thrown.every((t) => t === "_MlSpendLate"), `only the cut's own SpendLate reached the process: ${JSON.stringify(thrown)}`);
    assert.equal(b.error, null);
    // Outside the harness: a hook left on past the deadline would raise SpendLate on this first line.
    assert.equal(py.runPython("1 + 1"), 2);
    assert.deepEqual((await cell(STATE)).value, CLEAN);
});

// --- whose code runs ---

test("an entry runs as the cell that queued it, whichever cell ran last", () => {
    const { q, pump, fifo } = fakeQueue();
    const ran = [];
    const as = (n) => () => ran.push([n, q.cell()]);
    q.enter(7); q.schedule(as(7)); q.hop(as(7));
    q.enter(8); q.schedule(as(8));
    q.enter(0); q.schedule(as(0));
    assert.equal(fifo.length, 4);
    pump();
    assert.deepEqual(ran, [[7, 7], [7, 7], [8, 8], [0, 0]]);
});

test("the cancel's chain runs as the cell it cancels", () => {
    const { q, pump } = fakeQueue();
    const seen = [];
    q.enter(7);
    q.mark(1);
    q.turn(Object.assign(() => { seen.push(q.cell()); q.schedule(Object.assign(() => { seen.push(q.cell()); q.hop(() => seen.push(q.cell())); }, { destroy() {} })); }, { destroy() {} }));
    q.enter(0);
    pump();
    assert.deepEqual(seen, [7, 7, 7]);
});

test("the number is cleared CLEAR_TURNS microtasks after the entry, and an earlier entry's clearing leaves a later one's", () => {
    const soon = [];
    const q = makeSpendQueue(() => {}, () => {}, () => 0, (cb) => soon.push(cb));
    const turns = (n) => { for (let i = 0; i < n; i++) for (const cb of soon.splice(0)) cb(); };
    q.enter(7);
    turns(CLEAR_TURNS - 1);
    assert.equal(q.cell(), 7);
    q.enter(8);
    turns(CLEAR_TURNS - 1);
    assert.equal(q.cell(), 8);
    turns(1);
    assert.equal(q.cell(), 0);
    assert.equal(soon.length, 0, "the clearing ends");
});

// --- what a cell left running ---

test("a later cell's cancel cuts its own entries and nobody's, and never a kept cell's", () => {
    const { q, pump, cb, at } = fakeQueue();
    const ran = [];
    q.enter(7); q.schedule(cb("7", ran)); q.keep(7, () => {});
    q.enter(8); q.schedule(cb("8 before", ran));
    q.enter(0); q.schedule(cb("nobody", ran));
    q.enter(8); q.mark(1);
    at(1001);
    q.schedule(cb("8 after", ran));
    assert.equal(q.done(), 2, "the deadline's count: 8's first and nobody's");
    assert.equal(q.open(7), 1);
    assert.equal(q.open(8), 0);
    pump();
    assert.deepEqual(ran, ["7"]);
});

test("a dropped cell's entries never run, whoever is running, and another kept cell's do", async () => {
    const { q, pump, cb, released } = fakeQueue();
    const ran = [];
    for (const n of [7, 8]) { q.enter(n); q.schedule(cb(String(n), ran)); q.keep(n, () => {}); }
    assert.equal(q.drop(7), 1);
    const swept = q.sweep();
    pump();
    await swept;
    assert.deepEqual(ran, ["8"]);
    assert.deepEqual(released, ["destroy 7"]);
    q.enter(9);
    assert.equal(q.done(), 0);
});

test("a cut callback is told apart from one a kept cell still has queued", () => {
    const { q, cb } = fakeQueue();
    const mine = cb("7", []), its = cb("8", []);
    q.enter(7); q.schedule(mine); q.keep(7, () => {});
    q.enter(8); q.schedule(its);
    q.done();
    assert.deepEqual([q.isDoomed(mine), q.isDoomed(its)], [false, true]);
});

test("a kept cell is quiet once its code stopped with nothing queued: not while an entry waits, not while its code may still queue one", () => {
    const soon = [], fifo = [];
    const q = makeSpendQueue((f) => fifo.push(f), () => {}, () => 0, (f) => soon.push(f));
    const settle = () => { while (soon.length) soon.shift()(); };
    let quiet = 0;
    q.enter(7);
    q.schedule(Object.assign(() => q.schedule(Object.assign(() => {}, { destroy() {} })), { destroy() {} }));
    q.keep(7, () => { quiet++; });
    settle();
    assert.equal(quiet, 0, "its first entry waits");
    fifo.shift()();
    settle();
    assert.equal(quiet, 0, "the entry queued another");
    fifo.shift()();
    assert.equal(quiet, 0, "the Python behind an entry starts microtasks later and may queue");
    settle();
    assert.equal(quiet, 1);
    // Another cell's turn taking over is the end of its code too: each loop entry's microtasks are over before the next.
    q.enter(7); q.enter(8);
    assert.equal(quiet, 2);
});

test("no object of a cell's Python leads to the number: neither what sets it nor what reads it", { skip, timeout: 120000 }, async () => {
    const q = installSpendQueue(py);   // the realm's own, installed at boot
    const secret = new Set([q, q.enter, q.cell, enterCell, cellNow]);
    const met = { proxies: 0, objects: new Set(), secret: 0, routes: new Set() };
    const look = (route, root) => {
        met.proxies++;
        met.routes.add(route);
        const todo = [root];
        while (todo.length) {
            const o = todo.pop();
            if (o === null || (typeof o !== "object" && typeof o !== "function") || met.objects.has(o)) continue;
            met.objects.add(o);
            if (secret.has(o)) met.secret++;
            todo.push(Object.getPrototypeOf(o));
            for (const k of Reflect.ownKeys(o)) {
                const d = Object.getOwnPropertyDescriptor(o, k);
                if (d) todo.push(d.value, d.get, d.set);
            }
        }
    };
    py.globals.set("_look", look);
    try {
        const r = await cell(`
import gc, sys, ctypes
isproxy = lambda o: any(c.__name__ == "JsProxy" for c in type(o).__mro__)
seen = {}
def take(route, o):
    if isproxy(o) and id(o) not in seen:
        seen[id(o)] = o
        _look(route, o)
for o in gc.get_objects():
    take("gc", o)
    for x in gc.get_referents(o): take("gc", x)
for m in ("js", "pyodide_js"):
    try: take("import", __import__(m))
    except BaseException: pass
for m in list(sys.modules.values()):
    for v in list(getattr(m, "__dict__", {}).values()): take("modules", v)
for i in list(seen): _look("ctypes", ctypes.cast(i, ctypes.py_object).value)
len(seen)`);
        assert.equal(r.error, null);
        assert.ok(r.value > 0 && met.routes.size >= 2, `proxies were found: ${r.value} by ${[...met.routes]}`);
        assert.ok(met.objects.has(q.schedule), "control: the walk reaches the scheduler Python does hold");
        assert.equal(met.secret, 0);
    } finally { py.globals.delete("_look"); }
});

test("a cell that waits for what the last one's cut left has its number from its first line", { skip, timeout: 60000 }, async () => {
    const seen = [];
    py.globals.set("_number", () => seen.push(cellNow()));
    try {
        await cell(`import asyncio\nfor i in range(5000): asyncio.get_running_loop().call_later(20, print)`, 7);
        assert.ok(installSpendQueue(py).doomed() > 0, "the first cell left something to release (else this proves nothing)");
        assert.equal((await cell("_number()", 8)).error, null);
        assert.deepEqual(seen, [8]);
    } finally { py.globals.delete("_number"); }
});

test("code behind a promise nobody marked has no number once the cell's own turn is over, and its call is refused", { skip, timeout: 60000 }, async () => {
    const posted = [];
    const wire = makeCellWire({ cellNow, enter: enterCell, post: (m) => posted.push(m), bytesOut: (b) => b });
    for (const n of [7, 8]) wire.open(n, { bind() {}, carried() {} });
    const unmarked = () => new Promise((done) => realSetTimeout(() => { enterCell(8); realSetTimeout(() => done(1), 5); }, 5));
    const marked = () => new Promise((done) => realSetTimeout(() => { enterCell(7); done(1); }, 5));
    for (const [name, f] of [["_unmarked", unmarked], ["_marked", marked], ["_call", (seq) => { void wire.send(JSON.stringify({ seq, call: "x" })).then((a) => answers.push(JSON.parse(a))); }]]) py.globals.set(name, f);
    const answers = [];
    try {
        const r = await cell(`await _marked(); _call(1); await _unmarked(); _call(2)`, 7);
        assert.equal(r.error, null);
        await new Promise((ok) => realSetTimeout(ok, 5));
        assert.deepEqual(posted.map((m) => m.id), [7], "control: the marked one goes out as its cell");
        assert.deepEqual(answers, [{ seq: 2, error: { code: "Refused", message: NO_CELL } }]);
    } finally { for (const n of ["_unmarked", "_marked", "_call"]) py.globals.delete(n); }
});

test("a resume later than CLEAR_TURNS is refused, and never goes out as the cell that runs next", { skip, timeout: 60000 }, async () => {
    const posted = [], answers = [], next = [];
    const wire = makeCellWire({ cellNow, enter: enterCell, post: (m) => posted.push([m.id, m.mlCall.seq]), bytesOut: (b) => b });
    for (const n of [7, 8]) wire.open(n, { bind() {}, carried() {} });
    // Cell 7's answer is handed over, its resume takes `turns` more microtasks, and cell 8's turn is already queued behind it.
    const resume = (turns) => new Promise((done) => realSetTimeout(() => {
        enterCell(8);
        installSpendQueue(py).schedule(Object.assign(() => next.push(cellNow()), { destroy() {} }));
        enterCell(7);
        const step = (left) => { if (left > 0) queueMicrotask(() => step(left - 1)); else done(1); };
        step(turns);
    }, 5));
    const call = (seq) => { void wire.send(JSON.stringify({ seq, call: "x" })).then((a) => answers.push(JSON.parse(a))); };
    py.globals.set("_resume", resume); py.globals.set("_call", call);
    try {
        const r = await cell(`await _resume(${CLEAR_TURNS - 8}); _call(1); await _resume(${CLEAR_TURNS + 8}); _call(2)`, 7);
        assert.equal(r.error, null);
        await new Promise((ok) => realSetTimeout(ok, 5));
        assert.deepEqual(next, [8, 8], "cell 8's turns ran, as cell 8");
        assert.deepEqual(posted, [[7, 1]], "control: the one in time goes out as its cell; the late one is not posted");
        assert.deepEqual(answers, [{ seq: 2, error: { code: "Refused", message: NO_CELL } }]);
    } finally { py.globals.delete("_resume"); py.globals.delete("_call"); }
});
