// python-bench-vars-monitoring.test.mjs — the variables listing's sys.monitoring tool: taken and freed on every path, never
// at the expense of someone else's, and no tool at all means no values rather than an unbounded listing.
//
// The listing script itself (`benchVarsScript`) in the real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it), over a plain
// dict, with NO lockdown: the readonly worker clears every tool a cell leaves registered before the listing runs
// (lockdown.ts), so the states below (ids 3 and 4 taken, a person's tool alive) cannot be made from a cell there. The listing
// inside the worker is tests/python-bench-values.test.mjs.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { armFileGuard } from "./helpers-fileguard.mjs";
import { benchVarsScript } from "../src/python/bench-vars.ts";
import { PY_VAR_REPR_FAILED } from "../src/python/python-env.ts";

const disarmFileGuard = armFileGuard({ label: "python-bench-vars-monitoring" });
const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let py = null;
before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href);
    py = await loadPyodide({ indexURL: path.join(DIST, "pyodide") + "/", packageBaseUrl: path.join(DIST, "pyodide") + "/" });
}, { timeout: 180000 });
after(() => { disarmFileGuard(); });

/** Run Python in the interpreter's own namespace (what a cell would do). */
const run = (code) => py.runPython(code);
/** List the variables of the dict `ns` (a Python expression naming one) the way the worker does; resolves to name → entry. */
function list(ns = "_wml_ns") {
    const g = py.globals.get("dict")();
    try {
        g.set("_ns", py.globals.get(ns));
        return Object.fromEntries(JSON.parse(py.runPython(benchVarsScript(true, []), { globals: g })).map((v) => [v.name, v]));
    } finally { g.destroy(); }
}
const tools = () => run("import sys\n[sys.monitoring.get_tool(i) for i in range(6)]").toJs();
const fresh = () => run("import sys\n_wml_ns = {'a': [1, 2], 'b': 5}\nfor _i in range(6):\n    if sys.monitoring.get_tool(_i) is not None: sys.monitoring.free_tool_id(_i)\n");

test("a listing takes an id and gives it back: two in a row, and none registered after", { skip, timeout: 180000 }, () => {
    fresh();
    assert.equal(list().a.repr, "[1, 2]");
    assert.deepEqual(tools(), [null, null, null, null, null, null]);
    assert.equal(list().a.repr, "[1, 2]", "the second listing found its id free");
    assert.deepEqual(tools(), [null, null, null, null, null, null]);
});

test("with ids 3 and 4 both taken, every value is the placeholder after its type, and both ids stay as they were", { skip, timeout: 180000 }, () => {
    fresh();
    run("sys.monitoring.use_tool_id(3, 'a')\nsys.monitoring.use_tool_id(4, 'b')");
    const v = list();
    assert.deepEqual({ type: v.a.type, repr: v.a.repr }, { type: "list", repr: PY_VAR_REPR_FAILED });
    assert.equal(v.b.repr, PY_VAR_REPR_FAILED);
    assert.deepEqual(tools().slice(3, 5), ["a", "b"], "someone else's ids are untouched");
    run("sys.monitoring.free_tool_id(3)\nsys.monitoring.free_tool_id(4)");
    assert.equal(list().a.repr, "[1, 2]", "positive control: freed, they are drawn again");
});

test("a person's own tool on id 3 keeps its events and its callback through a listing, which uses 4", { skip, timeout: 180000 }, () => {
    fresh();
    run("mon = sys.monitoring\nhits = []\nmon.use_tool_id(3, 'mine')\nmon.register_callback(3, mon.events.PY_START, lambda *a: hits.append(1))\nmon.set_events(3, mon.events.PY_START)");
    const before = run("len(hits)");
    assert.equal(list().a.repr, "[1, 2]", "positive control: it was listed");
    assert.ok(run("len(hits)") > before, "the person's callback saw the listing's own calls, and is still registered");
    assert.equal(run("mon.get_tool(3)"), "mine");
    assert.equal(run("mon.get_events(3) == mon.events.PY_START"), true);
    assert.equal(run("mon.get_tool(4)"), null, "the listing's id is free again");
    const n = run("len(hits)");
    run("x = 1");
    assert.ok(run("len(hits)") > n, "and it still receives events afterwards");
    run("mon.set_events(3, 0)\nmon.free_tool_id(3)");
});

test("a listing cut short (an interrupt, or a raise nothing catches) frees its id and switches its events off", { skip, timeout: 180000 }, () => {
    fresh();
    run("class _Stop:\n    def __repr__(self): raise KeyboardInterrupt\n_wml_ns['s'] = _Stop()");
    assert.throws(() => list(), /KeyboardInterrupt/);
    assert.deepEqual(tools(), [null, null, null, null, null, null], "no tool registered afterwards");
    run("del _wml_ns['s']");
    assert.equal(list().a.repr, "[1, 2]", "and the next listing runs as normal");
    assert.equal(run("sys.monitoring.get_events(3) | sys.monitoring.get_events(4)"), 0);
});
