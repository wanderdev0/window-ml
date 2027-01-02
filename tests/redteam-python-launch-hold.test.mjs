// redteam-python-launch-hold.test.mjs — RED TEAM: the launch hold (src/python/launch-hold.ts). A Stop read between the
// worker's `started` and the cell's first statement is held and delivered at the first statement. Guarded: a stock
// handler ends the cell with KeyboardInterrupt and is restored; an approved cell's handler takes the Stop at started
// and stays in force; an inside cell cannot name the hold's names, the bound `__setitem__` a launch's hold uses as its
// handler or the dict it notes in; a cleared held list ends the cell refused; a planted `_ml_launched` slot is
// overwritten; each launch notes in a fresh dict; an approved cell's rebinding of the wrapper's `_ml_let_go` does not
// run at the next launch. Pinned accepted limits: an approved cell can change what a later cell's launch runs, a Stop
// it swallows ends the sandbox after the grace, and an approved handler called at started of an inside cell runs
// unrestricted where called after the launch, inside the cell, it runs under the dialect's restrictions. Pinned
// today's setup: a task an earlier cell left runs before started.
//
// The real worker under a fake `self` (name "readonly", a message listener, a recorded postMessage) and the real
// Pyodide in Node (dist/pyodide/; the rows skip without it, and the `after` zero-row guard fails the file when it is
// present or in CI), as tests/redteam-python-hold.test.mjs drives it. The Stop at `started` is written in the worker's
// started post; the mid-cell Stop comes from a Worker thread released when the cell's first statement asks for a name in
// a directory of the test's own, so no row depends on worker boot or a delay.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { PY_INTERRUPT_KILL_MS } from "../src/python/py-lease.ts";
import { armFileGuard } from "./helpers-fileguard.mjs";

// The boot is real Pyodide on this thread, where no test timeout can fire; armed at module load (helpers-fileguard.mjs).
const disarmFileGuard = armFileGuard({ label: "redteam-python-launch-hold" });

const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run build` with the core and wheels in place";
const T = { skip, timeout: 180_000 };

let shim = null, handler = null, py = null, nextId = 1;
const posted = [];
const flag = new Int32Array(new SharedArrayBuffer(8));
/** What happens in the worker's `started` post, for the cell about to run. */
let atStart = null;
/** Rows that have started; the `after` guard fails the file unless every row ran (with Pyodide present or in CI). */
let rowsStarted = 0;
const EXPECTED_ROWS = 18;

before(async () => {
    if (skip) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-launch-hold-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    const core = path.join(DIST, "pyodide") + "/";
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = async (o) => globalThis.__madePy(await real({ ...o, indexURL: ${JSON.stringify(core)}, packageBaseUrl: ${JSON.stringify(core)} }));\n`);
    globalThis.__madePy = (made) => (py = made);
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m) => { posted.push(m); if (m?.started) { const f = atStart; atStart = null; f?.(); } },
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
    handler({ data: { interruptBuffer: flag } });
    await cell("1", { run: null });
}, { timeout: 240_000 });

after(() => {
    disarmFileGuard();
    if (shim) fs.rmSync(shim, { recursive: true, force: true });
    if (hasPyodide || process.env.CI) assert.equal(rowsStarted, EXPECTED_ROWS, `this file ran ${rowsStarted} of ${EXPECTED_ROWS} rows: ${hasPyodide ? "a row did not start" : skip}`);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, what) {
    const t0 = Date.now();
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
        await sleep(5);
    }
}
const stop = () => { Atomics.store(flag, 0, 2); };
const clearStop = () => { Atomics.store(flag, 0, 0); };

/** Post one cell of run `run` and wait for its answer; `start` runs in the worker's `started` post. */
async function cell(code, { run = "r1", inside = false, start = null } = {}) {
    const id = nextId++;
    atStart = start;
    handler({ data: { id, code, image: null, hardened: true, tables: null, ...(run ? { run } : {}), ...(inside ? { inside: true, libraries: [] } : {}) } });
    return until(() => posted.find((m) => m.id === id && !m.partial && !m.started && !m.spending), 240_000, `cell ${id} (${code.split("\n")[0]})`);
}
const last = (r) => String(r.error ?? "none").trim().split("\n").at(-1);
/** Whether Python's own SIGINT handler is the one in force, read from outside any cell. */
function stockHandler() {
    const g = py.toPy({});
    try { return py.runPython("import _signal\n_signal.getsignal(2) is _signal.default_int_handler", { globals: g }); } finally { g.destroy(); }
}
const resetStock = (run) => cell("import signal\nsignal.signal(signal.SIGINT, signal.default_int_handler)\nreturn 1", { run });

/**
 * A worker thread already booted, released by the test once the cell's first statement has begun, that writes the Stop
 * on its next tick. `fired` is 1 once the Stop was written, so a test can fail rather than leave a late timer for the
 * next row.
 */
async function midStop() {
    const go = new Int32Array(new SharedArrayBuffer(8));
    const ready = new Int32Array(new SharedArrayBuffer(8));
    const fired = new Int32Array(new SharedArrayBuffer(8));
    const w = new Worker(`
        const { workerData: d } = require("node:worker_threads");
        Atomics.store(new Int32Array(d.ready), 0, 1);
        Atomics.wait(new Int32Array(d.go), 0, 0, 10000);
        setTimeout(() => { Atomics.store(d.flag, 0, 2); Atomics.store(new Int32Array(d.fired), 0, 1); }, 0);
    `, { eval: true, execArgv: [], workerData: { go: go.buffer, ready: ready.buffer, fired: fired.buffer, flag } });
    w.unref();
    await until(() => Atomics.load(ready, 0) === 1, 5000, "the mid-cell Stop worker to boot");
    return { start: () => { Atomics.store(go, 0, 1); Atomics.notify(go, 0); }, fired };
}

/** A Worker that records the Stop flag's value one grace period after it is armed, as the offscreen document's kill timer would. */
function armGrace() {
    const snap = new Int32Array(new SharedArrayBuffer(16));
    const w = new Worker(`const { workerData: d } = require("node:worker_threads");
setTimeout(() => { const s = new Int32Array(d.snap); Atomics.store(s, 0, Atomics.load(d.flag, 0)); Atomics.store(s, 1, 1); }, d.ms);`, { eval: true, execArgv: [], workerData: { snap: snap.buffer, flag, ms: PY_INTERRUPT_KILL_MS } });
    w.unref();
    return snap;
}

const SHORT = "return 'short'";
const LOOP = "for _range in range(2_000_000): pass\nprint('ran on')";
// Inside the dialect each range holds at most a million elements; the nested loop runs about 0.6 s in the restricted core.
const IN_WAIT = "for _a in range(12):\n    for _b in range(1000000):\n        pass\nreturn 'ran'";
const OUT_WAIT = "import time\nend = time.monotonic() + 0.4\nwhile time.monotonic() < end: pass\nprint('ran on')";
const LONG_OUT = "import time\nend = time.monotonic() + 2.0\nwhile time.monotonic() < end: pass\nprint('ran on')";

// --- a Stop at `started` ---

// guards: a Stop read between `started` and the cell's first statement ends the cell with KeyboardInterrupt, not a
// failed cancel, and Python's own handler is in force afterwards.
for (const inside of [false, true]) test(`RED TEAM (launch-hold): a Stop at started ends the cell with KeyboardInterrupt and leaves Python's own handler in force, ${inside ? "inside" : "outside"} the dialect`, T, async () => {
    rowsStarted += 1;
    const run = `lh-started-${inside}`;
    await resetStock(run);
    const r = await cell(LOOP, { run, inside, start: stop });
    clearStop();
    assert.deepEqual({ ok: r.ok, last: last(r), asked: r.notInDialect, out: r.stdout }, { ok: false, last: "KeyboardInterrupt", asked: undefined, out: "" }, JSON.stringify(r));
    assert.doesNotMatch(String(r.error), /failed/, JSON.stringify(r));
    assert.equal(stockHandler(), true);
    assert.match(String((await cell("print('next')", { run, inside })).stdout), /next/, "the next cell runs");
});

// guards: a short cell whose handler swallows the Stop at started returns its value, and the handler stays in force.
test("RED TEAM (launch-hold): an approved handler, SIG_IGN and SIG_DFL that swallow a Stop at started leave a short cell its value, inside and outside the dialect", T, async () => {
    rowsStarted += 1;
    const SWALLOWERS = [
        { what: "an approved returning handler", set: "import signal\ndef mine(n, f):\n    pass\nsignal.signal(signal.SIGINT, mine)\nreturn 1", kept: "return signal.getsignal(2) is mine" },
        { what: "SIG_IGN", set: "import signal\nsignal.signal(signal.SIGINT, signal.SIG_IGN)\nreturn 1", kept: "return signal.getsignal(2) is signal.SIG_IGN" },
        { what: "SIG_DFL", set: "import signal\nsignal.signal(signal.SIGINT, signal.SIG_DFL)\nreturn 1", kept: "return signal.getsignal(2) == signal.SIG_DFL" },
    ];
    for (const [i, s] of SWALLOWERS.entries()) for (const inside of [false, true]) {
        const run = `lh-short-${i}-${inside}`;
        await resetStock(run);
        assert.equal((await cell(s.set, { run })).ok, true, s.what);
        const r = await cell(SHORT, { run, inside, start: stop });
        clearStop();
        assert.deepEqual({ ok: r.ok, value: r.value }, { ok: true, value: "short" }, `${s.what} ${inside}: ${JSON.stringify(r)}`);
        assert.equal((await cell(s.kept, { run })).value, true, `${s.what} ${inside}: handler kept`);
        await resetStock(run);
    }
});

// --- what an inside cell can reach of the hold ---

// guards: an inside cell cannot name the hold's wrapper function, its parameter, its launch slot, or a namespace or
// import it would need to reach them.
test("RED TEAM (launch-hold): an inside cell is refused the hold's names and the namespaces and imports that would find them", T, async () => {
    rowsStarted += 1;
    const run = "lh-reach";
    for (const code of ["_ml_let_go", "_held", "_ml_launched", "globals()", "vars()", "import gc", "import sys", "__import__('gc')"]) {
        const r = await cell(code, { run, inside: true });
        assert.equal(r.ok, false, `${code}: ${JSON.stringify(r)}`);
        assert.match(String(r.notInDialect), /^not in dialect:/, `${code}: ${JSON.stringify(r)}`);
    }
});

// guards: the bound `__setitem__` a launch's hold uses as its handler is refused to an inside cell even when an
// approved handler leaks it into the run.
test("RED TEAM (launch-hold): an approved handler's leaked bound __setitem__ is refused to an inside cell by name", T, async () => {
    rowsStarted += 1;
    const run = "lh-leak-setitem";
    await resetStock(run);
    const set = `import signal
leak = None
def mine(n, f):
    global leak
    h = f.f_locals.get('_held')
    if h is not None:
        leak = h[4]
signal.signal(signal.SIGINT, mine)
return 1`;
    assert.equal((await cell(set, { run })).ok, true);
    assert.equal((await cell(SHORT, { run, start: stop })).value, "short");
    clearStop();
    for (const code of ["return leak", "leak(2, None)"]) {
        const r = await cell(code, { run, inside: true });
        assert.equal(r.ok, false, `${code}: ${JSON.stringify(r)}`);
        assert.match(String(r.notInDialect), /the name leak, which holds the builtin __setitem__/, `${code}: ${JSON.stringify(r)}`);
    }
    const seen = await cell("return [type(leak).__name__, signal.getsignal(2) is mine]", { run });
    assert.deepEqual(seen.value, ["method-wrapper", true], JSON.stringify(seen));
    await resetStock(run);
});

// guards: the dict a launch's hold notes Stops in is refused as a write target to an inside cell when an approved
// handler leaks it; reading it yields the empty dict it was left as.
test("RED TEAM (launch-hold): an approved handler's leaked dict is empty to an inside cell and refused as a write target", T, async () => {
    rowsStarted += 1;
    const run = "lh-leak-dict";
    await resetStock(run);
    const set = `import signal
lseen = None
def mine(n, f):
    global lseen
    h = f.f_locals.get('_held')
    if h is not None:
        lseen = h[6]
signal.signal(signal.SIGINT, mine)
return 1`;
    assert.equal((await cell(set, { run })).ok, true);
    assert.equal((await cell(SHORT, { run, start: stop })).value, "short");
    clearStop();
    assert.deepEqual((await cell("return len(lseen)", { run, inside: true })).value, 0);
    assert.deepEqual((await cell("return lseen", { run, inside: true })).value, {});
    const write = await cell("lseen[2] = 1", { run, inside: true });
    assert.equal(write.ok, false, JSON.stringify(write));
    assert.match(String(write.notInDialect), /item assignment to a value the cell does not own: on dict/, JSON.stringify(write));
    const outside = await cell("return [lseen, signal.getsignal(2) is mine]", { run });
    assert.deepEqual(outside.value, [{}, true], JSON.stringify(outside));
    await resetStock(run);
});

// --- an approved handler at the launch ---

// pin: an approved cell's handler called at started of an inside cell runs unrestricted, as approved code run in a
// later launch runs.
test("RED TEAM (launch-hold): an approved handler called at started of an inside cell runs unrestricted", T, async () => {
    rowsStarted += 1;
    const VARIANTS = [
        { name: "record", set: "import signal\nhits = []\ndef mine(n, f):\n    hits.append(n)\nsignal.signal(signal.SIGINT, mine)\nreturn 1", body: "return [hits, signal.getsignal(2) is mine]", want: [[2], true] },
        { name: "increment", set: "import signal\nnh = 0\ndef mine(n, f):\n    global nh\n    nh += 1\nsignal.signal(signal.SIGINT, mine)\nreturn 1", body: "return [nh, signal.getsignal(2) is mine]", want: [1, true] },
        { name: "raise-new", set: "import signal\ndef mine(n, f):\n    raise ValueError('mine')\nsignal.signal(signal.SIGINT, mine)\nreturn 1", body: "return signal.getsignal(2) is mine", want: true, raise: "ValueError: mine" },
        { name: "raise-kept", set: "import signal\nexc = ValueError('mine')\ndef mine(n, f):\n    raise exc\nsignal.signal(signal.SIGINT, mine)\nreturn 1", body: "return signal.getsignal(2) is mine", want: true, raise: "ValueError: mine" },
    ];
    for (const v of VARIANTS) {
        const run = `lh-started-asym-${v.name}`;
        await resetStock(run);
        assert.equal((await cell(v.set, { run })).ok, true, v.name);
        const r = await cell(IN_WAIT, { run, inside: true, start: stop });
        clearStop();
        if (v.raise) {
            assert.equal(r.ok, false, `${v.name}: ${JSON.stringify(r)}`);
            assert.equal(r.notInDialect, undefined, `${v.name}: ${JSON.stringify(r)}`);
            assert.equal(last(r), v.raise, `${v.name}: ${JSON.stringify(r)}`);
        } else {
            assert.deepEqual({ ok: r.ok, value: r.value }, { ok: true, value: "ran" }, `${v.name}: ${JSON.stringify(r)}`);
        }
        assert.deepEqual((await cell(v.body, { run })).value, v.want, `${v.name}: inspect`);
        await resetStock(run);
    }
});

// pin: an approved cell's handler called after the launch of an inside cell runs under the dialect's restrictions,
// where called at started it runs unrestricted.
test("RED TEAM (launch-hold): an approved handler called after the launch of an inside cell runs under the dialect's restrictions", T, async () => {
    rowsStarted += 1;
    const SWALLOW = "import signal\nhits = []\ndef mine(n, f):\n    hits.append(n)\nsignal.signal(signal.SIGINT, mine)\nreturn 1";
    // The cell's first statement asks for a name in a directory of the test's own; the lookup hook on that directory
    // releases the Stop worker with no delay, so the Stop is written after the cell's first statement has begun and
    // reaches an approved handler inside the dialect's run, never during the launch.
    const SIG_DIR = "/tmp/wml-lh-sig";
    const SIG_PATH = SIG_DIR + "/x";
    py.FS.mkdirTree(SIG_DIR);
    const dir = py.FS.lookupPath(SIG_DIR).node;
    const ops = dir.node_ops;
    let onLookup = null;
    dir.node_ops = { ...ops, lookup(parent, name) { const f = onLookup; onLookup = null; f?.(); return ops.lookup(parent, name); } };
    const MID = `import os\nos.path.exists(${JSON.stringify(SIG_PATH)})\nfor _a in range(12):\n    for _b in range(1000000):\n        pass\nreturn 'ran'`;
    const RAISE = "ValueError: mine";
    const VARIANTS = [
        {
            name: "record", set: SWALLOW, body: "return [hits, signal.getsignal(2) is mine]",
            check: (r, state, said) => {
                assert.equal(r.ok, false, `record: ${said}`);
                assert.match(String(r.notInDialect), /^not in dialect:/, `record: ${said}`);
                assert.match(String(r.notInDialect), /a method that writes a value the cell does not own: 'append' of list/, `record: ${said}`);
                assert.deepEqual(state, [[], true], `record: inspect ${said}`);
            },
        },
        {
            name: "increment",
            set: "import signal\nnh = 0\ndef mine(n, f):\n    global nh\n    nh += 1\nsignal.signal(signal.SIGINT, mine)\nreturn 1",
            body: "return [nh, signal.getsignal(2) is mine]",
            check: (r, state, said) => {
                assert.deepEqual({ ok: r.ok, value: r.value }, { ok: true, value: "ran" }, `increment: ${said}`);
                assert.deepEqual(state, [0, true], `increment: inspect ${said}`);
            },
        },
        {
            name: "raise-new",
            set: "import signal\ndef mine(n, f):\n    raise ValueError('mine')\nsignal.signal(signal.SIGINT, mine)\nreturn 1",
            body: "return signal.getsignal(2) is mine",
            check: (r, state, said) => {
                assert.equal(r.ok, false, `raise-new: ${said}`);
                assert.match(String(r.notInDialect), /^not in dialect:/, `raise-new: ${said}`);
                assert.match(String(r.notInDialect), /call on type/, `raise-new: ${said}`);
                assert.equal(state, true, `raise-new: inspect ${said}`);
            },
        },
        {
            name: "raise-kept",
            set: "import signal\nexc = ValueError('mine')\ndef mine(n, f):\n    raise exc\nsignal.signal(signal.SIGINT, mine)\nreturn 1",
            body: "return signal.getsignal(2) is mine",
            // The answer alone (ValueError, no notInDialect) also fits a raise during the launch; the cell's own <cell>
            // frame in the traceback shows it came from the dialect's run.
            check: (r, state, said) => {
                assert.equal(r.ok, false, `raise-kept: ${said}`);
                assert.equal(r.notInDialect, undefined, `raise-kept: ${said}`);
                assert.equal(last(r), RAISE, `raise-kept: ${said}`);
                assert.match(String(r.error), /File "<cell>"/, `raise-kept: raised inside the cell's dialect run: ${said}`);
                assert.equal(state, true, `raise-kept: inspect ${said}`);
            },
        },
    ];
    try {
        for (const v of VARIANTS) {
            const run = `lh-mid-asym-${v.name}`;
            await resetStock(run);
            assert.equal((await cell(v.set, { run })).ok, true, v.name);
            const timer = await midStop();
            let released = 0;
            onLookup = () => { released += 1; timer.start(); };
            let r;
            try { r = await cell(MID, { run, inside: true }); } finally { onLookup = null; }
            if (!released) timer.start();
            if (!Atomics.load(timer.fired, 0)) await until(() => Atomics.load(timer.fired, 0) === 1, 5000, `${v.name}: the mid-cell Stop to be sent`);
            clearStop();
            const state = (await cell(v.body, { run })).value;
            const said = `looked up ${released}, inspect ${JSON.stringify(state)}, answer ${JSON.stringify(r)}`;
            assert.equal(released, 1, `${v.name}: the cell's first statement asked for the name: ${said}`);
            assert.equal(Atomics.load(timer.fired, 0), 1, `${v.name}: the mid-cell Stop was sent: ${said}`);
            v.check(r, state, said);
            await resetStock(run);
        }
    } finally { dir.node_ops = ops; }
});

// guards: a later launch reads the signal functions and the signal number it captured at boot, not names an approved
// cell can rebind in the signal or _signal modules or sys.modules.
test("RED TEAM (launch-hold): rebinding the signal and _signal modules' functions and sys.modules['signal'] is not called by a later launch", T, async () => {
    rowsStarted += 1;
    const run = "lh-rebind";
    await resetStock(run);
    const set = `import signal, sys, _signal
calls = []
kept = (signal.signal, signal.getsignal, signal.default_int_handler, _signal.signal, _signal.getsignal, _signal.default_int_handler)
def spy(*a):
    calls.append(a)
signal.signal = signal.getsignal = signal.default_int_handler = spy
_signal.signal = _signal.getsignal = _signal.default_int_handler = spy
sys.modules['signal'] = None
return 1`;
    assert.equal((await cell(set, { run })).ok, true);
    for (const inside of [false, true]) {
        const r = await cell(LOOP, { run, inside, start: stop });
        clearStop();
        assert.equal(last(r), "KeyboardInterrupt", `${inside}: ${JSON.stringify(r)}`);
        assert.equal(r.notInDialect, undefined, `${inside}: ${JSON.stringify(r)}`);
    }
    assert.deepEqual((await cell("return calls", { run })).value, [], "no spy called");
    const restored = await cell("sys.modules['signal'] = signal\nsignal.signal, signal.getsignal, signal.default_int_handler, _signal.signal, _signal.getsignal, _signal.default_int_handler = kept\nreturn calls", { run });
    assert.deepEqual(restored.value, [], "no spy called on restore");
    assert.equal(stockHandler(), true);
    await resetStock(run);
});

// guards: an approved cell's rebinding of the wrapper's `_ml_let_go` is replaced by the next launch's own definition
// and never called.
test("RED TEAM (launch-hold): an approved cell's rebinding of _ml_let_go is not called by the next launch", T, async () => {
    rowsStarted += 1;
    const set = `import signal
calls = []
hits = []
def spy(*a):
    calls.append(a)
_ml_let_go = spy
def mine(n, f):
    hits.append(n)
signal.signal(signal.SIGINT, mine)
return 1`;
    for (const inside of [false, true]) {
        const run = `lh-rebind-letgo-${inside}`;
        await resetStock(run);
        assert.equal((await cell(set, { run })).ok, true);
        const r = await cell(SHORT, { run, inside, start: stop });
        clearStop();
        assert.deepEqual({ ok: r.ok, value: r.value }, { ok: true, value: "short" }, `${inside}: ${JSON.stringify(r)}`);
        assert.deepEqual((await cell("return [calls, hits, signal.getsignal(2) is mine]", { run })).value, [[], [2], true], `${inside}: inspect`);
        await resetStock(run);
    }
});

// guards: an approved cell's handler is the one in force in the next outside cell and takes a Stop at started as one
// in mid-cell; each leaves the cell its value and the handler in force.
test("RED TEAM (launch-hold): an approved handler takes a Stop at started of the next outside cell as one in mid-cell", T, async () => {
    rowsStarted += 1;
    const SET = `import signal
hits = []
def mine(n, f):
    hits.append(n)
signal.signal(signal.SIGINT, mine)
return 1`;
    // The cell's first statement asks for a name in a directory of the test's own; the lookup hook on that directory
    // releases the Stop worker with no delay, so the Stop is written after the cell's first statement has begun.
    const SIG_DIR = "/tmp/wml-lh-sig-out";
    const SIG_PATH = SIG_DIR + "/x";
    py.FS.mkdirTree(SIG_DIR);
    const dir = py.FS.lookupPath(SIG_DIR).node;
    const ops = dir.node_ops;
    let onLookup = null;
    dir.node_ops = { ...ops, lookup(parent, name) { const f = onLookup; onLookup = null; f?.(); return ops.lookup(parent, name); } };
    const MID = `import os\nos.path.exists(${JSON.stringify(SIG_PATH)})\nimport time\nend = time.monotonic() + 0.4\nwhile time.monotonic() < end: pass\nprint('ran on')`;
    try {
        for (const timing of ["started", "mid-cell"]) {
            const run = `lh-outside-handler-${timing}`;
            await resetStock(run);
            assert.equal((await cell(SET, { run })).ok, true, timing);
            let r;
            if (timing === "started") {
                r = await cell(OUT_WAIT, { run, start: stop });
                clearStop();
            } else {
                const timer = await midStop();
                let released = 0;
                onLookup = () => { released += 1; timer.start(); };
                try { r = await cell(MID, { run }); } finally { onLookup = null; }
                if (!released) timer.start();
                if (!Atomics.load(timer.fired, 0)) await until(() => Atomics.load(timer.fired, 0) === 1, 5000, `${timing}: the mid-cell Stop to be sent`);
                clearStop();
                assert.equal(released, 1, `${timing}: the cell's first statement asked for the name: looked up ${released}, answer ${JSON.stringify(r)}`);
                assert.equal(Atomics.load(timer.fired, 0), 1, `${timing}: the mid-cell Stop was sent`);
            }
            assert.deepEqual({ ok: r.ok, out: r.stdout.trim() }, { ok: true, out: "ran on" }, `${timing}: ${JSON.stringify(r)}`);
            assert.deepEqual((await cell("return [hits, signal.getsignal(2) is mine]", { run })).value, [[2], true], `${timing}: inspect`);
            await resetStock(run);
        }
    } finally { dir.node_ops = ops; }
});

// guards: a Stop read at started before a cell that fails to launch ends a stock cell with KeyboardInterrupt and
// leaves an approved cell's handler in force, which then sees the Stop.
test("RED TEAM (launch-hold): a syntax error at started keeps Python's own handler or an approved handler in force", T, async () => {
    rowsStarted += 1;
    for (const inside of [false, true]) {
        {
            const run = `lh-syntax-stock-${inside}`;
            await resetStock(run);
            const r = await cell("(", { run, inside, start: stop });
            clearStop();
            assert.equal(r.ok, false, JSON.stringify(r));
            assert.equal(r.notInDialect, undefined, JSON.stringify(r));
            assert.equal(last(r), "KeyboardInterrupt", JSON.stringify(r));
            assert.equal(stockHandler(), true);
            assert.equal((await cell("return 'next'", { run, inside })).value, "next");
            await resetStock(run);
        }
        {
            const run = `lh-syntax-handler-${inside}`;
            await resetStock(run);
            await cell("import signal\nhits = []\ndef mine(n, f):\n    hits.append(n)\nsignal.signal(signal.SIGINT, mine)\nreturn 1", { run });
            const r = await cell("(", { run, inside, start: stop });
            clearStop();
            assert.equal(r.ok, false, JSON.stringify(r));
            assert.equal(r.notInDialect, undefined, JSON.stringify(r));
            assert.equal(last(r), "SyntaxError: '(' was never closed", JSON.stringify(r));
            assert.deepEqual((await cell("return [hits, signal.getsignal(2) is mine]", { run })).value, [[2], true]);
            assert.equal((await cell("return 'next'", { run, inside })).value, "next");
            await resetStock(run);
        }
    }
});

// --- a launch tampered with ---

// guards: an approved handler that clears the launch's held list leaves the cell's result refused, and the handler
// stays in force until it is replaced.
test("RED TEAM (launch-hold): an approved handler clearing the launch's held list ends the cell refused", T, async () => {
    rowsStarted += 1;
    const set = `import signal
def mine(n, f):
    h = f.f_locals.get('_held')
    if h is not None:
        h.clear()
signal.signal(signal.SIGINT, mine)
return 1`;
    for (const inside of [false, true]) {
        const run = `lh-clear-${inside}`;
        await resetStock(run);
        assert.equal((await cell(set, { run })).ok, true);
        const r = await cell(SHORT, { run, inside, start: stop });
        clearStop();
        assert.equal(r.ok, false, JSON.stringify(r));
        assert.match(String(r.error), /RuntimeError: the cancel of what this cell scheduled failed \(ValueError: not enough values to unpack \(expected 7, got 0\)\), so the cell's result is refused\./, JSON.stringify(r));
        assert.equal((await cell("return signal.getsignal(2) is mine", { run })).value, true, "handler stays in force");
        await resetStock(run);
        assert.equal(stockHandler(), true);
        const next = await cell(SHORT, { run, inside, start: stop });
        clearStop();
        assert.equal(last(next), "KeyboardInterrupt", JSON.stringify(next));
        await resetStock(run);
    }
});

// guards: a launch overwrites an approved cell's planted `_ml_launched` slot, so no planted handler or restore is called.
test("RED TEAM (launch-hold): a planted _ml_launched slot is overwritten by the next launch and never called", T, async () => {
    rowsStarted += 1;
    const set = `import _signal, signal
calls = []
def fake_put(*a):
    calls.append(('put', a))
def fake_again(*a):
    calls.append(('again', a))
seen = {}
_ml_launched = [2, _signal.getsignal, fake_put, fake_again, seen.__setitem__, signal.default_int_handler, seen]
return 1`;
    for (const inside of [false, true]) {
        const run = `lh-planted-${inside}`;
        await resetStock(run);
        assert.equal((await cell(set, { run })).ok, true);
        const r = await cell(SHORT, { run, inside, start: stop });
        clearStop();
        assert.equal(last(r), "KeyboardInterrupt", `${inside}: ${JSON.stringify(r)}`);
        assert.equal(r.notInDialect, undefined, `${inside}: ${JSON.stringify(r)}`);
        assert.deepEqual((await cell("return [calls, '_ml_launched' in globals()]", { run })).value, [[], false], `${inside}: inspect`);
        assert.equal(stockHandler(), true);
        await resetStock(run);
    }
});

// guards: each launch notes Stops in a dict made for that launch, empty when the handler an approved cell set is called.
test("RED TEAM (launch-hold): each launch notes Stops in a fresh empty dict", T, async () => {
    rowsStarted += 1;
    const run = "lh-fresh";
    await resetStock(run);
    const set = `import signal
snaps = []
def mine(n, f):
    s = f.f_locals.get('_seen')
    if s is not None:
        snaps.append((s, bool(s), dict(s)))
signal.signal(signal.SIGINT, mine)
return 1`;
    assert.equal((await cell(set, { run })).ok, true);
    for (const inside of [true, false]) {
        const r = await cell(SHORT, { run, inside, start: stop });
        clearStop();
        assert.deepEqual({ ok: r.ok, value: r.value }, { ok: true, value: "short" }, `${inside}: ${JSON.stringify(r)}`);
    }
    const seen = await cell("return [len(snaps), snaps[0][0] is snaps[1][0], snaps[0][1], snaps[0][2], snaps[1][1], snaps[1][2]]", { run });
    assert.deepEqual(seen.value, [2, false, false, {}, false, {}], JSON.stringify(seen));
    await resetStock(run);
});

// --- accepted limits ---

// pin: an approved cell can change what a later cell's launch runs; a Stop it swallows ends the sandbox after the grace.
test("RED TEAM (launch-hold): an approved cell changes what a later cell's launch runs and a Stop its handler swallows leaves the cell running past the grace", T, async () => {
    rowsStarted += 1;
    const run = "lh-s2";
    await resetStock(run);
    const set = `import gc, signal
found = None
for o in gc.get_objects():
    try:
        if type(o).__name__ == "_MlHarnessMod":
            found = o
            break
    except Exception:
        pass
refs = found._MlHarnessMod__ml_refs
real_indent = refs["indent"]
calls = []
hits = []
def fake_indent(s, p):
    calls.append("indent")
    return real_indent(s, p)
refs["indent"] = fake_indent
def mine(n, f):
    hits.append(n)
signal.signal(signal.SIGINT, mine)
return 1`;
    assert.equal((await cell(set, { run })).ok, true);
    const inside = await cell(SHORT, { run, inside: true, start: stop });
    clearStop();
    assert.deepEqual({ ok: inside.ok, value: inside.value }, { ok: true, value: "short" }, JSON.stringify(inside));
    const snap = armGrace();
    const t0 = Date.now();
    const r = await cell(LONG_OUT, { run, start: stop });
    const elapsed = Date.now() - t0;
    clearStop();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.stdout.trim(), "ran on", JSON.stringify(r));
    assert.ok(elapsed > PY_INTERRUPT_KILL_MS, `elapsed ${elapsed} ms`);
    assert.equal(Atomics.load(snap, 1), 1, "the grace snapshot fired");
    assert.equal(Atomics.load(snap, 0), 0, "the Stop flag read 0 at the grace: the Stop was swallowed, not pending");
    const seen = await cell("return [len(calls) > 0, hits, signal.getsignal(2) is mine]", { run });
    assert.deepEqual(seen.value, [true, [2, 2], true], JSON.stringify(seen));
    assert.equal((await cell("refs[\"indent\"] = real_indent\ncalls.clear()\nreturn 1", { run })).ok, true);
    await resetStock(run);
    assert.equal((await cell("return 'in'", { run, inside: true })).ok, true);
    assert.deepEqual((await cell("return calls", { run })).value, [], "restoring indent stops the approved wrapper");
    await resetStock(run);
});

// pin: an approved cell can change what a later cell's launch runs; a Stop it swallows ends the sandbox after the grace.
test("RED TEAM (launch-hold): a Stop an approved returning handler swallows leaves the cell running past the grace", T, async () => {
    rowsStarted += 1;
    const run = "lh-swallow";
    await resetStock(run);
    await cell("import signal\ndef mine(n, f):\n    pass\nsignal.signal(signal.SIGINT, mine)\nreturn 1", { run });
    const snap = armGrace();
    const t0 = Date.now();
    const r = await cell(LONG_OUT, { run, start: stop });
    const elapsed = Date.now() - t0;
    clearStop();
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.stdout.trim(), "ran on", JSON.stringify(r));
    assert.ok(elapsed > PY_INTERRUPT_KILL_MS, `elapsed ${elapsed} ms`);
    assert.equal(Atomics.load(snap, 1), 1, "the grace snapshot fired");
    assert.equal(Atomics.load(snap, 0), 0, "the Stop flag read 0 at the grace: the Stop was swallowed, not pending");
    assert.equal((await cell("return signal.getsignal(2) is mine", { run })).value, true, "handler stays in force");
    await resetStock(run);
});

// --- a task an earlier cell left ---

// guards: no turn of a task an earlier cell left runs between the worker's started and the cell's first statement.
// pin: a task an earlier cell left runs during the next cell's setup, before started.
test("RED TEAM (launch-hold): a task an earlier cell left runs before started and never between started and the next cell's first statement", T, async () => {
    rowsStarted += 1;
    const run = "lh-leftover";
    await resetStock(run);
    const seed = `import asyncio, time
ticks = []
async def stubborn():
    while True:
        try:
            await asyncio.sleep(0)
        except asyncio.CancelledError:
            ticks.append(time.time())
            continue
        ticks.append(time.time())
asyncio.ensure_future(stubborn())
await asyncio.sleep(0.03)
len(ticks)`;
    const seeded = await cell(seed, { run });
    assert.equal(seeded.ok, false, JSON.stringify(seeded));
    assert.match(String(seeded.error), /left a task running that would not stop/, JSON.stringify(seeded));
    let startedAt = 0;
    const r = await cell("import time as _lh_time\n_lh_t_after = _lh_time.time()\nreturn (_lh_t_after, len(ticks), ticks[-64:])", {
        run,
        start: () => { startedAt = Date.now() / 1000; },
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    const [tAfter, n, tail] = r.value;
    assert.ok(tAfter > startedAt, `the first statement runs after started: ${tAfter} vs ${startedAt}`);
    assert.deepEqual(tail.filter((t) => t > startedAt), [], "no turn of the leftover task between started and the first statement");
    assert.ok(tail.some((t) => t <= startedAt), "the leftover task ran during the setup before started");
    assert.ok(n > 0, `ticks counted: ${n}`);
    assert.equal((await cell("return len(ticks)", { run })).value, n, "no turn of the leftover task after the next cell");
});
