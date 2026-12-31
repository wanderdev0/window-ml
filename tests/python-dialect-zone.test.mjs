// python-dialect-zone.test.mjs — a dtype text may name a zone as a fixed offset or an `Area/Name` text, with a further `/Name` only where the zone data has one; any other asks.
//
// The rule is python-dialect-zone.ts. These rows run cells on the shipped core, as python-dialect-buffer-args and
// python-read-csv-inside do, each in a fresh namespace. Self-SKIPS without the fork core in dist/pyodide. Genre: python.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript, LOADERS_INSTALL } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { ZONE_AREAS, ZONE_FOLDERS, ZONE_TEXT_MAX } from "../src/python/python-dialect-zone.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const WHEEL_DIR = path.resolve(import.meta.dirname, "../pyodide-wheels");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const MANIFEST = JSON.parse(FILES["manifest-pandas.json"]);
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const T = { timeout: 120000 };

let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    await py.runPythonAsync("import pandas as pd\nfrom PIL import Image\n" + LOADERS_INSTALL, { globals: py.globals.get("dict")() });
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    py.runPython(`
import os
os.makedirs("/files/attached/h1", exist_ok=True)
with open("/files/attached/h1/sales.csv", "w") as f:
    f.write("a,b\\n1,2\\n")
`);
}, { timeout: 240000 });

/** One cell in a fresh namespace: refused, an error, or its value. `host` is Python the harness runs in the namespace
 *  first, for a value a cell cannot make; `full` runs the cell outside the dialect. */
async function cell(code, { host = "", full = false } = {}) {
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    if (host) await py.runPythonAsync(host, { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", full ? null : { nodes: NODES }), { globals: ns });
    const refused = ns.get("_ml_not_in_dialect");
    if (refused) return { refused: String(refused) };
    const err = ns.get("_err");
    if (err) return { error: String(err) };
    return { value: String(ns.get("_json_result")) };
}

const PRE = `import pandas as pd\nimport numpy as np\ndf = pd.DataFrame({"a": [1, 2], "b": [1.5, 2.5]})\ns = df["a"]\n`;
const SRC = `"/files/attached/h1/sales.csv"`;
const py_ = (v) => JSON.stringify(v);

const ZONE = " takes a zone only as a fixed offset or an Area/Name text, like '+09:00' or 'Asia/Tokyo'";
const TEXT = " with a dtype text the dialect does not read";
const VALUE = " with a dtype value the dialect does not read";

/** Asserts the cell asks with exactly this ruled text, for this call and parameter. */
function asks(r, call, param, why, label) {
    const want = `not in dialect: ${call}(${param}=…)${why}`;
    assert.strictEqual((r.refused ?? "").replace(/ \(line \d+\)$/, ""), want, `${label}: ${JSON.stringify(r)}`);
}
const ran = (r, label) => assert.strictEqual(r.refused, undefined, `${label}: ${JSON.stringify(r)}`);

/** Each call that takes a dtype: [name in the refusal, parameter, the cell's last line for an argument expression]. */
const CALLS = [
    ["astype", "dtype", (x) => `df.astype(${x})`, "DataFrame.astype"],
    ["astype", "dtype", (x) => `s.astype(${x})`, "Series.astype"],
    ["astype", "dtype", (x) => `df.columns.astype(${x})`, "Index.astype"],
    ["DataFrame", "dtype", (x) => `pd.DataFrame(dtype=${x})`, "DataFrame(dtype=)"],
    ["select_dtypes", "include", (x) => `df.select_dtypes(include=${x})`, "select_dtypes include"],
    ["select_dtypes", "exclude", (x) => `df.select_dtypes(exclude=${x})`, "select_dtypes exclude"],
    ["pd.read_csv", "dtype", (x) => `pd.read_csv(${SRC}, dtype=${x})`, "read_csv"],
];

// --- the three refusal texts, for each call; none repeats the value it was given ---

const CASES = [
    ["a zone of another form", ZONE, py_("datetime64[ns, Qq9/Zz7]"), ""],
    ["another bracket text with a comma", TEXT, py_("Sparse[int64, Qq9]"), ""],
    ["a value that is not text and not a dtype", VALUE, "Qq9", `import collections\nQq9 = collections.defaultdict(str, {"a": "float64"})`],
];
for (const [call, param, line, id] of CALLS) {
    for (const [what, why, x, host] of CASES) {
        test(`${id} asks, ${what}`, T, async (t) => {
            if (skip) return t.skip(skip);
            const r = await cell(PRE + line(x), { host });
            asks(r, call, param, why, id);
            assert.doesNotMatch(r.refused, /Qq9|Zz7/);
        });
    }
}

// --- GENERATED: every admitted pandas parameter that carries a dtype or a zone is judged ---

/** `callable parameter position` for every listed pandas callable's parameter named for a dtype or a zone. */
const FOUND = [];
/** Listed callables whose signature cannot be read. */
const NO_SIGNATURE = [];

/** How a cell reaches each kind's method. */
const RECEIVER = { DataFrame: "df", Series: "s", Index: "df.columns", GroupBy: `df.groupby("a")`, str: `pd.Series(["x"]).str`, dt: `pd.Series(pd.DataFrame({"t": [1]})["t"].astype("datetime64[ns]")).dt` };

function walkSignatures() {
    const out = py.runPython(`
import inspect, json, pandas, restricted
man = json.loads(${py_(JSON.stringify({ functions: MANIFEST.functions, kinds: MANIFEST.kinds }))})
def get(o, dotted):
    for part in dotted.split("."):
        o = getattr(o, part, None)
    return o
items = [("pd." + n, get(pandas, n), False) for n in sorted(set(man["functions"]) | {"read_csv"})]
for kind, names in man["kinds"].items():
    cls = restricted._kind_class("pandas", kind)
    checked = restricted._ENTRY_CHECKED if kind in ("DataFrame", "Series", "GroupBy") else ()
    for c in (cls if isinstance(cls, tuple) else (cls,)):
        items += [(kind + "." + n, getattr(c, n, None), True) for n in sorted(set(names) | set(checked))]
rows, unreadable = {}, set()
for label, f, method in items:
    if f is None or not callable(f):
        continue
    try:
        ps = list(inspect.signature(f).parameters.values())
    except (TypeError, ValueError):
        unreadable.add(label)
        continue
    for i, p in enumerate(ps):
        n = p.name
        if "dtype" in n or "tz" in n or "timezone" in n or "tzinfo" in n or n in ("include", "exclude"):
            at = i - method if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD) else None
            rows[(label, n)] = at
json.dumps([sorted([l, n, a] for (l, n), a in rows.items()), sorted(unreadable)])
`);
    return JSON.parse(String(out));
}

const PINNED = [
    "DataFrame.astype dtype 0", "DataFrame.select_dtypes exclude 1", "DataFrame.select_dtypes include 0", "DataFrame.to_numpy dtype 0",
    "Index.astype dtype 0", "Index.to_numpy dtype 0", "Series.astype dtype 0", "Series.to_numpy dtype 0", "Series.to_string dtype -",
    "pd.DataFrame dtype 3", "pd.api.types.is_numeric_dtype arr_or_dtype 0", "pd.read_csv dtype -", "pd.read_csv dtype_backend -",
    "pd.read_html dtype_backend -", "pd.to_numeric dtype_backend 3",
];
const PINNED_NO_SIGNATURE = [];
/** Listed names a cell cannot reach as `pd.<name>`: the gate asks at the attribute. */
const UNREACHED = { "pd.api.types.is_numeric_dtype": "attribute 'types' of module", "pd.read_html": "attribute 'read_html' of module" };

test("GENERATED: each dtype or zone parameter of an admitted callable asks, by keyword and by position", { timeout: 300000 }, async (t) => {
    if (skip) return t.skip(skip);
    const [rows, unreadable] = walkSignatures();
    FOUND.push(...rows.map(([l, n, a]) => `${l} ${n} ${a ?? "-"}`));
    NO_SIGNATURE.push(...unreadable);
    const table = `found:\n${FOUND.join("\n")}\nno signature:\n${NO_SIGNATURE.join("\n")}`;
    console.log(table);
    const missed = [];
    for (const [label, param, at] of rows) {
        const [kind, name] = label.split(/\.(.*)/s);
        const zone = !/dtype|include|exclude/.test(param);
        const bad = py_(zone ? "Qq9/Zz7" : "datetime64[ns, Qq9/Zz7]");
        const head = kind === "pd" ? `pd.${name}(` : `${RECEIVER[kind]}.${name}(`;
        const source = label === "pd.read_csv" ? `${SRC}, ` : "";
        const forms = [`${head}${source}${param}=${bad})`];
        if (at !== null) forms.push(`${head}${"None, ".repeat(at)}${bad})`);
        for (const form of forms) {
            const r = await cell(PRE + form);
            if (!(r.refused ?? "").includes(UNREACHED[label] ?? ZONE)) missed.push(`${form} -> ${JSON.stringify(r)}`);
        }
        // The same function by its own name, where a cell can import it.
        if (kind === "pd") {
            const [, module, own] = `pandas.${name}`.match(/(.*)\.(.*)/);
            const form = `from ${module} import ${own}\n${own}(${source}${param}=${bad})`;
            const r = await cell(PRE + form);
            if (!r.refused) missed.push(`${form} -> ${JSON.stringify(r)}`);
        }
    }
    assert.deepStrictEqual(missed, [], table);
    assert.deepStrictEqual(FOUND, PINNED, table);
    assert.deepStrictEqual(NO_SIGNATURE, PINNED_NO_SIGNATURE, table);
});

// --- runs inside, with the value plain pandas gives ---

const SAME = [
    ...["float64", "int", "category", "datetime64[ns]", "datetime64[ns, UTC]", "datetime64[ns, +05:00]", "datetime64[us, UTC]",
        "datetime64[ns, US/Pacific]"].map((d) => `str(s.astype(${py_(d)}))`),
    `str(pd.DataFrame({"a": [1]}).astype({"a": "float64"}))`,
    `str(df.astype({"a": "float64", "b": "int"}))`,
    `str(pd.DataFrame({"x[a, b]": [1]}).astype({"x[a, b]": "float64"}))`,
    `import io\nstr(pd.read_csv(io.StringIO('"x[a, b]"\\n1\\n'), dtype={"x[a, b]": "float64"}))`,
    `str(df.select_dtypes(include=["float64", "int64"]))`,
    `str(df.select_dtypes(exclude=[float]))`,
    `str(s.astype(float))`, `str(s.astype(str))`, `str(s.astype(np.float64))`, `str(s.astype(object))`,
    `str(pd.DataFrame([1, 2], dtype="float64"))`,
    `str(pd.read_csv(${SRC}, dtype="float64"))`,
    `str(pd.read_csv(${SRC}, dtype={"a": str}))`,
];
for (const line of SAME) {
    test(`runs inside as plain pandas runs it: ${line.split("\n").at(-1)}`, T, async (t) => {
        if (skip) return t.skip(skip);
        const inside = await cell(PRE + line), full = await cell(PRE + line, { full: true });
        ran(inside, line);
        if (full.error) assert.ok(inside.error, JSON.stringify([inside, full]));
        else assert.deepStrictEqual(inside, full);
    });
}

test("a dict given to include= has its values judged too; a cell cannot read a column's or an array's .dtype", T, async (t) => {
    if (skip) return t.skip(skip);
    asks(await cell(PRE + `df.select_dtypes(include={"float64": 1})`), "select_dtypes", "include", VALUE, "a dict of ints");
    // to_string's dtype= is a flag; a value that is neither a flag nor a dtype is judged like any other.
    asks(await cell(PRE + `s.to_string(dtype=5)`), "to_string", "dtype", VALUE, "to_string");
    for (const code of [`s.dtype`, `df["b"].values.dtype`]) assert.ok((await cell(PRE + code)).refused, code);
});

test("interval[int64, right] is not asked about", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const d of ["interval[int64, right]", "Interval[float64, both]", "interval[datetime64[ns], left]"]) ran(await cell(PRE + `str(s.astype(${py_(d)}))`), d);
});

test("UTC and GMT run; EST and Japan ask", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const z of ["UTC", "GMT"]) ran(await cell(PRE + `str(s.astype("datetime64[ns, ${z}]"))`), z);
    for (const z of ["EST", "Japan"]) asks(await cell(PRE + `s.astype("datetime64[ns, ${z}]")`), "astype", "dtype", ZONE, z);
});

// --- every other form of a zone asks, wherever it sits ---

const LONG = "datetime64[ns, Europe/" + "a".repeat(60) + "]";
const ZONE_FORMS = ["datetime64[ns, Other/Name]", "M8[ns, Other/Name]", "datetime64[ns, ../../Europe/Paris]", "datetime64[ns, /Europe/Paris]",
    "datetime64[ns, Europe/Paris(x)]", "datetime64[ns,  Europe/Paris]", "datetime64[ns,Europe/Paris]", "datetime64[ns, Europe/Paris ]",
    "datetime64[ns, europe/paris]", "DATETIME64[ns, Europe/Paris]", "datetime64[ns, Europe/Paris]x", LONG,
    "datetime64[ns, Europe/Par\u0000is]", "datetime64[ns, Europe/P\u00e4ris]", "interval[datetime64[ns, Europe/Paris], right]",
    "interval[datetime64[ns, Other/Name]]", "Sparse[datetime64[ns, Other/Name]]", "Sparse[datetime64[ns, Europe/Paris], 0]",
    "timestamp[ns, tz=Other/Name][pyarrow]", "timestamp[ns, tz=Europe/Paris][pyarrow]"];
const TEXT_FORMS = ["timestamp[ns, Other/Name][pyarrow]", "Sparse[float64, 0]", "Sparse[int, Other/Name]", "decimal128(3, 2)[pyarrow]",
    "period[Other, Name]", "interval[int64, middle]"];

for (const [why, forms] of [[ZONE, ZONE_FORMS], [TEXT, TEXT_FORMS]]) {
    for (const form of forms) {
        test(`asks at every call: ${JSON.stringify(form)}`, T, async (t) => {
            if (skip) return t.skip(skip);
            for (const [call, param, line, id] of CALLS) {
                // A cell's source holds the escape, not the character.
                asks(await cell(PRE + line(py_(form))), call, param, why, id);
            }
        });
    }
}

const BAD = py_("datetime64[ns, Other/Name]");
const NESTED = [
    ["dict values", "astype", "dtype", `df.astype({"a": ${BAD}})`],
    ["a list", "select_dtypes", "include", `df.select_dtypes(include=["float64", ${BAD}])`],
    ["a tuple", "select_dtypes", "exclude", `df.select_dtypes(exclude=("float64", ${BAD}))`],
    ["a set", "select_dtypes", "include", `df.select_dtypes(include={${BAD}})`],
    ["a list in a dict", "astype", "dtype", `df.astype({"a": [("x", [${BAD}])]})`],
    ["a dict's key, include=", "select_dtypes", "include", `df.select_dtypes(include={${BAD}: "float64"})`],
    ["a dict's key, exclude=", "select_dtypes", "exclude", `df.select_dtypes(exclude={${BAD}: "float64"})`],
    ["a list that holds itself", "astype", "dtype", `x = [${BAD}]\nx.append(x)\ndf.astype(x)`],
    ["positional", "DataFrame", "dtype", `pd.DataFrame(None, None, None, ${BAD})`],
    ["spread keywords", "astype", "dtype", `k = {"dtype": ${BAD}}\ndf.astype(**k)`],
    ["spread arguments", "astype", "dtype", `k = [${BAD}]\ndf.astype(*k)`],
    ["inside apply", "astype", "dtype", `df.apply(lambda c: c.astype(${BAD}))`],
    ["inside pipe", "astype", "dtype", `df.pipe(lambda d: d.astype(${BAD}))`],
    ["inside map", "astype", "dtype", `s.map(lambda v: df.astype(${BAD}))`],
    ["handed to the cell's own function by pipe", "astype", "dtype", `df.pipe(lambda d, z: d.astype(z), ${BAD})`],
    ["a keyword pipe passes through", "pipe", "dtype", `df.pipe(lambda d, dtype: d, dtype=${BAD})`],
    ["a keyword apply passes through", "apply", "dtype", `df.apply(lambda c, dtype: c, dtype=${BAD})`],
];
for (const [label, call, param, code] of NESTED) {
    test(`asks: ${label}`, T, async (t) => {
        if (skip) return t.skip(skip);
        asks(await cell(PRE + code), call, param, ZONE, label);
    });
}

test("the unbound forms ask", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [`pd.DataFrame.astype(df, ${BAD})`, `pd.Series.astype(s, dtype=${BAD})`, `pd.DataFrame.select_dtypes(df, include=[${BAD}])`]) {
        assert.ok((await cell(PRE + code)).refused, code);
    }
});

test("a keyword tz= that only **kwargs takes is judged", T, async (t) => {
    if (skip) return t.skip(skip);
    asks(await cell(PRE + `df.apply(lambda c, tz: c, tz="Other/Name")`), "apply", "tz", ZONE, "apply");
    ran(await cell(PRE + `str(df.apply(lambda c, tz: c, tz="Europe/Paris"))`), "apply");
});

test("a list that holds itself, with nothing to ask about, ends", T, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(PRE + `x = ["float64"]\nx.append(x)\ndf.astype(x)`);
    ran(r, "itself");
    assert.ok(r.error, JSON.stringify(r));
});

test("a method named by a text is not a way to hand astype a dtype", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [`s.apply("astype", args=(${BAD},))`, `df.agg("astype", 0, ${BAD})`, `df.apply(func="astype", args=[${BAD}])`,
        `df.pipe(pd.DataFrame.astype, ${BAD})`]) {
        const r = await cell(PRE + code);
        assert.ok(r.refused, `${code}: ${JSON.stringify(r)}`);
    }
    // map takes no method name: the second argument is its na_action.
    assert.match((await cell(PRE + `s.map("astype", ${BAD})`)).error ?? "", /na_action must either be/);
});

/** What the check of `df.astype` says of the value the harness binds to `O` (or of the keywords in `K`), called as the
 *  gate calls it: "" when it says nothing. A cell that names such a value is asked before the call. */
function direct(host) {
    return String(py.runPython(`${host}
import restricted, pandas
_c = restricted._ml_zone_args("astype", [pandas.DataFrame.astype], True)
_said = ""
try:
    _c((O,) if "O" in dir() else (), K if "K" in dir() else {})
except restricted.NotInDialect as e:
    _said = str(e)
_said`, { globals: py.globals.get("dict")() }));
}
const said = (why) => (why ? `not in dialect: astype(dtype=…)${why}` : "");

test("a value only the harness can make: a str subclass asks, as a value and inside a cell", T, async (t) => {
    if (skip) return t.skip(skip);
    const host = `class Sub(str): pass\nV = Sub("float64")`;
    assert.strictEqual(direct(`${host}\nO = V`), said(VALUE));
    for (const [, , line, id] of CALLS) assert.ok((await cell(PRE + line("V"), { host })).refused, id);
});

test("a Series or an array of texts asks", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const x of [`pd.DataFrame({"a": ["float64", "int64"]}, index=["a", "b"])["a"]`, `np.array(["float64"])`]) {
        asks(await cell(PRE + `df.astype(${x})`), "astype", "dtype", VALUE, x);
    }
});

test("a keyword name that is a str subclass is judged by its plain text", T, async (t) => {
    if (skip) return t.skip(skip);
    const host = (v) => `class Name(str): pass\nK = {Name("dtype"): ${py_(v)}}`;
    assert.strictEqual(direct(host("datetime64[ns, Other/Name]")), said(ZONE));
    assert.strictEqual(direct(host("float64")), "");
});

// --- a dtype object: a stock zone passes, any other asks ---

/** Stock zones and one that is not, made by the harness. The ZoneInfo is read from bytes, so it needs no zone table. */
const ZONES = `
import datetime, io, struct, zoneinfo, dateutil.tz, pyarrow as pa, pandas as pd
_tzif = b"TZif" + b"\\0" * 16 + struct.pack(">6I", 0, 0, 0, 0, 1, 4) + struct.pack(">iBB", 32400, 0, 0) + b"JST\\0"
FIXED = datetime.timezone(datetime.timedelta(hours=9))
INFO = zoneinfo.ZoneInfo.from_file(io.BytesIO(_tzif), key="Asia/Tokyo")
ODD = dateutil.tz.tzoffset("Qq9", 32400)
`;
const CARRIERS = [
    ["DatetimeTZDtype", (z) => `pd.DatetimeTZDtype(tz=${z})`],
    ["an interval of one", (z) => `pd.IntervalDtype(pd.DatetimeTZDtype(tz=${z}), "right")`],
    ["a categorical whose categories have one", (z) => `pd.CategoricalDtype(pd.date_range("2020-01-01", periods=2, tz=${z}))`],
];
for (const [label, make] of CARRIERS) {
    test(`${label}: a stock zone passes, any other asks`, T, async (t) => {
        if (skip) return t.skip(skip);
        for (const z of ["FIXED", "INFO"]) {
            assert.strictEqual(direct(`${ZONES}O = ${make(z)}`), "", z);
            ran(await cell(PRE + "df.astype({'a': O})", { host: `${ZONES}O = ${make(z)}\ndel ODD` }), `${label} ${z}`);
        }
        assert.strictEqual(direct(`${ZONES}O = ${make("ODD")}`), said(ZONE));
        assert.ok((await cell(PRE + "df.astype({'a': O})", { host: `${ZONES}O = ${make("ODD")}` })).refused);
    });
}

test("a value for each parameter name that takes a zone: a stock zone passes, any other asks", T, (t) => {
    if (skip) return t.skip(skip);
    const zone = (name) => said(ZONE).replace("dtype=", `${name}=`);
    const rows = [
        [`class Sub(str): pass\nK = {"tz": Sub("Asia/Tokyo")}`, zone("tz")],
        ...["tz_localize", "from_tz", "tzinfo", "timezone"].map((n) => [`K = {"${n}": "Other/Name"}`, zone(n)]),
        [`${ZONES}\nK = {"tz": FIXED}`, ""],
        [`${ZONES}\nK = {"tz": INFO}`, ""],
        [`${ZONES}\nclass Own(zoneinfo.ZoneInfo): pass\nO = pd.DatetimeTZDtype(tz=Own.from_file(io.BytesIO(_tzif), key="Asia/Tokyo"))`, said(ZONE)],
        [`class Name(str):\n    def __contains__(self, o): return False\nK = {Name("dtype"): "datetime64[ns, Other/Name]"}`, said(ZONE)],
    ];
    for (const [host, want] of rows) assert.strictEqual(direct(host), want, host);
});
test("an ArrowDtype timestamp: a stock zone text passes the check, any other asks", T, async (t) => {
    if (skip) return t.skip(skip);
    const host = (z) => `${ZONES}O = pd.ArrowDtype(pa.timestamp("ns"${z ? `, tz=${py_(z)}` : ""}))`;
    for (const z of [null, "UTC", "+09:00", "Asia/Tokyo"]) assert.strictEqual(direct(host(z)), "", String(z));
    assert.strictEqual(direct(host("Other/Name")), said(ZONE));
});

test("a nested Arrow type asks", T, async (t) => {
    if (skip) return t.skip(skip);
    const stamp = `pa.timestamp("ns", tz="Other/Name")`;
    for (const of of [`pa.list_(${stamp})`, `pa.struct([("x", ${stamp})])`, `pa.map_(pa.string(), ${stamp})`, `pa.dictionary(pa.int32(), ${stamp})`,
        `pa.run_end_encoded(pa.int32(), ${stamp})`]) {
        assert.strictEqual(direct(`${ZONES}O = pd.ArrowDtype(${of})`), said(VALUE), of);
    }
});

test("pandas' dtypes that hold no zone pass; a SparseDtype is judged by its subtype; a class not listed asks", T, (t) => {
    if (skip) return t.skip(skip);
    for (const d of ["pd.StringDtype()", "pd.BooleanDtype()", `pd.PeriodDtype("D")`, "pd.Int64Dtype()", "pd.UInt8Dtype()",
        "pd.Float64Dtype()", `pd.SparseDtype("float64")`, `pd.SparseDtype("datetime64[ns]")`, "pd.CategoricalDtype()",
        `pd.CategoricalDtype(["x"])`, `pd.DataFrame({"c": ["x"]}).astype("category")["c"].dtype`, `pd.DataFrame({"c": [1.5]})["c"].values.dtype`]) {
        assert.strictEqual(direct(`import pandas as pd\nO = ${d}`), "", d);
    }
    assert.strictEqual(direct(`import pandas as pd\nO = pd.core.dtypes.dtypes.NumpyEADtype("float64")`), said(VALUE));
});

test("a flag of a parameter named after dtype is no dtype: it runs, and True as a zone asks", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const call of ['df["a"].to_string(dtype=False)', 'df["a"].to_string(dtype=True)', 'df["a"].map(str, convert_dtype=True)']) {
        const r = await cell(PRE + call);
        assert.ok(!r.refused, `${call}: ${JSON.stringify(r)}`);
    }
    assert.ok((await cell(PRE + 'pd.DataFrame({"a": [1]}).astype("int64", tz=True)')).refused);
    // Where the parameter is a dtype, the cell ends as plain pandas does.
    for (const call of ["df.astype(True)", "s.astype(False)", "s.to_numpy(dtype=True)", 'str(pd.DataFrame({"a": []}, dtype=True))', "df.select_dtypes(include=[True])"]) {
        const inside = await cell(PRE + call);
        ran(inside, call);
        const plain = await cell(PRE + call, { full: true });
        // The frames above the pandas call differ between the two runs; the error a person reads is its last line.
        const end = (r) => (r.error === undefined ? r : { error: r.error.trimEnd().split("\n").at(-1) });
        assert.deepStrictEqual(end(inside), end(plain), call);
    }
});

// --- text in CSV data is data ---

test("a zone text in the CSV being parsed is data: inside, and the same as plain pandas", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const value of ["datetime64[ns, Other/Name]", "2024-01-01 00:00 Other/Name", "2024-01-01 00:00 US/Pacific"]) {
        const code = `import io, pandas as pd\nt = pd.read_csv(io.StringIO(${py_(`t\n"${value}"\n`)}), parse_dates=["t"])\nstr(t["t"])`;
        const inside = await cell(code), full = await cell(code, { full: true });
        ran(inside, value);
        assert.deepStrictEqual(inside, full, value);
    }
});

// --- the zone function alone ---

const zone = (s) => py.runPython(`import restricted\nrestricted._ml_zone(_t)`, { globals: py.toPy({ _t: s }) });

test("the zone function: what it accepts and what it refuses", T, (t) => {
    if (skip) return t.skip(skip);
    const long = (n) => "Europe/" + "a".repeat(n - "Europe/".length);
    for (const s of ["UTC", "utc", "GMT", "+09:00", "-0330", "UTC+05:00", "Etc/GMT+5", "Etc/UTC", "America/Argentina/Buenos_Aires",
        "America/Port-au-Prince", long(ZONE_TEXT_MAX), ...[...ZONE_AREAS, ...ZONE_FOLDERS].map((a) => `${a}/Town`)]) {
        assert.strictEqual(zone(s), true, s);
    }
    for (const s of ["", "EST", "Japan", "Europe", "Europe/", "/Europe/Paris", "Europe//Paris", "Europe/../Paris", "Europe/Paris/a/b", "Europe/Paris/x",
        "America/New_York/x", "America/a/b", "America/Argentina/Salta/x", "Asia/Argentina/Salta",
        "europe/Paris", "Other/Name", " UTC", "UTC ", "UTC\n", "Europe/Paris\n", "Europe/Par\u0000is", "Europe/P\u00e4ris", "+9", "+09:00:00",
        "local", "Other/x/y", long(ZONE_TEXT_MAX + 1)]) {
        assert.strictEqual(zone(s), false, JSON.stringify(s));
    }
});

test("a zone text with a part that is no plain name asks, in each of the three positions", T, (t) => {
    if (skip) return t.skip(skip);
    const parts = ["America", "Argentina", "Salta"];
    assert.strictEqual(zone(parts.join("/")), true);
    for (const odd of ["", ".", "..", ".Salta", "~", "/Salta", "Salta/", "a\\b", "\\Salta", "Salta\u0000", "\u0000", "C:", "C:Salta", "file:", "file:Salta", " Salta", "Salta ", "Sal.ta", "%2e%2e"]) {
        for (let i = 0; i < 3; i++) {
            for (const n of [i + 1, 3]) {
                const text = parts.slice(0, n).map((p, k) => (k === i ? odd : p)).join("/");
                assert.strictEqual(zone(text), false, JSON.stringify(text));
            }
        }
    }
});

test("every Area/Name zone this Node knows, under a listed area, is accepted", T, (t) => {
    if (skip) return t.skip(skip);
    const names = Intl.supportedValuesOf("timeZone").filter((n) => n.includes("/") && ZONE_AREAS.includes(n.split("/")[0]));
    assert.ok(names.length > 300, String(names.length));
    assert.deepStrictEqual(names.filter((n) => !zone(n)), []);
});

test("ZONE_AREAS and ZONE_FOLDERS are the zone data's directories", T, (t) => {
    if (skip) return t.skip(skip);
    const wheel = fs.existsSync(WHEEL_DIR) ? fs.readdirSync(WHEEL_DIR).find((f) => /^tzdata-.*\.whl$/.test(f)) : null;
    if (!wheel) return t.skip("no tzdata wheel in pyodide-wheels: the zone data is not shipped here yet");
    py.FS.writeFile("/tmp/tzdata.whl", fs.readFileSync(path.join(WHEEL_DIR, wheel)));
    const dirs = py.runPython(`
import json, zipfile
_dirs, _deeper = set(), set()
for _n in zipfile.ZipFile("/tmp/tzdata.whl").namelist():
    _p = _n.split("/")
    if len(_p) > 3 and _p[:2] == ["tzdata", "zoneinfo"] and not _p[-1].endswith((".py", ".pyc")):
        _dirs.add(_p[2])
        if len(_p) > 4:
            _deeper.add("/".join(_p[2:-1]))
json.dumps([sorted(_dirs), sorted(_deeper)])
`);
    assert.deepStrictEqual(JSON.parse(String(dirs)), [[...ZONE_AREAS].sort(), [...ZONE_FOLDERS].sort()]);
});
