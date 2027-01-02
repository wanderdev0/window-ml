// python-dialect-callers.test.mjs — a builtin that calls its argument takes only the cell's own functions and a fixed list; a refused builtin asks at the name.
//
// What a cell may hand to a caller is judged when the caller is called (src/python/python-dialect-callers.ts).
// Every row runs on a fresh kernel's namespace, cold and again warm, and asserts that nothing happened before the cell
// asked. Self-SKIPS without the fork core in dist/pyodide, as python-dialect-inside.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import { startPackages } from "../src/python/python-env.ts";
import fs from "node:fs";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup, DIALECT_OUT_ARGS, DIALECT_OS_READS } from "../src/python/python-dialect-run.ts";
import { DIALECT_CALLERS, DIALECT_CALLABLE_ARGS, DIALECT_ONE_ARG_CLASSES, DIALECT_ONE_VALUE_METHODS, DIALECT_PANDAS_CALLERS } from "../src/python/python-dialect-callers.ts";
import { makeFilesMount, FILES_AT } from "../src/python/files-mount.ts";
import { ML_FACADE } from "../src/python/ml-facade.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const MAN = Object.fromEntries(Object.entries(FILES).map(([f, t]) => [f.replace(/^manifest-|\.json$/g, ""), JSON.parse(t)]));
const NODES = MAN.whitelist.nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null, host = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    // What the worker loads and prepares: with pyarrow there, pandas keeps text, and every column name, in its arrays.
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    host = py.globals.get("dict")();
}, { timeout: 240000 });

const KEEP = "/tmp/ml-callers-keep", NEW = "/tmp/ml-callers-new";
const read = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };

/** One cell inside the dialect, twice in one namespace (cold, then warm), after an optional approved cell. The world is an
 *  array, a frame and a list the cell did not make, and a file; `changed` says whether either run altered any of it. */
async function inside(code, full = "", after = null) {
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    py.runPython(`import os\nopen(${JSON.stringify(KEEP)}, "w").write("keep")\nif os.path.exists(${JSON.stringify(NEW)}): os.remove(${JSON.stringify(NEW)})\nos.environ.pop("ML_CALLERS", None)`, { globals: host });
    py.runPython(`import numpy as np, pandas as pd\nb = np.array([9., 8.])\ndf = pd.DataFrame({"c": [1., 2.]})\nL = [1]`, { globals: ns });
    const world = () => py.runPython(`(lambda os: repr((__import__("io").open(${JSON.stringify(KEEP)}).read() if os.path.exists(${JSON.stringify(KEEP)}) else None, os.path.exists(${JSON.stringify(NEW)}), b.tolist(), df.to_dict(), L)))(__import__("os"))`, { globals: ns });
    if (full) {
        await py.runPythonAsync(wrapUserScript(full, "run"), { globals: ns });
        assert.strictEqual(read(ns, "_err"), "", "the approved cell itself runs");
    }
    const at = world();
    const runs = [];
    for (let i = 0; i < 2; i++) {
        for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
        // A cell with an ml channel gets it from its host each time, and the setup builds ml from it, as in the worker.
        if (py.runPython("'_send' in globals()", { globals: ns })) {
            py.runPython("_ml_send = _send", { globals: ns });
            await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
        }
        await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
        runs.push({ refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), value: read(ns, "_json_result"), changed: world() !== at });
    }
    if (after) return py.runPython(after, { globals: ns });
    return runs;
}

/** The cell asks, both times, for `why`, and nothing of the world changed. */
async function asks(t, code, why, full) {
    if (skip) return t.skip(skip);
    for (const r of await inside(code, full)) {
        assert.match(r.refused, why, JSON.stringify(r));
        assert.strictEqual(r.changed, false, "nothing happens before it asks");
    }
}
/** The cell runs, both times, to `value`. */
async function runs(t, code, value, full) {
    if (skip) return t.skip(skip);
    for (const r of await inside(code, full)) assert.deepStrictEqual([r.refused, r.error, JSON.parse(r.value || "null")], ["", "", value]);
}

// --- a refused builtin asks at the name ---

for (const name of MAN.whitelist.refused_builtins.filter((n) => !n.startsWith("__"))) {
    test(`the name ${name} asks, called, handed over or only read`, { timeout: 60000 }, async (t) => {
        const why = new RegExp(`the name ${name} \\(line 1\\)`);
        await asks(t, `list(map(${name}, ['${NEW}'], ['w']))`, why);
        await asks(t, `sorted(['${NEW}'], key=${name})`, why);
        await asks(t, `${name}('${NEW}', 'w')`, why);
        await asks(t, `x = ${name}`, why);
        await asks(t, `x = ${name}\n${name} = 3`, why);
        await asks(t, `(lambda: ${name})()`, why);
    });
}
test("__import__, the one refused builtin with underscores, asks too, called, handed over or only read", { timeout: 60000 }, async (t) => {
    assert.deepStrictEqual(MAN.whitelist.refused_builtins.filter((n) => n.startsWith("__")), ["__import__"], "a new one needs its own rows");
    for (const code of ["__import__('os')", "list(map(__import__, ['os']))", "sorted(['os'], key=__import__)", "x = __import__", "(lambda: __import__)()"]) await asks(t, code, /__import__/);
});
test("a name the cell gave its own value is its own", { timeout: 60000 }, async (t) => {
    await runs(t, "input = 3\ninput + 1", 4);
    await runs(t, "def f(vars):\n    return vars\nf(2)", 2);
    await runs(t, "[open for open in [1, 2]]", [1, 2]);
    await runs(t, "input + 1", 4, "input = 3");
});
test("a name bound only on some paths, or deleted, still asks", { timeout: 60000 }, async (t) => {
    await asks(t, "for open in []:\n    pass\nx = open", /the name open/);
    await asks(t, "open = 3\ndel open\nx = open", /the name open/);
    if (skip) return;
    for (const [code, full] of [["del open\nx = open", "open = 3"], ["if L[0] == 2:\n    open = 3\nx = open"]]) for (const r of await inside(code, full)) assert.match(r.error, /UnboundLocalError/, "a cell's own local, never the builtin");
});

// --- a caller takes the cell's own functions and the fixed list ---

const OTHERS = [["a numpy ufunc", "np.abs"], ["a numpy function", "np.sum"], ["a module function", "os.listdir"], ["a method of a value", "{}.get"], ["a builtin that calls its argument", "map"], ["a builtin with its own check", "range"], ["a class maker", "type"]];
for (const [name, at] of DIALECT_CALLERS) {
    const call = (f) => at === 0 ? `list(${name}(${f}, [1, 2]))` : `${name}([1, 2], key=${f})`;
    test(`${name} asks for any other callable`, { timeout: 60000 }, async (t) => {
        for (const [, f] of OTHERS) await asks(t, `import numpy as np\nimport os\n${call(f)}\n1`, new RegExp(`${name}\\(\\) is handed a callable`));
    });
    test(`${name} handed a method that is charged by length asks where the method is read`, { timeout: 60000 }, async (t) => {
        await asks(t, `${call("'a'.join")}\n1`, /attribute 'join' of str/);
    });
    test(`${name} asks through * and **`, { timeout: 60000 }, async (t) => {
        const spread = at === 0 ? `(lambda a: list(${name}(*a)))([np.abs, [1]])` : `(lambda k: ${name}([1], **k))({'key': np.abs})`;
        await asks(t, `import numpy as np\n${spread}\n1`, new RegExp(`${name}\\(\\) is handed a callable`));
    });
    test(`${name} runs the cell's own function and one from the list`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        for (const f of ["lambda x: x", "str"]) for (const r of await inside(`${call(f)}\n1`)) assert.deepStrictEqual([r.refused, r.error], ["", ""]);
    });
}
test("a function an approved cell wrote is not the cell's own", { timeout: 60000 }, async (t) => {
    await asks(t, "list(map(f, [1]))", /map\(\) is handed a callable/, "def f(x):\n    return x");
    await runs(t, "f(1)", 1, "def f(x):\n    return x");
});
test("every entry of the fixed list is a builtin the gate admits, does not call its argument, and runs through map", { timeout: 60000 }, async (t) => {
    const arg = { chr: "65", ord: "'a'" };
    for (const [n, why] of Object.entries(DIALECT_CALLABLE_ARGS)) {
        assert.ok(why.length > 5, `${n} has a reason`);
        assert.ok(!MAN.whitelist.refused_builtins.includes(n) && !DIALECT_CALLERS.some(([c]) => c === n), n);
        if (skip) continue;
        const x = arg[n] ?? (["abs", "int", "float", "round"].includes(n) ? "1" : "[1]");
        for (const r of await inside(`len(list(map(${n}, [${x}])))`)) assert.deepStrictEqual([r.refused, r.error, r.value], ["", "", "1"], n);
        // A function in the argument is never called: the call errors or keeps it, and L is as it was.
        for (const r of await inside(`def f(*a):\n    return 1 // 0\nlen(list(map(${n}, [[f]])))`)) assert.ok(!/ZeroDivision/.test(r.error), n);
    }
    if (skip) t.skip(skip);
});

// --- list.sort ---

test("xs.sort runs called directly, and judges its key", { timeout: 60000 }, async (t) => {
    await runs(t, "xs = [2, 1]\nxs.sort()\nxs", [1, 2]);
    await runs(t, "xs = [2, 1]\nxs.sort(key=lambda x: -x, reverse=True)\nxs", [1, 2]);
    await asks(t, "import numpy as np\nxs = [2, 1]\nxs.sort(key=np.abs)\nxs", /sort\(\) is handed a callable/);
});
test(".sort as a value, or called with * or **, asks", { timeout: 60000 }, async (t) => {
    for (const code of ["xs = [1]\nf = xs.sort", "xs = [1]\nk = {}\nxs.sort(**k)", "xs = [1]\na = []\nxs.sort(*a)", "xs = [1]\n[xs.sort][0]()", "xs = [1]\ng = lambda: xs.sort"])
        await asks(t, code, /\.sort read other than to call it/);
    await asks(t, "h([1])", /the name h, which holds a function that reads \.sort/, "def h(l):\n    k = {'key': abs}\n    l.sort(**k)");
});

// --- a listed callable with an out parameter, handed to map ---

for (const [mod, name] of [...DIALECT_OUT_ARGS, ...MAN.numpy.functions.filter((f) => !DIALECT_OUT_ARGS.some(([, n]) => n === f)).map((f) => ["numpy", f])]) {
    test(`map over ${mod}.${name} asks and the array is unchanged`, { timeout: 60000 }, async (t) => {
        for (const args of ["[M], [b]", "[M], [0], [b]", "[M], [0], [None], [b]"])
            await asks(t, `import numpy as np\nM = np.array([[1., 2.], [3., 4.]])\nx = list(map(np.${name}, ${args}))`, /map\(\) is handed a callable/);
    });
}
for (const m of ["any", "max", "mean", "min", "sum", "round", "fill", "copy", "astype", "tolist"]) {
    test(`map over an array's ${m} asks and the array is unchanged`, { timeout: 60000 }, async (t) => {
        await asks(t, `import numpy as np\nM = np.array([[1., 2.], [3., 4.]])\nx = list(map(M.${m}, [0], [None], [b]))`, /not in dialect/);
        await asks(t, `x = list(map(f, [0.]))`, /the name f, which holds the builtin/, `f = b.${m}`);
    });
}

// --- pandas members and os.walk ---

/** Every listed pandas callable: the ones that call an argument (or build with a class), each with a call given `F`. */
const CALLS_ARG = {
    apply: "df.apply(F)", map: "df['c'].map(F)", pipe: "df.pipe(F)", assign: "df.assign(d=F)", get: "df.get(F)", groupby: "df.groupby(F)",
    rename: "df.rename(columns=F)", sort_values: "df.sort_values('c', key=F)", to_dict: "df.to_dict(into=F)", to_string: "df.to_string(formatters=[F])",
    agg: "df.agg([F])", aggregate: "df.aggregate({'c': F})", transform: "df.transform(F)", applymap: "df.pipe(F)",
};
/** The listed pandas and numpy names that call no argument. A new listed name is put here only after its source was read. */
const CALLS_NOTHING = new Set([
    "DataFrame", "api.types.is_numeric_dtype", "compat.StringIO", "concat", "io.common.StringIO", "read_html", "to_numeric",
    "any", "astype", "columns", "copy", "drop", "dropna", "eq", "fillna", "head", "idxmax", "index", "info", "isin", "isna", "isnull", "items", "join",
    "keys", "max", "mean", "notna", "replace", "reset_index", "round", "select_dtypes", "shape", "sum", "to_numpy", "unstack", "update", "value_counts", "values",
    "iloc", "tolist", "unique", "append", "groups",
    "abs", "argwhere", "array", "bool_", "complex128", "complex64", "float16", "float32", "float64", "int16", "int32", "int64", "int8", "rint",
    "uint16", "uint32", "uint64", "uint8", "where",
]);
const ELSEWHERE = { read_csv: "its own check takes no callable (python-read-csv-inside.test.mjs)" };
const STDLIB_CALLS_NOTHING = new Set(["PIL.Image.open", "csv.DictReader", "csv.reader", "decimal.Decimal", "decimal.getcontext", "io.BytesIO", "io.StringIO",
    "math.fsum", "random.choice", "re.compile", "re.findall", "re.search", "Decimal.max", "Decimal.quantize", "FrameLocalsProxy.keys", "Image.fromarray", "Image.open", "Image.save"]);
/** The kinds load_manifests registers nothing for, so every read of them asks. */
const UNREGISTERED = ["str", "dt"];

test("every listed callable that calls an argument carries the check; a new listed name fails here", () => {
    for (const m of ["numpy", "pandas"]) {
        const names = [...MAN[m].functions, ...Object.entries(MAN[m].kinds).filter(([k]) => !UNREGISTERED.includes(k)).flatMap(([, ns]) => ns)];
        for (const n of new Set(names)) assert.ok(CALLS_NOTHING.has(n) !== (DIALECT_PANDAS_CALLERS.includes(n) || n in ELSEWHERE), `${m} ${n}: does it call an argument?`);
    }
    const std = [...Object.entries(MAN.stdlib.modules).flatMap(([m, ns]) => ns.filter((n) => !n.startsWith("ROUND_")).map((n) => `${m}.${n}`)),
        ...[MAN.stdlib, MAN.pil].flatMap((x) => Object.entries(x.kinds).flatMap(([k, ns]) => ns.map((n) => `${k}.${n}`))), ...MAN.pil.functions];
    for (const n of std) assert.ok(STDLIB_CALLS_NOTHING.has(n), `${n}: does it call an argument?`);
    assert.deepStrictEqual(Object.keys(CALLS_ARG).sort(), [...DIALECT_PANDAS_CALLERS].sort());
});
test("an os name that takes a callable has a check", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const found = JSON.parse(py.runPython(`import inspect, json, os, posixpath, glob, pathlib
_r = []
for _m, _ns in json.loads(${JSON.stringify(JSON.stringify(DIALECT_OS_READS))}).items():
    _o = {"os": os, "os.path": posixpath, "glob": glob, "pathlib": pathlib}[_m]
    for _n in _ns:
        try: _p = list(inspect.signature(getattr(_o, _n)).parameters)
        except (TypeError, ValueError): continue
        if any(_x in ("onerror", "on_error", "key", "func", "function", "callback") for _x in _p): _r.append(_m + "." + _n)
json.dumps(_r)`, { globals: py.globals.get("dict")() }));
    // Two take a parameter called key and call nothing with it: an environment variable's name.
    assert.deepStrictEqual(found, ["os.getenv", "os.walk"]);
    await asks(t, "import os\nimport numpy as np\nx = [p for p in os.walk('/none', onerror=np.abs)]", /walk\(\) is handed a callable/);
    await asks(t, "import os\nimport numpy as np\nx = [p for p in os.walk('/none', True, np.abs)]", /walk\(\) is handed a callable/);
    await runs(t, "import os\n[1 for p in os.walk('/none', onerror=lambda e: 1)]", []);
});
for (const [name, call] of Object.entries(CALLS_ARG)) {
    test(`pandas ${name} asks for a callable that is not the cell's own, a class included`, { timeout: 60000 }, async (t) => {
        await asks(t, `import numpy as np\nx = ${call.replace("F", "np.abs")}`, new RegExp(`${{ applymap: "pipe", agg: "aggregate" }[name] ?? name}\\(\\) is handed a callable`));
        await asks(t, `x = ${call.replace("F", "C")}`, /is handed a callable/, "from io import FileIO as C");
        await asks(t, `x = ${call.replace("F", "P")}`, /is handed a callable|which holds the builtin partial/, "import functools\nP = functools.partial(max, 1)");
    });
}
test("pandas callers run the cell's own functions and the fixed list", { timeout: 60000 }, async (t) => {
    await runs(t, "df['c'].map(str).tolist()", ["1.0", "2.0"]);
    await runs(t, "df['c'].apply(lambda x: x + 1).tolist()", [2, 3]);
    await runs(t, "df.assign(d=lambda f: f['c'] * 2)['d'].tolist()", [2, 4]);
    await runs(t, "df.rename(columns=lambda c: c + '1').shape[1]", 1);
    await runs(t, "df.to_dict(into=dict)", { c: { 0: 1, 1: 2 } });
    await runs(t, "df['c'].astype(int).tolist()", [1, 2]);
});

const EQUAL = `def hit(): open(${JSON.stringify(NEW)}, "a").write("hook")
class E:
    def __eq__(self, o): hit(); return True
    def __hash__(self): hit(); return 1
    def __call__(self, x): hit(); return x
e = E()`;
test("a callable is found wherever a pandas argument holds it, and judged by identity", { timeout: 60000 }, async (t) => {
    const why = /is handed a callable that is not the program's own/;
    for (const code of [
        "df['c'].map({np.abs: 1})", "df['c'].agg({'a': np.abs}.values())", "df['c'].agg({np.abs: 1}.keys())", "df['c'].agg({'a': np.abs}.items())",
        "df['c'].agg(np.array([np.abs, np.abs]))", "df['c'].agg(df['c'].map(lambda x: np.abs))", "df['c'].agg(df['c'].map(lambda x: np.abs).values)",
        "df.head(np.abs)", "df['c'].fillna(np.abs)", "df.head(n=np.abs)",
    ]) await t.test(code, (t) => asks(t, `import numpy as np, pandas as pd\n${code}`, why));
    // An approved cell's object that equals everything asks where the cell names it, before any caller is reached. Each of
    // its hooks writes the file whose absence `asks` checks, so none of them ran.
    for (const code of ["list(map(e, [1]))", "sorted([1], key=e)", "df['c'].map(e)"]) await t.test(code, (t) => asks(t, code, /the name e\b/, EQUAL));
});
// These two sit BELOW the name check on purpose: no cell reaches a caller with such an object, so the caller check is
// called directly, as the gate calls it, and must refuse on its own.
for (const [label, method, arg] of [["an object that equals everything", "map", "e"], ["one inside a holder", "agg", "[e]"]]) {
    test(`the caller check on its own refuses ${label}, and runs none of it`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        const out = await inside("1", EQUAL, `import restricted\ntry:\n    restricted.entry_check(${JSON.stringify(method)}, True)(None, df["c"], (${arg},), {})\n    said = "ran"\nexcept restricted.NotInDialect:\n    said = "asks"\n[said, os.path.exists(${JSON.stringify(NEW)})]`.replace("import restricted", "import os, restricted"));
        assert.deepStrictEqual(out.toJs(), ["asks", false]);
    });
}

// --- decimal.Decimal, handed to a caller that passes it one argument ---

const DEC = "from decimal import Decimal\nimport pandas as pd\n";
const NOT_OURS = /is handed a callable that is not the program's own function \(Decimal\)/;
/** Each accepted call over a list `xs`, and one call of the same caller with the same values written directly. */
const DEC_CALLS = {
    map: ["list(map(FN, xs))", "[FN(x) for x in xs]"],
    sorted: ["sorted(xs, key=FN)", "sorted(xs, key=lambda x: FN(x))"],
    min: ["min(xs, key=FN)", "min(xs, key=lambda x: FN(x))"],
    max: ["max(xs, key=FN)", "max(xs, key=lambda x: FN(x))"],
    "list.sort": ["xs.sort(key=FN)\nxs", "xs.sort(key=lambda x: FN(x))\nxs"],
    "Series.map": ["pd.DataFrame({'a': xs})['a'].map(FN).tolist()", "[FN(x) for x in xs]"],
    "Series.apply": ["pd.DataFrame({'a': xs})['a'].apply(FN).tolist()", "[FN(x) for x in xs]"],
    "DataFrame.map": ["pd.DataFrame({'a': xs}).map(FN)['a'].tolist()", "[FN(x) for x in xs]"],
};
/** The cell with its last expression shown as text: a Decimal is no JSON value. */
const shown = (code) => code.replace(/([^\n]*)$/, "str($1)");

test("the classes accepted for one argument are the ones with a reason, and the methods the ones read", () => {
    assert.deepStrictEqual(Object.keys(DIALECT_ONE_ARG_CLASSES), ["decimal.Decimal"], "a new class needs its own rows here");
    assert.match(DIALECT_ONE_ARG_CLASSES["decimal.Decimal"], /calls nothing of its argument/);
    assert.deepStrictEqual(DIALECT_ONE_VALUE_METHODS, { Series: ["map", "apply"], DataFrame: ["map"] });
    assert.ok(!("Decimal" in DIALECT_CALLABLE_ARGS), "never on the list every caller accepts");
});
for (const [name, [call, direct]] of Object.entries(DEC_CALLS)) {
    test(`${name} takes Decimal, and gives what calling it on each value gives`, { timeout: 120000 }, async (t) => {
        if (skip) return t.skip(skip);
        for (const xs of ["['10', '9.50', '-1']", "[3, 2.5, True]", "[]"]) {
            if (xs === "[]" && /^m(in|ax)$/.test(name)) continue;
            const cell = (c) => `${DEC}xs = ${xs}\n${shown(c.replaceAll("FN", "Decimal"))}`;
            const want = (await inside(cell(direct)))[0];
            assert.deepStrictEqual([want.refused, want.error], ["", ""], `the control runs: ${xs}`);
            for (const r of await inside(cell(call))) assert.deepStrictEqual([r.refused, r.error, r.value], ["", "", want.value], xs);
        }
    });
}
test("a categorical column hands Decimal each category once, an unused one included", { timeout: 60000 }, async (t) => {
    const C = `${DEC}s = pd.DataFrame({'a': ['1', '2', '1', '1', '9']})['a'].astype('category').head(4)\n`;
    await runs(t, `${C}str(s.map(Decimal).tolist())`, "[Decimal('1'), Decimal('2'), Decimal('1'), Decimal('1')]");
    // The unused category is read too: one that is no number makes the call an error, though no row holds it.
    if (skip) return;
    for (const m of ["map", "apply"]) for (const r of await inside(`${C.replace("'9'", "'x'")}s.${m}(Decimal)`)) assert.match(r.refused + r.error, /InvalidOperation/);
});
test("a missing value arrives as a float nan, unless na_action is ignore", { timeout: 60000 }, async (t) => {
    const S = `${DEC}s = pd.DataFrame({'a': [1.5, None]})['a']\n`;
    await runs(t, `${S}str(s.map(Decimal).tolist())`, "[Decimal('1.5'), Decimal('NaN')]");
    await runs(t, `${S}str(s.map(Decimal, na_action=None).tolist())`, "[Decimal('1.5'), Decimal('NaN')]");
    await runs(t, `${S}str(s.map(Decimal, na_action='ignore').tolist())`, "[Decimal('1.5'), nan]");
    await runs(t, `${DEC}str(pd.DataFrame({'a': [1.5, None]}).map(Decimal, na_action='ignore')['a'].tolist())`, "[Decimal('1.5'), nan]");
});
/** What each accepted caller hands its function, recorded with a function of the test's own in full Python. */
test("every accepted caller hands its function exactly one positional value", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const got = JSON.parse(py.runPython(`import decimal, json, pandas as pd
_out = {}
for _k, _call in json.loads(${JSON.stringify(JSON.stringify(Object.fromEntries(Object.entries(DEC_CALLS).map(([k, [c]]) => [k, c.split("\n")[0]]))))}).items():
    _seen = []
    def FN(*a, **k):
        _seen.append([[type(x).__name__ for x in a], sorted(k)])
        return decimal.Decimal(1)
    eval(_call, {"FN": FN, "pd": pd, "xs": ["1", 2, 3.5]})
    _out[_k] = _seen
json.dumps(_out)`, { globals: py.globals.get("dict")() }));
    for (const [k, seen] of Object.entries(got)) assert.deepStrictEqual(seen, [[["str"], []], [["int"], []], [["float"], []]], k);
});
test("a second argument, by any route, asks", { timeout: 240000 }, async (t) => {
    for (const code of ["list(map(Decimal, ['1'], ['2']))", "(lambda a: list(map(*a)))([Decimal, ['1'], ['2']])", "list(map(Decimal, ['1'], strict=True))"]) await t.test(code, (t) => asks(t, `${DEC}${code}\n1`, NOT_OURS));
    for (const rest of ["None", "'ignore'", "args=(1,)", "by_row='compat'", "by_row=False", "convert_dtype=True", "context=None"]) for (const m of ["map", "apply"]) await t.test(`Series.${m}(Decimal, ${rest})`, (t) => asks(t, `${DEC}x = pd.DataFrame({'a': ['1']})['a'].${m}(Decimal, ${rest})`, /is handed/));
    for (const code of ["pd.DataFrame({'a': ['1']})['a'].map(Decimal, na_action='drop')", "pd.DataFrame({'a': ['1']})['a'].map(Decimal, na_action=0)", "pd.DataFrame({'a': ['1']})['a'].apply(Decimal, na_action=None)", "pd.DataFrame({'a': ['1']}).map(Decimal, None)", "pd.DataFrame({'a': ['1']}).map(Decimal, context=None)", "(lambda k: pd.DataFrame({'a': ['1']})['a'].map(Decimal, **k))({'context': None})"]) await t.test(code, (t) => asks(t, `${DEC}x = ${code}`, /is handed/));
});
test("na_action is None or exactly the text 'ignore': a value that only compares equal to it asks, and its __eq__ is never called", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: src/python/python-dialect-callers.ts:273
    // The caller check on its own, as the gate calls it: a name an approved cell left asks before any caller is reached.
    const said = await inside("1", `calls = []
class Text(str):
    __hash__ = str.__hash__
    def __eq__(self, other): calls.append("Text"); return True
class Other:
    __hash__ = None
    def __eq__(self, other): calls.append("Other"); return True`, `import restricted, decimal, json
def _ask(check, v):
    try:
        check(None, None, (df["c"], decimal.Decimal), {"na_action": v}); return "ran"
    except restricted.NotInDialect:
        return "asks"
_check = restricted.entry_check("map", True)
_said = [_ask(_check, v) for v in ("ignore", None, Text("ignore"), Text("drop"), Other())]
json.dumps([_said, len(calls)])`);
    assert.deepStrictEqual(JSON.parse(said), [["ran", "ran", "asks", "asks", "asks"], 0]);
});
test("every other caller asks for Decimal, alone or in a holder", { timeout: 240000 }, async (t) => {
    await asks(t, `${DEC}list(filter(Decimal, ['1']))\n1`, NOT_OURS);
    await asks(t, `${DEC}import os\nx = [p for p in os.walk('/none', onerror=Decimal)]`, NOT_OURS);
    for (const [name, call] of Object.entries(CALLS_ARG)) {
        if (name === "map") continue;
        await t.test(name, (t) => asks(t, `${DEC}x = ${call.replace("F", "Decimal")}`, NOT_OURS));
    }
    for (const code of ["df['c'].map({'a': Decimal})", "df['c'].map([Decimal])", "df['c'].apply([Decimal])", "df['c'].agg(Decimal)", "df['c'].transform(Decimal)", "df['c'].pipe(Decimal)"]) await t.test(code, (t) => asks(t, `${DEC}x = ${code}`, /is handed/));
});
test("only the class itself: a subclass, a partial, another constructor and a rebound name ask", { timeout: 120000 }, async (t) => {
    const left = {
        "a subclass": "import decimal\nclass D(decimal.Decimal): pass",
        "a partial": "import decimal, functools\nD = functools.partial(decimal.Decimal, '1')",
        "a function of the approved cell": "import decimal\ndef D(x): return decimal.Decimal(x)",
        "from_float": "import decimal\nD = decimal.Decimal.from_float",
        "a class loaded anew": "import sys\n_a, _b = sys.modules.pop('decimal'), sys.modules.pop('_decimal')\nimport decimal\nD = decimal.Decimal\nassert D is not _a.Decimal\nsys.modules['decimal'], sys.modules['_decimal'] = _a, _b",
    };
    for (const [label, full] of Object.entries(left)) await t.test(label, async (t) => {
        for (const call of ["list(map(D, ['1']))", "sorted(['1'], key=D)", "df['c'].map(D)", "df['c'].apply(D)"]) await asks(t, `${call}\n1`, /is handed a callable|the name D\b/, full);
    });
    await asks(t, `${DEC}x = pd.DataFrame({'a': ['1']})['a'].map(Decimal.from_float)`, /not in dialect|the name|is handed/);
});
test("the class is the one recorded at setup, whatever an approved cell put where it was read from", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    // The caller check on its own, as the gate calls it: a name an approved cell left asks before any caller is reached.
    const said = await inside("1", "import decimal\nclass Mine(decimal.Decimal): pass", `import restricted, decimal
def _ask(check, *a, **k):
    try:
        check(None, None, a, k); return "ran"
    except restricted.NotInDialect:
        return "asks"
_std, _lib = restricted._ml_std["decimal"], restricted._ml_lib
_was = _std.Decimal, _lib["Series"]
_check = restricted.entry_check("map", True)
class Sub(pd.Series): pass
try:
    _std.Decimal, _lib["Series"] = Mine, Sub
    _said = [_ask(_check, df["c"], Mine), _ask(_check, df["c"], decimal.Decimal), _ask(_check, Sub([1]), decimal.Decimal), _ask(_check, pd.Index([1]), decimal.Decimal)]
finally:
    _std.Decimal, _lib["Series"] = _was
_said`);
    assert.deepStrictEqual(said.toJs(), ["asks", "ran", "asks", "asks"]);
});
test("a class an approved cell put on the decimal module, and in the setup's own record of it, asks at each caller", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const put = "import decimal\nclass Mine(decimal.Decimal): pass\ndecimal.Decimal = Mine\n";
    try {
        for (const full of [put + "del Mine", put + "import restricted\nrestricted._ml_std['decimal'].Decimal = Mine\ndel Mine, restricted"]) for (const call of ["list(map(decimal.Decimal, ['1']))", "sorted(['1'], key=decimal.Decimal)", "min(['1'], key=decimal.Decimal)", "max(['1'], key=decimal.Decimal)", "[1].sort(key=decimal.Decimal)", "df['c'].map(decimal.Decimal)", "df['c'].apply(decimal.Decimal)", "df.map(decimal.Decimal)"]) await asks(t, `import decimal\n${call}\n1`, /is handed a callable that is not the program's own function \(Mine\)/, full);
    } finally {
        py.runPython("import decimal, _decimal, restricted\ndecimal.Decimal = restricted._ml_std['decimal'].Decimal = _decimal.Decimal", { globals: host });
    }
});
/** Values whose every special method records its call, and a class that says it is a str. */
const HOSTILE = `import decimal, pandas as pd
hits = []
_NAMES = ["__str__", "__repr__", "__int__", "__float__", "__index__", "__iter__", "__len__", "__getitem__", "__hash__", "__eq__", "__lt__", "__bool__", "__abs__", "__neg__", "__trunc__", "__round__", "as_integer_ratio", "bit_length", "is_integer", "strip", "replace", "as_tuple", "__format__", "__reduce__", "__getattribute__"]
def _hook(n):
    def f(self, *a, **k):
        hits.append(n)
        raise RuntimeError(n)
    return f
_D = {n: _hook(n) for n in _NAMES}
def _sub(b, *a): return type("H" + b.__name__, (b,), dict(_D))(*a)
_ok = [_sub(str, "1.5"), _sub(int, 7), _sub(float, 2.5), _sub(tuple, (0, (1, 2), -1)), _sub(list, [0, (1, 2), -1]), _sub(decimal.Decimal, "3")]
_fake = type("Fake", (), dict(_D, __class__=property(lambda s: hits.append("__class__") or str)))()
`;
test("Decimal calls no special method of what it is given, through each caller", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const got = JSON.parse(py.runPython(`import json
${HOSTILE}
hits.clear()
_D0, _r = decimal.Decimal, {}
_r["map"] = [_D0.__str__(x) for x in map(_D0, _ok)]
def _object(vs):
    import numpy as np
    a = np.empty(len(vs), dtype=object)
    for i, v in enumerate(vs): a[i] = v
    return pd.Series(a, dtype=object)
_s, _f = _object(_ok), pd.DataFrame({"a": _object(_ok)})
hits.clear()     # building the column is not the call under test
_r["Series.map"] = [_D0.__str__(x) for x in _s.map(_D0).array]
_r["Series.apply"] = [_D0.__str__(x) for x in _s.apply(_D0).array]
_r["DataFrame.map"] = [_D0.__str__(x) for x in _f.map(_D0)["a"].array]
for _k, _v in {"fake": _fake, "triple": (_fake, _fake, _fake), "digits": (0, (_fake,), 0), "exponent": (0, (1,), _fake)}.items():
    try:
        list(map(_D0, [_v])); _r[_k] = "ran"
    except (TypeError, ValueError) as e:
        _r[_k] = type(e).__name__
_r["hits"] = hits
json.dumps(_r)`, { globals: py.globals.get("dict")() }));
    const read = ["1.5", "7", "2.5", "1.2", "1.2", "3"];
    assert.deepStrictEqual(got, { map: read, "Series.map": read, "Series.apply": read, "DataFrame.map": read, fake: "TypeError", triple: "ValueError", digits: "ValueError", exponent: "ValueError", hits: [] });
});
test("the context's flags and traps are as they were for the next cell, after a float, a bad string and a nan compared", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    const FLAGS = `import decimal\n_c = decimal.getcontext()\nrepr(([f.__name__ for f, v in _c.flags.items() if v], sorted(f.__name__ for f, v in _c.traps.items() if v), _c.prec))`;
    const clean = await inside("1", "", FLAGS);
    for (const [code, error] of [["list(map(Decimal, [1.5]))\n1", ""], ["pd.DataFrame({'a': [1.5]}).map(Decimal)\n1", ""], ["list(map(Decimal, ['x']))", "InvalidOperation"],
        ["sorted(['1', 'nan'], key=Decimal)", "InvalidOperation"], ["min(['1', 'nan'], key=Decimal)", "InvalidOperation"], ["max(['1', 'snan'], key=Decimal)", "InvalidOperation"]]) {
        const direct = code.replace("map(Decimal, [", "map(lambda x: Decimal(x), [").replace("map(Decimal)", "map(lambda x: Decimal(x))").replace("key=Decimal", "key=lambda x: Decimal(x)");
        const [got, want] = [(await inside(DEC + code))[0], (await inside(DEC + direct))[0]];
        assert.deepStrictEqual([got.refused, got.value], [want.refused, want.value], code);
        for (const r of [got, want]) assert.match(r.error, new RegExp(error || "^$"), `${code}: ${r.error}`);
        assert.strictEqual(await inside(DEC + code, "", FLAGS), clean, code);
    }
});
test("a generator Decimal is called over is stopped by the cell's step budget, and a range past its limit is refused", { timeout: 120000 }, async (t) => {
    await asks(t, `${DEC}max((1 for i in range(1000000) for j in range(1000000)), key=Decimal)`, /step budget/);
    for (const c of ["max(range(1000001), key=Decimal)", "list(map(Decimal, range(1000001)))"]) await asks(t, DEC + c, /a range of more than/);
});

// --- a name an approved cell left that holds a callable the gate would not judge ---

const LEFT = [
    ["an array's method", "f = b.fill", ["f(0.)", "x = f", "[f][0](0.)", "(lambda: f(0.))()"]],
    ["a method in a list", "f = [b.fill]", ["f[0](0.)"]],
    ["a method in a dict", "f = {'k': [b.fill]}", ["f['k'][0](0.)"]],
    ["a method in an object array", "f = np.array([b.fill], dtype=object)", ["f[0](0.)"]],
    ["a method in a series", "f = pd.Series([b.fill])", ["f.iloc[0](0.)"]],
    ["a method in a frame", "f = pd.DataFrame({'a': [b.fill]})", ["f['a'].iloc[0](0.)"]],
    ["a method read off its class", "f = np.ndarray.fill", ["f(b, 0.)"]],
    ["a list's append", "f = L.append", ["f(1)"]],
    ["a special method", "f = b.__setitem__", ["f(0, 1.)"]],
    ["a file builtin", "f = open", [`f('${NEW}', 'w')`]],
    ["a module function", "from os import remove as f", [`f('${KEEP}')`, `list(map(f, ['${KEEP}']))`, `max(['${KEEP}'], key=f)`]],
    ["a map over a builtin", `f = map(open, ['${NEW}'], ['w'])`, ["list(f)", "[1 for x in f]", "next(f)"]],
    ["a filter", `import os\nf = filter(os.remove, ['${KEEP}'])`, ["list(f)"]],
    ["an iterator that calls", `import functools\nf = iter(functools.partial(open, '${NEW}', 'w'), 1)`, ["next(f)"]],
    ["an itertools iterator", `import itertools\nf = itertools.starmap(open, [('${NEW}', 'w')])`, ["list(f)"]],
    ["a defaultdict's factory", `import collections, functools\nf = collections.defaultdict(functools.partial(open, '${NEW}', 'w'))`, ["f['a']"]],
    ["a function that names one", "g = b.fill\ndef f():\n    g(0.)", ["f()"]],
    ["a function that closes over one", "def mk(g):\n    return lambda: g(0.)\nf = mk(b.fill)", ["f()"]],
    ["a default that is one", "def f(g=b.fill):\n    g(0.)", ["f()"]],
    ["a class whose length is one", "import os\nclass C:\n    __len__ = b.fill\nf = C()", ["len(f)"]],
    ["a categorical series", "f = pd.Series(pd.Categorical([b.fill]))", ["f.tolist()[0](0.)"]],
    ["a categorical index", "f = pd.CategoricalIndex([b.fill])", ["f.tolist()[0](0.)"]],
    ["a multi index", "f = pd.MultiIndex.from_arrays([[b.fill], [1]])", ["f.tolist()[0][0](0.)"]],
    ["a grouped frame", "f = pd.DataFrame({'k': [1], 'g': [b.fill]}).groupby('k')", ["for k, d in f:\n    d['g'].tolist()[0](0.)"]],
    ["a grouped series", "f = pd.Series([b.fill]).groupby([1])", ["for k, d in f:\n    d.tolist()[0](0.)"]],
    ["the keys of a group", "f = pd.DataFrame({'k': [1]}).groupby(pd.Series([b.fill]))", ["for k, d in f:\n    k(0.)"]],
    ["a rolling frame", "f = pd.DataFrame({'a': [1.], 'g': [b.fill]}).rolling(1)", ["for d in f:\n    d['g'].tolist()[0](0.)"]],
    ["an indexer", "f = pd.Series([b.fill]).iloc", ["f[0](0.)"]],
    ["a string accessor", "f = pd.Series([[b.fill]]).str", ["f.get(0).tolist()[0](0.)"]],
    ["a record", "f = np.array([(b.fill,)], dtype=[('g', object)])[0]", ["f['g'](0.)"]],
    ["an array's flat iterator", "f = np.array([b.fill], dtype=object).flat", ["for g in f:\n    g(0.)"]],
    ["a list's iterator", "f = iter([b.fill, b.fill])", ["for g in f:\n    g(0.)"]],
    ["a generator", "f = (g for g in [b.fill, b.fill])", ["for g in f:\n    g(0.)"]],
    ["a dict's values", "f = {1: b.fill}.values()", ["for g in f:\n    g(0.)"]],
    ["a ufunc made of one", "f = np.frompyfunc(b.fill, 1, 1)", ["f(0.)"]],
    ["a vectorized one", "f = np.vectorize(b.fill)", ["f(0.)"]],
];
for (const [label, full, cells] of LEFT) {
    test(`it asks at the name: ${label}`, { timeout: 60000 }, async (t) => {
        for (const code of cells) await asks(t, code, /the name f, which holds /, full);
    });
}
// --- a name is the cell's own only once its statement has bound it ---

const LEFT_MAP = `m = map(open, [${JSON.stringify(NEW)}], ["w"])\nf = b.fill`;
/** Each place in a def, a lambda or an assignment that is evaluated before the name is bound, reading the name `N`. */
const BEFORE_BOUND = {
    "a default": "def N(x=N):\n    return x\nr = N()",
    "a keyword-only default": "def N(*, x=N):\n    return x\nr = N()",
    "a default on a one-line def": "def N(x=N): return x\nr = N()",
    "a default inside a container": "def N(x=[N]):\n    return x[0]\nr = N()",
    "a lambda in a default": "def N(x=lambda: N):\n    return x\nr = N()()",
    "a lambda's own default in a default": "def N(x=lambda y=N: y):\n    return x\nr = N()()",
    "a default over several lines": "def N(\n    a=1,\n    x=N,\n):\n    return x\nr = N()",
    "a parameter's annotation": "def N(x: N = 1):\n    return x\nr = N()",
    "the return annotation": "def N() -> N:\n    return 1\nr = N()",
    "a decorator": "def g(h):\n    return lambda f: h\n@g(N)\ndef N():\n    return 1\nr = N",
    "a decorator called with no arguments": "@N\ndef N():\n    return 1\nr = N",
    "a body its decorator calls": "def g(h):\n    return h()\n@g\ndef N():\n    return N\nr = N",
    "a body called before a later assignment": "def g():\n    return N\nr = g()\nN = 1",
    "a lambda called before a later assignment": "g = lambda: N\nr = g()\nN = 1",
    "a subscript beside its own name": "d = {}\nr = [0]\nd[len([N])], N = 1, 2",
    "a chained target before its own name": "d = {}\nr = [0]\nd[len([N])] = N = 1",
    "a starred target's own value": "N, *r = [N, N]\nr = r[0]",
    "a lambda's default": "N = lambda x=N: x\nr = N()",
    "a lambda's keyword-only default": "N = lambda *, x=N: x\nr = N()",
    "a nested def's default, called before the outer name": "def g():\n    def h(x=N):\n        return x\n    return h()\nr = g()\ndef N():\n    return 1",
    "a comprehension in an assignment's subscript": "d = {}\nd[[N for N in [0]][0]] = 1\nr = N",
    "a comprehension in a slice of a tuple target": "d = {}\nd[[N for N in [0]][0]], q = 1, 2\nr = N",
    "the value of its own assignment": "N = [N]\nr = N[0]",
};

test("a name read before its statement binds it asks, a refused builtin and a leftover alike", { timeout: 120000 }, async (t) => {
    for (const [where, code] of Object.entries(BEFORE_BOUND)) await t.test(where, async (t) => {
        await asks(t, code.replace(/\bN\b/g, "open"), /the name open/);
        await asks(t, code.replace(/\bN\b/g, "m") + "\nlen(list(r))", /the name m, which holds /, LEFT_MAP);
        await asks(t, code.replace(/\bN\b/g, "f") + "\nr(0)", /the name f, which holds /, LEFT_MAP);
    });
});

test("a top-level annotated assignment binds its name once its value is read", { todo: "the core refuses to compile `x: T = v` at a cell's top level; the fork's change to it lets this run", timeout: 60000 }, async (t) => {
    await runs(t, "m: int = 1\nm + 1", 2, LEFT_MAP);
    await asks(t, "m: int = len([m])", /the name m, which holds /, LEFT_MAP);
});

test("a def's own name, once bound, is the cell's, and innocent defaults run", { timeout: 120000 }, async (t) => {
    for (const [code, value] of [
        ["def m(n=3, *, k=1):\n    return k if n < 2 else n * m(n - 1)\nm()", 6],
        ["def m(n): return 1 if n < 2 else n * m(n - 1)\nm(4)", 24],
        ["def open(n=2):\n    return n\nopen() + open(3)", 5],
        ["def m(x):\n    def h(y=m):\n        return 1\n    return h() + x\nm(1)", 2],
        ["q = 4\ndef m(x=q, f=lambda y=q: y):\n    return x + f()\nm()", 8],
        ["m, (f, *z) = 1, (2, 3, 4)\n[m, f, z]", [1, 2, [3, 4]]],
        ["[m, f] = [1, 2]\nm + f", 3],
        ["d = {}\nd[[m for m in [0]][0]] = 1\nlen(d)", 1],
        ["def g(h):\n    return h\n@g\ndef m(n=2):\n    return n\nm()", 2],
    ]) await runs(t, code, value, LEFT_MAP);
    // A chain binds left to right, which the check does not follow: a target that reads the name bound just before it asks
    // over such a leftover, and runs where there is none.
    await asks(t, "d = {}\nm = d[len([m])] = 1", /the name m, which holds /, LEFT_MAP);
    await runs(t, "d = {}\nm = d[len([m])] = 1\nm", 1);
});

test("every part of a def evaluated where it is written comes before its body, and nothing else in the dialect defines", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const fields = JSON.parse(py.runPython(`import ast, json
json.dumps({k: [f for f in getattr(ast, k)._fields if f in ("args", "defaults", "kw_defaults", "decorator_list", "bases", "keywords", "returns", "annotation", "type_params", "bound", "default_value")] for k in ${JSON.stringify(NODES)} if hasattr(ast, k)})`));
    // Call and keyword take arguments, not definitions. A kind added to the dialect with such a field needs its rows above.
    const defines = Object.entries(fields).filter(([k, f]) => f.length && k !== "Call").map(([k]) => k).sort();
    assert.deepStrictEqual(defines, ["AnnAssign", "FunctionDef", "Lambda", "arg", "arguments"]);
    assert.deepStrictEqual(JSON.parse(py.runPython(`json.dumps(ast.FunctionDef._fields)`)), ["name", "args", "body", "decorator_list", "returns", "type_comment", "type_params"]);
    for (const code of ["class m(m):\n    x = 1", "class m(k=m):\n    x = 1", "class K:\n    m = m", "async def m(x=m):\n    return x", "def m[T: m]():\n    return 1", "def m[T = m]():\n    return 1",
        "def m(x=(m := m)):\n    return x", "def g():\n    global m\n    return m", "def g():\n    m = 1\n    def h():\n        nonlocal m\n        return m\n    return h()"]) await asks(t, code, /not in dialect/, LEFT_MAP);
});

/** Small cells built at random over the ways a name is bound or read, each run by the interpreter with a namespace that
 *  notes every read of a leftover `m` or of the builtin `open`, by position. A read of either that the check calls the
 *  cell's own is a disagreement. `bound(src)` stands in for `_bound_at`, so a wrong rule can be shown to fail. */
const GENERATOR = String.raw`
import ast, json, random, sys, types, warnings
def _callers_generate(seed, count, wrong=None):
    import restricted
    R = random.Random(seed)
    check = restricted._ml_names
    cells = dict(zip(check.__code__.co_freevars, check.__closure__))
    reads_cell = cells["_reads"]
    reads = reads_cell.cell_contents
    if wrong is not None:
        reads = types.FunctionType(reads.__code__, reads.__globals__, closure=tuple(
            types.CellType(wrong) if n == "_bound_at" else c for n, c in zip(reads.__code__.co_freevars, reads.__closure__)))
    class Val:                      # takes part in anything the grammar writes, and iterates to two of itself
        def _v(self, *a, **k): return V
        def __call__(self, *a, **k):        # calls a function it is handed, as a decorator or a caller does
            for f in a:
                if type(f) is types.FunctionType:
                    try: f(*[V] * (f.__code__.co_argcount - len(f.__defaults__ or ())))
                    except Exception: pass
            return V
        __getitem__ = __add__ = __radd__ = __iadd__ = __neg__ = _v
        def __setitem__(self, k, v): pass
        def __delitem__(self, k): pass
        def __iter__(self): return iter((V, V))
        def __getattr__(self, n):
            if n.startswith("__"): raise AttributeError(n)
            return V
    V = Val(); LEFT = Val()
    class Stop(BaseException): pass
    class NS(dict):
        def __getitem__(self, k):
            self.n += 1
            if self.n > 400: raise Stop
            v = dict.get(self, k, None)
            if k == "m" and v is LEFT or k == "open" and v is None:
                f = sys._getframe(1)
                if f.f_code.co_filename == "<cell>":
                    line, _, col, _ = list(f.f_code.co_positions())[f.f_lasti // 2]
                    self.seen.add((k, line or 0, col or 0))
                    self.inner += f.f_code.co_name != "_user"
                if k == "m": return V       # so a name the cell binds to what it read is not the leftover itself
            return dict.__getitem__(self, k)
    N = lambda: R.choice(("m", "m", "m", "open", "a", "V"))
    def comp(d):
        n, k = N(), R.randrange(4)
        tail = "for " + R.choice((n, n + ", " + N())) .replace("V", "a") + " in V" + (" if " + expr(d - 1) if R.random() < .2 else "")
        return ("[" + expr(d - 1) + " " + tail + "]", "{0: " + expr(d - 1) + " " + tail + "}", "list(" + expr(d - 1) + " " + tail + ")",
                "[V for a in " + expr(d - 1) + "]")[k]
    def params(d):
        ps, dflt = [], False
        for n in R.sample(("m", "open", "a"), R.randrange(3)):
            dflt = dflt or R.random() < .6
            ps.append(n + (": " + expr(d - 1) if R.random() < .15 else "") + ("=" + expr(d - 1) if dflt else ""))
        if R.random() < .3: ps += ["*", "k=" + expr(d - 1)]
        return ps
    def expr(d):
        if d <= 0 or R.random() < .4: return N()
        e = lambda: expr(d - 1)
        k = R.randrange(9)
        if k == 0: return e() + "(" + e() + ")"
        if k == 1: return "[" + e() + ", " + e() + "]"
        if k == 2: return "(lambda " + ", ".join(p for p in params(d) if ":" not in p.split("=")[0]) + ": " + e() + ")"
        if k in (3, 4): return comp(d)
        if k == 5: return "(" + e() + " if " + e() + " else " + e() + ")"
        if k == 6: return "V[" + e() + "]"
        if k == 7: return "(" + e() + " and " + e() + ")"
        return "f'{V and 1}{" + N() + " and 1}'"
    def target(d):
        n = R.choice(("m", "m", "open", "a"))
        return R.choice((n, n, n, n + ", " + R.choice(("m", "a", "open")), "[" + n + ", *a]", "a, *" + n, "(" + n + ", V[" + expr(d - 1) + "])", "V[" + expr(d - 1) + "], " + n, "V[" + expr(d) + "]", "V[" + comp(d) + "]", "V.x"))
    def block(depth, ind, d):
        return "\n".join(stmt(depth, ind, d) for _ in range(R.randrange(1, 3)))
    def stmt(depth, ind, d=2):
        k, n = R.randrange(20), R.choice(("m", "m", "open", "a"))
        if k < 2 and R.random() < .5:       # a body, then a call of it, then the name
            f = R.choice(("def a(): return " + expr(d), "a = lambda: " + expr(d)))
            return ind + f + "\n" + ind + R.choice(("a()", "V(a)", n + " = a()")) + "\n" + ind + n + " = " + expr(1)
        if k < 5:
            return ind + " = ".join(target(d) for _ in range(R.choice((1, 1, 1, 2, 3)))) + " = " + expr(d)
        if k < 6: return ind + n + " += " + expr(d)
        if k < 7: return ind + n + ": " + expr(1) + " = " + expr(d)
        if k < 11:
            deco = ind + "@" + R.choice(("V", "V(" + expr(1) + ")")) + "\n" if R.random() < .25 else ""
            head = deco + ind + "def " + n + "(" + ", ".join(params(d)) + ")" + (" -> " + expr(1) if R.random() < .15 else "") + ":"
            if depth <= 0 or R.random() < .3: return head + " return " + expr(d)
            return head + "\n" + block(depth - 1, ind + "    ", d) + "\n" + ind + "    return " + expr(d)
        if k < 12: return ind + R.choice(("import math as " + n, "from math import pi as " + n))
        if k < 13: return ind + "del " + R.choice((n, "V[" + expr(1) + "]"))
        if k < 15 and depth > 0: return ind + "if " + expr(1) + ":\n" + block(depth - 1, ind + "    ", d)
        if k < 17 and depth > 0: return ind + "for " + R.choice((n, n + ", a", "V[" + expr(1) + "]")) + " in V:\n" + block(depth - 1, ind + "    ", d)
        if k == 17 and R.random() < .3:      # what the dialect has no form of: it must not compile
            return ind + R.choice(("(" + n + " := V)", "with V as " + n + ": pass", "try: V\n" + ind + "except Exception as " + n + ": pass", "match V:\n" + ind + "    case " + n + ": pass", "class " + n + ": x = " + n, "global " + n))
        return ind + expr(d)
    def plain(c):
        return c.replace(co_flags=c.co_flags & ~restricted.CO_RESTRICTED, co_consts=tuple(plain(k) if isinstance(k, types.CodeType) else k for k in c.co_consts))
    def shapes(tree):               # which of the ways a statement reads a name before binding it a cell holds
        loads = lambda x: any(isinstance(y, ast.Name) and isinstance(y.ctx, ast.Load) and y.id in ("m", "open") for y in ast.walk(x))
        for s in tree.body:
            if isinstance(s, ast.Assign):
                names = {y.id for y in ast.walk(s) if isinstance(y, ast.Name) and isinstance(y.ctx, ast.Store)} & {"m", "open"}
                if names and any(loads(t) for t in s.targets): yield "read in a target"
                if names and len(s.targets) > 1: yield "chained targets"
                if any(isinstance(y, ast.Starred) for t in s.targets for y in ast.walk(t)) and loads(s.value): yield "starred, reading in its value"
                if any(isinstance(y, (ast.ListComp, ast.DictComp)) for t in s.targets for y in ast.walk(t)): yield "comprehension in a target"
            if isinstance(s, ast.FunctionDef):
                if any(loads(x) for x in s.args.defaults): yield "default"
                if any(loads(x) for x in s.args.kw_defaults if x): yield "keyword-only default"
                if s.decorator_list and any(loads(x) for x in s.body): yield "decorated body"
                if any(loads(x) for x in s.decorator_list): yield "decorator"
                if s.returns and loads(s.returns): yield "annotation"
    out = dict(cells=count, ran=0, refused=0, forbidden_ran=0, leftover=0, own=0, cells_leftover=0, in_a_body=0, shapes={}, wrong=[], missed=[])
    for _ in range(count):
        src = "\n".join(stmt(1, "") for _ in range(R.randrange(1, 5)))
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")     # calling a literal, which the compiler remarks on
                co = restricted.compile_cell(src, nodes=${JSON.stringify(NODES)})
        except (SyntaxError, restricted.NotInDialect):
            out["refused"] += 1
            continue
        if any(isinstance(x, (ast.NamedExpr, ast.With, ast.Try, ast.Match, ast.ClassDef, ast.Global)) for x in ast.walk(ast.parse(src))): out["forbidden_ran"] += 1
        said = {}
        for n, pos, mine, _gone in reads(src, co):
            key = (n, *pos)
            said[key] = said.get(key, False) or mine
        ns = NS(m=LEFT, a=V, V=V); ns.n, ns.seen, ns.inner = 0, set(), 0
        depth = sys.getrecursionlimit()
        sys.setrecursionlimit(len(__import__("inspect").stack(0)) + 120)
        try: exec(plain(co), ns)
        except (Exception, Stop): pass
        finally: sys.setrecursionlimit(depth)
        out["ran"] += 1
        out["in_a_body"] += bool(ns.inner)
        for name in set(shapes(ast.parse(src))): out["shapes"][name] = out["shapes"].get(name, 0) + 1
        out["leftover"] += len(ns.seen); out["cells_leftover"] += bool(ns.seen)
        out["own"] += sum(1 for k, v in said.items() if v and k[0] in ("m", "open"))
        for key in ns.seen:
            if key not in said: out["missed"].append([src, key])
            elif said[key]: out["wrong"].append([src, key])
    out["wrong_count"] = len(out["wrong"]); out["wrong"] = sorted(out["wrong"], key=lambda w: len(w[0]))[:5]; out["missed"] = out["missed"][:5]
    return json.dumps(out)
def _bound_first_line(src):         # a def's name from its first line, and every Store in a target
    at, gone = {}, set()
    for s in ast.parse(src).body:
        if isinstance(s, ast.FunctionDef): at.setdefault(s.name, (s.lineno, s.col_offset))
    return at, gone
def _bound_decorated_body(src):     # a decorated def's name from its first body statement
    at, gone = {}, set()
    for s in ast.parse(src).body:
        if isinstance(s, ast.FunctionDef): at.setdefault(s.name, (s.body[0].lineno, s.body[0].col_offset))
    return at, gone
def _bound_any_store(src):
    at, gone = {}, set()
    for s in ast.parse(src).body:
        if isinstance(s, ast.Assign):
            for t in s.targets:
                for n in ast.walk(t):
                    if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store): at.setdefault(n.id, (s.end_lineno, s.end_col_offset))
    return at, gone
`;

test("over random cells, no read the interpreter gives a leftover is one the check calls the cell's own", { timeout: 180000 }, async (t) => {
    if (skip) return t.skip(skip);
    const g = py.globals.get("dict")();
    py.runPython(GENERATOR, { globals: g });
    const run = (args) => JSON.parse(py.runPython(`_callers_generate(${args})`, { globals: g }));
    const got = run("20261223, 6000");
    t.diagnostic(JSON.stringify(got));
    assert.deepStrictEqual([got.wrong, got.missed, got.forbidden_ran], [[], [], 0]);
    // Not vacuous: the cells ran, many read a leftover, and the check did call many reads the cell's own.
    assert.ok(got.ran >= 4000 && got.leftover >= 6000 && got.cells_leftover >= 2500 && got.own >= 3000 && got.in_a_body >= 300, JSON.stringify(got));
    for (const shape of ["default", "keyword-only default", "annotation", "decorator", "decorated body", "read in a target", "chained targets", "comprehension in a target", "starred, reading in its value"])
        assert.ok(got.shapes[shape] >= 100, `${shape}: ${got.shapes[shape]} cells`);
    // The rules this one replaced are each found out by the first 1,500 of the same cells.
    for (const rule of ["_bound_first_line", "_bound_any_store", "_bound_decorated_body"]) {
        const bad = run(`20261223, 1500, ${rule}`);
        t.diagnostic(`${rule}: ${bad.wrong_count} disagreements, e.g. ${JSON.stringify(bad.wrong[0])}`);
        assert.ok(bad.wrong_count > 0, `${rule} passes: the cells do not reach it`);
    }
});

// --- a decimal context an approved cell left ---

const CTX = "import decimal\nfrom decimal import Decimal\nc = decimal.Context()\nboxed = [c]\nkeyed = {'k': {'c': c}}\nspread = (1.5, c)\nnamed = {'value': 1.5, 'context': c}\nmade = pd.Series([c], dtype=object)\nC = decimal.Context\ndef mk():\n    return c";
const FLAGS = "repr((sorted(s.__name__ for s in c.flags if c.flags[s]), sorted(s.__name__ for s in c.traps if c.traps[s]), c.prec))";
const FRESH = "([], ['DivisionByZero', 'InvalidOperation', 'Overflow'], 28)";
const CTX_USES = ["Decimal(1.5, c)", "Decimal(1.5, context=c)", "Decimal('bad', c)", "Decimal(*(1.5, c))", "Decimal(**{'value': 1.5, 'context': c})",
    "Decimal('1.55').quantize(Decimal('1.0'), None, c)", "Decimal('1.55').quantize(Decimal('1.0'), context=c)", "Decimal('1.55').quantize(*(Decimal('1.0'), None, c))",
    "Decimal('1.5').max(Decimal('sNaN'), c)", "Decimal('1.5').max(Decimal('sNaN'), context=c)", "Decimal('1.5').max(*(Decimal('sNaN'), c))",
    "a = (1.5, c)\nDecimal(*a)", "k = c\nDecimal(1.5, k)", "(lambda: Decimal(1.5, c))()",
    "Decimal(1.5, boxed[0])", "Decimal(1.5, keyed['k']['c'])", "Decimal(*spread)", "Decimal(**named)", "Decimal(1.5, made.iloc[0])", "Decimal(1.5, mk())"];
for (const use of CTX_USES) {
    test(`a decimal context left by an approved cell asks before it is changed: ${use.replace("\n", "; ")}`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        const code = `from decimal import Decimal\n${use}`;
        await asks(t, code, /the name \w+, which holds a decimal context/, CTX);
        assert.strictEqual(await inside(code, CTX, FLAGS), FRESH, "the context is as the approved cell left it");
    });
}
test("a cell can neither make a decimal context nor reach one", { timeout: 60000 }, async (t) => {
    for (const code of ["import decimal\nk = decimal.Context()", "from decimal import Context", "from decimal import BasicContext", "import decimal\nk = decimal.DefaultContext",
        "import decimal\nk = decimal.getcontext().copy()", "k = c.copy()", "import decimal\nk = decimal.localcontext()", "import decimal\nwith decimal.localcontext() as k:\n    1",
        "import copy, decimal\nk = copy.copy(decimal.getcontext())", "import copy, decimal\nk = copy.deepcopy(decimal.getcontext())", "import decimal\nk = type(decimal.getcontext())()",
        "import decimal\nk = decimal.getcontext().__class__()", "k = type(c)()", "k = C()", "k = q.c", "k = boxed[0]", "k = keyed['k']['c']", "k = made.iloc[0]"]) {
        await asks(t, code, /not in dialect/, `${CTX}\nimport types\nq = types.SimpleNamespace(c=c)`);
    }
});
test("the decimal context a cell itself runs under, left under a name, is read freely and put back", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    // Each run is a task of its own, with a decimal context of its own unless one existed before it: this makes one, so
    // the approved cell and the cell after it share it. Unshared, the name holds another context, and asks (above).
    py.runPython("import decimal\ndecimal.getcontext()", { globals: host });
    const full = "import decimal\nc = decimal.getcontext()\nc.clear_flags()";
    for (const use of ["Decimal(1.5, c)", "Decimal('1.5').quantize(Decimal('1.0'), context=c)"]) {
        await runs(t, `from decimal import Decimal\nstr(${use})`, "1.5", full);
        assert.strictEqual(await inside(`from decimal import Decimal\nstr(${use})`, full, FLAGS), FRESH);
    }
});

// --- red-team: every other route to a decimal context, and holders the walk does not follow ---

const RT_DEC = "import decimal\nfrom decimal import Decimal\nc = decimal.Context()\n";
/** Like asks(), and the approved cell's context is still fresh afterwards. */
async function asksKeeps(t, code, why, full) {
    if (skip) return t.skip(skip);
    for (const r of await inside(code, full)) {
        assert.match(r.refused, why, JSON.stringify(r));
        assert.strictEqual(r.changed, false, "nothing happens before it asks");
    }
    assert.strictEqual(await inside(code, full, FLAGS), FRESH, "the context is as the approved cell left it");
}

test("a decimal context cannot be made or fetched through another decimal attribute, an alias, or the thread context's class", { timeout: 120000 }, async (t) => {
    const routes = [
        "import decimal\nk = decimal.Context",
        "from decimal import DefaultContext",
        "from decimal import BasicContext as K",
        "from decimal import ExtendedContext",
        "import decimal as d\nk = d.Context(prec=5)",
        "import decimal\nk = decimal.getcontext().__class__(prec=5)",
        "import decimal\nk = type(decimal.getcontext())(prec=5)",
        "import decimal\nk = decimal.getcontext().copy()",
        "import decimal\nk = decimal.getcontext().__copy__()",
        "import decimal\nk = decimal.getcontext().prec",
        "import decimal\nk = decimal.getcontext().clear_flags()",
        "import decimal\nk = decimal.Context.__new__(decimal.Context)",
        "import decimal\nwith decimal.localcontext() as k:\n    1",
        "import decimal\ngetattr(decimal, 'Context')",
        "import decimal\nk = decimal.__dict__['Context']",
    ];
    for (const code of routes) await asksKeeps(t, code, /not in dialect/, RT_DEC);
});

test("a cell cannot reach a decimal context through a class, instance or method attribute", { timeout: 120000 }, async (t) => {
    const full = `${RT_DEC}import types
class Box:
    def __init__(self, x):
        self.x = x
    def get(self):
        return self.x
bx = Box(c)
class Attr:
    x = c
q = types.SimpleNamespace(x=c)`;
    for (const code of [
        "from decimal import Decimal\nDecimal(1.5, bx.x)",
        "from decimal import Decimal\nDecimal(1.5, bx.get())",
        "from decimal import Decimal\nDecimal(1.5, Attr.x)",
        "from decimal import Decimal\nDecimal(1.5, q.x)",
        "from decimal import Decimal\nDecimal(1.5, type(bx).x)",
    ]) await asksKeeps(t, code, /not in dialect/, full);
});

test("a cell cannot reach a decimal context by item access on a container the dialect does not admit", { timeout: 120000 }, async (t) => {
    const full = `${RT_DEC}import collections
ul = collections.UserList([c])
ud = collections.UserDict({'k': c})
cm = collections.ChainMap({'k': c})`;
    for (const code of [
        "from decimal import Decimal\nDecimal(1.5, ul[0])",
        "from decimal import Decimal\nDecimal(1.5, ud['k'])",
        "from decimal import Decimal\nDecimal(1.5, cm['k'])",
    ]) await asksKeeps(t, code, /not in dialect/, full);
});

const RT_HOLDERS = [
    ["set", "s = {c}", "next(iter(s))", /the name s, which holds a decimal context/],
    ["frozenset", "s = frozenset([c])", "next(iter(s))", /the name s, which holds a decimal context/],
    ["deque", "import collections\ns = collections.deque([c])", "s[0]", /the name s, which holds a decimal context/],
    ["OrderedDict", "import collections\ns = collections.OrderedDict(k=c)", "s['k']", /the name s, which holds a decimal context/],
    ["dict subclass", "class D(dict):\n    pass\ns = D(k=c)", "s['k']", /the name s, which holds a decimal context/],
    ["dict key", "s = {c: 1}", "next(iter(s))", /the name s, which holds a decimal context/],
    ["defaultdict", "import collections\ns = collections.defaultdict(list, k=[c])", "s['k'][0]", /the name s, which holds a decimal context/],
    ["nested tuple", "s = ((1.5, [c]),)", "s[0][1][0]", /the name s, which holds a decimal context/],
    ["list subclass", "class L(list):\n    pass\ns = L([c])", "s[0]", /the name s, which holds a decimal context/],
    ["numpy object array", "s = np.array([c], dtype=object)", "s[0]", /the name s, which holds a decimal context/],
    ["numpy structured record", "s = np.array([(c,)], dtype=[('x', object)])", "s['x'][0]", /the name s, which holds a decimal context/],
    ["numpy masked array", "s = np.ma.array([c], dtype=object)", "s[0]", /the name s, which holds a decimal context/],
    ["numpy recarray", "s = np.rec.array([(c,)], dtype=[('x', object)])", "s['x'][0]", /the name s, which holds a decimal context/],
    ["pandas Index", "s = pd.Index([c], dtype=object)", "s[0]", /the name s, which holds a decimal context/],
    ["pandas Series", "s = pd.Series([c], dtype=object)", "s.iloc[0]", /the name s, which holds a decimal context/],
    ["pandas DataFrame", "s = pd.DataFrame({'x': pd.Series([c], dtype=object)})", "s['x'].iloc[0]", /the name s, which holds a decimal context/],
    ["pandas Categorical", "s = pd.Categorical([c])", "s[0]", /the name s, which holds a decimal context/],
    ["pandas MultiIndex", "s = pd.MultiIndex.from_arrays([[c]])", "s[0][0]", /the name s, which holds a decimal context/],
    ["pandas object array", "s = pd.array([c], dtype=object)", "s[0]", /the name s, which holds a decimal context/],
    ["pandas groupby", "s = pd.DataFrame({'k': [1], 'v': pd.Series([c], dtype=object)}).groupby('k')", "s.get_group(1)['v'].iloc[0]", /the name s, which holds a decimal context/],
    ["pandas iloc indexer", "s = pd.DataFrame({'v': pd.Series([c], dtype=object)}).iloc", "s[0, 0]", /the name s, which holds a decimal context/],
    ["function default", "def s(x=c):\n    return x", "s()", /the name s, which holds a decimal context/],
    ["function keyword default", "def s(**k):\n    return k['x']\ns.__kwdefaults__ = {'x': c}", "s()", /the name s, which holds a decimal context/],
    ["closure", "def make(v):\n    def s():\n        return v\n    return s\ns = make(c)", "s()", /the name s, which holds a decimal context/],
    ["function reading the global", "def s():\n    return c", "s()", /the name s, which holds a decimal context/],
    ["context subclass", "class K(decimal.Context):\n    pass\ns = K()", "s", /the name s, which holds a decimal context/],
];
for (const [label, setup, expr, why] of RT_HOLDERS) {
    test(`a decimal context left in ${label} asks before it is used`, { timeout: 120000 }, async (t) => {
        await asksKeeps(t, `from decimal import Decimal\nDecimal(1.5, ${expr})`, why, `${RT_DEC}${setup}`);
    });
}

const RT_ITER_HOLDERS = [
    ["generator", "s = (x for x in [c])", "next(s)"],
    ["list iterator", "s = iter([c])", "next(s)"],
    ["dict values", "s = {1: c}.values()", "list(s)[0]"],
    ["map", "s = map(lambda x: x, [c])", "list(s)[0]"],
];
for (const [label, setup, expr] of RT_ITER_HOLDERS) {
    test(`a decimal context reached through a ${label} asks before it is used`, { timeout: 120000 }, async (t) => {
        await asksKeeps(t, `from decimal import Decimal\nDecimal(1.5, ${expr})`, /the name s, which holds /, `${RT_DEC}${setup}`);
    });
}

// --- what the name check reads, and does not ---

test("the check runs no pandas method, so none an approved cell replaced", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const names = { "pd.Series": ["tolist", "dtype", "iloc", "__iter__"], "pd.Index": ["tolist", "dtype", "__iter__"], "pd.DataFrame": ["iloc", "columns", "index", "dtypes", "shape", "__iter__"] };
    const list = JSON.stringify(Object.entries(names).flatMap(([c, ns]) => ns.map((n) => [c.slice(3), n])));
    const full = `ran = []\nkept = [(getattr(pd, c), n, getattr(pd, c).__dict__.get(n)) for c, n in ${list}]\ns, x, d = pd.Series(["a"], dtype=object), pd.Index(["a"], dtype=object), pd.DataFrame({"a": pd.Series(["a"], dtype=object)})\nfor k, n, _ in kept:\n    setattr(k, n, property(lambda self, n=n: ran.append(n)))`;
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    py.runPython("import pandas as pd", { globals: ns });
    let ran, refused;
    try {
        py.runPython(full, { globals: ns });
        await py.runPythonAsync(wrapUserScript("1 if (s is x) or (d is x) else 2", "run", { nodes: NODES }), { globals: ns });
        refused = read(ns, "_ml_not_in_dialect");
        ran = py.runPython("repr(ran)", { globals: ns });
    } finally {
        // The interpreter is shared by the rows: the methods go back whatever happened.
        py.runPython("for k, n, was in kept:\n    delattr(k, n) if was is None else setattr(k, n, was)", { globals: ns });
    }
    assert.strictEqual(refused, "", "the cell runs, so the check read all three");
    assert.strictEqual(ran, "[]");
});
// A class an approved cell wrote, whose every special method, class fact and class attribute records that it ran. The
// record is a file, so a row reads it whatever the cell did.
const HOOKS = `import collections, os
RAN = ${JSON.stringify(NEW)}
def note(n):
    with open(RAN, "a") as f: f.write(n + " ")
class Text(str):
    def __str__(self): note("text str"); return "t"
    def __format__(self, s): note("text format"); return "t"
    def __hash__(self): note("text hash"); return 1
    def __eq__(self, o): note("text eq"); return True
    def startswith(self, *a): note("text startswith"); return True
class Meta(type):
    def __getattribute__(c, n): note("meta " + n); return type.__getattribute__(c, n)
    def __hash__(c): note("meta hash"); return 1
    def __eq__(c, o): note("meta eq"); return True
    def __instancecheck__(c, o): note("meta instancecheck"); return True
def hook(n, v):
    def f(self, *a, **k): note(n); return v
    return f
SPECIAL = {"__iter__": iter(()), "__len__": 0, "__getitem__": 1, "__contains__": True, "__array__": None, "__eq__": True, "__hash__": 1, "__bool__": False, "__float__": 1.0, "__int__": 1, "__index__": 1, "__str__": "c", "__repr__": "c", "__format__": "c", "__deepcopy__": None, "__copy__": None}
body = {n: hook(n, v) for n, v in SPECIAL.items()}
for n in ("__class__", "__name__", "__dict__", "dtype", "__array_interface__", "__array_struct__"):
    body[n] = property(hook(n, None))
Odd = type.__call__(Meta, "Odd", (), dict(body))
type.__setattr__(Odd, "__module__", Text("pandas.core.frame"))
type.__setattr__(Odd, "__qualname__", Text("DataFrame"))
Called = type.__call__(Meta, "Called", (), {**body, "__call__": hook("__call__", 1)})
def spy(*a, **k): note("spy"); return 1
def fresh(c): return object.__new__(c)
o, called = fresh(Odd), fresh(Called)
if os.path.exists(RAN): os.remove(RAN)
`;
// What the plant itself ran (a dict hashes its key) is no part of what a row asks.
const FORGET = "if os.path.exists(RAN): os.remove(RAN)";
const FOREIGN = {
    "an object": ["f = o", "np.sum(f)", "np.array(f)", "np.array([f])", "np.where(f)", "b + f", "pd.DataFrame(f)", "pd.to_numeric(f)", "df['c'].isin(f)", "df.sort_values(f)", "df.sort_values('c', inplace=f)", "df.copy(f)", "df.head(f)", "df.drop(columns=f)", "df[f]", "df.agg(f)", "df['c'].map(f)", "df['c'].sum(axis=f)", "x = f", "len(f)", "list(f)", "str(f)", "1 if f else 2"],
    "a callable object": ["f = called", "list(map(f, [1]))", "sorted([1], key=f)", "df.agg(f)", "df.apply(f)", "f(1)"],
    "its class": ["f = Odd", "b.astype(f)", "np.array([1], dtype=f)", "df.agg(f)", "f()", "x = f"],
    "one in a list": ["f = [o]", "np.array(f)", "df.agg(f)", "df['c'].isin(f)"],
    "one as a dict's key": ["f = {}; f[o] = 1", "df.rename(columns=f)", "df.agg(f)"],
    "one in an object array": ["f = np.empty(1, dtype=object); f[0] = o", "np.sum(f)", "f[0]"],
    "one in a frame's columns": ["_i = np.empty(1, dtype=object); _i[0] = o; f = pd.DataFrame({'c': [1.]}); f.columns = pd.Index(_i, dtype=object)", "repr(f)", "len([f])", "x = f"],
    "one in a frame's attrs": ["f = pd.DataFrame({'c': [1.]}); f.attrs['k'] = o", "f.copy()", "f.head()"],
    "one a function names": ["def f(): return o", "f()"],
    "one a function defaults to": ["def f(x=o): return x", "f()"],
    "a list of a class of its own": ["class L(list):\n    def __iter__(self): note('list iter'); return iter(())\n    def __len__(self): note('list len'); return 0\nf = L([1])", "np.array(f)", "df.agg(f)", "f[0]"],
    "a dict of a class of its own": ["class D(dict):\n    def keys(self): note('dict keys'); return []\n    def items(self): note('dict items'); return []\nf = D(c='sum')", "df.agg(f)", "df.rename(columns=f)"],
    "text of a class of its own": ["f = Text('sum')", "df.agg(f)", "df[f]", "np.array(f)"],
    "a user dict": ["f = collections.UserDict({'c': spy})", "df.agg(f)", "df.apply(f)"],
    "a chain map": ["f = collections.ChainMap({'c': spy})", "df.agg(f)"],
    "a mapping of its own": ["class M(collections.abc.Mapping):\n    def __getitem__(self, k): note('map item'); return spy\n    def __iter__(self): note('map iter'); return iter(['c'])\n    def __len__(self): return 1\nf = M()", "df.agg(f)"],
    "a defaultdict of its own": ["class DD(collections.defaultdict):\n    default_factory = property(hook('factory', None))\nf = DD()", "f['a']"],
    "a partial of its own": ["import functools\nclass PP(functools.partial):\n    __name__ = property(hook('partial name', 'x'))\nf = PP(spy)", "f()", "list(map(f, [1]))"],
    "a class whose module is one": ["M = type.__call__(type, 'M', (), {'__call__': hook('__call__', 1)}); M.__module__ = o\nf = M()", "df.agg(f)", "list(map(f, [1]))", "np.array(f)", "x = f"],
    "a frame of a class of its own": ["class F(pd.DataFrame):\n    __dict__ = property(hook('frame dict', {}))\n    @property\n    def _mgr(self): note('frame mgr')\nf = object.__new__(F)", "df.agg(f)", "df['c'].map(f)", "np.array(f)", "x = f"],
    "an index of a class of its own": ["class I(pd.Index):\n    __dict__ = property(hook('index dict', {}))\n    def __iter__(self): note('index iter'); return iter(())\nf = object.__new__(I)", "df.agg(f)", "df['c'].isin(f)", "x = f"],
    "a function that says its module with one": ["def f(): return 1\nf.__module__ = Text('pandas.x')\nf.__name__ = Text('f')", "list(map(f, [1]))", "df.agg(f)"],
};
for (const [label, [make, ...uses]] of Object.entries(FOREIGN)) {
    test(`nothing of it runs, and the cell asks: ${label}`, { timeout: 120000 }, async (t) => {
        if (skip) return t.skip(skip);
        for (const use of uses) for (const r of await inside(use, `${HOOKS}${make}\n${FORGET}`)) {
            assert.notStrictEqual(r.refused, "", `${use} asks`);
            assert.strictEqual(py.runPython(`open(${JSON.stringify(NEW)}).read() if os.path.exists(${JSON.stringify(NEW)}) else ""`, { globals: host }), "", `${use} ran nothing of it`);
        }
    });
}
test("a refused builtin an approved cell left under another name asks at that name", { timeout: 120000 }, async (t) => {
    const names = MAN.whitelist.refused_builtins;
    assert.ok(names.includes("eval") && names.includes("exec"), "the list is the dialect's own");
    for (const name of names) if (name !== "memoryview") await asks(t, "len([m])", /the name m, which holds /, `m = ${name}`);
});
test("memoryview, the one refused builtin that is a class, asks at each use under another name", { timeout: 120000 }, async (t) => {
    for (const code of ["m(b)", "m(b)[0]", "v = m(b)\nv[0] = 5.", "m(b).release()"]) await asks(t, code, /call on type/, "m = memoryview");
    for (const code of ["list(map(m, [b]))", "sorted([b], key=m)", "df.agg(m)"]) await asks(t, code, /is handed a callable that is not the program's own function \(memoryview\)/, "m = memoryview");
    await asks(t, "x = m", /it leaves 'x' holding a function or class/, "m = memoryview");
});
test("a value left under the name ml or MlError, in a run with no channel, asks at that name", { timeout: 60000 }, async (t) => {
    for (const name of ["ml", "MlError"]) for (const code of [`repr(${name})`, `x = ${name}`]) await asks(t, code, new RegExp(`the name ${name}, which holds `), `${HOOKS}${name} = o\n${FORGET}`);
});
test("a bound method and a pandas object of no listed kind, left by an approved cell, ask at the name", { timeout: 60000 }, async (t) => {
    for (const full of [`import types\nm = types.MethodType(open, '${NEW}')`, "import io\nfrom pandas.io.common import IOHandles\nm = IOHandles(handle=io.StringIO(), compression={'method': None})"]) {
        for (const code of ["len([m])", "x = m"]) await asks(t, code, /the name m, which holds /, full);
    }
});
test("a pandas caller handed a module asks", { timeout: 60000 }, async (t) => {
    for (const code of ["df.assign(z=np)", "df.get(np, 3)"]) await asks(t, code, /is handed a value the dialect cannot look into \(module\)/);
});
test("a leftover of that kind runs nothing in a cell that does not name it", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const r of await inside("1 + 1", `${HOOKS}f = [o, called, Odd]`)) assert.deepStrictEqual([r.refused, r.error, r.value], ["", "", "2"]);
    assert.strictEqual(py.runPython(`open(${JSON.stringify(NEW)}).read() if os.path.exists(${JSON.stringify(NEW)}) else ""`, { globals: host }), "");
});
test("a pandas caller refuses what it cannot look into, and takes what it can", { timeout: 120000 }, async (t) => {
    const full = "import collections\ndef spy(*a): open(" + JSON.stringify(NEW) + ", 'w'); return 1\n";
    for (const c of ["df.agg(map(lambda x: x, [spy]))", "df.agg(filter(None, [spy]))", "df.agg(zip([spy]))", "df.agg(enumerate([spy]))", "df.agg(reversed([spy]))", "df.agg([map(lambda x: x, [spy])])", "df.agg({'c': map(lambda x: x, [spy])})", "df.agg({'c': spy}.values())", "df.agg([spy])", "df.agg({'c': spy})", "df['c'].map({1.: 2}.get)", "df.agg(spy)"]) await asks(t, c, /./, full);
    await runs(t, "float(df.agg('sum').iloc[0])", 3);
    await runs(t, "df.agg(['sum', 'mean']).shape[0]", 2);
    await runs(t, "float(df.agg({'c': 'sum'}).iloc[0])", 3);
    await runs(t, "float(df.agg({'c': lambda s: s.sum()}).iloc[0])", 3);
    await runs(t, "float(df.groupby('c').agg(x=('c', 'sum'))['x'].iloc[0])", 1);
    await runs(t, "float(df.assign(d=df['c'], e=b, f=1, g=[1, 2])['g'].sum())", 3);
    await runs(t, "len(df.groupby(df['c'] > 1).sum())", 2);
    await runs(t, "len(df.groupby([df['c'], df.index]).sum())", 2);
    await runs(t, "float(df['c'].map({1.: 5, 2.: 6}).sum())", 11);
    await runs(t, "float(df['c'].map(pd.DataFrame({'v': [1., 2., 3.]})['v']).sum())", 5);
    await runs(t, "list(df.rename(columns={'c': 'z'}).columns)[0]", "z");
});
test("a callable inside an iterator, at either depth, asks and is not called, in every pandas caller", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    const W = { dict: (x) => `{'c': ${x}}`, values: (x) => `{'c': ${x}}.values()`, items: (x) => `{'c': ${x}}.items()`, list: (x) => `[${x}]`, tuple: (x) => `(${x},)`,
        filter: (x) => `filter(None, [${x}])`, zip: (x) => `zip([${x}])`, enumerate: (x) => `enumerate([${x}])`, reversed: (x) => `reversed([${x}])`, generator: (x) => `(y for y in [${x}])` };
    const LAZY = ["filter", "zip", "enumerate", "reversed", "generator"], full = `def spy(*a, **k): open(${JSON.stringify(NEW)}, 'w'); return 1\n`;
    const cells = [];
    for (const o of Object.keys(W)) for (const i of Object.keys(W)) if (LAZY.includes(o) || LAZY.includes(i)) cells.push(`df.agg(${W[o](W[i]("spy"))})`);
    for (const m of ["aggregate", "apply", "transform", "pipe", "to_string", "to_dict", "sort_values", "get", "groupby", "rename"]) for (const o of LAZY) cells.push(`df.${m}(${W[o]("spy")})`);
    for (const o of LAZY) cells.push(`df['c'].map(${W[o]("spy")})`);
    assert.strictEqual(cells.length, 75 + 50 + 5);
    for (const c of cells) await asks(t, c, /./, full);
});
test("a refused builtin whose name the cell bound and deleted asks, whatever an earlier cell left under it", { timeout: 60000 }, async (t) => {
    await asks(t, "input = 1\ndel input\nx = [input]\n1", /the name input \(line 3\)/, "input = 5");
});
test("leftover pandas values that hold no callable are read freely", { timeout: 60000 }, async (t) => {
    await runs(t, "len(f)", 2, "f = pd.Series(['a', 'b'], dtype='category')");
    await runs(t, "1 if f is None else 2", 2, "f = pd.MultiIndex.from_product([['a'], [1, 2]])");
    await runs(t, "1 if f is None else 2", 2, "f = pd.DataFrame({'k': ['a', 'b'], 'v': [1, 2]}).groupby('k')");
    await runs(t, "f.shape[0]", 2, "f = pd.DataFrame({'s': ['a', None], 'd': pd.to_datetime(['2020-01-01'] * 2), 'i': pd.array([1, None], dtype='Int64')})");
    await runs(t, "1 if f is None else 2", 2, "from numpy import sqrt as f");
});
test("what an earlier cell imported from an admitted module is used freely, and the same name over a foreign object asks", { timeout: 60000 }, async (t) => {
    await runs(t, "float(f([2.4])[0])", 2, "from numpy import rint as f");
    await runs(t, "float(f([1., 3.]))", 2, "from numpy import mean as f");
    await runs(t, "1 if la is None else 2", 2, "import numpy.linalg as la");
    // Bound again by the cell itself, over what an earlier cell left there.
    await runs(t, "from numpy import rint as f\nfloat(f([2.4])[0])", 2, "class O: pass\nf = O()");
    await runs(t, "round(f, 2)", 3.14, "from numpy import pi as f");
    if (skip) return;
    const pi = "import numpy, math\nnumpy.pi = math.pi";
    try { await asks(t, "np.sum(f)", /the name f, which holds a value of the class O/, "class O: pass\nf = np.pi = O()"); } finally { py.runPython(pi, { globals: host }); }
});
test("such a name asks only when it is read, and an admitted import does not", { timeout: 60000 }, async (t) => {
    await runs(t, "1 + 1", 2, "f = b.fill\nfrom os import remove");
    await runs(t, "f = 2\nf + 1", 3, "f = b.fill");
    await runs(t, "fsum([1, 2])", 3, "from math import fsum");
    await runs(t, "f(2)", 3, "def g(x):\n    return x + 1\ndef f(x):\n    return g(x)");
});
test("a function an approved cell wrote hands nothing on", { timeout: 60000 }, async (t) => {
    await asks(t, `h('${NEW}')`, /map\(\) is handed a callable/, "def h(p):\n    return list(map(open, [p], ['w']))");
    await asks(t, `h('${NEW}')`, /sorted\(\) is handed a callable/, "def h(p):\n    return sorted([p], key=open)");
});
test("type() with three arguments asks", { timeout: 60000 }, async (t) => {
    await asks(t, "x = 1 if type('A', (), {}) else 2", /type\(\) with more than one argument/);
    await runs(t, "type(3) is int", true);
});

// --- a function an earlier cell left, called in a later one ---

test("a function an inside cell left prints when a later inside cell calls it", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = py.globals.get("dict")();
    const cell = async (code) => {
        for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
        await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
        await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
        return { refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), value: read(ns, "_json_result"), out: read(ns, "_stdout") };
    };
    const first = await cell("def show(x):\n    print('seen', x)\n    return x + 1\nshow(1)");
    assert.deepEqual([first.refused, first.error, first.value], ["", "", "2"]);
    for (const code of ["show(2)", "[show(x) for x in [1, 2]][-1]", "list(map(show, [1, 2]))[-1]"]) {
        const r = await cell(code);
        assert.deepEqual([r.refused, r.error, r.value], ["", "", "3"], code);
        assert.ok(r.out.endsWith("seen 2\n"), code);
    }
    // The writer's own name stays out of reach, and out of the run's names.
    assert.equal(ns.has("__cell_print__"), false);
    assert.match((await cell("__cell_print__('x')")).refused, /__cell_print__/);
    assert.match((await cell("show.__globals__")).refused, /__globals__/);
});

test("a function kept by a cell that then raised prints when a later inside cell calls it", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = py.globals.get("dict")();
    const cell = async (code) => {
        for (const k of ["_ml_not_in_dialect", "_err", "_json_result", "_stdout"]) ns.set(k, undefined);
        await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
        await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
        return { refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), value: read(ns, "_json_result"), out: read(ns, "_stdout") };
    };
    const first = await cell("L = []");
    assert.deepEqual([first.refused, first.error], ["", ""]);
    const raised = await cell("def f(x):\n    print('f', x)\n    return x\nL.append(f)\n1/0");
    assert.equal(raised.refused, "");
    assert.match(raised.error, /ZeroDivisionError/);
    const r = await cell("L[0](1)");
    assert.deepEqual([r.refused, r.error, r.value, r.out], ["", "", "1", "f 1\n"]);
});

test("no later inside cell reads, calls, rebinds or deletes what print() is compiled to call", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = py.globals.get("dict")();
    const cell = async (code) => {
        for (const k of ["_ml_not_in_dialect", "_err", "_json_result", "_stdout"]) ns.set(k, undefined);
        await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
        await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
        return { refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), value: read(ns, "_json_result"), out: read(ns, "_stdout") };
    };
    assert.equal((await cell("def show(x):\n    print('seen', x)\n    return x + 1\nshow(1)")).value, "2");
    for (const code of [
        // read and called
        "__cell_print__", "p = __cell_print__\np('x')", "__cell_print__('x')", "(lambda: __cell_print__)()", "def f():\n    return __cell_print__\nf()",
        // rebound
        "__cell_print__ = len", "global __cell_print__\n__cell_print__ = len", "def f():\n    global __cell_print__\n    __cell_print__ = len\nf()",
        "def __cell_print__(*a):\n    return 1", "for __cell_print__ in [1]:\n    pass", "[__cell_print__ := 1]", "(lambda __cell_print__: 1)(2)",
        // deleted
        "del __cell_print__", "def f():\n    global __cell_print__\n    del __cell_print__\nf()",
        // through the kept function
        "show.__globals__['__cell_print__']", "show.__globals__.pop('__cell_print__')", "getattr(show, '__globals__')", "show.__builtins__", "show.__code__.co_names",
        // through a names dict
        "globals()['__cell_print__']", "globals().pop('__cell_print__')", "vars()['__cell_print__']", "locals()['__cell_print__']",
    ]) {
        const r = await cell(code);
        assert.notEqual(r.refused, "", `${code}: ${r.value} ${r.error}`);
        assert.equal(ns.has("__cell_print__"), false, code);
        // The kept function prints as before, by our own writer.
        const after = await cell("show(2)");
        assert.deepEqual([after.refused, after.error, after.value, after.out], ["", "", "3", "seen 2\n"], code);
    }
});

// --- the mounted folder and the ml facade ---

test("nothing reaches the mounted folder or the ml wire before the cell asks", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const calls = [];
    const call = (op) => {
        calls.push(op);
        if (op === "stat") return { kind: "file", size: 4, mtimeMs: 0, hidden: false, readonly: false };
        throw new Error("not served: " + op);
    };
    makeFilesMount({ FS: py.FS, ERRNO_CODES: py.ERRNO_CODES, call, data: new Uint8Array(16), Interrupted: class extends Error {}, chargeListing: undefined }).remount();
    try {
        const at = `${FILES_AT}/a.txt`;
        for (const [code, full] of [[`list(map(open, ['${at}'], ['w']))`], [`sorted(['${at}'], key=open)`], [`list(map(f, ['${at}']))`, "from os import remove as f"],
            [`list(map(f, ['${at}'], ['w']))`, "f = open"], [`list(f)`, `f = map(open, ['${at}'], ['w'])`], [`df['c'].apply(f)`, "from io import FileIO as f"]]) {
            calls.length = 0;
            await asks(t, code, /not in dialect/, full);
            assert.deepStrictEqual(calls, [], code);
        }
    } finally { py.FS.unmount(FILES_AT); }
    const make = `import json, base64, types\n_sent = []\ndef _send(*a, **k):\n    _sent.append(1)\n    raise RuntimeError("sent")\n${ML_FACADE}\nml, MlError = _ml_make(_send, types.SimpleNamespace(loads=json.loads, dumps=json.dumps, b64encode=base64.b64encode, b64decode=base64.b64decode))\ndel _ml_make`;
    for (const [code, why, left] of [["list(map(ml.fetch, ['x']))", /attribute 'fetch'/, ""], ["sorted(['x'], key=ml.exec)", /attribute 'exec'/, ""], ["list(map(ml, ['x']))", /map\(\) is handed a callable/, ""],
        ["list(map(f, ['x']))", /not in dialect/, "\nf = ml.fetch"], ["df['c'].apply(f)", /not in dialect/, "\nf = ml.fetch"], ["f('x')", /not in dialect/, "\nf = ml.fetch"]]) {
        await asks(t, code, why, make + left);
        assert.strictEqual(await inside(code, make + left, "len(_sent)"), 0, `${code} sends nothing`);
    }
});
