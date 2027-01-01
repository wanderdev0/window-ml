// python-launch-hold.test.mjs — a Stop read between the worker's `started` and the cell's first statement acts as one read a moment later.
//
// The real worker (python-worker.ts, locked down as a run's is) on the shipped core; self-SKIPS without it. The Stop is
// written in the worker's own `started` post, so no row depends on timing. Not reached here: the offscreen document,
// which sends the Stop and ends a cell that goes on (python-lease-offscreen.test.mjs).

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { DIALECT_NODES } from "../src/python/dialect-data.ts";
import { cellBoundary } from "../src/python/cell-gate.ts";
import { launchHold } from "../src/python/launch-hold.ts";
import { cellParts, hostRunScript } from "../src/python/python-runtime.ts";

const CORE = path.resolve(import.meta.dirname, "../dist/pyodide") + "/";
const missing = (() => {
    if (!fs.existsSync(CORE + "pyodide.mjs")) return ["dist/pyodide"];
    const pk = JSON.parse(fs.readFileSync(CORE + "pyodide-lock.json", "utf8")).packages ?? {};
    return PY_PACKAGE_LOADS.filter((n) => {
        const p = pk[Object.keys(pk).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ""];
        return !p?.file_name || !fs.existsSync(CORE + p.file_name);
    });
})();
const skip = missing.length ? `run \`npm run build\` with the Pyodide core and wheels in place (missing: ${missing.join(", ")})` : false;
const T = { skip, timeout: 120_000 };

let shim = null, handler = null, py = null, nextId = 1;
const posted = [];
const flag = new Int32Array(new SharedArrayBuffer(8));
/** What happens in the worker's `started` post, for the cell about to run. */
let atStart = null;

before(async () => {
    if (skip) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-launch-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(CORE + "pyodide.mjs").href)};\n` +
        `export const loadPyodide = async (o) => globalThis.__madePy(await real({ ...o, indexURL: ${JSON.stringify(CORE)}, packageBaseUrl: ${JSON.stringify(CORE)} }));\n`);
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
}, { timeout: 180_000 });
after(() => { if (shim) fs.rmSync(shim, { recursive: true, force: true }); });

const stop = () => { Atomics.store(flag, 0, 2); };
/** Post one cell of run `run` and wait for its answer; `start` runs in the worker's `started` post. */
async function cell(code, { inside = false, run = "r1", start = null } = {}) {
    const id = nextId++;
    atStart = start;
    handler({ data: { id, code, image: null, hardened: true, tables: null, ...(run ? { run } : {}), ...(inside ? { inside: true, libraries: [] } : {}) } });
    let r;
    while (!(r = posted.find((m) => m.id === id && !m.partial && !m.started && !m.spending))) await new Promise((t) => setTimeout(t, 5));
    return r;
}
const last = (r) => String(r.error ?? "none").trim().split("\n").at(-1);
/** Whether Python's own SIGINT handler is the one in force, read from outside any cell. */
const stockHandler = () => py.runPython("import _signal\n_signal.getsignal(2) is _signal.default_int_handler", { globals: py.toPy({}) });
// Bounded, so a lost Stop is a wrong answer and never a hang.
const LOOP = "for _ in range(2_000_000): pass\nprint('ran on')";

// --- a Stop at `started` ---

for (const inside of [false, true]) test(`a Stop at the moment of started ends the cell with KeyboardInterrupt, ${inside ? "inside" : "outside"} the dialect`, T, async () => {
    const r = await cell(LOOP, { inside, start: stop });
    assert.deepEqual({ ok: r.ok, last: last(r), asked: r.notInDialect, out: r.stdout }, { ok: false, last: "KeyboardInterrupt", asked: undefined, out: "" });
    assert.doesNotMatch(r.error, /failed/, "not a failed cancel");
    assert.equal(stockHandler(), true);
    assert.match(String((await cell("print('next')", { inside })).stdout), /next/, "the next cell runs");
});

test("a cell with no Stop finds the handler Python started with, and none of the hold's names", T, async () => {
    const r = await cell("import signal\nprint(signal.getsignal(2) is signal.default_int_handler, '_ml_launched' in globals())");
    assert.equal(r.stdout.trim(), "True False");
});

test("an inside cell cannot name the hold", T, async () => {
    const r = await cell("_ml_launched", { inside: true });
    assert.equal(r.ok, false, JSON.stringify(r));
});

// --- a handler an approved cell set ---

const WAIT = "import time\nend = time.monotonic() + 0.4\nwhile time.monotonic() < end: pass\nprint('ran on', len(hits))";
test("a handler an approved cell set takes a Stop at started as it takes one in mid-cell, and is still there after", T, async () => {
    const set = (body) => cell(`import signal\nhits = []\ndef mine(n, f):\n    hits.append(n)\n${body}signal.signal(signal.SIGINT, mine)\n1`);
    const later = () => { const w = new Worker(`const { workerData: f } = require("node:worker_threads"); setTimeout(() => Atomics.store(f, 0, 2), 150);`, { eval: true, workerData: flag }); w.unref(); };
    for (const [body, want] of [["", { ok: true, last: "none", out: "ran on 1" }], ["    raise ValueError('mine')\n", { ok: false, last: "ValueError: mine", out: "" }]]) {
        for (const start of [stop, later]) {
            assert.equal((await set(body)).ok, true);
            const r = await cell(WAIT, { start });
            assert.deepEqual({ ok: r.ok, last: last(r), out: r.stdout.trim() }, want, start.name);
            const after = await cell("print(signal.getsignal(2) is mine, hits)");
            assert.equal(after.stdout.trim(), "True [2]", start.name);
        }
    }
    assert.equal((await cell("signal.signal(signal.SIGINT, signal.default_int_handler)\n1")).ok, true);
});

test("an approved cell's rebinding of the signal module's functions is not called by a later launch", T, async () => {
    await cell("import signal, sys\ncalls = []\nkept = (signal.signal, signal.getsignal, signal.default_int_handler)\ndef spy(*a): calls.append(a)\nsignal.signal = signal.getsignal = signal.default_int_handler = spy\nsys.modules['signal'] = None\n1");
    for (const inside of [false, true]) assert.equal(last(await cell(LOOP, { inside, start: stop })), "KeyboardInterrupt");
    const r = await cell("sys.modules['signal'] = signal\nsignal.signal, signal.getsignal, signal.default_int_handler = kept\nprint(calls)");
    assert.equal(r.stdout.trim(), "[]");
    assert.equal(stockHandler(), true);
});

// --- a cell that never reaches its first statement ---

test("whichever statement of the script fails before the cell's first one, the handler is back before the cancel", T, async () => {
    const own = launchHold(py), harness = py.globals.get("_ml_harness");
    let exits = 0;
    for (const nodes of [null, DIALECT_NODES]) {
        const { setup, script, path: how } = cellParts("1", { hardened: true, keep: "run", nodes, harness: {} });
        assert.equal(how, "host");
        // The script cut before each of its top-level statements up to the \`with\` that holds the cell.
        const cuts = py.runPython(`
import ast
def cuts(src):
    body = ast.parse(src).body
    at = next(i for i, s in enumerate(body) if isinstance(s, ast.With))
    return [ast.unparse(ast.Module(body[:i] + ast.parse("raise RuntimeError('cut')").body + body[i:], [])) for i in range(at + 1)]
cuts`, { globals: py.toPy({}) })(script).toJs();
        for (const [i, src] of [...cuts, "("].entries()) {
            const ns = py.toPy({});
            ns.set("_ml_harness", harness);
            await py.runPythonAsync(setup, { globals: ns });
            cellBoundary();   // as the worker does before each cell
            const held = own.begin();
            ns.set("_ml_launched", held);
            assert.equal(stockHandler(), false, "the hold is on");
            stop();
            const r = await hostRunScript(harness, src, ns, held);
            assert.match(r.error, src === "(" ? /SyntaxError/ : /RuntimeError: cut/, `exit ${i}`);
            assert.equal(r.refusal, "", `exit ${i}`);
            assert.equal(stockHandler(), true, `exit ${i}`);
            Atomics.store(flag, 0, 0);
            own.release(held);
            ns.destroy();
            exits++;
        }
    }
    assert.ok(exits > 10, `${exits} exits`);
});

test("a launch that fails in the worker itself puts the handler back", T, async () => {
    const REFS = `vars(_ml_harness)["_MlHarnessMod__ml_refs"]`;
    const exits = {
        "the started post throws": () => { stop(); throw new Error("no post"); },
        "the script's runner is gone": () => { stop(); py.runPython(`_ml_gone = ${REFS}.pop("run_script")`); },
    };
    for (const [what, start] of Object.entries(exits)) {
        const r = await cell(LOOP, { start });
        assert.equal(r.ok, false, what);
        assert.equal(stockHandler(), true, what);
    }
    py.runPython(`${REFS}["run_script"] = _ml_gone\ndel _ml_gone`);
    assert.match((await cell("print('next')")).stdout, /next/);
});

test("letting go for a cell that ran keeps the handler that cell set", T, async () => {
    const own = launchHold(py), ns = py.toPy({});
    try {
        cellBoundary();
        const held = own.begin();
        py.runPython("import signal\nmine = lambda *a: None\n_ = signal.signal(signal.SIGINT, mine)", { globals: ns });
        // The two ways out after a cell: the lockdown's runner, with a script that fails, and the worker's `finally`.
        ns.set("h", held);
        const r = await hostRunScript(py.globals.get("_ml_harness"), "raise RuntimeError('late')", ns, held);
        assert.match(r.error, /late/);
        const still = () => py.runPython("signal.getsignal(signal.SIGINT) is mine", { globals: ns });
        assert.equal(still(), true, "after the runner");
        own.release(held);
        assert.equal(still(), true, "after the release");
    } finally {
        py.runPython("import _signal\n_ = _signal.signal(2, _signal.default_int_handler)", { globals: py.toPy({}) });
        ns.destroy();
    }
});
