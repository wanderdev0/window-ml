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
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { PY_INTERRUPT_KILL_MS, keptNamesText } from "../src/python/py-lease.ts";
import { withKeptNames, pyCancelText } from "../src/sw/sw-python-task.ts";
import { armFileGuard } from "./helpers-fileguard.mjs";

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
const flag = new Int32Array(new SharedArrayBuffer(8));
const beacon = new Int32Array(new SharedArrayBuffer(4));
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
            `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(at("pyodide.mjs")).href)};\nexport const loadPyodide = (o) => real({ ...o, indexURL: ${dir}, packageBaseUrl: ${dir} });\n`);
        globalThis.self = Object.assign(Object.create(globalThis), {
            name: "readonly",
            location: { href: pathToFileURL(shim + "/").href },
            postMessage: (m) => {
                posted.push(m);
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
            await new Promise((r) => setTimeout(r, 10));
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

test("a sleep bound to another name, and one a library bound, is the same sleep", T, async () => {
    const r = await cell("import time\nfrom time import sleep as nap\nnap is time.sleep and time.sleep.__name__ == 'sleep'", { run: "alias" });
    assert.strictEqual(r.value, true, JSON.stringify(r));
    const { tookMs } = await stopped(`from time import sleep as nap\nprint('${BEACON}')\nnap(30)`, { run: "alias" });
    assert.ok(tookMs < PY_INTERRUPT_KILL_MS, `${tookMs} ms`);
});

// --- a Stop on a cell run unasked ---

test("a Stop on a cell run unasked leaves the run's earlier names and none of the cell's own, and the sentence says so", T, async () => {
    const first = await cell("earlier = 1", { run: "in", inside: true });
    assert.strictEqual(first.notInDialect, undefined, first.notInDialect);
    const { r } = await stopped(`mine = 2\nn = 0\nfor i in range(1000000):\n    for j in range(1000):\n        n = n + j`, { run: "in", inside: true });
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

test("a wrong argument raises what CPython raises, and an object that gives an index is one", T, async () => {
    const r = await cell(`
import time, numpy as np
class I:
    def __index__(self): return 0
class F(float):
    def __float__(self): return 99.0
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
