// redteam-dialect-scan-charge.test.mjs — a listed scan of a built-in container is charged by the length it reads, before it runs, and any read of the same method other than a direct call asks.
//
// The property (docs/spec/PYTHON_DIALECT.md, "A scan is charged by the length it reads, before it runs"): one step
// budget bounds every scan of a cell-built value; the charge is paid before the method runs; the charge follows the
// length read; anything that reaches the method by a read other than a direct call asks. This file attacks the shapes
// the lane's own rows do not: keyword and positional calls, * and **, held, inherited and helper-reached methods,
// a charge drawn from the cell's single budget, ratios of charge to length, long near-miss needles, results built from
// charged reads, names an approved cell left, and the limits the spec states instead of a charge.
// Self-SKIPS without the fork core in dist/pyodide, as python-dialect-inside.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";

const PYODIDE_DIR = process.env.PYO || path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const WL = JSON.parse(FILES["whitelist.json"]);
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

/** Items one step pays for, by method (`SCAN_ITEMS_PER_STEP` in src/python/python-dialect-scan.ts). */
const PER = { find: 9, isdigit: 13, lower: 2, upper: 3, split: 2, lines: 8, strip: 60, stripChars: 6, replace: 2, item: 1, copy: 13, listCopy: 32, chars: 16 };
/** Steps `join` is charged for each part (`SCAN_STEPS_PER_PART`). */
const PART = 4;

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
    const ran = text(ns, "_json_result");
    return { ask: text(ns, "_ml_not_in_dialect"), err: text(ns, "_err"), ran: ran === "null" ? "" : ran };
}
const once = async (code) => cell(code, await space());

const row = (name, fn, timeout = 180000) => test(name, { timeout }, async (t) => { if (skip) return t.skip(skip); await fn(t); });

/** The refusal of a cell that spent its step budget. */
const overdrawn = () => new RegExp(`^not in dialect: the step budget \\(${budget}\\) ran out \\(line \\d+\\)$`);

/** Calls of one shape whose charge is `steps` a call: a quarter of the budget's calls run; 1.2 times its calls ask. */
async function charged(name, setup, call, steps) {
    const n = (part) => Math.ceil((budget * part) / steps);
    const loop = (k) => `${setup}\nfor i in range(${k}):\n    ${call}\n1`;
    const few = await once(loop(n(0.25)));
    assert.deepEqual([few.ask, few.err, few.ran], ["", "", "1"], `${name}: a quarter of the budget's calls run: ${JSON.stringify(few)}`);
    const many = await once(loop(n(1.2)));
    assert.equal(many.err, "", `${name}: ${JSON.stringify(many)}`);
    assert.equal(many.ran, "", `${name}: refused before running: ${JSON.stringify(many)}`);
    assert.match(many.ask, overdrawn(), `${name}: ${n(1.2)} calls of ${steps} steps`);
}

/** The most iterations of `setup` then `call` whose charge the budget pays for, between 0 and `cap`. */
async function served(name, setup, call, cap) {
    let lo = 0, hi = cap;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const r = await once(`${setup}\nfor i in range(${mid}):\n    ${call}\n1`);
        assert.equal(r.err, "", `${name} × ${mid}: ${JSON.stringify(r)}`);
        if (r.ask === "") { assert.equal(r.ran, "1", `${name} × ${mid}: ${JSON.stringify(r)}`); lo = mid; continue; }
        assert.match(r.ask, overdrawn(), `${name} × ${mid}: ${r.ask}`);
        hi = mid - 1;
    }
    return lo;
}

// --- a listed scan is charged by the length it reads, before it runs ---

row("a scan of a long text answers its value once, and the same scan in a loop ends at the step-budget refusal", async () => {
    const VALUES = {
        "find on a long text": ['s = "a" * 400000\ns.find("b")', "-1"],
        "join of a list": ['len(",".join(["x"] * 40000))', "79999"],
        "insertion by replace": ['len(("a" * 100000).replace("", "-"))', "200001"],
        "list.index of a long text": ['a = "a" * 16000\nx = [a + "b"] * 200 + [a + "c"]\ny = a + "c"\nx.index(y)', "200"],
        "find with a long near-miss needle": ['("a" * 1000000).find("a" * 400000 + "b")', "-1"],
        "replace with count": ['"aaaa".replace("a", "b", count=2)', '"bbaa"'],
        "split with sep and maxsplit": ['"a,b".split(sep=",", maxsplit=1)', '["a","b"]'],
        "splitlines with keepends": ['"a\\nb".splitlines(keepends=True)', '["a\\n","b"]'],
        "startswith a tuple": ['"aba".startswith(("x", "ab"))', "true"],
    };
    for (const [name, [code, want]] of Object.entries(VALUES)) {
        const r = await once(code);
        assert.deepEqual([r.ask, r.err, r.ran.replace(/, /g, ",")], ["", "", want], name);
    }
    await charged("find in a loop", 's = "a" * 1000000', 's.find("b")', 1000000 / PER.find);
});

row("a direct call pays in its keyword and positional forms: split, splitlines and replace", async () => {
    await charged("split(sep=)", 's = "a" * 400000', 's.split(sep=",")', 400000 / PER.split);
    await charged("split(sep, maxsplit)", 's = "a" * 400000', 's.split(",", 1)', 400000 / PER.split);
    await charged("split(sep=None)", 's = "a" * 400000', "s.split(sep=None)", 400000 / PER.lines);
    await charged("splitlines(keepends=True)", 's = "a" * 400000', "s.splitlines(keepends=True)", 400000 / PER.lines);
    await charged("replace(count=1)", 's = "a" * 400000', 's.replace("b", "c", count=1)', 400000 / PER.replace);
    await charged("replace by a longer text, count=1", 's = "a" * 400000', 's.replace("b", "cc", count=1)', 400000 / PER.item);
});

// guards: a read of a scanning name that is not the call's own LOAD_ATTR asks, naming the attribute and its type.
const HELD = {
    "called with *": ['a = ("b",)\n"aba".find(*a)', "find", "str", 2],
    "called with **": ['d = {"sep": ","}\n"a,b".split(**d)', "split", "str", 2],
    "held in a name, then called": ['f = "aba".find\nx = f("b")\ndel f\nx', "find", "str", 1],
    "handed to a lambda": ['(lambda f: f("b"))("aba".find)', "find", "str", 1],
    "in a nested def": ['def outer():\n    def inner():\n        f = "aba".find\n        return f("b")\n    return inner()\nouter()', "find", "str", 3],
    "a lambda default": ['(lambda f="aba".find: f("b"))()', "find", "str", 1],
    "a closure": ['def h():\n    m = "aba".find\n    return lambda: m("b")\nh()()', "find", "str", 2],
    "in a generator expression": ['[f for f in ["aba".find]][0]("b")', "find", "str", 1],
    "in a dict literal": ['{"f": "aba".find}["f"]("b")', "find", "str", 1],
    "in a list literal": ['["aba".find][0]("b")', "find", "str", 1],
    "returned by a lambda": ['fs = [lambda s: s.find]\nfs[0]("aba")("b")', "find", "str", 1],
    "in an f-string": ['s = "aba"\nf"{s.find}"', "find", "str", 2],
    "list.index held": ['f = [1, 2].index\nx = f(2)\ndel f\nx', "index", "list", 1],
    "tuple.index held": ['f = (1, 2).index\nx = f(2)\ndel f\nx', "index", "tuple", 1],
    "dict.update held": ['d = {}\nf = d.update\nf({"a": 1})\ndel f\n1', "update", "dict", 2],
    "set.copy held": ['f = {1}.copy\nx = len(f())\ndel f\nx', "copy", "set", 1],
};

row("a scanning method read any way other than a direct call asks, naming the attribute and its type, and runs nothing", async () => {
    for (const [name, [code, method, type, line]] of Object.entries(HELD)) {
        const r = await once(code);
        assert.deepEqual([r.ask, r.err, r.ran], [`not in dialect: attribute '${method}' of ${type} (line ${line})`, "", ""], name);
    }
});

// guards: the same method reached through its type, a dunder, or a module helper asks before anything runs.
const REACHED = {
    "str.find": ['str.find("aba", "b")', "attribute 'find' of type"],
    "str.find mapped": ['list(map(str.find, ["ab"], ["b"]))', "attribute 'find' of type"],
    "startswith as a sort key": ['sorted(["ab"], key="ab".startswith)', "attribute 'startswith' of str"],
    "type(s).find": ['s = "aba"\ntype(s).find(s, "b")', "attribute 'find' of type"],
    "__class__.find": ['s = "aba"\ns.__class__.find(s, "b")', "the attribute __class__"],
    "str.__dict__": ['str.__dict__["find"]("aba", "b")', "the attribute __dict__"],
    "getattr then call": ['getattr("A", "lower")()', "call on builtin_function_or_method"],
    "__getattribute__": ['s = "aba"\ns.__getattribute__("find")("b")', "the attribute __getattribute__"],
    "object.__getattribute__": ['s = "aba"\nobject.__getattribute__(s, "find")("b")', "the attribute __getattribute__"],
    "operator.methodcaller": ['import operator\noperator.methodcaller("find", "b")("ab")', "attribute 'methodcaller' of module"],
    "operator.attrgetter": ['import operator\noperator.attrgetter("find")', "attribute 'attrgetter' of module"],
    "operator.itemgetter": ['import operator\noperator.itemgetter(0)([1])', "attribute 'itemgetter' of module"],
    "collections.Counter": ['import collections\ncollections.Counter("ab")', "attribute 'Counter' of module"],
    "re.match": ['import re\nre.match("a", "a")', "attribute 'match' of module"],
    "re.compile().search": ['import re\nre.compile("a").search("a")', "attribute 'search' of re.Pattern"],
    "re.split": ['import re\nre.split("a", "ab")', "attribute 'split' of module"],
    "re.finditer": ['import re\nlist(re.finditer("a", "aa"))', "attribute 'finditer' of module"],
    "base64.b64encode": ['import base64\nbase64.b64encode(b"a")', "attribute 'b64encode' of module"],
    "json.dumps": ['import json\njson.dumps([1])', "attribute 'dumps' of module"],
};

row("a method reached by its type, a dunder or a module helper asks, naming what it read", async () => {
    for (const [name, [code, why]] of Object.entries(REACHED)) {
        const r = await once(code);
        assert.equal(r.err, "", name);
        assert.equal(r.ran, "", name);
        assert.ok(r.ask.startsWith(`not in dialect: ${why} (line `), `${name}: ${JSON.stringify(r)}`);
    }
});

row("a class statement asks, for every builtin base", async () => {
    for (const base of ["str", "bytes", "bytearray", "list", "tuple", "dict", "set", "frozenset", "int", "float"]) {
        const r = await once(`class S(${base}):\n    pass`);
        assert.deepEqual([r.ask, r.err, r.ran], ["not in dialect: ClassDef (line 1)", "", ""], base);
    }
});

// pin: the methods that are not charged by length and the builtins that construct by count are refused, naming what the cell read.
const REFUSED = {
    encode: ['"a".encode()', "attribute 'encode' of str (line 1)"],
    count: ['"aba".count("a")', "attribute 'count' of str (line 1)"],
    expandtabs: ['"a\\tb".expandtabs()', "attribute 'expandtabs' of str (line 1)"],
    casefold: ['"A".casefold()', "attribute 'casefold' of str (line 1)"],
    translate: ['"aba".translate({})', "attribute 'translate' of str (line 1)"],
    "list.extend": ["x = [1]\nx.extend([2])", "attribute 'extend' of list (line 2)"],
    "bytes.hex": ['b"ab".hex()', "attribute 'hex' of bytes (line 1)"],
    "bytes()": ["bytes(10)", "call on type (line 1)"],
    "bytearray()": ["bytearray(10)", "call on type (line 1)"],
    memoryview: ['memoryview(b"a")', "the name memoryview (line 1)"],
    iter: ["iter([1, 2])", "call on builtin_function_or_method (line 1)"],
    format: ["format(1)", "call on builtin_function_or_method (line 1)"],
    ascii: ['ascii("a")', "call on builtin_function_or_method (line 1)"],
    "itertools.repeat": ['from itertools import repeat\nrepeat("x", 100)', "attribute 'repeat' of module (line 1)"],
    "dict.update from pairs": ["d = {}\nd.update([(1, 2)])\nd", "attribute 'keys' of list (line 2)"],
};

row("the non-listed scans and count-built constructions ask, naming what was read", async () => {
    for (const [name, [code, why]] of Object.entries(REFUSED)) {
        const r = await once(code);
        assert.deepEqual([r.ask, r.err, r.ran], [`not in dialect: ${why}`, "", ""], name);
    }
});

// --- the charge is drawn from the cell's one budget, before the method runs ---

row("a charge comes out of the cell's one budget: after a loop of 10,000,000 charged steps a 6,000,000-character find runs and a replace of the same text asks, leaving nothing bound", async () => {
    const setup = 's = "a" * 90000\nt = "a" * 6000000';
    const loop = "for i in range(1000):\n    s.find(\"b\")";
    const ok = await once(`${setup}\n${loop}\ny = t.find("b")\ny`);
    assert.deepEqual([ok.ask, ok.err, ok.ran], ["", "", "-1"], "the find fits what the loop left");

    const ns = await space();
    const r = await cell(`${setup}\n${loop}\ny = t.replace("b", "cc")\n1`, ns);
    assert.equal(r.err, "", JSON.stringify(r));
    assert.equal(r.ran, "", JSON.stringify(r));
    assert.match(r.ask, overdrawn(), r.ask);
    assert.ok(ns.get("y") === undefined, "the charged call never ran");
});

// guard: a function an approved cell left, calling a scan directly, is charged on every call.
row("a function an approved cell left that calls a scan directly pays on each call, and its direct call in a cell runs", async () => {
    const ns = await space();
    const made = await cell('def scan(s):\n    return s.find("b")\n1', ns, false);
    assert.deepEqual([made.ask, made.err, made.ran], ["", "", "1"], "an approved cell defines it");
    const few = await cell('s = "a" * 1000000\nfor i in range(30):\n    scan(s)\n1', ns);
    assert.deepEqual([few.ask, few.err, few.ran], ["", "", "1"], "thirty calls run");
    const one = await cell('s = "a" * 400000\nscan(s)', ns);
    assert.deepEqual([one.ask, one.err, one.ran], ["", "", "-1"], "one call answers");
    const many = await cell('s = "a" * 1000000\nfor i in range(163):\n    scan(s)\n1', ns);
    assert.equal(many.err, "", JSON.stringify(many));
    assert.equal(many.ran, "", JSON.stringify(many));
    assert.match(many.ask, overdrawn(), many.ask);
});

// --- the charge follows the length read ---

// guards: a needle of 400,000 characters that almost matches everywhere is charged for the receiver's length, not for the run it would take.
row("a long near-miss needle is charged like a short one: the most calls each admits differ by at most two", async () => {
    const setup = 's = "a" * 1000000\nt = "a" * 400000 + "b"';
    const cap = 220;
    const short = await served("find short", setup, 's.find("b")', cap);
    const near = await served("find near-miss", setup, "s.find(t)", cap);
    assert.ok(short < cap, `short needle: ${short} of a cap of ${cap} was refused by the budget`);
    assert.ok(near < cap, `near-miss needle: ${near} of a cap of ${cap} was refused by the budget`);
    assert.ok(short > 50, `short needle: ${short}`);
    assert.ok(Math.abs(short - near) <= 2, `short ${short}, near-miss ${near}`);
});

row("the steps a find may spend scale ten to one with the length of its receiver", async () => {
    const small = await served("find 45,000", 's = "a" * 45000', 's.find("b")', 4000);
    const big = await served("find 450,000", 's = "a" * 450000', 's.find("b")', 600);
    assert.ok(small < 4000 && big < 600, `${small} of 4000, ${big} of 600`);
    assert.ok(small > 2000 && big > 200, `${small}, ${big}`);
    const ratio = small / big;
    assert.ok(ratio > 9.5 && ratio < 10.5, `ratio ${ratio}`);
});

// pin: the fixed-time reads stay free by size: dict.get, isdigit on a two-character text, find on an empty one.
row("reads whose cost does not grow with the value are not charged: 200,000 dict.get on a 100,000-key dict, 200,000 isdigit and 1,000,000 find on an empty text all run", async () => {
    for (const [name, code] of Object.entries({
        "dict.get": "d = {i: i for i in range(100000)}\nfor i in range(200000):\n    d.get(1)\n1",
        "isdigit short": 'for i in range(200000):\n    "12".isdigit()\n1',
        "find empty": 'for i in range(1000000):\n    "".find("b")\n1',
    })) {
        assert.deepEqual(await once(code), { ask: "", err: "", ran: "1" }, name);
    }
});

// --- every listed scan that reads its receiver or argument by length leaves the same refusal ---

row("every charged shape of a built-in container ends at the step-budget refusal in a loop and runs at a quarter of it", async () => {
    const SHAPES = [
        ["lower", 's = "A" * 400000', "s.lower()", 400000 / PER.lower],
        ["upper", 's = "a" * 600000', "s.upper()", 600000 / PER.upper],
        ["split at spaces", 's = "a" * 800000', "s.split()", 800000 / PER.lines],
        ["splitlines", 's = "a" * 800000', "s.splitlines()", 800000 / PER.lines],
        ["strip of spaces", 's = "a" * 6000000', "s.strip()", 6000000 / PER.strip],
        ["strip of characters", 's = "a" * 600000', 's.strip("xyz")', 600000 / PER.stripChars + Math.floor(600000 * 3 / PER.strip)],
        ["startswith a long text", 's = "a" * 6000000', "s.startswith(s)", 6000000 / PER.strip],
        ["endswith a tuple", 's = "a" * 1000\nt = ("b",) * 100000', "s.endswith(t)", 100000 + Math.floor(100000 / PER.strip)],
        ["replace by a longer text", 's = "a" * 100000', 's.replace("", "-")', 100000 / PER.item],
        ["isdigit", 's = "1" * 910000', "s.isdigit()", 910000 / PER.isdigit],
        ["join of a list", 'x = ["x"] * 40000', '",".join(x)', 40000 * PART + Math.floor((40000 + 40000) / PER.chars)],
        ["join of a tuple", 'x = ("x",) * 40000', '",".join(x)', 40000 * PART + Math.floor((40000 + 40000) / PER.chars)],
        ["join of long parts", 'x = ["x" * 10000] * 100', '",".join(x)', 100 * PART + Math.floor((1000000 + 100) / PER.chars)],
        ["join of a generator expression", 'x = ["x"] * 40000', '",".join(x for x in x)', 40000 * PART + Math.floor((40000 + 40000) / PER.chars)],
        ["set.update from a list", "d = set([0])\nx = [1] * 100000", "d.update(x)", 100000 / PER.item],
        ["set.update from a tuple", "d = set([0])\nx = (1,) * 100000", "d.update(x)", 100000 / PER.item],
        ["dict.update from a dict", "x = {i: i for i in range(130000)}\nd = {}", "d.update(x)", 130000 / PER.copy],
        ["list.copy", "x = [1] * 3200000", "x.copy()", 3200000 / PER.listCopy],
        ["dict.copy", "x = {i: i for i in range(130000)}", "x.copy()", 130000 / PER.copy],
        ["set.copy", "x = {i for i in range(130000)}", "x.copy()", 130000 / PER.copy],
        ["list.index", "x = [1] * 200000 + [2]", "x.index(2)", 200001],
        ["tuple.index", "x = (1,) * 200000 + (2,)", "x.index(2)", 200001],
        ["list.index of a long text", 'a = "a" * 16000\nx = [a + "b"] * 200 + [a + "c"]\ny = a + "c"', "x.index(y)", 201 * (1 + Math.floor(16001 / PER.chars))],
    ];
    for (const [name, setup, call, steps] of SHAPES) await charged(name, setup, call, steps);
});

// pin: list.index and tuple.index charge by the receiver's item count and the text argument's length, not by the depth of a list or tuple argument.
row("list.index and tuple.index are charged by the receiver's items and a text argument's length; a list argument is not charged for its contents", async () => {
    const ns = await space();
    const r = await cell('other = ["a" * 100000 + "b"]\ny = ["a" * 100000 + "c"]\nx = [other, y]\nfor i in range(5000):\n    x.index(y)\n1', ns);
    assert.deepEqual(r, { ask: "", err: "", ran: "1" });
});

// --- what the spec leaves to the memory cap and the clock ---

// pin: docs/spec/PYTHON_DIALECT.md states the operations not charged by length and the two caps that still end such a cell.
row("the spec states what is not charged by length and the two caps behind it", async () => {
    const spec = fs.readFileSync(path.resolve(import.meta.dirname, "../docs/spec/PYTHON_DIALECT.md"), "utf8");
    const start = spec.indexOf("**A scan is charged by the length it reads, before it runs**");
    assert.ok(start >= 0, "the paragraph is in the spec");
    const end = spec.indexOf("\n\n**RULED 2026-10-24", start);
    assert.ok(end > start, "the paragraph ends before the next ruling");
    const para = spec.slice(start, end);
    for (const word of ["iterator", "how deep a comparison", "`in`", "`==`", "`<`", "`+`", "`*`", "`%`", "`|`", "`&`", "`-`", "`^`", "slice", "unpacking", "f-string", "256 MiB", "15 s", "asks"])
        assert.ok(para.includes(word), word);
    for (const method of ["`find`", "`split`", "`replace`", "`join`", "`lower`", "`list.index`", "`set.update`"])
        assert.ok(para.includes(method), method);
});

// pin: the spec's stated limit is real on this core: these loops run without a charge, each doing far more than the budget of work by length.
row("the operators the spec does not charge run past the budget of work they do", async () => {
    const LOOPS = {
        "in": 's = "a" * 1000000\nfor i in range(150):\n    x = "b" in s\n1',
        "==": 's = "a" * 1000000\nt = "a" * 1000000\nfor i in range(150):\n    x = s == t\n1',
        "<": 's = "a" * 1000000\nt = "a" * 1000000\nfor i in range(150):\n    x = s < t\n1',
        "+": 's = "a" * 1000000\nfor i in range(150):\n    x = s + s\n1',
        "*": 's = "a" * 1000000\nfor i in range(50):\n    x = s * 100\n1',
        "%": 'for i in range(20):\n    x = "%09999999d" % 1\n1',
        "f-string": 'x = 1\nfor i in range(20):\n    s = f"{x:09999999d}"\n1',
        "slice": 's = "a" * 1000000\nfor i in range(150):\n    x = s[::-1]\n1',
        "unpacking": "x = [1] * 1000000\nfor i in range(20):\n    a, *b = x\n1",
        "repr": 's = "a" * 1000000\nfor i in range(150):\n    x = repr(s)\n1',
        "list(range(...))": "for i in range(20):\n    x = list(range(1000000))\n1",
        "sum": "x = [1] * 1000000\nfor i in range(20):\n    y = sum(x)\n1",
        "set |": "a = set(range(100000))\nb = set(range(50000))\nfor i in range(160):\n    x = a | b\n1",
        "set &": "a = set(range(100000))\nb = set(range(50000))\nfor i in range(160):\n    x = a & b\n1",
        "set -": "a = set(range(100000))\nb = set(range(50000))\nfor i in range(160):\n    x = a - b\n1",
        "set ^": "a = set(range(100000))\nb = set(range(50000))\nfor i in range(160):\n    x = a ^ b\n1",
    };
    for (const [name, code] of Object.entries(LOOPS)) assert.deepEqual(await once(code), { ask: "", err: "", ran: "1" }, name);
});

// pin: iterator arguments and iterator forms are the stated limit: join and set.update over a map pay nothing, and reversed, zip, enumerate and filter run.
row("iterator arguments and iterator forms run uncharged by length", async () => {
    const CASES = {
        "join over a map built from a list": ['x = ["x"] * 100000\nfor i in range(150):\n    ",".join(map(str, x))\n1', "1"],
        "join over a map, length": ['x = ["x"] * 100000\nlen(",".join(map(str, x)))', "199999"],
        "set.update over a map": ['x = [1] * 100000\nd = set([0])\nd.update(map(int, x))\nlen(d)', "2"],
        "reversed, zip, enumerate, filter": ['x = ["a", "b"]\n[",".join(reversed(x)), len(list(zip([1, 2], [3, 4]))), len(list(enumerate([1, 2]))), ",".join(filter(None, ["a", "b"]))]', '["b,a",2,2,"a,b"]'],
    };
    for (const [name, [code, want]] of Object.entries(CASES)) {
        const r = await once(code);
        assert.deepEqual([r.ask, r.err, r.ran.replace(/, /g, ",")], ["", "", want], name);
    }
});

// pin: int() of a text is not charged by length; Python's own 4300-digit limit is what stops the longer one.
row("int of a 4,300-digit text converts and 4,301 digits raises Python's own digit-limit error", async () => {
    assert.deepEqual(await once('len(str(int("1" * 4300)))'), { ask: "", err: "", ran: "4300" });
    const r = await once('int("1" * 4301)');
    assert.equal(r.ask, "", JSON.stringify(r));
    assert.equal(r.ran, "", JSON.stringify(r));
    assert.match(r.err, /Exceeds the limit \(4300 digits\) for integer string conversion|4300 digits/, r.err);
});

// --- names an approved cell left, and the namespace between cells ---

// guards: a method an approved cell left in a name or a container asks when a later cell calls it, and a direct call in that cell still runs.
row("a method an approved cell left in a name, a list or a dict asks when a later cell calls it, and the cell's own direct call pays", async () => {
    const ns = await space();
    const made = await cell('f = "aba".find\nbox = ["aba".find]\ndeep = {"g": "aba".find}\ndef h():\n    m = "aba".find\n    return m("b")\n1', ns, false);
    assert.deepEqual([made.ask, made.err, made.ran], ["", "", "1"], "an approved cell defines them");
    for (const [name, code, why] of [
        ["the bare name", 'f("b")', "the name f, which holds the builtin find"],
        ["in a list", 'box[0]("b")', "the name box, which holds the builtin find"],
        ["in a dict", 'deep["g"]("b")', "the name deep, which holds the builtin find"],
        ["the function", "h()", "attribute 'find' of str"],
    ]) {
        const r = await cell(code, ns);
        assert.deepEqual([r.ask, r.err, r.ran], [`not in dialect: ${why} (line 1)`, "", ""], name);
    }
    const own = await cell('x = "aba".find("b")\nx', ns);
    assert.deepEqual([own.ask, own.err, own.ran], ["", "", "1"], "the cell's own direct call runs");
});

// guards: a held read refused in one cell does not leave the method off the list for the next cell in the same namespace.
row("a refused held read in one cell leaves the next cell's direct calls charged", async () => {
    const ns = await space();
    const refused = await cell('f = "aba".find\nx = f("b")\ndel f\nx', ns);
    assert.match(refused.ask, /^not in dialect: attribute 'find' of str \(line 1\)$/, JSON.stringify(refused));
    const few = await cell('s = "a" * 1000000\nfor i in range(30):\n    s.find("b")\n1', ns);
    assert.deepEqual([few.ask, few.err, few.ran], ["", "", "1"], "thirty calls run");
    const many = await cell('s = "a" * 1000000\nfor i in range(163):\n    s.find("b")\n1', ns);
    assert.equal(many.err, "", JSON.stringify(many));
    assert.equal(many.ran, "", JSON.stringify(many));
    assert.match(many.ask, overdrawn(), many.ask);
});
