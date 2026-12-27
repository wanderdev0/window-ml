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
import * as env from "../src/python/python-env.ts";

const { PY_VAR_REPR_FAILED, PY_VAR_REPR_MS: EACH, PY_VAR_REPR_TOTAL_MS: ALL } = env;
// Read through the namespace so a missing export fails its rows, not the file's import.
const GRACE = env.PY_VAR_REPR_GRACE_MS ?? 10;
/** What a loaded machine may add to a bound measured here; far under the seconds a mutant (no end to the grace, a grace of 1 s) costs. */
const SLACK = 400;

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

// --- the deadline: one raise, a grace for the person's cleanup, then every event ---

/** List `_wml_ns` holding one instance of `cls` (a class body defined in Python, named C) under `name`, and time it in ms. */
function timedList(body, name = "v", count = 1) {
    fresh();
    run(`import time\nmarks = []\nclass C:\n${body}\nfor _i in range(${count}): _wml_ns[f'${name}{_i:02d}'] = C()`);
    const t0 = performance.now();
    const v = list();
    return { v, ms: performance.now() - t0, marks: run("marks").toJs() };
}

test("a repr that swallows its deadline in a loop gets the grace before it is raised in again", { skip, timeout: 180000 }, () => {
    // The loop is in a method it calls, so the except is in the caller's frame. A stop raised at a loop jump skipped the handlers
    // of the jump's own frame on a core without the fix for CPython gh-152375 (python-bench-values.test.mjs); a caller's ran on either.
    // Each mark is the loop's last clock reading before the raise, and the time it was caught. The grace runs from the raise, so it
    // is measured from the reading: a machine that pauses between the raise and the except would shorten a gap taken from there.
    const { v, ms, marks } = timedList("    @staticmethod\n    def spin():\n        while True: C.seen = time.perf_counter()\n    def __repr__(self):\n        t0 = time.perf_counter()\n        for _ in range(2):\n            try:\n                self.spin()\n            except BaseException: marks.append([(C.seen - t0) * 1000, (time.perf_counter() - t0) * 1000])\n        return 'drawn'");
    assert.equal(v.v00.repr, PY_VAR_REPR_FAILED, "its deadline fired");
    assert.equal(marks.length, 2, "positive control: both loops were raised out of: " + JSON.stringify(marks));
    const [[seen, first], [, second]] = marks;
    assert.ok(first >= EACH * 0.9 && first < EACH + SLACK, `the first raise came at the deadline: ${first} ms`);
    assert.ok(second - seen >= GRACE * 0.9, `nothing raised for the grace (${GRACE} ms): ${second - seen} ms`);
    assert.ok(ms < EACH + GRACE + SLACK, `ended within the deadline and the grace: ${ms} ms`);
});

test("a repr that swallows its deadline once and returns inside the grace is the placeholder, not what it returned", { skip, timeout: 180000 }, () => {
    // No loop jump and no call between the except and the return, so nothing raises again: the listing gets 'drawn' back.
    const { v, marks } = timedList("    @staticmethod\n    def spin():\n        while True: pass\n    def __repr__(self):\n        try:\n            self.spin()\n        except BaseException: marks.append('caught')\n        marks.append('returned')\n        return 'drawn'");
    assert.deepEqual(marks, ["caught", "returned"], "positive control: it caught the stop once and reached its return");
    assert.equal(v.v00.repr, PY_VAR_REPR_FAILED, "its deadline fired, so what it returned in the grace is not shown");
});

test("a repr that catches every raise in a loop still ends within the deadline and the grace", { skip, timeout: 180000 }, () => {
    const { v, ms } = timedList("    def __repr__(self):\n        while True:\n            try:\n                while True: pass\n            except BaseException: pass");
    assert.equal(v.v00.repr, PY_VAR_REPR_FAILED);
    assert.ok(ms < EACH + GRACE + SLACK, `ended: ${ms} ms`);
});

test("a loop inside a finally still ends within the deadline and the grace", { skip, timeout: 180000 }, () => {
    const { v, ms } = timedList("    def __repr__(self):\n        try:\n            while True: pass\n        finally:\n            while True: pass");
    assert.equal(v.v00.repr, PY_VAR_REPR_FAILED);
    assert.ok(ms < EACH + GRACE + SLACK, `ended: ${ms} ms`);
});

test("many such values: the whole listing still ends within PY_VAR_REPR_TOTAL_MS, the grace counted against it", { skip, timeout: 180000 }, () => {
    const n = 3 * Math.ceil(ALL / EACH);
    const { v, ms } = timedList("    def __repr__(self):\n        try:\n            while True: pass\n        finally:\n            while True: pass", "v", n);
    const cut = Object.entries(v).filter(([k]) => k.startsWith("v")).map(([, e]) => e);
    assert.equal(cut.length, n, "positive control: every value was listed");
    for (const e of cut) assert.equal(e.repr, PY_VAR_REPR_FAILED);
    // The last value to start may begin just under the total and run its own deadline and grace.
    assert.ok(ms < ALL + EACH + GRACE + SLACK, `ended at the total bound: ${ms} ms`);
});
