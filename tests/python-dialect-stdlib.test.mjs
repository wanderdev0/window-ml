// python-dialect-stdlib.test.mjs — the standard library's math, json, re flags and collections inside the Python dialect: what runs, what asks and what a call is charged, on the real fork core.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { STDLIB_MEMBERS, STDLIB_LEFT_OUT, STDLIB_STEPS, JSON_MAX_DEPTH } from "../src/python/python-dialect-stdlib.ts";
import { COLLECTION_MEMBERS, COLLECTION_STEPS, DEFAULT_FACTORIES, MORE_CONSUMERS } from "../src/python/python-dialect-collections.ts";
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
const T = { timeout: 240000 };

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core"; return; }
    await startPackages(py);
    assert.equal(py.runPython(dialectSetup(FILES)), "");
}, T);

const fresh = () => py.globals.get("dict")();
/** One cell in `ns` as the worker runs it: its refusal, error and printed text. */
async function cell(code, ns = fresh(), inside = true) {
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: NODES } : null), { globals: ns });
    const refused = inside ? ns.get("_ml_not_in_dialect") : undefined;
    return { refused: refused ? String(refused) : "", error: ns.get("_err") };
}
/** What `v` is after the cell, as its repr, or the last line of its error. */
const shown = (ns, r) => r.error ? String(r.error).trim().split("\n").at(-1) : String(py.globals.get("repr")(ns.get("v")));
/** The repr of an expression over what a run holds. */
const held = (ns, code) => String(py.runPython(`repr(${code})`, { globals: ns }));
/** The cell runs inside and gives what plain Python gives. */
async function same(code) {
    const [a, b] = [fresh(), fresh()];
    const inside = await cell(code, a), plain = await cell(code, b, false);
    assert.equal(inside.refused, "", code);
    assert.equal(shown(a, inside), shown(b, plain), code);
}
/** The cell asks, with a reason that holds `why`. */
async function asks(code, why) {
    const r = await cell(code);
    assert.ok(r.refused.includes(why), `${code}: ${r.refused || r.error || "ran inside"}`);
}

/** What a cell costs, in steps, over values `setup` left in the run. */
async function cost(setup, code) {
    const ns = fresh();
    assert.equal((await cell(setup, ns, false)).error, null, setup);
    const r = await cell(code, ns);
    assert.deepEqual([r.refused, r.error], ["", null], code);
    return py.runPython("import _restricted; _restricted.steps()");
}

// --- the tables ------------------------------------------------------------------------------------------------------------

test("every public name of the three modules is admitted, in the manifest, or left out with a reason", T, async (t) => {
    if (skip) return t.skip(skip);
    const manifest = JSON.parse(FILES["manifest-stdlib.json"]).modules;
    for (const [mod, names] of Object.entries(STDLIB_MEMBERS)) {
        const here = JSON.parse(py.runPython(`import json, ${mod}; json.dumps([n for n in dir(${mod}) if not n.startswith("_")])`));
        assert.ok(here.length > 10);
        const placed = [...Object.keys(names), ...(manifest[mod] ?? []), ...Object.keys(STDLIB_LEFT_OUT[mod])];
        assert.deepEqual(here.filter((n) => !placed.includes(n)), [], mod);
        assert.deepEqual(placed.filter((n) => !here.includes(n)), [], `${mod}: a name this Python has not`);
        for (const n of Object.keys(STDLIB_LEFT_OUT[mod])) await asks(`import ${mod}\nv = ${mod}.${n}`, `attribute '${n}' of module`);
    }
});

// --- math ------------------------------------------------------------------------------------------------------------------

/** One call of each function, by name; the constants are read. */
const MATH = { atan2: "1, 2", copysign: "1, -2", fma: "2, 3, 4", fmod: "7, 3", isclose: "1, 1.1, rel_tol=0.2", ldexp: "1.5, 3", nextafter: "1, 2", pow: "2, 3", remainder: "7, 4",
    acosh: "1.5", dist: "[1, 2], (4, 6)", fsum: "[1.5, 2]", hypot: "3, 4", comb: "10, 3", perm: "10, 3", factorial: "20", isqrt: "10**40", gcd: "12, 18", lcm: "4, 6", prod: "[2, 3.5], start=2",
    sumprod: "[1, 2], [3, 4]" };

test("math: every admitted name gives what plain Python gives", T, async (t) => {
    if (skip) return t.skip(skip);
    await same(`import math\nv = [${Object.entries(STDLIB_MEMBERS.math).map(([n, [kind]]) => `math.${n}${kind === "constant" ? "" : `(${MATH[n] ?? "0.5"})`}`).join(", ")}]`);
});

test("math: numbers of any plain kind run, and plain Python's own errors come through", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of ["math.sqrt('a')", "math.sqrt(-1)", "math.log(0)", "math.factorial(-1)", "math.sqrt(None)", "math.comb(3, 5)", "math.comb(5, -1)", "math.perm(5)", "math.prod([])", "math.prod(range(1, 9))",
        "math.sqrt(True)", "math.floor(-1.5)", "math.fsum([1, 2.5, True])", "math.gcd()", "math.dist([1], [1, 2])"]) await same(`import math\nv = ${code}`);
    await same("import math, decimal\nv = [math.sqrt(decimal.Decimal('2')), math.fsum([decimal.Decimal('1.5')])]");
    await same("import math, numpy as np\nv = [math.sqrt(np.float64(4)), math.fsum(np.array([1.5, 2])), math.prod([np.int64(3), 2])]");
});

test("math: text, lists, objects and iterators among the numbers ask", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [code, why] of [["math.prod([[1], 10**9])", "of anything but numbers"], ["math.prod(['a', 3])", "of anything but numbers"], ["math.prod([2], start=[1])", "from anything but a number"],
        ["math.sumprod(['a'], [3])", "of anything but numbers"], ["math.prod('ab')", "of a text"], ["math.fsum(map(float, [1]))", "of an iterator"], ["math.prod(zip([1]))", "of an iterator"]]) await asks(`import math\nv = ${code}`, why);
    await asks("import math, numpy as np\nv = math.fsum(np.array([1, None], dtype=object))", "");
    for (const n of ["sqrt", "floor", "isnan"]) await asks(`import math, numpy as np\nv = math.${n}(np.array([2], dtype=object))`, `math.${n}() is handed an array of objects`);
});

test("math: a call is charged by the size of what it makes, before it runs", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of ["math.factorial(200000)", "math.factorial(10**9)", "math.comb(10**6, 500000)", "math.perm(10**6)", "math.isqrt(10**2000000)", "math.prod(range(1, 100000))", "math.prod([10**1000] * 1000)",
        "math.lcm(*range(1, 200000))", "math.factorial(np.int64(200000))", "math.factorial(np.array(200000))", "math.perm(200000, None)", "math.perm(np.int64(200000))", "math.comb(np.int64(10**6), np.int64(500000))",
        "math.comb(10**6, np.uint32(500000))", "math.prod(collections.deque([10**1000] * 1000))", "math.sumprod(collections.deque([10**9000] * 9000), [10**9000] * 9000)", "math.prod({10**1000 + i: 1 for i in range(1000)})",
        "math.prod(collections.OrderedDict((10**1000 + i, 1) for i in range(1000)))", "math.prod(collections.Counter([10**1000 + i for i in range(1000)]))"]) {
        const at = performance.now();
        await asks(`import collections, math, numpy as np\nv = ${code}`, "the step budget");
        assert.ok(performance.now() - at < 5000, code);
    }
    await same("import math\nv = [math.factorial(5000) % 1000007, math.comb(5000, 2500) % 1000007, math.prod(range(1, 2000)) % 1000007]");
});

test("math: each part of a charge that grows with the input is in it", T, async (t) => {
    if (skip) return t.skip(skip);
    const from = "import math, numpy as np, pandas as pd\n", m = (call) => `import math\nv = ${call}.bit_length()`;
    const S = STDLIB_STEPS, limbs = (digits) => Math.floor(digits * Math.log2(10) / 30) + 1, near = (got, least, what) => assert.ok(got >= least && got < 3 * least, `${what}: ${got} steps, at least ${least}`);
    // lcm's result is as long as its arguments together: number k is multiplied by all those before it.
    const many = `${from}xs = [10**3000 + i for i in range(60)]`, n = limbs(3000);
    near(await cost(many, m("math.lcm(*xs)")) - await cost(many, m("math.gcd(*xs)")), 59 * 58 / 2 * n * n / S.limbProducts, "lcm");
    // Each number of prod is multiplied with a product that starts as long as its start.
    near(await cost(from + "s = 10**100000", m("math.prod(range(1, 1000), start=s)")) - await cost(from + "s = 1", m("math.prod(range(1, 1000), start=s)")), 999 * (limbs(100000) - 1) / S.limbProducts, "prod");
    // comb(n, n - 1) is as short a product as comb(n, 1).
    const few = await cost(from, m("math.comb(10**6, 1)")), all = await cost(from, m("math.comb(10**6, 10**6 - 1)"));
    assert.ok(Math.abs(all - few) < 100, `comb: ${few} and ${all}`);
    // A Series and an Index are gone through once by the check and once by the call.
    for (const kind of ["pd.Series", "pd.Index"]) {
        const sum = async (k) => cost(`${from}x = ${kind}(np.arange(${k}, dtype=float))`, "import math\nv = math.fsum(x)");
        near(await sum(100010) - await sum(10), 2 * 100000 * S.item, kind);
    }
});

test("math: a strings column with a value that is not text asks, and one of text and missing floats gives plain Python's error", T, async (t) => {
    if (skip) return t.skip(skip);
    const setup = "import pandas as pd\ns = pd.Series(['a', None])";
    for (const call of ["math.fsum(x)", "math.prod(x)", "math.sumprod(x, x)", "math.dist(x, x)"]) {
        const ns = fresh();
        assert.equal((await cell(setup, ns, false)).error, null);
        const odd = await cell(`import math\nx = s.astype('string')\nv = ${call}`, ns);
        assert.ok(odd.refused.includes("of a pandas value that holds objects"), `${call}: ${odd.refused || shown(ns, odd)}`);
        const text = await cell(`import math\nx = s.astype('str')\nv = ${call}`, ns);
        assert.equal(text.refused, "", call);
        assert.match(shown(ns, text), /^TypeError: /, call);
    }
});

test("json: each part of a charge that grows with the input is in it", T, async (t) => {
    if (skip) return t.skip(skip);
    const S = STDLIB_STEPS, grew = async (setup, big, small, code, least) => {
        const got = await cost(setup(big), code) - await cost(setup(small), code);
        assert.ok(got >= least && got < 4 * least, `${setup(big)}: ${got} steps, at least ${least}`);
    };
    const read = "import json\nv = len(json.loads(x))", write = "import json\nv = len(json.dumps(x))";
    // Two texts of one length: the brackets of one, and the strings of another, are counted on top of the characters.
    const lists = JSON_MAX_DEPTH + 1, n = 100000;
    await grew((item) => `x = '[' + '[],' * ${lists} + ${item} * ${n} + '1]'`, "'[],'", "'11,'", read, 2 * n * S.jsonToken);
    await grew((item) => `x = '[' + '[],' * ${lists} + ${item} * ${n} + '1]'`, "'\"\",'", "'11,'", read, n * S.jsonToken);
    // The text of the keys, and of a numpy text, is written as any other.
    await grew((k) => `x = {'k' * ${k} + str(i): 1 for i in range(20)}`, 100001, 1, write, 20 * 100000 / S.jsonChars);
    await grew((k) => `import numpy as np\nx = [np.str_('k' * ${k})]`, 1000001, 1, write, 1000000);
});

test("math: a pandas value that holds objects asks where the numbers are gone through, and one of plain numbers runs", T, async (t) => {
    if (skip) return t.skip(skip);
    const ns = () => fresh();
    const setup = `from decimal import Decimal
import pandas as pd
b = [Decimal(1), Decimal(2)]
held = {"object": pd.Series(b, dtype=object), "index": pd.Index(b, dtype=object), "category": pd.Series(b, dtype="category"), "multi": pd.MultiIndex.from_tuples([(1, 2)]), "frame": pd.DataFrame([[1, 2]], columns=pd.Index(b, dtype=object))}
fine = [pd.Series([1, 2]), pd.Series([1.5, 2]), pd.Series([1, 2], dtype="Int64"), pd.Series([1, 2], dtype="category").astype(int), pd.Index([3, 4]), pd.RangeIndex(1, 4), pd.Series([True, False])]`;
    for (const call of ["math.fsum(x)", "math.prod(x)", "math.sumprod(x, x)", "math.dist(x, x)"]) {
        for (const k of ["object", "index", "category", "multi", "frame"]) {
            const g = ns();
            assert.equal((await cell(setup, g, false)).error, null);
            const r = await cell(`import math\nx = held['${k}']\nv = ${call}`, g);
            assert.ok(r.refused.includes("of a pandas value that holds objects"), `${call} ${k}: ${r.refused || shown(g, r)}`);
        }
        const g = ns();
        assert.equal((await cell(setup, g, false)).error, null);
        const all = `import math\nv = [${call} for x in fine]`;
        const inside = await cell(all, g), a = shown(g, inside);
        assert.equal(inside.refused, "");
        assert.equal(a, shown(g, await cell(all, g, false)));
    }
    // A frame is gone through by its column names, and text there is plain Python's own error.
    for (const call of ["math.fsum(x)", "math.prod(x)"]) await same(`import math, pandas as pd\nx = pd.DataFrame({"a": [1], "b": [2]})\nv = ${call}`);
});

// --- json ------------------------------------------------------------------------------------------------------------------

test("json.loads gives plain Python's value or error, and the cell owns every list and dict in it", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const text of ["'[1, 2.5, null, true, \"\\u00e9\", {\"a\": []}]'", "b'{\"a\": 1}'", "' [1] '", "'[1'", "'[1] x'", "''", "'NaN'", "'1' * 5000", "3", "None", "b'\\xff\\xff'", "'\\ufeff[1]'"])
        await same(`import json\nv = json.loads(${text})`);
    await same("import json\nv = json.loads('{\"a\": [1, {\"b\": null}]}')\nv['a'].append(2)\nv['a'][1]['c'] = 3\nv['a'][1].update(d=4)");
});

test("json.dumps gives plain Python's text or error", T, async (t) => {
    if (skip) return t.skip(skip);
    const value = "{'b': [1, 2.5, None, True, 'é\"\\n'], 'a': {'x': (1, 2), 3: [], None: {}}}";
    for (const kw of ["", ", indent=2", ", indent='\\t'", ", ensure_ascii=False", ", separators=(',', ':')", ", indent=0, separators=[',', ': ']", ", sort_keys=True", ", skipkeys=True", ", allow_nan=False"]) await same(`import json\nv = json.dumps(${value}${kw})`);
    for (const [x, kw] of [["{1, 2}", ""], ["{(1, 2): 3}", ""], ["{(1, 2): 3}", ", skipkeys=True"], ["float('nan')", ""], ["float('nan')", ", allow_nan=False"], ["'a'", ""], ["10**5000", ""], ["b'x'", ""], ["[]", ""]]) await same(`import json\nv = json.dumps(${x}${kw})`);
    await same("import json\na = [1]\na.append(a)\nv = 1\nv = json.dumps(a)");
    await same("import json, numpy as np\nv = json.dumps({'a': np.float64(1.5)})");
    await same("import json, numpy as np\nv = json.dumps({'a': np.int64(1)})");
});

test("json: hooks, odd keywords and values of a kind of the cell's own ask", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const kw of ["object_hook=dict", "parse_int=str", "cls=None", "object_pairs_hook=list"]) await asks(`import json\nv = json.loads('1', ${kw})`, `json.loads() with ${kw.split("=")[0]}=`);
    for (const [kw, why] of [["default=str", "default="], ["cls=None", "cls="], ["check_circular=False", "check_circular="], ["indent=17", "indent="], ["indent=True", "indent="], ["indent=' ' * 17", "indent="], ["sort_keys=1", "sort_keys="], ["separators=','", "separators="]])
        await asks(`import json\nv = json.dumps([1], ${kw})`, why);
});

test("json: nesting past the bound raises RecursionError in both directions, and only real nesting counts", T, async (t) => {
    if (skip) return t.skip(skip);
    const D = JSON_MAX_DEPTH, deep = "RecursionError: maximum recursion depth exceeded";
    const end = async (code) => { const ns = fresh(); const r = await cell(`import json\n${code}`, ns); assert.equal(r.refused, "", code); return shown(ns, r); };
    for (const [open, mid, close] of [["[", "", "]"], ["{\"a\":", "1", "}"]]) for (const pre of ["'", "b'"]) {
        const text = (n) => `v = len(json.loads(${pre}${open}' * ${n} + ${pre}${mid}${close}' * ${1} + ${pre}${close}' * ${n - 1}))`;
        assert.equal(await end(text(D)), open === "[" && D > 1 ? "1" : "1");
        assert.equal(await end(text(D + 1)), deep);
    }
    assert.equal(await end(`v = len(json.loads('[' + '[[]],' * 5000 + '1]'))`), "5001", "many shallow lists");
    // A JSON text holding brackets, a quote and backslashes, so a counter that loses its place in a string counts them.
    for (const inner of ["[".repeat(2000), "\"" + "[".repeat(2000), "\\\\", "\\\"" + "{".repeat(2000)])
        assert.equal(await end(`v = len(json.loads(${JSON.stringify(JSON.stringify([inner, [[[[[]]]]]]))}))`), "2", "brackets in a text");
    const nest = (n) => `a = []\nfor i in range(${n - 1}):\n    a = [a]\nv = len(json.dumps(a))`;
    assert.equal(await end(nest(D)), String(2 * D));
    assert.equal(await end(nest(D + 1)), deep);
    assert.equal(await end("v = json.loads('[1]')"), "[1]", "the next call is its own");
});

test("json.dumps is charged by what it writes, a value held twice included", T, async (t) => {
    if (skip) return t.skip(skip);
    const twice = (n, kw = "") => `import json\na = [1]\nfor i in range(${n}):\n    a = [a, a]\nv = len(json.dumps(a${kw}))`;
    await same(twice(10));
    const at = performance.now();
    await asks(twice(40), "the step budget");
    assert.ok(performance.now() - at < 8000);
});

test("json: a cell outside the dialect reads and writes as plain Python does, past the bound too", T, async (t) => {
    if (skip) return t.skip(skip);
    const ns = fresh();
    const r = await cell("import json\nv = (len(json.loads('[' * 1200 + ']' * 1200)), json.dumps([1], default=str))", ns, false);
    assert.equal(shown(ns, r), "(1, '[1]')");
});

// --- the re flags ------------------------------------------------------------------------------------------------------------

test("json: what a call that stopped before it read leaves does not reach the answer's own JSON", T, async (t) => {
    if (skip) return t.skip(skip);
    // The wrapper writes the cell's answer with json.dumps after the run, so it is the first to meet a leftover.
    const ns = fresh(), deep = JSON_MAX_DEPTH + 1, answer = async (text) => {
        const r = await cell(`import json\nv = json.loads('\\ufeff' + ${text})`, ns);
        assert.match(shown(ns, r), /JSONDecodeError: Unexpected UTF-8 BOM/);
        return String(ns.get("_json_result"));
    };
    assert.equal(await answer("'[1]'"), "null");
    assert.equal(await answer(`'[' * ${deep} + ']' * ${deep}`), "null");
});

test("re: every admitted flag, and flags joined, work where re takes them and can be kept", T, async (t) => {
    if (skip) return t.skip(skip);
    await same(`import re\nv = [${Object.keys(STDLIB_MEMBERS.re).map((n) => `re.${n}`).join(", ")}]`);
    await same("import re\nv = re.findall('^a.b$', 'x\\nA\\nb', re.I | re.S | re.M)");
    const ns = fresh();
    assert.equal((await cell("import re\nf = re.I | re.M", ns)).refused, "");
    const r = await cell("import re\nv = re.findall('^a', 'x\\nA', f)", ns);
    assert.equal(r.refused, "");
    assert.equal(shown(ns, r), "['A']");
});

test("docs/dev/python-sandbox.md lists exactly the names the tables admit", () => {
    const wrap = (head, names) => `   - ${head}: ${names.map((n) => `\`${n}\``).join(", ")}.`;
    const want = [
        ...Object.entries(STDLIB_MEMBERS).map(([mod, names]) => wrap(`\`${mod}\``, Object.keys(names))),
        ...Object.entries(COLLECTION_MEMBERS).map(([cls, m]) => wrap(`of ${/^[AEIOU]/.test(cls) ? "an" : "a"} \`${cls}\``, [...m.charged, ...m.fixed].map((n) => n === "[]" ? "x[k]" : n === "[]=" ? "x[k] = v" : n).sort())),
    ].join("\n");
    const doc = fs.readFileSync(path.resolve(import.meta.dirname, "../docs/dev/python-sandbox.md"), "utf8");
    const has = doc.split("<!-- stdlib-members -->\n")[1]?.split("<!-- /stdlib-members -->")[0].trimEnd();
    assert.equal(has, want);
});

// --- what the person and the model read where one asks ---

/** Every call that goes through its argument, as the reason names it, with `$` for that argument. */
const TAKES = {
    "math.fsum()": "math.fsum($)", "math.prod()": "math.prod($)", "math.dist()": "math.dist($, [1])", "math.sumprod()": "math.sumprod($, [1])",
    "collections.Counter()": "collections.Counter($)", "collections.deque()": "collections.deque($)", "collections.OrderedDict()": "collections.OrderedDict($)",
    "collections.defaultdict()": "collections.defaultdict(int, $)", ".update() of a Counter": "collections.Counter().update($)", ".subtract() of a Counter": "collections.Counter().subtract($)",
    ".extend() of a deque": "collections.deque().extend($)", ".extendleft() of a deque": "collections.deque().extendleft($)", ".update() of an OrderedDict": "collections.OrderedDict().update($)",
};
const KIND = "of anything but a built-in, standard-library, numpy or pandas value";

test("the reason names the call and what it takes, word for word", T, async (t) => {
    if (skip) return t.skip(skip);
    const head = "import collections, json, math\ndef f():\n    return 1\n";
    for (const [name, call] of Object.entries(TAKES)) {
        assert.equal((await cell(`${head}v = ${call.replace("$", "map(abs, [1])")}`)).refused, `not in dialect: ${name} of an iterator: wrap it in list(...) (line 4)`);
        assert.equal((await cell(`${head}v = ${call.replace("$", "f")}`)).refused, `not in dialect: ${name} ${KIND} (line 4)`);
    }
    const takesNumbers = Object.entries(STDLIB_MEMBERS.math).filter(([n, [kind]]) => kind === "reads" && !TAKES[`math.${n}()`]).map(([n]) => n);
    assert.equal(takesNumbers.length, 53);
    for (const n of takesNumbers) assert.equal((await cell(`${head}v = math.${n}(f)`)).refused, `not in dialect: math.${n}() ${KIND} (line 4)`);
    for (const n of ["loads", "dumps"]) assert.equal((await cell(`${head}v = json.${n}(f)`)).refused, `not in dialect: json.${n}() ${KIND} (line 4)`);
    assert.equal((await cell(`${head}v = json.dumps([1, {'a': f}])`)).refused, `not in dialect: json.dumps() ${KIND} (line 4)`);
    assert.equal((await cell(`${head}v = collections.defaultdict(f)`)).refused, "not in dialect: collections.defaultdict() of anything but bool, dict, float, int, list, set, str, tuple, Decimal or None (line 4)");
    for (const m of ["True", "1.0", "'a'"]) assert.equal((await cell(`${head}v = collections.deque([1], ${m})`)).refused, "not in dialect: collections.deque() with a maxlen that is not a whole number or None (line 4)");
    assert.equal((await cell(`${head}v = collections.deque([1], None)`)).refused, "");
});

test("a class of the cell's own, and a value of an approved cell's class or of its subclass of a built-in, ask", T, async (t) => {
    if (skip) return t.skip(skip);
    const calls = [...Object.values(TAKES), "math.sqrt($)", "json.loads($)", "json.dumps($)"];
    for (const call of calls) {
        await asks(`import collections, json, math\nclass A(list):\n    pass\nv = ${call.replace("$", "A()")}`, "ClassDef");
        for (const base of ["object", "list", "str", "dict", "int"]) {
            const ns = fresh();
            assert.ok(!(await cell(`import collections, json, math\nclass A(${base}):\n    pass\na = A()`, ns, false)).error);
            const r = await cell(`import collections, json, math\nv = ${call.replace("$", "a")}`, ns);
            assert.ok(r.refused.includes("a value of the class A, which the dialect does not know"), `${call} ${base}: ${r.refused}`);
        }
    }
});

// --- collections ------------------------------------------------------------------------------------------------------------

const FROM = "from collections import Counter, defaultdict, deque, OrderedDict\n";
/** Cells run one after the other in one namespace, each inside unless it comes as [code, false]; the last one's outcome. */
async function after(...cells) {
    const ns = fresh();
    let r;
    for (const [i, c] of cells.entries()) {
        r = await cell(Array.isArray(c) ? c[0] : c, ns, !Array.isArray(c));
        if (i < cells.length - 1 && !Array.isArray(c)) assert.equal(r.refused + (r.error ?? ""), "", c);
    }
    return { ...r, v: r.refused ? "" : shown(ns, r), ns };
}

test("collections: the listed members give what plain Python gives", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [
        "c = Counter('aab')\nc['a'] += 1\nc['z'] = c['q']\nc.update('zz')\nc.update({'b': 2}, k=1)\nc.subtract(['a'])\nv = (c, str(c), c.most_common(), c.most_common(1), c.total(), c.get('q'), 'q' in c, len(c), list(c.keys()), list(c.values()), c.copy())",
        "a, b = Counter('aab'), Counter('abc')\nx = a + b\nx['n'] = 1\nx += a\nv = (x, a - b, a & b, a | b, a == b, a <= b, a < a + b, -a)",
        "v = [Counter(), Counter(a=1), Counter({'a': 2}), Counter([(1, 2), (1, 2)]), Counter(range(3)), Counter(b'aa'), Counter({1: 2}.values())]",
        "v = Counter([[1]])", "v = Counter(5)", "c = Counter([1, 'a'])\nv = c.most_common()", "c = Counter({'a': 'x', 'b': 1})\nv = c.total()",
        "d = defaultdict(list)\nfor i in range(4):\n    d[i % 2].append(i)\nd.setdefault(9, []).append(1)\ne = d.copy()\ne[3] = 1\nd.update({5: 6})\nv = (d, e, d.get(8), d.pop(9), list(d.items()), len(d))",
        "d = defaultdict(int, [('a', 1)], b=2)\nd['c'] += 1\nd.popitem()\nd.clear()\nd['x']\nv = d", "d = defaultdict(None, a=1)\nv = d['q']",
        "q = deque([1, 2, 3], maxlen=5)\nq.append(4)\nq.appendleft(0)\nq.rotate(1)\nq.extend([9])\nq.remove(9)\nq.extendleft((8,))\nq.reverse()\nq[0] = 7\nv = (q, q.maxlen, q.count(1), q.index(1), q.pop(), q.popleft(), q.copy(), q + q, len(q), list(q))",
        "q = deque()\nq.insert(0, 1)\nq.clear()\nv = q.pop()", "v = deque([1], 2, 3)", "v = deque('abc', 2)",
        "o = OrderedDict([('a', 1), ('b', 2)])\no.move_to_end('a')\no['c'] = 3\no.update({'d': 4}, e=5)\nv = (o, list(o.items()), o.get('a'), o.pop('b'), o.popitem(), o.setdefault('z', 1), o == o, o.copy(), list(o.keys()), list(o.values()))\no.clear()",
        "import json\nv = json.dumps([Counter('a'), defaultdict(int, b=1), OrderedDict(c=1)])",
    ]) await same(FROM + code);
    for (const f of [...DEFAULT_FACTORIES, "Decimal"]) await same(`${FROM}from decimal import Decimal\nd = defaultdict(${f})\nv = (d['a'], d)`);
});

test("collections: every other public member of the four classes asks", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [cls, m] of Object.entries(COLLECTION_MEMBERS)) {
        const all = [...py.runPython(`import collections\n[n for n in dir(collections.${cls}) if n[0] != "_"]`).toJs()];
        const listed = [...m.charged, ...m.fixed].filter((n) => !n.startsWith("["));
        assert.deepEqual(listed.filter((n) => !all.includes(n)), [], cls);
        const out = all.filter((n) => !listed.includes(n));
        assert.equal(out.length > 0, cls !== "deque", cls);
        for (const n of out) await asks(`${FROM}x = ${cls}()\nv = x.${n}`, `attribute '${n}'`);
    }
    await asks(`${FROM}c = Counter('a')\ndel c['a']`, "__delitem__");
});

test("collections: a generator expression is handed on as a list in every spelling, or asks", T, async (t) => {
    if (skip) return t.skip(skip);
    let n = 0;
    for (const [mod, names] of Object.entries(MORE_CONSUMERS)) for (const name of names) {
        const gen = name === "OrderedDict" ? "(i, i) for i in range(1, 4)" : "i for i in range(1, 4)";
        for (const [head, f] of [[`from ${mod} import ${name}`, name], [`import ${mod}`, `${mod}.${name}`], [`import ${mod} as m`, `m.${name}`], [`from ${mod} import ${name} as p`, "p"]]) {
            await same(`${head}\nv = ${f}(${gen})`);
            await asks(`${head}\ng = map(abs, [1])\nv = ${f}(g)`, `${mod}.${name}() of an iterator: wrap it in list(...)`);
            await asks(`${head}\nv = (${f})(*(${gen}))`, "a generator expression outside consumer position");
            n++;
        }
        // The module imported in an earlier cell, and a name that is no import of this cell's.
        assert.equal((await after(`import ${mod}`, `v = ${mod}.${name}(${gen})`)).error ?? "", "");
        assert.ok((await after(`import ${mod} as far`, `v = far.${name}(${gen})`)).refused.includes("outside consumer position"));
    }
    assert.equal(n, 20);
    await same(`${FROM}v = deque((i for i in range(9)), 3)`);
    await asks(`${FROM}v = deque([1], (i for i in range(9)))`, "a generator expression outside consumer position");
    await asks(`${FROM}v = defaultdict(list, ((i, i) for i in range(9)))`, "a generator expression outside consumer position");
    // A name of the cell's own that is spelled like one gets the list too.
    assert.equal((await after("def Counter(x):\n    return type(x) is list\nv = Counter(i for i in range(3))")).v, "True");
});

test("collections: an iterator, a factory or a maxlen of another kind asks", T, async (t) => {
    if (skip) return t.skip(skip);
    const its = ["map(str, [1])", "zip([1], [2])", "filter(None, [1])", "enumerate([1])", "reversed([1])"];
    for (const it of its) {
        for (const c of ["Counter", "deque", "OrderedDict"]) await asks(`${FROM}v = ${c}(${it})`, `collections.${c}() of an iterator: wrap it in list(...)`);
        await asks(`${FROM}v = defaultdict(int, ${it})`, "collections.defaultdict() of an iterator: wrap it in list(...)");
        for (const [c, m] of [["Counter", "update"], ["Counter", "subtract"], ["deque", "extend"], ["deque", "extendleft"], ["OrderedDict", "update"]])
            await asks(`${FROM}x = ${c}()\nx.${m}(${it})`, `.${m}() of a`);
    }
    for (const f of ["lambda: 0", "max", "1", "Counter", "'a'"]) await asks(`${FROM}v = defaultdict(${f})`, "collections.defaultdict() of anything but");
    for (const m of ["True", "1.0", "'a'"]) await asks(`${FROM}v = deque([1], ${m})`, "a maxlen that is not a whole number");
});

test("collections: one the cell made is its own, in a later cell too; any other is read and not written", T, async (t) => {
    if (skip) return t.skip(skip);
    const make = `${FROM}x = {'c': Counter('ab'), 'd': defaultdict(int, a=1), 'q': deque([1]), 'o': OrderedDict(a=1)}`;
    const write = "x['c'].update('b')\nx['d']['z'] += 1\nx['q'].append(2)\nx['o']['q'] = 1\nv = x";
    const own = await after(make, write);
    assert.equal(own.refused, "");
    assert.equal(own.v, (await after([make, false], [write, false])).v);
    let n = 0;
    const held = { c: ["update('b')", "subtract('b')"], d: ["pop('a')", "popitem()", "setdefault('a', 1)", "clear()", "update({})"],
        q: ["append(1)", "appendleft(1)", "clear()", "extend([1])", "extendleft([1])", "insert(0, 1)", "pop()", "popleft()", "remove(1)", "reverse()", "rotate(1)"],
        o: ["clear()", "move_to_end('a')", "pop('a')", "popitem()", "setdefault('a', 1)", "update({})"] };
    for (const [k, calls] of Object.entries(held)) for (const c of calls) {
        // Called alone, and beside another read of the same name.
        for (const beside of ["", `no = 0\nif no:\n    f = x['${k}'].${c.split("(")[0]}\n`, `def g():\n    return x['${k}'].${c.split("(")[0]}\n`]) {
            const r = await after([make, false], `${beside}x['${k}'].${c}`);
            assert.ok(r.refused.includes("a method that writes a value the cell does not own"), `${beside}${c}: ${r.refused}`);
            assert.equal(String(py.globals.get("repr")(r.ns.get("x"))), (await after([`${make}\nv = x`, false])).v, c);
        }
        n++;
    }
    assert.equal(n, Object.values(COLLECTION_MEMBERS).reduce((a, m) => a + m.writes.length, 0));
    assert.equal((await after([make, false], "c, q, o = x['c'], x['q'], x['o']\nv = (c['a'], c['none'], c.most_common(1), q[0], list(q), o['a'], len(x['d']), x['d'].get('a'))")).v, "(1, 0, [('a', 1)], 1, [1], 1, 1, 1)");
    for (const k of ["a", "missing"]) assert.ok((await after([make, false], `v = x['d']['${k}']`)).refused.includes("item access on collections.defaultdict"));
});

test("collections: what an operator makes of a deque, a defaultdict or an OrderedDict is read and not written, and copy() gives one that is", T, async (t) => {
    if (skip) return t.skip(skip);
    const make = `${FROM}q, d, o, c = deque([1]), defaultdict(int, a=1), OrderedDict(a=1), Counter('a')\n`;
    for (const op of ["q + q", "q * 2", "d | d", "d | {'b': 1}", "{'b': 1} | d"]) {
        await same(`${make}v = ${op}`);
        await asks(`${make}v = ${op}\n${op.startsWith("q") ? "v.append(1)" : "v['z'] = 1"}`, "the cell does not own");
    }
    for (const op of ["o | o", "o | {'b': 1}", "{'b': 1} | o"]) await asks(`${make}v = ${op}`, "item assignment to a value the cell does not own");
    // `-=` takes out each key whose count falls to zero, with a del.
    await same(`${make}c['a'] = 3\nc -= Counter('a')\nv = c`);
    await same(`${make}c = c - c\nv = c`);
    await asks(`${make}c -= c`, "attribute '__delitem__' of super");
    // The counts lowered before the drop are put back with the rest of a refused cell.
    for (const minus of ["c -= Counter('aab')", "c.subtract('a')\nc -= Counter('ab')", "def f(x):\n    x -= Counter('ab')\nf(c)", "d = c\nd -= Counter('ab')"]) {
        const ns = fresh();
        assert.equal((await cell(`${FROM}c = Counter('aaabz')`, ns)).refused, "");
        const was = String(py.globals.get("repr")(ns.get("c")));
        assert.ok((await cell(minus, ns)).refused.includes("attribute '__delitem__' of super"), minus);
        assert.equal(String(py.globals.get("repr")(ns.get("c"))), was, minus);
    }
    for (const code of ["v = q.copy()\nv.extend(q)", "v = d.copy()\nv.update(d)\nv['z'] = 1", "v = o.copy()\nv.update(o)\nv['z'] = 1", "v = c + c\nv['z'] = 1", "q += [2]\nq *= 2\no |= {'b': 1}\nd |= {'b': 1}\ndel q[0], o['a'], d['a']\nv = (q, o, d)"]) await same(make + code);
});

test("collections: UPGRADE: one an older setup left in a run is read, and a write to it asks", T, async (t) => {
    if (skip) return t.skip(skip);
    // Made as the code before these tables left it: by plain Python, straight in the run's namespace.
    const old = () => { const ns = fresh(); py.runPython(`${FROM}c, q, d, o = Counter('aab'), deque([1, 2]), defaultdict(int, a=1), OrderedDict(a=1)`, { globals: ns }); return ns; };
    const read = old(), r = await cell("v = (c['a'], c.most_common(1), q[0], list(q), d.get('a'), len(d), o['a'])", read);
    assert.equal(r.refused, "");
    assert.equal(shown(read, r), "(2, [('a', 2)], 1, [1, 2], 1, 1, 1)");
    for (const w of ["c.update('b')", "c['a'] = 5", "q.append(3)", "q[0] = 5", "d.update({})", "d['a'] = 5", "d['missing']", "o.clear()", "o['a'] = 5"]) {
        const ns = old(), was = String(py.globals.get("repr")(ns.get(w[0])));
        assert.notEqual((await cell(w, ns)).refused, "", w);
        assert.equal(String(py.globals.get("repr")(ns.get(w[0]))), was, w);
    }
});

test("collections: a refused cell leaves each as it was, a key read into a defaultdict included", T, async (t) => {
    if (skip) return t.skip(skip);
    const make = `${FROM}import os\nx = {'c': Counter('ab'), 'd': defaultdict(list, a=[1]), 'q': deque([1, 2], 3), 'o': OrderedDict([('a', 1), ('b', 2)])}`;
    const ns = fresh();
    await cell(make, ns);
    const was = String(py.globals.get("repr")(ns.get("x")));
    const r = await cell("x['c'].update('b')\ny = x['d']['new']\nx['d']['a'].append(2)\nx['q'].extend([3, 4])\nx['o'].move_to_end('a')\nx['o'].pop('b')\nos.system('x')", ns);
    assert.ok(r.refused);
    assert.equal(String(py.globals.get("repr")(ns.get("x"))), was);
    // Each write alone, by a cell that is refused only after it ran.
    for (const write of ["x['c'].update('b')", "x['d']['new']", "x['d']['new'].append(1)", "x['d']['a'].append(2)", "x['q'].extend([3, 4])", "x['o'].move_to_end('a')", "x['o'].pop('a')", "x['o']['c'] = 3", "x['o'].clear()",
        // pandas reads the missing key here, so the interpreter's own record of the cell's writes does not hold it.
        "'%(zz)s' % x['d']", "pandas.DataFrame({'k': ['zz']})['k'].map(x['d'])"]) {
        const other = fresh();
        await cell(make, other);
        assert.equal((await cell(`import pandas\n${write}`, other)).refused, "", write);
        assert.notEqual(String(py.globals.get("repr")(other.get("x"))), was, `${write} writes`);
        const late = await cell(`import os, pandas\n${write}\nos.system('x')`, ns);
        assert.match(late.refused, /'system'.*\(line 3\)/, write);
        assert.equal(String(py.globals.get("repr")(ns.get("x"))), was, write);
    }
});

test("collections: no library function writes a defaultdict the cell does not own, in any parameter, and one that is not handed it runs", T, async (t) => {
    if (skip) return t.skip(skip);
    const listed = ["numpy", "pandas"].flatMap((m) => JSON.parse(FILES[`manifest-${m}.json`]).functions.map((n) => `${m}.${n}`));
    const params = JSON.parse(py.runPython(`
import inspect, json, operator, numpy, pandas
def _params(name):
    mod, _, rest = name.partition(".")
    try:
        f = operator.attrgetter(rest)({"numpy": numpy, "pandas": pandas}[mod])
    except AttributeError:
        return None     # not in this version
    try:
        return [p.name for p in inspect.signature(f).parameters.values() if p.kind in (p.POSITIONAL_OR_KEYWORD, p.KEYWORD_ONLY)]
    except (TypeError, ValueError):
        return []
json.dumps({n: _params(n) for n in ${JSON.stringify(listed)}})`)), names = listed.filter((n) => params[n]);
    const setup = `import collections, numpy, pandas
ran = []
def made():
    ran.append(1)
    return 0
d = collections.defaultdict(made, {"a": 1})
e = collections.defaultdict(made, {"a": [1]})
held = [d]
array = numpy.array([1, 2])
kind = array.dtype
series = pandas.Series([1, 2])`;
    const first = (n) => n === "pandas.read_csv" ? "io.StringIO('a,b\\n1,2')" : n === "pandas.read_html" ? "io.StringIO('<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>')"
        : n === "pandas.concat" ? "[pandas.DataFrame({'a': [1], 'b': [2]})]" : "{'a': [1], 'b': [2]}";
    let ran = 0, asked = 0;
    const wrote = [];
    for (const n of names) {
        const calls = [..."de"].flatMap((d) => [`${n}(${d})`, `${n}([${d}])`, `${n}({'a': ${d}, 'b': ${d}})`, `${n}([1, 2], ${d})`, ...params[n].map((p, i) => i ? `${n}(${first(n)}, ${p}=${d})` : `${n}(${p}=${d})`)]);
        calls.push(`${n}(held)`);
        const ns = fresh();
        assert.equal((await cell(setup, ns, false)).error, null);
        for (const call of calls) {
            const r = await cell(`import io, numpy, pandas\nv = ${call}`, ns);
            if (r.refused) asked++; else ran++;
            const now = held(ns, "[dict(d), dict(e), ran]");
            if (now !== "[{'a': 1}, {'a': [1]}, []]") { wrote.push(call); await cell(setup, ns, false); }
        }
    }
    assert.deepEqual(wrote, []);
    assert.ok(names.length >= 25 && ran > 30 && asked > 30, `${names.length} functions, ${ran} ran, ${asked} asked`);
    for (const v of ["dict(d)", "len(d)", "pandas.DataFrame(e).shape", "numpy.array([1, 2], dtype='f4')", "numpy.array([1, 2], dtype=kind)", "numpy.sum([1, 2], dtype=float)", "series.astype(kind)", "series.astype({'a': int}['a'])", "series.map({1: 2})", "series.map(lambda x: dict(d).get(x))"]) {
        const ns = fresh();
        await cell(setup, ns, false);
        assert.equal((await cell(`import numpy, pandas\nv = ${v}, len(d)`, ns)).refused, "", v);
    }
});

test("collections: beside a defaultdict the cell does not own, a library function handed a value that cannot be looked into asks", T, async (t) => {
    if (skip) return t.skip(skip);
    const setup = "import collections, pandas\nd = collections.defaultdict(list, {1: [2]})\nseries = pandas.Series([1, 2])";
    for (const [arg, kind] of [["zip([d])", "zip"], ["zip([1], [2])", "zip"], ["map(str, [1])", "map"], ["enumerate([d])", "enumerate"], ["reversed([d])", "list_reverseiterator"], ["[zip([d])]", "zip"], ["values=zip([d])", "zip"]]) {
        const ns = fresh(), code = `v = series.isin(${arg})`;
        assert.equal((await cell(setup, ns, false)).error, null);
        const r = await cell(`n = len(d)\n${code}`, ns);
        assert.ok(r.refused.includes(`isin() is handed a value the dialect cannot look into (${kind})`), `${code}: ${r.refused || r.error || "ran inside"}`);
        assert.equal(held(ns, "dict(d)"), "{1: [2]}");
    }
    // A cell that reaches no such defaultdict is not asked for it.
    const ns = fresh();
    assert.equal((await cell(setup, ns, false)).error, null);
    const r = await cell("v = series.isin(map(int, ['1'])).tolist()", ns);
    assert.deepEqual([r.refused, r.error, held(ns, "v")], ["", null, "[True, False]"]);
});

test("collections: numpy.array handed a defaultdict as its dtype, by position or keyword, asks, and its result is the cell's own", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const arg of ["d", "dtype=d", "{'names': d}"]) {
        const ns = fresh();
        assert.equal((await cell("import collections\nd = collections.defaultdict(list)", ns, false)).error, null);
        const r = await cell(`import numpy as np\nv = np.array([1, 2], ${arg})`, ns);
        assert.ok(r.refused.includes("array() is handed a defaultdict the cell does not own"), `${arg}: ${r.refused || r.error || "ran inside"}`);
        assert.equal(held(ns, "dict(d)"), "{}");
    }
    await same("import numpy as np\na = np.array([1, 2], float)\na[0] = 5\nv = a.tolist()");
    // None of the numpy functions whose dtype is looked at is one the fork checks for callables, so that look drops no check.
    const checked = JSON.parse(py.runPython("import json, restricted; json.dumps(sorted(restricted._ENTRY_CHECKED))"));
    assert.ok(checked.includes("agg"));
    const listed = JSON.parse(FILES["manifest-numpy.json"]).functions;
    assert.deepEqual(listed.filter((n) => checked.includes(n)), []);
    // The signature of each can be read, so the place of its dtype is known.
    assert.deepEqual(JSON.parse(py.runPython(`
import inspect, json, numpy
def _unread(n):
    try:
        inspect.signature(getattr(numpy, n))
    except (TypeError, ValueError):
        return True
json.dumps([n for n in ${JSON.stringify(listed)} if _unread(n)])`)), []);
});

test("collections: a numpy function whose signature cannot be read is looked at in every argument after the first", T, async (t) => {
    if (skip) return t.skip(skip);
    // No function of the shipped numpy is one, so `max`, whose signature cannot be read, stands in, and its check is kept
    // here instead of in the gate.
    const got = JSON.parse(py.runPython(`
import collections, inspect, json, numpy, restricted, types
def _look():
    try:
        inspect.signature(max)
        return "max has a signature"
    except ValueError:
        pass
    checks, d = {}, collections.defaultdict(list)
    gate = types.SimpleNamespace(allow_call=lambda f, lift, check: checks.update({id(f): check}))
    numpy.stands_in = max
    try:
        why = restricted._ml_read_csv_check.__globals__["_ml_out_args"](gate, restricted, ["stands_in"])
    finally:
        del numpy.stands_in
    if why:
        return why
    def said(*args, **kwargs):
        restricted._ml_defaults.append(d)
        try:
            checks[id(max)](max, None, args, kwargs)
            return ""
        except restricted.NotInDialect as e:
            return str(e)
        finally:
            restricted._ml_defaults.clear()
    return [said(1, d), said(1, 2, d), said(1, 2, 3, d), said(1, dtype=d), said(1, 2, 3), dict(d)]
json.dumps(_look())`));
    const asks = "not in dialect: stands_in() is handed a defaultdict the cell does not own";
    assert.deepEqual(got, [asks, asks, asks, asks, "", {}]);
});

test("collections: a method handed a zone it does not take beside a defaultdict the cell does not own asks for the zone", T, async (t) => {
    if (skip) return t.skip(skip);
    const ns = fresh();
    assert.equal((await cell("import collections, pandas as pd\nd = collections.defaultdict(list)\ns = pd.Series([1, 2])", ns, false)).error, null);
    for (const [dtype, why] of [["'datetime64[ns, Foo]'", "takes a zone only as a fixed offset or an Area/Name text"], ["'int64'", "is handed a defaultdict the cell does not own"]]) {
        const r = await cell(`v = s.astype(${dtype}, errors=d)`, ns);
        assert.ok(r.refused.includes(why), `${dtype}: ${r.refused || r.error || "ran inside"}`);
        assert.equal(held(ns, "dict(d)"), "{}");
    }
});

test("collections: no way of reading a defaultdict the cell does not own writes it", T, async (t) => {
    if (skip) return t.skip(skip);
    // pin: each of these runs or asks, and the dict and its factory stay as they were.
    const runs = ["{**$}", "dict($)", "$.get('zz')", "'zz' in $", "$ == {}", "sorted($)", "(lambda **k: k)(**$)", "max($, key=lambda k: k)", "len($ | {1: 2})", "len({1: 2} | $)"];
    const ask = ["'%(zz)s' % $", "b'%(zz)s' % $", "[x % $ for x in ['%(q)s']]", "'%(zz)s' % h[0]", "'{0[zz]}'.format($)", "'{zz}'.format(**$)", "'{zz}'.format_map($)", "'ab'.translate($)", "str.translate('ab', $)", "str.maketrans($)", "f'{$[\"zz\"]}'", "$['zz']", "h[0]['zz']"];
    const ns = fresh();
    assert.equal((await cell(`import collections\nran = []\ndef made():\n    ran.append(1)\n    return 0\nd = collections.defaultdict(made, {"a": 1})\ni = collections.defaultdict(int, {"a": 1})\nh = [d]`, ns, false)).error, null);
    for (const e of [...runs, ...ask]) for (const d of ["d", "i"]) {
        const r = await cell(`v = ${e.replaceAll("$", () => d)}`, ns);
        assert.equal(Boolean(r.refused), ask.includes(e), `${e} of ${d}: ${r.refused}`);
        assert.equal(held(ns, "[dict(d), dict(i), ran]"), "[{'a': 1}, {'a': 1}, []]", e);
    }
});

test("collections: one defaultdict the cell owns does not vouch for another, and a cell that reaches only its own reads it again", T, async (t) => {
    if (skip) return t.skip(skip);
    const ns = fresh();
    assert.equal((await cell("import collections\nran = []\ndef made():\n    ran.append(1)\n    return 0\nd = collections.defaultdict(made, {'a': 1})\ni = collections.defaultdict(int, {'a': 1})", ns, false)).error, null);
    assert.equal((await cell(`${FROM}own = defaultdict(int)`, ns)).refused, "");
    for (let i = 0; i < 2; i++) {
        assert.equal((await cell(`v = own['k${i}']`, ns)).refused, "");
        // A key that is there asks too: which keys are read is known only as the cell runs.
        const reads = ["v = (own['q'], i['a'])", "v = (i['a'], own['q'])", "v = (own['q'], i['zz'])", "v = i['a']", "v = i['zz']"];
        for (const code of [...reads, "v = (own['q'], d['zz'])", "v = d['zz']", "a, b = own, d\nv = b['zz']"]) {
            const r = await cell(code, ns);
            assert.ok(r.refused && (!reads.includes(code) || r.refused.includes("item access on collections.defaultdict")), `${code}: ${r.refused}`);
            assert.equal(held(ns, "[dict(d), dict(i), ran, 'q' in own]"), "[{'a': 1}, {'a': 1}, [], False]", code);
        }
    }
});

test("collections: a cell may not leave a defaultdict whose factory is an approved cell's function", T, async (t) => {
    if (skip) return t.skip(skip);
    const ns = fresh();
    assert.equal((await cell("import collections\ndef made():\n    return 0\nd = collections.defaultdict(made, {'a': 1})\nf = collections.defaultdict(list, {'a': 1})", ns, false)).error, null);
    for (const code of ["e = d", "e = [d]", "e = {'k': (d,)}"]) assert.ok((await cell(code, ns)).refused.includes("it leaves 'e' holding a function or class"), code);
    assert.equal((await cell("e = [f]", ns)).refused, "");
});

test("collections: the list most_common gives is the cell's own", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const n of ["", "2", "1"]) await same(`${FROM}v = Counter('aabbc').most_common(${n})\nv.append(('z', 0))\nv.sort()`);
});

test("collections: a call is charged by the items it goes through", T, async (t) => {
    if (skip) return t.skip(skip);
    const big = `${FROM}r = range(900000)\n`;
    for (const c of ["v = Counter(r)", "v = [deque(r) for i in range(6)]", "v = OrderedDict([(i, i) for i in range(300000)] * 5)", "c = Counter({i: i for i in range(200000)})\nv = len(c.most_common())", "c = Counter({i: i for i in range(200000)})\nv = len(str(c))"]) await asks(big + c, "the step budget");
    await same(`${FROM}v = len(Counter(range(100000)))`);
    // dict.update of each of the three that are dicts goes through its items too.
    for (const kind of ["Counter", "defaultdict(int, ", "OrderedDict"]) {
        const made = (n) => `${FROM}c = ${kind.includes("(") ? kind : `${kind}(`}{i: i for i in range(${n})})\nd = {}`, code = "e = {}\ne.update(c)\nv = len(e)";
        const got = await cost(made(50010), code) - await cost(made(10), code);
        assert.ok(got >= 50000 * COLLECTION_STEPS.keyed, `${kind}: ${got}`);
    }
    // The reason is compared, so a check that let one through fails here and does not pass on an empty text.
    await assert.rejects(asks("v = 1", "the step budget"));
});
