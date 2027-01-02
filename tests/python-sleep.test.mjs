// python-sleep.test.mjs — a Stop ends a sleeping cell in time, and the sentence on which names are left is true of the namespace.
//
// The real python-worker.ts under a fake `self` and the real Pyodide in Node (`dist/pyodide/`; self-SKIPS without it or
// its wheels), booted as python-bench-stop.test.mjs boots it. The stop is written by another thread a moment after the
// cell prints its beacon, where the offscreen document stands to the worker.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { PY_INTERRUPT_KILL_MS, keptNamesText } from "../src/python/py-lease.ts";
import { withKeptNames, pyCancelText } from "../src/sw/sw-python-task.ts";
import { armFileGuard } from "./helpers-fileguard.mjs";
import { NO_CDN_URL } from "./no-cdn-fetch.mjs";

const DIST = path.resolve(import.meta.dirname, "../dist");
const at = (f) => path.join(DIST, "pyodide", f);
const missing = (() => {
    if (!fs.existsSync(at("pyodide.mjs")) || !fs.existsSync(at("pyodide-lock.json"))) return ["dist/pyodide"];
    const pk = JSON.parse(fs.readFileSync(at("pyodide-lock.json"), "utf8")).packages ?? {};
    const byLower = Object.fromEntries(Object.entries(pk).map(([k, v]) => [k.toLowerCase(), v]));
    return PY_PACKAGE_LOADS.filter((n) => !byLower[n.toLowerCase()]?.file_name || !fs.existsSync(at(byLower[n.toLowerCase()].file_name)));
})();
const skip = missing.length ? `missing ${missing.join(", ")} — run \`npm run fetch-pyodide\` to enable` : false;
const T = { skip, timeout: 180000 };

const BEACON = "SLEEP-BEACON";
// The test's own poll waits on this one, so a row that replaces `setTimeout` changes and counts only the sleep's timers.
const pollTimeout = globalThis.setTimeout;
const flag = new Int32Array(new SharedArrayBuffer(8));
const beacon = new Int32Array(new SharedArrayBuffer(4));
// What the interpreter reads the interrupt from: the shared flag, and a Stop a cell asks for with "STOP-AT n", seen at the n-th read from there.
// The core reads the slot and then clears it, in two steps; here both are one, so a Stop written between them is never lost to a row.
let stopIn = -1, landed = 0;
globalThis.__stopReads = {
    get 0() { if (stopIn >= 0 && stopIn-- === 0) { landed++; return 2; } return Atomics.exchange(flag, 0, 0); },
    set 0(_v) {},
};
const posted = [];
let handler = null, shim = null, nextId = 1, stopAt = 0, onStart = false;

before(async () => {
    if (skip) return;
    const disarm = armFileGuard({ budgetMs: 180_000, label: "python-sleep: the boot" });
    try {
        shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-sleep-"));
        fs.mkdirSync(path.join(shim, "pyodide"));
        const dir = JSON.stringify(path.join(DIST, "pyodide") + "/");
        fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
            `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(at("pyodide.mjs")).href)};\nexport const loadPyodide = async (o) => {
    const py = await real({ ...o, indexURL: ${dir}, packageBaseUrl: ${dir} }), set = py.setInterruptBuffer;
    py.setInterruptBuffer = () => set(globalThis.__stopReads);
    return py;
};\n`);
        globalThis.self = Object.assign(Object.create(globalThis), {
            name: "readonly",
            location: { href: pathToFileURL(shim + "/").href },
            postMessage: (m) => {
                posted.push(m);
                const ask = /STOP-(?:AT (\d+)|OFF)/.exec(m.partial ? String(m.chunk) : "");
                if (ask) stopIn = ask[1] ? Number(ask[1]) : -1;
                if (m.partial ? String(m.chunk).includes(BEACON) : m.started && onStart) { stopAt = Date.now(); Atomics.store(beacon, 0, 1); Atomics.notify(beacon, 0); }
            },
            addEventListener: (type, fn) => { if (type === "message") handler = fn; },
        });
        await import("../src/python/python-worker.ts");
        handler({ data: { interruptBuffer: flag } });
    } finally { disarm(); }
}, { timeout: 180000 });

after(() => { if (shim) fs.rmSync(shim, { recursive: true, force: true }); });

/** One cell of a run, as the offscreen document posts it, and the worker's answer to it. */
async function cell(code, { run = "r1", inside = false } = {}) {
    const id = nextId++;
    const disarm = armFileGuard({ budgetMs: 60_000, label: `python-sleep: cell ${id}` });
    try {
        handler({ data: { id, code, image: null, hardened: true, run, stream: true, ...(inside ? { inside: true } : {}) } });
        for (;;) {
            const done = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted && !m.spending);
            if (done) return done;
            await new Promise((r) => pollTimeout(r, 10));
        }
    } finally { disarm(); }
}

/** A cell stopped `afterMs` after it printed the beacon, or, run inside, after it started (its output is posted only once it is kept): its answer, and how long after the stop it came. */
async function stopped(code, o = {}, afterMs = 200) {
    Atomics.store(beacon, 0, 0);
    onStart = o.inside === true;
    const w = new Worker("const { flag, beacon, ms } = require('node:worker_threads').workerData; Atomics.wait(beacon, 0, 0, 50000); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); if (Atomics.load(beacon, 0)) Atomics.store(flag, 0, 2);",
        { eval: true, workerData: { flag, beacon, ms: afterMs } });
    await new Promise((r) => w.once("online", r));
    try { const r = await cell(code, o); return { r, tookMs: Date.now() - stopAt - afterMs }; } finally { await w.terminate(); }
}

/** What the offscreen document answers a cancel with for this result (offscreen.ts `interruptCell`). */
const answerOf = (r, inside) => ({ how: "interrupted", kept: inside && !r.ok ? "earlier" : "all" });
const names = async (run, list) => (await cell(`[n for n in ${JSON.stringify(list)} if n in globals()]`, { run })).value;

// --- a Stop during a sleep ---

test("a Stop during one long sleep ends the cell inside the grace, and the run's names are there with those the cell had set", T, async () => {
    await cell("earlier = 1", { run: "long" });
    const { r, tookMs } = await stopped(`import time\nmine = 2\nprint('${BEACON}')\ntime.sleep(30)\nlater = 3`, { run: "long" });
    assert.match(r.error, /KeyboardInterrupt\s*$/);
    assert.ok(tookMs < PY_INTERRUPT_KILL_MS, `it answered ${tookMs} ms after the stop, past the ${PY_INTERRUPT_KILL_MS} ms grace`);
    assert.deepStrictEqual(await names("long", ["earlier", "mine", "later"]), ["earlier", "mine"]);
    assert.match(pyCancelText(answerOf(r, false)), /^interrupted \(KeyboardInterrupt\); this run's names are kept, including those this cell had set\.$/);
    assert.match(withKeptNames(r, answerOf(r, false)).error, /\nKeyboardInterrupt; this run's names are kept, including those this cell had set\.$/);
});

test("a Stop during an infinite sleep, and one past what C can hold, ends the cell in time too", T, async () => {
    for (const secs of ["float('inf')", "1e300", "10 ** 400"]) {
        const { r, tookMs } = await stopped(`import time\nprint('${BEACON}')\ntime.sleep(${secs})`, { run: "inf" });
        assert.match(r.error, /KeyboardInterrupt\s*$/, secs);
        assert.ok(tookMs < PY_INTERRUPT_KILL_MS, `${secs}: ${tookMs} ms`);
    }
});

test("a Stop the interpreter sees while a sleep hands its wait to JavaScript is a KeyboardInterrupt, and the next sleep is whole", T, async () => {
    // The interrupt is read once in 51 loop turns or calls, so counting the turns before the sleep moves the read through
    // it, one call at a time. Nothing here is random: without the repair, 16 of the 153 tries at sleep(0) were a ConversionError in each of two runs.
    for (const secs of ["0", "0.01", "0.06"]) {
        landed = 0;
        let r;
        try {
            r = await cell(`import sys, time
seen, whole, kept, unraised = {}, 0, "kept", []
sys.unraisablehook = lambda u: unraised.append(u.exc_type.__name__)
def one(n, k):
    got = "slept"
    try:
        try:
            print("STOP-AT", n, flush=True)
            for _ in range(k): pass
            time.sleep(${secs})
        except BaseException as e:
            got = type(e).__name__ + (" for a garbled wait" if type(e.__context__).__name__ == "ConversionError" else "")
        print("STOP-OFF", flush=True)
    except KeyboardInterrupt:
        got = "KeyboardInterrupt"
        print("STOP-OFF", flush=True)
    return got
for n in (1, 2, 3):
    for k in range(51):
        got = one(n, k)
        seen[got] = seen.get(got, 0) + 1
        t = time.monotonic()
        time.sleep(0.01)
        whole += time.monotonic() - t >= 0.009 and sum(range(100)) == 4950
sys.unraisablehook = sys.__unraisablehook__
[seen, whole, kept, unraised]`, { run: `at${secs}` });
        } finally { stopIn = -1; }
        const [seen, whole, kept, unraised] = r.value ?? assert.fail(JSON.stringify(r));
        const { slept = 0, KeyboardInterrupt = 0, "KeyboardInterrupt for a garbled wait": garbled = 0, ...others } = seen;
        assert.deepStrictEqual(others, {}, `sleep(${secs}): ${JSON.stringify(seen)}`);
        // asyncio may be reporting on a task an earlier try left behind when the Stop is read: Python cannot raise it there, and hands it to the hook.
        assert.ok(unraised.every((n) => n === "KeyboardInterrupt"), JSON.stringify(unraised));
        assert.strictEqual(KeyboardInterrupt + garbled + unraised.length, landed, `sleep(${secs}): every Stop seen was raised, or counted by the hook: ${JSON.stringify([seen, unraised])}`);
        assert.strictEqual(slept + landed - unraised.length, 153);
        assert.ok(garbled >= 5, `control: the read fell in the hand-over: ${JSON.stringify(seen)}`);
        assert.deepStrictEqual([whole, kept], [153, "kept"], `sleep(${secs}): the interpreter works after each`);
    }
});

/**
 * From here on, drop the one rejection hundreds of Stops in a hand-over leave behind, and give every other to the runner.
 * It is Pyodide's own (an `ErrnoError` 20 from a wait the Stop cut, with or without our catch), nothing awaits it, and
 * it may come rows later, where the runner would fail the file for it.
 */
function dropCutWaits() {
    const runner = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", (e, p) => { if (!(e?.name === "ErrnoError" && e.errno === 20)) for (const l of runner) l.call(process, e, p); });
}

test("a Stop the interpreter sees while asyncio.run or run_until_complete hands its wait to JavaScript is a KeyboardInterrupt", T, async () => {
    // As above: counting the turns moves the read through the hand-over. What a Stop does to the awaited task itself is the task's own.
    dropCutWaits();
    let garbled = 0;
    for (const how of ["asyncio.run(nap())", "asyncio.new_event_loop().run_until_complete(nap())"]) {
        landed = 0;
        let r;
        try {
            r = await cell(`import asyncio, sys
seen, unraised = {}, []
sys.unraisablehook = lambda u: unraised.append(u.exc_type.__name__)
async def nap():
    await asyncio.sleep(0.01)
    return "slept"
def one(k):
    got = None
    try:
        try:
            print("STOP-AT", 1 + k // 51, flush=True)
            for _ in range(k % 51): pass
            got = ${how}
        except BaseException as e:
            got = type(e).__name__ + (" for a garbled wait" if type(e.__context__).__name__ == "ConversionError" else "")
        print("STOP-OFF", flush=True)
    except KeyboardInterrupt:
        got = "KeyboardInterrupt"
        print("STOP-OFF", flush=True)
    return got
for k in range(51 * 4):
    got = one(k)
    seen[got] = seen.get(got, 0) + 1
sys.unraisablehook = sys.__unraisablehook__
[seen, unraised]`, { run: "loop" });
        } finally { stopIn = -1; }
        const [seen] = r.value ?? assert.fail(JSON.stringify(r));
        assert.strictEqual(seen.ConversionError ?? 0, 0, `${how}: ${JSON.stringify(seen)}`);
        assert.strictEqual(landed, 204, `${how}: every try's Stop was seen`);
        garbled += seen["KeyboardInterrupt for a garbled wait"] ?? 0;
    }
    assert.ok(garbled >= 3, `control: the read fell in the hand-over ${garbled} times`);
});

test("run_until_complete gives a coroutine's own answer and its own ConversionError, and that of a finished future", T, () => {
    // In a process of its own: the row above leaves hundreds of interrupted waits behind, and this one is about none.
    const cell = `import asyncio
ConversionError = next(c for c in Exception.__subclasses__() if c.__name__ == 'ConversionError')
async def gives(n): return n
async def fails(): raise ConversionError("mine")
out = [asyncio.run(gives(7))]
for run in (asyncio.run, asyncio.new_event_loop().run_until_complete):
    try: run(fails())
    except BaseException as e: out.append([type(e).__name__, str(e)])
done = asyncio.get_event_loop().create_future()
done.set_result(8)
out.append(asyncio.get_event_loop().run_until_complete(done))
out += [asyncio.run(gives(n)) for n in range(10)]
import json
print(json.dumps(out))`;
    const r = spawnSync(process.execPath, ["--import", "tsx", "--import", NO_CDN_URL, path.join(import.meta.dirname, "fixtures", "import-folders-child.mjs")], { input: JSON.stringify({ seed: {}, steps: [{ cell }, { cell: "print(6 * 7)" }] }), encoding: "utf8", timeout: 120_000, maxBuffer: 1 << 28 });
    const answers = JSON.parse(r.stdout.trim().split("\n").at(-1) || "{}").answers ?? assert.fail(r.stderr.slice(-800));
    assert.strictEqual(answers[0].error, null);
    assert.deepStrictEqual(JSON.parse(answers[0].stdout.split("\n").at(-1)), [7, ["ConversionError", "mine"], ["ConversionError", "mine"], 8, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.strictEqual(answers[1].stdout, "42", "and the interpreter works after it");
});

test("a ConversionError that is not the wait's own stays one", T, async () => {
    const r = await cell(`import time
ConversionError = next(c for c in Exception.__subclasses__() if c.__name__ == 'ConversionError')
class I:
    def __index__(self): raise ConversionError("mine")
try: time.sleep(I()); out = "slept"
except BaseException as e: out = [type(e).__name__, str(e)]
out`);
    assert.deepStrictEqual(r.value, ["ConversionError", "mine"], JSON.stringify(r));
});

test("a sleep bound to another name is the same sleep, and a Stop ends it too", T, async () => {
    const r = await cell("import time\nfrom time import sleep as nap\nnap is time.sleep and time.sleep.__name__ == 'sleep'", { run: "alias" });
    assert.strictEqual(r.value, true, JSON.stringify(r));
    const { tookMs } = await stopped(`from time import sleep as nap\nprint('${BEACON}')\nnap(30)`, { run: "alias" });
    assert.ok(tookMs < PY_INTERRUPT_KILL_MS, `${tookMs} ms`);
});

test("a sleep a library bound when it was imported, the standard library's sched, ends at a Stop too", T, async () => {
    // sched holds time.sleep as the default of its delay function; run() waits in it.
    const s = await stopped(`import sched\ns = sched.scheduler()\ns.enter(30, 1, print)\nprint('${BEACON}')\ns.run()`, { run: "alias" });
    assert.ok(s.tookMs < PY_INTERRUPT_KILL_MS, `sched: ${s.tookMs} ms`);
    assert.match(String(s.r.error), /KeyboardInterrupt/, JSON.stringify(s.r));
});

// --- a Stop on a cell run unasked ---

test("a Stop on a cell run unasked leaves the run's earlier names and none of the cell's own, and the sentence says so", T, async () => {
    const first = await cell("earlier = 1", { run: "in", inside: true });
    assert.strictEqual(first.notInDialect, undefined, first.notInDialect);
    // Each turn is one large power, few steps for its time, so the cell is far from its step budget when the stop comes.
    const { r } = await stopped(`mine = 2\nn = 0\nfor i in range(100000):\n    n = 3 ** 100000`, { run: "in", inside: true });
    assert.strictEqual(r.notInDialect, undefined, "control: the stop landed before any refusal");
    assert.match(r.error ?? "", /KeyboardInterrupt\s*$/);
    assert.deepStrictEqual(await names("in", ["earlier", "mine", "n"]), ["earlier"]);
    assert.match(withKeptNames(r, answerOf(r, true)).error, /\nKeyboardInterrupt; this run's earlier names are kept, not those this cell set\.$/);
});

// --- which sentence, and where it is not said ---

test("an answer that does not say how the cell ran claims only the earlier names, and a kill or an end says nothing on kept names", () => {
    assert.strictEqual(pyCancelText({ how: "interrupted" }), "interrupted (KeyboardInterrupt); this run's earlier names are kept; those this cell set may not be.");
    assert.strictEqual(keptNamesText({ how: "killed", why: "unread" }), null);
    assert.strictEqual(keptNamesText({ how: "ended" }), null);
});

test("an attached cell's result gets the clause only on its KeyboardInterrupt line", () => {
    const all = { how: "interrupted", kept: "all" };
    for (const r of [{ ok: true, value: 1 }, { error: "ValueError: KeyboardInterrupt was here" }, { error: "x\nNotAKeyboardInterrupt" }, null]) assert.strictEqual(withKeptNames(r, all), r);
    const r = { error: "Traceback\nKeyboardInterrupt\n" };
    assert.strictEqual(withKeptNames(r, { how: "killed" }), r);
    assert.strictEqual(withKeptNames(r, all).error, "Traceback\nKeyboardInterrupt; this run's names are kept, including those this cell had set.");
});

// --- a sleep that nothing stops is CPython's ---

test("the slices add up to the time asked for, short sleeps included", T, async () => {
    const r = await cell("import time\nt = time.monotonic()\nfor s in (0.3, 0.02, 0.02, 0, 0.26, True and 0.1):\n    time.sleep(s)\ntime.monotonic() - t", { run: "sum" });
    assert.ok(r.value >= 0.69 && r.value < 1.5, `0.7 s asked, ${r.value} s slept`);
});

test("a sleep lasts at least the time asked for when the timer under it ends early", T, async () => {
    const real = globalThis.setTimeout;
    let early = 0;
    // Every timer of 4 ms or more ends 3 ms early, as a coarse clock can make one do.
    globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms >= 4 ? (early++, ms - 3) : ms, ...rest);
    let r;
    try {
        r = await cell(`import time
short = []
for s in (0.01, 0.02, 0.05, 0.06):
    for _ in range(5):
        t = time.monotonic()
        time.sleep(s)
        took = time.monotonic() - t
        if took < s: short.append([s, took])
short`, { run: "early" });
    } finally { globalThis.setTimeout = real; }
    assert.ok(early >= 20, `control: ${early} timers were cut short`);
    assert.deepStrictEqual(r.value, [], JSON.stringify(r));
});

test("a wrong argument raises what CPython raises, and an object that gives an index is one", T, async () => {
    const r = await cell(`
import time, numpy as np
class I:
    def __index__(self): return 0
class F(float):
    def __float__(self): return 3.0
out = []
for v in (-1, -0.5, float("nan"), "1", None, 1j, np.float32(0.1)):
    try:
        out.append(time.sleep(v))
    except Exception as e:
        out.append(type(e).__name__ + ": " + str(e))
t = time.monotonic()
out += [time.sleep(I()), time.sleep(F(0.06)), time.sleep(np.float64(0.06)), time.monotonic() - t < 2]
try:
    time.sleep(seconds=0)
except TypeError:
    out.append("positional")
out`, { run: "args" });
    assert.deepStrictEqual(r.value, [
        "ValueError: sleep length must be non-negative", "ValueError: sleep length must be non-negative", "ValueError: Invalid value NaN (not a number)",
        "TypeError: 'str' object cannot be interpreted as an integer", "TypeError: 'NoneType' object cannot be interpreted as an integer",
        "TypeError: 'complex' object cannot be interpreted as an integer", "TypeError: 'numpy.float32' object cannot be interpreted as an integer",
        null, null, null, true, "positional"], JSON.stringify(r));
});

test("asyncio.sleep is untouched, and a cell still runs beside one", T, async () => {
    const r = await cell("import asyncio\nseen = []\nasync def a():\n    await asyncio.sleep(0.05)\n    seen.append('a')\nt = asyncio.create_task(a())\nawait asyncio.sleep(0.15)\nseen", { run: "aio" });
    assert.deepStrictEqual(r.value, ["a"], JSON.stringify(r));
});
