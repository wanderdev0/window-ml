// redteam-python-write-owner.test.mjs — A method that writes its value asks when the cell does not own the value:
// another way to reach the method, a value the cell only partly made, a type with a rule of its own, and a value
// older than the run.
//
// Self-SKIPS without the fork core in dist/pyodide, as python-dialect-scan.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup, libraryLoad } from "../src/python/python-dialect-run.ts";
import { FIXED_METHODS, SCAN_METHODS } from "../src/python/python-dialect-scan.ts";

const PYODIDE_DIR = process.env.PYO || path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const WL = JSON.parse(FILES["whitelist.json"]);
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    await py.loadPackage(["numpy", "pandas", "pillow"]);
}, { timeout: 240000 });

const text = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
const space = async () => { const ns = py.globals.get("dict")(); await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns }); return ns; };

/** One cell in a namespace: `ran` its value as JSON, `ask` why it left the dialect, `err` what it raised. */
async function cell(code, ns, inside = true) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: WL.nodes } : undefined), { globals: ns });
    return { ask: text(ns, "_ml_not_in_dialect"), err: text(ns, "_err"), ran: text(ns, "_json_result") };
}
const shown = (ns, k = "x") => { try { return String(py.globals.get("repr")(ns.get(k))); } catch (e) { return "no repr: " + String(e).slice(0, 60); } };
const row = (name, fn, timeout = 180000) => test(name, { timeout }, async (t) => { if (skip) return t.skip(skip); await fn(t); });

/** A namespace whose `x` (and whatever `setup` names) an approved cell made: the cell does not own it. */
async function unowned(setup) { const ns = await space(); if (setup) { const r = await cell(setup, ns, false); assert.equal(r.err, ""); } return ns; }
/** A namespace whose value an inside cell made: the cell owns it. */
async function owned(setup) { const ns = await space(); if (setup) { const r = await cell(setup, ns); assert.deepEqual([r.ask, r.err], ["", ""]); } return ns; }

// --- the writing methods the dialect lists ---

/** Arguments for a call of each writing method, on [1, 2], {"a": 1} or {1, 2}. */
const WRITES = {
    list: { append: "3", clear: "", extend: "[3]", insert: "0, 3", pop: "", remove: "1", reverse: "", sort: "reverse=True" },
    dict: { clear: "", pop: '"a"', popitem: "", setdefault: '"b", 1', update: '{"b": 1}' },
    set: { add: "3", clear: "", difference_update: "{1}", discard: "1", intersection_update: "{1}", pop: "", remove: "1", symmetric_difference_update: "{1}", update: "{3}" },
};
const START = { list: "x = [1, 2]", dict: 'x = {"a": 1}', set: "x = {1, 2}" };
/** The writing methods whose name a read as a value moves off the type's list, so a call of it is judged on its value. */
const REACHED = Object.fromEntries(Object.entries(WRITES).map(([t, calls]) => [t, Object.keys(calls).filter((m) => SCAN_METHODS[t].includes(m))]));
const ASK = (type, m) => `not in dialect: a method that writes a value the cell does not own: '${m}' of ${type}`;
const LATE = 'import os\nos.system("x")';
/** A branch not taken that reads the name as a value beside the call. */
const HOLD = (m) => `no = 0\nif no:\n    f = x.${m}\n`;

row("A method that writes its value asks when the cell does not own the value: the tables hold every writing method of list, dict and set", async () => {
    const all = JSON.parse(py.runPython("import json, restricted\njson.dumps({t.__name__: sorted(n) for t, n in restricted.MUTATORS.items()})"));
    let total = 0, reached = 0;
    for (const [type, calls] of Object.entries(WRITES)) {
        const listed = new Set([...SCAN_METHODS[type], ...FIXED_METHODS[type], ...WL.builtin_kinds[type], ...(type === "list" ? ["sort"] : [])]);
        assert.deepEqual(Object.keys(calls).sort(), all[type].filter((n) => listed.has(n)), type);
        assert.deepEqual(REACHED[type], Object.keys(calls).filter((m) => SCAN_METHODS[type].includes(m)), type);
        total += Object.keys(calls).length; reached += REACHED[type].length;
    }
    assert.deepEqual([total, reached], [22, 13]);
});

// --- called plainly, and directly from another frame ---

row("A method that writes its value asks when the cell does not own the value: called plainly by a cell that holds no other read", async () => {
    let n = 0;
    for (const [type, methods] of Object.entries(REACHED)) {
        const ns = await unowned(START[type]), was = shown(ns);
        for (const m of methods) {
            n++;
            const r = await cell(`x.${m}(${WRITES[type][m]})\n1`, ns);
            assert.ok(r.ask.startsWith(ASK(type, m)), `${type}.${m}: ${JSON.stringify(r)}`);
            assert.equal(shown(ns), was, `${type}.${m}`);
        }
    }
    assert.equal(n, 13);
});

/** Direct calls of `x.m(args)` whose frame is not the cell's own. */
const CALLS = {
    "a comprehension": (m, args) => `r = [x.${m}(${args}) for _ in [0]]\nr`,
    "a generator expression": (m, args) => `r = list(x.${m}(${args}) for _ in [0])\nr`,
    "a lambda": (m, args) => `(lambda: x.${m}(${args}))()\n1`,
    "a def": (m, args) => `def g():\n    x.${m}(${args})\ng()\n1`,
    "a def inside a def": (m, args) => `def g():\n    def h():\n        x.${m}(${args})\n    h()\ng()\n1`,
    "a lambda inside a comprehension": (m, args) => `r = [(lambda: x.${m}(${args}))() for _ in [0]]\nr`,
};

row("A method that writes its value asks when the cell does not own the value: called directly from a comprehension, a generator, a lambda or a def beside a held name", async () => {
    let n = 0;
    for (const [type, methods] of Object.entries(REACHED)) {
        const ns = await unowned(START[type]), was = shown(ns);
        for (const m of methods) for (const [where, shape] of Object.entries(CALLS)) {
            n++;
            const r = await cell(HOLD(m) + shape(m, WRITES[type][m]), ns);
            assert.ok(r.ask.startsWith(ASK(type, m)), `${type}.${m} in ${where}: ${JSON.stringify(r)}`);
            assert.equal(shown(ns), was, `${type}.${m} in ${where}`);
        }
    }
    assert.equal(n, 13 * Object.keys(CALLS).length);
});

row("A method that writes its value asks when the cell does not own the value: on its own value a refusal later in the cell puts the value back", async () => {
    let n = 0;
    for (const [type, methods] of Object.entries(REACHED)) for (const m of methods) for (const [where, shape] of Object.entries(CALLS)) {
        n++;
        const ns = await owned(START[type]), was = shown(ns);
        const late = await cell(HOLD(m) + shape(m, WRITES[type][m]) + "\n" + LATE, ns);
        assert.match(late.ask, /attribute 'system' of module/, `${type}.${m} in ${where}: ${JSON.stringify(late)}`);
        assert.equal(shown(ns), was, `${type}.${m} in ${where}: restored after a refusal`);
    }
    assert.equal(n, 13 * Object.keys(CALLS).length);
});

row("A method that writes its value asks when the cell does not own the value: on its own value the write runs", async () => {
    let n = 0;
    for (const [type, methods] of Object.entries(REACHED)) {
        const ns = await owned(START[type]), was = shown(ns);
        for (const m of methods) {
            n++;
            const call = `x.${m}(${WRITES[type][m]})`;
            const r = await cell(call, ns);
            assert.deepEqual([r.ask, r.err], ["", ""], `${type}.${m}: ${JSON.stringify(r)}`);
            assert.notEqual(shown(ns), was, `${type}.${m}: its own write ran`);
            await cell(START[type], ns);
        }
    }
    for (const [type, m] of [["list", "extend"], ["dict", "update"], ["set", "update"]]) for (const [where, shape] of Object.entries(CALLS)) {
        n++;
        const ns = await owned(START[type]), was = shown(ns);
        const r = await cell(shape(m, WRITES[type][m]), ns);
        assert.deepEqual([r.ask, r.err], ["", ""], `${type}.${m} in ${where}: ${JSON.stringify(r)}`);
        assert.notEqual(shown(ns), was, `${type}.${m} in ${where}: its own write ran`);
    }
    assert.equal(n, 13 + 3 * Object.keys(CALLS).length);
});

row("A method that writes its value asks when the cell does not own the value: two writes on its own value are both put back by a refusal later in the cell", async () => {
    const cases = [
        ["list", START.list, HOLD("extend") + "x.extend([3])\nx.remove(1)\n" + LATE, "[1, 2]"],
        ["list reverse", START.list, HOLD("reverse") + "x.extend([3])\nx.reverse()\n" + LATE, "[1, 2]"],
        ["list through a def", START.list, "def g():\n    x.extend([3])\ng()\n" + LATE, "[1, 2]"],
        ["list through a held def", START.list, HOLD("extend") + "def g():\n    x.extend([3])\ng()\n" + LATE, "[1, 2]"],
        ["dict", START.dict, HOLD("update") + 'x.update({"b": 2})\nx.clear()\n' + LATE, "{'a': 1}"],
        ["set", START.set, HOLD("update") + "x.update({3})\nx.discard(1)\n" + LATE, "{1, 2}"],
    ];
    for (const [name, start, code, was] of cases) {
        const ns = await owned(start);
        assert.equal(shown(ns), was, name);
        const r = await cell(code, ns);
        assert.match(r.ask, /attribute 'system' of module/, name);
        assert.equal(shown(ns), was, name);
    }
});

// --- reaching the method another way ---

/** Reads of `x.m` that are not a direct call, each beside a held name: what a value that is refused leaves behind. */
const READERS = {
    getattr: (type, m, args) => `getattr(x, "${m}")(${args})\n1`,
    "an unbound class call": (type, m, args) => `${type}.${m}(x${args ? ", " + args : ""})\n1`,
    "__call__": (type, m, args) => `x.${m}.__call__(${args})\n1`,
    "a format string": (type, m, args) => `f"{x.${m}}"\n1`,
    "a lambda read": (type, m, args) => `(lambda: x.${m})()(${args})\n1`,
    "a comprehension read": (type, m, args) => `f = [x.${m} for _ in [0]][0]\nf(${args})\n1`,
    "a default argument": (type, m, args) => `def g(f=x.${m}):\n    pass\n1`,
    "a def that holds the name": (type, m, args) => `def g():\n    f = x.${m}\n    return f(${args})\ng()\n1`,
};

row("A method that writes its value asks when the cell does not own the value: getattr, an unbound class call, __call__, a format string, a lambda, a comprehension, a default argument and a def are all refused and leave the value as it was", async () => {
    let n = 0;
    for (const [type, calls] of Object.entries(WRITES)) {
        const ns = await unowned(START[type]), was = shown(ns);
        for (const [m, args] of Object.entries(calls)) for (const [how, shape] of Object.entries(READERS)) {
            n++;
            const r = await cell(HOLD(m) + shape(type, m, args), ns);
            assert.notEqual(r.ask, "", `${type}.${m} ${how}: ${JSON.stringify(r)}`);
            assert.equal(shown(ns), was, `${type}.${m} ${how}`);
        }
    }
    assert.equal(n, 22 * Object.keys(READERS).length);
});

row("A method that writes its value asks when the cell does not own the value: getattr with no held name is refused and leaves the value as it was", async () => {
    let n = 0;
    for (const [type, calls] of Object.entries(WRITES)) {
        const ns = await unowned(START[type]), was = shown(ns);
        for (const [m, args] of Object.entries(calls)) {
            n++;
            const r = await cell(`getattr(x, "${m}")(${args})\n1`, ns);
            assert.notEqual(r.ask, "", `${type}.${m}: ${JSON.stringify(r)}`);
            assert.equal(shown(ns), was, `${type}.${m}`);
        }
    }
    assert.equal(n, 22);
});

row("A method that writes its value asks when the cell does not own the value: a call with * or ** is refused and leaves the value as it was", async () => {
    const shapes = [
        ["list", "extend", "x.extend(*[[3]])"], ["list", "extend", "x.extend(**{})"], ["list", "clear", "x.clear(*[])"],
        ["dict", "update", 'x.update(*[{"b": 2}])'], ["dict", "update", 'x.update(**{"b": 2})'], ["dict", "clear", "x.clear(*[])"],
        ["set", "update", "x.update(*[{3}])"], ["set", "update", "x.update(**{})"],
    ];
    for (const [type, m, code] of shapes) for (const hold of [HOLD(m), ""]) {
        const ns = await unowned(START[type]), was = shown(ns);
        const r = await cell(hold + code + "\n1", ns);
        assert.notEqual(r.ask, "", `${code}: ${JSON.stringify(r)}`);
        assert.equal(shown(ns), was, code);
    }
});

row("A method that writes its value asks when the cell does not own the value: the match statement is refused before an arm or a pattern reads the name", async () => {
    const shapes = [
        ["list", "extend", "match 1:\n    case 0:\n        f = x.extend\n    case _:\n        x.extend([3])\n1"],
        ["list", "extend", "match x:\n    case list(extend=f):\n        f([3])\n1"],
        ["list", "extend", "match x:\n    case list():\n        x.extend([3])\n1"],
        ["dict", "update", 'match x:\n    case dict(update=f):\n        f({"b": 2})\n1'],
        ["dict", "update", 'match x:\n    case dict():\n        x.update({"b": 2})\n1'],
        ["set", "update", "match x:\n    case set(update=f):\n        f({3})\n1"],
    ];
    for (const [type, m, code] of shapes) for (const hold of [HOLD(m), ""]) {
        const ns = await unowned(START[type]), was = shown(ns);
        const r = await cell(hold + code, ns);
        assert.match(r.ask, /^not in dialect: Match/, `${type}.${m}: ${JSON.stringify(r)}`);
        assert.equal(shown(ns), was, `${type}.${m}`);
    }
});

row("A method that writes its value asks when the cell does not own the value: a held name left by an earlier cell is a read that asks where it is called", async () => {
    const cases = [
        ["list", "extend", "[3]"], ["dict", "update", '{"b": 1}'], ["set", "update", "{3}"],
    ];
    for (const [type, m, args] of cases) for (const own of [false, true]) {
        const ns = own ? await owned(START[type]) : await unowned(START[type]), was = shown(ns);
        const left = await cell(`def g():\n    return x.${m}`, ns);
        assert.deepEqual([left.ask, left.err], ["", ""], `${type}.${m}: ${JSON.stringify(left)}`);
        const r = await cell(`f = g()\nf(${args})\n1`, ns);
        assert.ok(r.ask.startsWith(`not in dialect: attribute '${m}' of ${type}`), `${type}.${m} owned=${own}: ${JSON.stringify(r)}`);
        assert.equal(shown(ns), was, `${type}.${m}`);
    }
});

// --- a value the cell only partly made ---

row("A method that writes its value asks when the cell does not own the value: a new container over an old one owns only the new one", async () => {
    /** [what an approved cell set up, the cell's code, the old name to check, its repr, the ask it gets]. */
    const cases = [
        ["box = [[1, 2]]", "own = list(box)\nown[0].extend([3])\n1", "box", "[[1, 2]]", ASK("list", "extend")],
        ["box = [[1, 2]]", "own = box[:]\nown[0].extend([3])\n1", "box", "[[1, 2]]", ASK("list", "extend")],
        ["box = [[1, 2]]", "box[0].extend([3])\n1", "box", "[[1, 2]]", ASK("list", "extend")],
        ["inner = [1, 2]", 'own = {"k": inner}\nown["k"].extend([3])\n1', "inner", "[1, 2]", ASK("list", "extend")],
        ["inner = [1, 2]", "own = (inner,)\nown[0].extend([3])\n1", "inner", "[1, 2]", ASK("list", "extend")],
        ["x = [1, 2]", "def f(a):\n    return a\nf(x).extend([3])\n1", "x", "[1, 2]", ASK("list", "extend")],
        ["x = [1, 2]", "no = 0\n(x if no else x).extend([3])\n1", "x", "[1, 2]", ASK("list", "extend")],
        ["x = [1, 2]", "(lambda: x)().extend([3])\n1", "x", "[1, 2]", ASK("list", "extend")],
        ["inner = {1, 2}", "own = [inner]\nown[0].update({3})\n1", "inner", "{1, 2}", ASK("set", "update")],
        ["inner = [1, 2]", 'own = [inner]\nown[0].reverse()\n1', "inner", "[1, 2]", ASK("list", "reverse")],
    ];
    for (const [setup, code, old, was, ask] of cases) {
        const ns = await unowned(setup);
        assert.equal(shown(ns, old), was, setup);
        const r = await cell(code, ns);
        assert.ok(r.ask.startsWith(ask), `${setup} / ${code}: ${JSON.stringify(r)}`);
        assert.equal(shown(ns, old), was, `${setup} / ${code}`);
    }
});

row("A method that writes its value asks when the cell does not own the value: a new value the cell made is its own", async () => {
    const ns = await unowned("x = [1, 2]");
    const r = await cell("own = list(x)\nown.extend([3])\nown", ns);
    assert.deepEqual([r.ask, r.err, r.ran], ["", "", "[1, 2, 3]"]);
    assert.equal(shown(ns, "x"), "[1, 2]");
    const ns2 = await space();
    const r2 = await cell("own = [[1, 2]]\nown[0].extend([3])\nown", ns2);
    assert.deepEqual([r2.ask, r2.err, r2.ran], ["", "", "[[1, 2, 3]]"]);
    const ns3 = await space();
    const r3 = await cell("own = [1, 2]\nalias = own\nalias.extend([3])\nown", ns3);
    assert.deepEqual([r3.ask, r3.err, r3.ran], ["", "", "[1, 2, 3]"]);
    const ns4 = await unowned("box = [[1, 2]]");
    const r4 = await cell("own = box[:]\nown.extend([9])\nown", ns4);
    assert.deepEqual([r4.ask, r4.err, r4.ran.replace(/ /g, "")], ["", "", "[[1,2],9]"]);
    assert.equal(shown(ns4, "box"), "[[1, 2]]");
    const ns5 = await unowned("import numpy as np\nx = np.array([1, 2])");
    const r5 = await cell("l = x.tolist()\nl.extend([3])\nl", ns5);
    assert.deepEqual([r5.ask, r5.err, r5.ran], ["", "", "[1, 2, 3]"]);
    assert.equal(shown(ns5, "x"), "array([1, 2])");
});

// --- another type's own rule ---

row("A method that writes its value asks when the cell does not own the value: a pandas DataFrame keeps its column rule and its own write check", async () => {
    const setup = 'import pandas as pd\ndf = pd.DataFrame({"a": [1, 2], "extend": [3, 4]})';
    const ns = await unowned(setup);
    const df = "   a  extend\n0  1       3\n1  2       4";
    assert.equal(shown(ns, "df"), df);
    const ok = async (code, want, name) => {
        const r = await cell("import pandas as pd\n" + code, ns);
        assert.deepEqual([r.ask, r.err, r.ran.replace(/, /g, ",")], ["", "", want], `${name}: ${JSON.stringify(r)}`);
    };
    await ok("df.columns.tolist()", '["a","extend"]', "columns read");
    await ok("df.extend.tolist()", "[3,4]", "column named like a writing method");
    await ok('d2 = df.copy()\nd2.update(pd.DataFrame({"a": [9]}))\nd2["a"].tolist()', "[9,2]", "its own copy updates");
    assert.equal(shown(ns, "df"), df);
    const bad = async (code, ask, name) => {
        const r = await cell("import pandas as pd\n" + code, ns);
        assert.notEqual(r.ask, "", `${name}: ${JSON.stringify(r)}`);
        assert.ok(ask.test(r.ask), `${name}: ${r.ask}`);
        assert.equal(shown(ns, "df"), df, name);
    };
    await bad('df.update(pd.DataFrame({"a": [9]}))\n1', /a method that writes a value the cell does not own: 'update' of DataFrame/, "update");
    await bad('no = 0\nif no:\n    f = df.update\ndf.update(pd.DataFrame({"a": [9]}))\n1', /a method that writes a value the cell does not own: 'update' of DataFrame/, "update beside a held name");
    await bad('df.insert(0, "b", [9, 9])\n1', /attribute 'insert' of DataFrame/, "insert");
    await bad('df.pop("a")\n1', /attribute 'pop' of DataFrame/, "pop");
    await bad('df.rename(columns={"a": "z"}, inplace=True)\n1', /rename\(\) writes a value the cell does not own \(DataFrame\)/, "rename in place");
    const fresh = await cell('import pandas as pd\nown = pd.DataFrame({"a": [1]})\nown.update(pd.DataFrame({"a": [9]}))\nown["a"].tolist()', await space());
    assert.deepEqual([fresh.ask, fresh.err, fresh.ran], ["", "", "[9]"]);
});

row("A method that writes its value asks when the cell does not own the value: a dict a library returns is not the cell's until the library marks it fresh", async () => {
    const ns = await unowned('import pandas as pd\nx = pd.DataFrame({"a": [1]})');
    const r = await cell('import pandas as pd\nd = x.to_dict()\nd.update({"b": 2})\nd', ns);
    assert.ok(r.ask.startsWith(ASK("dict", "update")), JSON.stringify(r));
    const r2 = await cell("x.to_dict()", ns);
    assert.deepEqual([r2.ask, r2.err, r2.ran], ["", "", '{"a": {"0": 1}}']);
});

row("A method that writes its value asks when the cell does not own the value: os.environ keeps the os subset's own rule and a refusal puts the environment back", async () => {
    const ns = await space();
    const a = await cell('import os\nos.environ.update({"ML_WRITE_OWNER_A": "1"})\nos.environ.get("ML_WRITE_OWNER_A")', ns);
    assert.deepEqual([a.ask, a.err, a.ran], ["", "", '"1"']);
    const b = await cell('import os\nos.environ.setdefault("ML_WRITE_OWNER_B", "1")', ns);
    assert.deepEqual([b.ask, b.err, b.ran], ["", "", '"1"']);
    const c = await cell("import os\nos.environ.clear()\n1", ns);
    assert.match(c.ask, /attribute 'clear' of _Environ/);
    const h = await cell('import os\nf = os.environ.update\nf({"ML_WRITE_OWNER_C": "1"})\n1', ns);
    assert.match(h.ask, /leaves 'f' holding a function or class/);
    const late = await cell('import os\nos.environ.update({"ML_WRITE_OWNER_D": "1"})\nos.system("x")\n1', ns);
    assert.match(late.ask, /attribute 'system' of module/);
    assert.equal(String(py.runPython('import os; repr([os.environ.get(k) for k in ("ML_WRITE_OWNER_C", "ML_WRITE_OWNER_D")])')), "[None, None]");
    await cell('import os\nos.environ.pop("ML_WRITE_OWNER_A", None)\nos.environ.pop("ML_WRITE_OWNER_B", None)', ns);
    assert.equal(String(py.runPython('import os; repr(os.environ.get("ML_WRITE_OWNER_A"))')), "None");
});

row("A method that writes its value asks when the cell does not own the value: a path's property, a known subclass and a collection the dialect does not know keep their own answers", async () => {
    const p = await unowned('import pathlib\nx = pathlib.Path("/a/b")');
    assert.equal((await cell("x.name", p)).ran, '"b"');
    assert.equal((await cell("no = 0\nif no:\n    f = x.name\nx.name", p)).ran, '"b"');
    const c = await unowned('import collections\nx = collections.defaultdict(list)');
    assert.match((await cell('no = 0\nif no:\n    f = x.update\nx.update({"b": 2})\n1', c)).ask, /attribute 'update' of collections.defaultdict/);
    const c2 = await unowned("import collections\nx = collections.deque([1, 2])");
    assert.match((await cell("no = 0\nif no:\n    f = x.extend\nx.extend([3])\n1", c2)).ask, /attribute 'extend' of collections.deque/);
    const c3 = await unowned('import collections\nx = collections.OrderedDict({"a": 1})');
    assert.match((await cell('x.update({"b": 2})\n1', c3)).ask, /attribute 'update' of collections.OrderedDict/);
    const sub = await unowned("class L(list):\n    pass\nx = L([1, 2])"), wasSub = shown(sub);
    assert.match((await cell(HOLD("extend") + "x.extend([3])\n1", sub)).ask, /the class L, which the dialect does not know/);
    assert.equal(shown(sub), wasSub);
    const sub2 = await unowned("class W(list):\n    def extend(self, y):\n        return list.extend(self, y)\nx = W([1, 2])"), wasSub2 = shown(sub2);
    assert.match((await cell("x.extend([3])\n1", sub2)).ask, /the class W, which the dialect does not know/);
    assert.equal(shown(sub2), wasSub2);
});

// --- a value older than the run ---

row("A method that writes its value asks when the cell does not own the value: a value an earlier cell made is put back by a refusal and written by the next cell", async () => {
    let n = 0;
    for (const [type, methods] of Object.entries(REACHED)) for (const m of methods) {
        n++;
        const ns = await owned(START[type]), was = shown(ns);
        await cell("pass", ns);
        await cell("also = 1", ns);
        const call = `x.${m}(${WRITES[type][m]})`;
        const late = await cell(HOLD(m) + call + "\n" + LATE, ns);
        assert.match(late.ask, /attribute 'system' of module/, `${type}.${m}: ${JSON.stringify(late)}`);
        assert.equal(shown(ns), was, `${type}.${m}: older value put back`);
        const ok = await cell(call + "\nx", ns);
        assert.deepEqual([ok.ask, ok.err], ["", ""], `${type}.${m}: ${JSON.stringify(ok)}`);
        assert.notEqual(shown(ns), was, `${type}.${m}: older value written`);
    }
    assert.equal(n, 13);
});

row("A method that writes its value asks when the cell does not own the value: a function an earlier cell left writes the older value and a refusal puts it back", async () => {
    const ns = await owned("x = [1, 2]\ndef g():\n    x.extend([3])");
    assert.equal(shown(ns), "[1, 2]");
    const late = await cell("g()\n" + LATE, ns);
    assert.match(late.ask, /attribute 'system' of module/);
    assert.equal(shown(ns), "[1, 2]");
    const ok = await cell("g()\nx", ns);
    assert.deepEqual([ok.ask, ok.err, ok.ran], ["", "", "[1, 2, 3]"]);
});

// --- a library's function that holds a writing method: last, since such a name stays off the list for every later cell ---

row("A method that writes its value asks when the cell does not own the value: a library's function that holds a writing method leaves the rule in force for later cells", async () => {
    const mk = (name, source, names) => ({ name, source, sha256: createHash("sha256").update(source).digest("hex"), names });
    const libs = [
        mk("writelib", "def g(s):\n    f = s.remove\n    return f(1)\n", ["g"]),
        mk("writelib2", 'def h(d):\n    f = d.update\n    return f({"b": 2})\n', ["h"]),
    ];
    assert.deepEqual(JSON.parse(String(await py.runPythonAsync(libraryLoad(libs, WL.nodes, [])))), [{ name: "writelib", why: "" }, { name: "writelib2", why: "" }]);
    for (const [type, start, code, m] of [
        ["list", START.list, "x.remove(1)\n1", "remove"],
        ["set", START.set, "x.remove(1)\n1", "remove"],
        ["dict", START.dict, 'x.update({"b": 2})\n1', "update"],
        ["set", START.set, "x.update({3})\n1", "update"],
    ]) {
        const ns = await unowned(start), was = shown(ns);
        const r = await cell(code, ns);
        assert.ok(r.ask.startsWith(ASK(type, m)), `${type}.${m}: ${JSON.stringify(r)}`);
        assert.equal(shown(ns), was, `${type}.${m}`);
    }
    for (const [type, start, code, ok] of [
        ["list", START.list, "x.remove(1)", "[2]"],
        ["dict", START.dict, 'x.update({"b": 2})', "{'a': 1, 'b': 2}"],
        ["set", START.set, "x.update({3})", "{1, 2, 3}"],
    ]) {
        const ns = await owned(start), was = shown(ns);
        const late = await cell(code + "\n" + LATE, ns);
        assert.match(late.ask, /attribute 'system' of module/, type);
        assert.equal(shown(ns), was, `${type}: older value put back`);
        const r = await cell(code + "\nx", ns);
        assert.deepEqual([r.ask, r.err], ["", ""], `${type}: ${JSON.stringify(r)}`);
        assert.equal(shown(ns), ok, type);
    }
});
