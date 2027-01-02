// python-dialect-timestamp.test.mjs — pd.Timestamp and pd.Timedelta inside the dialect: what runs prints what plain Python prints, and what is left out asks.
//
// The names, bounds and wrappers are src/python/python-dialect-timestamp.ts. Plain results are taken in the same
// interpreter BEFORE dialectSetup, with untouched classes. Self-SKIPS without the fork core in dist/pyodide, as
// python-dialect-inside.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { DIALECT_TIME_ATTRIBUTES, DIALECT_TIME_METHODS, DIALECT_TIME_OPERATORS } from "../src/python/python-dialect-timestamp.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null, host = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

const GOAL = (pt) => `import pandas as pd
now = pd.Timestamp("2026-12-27T10:09:53Z")
pt = "${pt}"
start = pd.Timestamp("2026-12-21 11:00", tz=pt)
end = pd.Timestamp("2027-01-03 16:00", tz=pt)
reset_deadline = pd.Timestamp("2026-12-24 23:59", tz=pt)
print("now PT:", now.tz_convert(pt))
print("offer active:", start <= now <= end)
print("elapsed:", now-start, " left:", end-now)
print("reset deadline passed:", now > reset_deadline, " by", now-reset_deadline)`;

// The values the rows share, built by name in Python.
const VALUES = `import pandas as pd
a = pd.Timestamp("2026-12-27T10:09:53Z")
b = pd.Timestamp("2026-12-24 23:59:30.123456789", tz="+05:30")
n = pd.Timestamp("2026-12-27 10:09:53.000000001")
nat = pd.Timestamp(pd.NaT)
d = pd.Timedelta("5 days 23:09:53")
u = pd.Timedelta(-90061000000007, unit="ns")
`;

/** Every listed method with arguments that run, keyed like DIALECT_TIME_METHODS. */
const CALLS = {
    Timestamp: {
        weekday: ["a.weekday()"], isoweekday: ["a.isoweekday()"], toordinal: ["a.toordinal()"], timestamp: ["b.timestamp()"],
        to_julian_date: ["a.to_julian_date()"], date: ["a.date() == b.date()", "a.date() < b.date()"], time: ["a.time() == b.time()"],
        day_name: ["a.day_name()"], month_name: ["a.month_name()"], normalize: ["b.normalize()"],
        tzname: ["a.tzname()", "n.tzname()"], utcoffset: ["b.utcoffset() == d", "n.utcoffset()"], dst: ["a.dst()"],
        isoformat: ["a.isoformat()", "a.isoformat(' ', 'seconds')", "b.isoformat(sep='_', timespec='nanoseconds')"],
        strftime: ["a.strftime('%Y-%m-%d %H:%M:%S %z %Z')", "b.strftime(format='%c')"],
        round: ["b.round('1h')", "b.round(freq='15min', ambiguous=True, nonexistent='NaT')"],
        floor: ["b.floor('D')"], ceil: ["b.ceil('s')"],
        replace: ["b.replace(year=2030, month=2, day=1, hour=0, minute=0, second=0, microsecond=1, nanosecond=2, fold=0)"],
        tz_convert: ["a.tz_convert('-08:00')", "a.tz_convert(None)", "a.tz_convert(tz='UTC')"],
        tz_localize: ["n.tz_localize('+01:00')", "a.tz_localize(None)", "n.tz_localize('UTC', ambiguous='raise', nonexistent=d)"],
        as_unit: ["a.as_unit('ms')", "b.as_unit(unit='s', round_ok=True)"],
    },
    Timedelta: {
        total_seconds: ["u.total_seconds()"], isoformat: ["u.isoformat()"],
        round: ["u.round('1h')"], floor: ["u.floor(freq='min')"], ceil: ["u.ceil('s')"],
        as_unit: ["u.as_unit('ms', True)"],
    },
};
const ATTRIBUTE_ROWS = Object.entries(DIALECT_TIME_ATTRIBUTES).flatMap(([cls, names]) => names.map((n) => `${cls === "Timestamp" ? "b" : "u"}.${n}`));
const OPERATOR_ROWS = [
    "a == b", "a != b", "a < b", "a <= b", "a > b", "a >= b", "b <= a <= a", "a - b", "b - a", "a + d", "d + a", "a - d",
    "d + u", "d - u", "-d", "abs(u)", "d * 2", "2 * d", "d * 1.5", "d / 2", "d / u", "d // u", "d % u", "divmod(d, u)",
    "d == u", "d < u", "a == nat", "a - nat", "a - pd.NaT", "d * float('nan')", "sorted([b, a])",
    "min(a, b)", "max(d, u)", "a in [b, a]", "{a: 1, b: 2}[a]", "len({a, b, a})", "d == None", "a != 1", "a == 1", "d * 1e300", "pd.Timedelta(10**9, 'd')", "type(a - b)", "type(a + d)", "type(d / u)", "type(d // u)", "type(a.date())",
];
const TEXT_ROWS = [
    ...["a", "b", "n", "nat", "d", "u"].flatMap((v) => [`str(${v})`, `repr(${v})`, `f'{${v}}'`, `f'{${v}!r}'`, `[${v}]`, `(${v}, 1)`, `{'k': ${v}}`]),
    ...["a", "b"].flatMap((v) => ["%Y-%m-%d", "%H:%M:%S.%f", "%z|%Z", "%c"].flatMap((s) => [`f'{${v}:${s}}'`, `format(${v}, '${s}')`])),
    "f'{nat:}'", "f'{d:}'", "format(d, '')",
];
/** Every operator over the values below, both ways round and called on the class: run before the setup and after it. */
const MATRIX = `
def operands():
    import datetime as dt, decimal
    import numpy as np, pandas as pd
    T, D = pd.Timestamp, pd.Timedelta
    t = T("2026-12-27T10:09:53")
    return {
        "ts": t, "tsu": T("2026-12-27T10:09:53Z"), "nat_": pd.NaT, "d": D("1d 2h"), "neg": D(-5, unit="ns"),
        "datetime": dt.datetime(2026, 1, 1), "aware": dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc), "date": dt.date(2026, 1, 1),
        "timedelta": dt.timedelta(1), "M8": np.datetime64("2026-01-01T00:00:00"), "m8": np.timedelta64(1, "h"),
        "int": 3, "float": 1.5, "bool": True, "none": None, "str": "1d", "longstr": "x" * 65, "npint": np.int64(3),
        "npfloat": np.float64(1.5), "Decimal": decimal.Decimal("2"), "list": [1], "tuple": (1,), "dict": {},
        "object": object, "frame": pd.DataFrame({"c": [t]}),
        "ints": np.arange(3), "m8s": np.array([1, 2], "m8[s]"), "M8s": np.array([1, 2], "M8[s]"),
        "objs": np.array([t, D("1d"), 1, None], dtype=object), "sdt": pd.Series([t, pd.NaT]), "std": pd.Series([D("1d")]),
        "sobj": pd.Series([t, D("1d"), "x"], dtype=object), "idx": pd.DatetimeIndex([t]), "tdx": pd.TimedeltaIndex(["1d"]),
    }
def subclasses():
    import pandas as pd
    class ST(pd.Timestamp): pass
    class SD(pd.Timedelta): pass
    return {"ST": ST(2026, 1, 1), "SD": SD(days=1)}
def matrix():
    import operator
    ops = {n: getattr(operator, n) for n in ("eq", "ne", "lt", "le", "gt", "ge", "add", "sub", "mul", "truediv", "floordiv", "mod")}
    ops["divmod"] = divmod
    values, out = {**operands(), **subclasses()}, {}
    def note(key, f, *args):
        try:
            v = f(*args)
            out[key] = "NotImplemented" if v is NotImplemented else "ok " + type(v).__name__ + " " + repr(v)
        except Exception as e:
            out[key] = "raise " + type(e).__name__ + " " + str(e)
    for l in ("ts", "tsu", "nat_", "d", "neg", "ST", "SD"):
        for r, y in values.items():
            for name, op in ops.items():
                note(l + " " + name + " " + r, op, values[l], y)
                note(r + " " + name + " " + l, op, y, values[l])
                for dunder in ("__" + name + "__", "__r" + name + "__"):
                    f = getattr(type(values[l]), dunder, None)
                    if f is not None:
                        note(l + "." + dunder + "(" + r + ")", f, values[l], y)
    return out
def internal():
    import pandas as pd
    a, b = pd.Timestamp("2026-12-27"), pd.Timestamp("2026-01-01")
    s = pd.Series([a, b, a], dtype=object)
    f = pd.DataFrame({"k": s, "v": [1, 2, 3]})
    def attempt(f):
        try:
            return f()
        except TypeError as e:
            return str(e)
    return repr((sorted(s), s.sort_values().tolist(), s.max(), attempt(lambda: (s - b).tolist()), attempt(lambda: (b - s).tolist()), (s == a).tolist(), s.value_counts().to_dict(),
                 f.groupby("k").sum().to_dict(), f.sort_values("k").v.tolist(), pd.Index([a, b], dtype=object).sort_values().tolist()))
`;

/** The host-side helpers of the rows that run a cell with values placed in its namespace. */
const HELPERS = `
import json, numpy as np, pandas as pd, restricted, _restricted
NODES = frozenset(${JSON.stringify(NODES)})
values, sub = operands(), subclasses()
TS_SIGNS = [("eq", "=="), ("ne", "!="), ("lt", "<"), ("le", "<="), ("gt", ">"), ("ge", ">="), ("add", "+"), ("sub", "-")]
TD_SIGNS = TS_SIGNS + [("mul", "*"), ("truediv", "/"), ("floordiv", "//"), ("mod", "%")]
def outcome(code, names, budget=10 ** 6):
    try:
        restricted.run_cell(code, dict(names), NODES, budget=budget)
    except restricted.NotInDialect as e:
        return "steps" if "step" in str(e) else "asks: " + str(e)
    except Exception as e:
        return "error " + type(e).__name__
    return "ran"
def steps(code, names):
    assert outcome(code, names) == "ran"
    return _restricted.steps()
def sized(kind, n):
    x = values[kind]
    if isinstance(x, np.ndarray):
        return np.resize(x[:1], n)
    return pd.Series(np.resize(x.values[:1], n), dtype=x.dtype) if isinstance(x, pd.Series) else x[:1].repeat(n)
def judged(sign, left, right):
    got = outcome("x " + sign + " y", {"x": left, "y": right})
    if "an operator of pd.Timestamp or pd.Timedelta is handed" in got:
        return "wrapper"
    return got.split(":")[0]
def originals(back):
    restricted._ml_time_switch(not back)
`;
function withRestricted() {
    py.runPython(MATRIX, { globals: host });
    py.runPython(HELPERS + "originals(False)", { globals: host });
    py.runPython("a, b, n, nat, d, u = (ns[k] for k in ('a', 'b', 'n', 'nat', 'd', 'u'))", { globals: host });
    return host;
}

const PLAIN = {};

/** `expr` under plain Python, as text: its repr, or the exception it raises. */
const PLAIN_OF = `def plain_of(src):
    try:
        return "ok " + repr(eval(src, ns))
    except Exception as e:
        return "raise " + type(e).__name__ + ": " + str(e)`;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    host = py.globals.get("dict")();
    py.runPython(`ns = {}\nexec(${JSON.stringify(VALUES)}, ns)\n${PLAIN_OF}\n${MATRIX}\nbefore_matrix = matrix()\nbefore_internal = internal()`, { globals: host });
    for (const e of [...ATTRIBUTE_ROWS, ...Object.values(CALLS).flatMap((m) => Object.values(m).flat()), ...OPERATOR_ROWS, ...TEXT_ROWS]) {
        PLAIN[e] = py.runPython(`plain_of(${JSON.stringify(e)})`, { globals: host });
    }
    for (const pt of ["UTC", "US/Pacific"]) PLAIN[GOAL(pt)] = py.runPython(`import io, contextlib\nout = io.StringIO()\nwith contextlib.redirect_stdout(out):\n    exec(${JSON.stringify(GOAL(pt))}, {})\nout.getvalue()`, { globals: host });
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

const read = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
/** A fresh namespace holding the shared values, built by an approved cell. */
async function fresh(full = VALUES) {
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    if (full) {
        await py.runPythonAsync(wrapUserScript(full, "run"), { globals: ns });
        assert.strictEqual(read(ns, "_err"), "", "the approved cell itself runs");
    }
    return ns;
}
/** One cell run inside the dialect in `ns` (through the name check, as the product does). */
async function cell(ns, code, inside = true) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result", "_stdout"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: NODES } : null), { globals: ns });
    return { refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), out: read(ns, "_stdout") };
}
/** `repr` of `expr` run inside equals plain Python's, raise for raise. Values are built inside, in the same cell. */
async function same(t, exprs) {
    if (skip) return t.skip(skip);
    const ns = await fresh("");
    for (const e of exprs) {
        const r = await cell(ns, `${VALUES}print(repr(${e}))`);
        assert.strictEqual(r.refused, "", `${e} asks`);
        if (PLAIN[e].startsWith("ok ")) {
            assert.strictEqual(r.error, "", e);
            assert.strictEqual(r.out, PLAIN[e].slice(3) + "\n", e);
        } else {
            assert.ok(r.error.includes(PLAIN[e].slice(6).split(":")[0]), `${e}: ${r.error} against ${PLAIN[e]}`);
        }
    }
}
async function asks(t, exprs, why, full) {
    if (skip) return t.skip(skip);
    const ns = await fresh(full ?? "");
    for (const e of exprs) {
        const r = await cell(ns, full === undefined ? VALUES + e : e);
        assert.match(r.refused, why, `${e}: ${JSON.stringify(r)}`);
    }
}

// --- the goal cell ---

test("the goal cell runs inside and prints what plain Python prints", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(await fresh(""), GOAL("UTC"));
    assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", PLAIN[GOAL("UTC")]]);
});
test("the goal cell with US/Pacific runs inside and prints what plain Python prints", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(await fresh(""), GOAL("US/Pacific"));
    assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", PLAIN[GOAL("US/Pacific")]]);
    assert.match(r.out, /^now PT: 2026-12-27 02:09:53-08:00$/m);
});
test("in a worker no approved cell ran in, no zone text makes an inside cell open a file outside the library folder, or reach the network; a cell that raised opens only what formatting its error opens", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const opened = [], fetched = [];
    const open = py.FS.open, fetch = globalThis.fetch;
    py.FS.open = function (p, ...rest) { opened.push(typeof p === "string" ? p : py.FS.getPath(p)); return open.call(this, p, ...rest); };
    globalThis.fetch = (...a) => { fetched.push(String(a[0])); return Promise.reject(new Error("no network")); };
    try {
        // The library is its folder and the archive every import looks for first.
        const outside = () => opened.splice(0).filter((p) => !p.startsWith("/lib/python3.14/") && p !== "/lib/python314.zip");
        // The recorder sees an open: an approved cell's own.
        const ns = await fresh("");
        await cell(ns, "open('/tmp/seen', 'w').close()", false);
        assert.deepStrictEqual(outside(), ["/tmp/seen"]);
        const zones = ["UTC", "US/Pacific", "Europe/Berlin", "America/Indiana/Knox", "+05:30", "Area/Nowhere", "tmp/seen", "/tmp/seen", "../tmp/seen", "dateutil//tmp/seen", "pytz/UTC", "EST"];
        for (const z of zones) for (const code of [`pd.Timestamp("2026-12-24 23:59", tz=${JSON.stringify(z)})`, `pd.Timestamp("2026-12-24T23:59Z").tz_convert(${JSON.stringify(z)})`]) {
            const r = await cell(await fresh(""), `import pandas as pd\nprint(${code})`);
            // Formatting any error, of a zone or not, makes `traceback` look in the working directory for its source.
            const formatting = r.error ? ["/home/pyodide", "/home/pyodide/<unknown>"] : [];
            assert.deepStrictEqual(outside().filter((p) => !formatting.includes(p)), [], code);
        }
        assert.deepStrictEqual(fetched, []);
    } finally { py.FS.open = open; globalThis.fetch = fetch; }
});

// --- every admitted name ---

test("every listed attribute reads as plain Python's", { timeout: 120000 }, async (t) => same(t, ATTRIBUTE_ROWS));
for (const [cls, methods] of Object.entries(CALLS)) {
    test(`every listed ${cls} method has a row and runs as plain Python's`, { timeout: 120000 }, async (t) => {
        assert.deepStrictEqual(Object.keys(methods).sort(), Object.keys(DIALECT_TIME_METHODS[cls]).sort());
        await same(t, Object.values(methods).flat());
    });
}

// --- operators ---

test("operators between the admitted values give plain Python's results", { timeout: 120000 }, async (t) => same(t, OPERATOR_ROWS));

// --- text forms ---

test("str, repr, f-strings, format() and containers give plain Python's text", { timeout: 120000 }, async (t) => same(t, TEXT_ROWS));
test("print of the values in an approved cell gives plain Python's text", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const code = `${VALUES}print(a, b, n, nat, d, u)\nprint(f'{a:%Y}', format(b, '%c'), repr(u))`;
    const r = await cell(await fresh(""), code, false);
    const want = py.runPython(`import io, contextlib\nout = io.StringIO()\nwith contextlib.redirect_stdout(out):\n    exec(${JSON.stringify(code)}, {})\nout.getvalue()`, { globals: host });
    assert.deepStrictEqual([r.error, r.out], ["", want]);
});

// --- the wrappers against the untouched classes ---
test("outside a judged run every operator gives the untouched class's result, exception and NotImplemented", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    withRestricted();
    py.runPython(`originals(False)\nafter_matrix = matrix()`, { globals: host });
    const out = py.runPython(`repr((len(before_matrix), sorted((k, before_matrix[k], after_matrix.get(k)) for k in before_matrix if before_matrix[k] != after_matrix.get(k))[:10]))`, { globals: host });
    const size = py.runPython("len(before_matrix)", { globals: host });
    assert.ok(size > 5000, `the matrix is ${size} rows`);
    assert.strictEqual(out, `(${size}, [])`);
});
test("pandas' own use of the operators is unchanged in an approved cell: a sort, a group-by and arithmetic on an object column", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const want = py.runPython("before_internal", { globals: host });
    const r = await cell(await fresh(""), `${MATRIX}\nprint(internal())`, false);
    assert.deepStrictEqual([r.error, r.out], ["", want + "\n"]);
});
test("a cell outside the dialect runs with the classes' own functions, an inside cell with ours, and a switch cut short is finished by the next cell", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    withRestricted();
    // Which function each replaced name of each class resolves to: "own", "ours" or anything else.
    py.runPython(`import inspect\ndef on_class():
    return sorted({"own" if inspect.getattr_static(c, k) is o else "ours" if inspect.getattr_static(c, k) is w else "other" for (c, k), (o, w) in restricted._ml_time_originals.items()})`, { globals: host });
    const on = () => String(py.runPython("repr(on_class())", { globals: host }));
    const ns = await fresh("");
    assert.deepStrictEqual((await cell(ns, "1")).refused, "");
    assert.strictEqual(on(), "['ours']");
    assert.strictEqual((await cell(ns, "1", false)).error, "");
    assert.strictEqual(on(), "['own']");
    await cell(ns, "1");
    assert.strictEqual(on(), "['ours']");
    // As a Stop between the two classes leaves it, in either direction, finished by either kind of cell.
    const cut = (from) => py.runPython(`restricted._ml_time_switch(${from})
for (c, k), (o, w) in restricted._ml_time_originals.items():
    if c is pd.Timestamp: setattr(c, k, ${from === "True" ? "o" : "w"})`, { globals: host });
    for (const from of ["True", "False"]) for (const inside of [true, false]) {
        cut(from);
        assert.strictEqual(on(), "['ours', 'own']");
        const r = await cell(ns, "1", inside);
        assert.deepStrictEqual([r.refused, r.error], ["", ""]);
        assert.strictEqual(on(), inside ? "['ours']" : "['own']");
    }
});
test("each function the setup covers: one an approved cell put on the class stays there, and a later cell asks until the class's own is back", { timeout: 180000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await fresh("");
    // Every name, from the setup's own record.
    const names = JSON.parse(py.runPython(`import json\njson.dumps([[c.__name__, k] for c, k in restricted._ml_time_originals])`, { globals: withRestricted() }));
    assert.deepStrictEqual(names.map(([c, k]) => `${c}.${k}`).sort(), Object.entries(DIALECT_TIME_OPERATORS)
        .flatMap(([c, ops]) => ["__str__", "__repr__", "__hash__", "__format__", ...ops].map((k) => `${c}.${k}`)).sort());
    for (const [cls, name] of names) {
        const full = async (code) => { const r = await cell(ns, `import pandas as pd\n${code}`, false); assert.strictEqual(r.error, "", code); return r.out; };
        await full(`had = "${name}" in vars(pd.${cls})\nkept = vars(pd.${cls}).get("${name}")\ndef mine(*a): return 7\npd.${cls}.${name} = mine`);
        for (let i = 0; i < 2; i++) assert.match((await cell(ns, "1")).refused, /an earlier cell replaced a function of pd\.Timestamp or pd\.Timedelta/, `${cls}.${name}`);
        assert.strictEqual(await full(`print(vars(pd.${cls})["${name}"] is mine)`), "True\n");
        await full(`if had: pd.${cls}.${name} = kept\nelse: del pd.${cls}.${name}\ndel mine, kept, had`);
        assert.strictEqual((await cell(ns, "1")).refused, "", `${cls}.${name} is back`);
    }
});
test("an approved cell that changes where zone files are read from: a later cell asks, and opens nothing, until the recorded list is back; a plain reset_tzpath() asks too", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    withRestricted();
    const ns = await fresh("");
    // The list is put back by object, since reset_tzpath() with no argument makes an equal new one, which asks too.
    py.runPython("import zoneinfo._tzpath as _tz\n_tz_was = _tz.TZPATH", { globals: host });
    const opened = [], open = py.FS.open;
    py.FS.open = function (p, ...rest) { opened.push(typeof p === "string" ? p : py.FS.getPath(p)); return open.call(this, p, ...rest); };
    try {
        for (const to of ["['/home/pyodide/tzdir']", "['/files']", "[]", ""]) {
            assert.strictEqual((await cell(ns, `import zoneinfo\nzoneinfo.reset_tzpath(${to})`, false)).error, "");
            opened.length = 0;
            for (const code of [`import pandas as pd\npd.Timestamp("2026-12-24", tz="Europe/Seen")`, "1"]) {
                assert.match((await cell(ns, code)).refused, /an earlier cell changed where zone files are read from/, to);
            }
            assert.deepStrictEqual(opened.filter((p) => !p.startsWith("/lib/")), [], to);
        }
    } finally {
        py.FS.open = open;
        py.runPython("_tz.TZPATH = _tz_was", { globals: host });
    }
    assert.strictEqual((await cell(ns, "1")).refused, "");
});
test("hashes equal the untouched classes' and a datetime's, so dicts and sets mix the two", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    assert.strictEqual(py.runPython(`(lambda: (
        all(restricted._ml_time_originals[type(x), "__hash__"][0](x) == hash(x) for x in (a, b, n, d, u)),
        hash(a) == hash(a.to_pydatetime()), hash(d) == hash(d.to_pytimedelta()),
        {a: 1}[a.to_pydatetime()], {a.to_pydatetime(): 2}[a], {d.to_pytimedelta(): 3}[d], len({a, a.to_pydatetime()}),
    ))() .__repr__()`, { globals: withRestricted() }), "(True, True, True, 1, 2, 3, 1)");
    const r = await cell(await fresh(`${VALUES}w = a.tz_localize(None)\nx = w.to_pydatetime()`), "print({w: 1}[x], len({w, x}))");
    assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", "1 1\n"]);
});
test("the values pickle and come back equal in an approved cell", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(await fresh(""), `${VALUES}import pickle\nprint(all(type(y) is type(x) and repr(y) == repr(x) for x in (a, b, n, nat, d, u) for y in [pickle.loads(pickle.dumps(x))]))`, false);
    assert.deepStrictEqual([r.error, r.out], ["", "True\n"]);
});
test("a subclass runs the wrappers under the gate; Timestamp's own constructor makes no subclass instance", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    assert.strictEqual(py.runPython(`repr([type(sub["ST"]).__name__, type(sub["SD"]).__name__] + [outcome(c, {"x": sub["SD"]}).split(":")[0] for c in ("str(x)", "f'{x}'", "{x: 1}")])`, { globals: withRestricted() }), "['Timestamp', 'SD', 'asks', 'asks', 'asks']");
});
test("with the originals put back, str() asks: when this fails the core no longer needs those replacements", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const g = withRestricted();
    assert.strictEqual(py.runPython(`originals(True)
try:
    got = [outcome("str(x)", {"x": x}).split(":")[0] for x in (d,)]
finally:
    originals(False)
repr((got, outcome("str(x)", {"x": d})))`, { globals: g }), "(['asks'], 'ran')");
});
test("with the originals put back, an array operand is neither tested nor charged: when this fails the operator wrappers can go", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    assert.strictEqual(py.runPython(`originals(True)
try:
    got = outcome("x * y", {"x": d, "y": np.arange(100000)}, 2000)
finally:
    originals(False)
repr((got, outcome("x * y", {"x": d, "y": np.arange(100000)}, 2000)))`, { globals: withRestricted() }), "('ran', 'steps')");
});

// --- what an operator is handed, inside ---

const LEFT = {"int": ["error TypeError", "ran"], "float": ["error TypeError", "ran"], "bool": ["error TypeError", "ran"], "none": ["error TypeError", "ran"], "str": ["error TypeError", "ran"], "ts": ["error TypeError", "ran"], "tsu": ["error TypeError", "ran"], "d": ["error TypeError", "ran"], "datetime": ["error TypeError", "ran"], "date": ["error TypeError", "ran"], "timedelta": ["error TypeError", "ran"], "m8": ["asks"], "M8": ["asks"], "nat_": ["ran"], "Decimal": ["asks", "wrapper"], "npint": ["asks"], "npfloat": ["asks"], "list": ["wrapper"], "tuple": ["wrapper"], "dict": ["wrapper"], "frame": ["error TypeError", "ran"], "object": ["wrapper"], "longstr": ["wrapper"], "ints": ["asks"], "m8s": ["asks"], "M8s": ["asks"], "objs": ["asks"], "sdt": ["error TypeError", "ran"], "std": ["error TypeError", "ran"], "sobj": ["error TypeError", "ran"], "idx": ["asks"], "tdx": ["asks"]};
const ADMITTED = ["int", "float", "bool", "none", "str", "ts", "tsu", "d", "datetime", "date", "timedelta", "m8", "M8", "nat_"];
const OTHER = ["Decimal", "npint", "npfloat", "list", "tuple", "dict", "frame", "object", "longstr"];
const BY_LENGTH = ["ints", "m8s", "M8s", "objs", "sdt", "std", "sobj", "idx", "tdx"];
const OPERAND_ASKS = "an operator of pd.Timestamp or pd.Timedelta is handed";
/** For each class on the left of each of its operators: an admitted value runs or raises what Python raises, an array or
 *  a column runs within the budget, and anything else asks at the wrapper. */
test("on the right of an admitted class's operator, only an admitted type, an array or a column passes", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    const got = JSON.parse(py.runPython(`import json
json.dumps([[cls, op, k, outcome("x " + sign + " y", {"x": {"Timestamp": a, "Timedelta": d}[cls], "y": values[k]})]
    for cls, ops in {"Timestamp": TS_SIGNS, "Timedelta": TD_SIGNS}.items() for op, sign in ops for k in ${JSON.stringify([...ADMITTED, ...OTHER, ...BY_LENGTH])}])`, { globals: withRestricted() }));
    for (const [cls, op, k, res] of got) {
        const row = `${cls} ${op} ${k}: ${res}`;
        if (OTHER.includes(k)) assert.ok(res.startsWith("asks:") && res.includes(OPERAND_ASKS), row);
        else assert.ok(!res.includes(OPERAND_ASKS) && res !== "steps", row);
    }
});
test("an array or a column operand is charged by its length: it runs at 100 steps over what it needs and asks at 100 under", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    const got = JSON.parse(py.runPython(`import json
rows = []
for cls, x in (("Timestamp", a), ("Timedelta", d)):
    for k in ${JSON.stringify(BY_LENGTH)}:
        for sign in ("==", "-", "+"):
            one, many = sized(k, 1), sized(k, 5000)
            if outcome("x " + sign + " y", {"x": x, "y": many}) != "ran":
                continue
            outcome("x " + sign + " y", {"x": x, "y": one})
            # the count of one pair differs by a few steps from run to run: the two budgets below are 100 either side of it
            few = steps("x " + sign + " y", {"x": x, "y": one}); need = steps("x " + sign + " y", {"x": x, "y": many})
            rows.append([cls, sign, k, need - few >= 4900, need, few, outcome("x " + sign + " y", {"x": x, "y": many}, need + 100), outcome("x " + sign + " y", {"x": x, "y": many}, need - 100)])
json.dumps(rows)`, { globals: withRestricted() }));
    assert.deepStrictEqual(got.filter((r) => !(r[3] && r[6] === "ran" && r[7] === "steps")), []);
    // An Index on the right is charged, and then asks in its own comparison or arithmetic.
    for (const k of BY_LENGTH.filter((k) => k !== "idx" && k !== "tdx")) assert.ok(got.some((r) => r[2] === k), `no row ran for ${k}`);
    const index = JSON.parse(py.runPython(`import json
json.dumps([[outcome("x " + sign + " y", {"x": x, "y": sized(k, 5000)}, 100), outcome("x " + sign + " y", {"x": x, "y": sized(k, 5000)})]
    for x in (a, d) for k in ("idx", "tdx") for sign in ("==", "-", "+")])`, { globals: withRestricted() }));
    for (const [short, full] of index) assert.deepStrictEqual([short, full.startsWith("asks:"), full.includes(OPERAND_ASKS)], ["steps", true, false], full);
});
/** The admitted types on the LEFT of an operator of ours on the right: which code is tried first, and so what judges the
 *  pair. Python tries the left operand's operator first; only when that hands back NotImplemented is ours asked. */
test("with our class on the right, each other type's pair is either judged by our wrapper or by the type on the left", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    const got = JSON.parse(py.runPython(`import json
json.dumps({k: sorted({judged(sign, values[k], x) for x in (a, d) for _, sign in TS_SIGNS}) for k in ${JSON.stringify([...ADMITTED, ...OTHER, ...BY_LENGTH])}})`, { globals: withRestricted() }));
    assert.deepStrictEqual(got, LEFT);
});
test("an object column holding Timestamps compares inside, and a subtraction raises what plain pandas raises", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const make = `${VALUES}s = pd.DataFrame({"c": [a, a]}, dtype=object)["c"]\n`;
    const r = await cell(await fresh(""), `${make}print((s == a).tolist(), s.max() == a)`);
    assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", "[True, True] True\n"]);
    const sub = await cell(await fresh(""), `${make}s - a`);
    assert.strictEqual(sub.refused, "");
    assert.match(sub.error, /TypeError: unsupported operand/);
});

// --- what is left out asks ---

const LEFT_OUT = {
    a: ["asm8", "to_datetime64()", "to_numpy()", "to_pydatetime()", "view('i8')", "to_period('D')", "timetuple()", "utctimetuple()", "isocalendar()", "timetz()", "tz", "tzinfo", "astimezone('UTC')", "ctime()", "now()", "today()", "utcnow()", "combine(1, 2)", "fromisoformat('2026-01-01')", "fromisocalendar(2026, 1, 1)", "fromordinal(1)", "fromtimestamp(1)", "strptime('1', '%d')", "utcfromtimestamp(1)", "max", "min", "resolution", "_value", "_repr_base", "__class__", "__dict__"],
    d: ["asm8", "to_timedelta64()", "to_numpy()", "to_pytimedelta()", "view('i8')", "components", "max", "min", "resolution", "_value", "_repr_base", "__class__"],
};
test("every name left out asks on a value", { timeout: 120000 }, async (t) => asks(t, Object.entries(LEFT_OUT).flatMap(([v, ns]) => ns.map((n) => `${v}.${n}`)), /not in dialect/));
test("class attributes, the clock, hash() and stores ask", { timeout: 60000 }, async (t) => asks(t, [
    "pd.Timestamp.now()", "pd.Timestamp.today()", "pd.Timestamp.utcnow()", "pd.Timestamp.max", "pd.Timedelta.max",
    "pd.Timestamp.fromisoformat('2026-01-01')", "hash(a)", "a.year = 1", "pd.NaT = 1", "pd.Timestamp = len",
    "pd.Timestamp.__sub__ = len", "pd.date_range('2026-01-01', periods=2)", "pd.to_datetime('2026-01-01')",
    "format(1, 'd')", "format('x', '')", "format(a)",
], /./));
test("a constructor text that is not an ISO date asks", { timeout: 60000 }, async (t) => asks(t,
    ["now", "today", "12:30", "Dec 24 2026", "March 5, 2026", "2026-12", "24/12/2026", "NaT", "", " 2026-12-24", "2026-12-24" + " ".repeat(60)].map((s) => `pd.Timestamp(${JSON.stringify(s)})`), /not an ISO date/));
test("an argument of another kind, or over its bound, asks", { timeout: 120000 }, async (t) => asks(t, [
    "pd.Timestamp(True)", "pd.Timestamp(None)", "pd.Timestamp(d)", "pd.Timestamp(2026, 1)", "pd.Timestamp(2026, 1, 1, 1.5)",
    "pd.Timestamp('2026-01-01', unit='x')", "pd.Timestamp(1, locale='x')", "pd.Timestamp([1])",
    "pd.Timedelta(True)", "pd.Timedelta(a)", "pd.Timedelta(1, 'x')", "pd.Timedelta(1, unit='y')", "pd.Timedelta(days='1')",
    "pd.Timedelta(1, 's', 1)", "pd.Timedelta([1])", `pd.Timedelta('${"0".repeat(63)}1d')`,
    `a.strftime('${"x".repeat(257)}')`, `f'{a:${"x".repeat(257)}}'`, `format(a, '${"x".repeat(257)}')`, "a.strftime(5)",
    `a.round('${"0".repeat(31)}1h')`, "a.isoformat('ab')", "a.isoformat(timespec='x')", "a.replace(year=1.0)",
    "a.replace(tzinfo=None)", "a.replace(2026)", "a.day_name('en_US')", "a.month_name(locale='x')", "a.weekday(1)",
    "a.as_unit('m')", "a.round('1h', ambiguous='infer')", "n.tz_localize('UTC', nonexistent='x')", "d.round(1)",
], /not in dialect/));
test("an argument at its bound runs", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(await fresh(""), `${VALUES}print(a.strftime('${"x".repeat(256)}') == '${"x".repeat(256)}', f'{a:${"x".repeat(256)}}' == format(a, '${"x".repeat(256)}'), a.floor('${"1h".repeat(16)}').year, pd.Timedelta('${"0".repeat(62)}1d').days)`);
    assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", "True True 2026 1\n"]);
});

// --- zones ---

const ZONE_CALLS = (z) => [`pd.Timestamp('2026-01-01', tz=${z})`, `pd.Timestamp(2026, 1, 1, tz=${z})`, `a.tz_convert(${z})`, `n.tz_localize(${z})`];
test("tz= takes a fixed offset, an Area/Name text or an exact stock zone object; any other asks", { timeout: 120000 }, async (t) => {
    await asks(t, ["'EST'", "'Japan'", "''", "'x/y'", "'Europe'", "'America/'", `'Europe/${"a".repeat(58)}'`, `'${"a".repeat(100000)}'`, "'../x'", "'/etc/hostname'", "1", "b'UTC'", "['UTC']"].flatMap(ZONE_CALLS), /not in dialect/);
    await same(t, ["pd.Timestamp('2026-01-01', tz='+05:30')", "a.tz_convert('UTC-0800')", "n.tz_localize('GMT')"].filter((e) => e in PLAIN));
});
test("an unknown Area/Name raises the ordinary error", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(await fresh(""), `${VALUES}a.tz_convert('Europe/Nowhere')`);
    assert.strictEqual(r.refused, "");
    assert.match(r.error, /ZoneInfoNotFoundError/);
});
const STOCK = `import datetime, io, struct, zoneinfo
z = datetime.timezone(datetime.timedelta(hours=1))
y = zoneinfo.ZoneInfo.from_file(io.BytesIO(b"TZif" + bytes(16) + struct.pack(">6l", 0, 0, 0, 0, 1, 4) + struct.pack(">lBB", 3600, 0, 0) + b"ZZZ\\0"), key="Test/Zone")
`;
test("an exact stock zone object runs, and takes no attribute", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await fresh(VALUES + STOCK);
    const r = await cell(ns, "print(a.tz_convert(z))\nprint(a.tz_convert(y))\nprint(n.tz_localize(y))");
    assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", "2026-12-27 11:09:53+01:00\n2026-12-27 11:09:53+01:00\n2026-12-27 10:09:53.000000001+01:00\n"]);
    for (const code of ["z.x = 1", "y.x = 1", "y.utcoffset = len"]) assert.match((await cell(ns, code)).refused, /not in dialect/, code);
});
test("the longest strftime format gives a bounded text", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(await fresh(""), `${VALUES}print(len(a.strftime('${"%c".repeat(128)}')) <= 256 * 256)`);
    assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", "True\n"]);
});
test("ZoneInfo's from_file, no_cache and clear_cache ask", { timeout: 60000 }, async (t) => asks(t, [
    "import zoneinfo\nzoneinfo.ZoneInfo.from_file", "import zoneinfo\nzoneinfo.ZoneInfo.no_cache('UTC')",
    "import zoneinfo\nzoneinfo.ZoneInfo.clear_cache()", "from zoneinfo import ZoneInfo\nZoneInfo.from_file",
], /./, ""));

// --- pins ---

test("a + pd.NaT asks while a - pd.NaT runs", { timeout: 60000 }, async (t) => {
    await asks(t, ["a + pd.NaT"], /attribute '__add__' of NaTType/);
    await same(t, ["a - pd.NaT"]);
});
test("td * nan gives NaT, and a number compares unequal", { timeout: 60000 }, async (t) => same(t, ["d * float('nan')", "a == 1"]));
