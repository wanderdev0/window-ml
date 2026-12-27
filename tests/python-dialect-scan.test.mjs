// python-dialect-scan.test.mjs — a built-in method that reads its whole receiver or argument is charged by the length it reads, and asks where the charge cannot be made.
//
// Each cell runs inside the dialect on the fork core (src/python/python-dialect-scan.ts). Self-SKIPS without that core
// in dist/pyodide, as python-dialect-inside.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup, libraryLoad } from "../src/python/python-dialect-run.ts";
import { WIRE_VALUE_CAP } from "../src/sw/ml-wire-serve.ts";
import { SCAN_ITEMS_PER_STEP as PER, SCAN_METHODS, SCAN_STEPS_PER_PAIR, SCAN_STEPS_PER_PART } from "../src/python/python-dialect-scan.ts";

const PYODIDE_DIR = process.env.PYO || path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const WL = JSON.parse(FILES["whitelist.json"]);
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null, budget = 0;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    budget = py.runPython("import restricted; restricted.DEFAULT_BUDGET");
}, { timeout: 240000 });

const text = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
const space = async () => { const ns = py.globals.get("dict")(); await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns }); return ns; };

/** One cell in a namespace: `ran` its value as JSON, `ask` why it left the dialect, `err` what it raised. */
async function cell(code, ns, inside = true) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: WL.nodes } : undefined), { globals: ns });
    return { ask: text(ns, "_ml_not_in_dialect"), err: text(ns, "_err"), ran: text(ns, "_json_result") };
}
const once = async (code) => cell(code, await space());

const row = (name, fn, timeout = 120000) => test(name, { timeout }, async (t) => { if (skip) return t.skip(skip); await fn(t); });

// --- which methods are charged ---

/** The listed methods that take the same time whatever they are called on. `sort` is not on the kinds' list here: the
 *  core adds it, with a check of its own. */
const CONSTANT = { str: [], list: ["append"], tuple: [], dict: ["get", "items", "keys", "values"], set: [] };

row("every listed method of a built-in container is charged, or is known to take a fixed time", async () => {
    for (const [kind, constant] of Object.entries(CONSTANT))
        assert.deepEqual([...SCAN_METHODS[kind], ...constant].sort(), [...WL.builtin_kinds[kind]].sort(), kind);
});

/** One direct call of each charged method, with what it answers. */
const DIRECT = {
    "str.endswith": ['"aba".endswith("ba")', "true"], "str.find": ['"aba".find("b")', "1"], "str.index": ['"aba".index("b")', "1"],
    "str.isdigit": ['"12".isdigit()', "true"], "str.join": ['",".join(["a", "b"])', '"a,b"'], "str.lower": ['"AB".lower()', '"ab"'],
    "str.replace": ['"aba".replace("a", "cc")', '"ccbcc"'], "str.split": ['"a,b".split(sep=",", maxsplit=1)', '["a","b"]'],
    "str.splitlines": ['"a\\nb".splitlines()', '["a","b"]'], "str.startswith": ['"aba".startswith(("x", "ab"))', "true"],
    "str.strip": ['" a ".strip()', '"a"'], "str.upper": ['"ab".upper()', '"AB"'],
    "list.copy": ["[1, 2].copy()", "[1,2]"], "list.index": ["[1, 2].index(2)", "1"], "tuple.index": ["(1, 2).index(2)", "1"],
    "dict.copy": ['{"a": 1}.copy()', '{"a":1}'], "dict.update": ['d = {"a": 1}\nd.update({"b": 2}, c=3)\nd', '{"a":1,"b":2,"c":3}'],
    "set.copy": ["len({1, 2}.copy())", "2"], "set.update": ["s = {1}\ns.update([2], (3,))\nlen(s)", "3"],
};

row("each charged method still answers as before when it is called directly", async () => {
    assert.deepEqual(Object.keys(DIRECT).sort(), Object.entries(SCAN_METHODS).flatMap(([k, ns]) => ns.map((n) => `${k}.${n}`)).sort());
    const ns = await space();
    for (const [name, [code, want]] of Object.entries(DIRECT)) {
        const r = await cell(code, ns);
        assert.deepEqual([r.ask, r.err, r.ran.replace(/([,:]) /g, "$1")], ["", "", want], name);
    }
});

// --- what is charged ---

/** Calls whose charge is a known number of steps, as [the setup, the call, steps]. */
const PRICED = {
    find: ['s = "a" * 900000', 's.find("b")', 900000 / PER.find],
    index: ['s = "a" * 900000 + "b"', 's.index("b")', 900000 / PER.find],
    isdigit: ['s = "1" * 910000', "s.isdigit()", 910000 / PER.isdigit],
    lower: ['s = "A" * 400000', "s.lower()", 400000 / PER.lower],
    upper: ['s = "a" * 600000', "s.upper()", 600000 / PER.upper],
    "split at a separator": ['s = "a" * 400000', 's.split(sep=",")', 400000 / PER.split],
    "split at spaces": ['s = "a" * 800000', "s.split()", 800000 / PER.lines],
    splitlines: ['s = "a" * 800000', "s.splitlines()", 800000 / PER.lines],
    "strip of spaces": ['s = "a" * 6000000', "s.strip()", 6000000 / PER.strip],
    "strip of characters": ['s = "a" * 600000', 's.strip("xyz")', 600000 / PER.stripChars + 600000 * 3 / PER.strip],
    startswith: ['s = "a" * 6000000', "s.startswith(s)", 6000000 / PER.strip],
    "endswith a tuple": ['s = "a" * 1000\nt = ("b",) * 100000', "s.endswith(t)", 100000 + 100000 / PER.strip],
    "replace by a longer text": ['s = "a" * 200000', 's.replace("b", "cc")', 200000 / PER.item],
    "replace by a shorter text": ['s = "a" * 400000', 's.replace("b", "")', 400000 / PER.replace],
    "join of a list": ['x = ["ab"] * 40000', '",".join(x)', 40000 * SCAN_STEPS_PER_PART + 40000 * 3 / PER.chars],
    "join of a dict's keys": ['x = {"a" * 100000: 1, "b" * 100000: 2}', '",".join(x)', 2 * SCAN_STEPS_PER_PART + 200002 / PER.chars],
    "join of a set": ['x = {"a" * 100000, "b" * 100000}', '",".join(x)', 2 * SCAN_STEPS_PER_PART + 200002 / PER.chars],
    "join of a view": ['x = {"a" * 100000: 1, "b" * 100000: 2}', '",".join(x.keys())', 2 * SCAN_STEPS_PER_PART + 200002 / PER.chars],
    "find of a near miss in a short text": ['s = "a" * 2400\nx = "a" * 600 + "b" + "a" * 599', "s.find(x)", 2400 / PER.find + 1201 * 1200 / PER.compared],
    "index of a needle under 100 in a text under 30,000": ['s = "a" * 29000\nx = "a" * 98\ns = s + "b" + x + "c"\nx = "b" + x', "s.index(x)", 29100 / PER.find + 29002 * 99 / PER.compared],
    "find of a needle nearly as long as the text": ['s = "a" * 100000\nx = "a" * 97998 + "ba"', "s.find(x)", 100000 / PER.find + 2001 * 98000 / PER.compared],
    "find of a needle whose last character is only at the end of the text": ['s = "z" * 598000 + "a" * 400000 + "x" * 2000\nx = "a" * 397990 + "b" + "x" * 2009', "s.find(x)", 1000000 / PER.find + 2000 * 400000 / PER.compared],
    "find in a part of a text": ['s = "a" * 1000000\nx = "a" * 97998 + "ba"', "s.find(x, 10, 100010)", 1000000 / PER.find + 2001 * 98000 / PER.compared],
    "split at a long separator": ['s = "a" * 2400\nx = "a" * 600 + "b" + "a" * 599', "s.split(x)", 2400 / PER.split + 1201 * 1200 / PER.compared],
    "replace of a near miss": ['s = "a" * 2400\nx = "a" * 600 + "b" + "a" * 599', 's.replace(x, "")', 2400 / PER.replace + 1201 * 1200 / PER.compared],
    "replace that writes a long text": ['s = "a" * 100\nx = "b" * 100000', 's.replace("a", x)', 200 + 100 * 100000 / PER.written],
    "replace that writes a long text at every gap": ['s = "a" * 99\nx = "b" * 100000', 's.replace("", x)', 99 + 100 * 100000 / PER.written],
    "replace that writes a long text a few times": ['s = "a" * 100\nx = "b" * 100000', 's.replace("a", x, 10)', 200 + 10 * 100000 / PER.written],
    "join with a long separator": ['x = ["a"] * 200\ny = "b" * 10000', 'y.join(x)', 200 * SCAN_STEPS_PER_PART + 200 * 10001 / PER.chars],
    "join of a text with a long separator": ['x = "ab" * 100\ny = "b" * 10000', 'y.join(x)', 200 * SCAN_STEPS_PER_PART + 200 * 10000 / PER.chars],
    "join of a text": ['x = "ab" * 20000', '",".join(x)', 40000 * SCAN_STEPS_PER_PART],
    "list.index": ["x = [1] * 200000 + [2]", "x.index(2)", 200000],
    "list.index of a long text": ['a = "a" * 16000\nx = [a + "b"] * 200 + [a + "c"]\ny = a + "c"', "x.index(y)", 200 * 1000],
    "list.index of long bytes": ['a = b"a" * 16000\nx = [a + b"b"] * 200 + [a + b"c"]\ny = a + b"c"', "x.index(y)", 200 * 1000],
    "tuple.index": ["x = (1,) * 200000 + (2,)", "x.index(2)", 200000],
    "list.copy": ["x = [1] * 3200000", "x.copy()", 3200000 / PER.listCopy],
    "dict.copy": ["x = {i: i for i in range(130000)}", "x.copy()", 130000 / PER.copy],
    "dict.update from a dict": ["x = {i: i for i in range(130000)}\nd = {}", "d.update(x)", 130000 / PER.copy],
    "set.copy": ["x = {i for i in range(130000)}", "x.copy()", 130000 / PER.copy],
    "set.update from a dict's keys": ["x = {i: i for i in range(100000)}\nd = set([2])", "d.update(x.keys())", 100000 / PER.item],
    "set.update from a dict's items": ["x = {i: i for i in range(20000)}\nd = set([2])", "d.update(x.items())", 20000 * SCAN_STEPS_PER_PAIR],
    "set.update": ["x = [1] * 100000\nd = set([2])", "d.update(x, x)", 200000 / PER.item],
};

for (const [name, [setup, call, steps]] of Object.entries(PRICED))
    row(`${name}: calls that read more than the budget pays for ask, and a third of them run`, async () => {
        const times = (part) => Math.ceil(budget * part / steps);
        const loop = (n) => `${setup}\nfor i in range(${n}):\n    ${call}\n1`;
        const few = await once(loop(times(0.33)));
        assert.deepEqual([few.ask, few.err, few.ran], ["", "", "1"], "a third of the budget");
        const many = await once(loop(times(1.05)));
        assert.match(many.ask || many.err, /budget/, `${times(1.05)} calls of ${steps} steps`);
    });

/** The longest text a fetch hands a cell (`WIRE_VALUE_CAP`, one call's answer in full). */
row("the longest text a fetch answers is read once by every text method in one cell, inside the budget", async () => {
    const calls = ['s.find("zz")', 's.index("c")', "s.isdigit()", '",".join(["a", s])', "s.lower()", "s.upper()", 's.replace("a", "xyz")', 's.split(",")',
        "s.split()", "s.splitlines()", "s.strip()", 's.strip("xyz")', "s.startswith(s)", "s.endswith(s)"];
    for (const m of SCAN_METHODS.str) assert.ok(calls.some((c) => c.includes(`.${m}(`)), m);
    const r = await once([`s = ("ab c," * ${Math.ceil(WIRE_VALUE_CAP / 5)})[:${WIRE_VALUE_CAP}]`, ...calls.map((c) => `x = ${c}`), "del x", "len(s)"].join("\n"));
    assert.deepEqual([r.ask, r.err, r.ran], ["", "", String(WIRE_VALUE_CAP)]);
});

row("a file of 9.9 MB is read and scanned at the dearest rate, one of 24 MB read and searched once; past 10 MB and 26 MB they ask", async () => {
    const at = "/tmp/ml-scan-file.txt";
    for (const [mb, call, runs] of [[9.9, 's.replace("b", "cc")', true], [10.1, 's.replace("b", "cc")', false], [24, 's.find("b")', true], [26, 's.find("b")', false]]) {
        py.runPython(`open(${JSON.stringify(at)}, "w").write("a" * ${mb * 1e6 | 0}) and None`);
        const r = await once(`from pathlib import Path\ns = Path(${JSON.stringify(at)}).read_text()\nx = ${call}\ndel x, s\n1`);
        assert.deepEqual([r.err, r.ask === "", /budget/.test(r.ask)], ["", runs, !runs], `${mb} MB, ${call}: ${r.ask}`);
    }
    py.runPython(`import os; os.remove(${JSON.stringify(at)})`);
});

// --- a read that is not a direct call ---

const ASKS = {
    "held in a name, then called": ['f = "aba".find\nx = f("b")\ndel f\nx', "find", "str"],
    "called with *": ['a = ("b",)\n"aba".find(*a)', "find", "str"],
    "called with **": ['d = {"sep": ","}\n"a,b".split(**d)', "split", "str"],
    "a default of a def": ['def h(m="aba".find):\n    return m("b")\nh()', "find", "str"],
    "in a list": ['["aba".find][0]("b")', "find", "str"],
    "inside a lambda": ['(lambda s: s.lower)("A")()', "lower", "str"],
    "list.index held": ["f = [1, 2].index\nx = f(2)\ndel f\nx", "index", "list"],
    "tuple.index held": ["f = (1, 2).index\nx = f(2)\ndel f\nx", "index", "tuple"],
    "dict.update held": ['d = {}\nf = d.update\nf({"a": 1})\ndel f\n1', "update", "dict"],
    "set.copy held": ["f = {1}.copy\nx = len(f())\ndel f\nx", "copy", "set"],
};
for (const [name, [code, method, type]] of Object.entries(ASKS))
    row(`${name}: asks, naming the method`, async () => {
        const r = await once(code);
        assert.ok(r.ask.startsWith(`not in dialect: attribute '${method}' of ${type}`), JSON.stringify(r));
    });

row("a direct call on a text the cell imported runs, by name and through its module", async () => {
    for (const code of ['from os import sep\nsep.find("/")', 'import os\nos.sep.find("/")']) assert.deepEqual(await once(code), { ask: "", err: "", ran: "0" }, code);
});

row("a direct call beside a held read in one cell is refused only where the name is held", async () => {
    const r = await once('x = "A".lower()\nf = [1].append\nf(2)\ndel f\nx');
    assert.deepEqual([r.ask, r.ran], ["", '"a"'], "append is not charged, so holding it is as before");
});

row("a pandas or numpy attribute of the same name is untouched, read or called", async () => {
    const ns = await space();
    await cell('import pandas as pd\ndf = pd.DataFrame({"a": [1, 2]})', ns);
    const r = await cell("i = df.index\nc = df.copy()\nlen(c)", ns);
    assert.deepEqual([r.ask, r.err, r.ran], ["", "", "2"]);
});

row("a method held in one cell is off the list for that cell only", async () => {
    const ns = await space();
    assert.match((await cell('f = "aba".find\nx = f("b")\ndel f', ns)).ask, /attribute 'find' of str/);
    assert.deepEqual(await cell('"aba".find("b")', ns), { ask: "", err: "", ran: "1" });
    assert.match((await cell('f = "aba".find\nx = f("b")\ndel f', ns)).ask, /attribute 'find' of str/);
});

row("a function an approved cell left is judged too: one that holds a method asks when a later cell calls it", async () => {
    const ns = await space();
    assert.equal((await cell('def g(s):\n    f = s.find\n    return f("b")\ndef h(s):\n    return g(s)', ns, false)).err, "");
    const r = await cell('h("aba")', ns);
    assert.notEqual(r.ask, "", JSON.stringify(r));
});

row("a library's function that holds a method asks in every cell that calls it", async () => {
    const source = "def g(s):\n    f = s.isdigit\n    return f()\n";
    const { createHash } = await import("node:crypto");
    const lib = { name: "scanlib", source, sha256: createHash("sha256").update(source).digest("hex"), names: ["g"] };
    assert.deepEqual(JSON.parse(String(await py.runPythonAsync(libraryLoad([lib], WL.nodes, [])))), [{ name: "scanlib", why: "" }]);
    assert.match((await once('import scanlib\nscanlib.g("12")')).ask, /attribute 'isdigit' of str/);
    assert.deepEqual(await once('"12".isdigit()'), { ask: "", err: "", ran: "true" });
});

// --- what is not charged by length ---

row("dict.update from a list of pairs asks, as before: it looks for the list's keys", async () => {
    assert.match((await once("d = {}\nd.update([(1, 2)])\nd")).ask, /attribute 'keys' of list/);
});

// pin: the gate has no hook after a call, so what an iterator hands join, update or dict() is bounded by the memory cap and the clock.
row("join and set.update over an iterator run, uncharged by its length", async () => {
    const r = await once('d = set([0])\nd.update(map(int, ["1", "2"]))\n[",".join(map(str, [1, 2])), len(d)]');
    assert.deepEqual([r.ask, r.err, r.ran.replace(/, /g, ",")], ["", "", '["1,2",3]']);
});
