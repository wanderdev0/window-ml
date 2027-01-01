// python-dialect-stdlib.test.mjs — the standard library's math, json and re flags inside the Python dialect: what runs, what asks and what a call is charged, on the real fork core.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { STDLIB_MEMBERS, STDLIB_LEFT_OUT, JSON_MAX_DEPTH } from "../src/python/python-dialect-stdlib.ts";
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
});

test("math: a call is charged by the size of what it makes, before it runs", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of ["math.factorial(200000)", "math.factorial(10**9)", "math.comb(10**6, 500000)", "math.perm(10**6)", "math.isqrt(10**2000000)", "math.prod(range(1, 100000))", "math.prod([10**1000] * 1000)",
        "math.lcm(*range(1, 200000))"]) {
        const at = performance.now();
        await asks(`import math\nv = ${code}`, "the step budget");
        assert.ok(performance.now() - at < 5000, code);
    }
    await same("import math\nv = [math.factorial(5000) % 1000007, math.comb(5000, 2500) % 1000007, math.prod(range(1, 2000)) % 1000007]");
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
