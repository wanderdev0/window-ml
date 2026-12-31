// python-inside-collector.test.mjs — the collector does not run during an inside cell, and an inside cell is not refused for the clean-up of an earlier cell's leftovers.
//
// Each cell runs inside the dialect on the fork core. `_restricted.run` is wrapped by the test, so a row can leave an
// object behind right before the cell's own code starts and read what had run by the time it ended. Self-SKIPS without
// that core in dist/pyodide, as python-dialect-inside.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

const HOOKS = /* python */ `
import gc, io, weakref, _restricted, restricted
class _H: pass
_h = _H()
_h.plant = None; _h.raises = None; _h.ran = []; _h.seen = None; _h.on = None; _h.kept = []; _h.cycles = None
class _Del:
    def __del__(self): _h.ran.append("del")
class _Tee(io.StringIO):
    def close(self):
        _h.ran.append("tee")
        super().close()
class _Node: pass
def _gen():
    try:
        yield 1
    finally:
        _h.ran.append("generator")
async def _co(fut):
    try:
        await fut
    finally:
        _h.ran.append("coroutine")
class _Wait:
    def __await__(self): yield self
def _leave(kind):
    if kind == "del": o = _Del()
    elif kind == "tee": o = _Tee()
    elif kind == "weakref":
        o = _Node()
        _h.kept.append(weakref.ref(o, lambda r: _h.ran.append("weakref")))
    else:
        o = _Node()
        o.run = _gen() if kind == "generator" else _co(_Wait())
        o.run.send(None)
        o.hold = [o.run]
        # In a cycle through its own frame's owner: the node and the suspended frame are freed together.
    o.me = o
def _cycles():
    # The lists CYCLES makes, by their length.
    return sum(1 for o in gc.get_objects() if type(o) is list and len(o) == 1000004)
_real_run = _restricted.run
def _run(*a, **k):
    _h.on = gc.isenabled()
    if _h.plant:
        _leave(_h.plant)
    try:
        v = _real_run(*a, **k)
        if _h.raises:
            raise _h.raises
        return v
    finally:
        _h.seen = list(_h.ran)
        _h.cycles = _cycles()
_restricted.run = _run
for _k, _v in list(vars(restricted).items()):
    if _v is _real_run: setattr(restricted, _k, _run)
def _reset():
    _h.plant = _h.raises = _h.seen = _h.on = None
    gc.enable(); gc.collect(); _h.ran.clear(); _h.kept.clear()
    # The collector goes over the heap a part at a time, and pandas makes that heap large: at the usual threshold no part
    # that a row's cell pays for need hold the leftover. At this one the cell pays for several rounds of the whole heap.
    gc.set_threshold(200)
`;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    py.runPython(HOOKS);
}, { timeout: 240000 });

const text = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
const space = async () => { const ns = py.globals.get("dict")(); await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns }); return ns; };
const read = (expr) => JSON.parse(String(py.runPython(`import json; json.dumps(${expr})`)));

/** One cell in a namespace: `ran` its value as JSON, `ask` why it left the dialect, `err` what it raised. */
async function cell(code, ns, inside = true) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: NODES } : undefined), { globals: ns });
    return { ask: text(ns, "_ml_not_in_dialect"), err: text(ns, "_err"), ran: text(ns, "_json_result") };
}
const row = (name, fn) => test(name, { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    py.runPython("_reset()");
    try { await fn(t); } finally { py.runPython("_reset()"); }
});

/** A cell that makes enough objects for the collector to run several times where it is on. */
const MAKES = "x = [[i] for i in range(60000)]\ndel x\n1";
const RAN = { ask: "", err: "", ran: "1" };

// --- an earlier cell's leftovers ---

row("control: with the collector on, the same amount of objects frees a leftover", () => {
    py.runPython("_leave('del')\n_x = [[i] for i in range(60000)]\ndel _x");
    assert.deepStrictEqual(read("_h.ran"), ["del"]);
});

for (const kind of ["del", "tee", "weakref", "generator", "coroutine"])
    row(`an inside cell is not refused for the clean-up of an earlier cell's leftovers: ${kind}`, async () => {
        const ns = await space();
        py.runPython(`_h.plant = ${JSON.stringify(kind)}`);
        assert.deepStrictEqual(await cell(MAKES, ns), RAN);
        assert.deepStrictEqual([read("_h.seen"), read("_h.on")], [[], false], "nothing was cleaned up during the cell");
        py.runPython("_h.plant = None; gc.collect()");
        assert.deepStrictEqual(read("_h.ran"), [kind], "control: it is cleaned up after the cell");
    });

// --- the collector's state after a cell ---

const ENDS = {
    "a value": ["1", null, (r) => assert.deepStrictEqual(r, RAN)],
    "an error": ["1 / 0", null, (r) => assert.match(r.err, /ZeroDivisionError/)],
    "a refusal while it runs": ["x = 1\nx.nothing", null, (r) => assert.ok(r.ask || r.err)],
    "a refusal before it runs": ["class A:\n    pass", null, (r) => assert.match(r.ask, /ClassDef|class/)],
    "the step budget": ["n = 0\nfor i in range(900000):\n    for j in range(900000):\n        n += j\nn", null, (r) => assert.match(r.ask, /budget/)],
    "a Stop": ["1", "KeyboardInterrupt()", (r) => assert.match(r.err, /KeyboardInterrupt/)],
};
for (const [name, [code, raises, check]] of Object.entries(ENDS)) {
    row(`the collector is on again after ${name}`, async () => {
        const ns = await space();
        if (raises) py.runPython(`_h.raises = ${raises}`);
        check(await cell(code, ns));
        assert.strictEqual(read("gc.isenabled()"), true);
    });
    row(`a collector an approved cell switched off stays off after ${name}`, async () => {
        const ns = await space();
        await cell("import gc\ngc.disable()", ns, false);
        if (raises) py.runPython(`_h.raises = ${raises}`);
        check(await cell(code, ns));
        assert.strictEqual(read("gc.isenabled()"), false);
    });
}

row("a Stop during the put-back leaves the collector to the next cell's wrapper, which switches it on", async () => {
    const ns = await space();
    py.runPython(`
_std_gc = restricted._ml_std["gc"]
_enable = _std_gc.enable
def _cut():
    _std_gc.enable = _enable
    raise KeyboardInterrupt
_std_gc.enable = _cut`);
    assert.match((await cell("1", ns)).err, /KeyboardInterrupt/);
    assert.strictEqual(read("gc.isenabled()"), false, "control: the put-back was cut short");
    assert.deepStrictEqual(await cell("1", ns, false), RAN);
    assert.strictEqual(read("gc.isenabled()"), true);
});

row("a collector an approved cell switches off after a put-back a Stop cut short stays off at the next cell", async () => {
    const ns = await space();
    py.runPython(`
_std_gc = restricted._ml_std["gc"]
_enable = _std_gc.enable
def _cut():
    _std_gc.enable = _enable
    raise KeyboardInterrupt
_std_gc.enable = _cut`);
    assert.match((await cell("1", ns)).err, /KeyboardInterrupt/);
    await cell("import gc\ngc.disable()", ns, false);
    assert.strictEqual(read("gc.isenabled()"), false, "control");
    assert.deepStrictEqual(await cell("1", ns, false), RAN);
    assert.strictEqual(read("gc.isenabled()"), false);
});

// --- what an approved cell changed ---

row("gc functions an approved cell replaced change nothing, and its gc.callbacks entry does not run in an inside cell", async () => {
    const ns = await space();
    py.runPython("_fns = (gc.disable, gc.enable, gc.isenabled)");
    try {
        const hostile = "import gc\ncalls = []\ngc.callbacks.append(lambda *a: calls.append(1))\n" +
            "for n in ('disable', 'enable', 'isenabled'):\n    setattr(gc, n, lambda n=n: calls.append(n))\nlen(calls)";
        assert.strictEqual((await cell(hostile, ns, false)).err, "");
        await cell("calls.clear()", ns, false);
        py.runPython("_h.plant = 'del'");
        const was = Number(ns.get("calls").length);
        // The planting hook reads gc.isenabled itself, once.
        assert.deepStrictEqual(await cell(MAKES, await space()), RAN);
        assert.deepStrictEqual(read("_h.seen"), [], "the collector did not run");
        const calls = [...ns.get("calls").toJs()].slice(was);
        assert.deepStrictEqual(calls.filter((c) => c === "disable" || c === "enable"), []);
    } finally {
        py.runPython("gc.disable, gc.enable, gc.isenabled = _fns\ngc.callbacks.clear()");
    }
    assert.strictEqual(read("gc.isenabled()"), true);
});

// --- a cell's own cycles ---

const CYCLES = (n) => `for i in range(${n}):\n    x = [0] * 1000003\n    x.append(x)\ndel x, i\n1`;

row("a cell whose own cycles pass the memory cap asks", async () => {
    assert.match((await cell(CYCLES(200), await space())).ask, /memory|bytes|MiB/i);
});

row("a cell's own cycles are freed after the cell, by the next one that makes objects", async () => {
    const ns = await space();
    assert.deepStrictEqual(await cell(CYCLES(5), ns), RAN);
    assert.strictEqual(read("_h.cycles"), 5, "all are there when the cell ends");
    await cell(MAKES, ns, false);
    await cell(MAKES, ns, false);
    assert.strictEqual(read("_cycles()"), 0);
});
