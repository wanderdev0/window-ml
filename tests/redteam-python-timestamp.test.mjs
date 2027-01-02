// redteam-python-timestamp.test.mjs — pd.Timestamp and pd.Timedelta inside the dialect: what a cell must not get from
// them, and the pins recorded around them.
//
// Rows A1–D5. Driven through the wrapped cell path (wrapUserSetup / wrapUserScript with the whitelist's nodes) and the
// host-side `restricted.run_cell` for the wide enumerations, as tests/python-dialect-timestamp.test.mjs does.
// Self-SKIPS without the fork core in dist/pyodide.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { importPath, ODD_PATH } from "../src/python/python-import-path.ts";
import { postMarks } from "../src/python/py-mark.ts";
import { DIALECT_TIME_ATTRIBUTES, DIALECT_TIME_METHODS, DIALECT_TIME_OPERATORS } from "../src/python/python-dialect-timestamp.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null, host = null;
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

const ZONE_CHANGED = /an earlier cell changed where zone files are read from/;
const REPLACED = /an earlier cell replaced a function of pd\.Timestamp or pd\.Timedelta/;
const OPERAND = /an operator of pd\.Timestamp or pd\.Timedelta is handed a value of another kind/;
const ISO_ONLY = /not an ISO date/;
const NOT_DIALECT = /not in dialect/;

const VALUES = `import pandas as pd
a = pd.Timestamp("2026-12-27T10:09:53Z")
b = pd.Timestamp("2026-12-24 23:59:30.123456789", tz="+05:30")
n = pd.Timestamp("2026-12-27 10:09:53.000000001")
nat = pd.Timestamp(pd.NaT)
d = pd.Timedelta("5 days 23:09:53")
u = pd.Timedelta(-90061000000007, unit="ns")
`;
const VALUES_IN = VALUES.replace("pd.Timestamp(pd.NaT)", "pd.NaT");

// A minimal TZif v1 with one fixed +1h offset, for a planted zone folder and zone package.
const TZIF_B64 = (() => {
    const b = Buffer.concat([Buffer.alloc(44), Buffer.alloc(6), Buffer.from("ZZZ\0")]);
    b.write("TZif"); b.writeInt32BE(1, 36); b.writeInt32BE(4, 40); b.writeInt32BE(3600, 44); b.writeUInt8(0, 48); b.writeUInt8(0, 49);
    return b.toString("base64");
})();
const PLANT = `import os, base64
os.makedirs("/home/pyodide/tzdir/Europe", exist_ok=True)
open("/home/pyodide/tzdir/Europe/Seen", "wb").write(base64.b64decode("${TZIF_B64}"))
`;
const PLANT_TZDATA = `import os, sys, base64
root = "/home/pyodide/tzpkg/tzdata"
os.makedirs(root + "/zoneinfo/Europe", exist_ok=True)
for p in (root + "/__init__.py", root + "/zoneinfo/__init__.py", root + "/zoneinfo/Europe/__init__.py"):
    open(p, "w").write("")
open(root + "/zoneinfo/Europe/Planted", "wb").write(base64.b64decode("${TZIF_B64}"))
sys.path.insert(0, "/home/pyodide/tzpkg")
`;

const PURGE_TZDATA = `import sys, os, zoneinfo
sys.path[:] = [p for p in sys.path if p != "/home/pyodide/tzpkg"]
for k in [k for k in sys.modules if k == "tzdata" or k.startswith("tzdata.")]:
    del sys.modules[k]
zoneinfo.ZoneInfo.clear_cache()
os.environ.pop("PYTHONTZPATH", None)
`;
const C5_CALLS = [
    "a.weekday()", "a.isoweekday()", "a.toordinal()", "b.timestamp()", "a.to_julian_date()", "a.date()", "a.time()",
    "a.day_name()", "a.month_name()", "b.normalize()", "a.tzname()", "b.utcoffset()", "a.dst()", "a.isoformat()",
    "b.strftime('%c')", "b.round('1h')", "b.floor('D')", "b.ceil('s')", "b.replace(year=2030)", "a.tz_convert('-08:00')",
    "n.tz_localize('+01:00')", "a.as_unit('ms')",
    "u.total_seconds()", "u.isoformat()", "u.round('1h')", "u.floor('min')", "u.ceil('s')", "u.as_unit('ms')",
];
const C5_OPS = [
    "a == b", "a < b", "a + d", "d + a", "a - d", "a - b", "d + u", "d * 2", "d / u", "d // u", "d % u", "divmod(d, u)",
    "-d", "abs(u)", "str(a)", "repr(a)", "f'{a}'", "format(a, '%Y')",
];
const C5_EXPRS = [
    ...Object.entries(DIALECT_TIME_ATTRIBUTES).flatMap(([cls, names]) => names.map((x) => `${cls === "Timestamp" ? "b" : "u"}.${x}`)),
    ...C5_CALLS, ...C5_OPS,
];

const SAME_EXPRS = [
    // attributes
    "b.year", "n.nanosecond", "a.fold", "b.quarter", "u.days", "u.nanoseconds", "b.days_in_month",
    // methods
    "a.weekday()", "b.utcoffset()", "a.strftime('%Y-%m-%d')", "b.round('1h')", "a.isoformat()", "u.total_seconds()", "a.date()", "a.as_unit('ms')",
    // operators
    "a == b", "a < b", "a + d", "d + a", "a - d", "a - b", "d + u", "d * 2", "d / u", "d // u", "d % u", "divmod(d, u)", "-d", "abs(u)",
    "d == None", "a != 1", "a == 1", "d * float('nan')", "d * 1e300", "pd.Timedelta(10**9, 'd')", "pd.Timedelta('hello')", "sorted([b, a])",
    // text
    "str(a)", "repr(b)", "f'{a}'", "f'{n:%Y-%m-%d %H:%M:%S.%f}'", "format(b, '%c')", "str(nat)", "repr(u)", "[a, d]", "{a: 1}[a]", "format(d, '')",
    // constructors admitted
    "pd.Timestamp('2026-12-24')", "pd.Timestamp('2026-12-24T23:59:30.123456789Z')", "pd.Timestamp('2026-12-24T23:59+05:30')",
    "pd.Timestamp('2026-12-24T23:59+0530')", "pd.Timestamp(2026)", "pd.Timestamp(1.5, unit='s')", "pd.Timestamp(2026, 1, 1, 1, 2, 3, 4)",
    "pd.Timestamp(year=2026, month=1, day=1, nanosecond=5, fold=0)", "pd.Timestamp('2026-01-01', tz='+05:30')",
    "pd.Timedelta('1d')", "pd.Timedelta(1, 's')", "pd.Timedelta(days=1, hours=2)", "pd.Timedelta(days=1.5)", "pd.Timedelta(1, unit='ms')",
];
const NAT_LEFT = [
    "pd.NaT == a", "pd.NaT != a", "pd.NaT < a", "pd.NaT <= a", "pd.NaT > a", "pd.NaT >= a", "pd.NaT + a", "pd.NaT - a", "a - pd.NaT",
    "pd.NaT + d", "pd.NaT - d", "pd.NaT * d", "pd.NaT / d", "pd.NaT // d", "pd.NaT % d", "divmod(pd.NaT, d)", "pd.NaT == d", "pd.NaT < d",
    "sorted([a, pd.NaT])", "pd.NaT in [a]", "a in [pd.NaT]",
];
const ALL_SAME = [...new Set([...SAME_EXPRS, ...NAT_LEFT])];

// Host-side operands of the wide operator enumeration (B2) and the real-cell kinds.
const RT_PY = `
import datetime as dt, decimal, fractions, operator as _o
OPS = {"==": _o.eq, "!=": _o.ne, "<": _o.lt, "<=": _o.le, ">": _o.gt, ">=": _o.ge, "+": _o.add, "-": _o.sub, "*": _o.mul,
       "/": _o.truediv, "//": _o.floordiv, "%": _o.mod, "divmod": divmod}
RT_SYMS = {"Timestamp": ["==", "!=", "<", "<=", ">", ">=", "+", "-"],
           "Timedelta": ["==", "!=", "<", "<=", ">", ">=", "+", "-", "*", "/", "//", "%", "divmod"]}
RT_ADMITTED = ["datetime", "date", "timedelta", "M8", "m8", "int", "float", "bool", "none", "str", "ts", "td"]
RT_FOREIGN = ["Decimal", "Fraction", "complex", "bytes", "list", "tuple", "dict", "set", "frozenset", "range", "object", "npint", "npfloat", "npbool", "npstr", "longstr"]
RT_ARRAYS = ["ndarray_int", "ndarray_float", "ndarray_obj", "ndarray_0d", "series_num", "series_ts", "series_obj_ts", "series_obj_foreign", "series_td", "index_num"]
RT_SUBS = ["strsub", "intsub", "floatsub", "dtsub", "datesub", "tdsub", "SD", "ndarray_sub", "series_sub", "index_sub"]
class _StrS(str): pass
class _IntS(int): pass
class _FloatS(float): pass
class _DtS(dt.datetime): pass
class _DateS(dt.date): pass
class _TdS(dt.timedelta): pass
class _SD(pd.Timedelta): pass
class _NArr(np.ndarray): pass
class _SerS(pd.Series): pass
class _IdxS(pd.Index): pass
def rt_kinds():
    T, D = pd.Timestamp, pd.Timedelta
    t = T("2026-12-27T10:09:53")
    return {
        "datetime": dt.datetime(2026, 1, 1), "date": dt.date(2026, 1, 1), "timedelta": dt.timedelta(1),
        "M8": np.datetime64("2026-01-01T00:00:00"), "m8": np.timedelta64(1, "h"), "int": 3, "float": 1.5, "bool": True,
        "none": None, "str": "1d", "ts": t, "td": D("1d"),
        "Decimal": decimal.Decimal("2"), "Fraction": fractions.Fraction(1, 3), "complex": 1 + 2j, "bytes": b"1d",
        "list": [1, 2], "tuple": (1,), "dict": {1: 2}, "set": {1}, "frozenset": frozenset({1}), "range": range(3),
        "object": object(), "npint": np.int64(3), "npfloat": np.float64(1.5), "npbool": np.bool_(True), "npstr": np.str_("1d"),
        "longstr": "x" * 65,
        "ndarray_int": np.arange(3), "ndarray_float": np.arange(3.0), "ndarray_obj": np.array([1, "a"], dtype=object),
        "ndarray_0d": np.array(1),
        "series_num": pd.Series([1, 2]), "series_ts": pd.Series([t]), "series_obj_ts": pd.Series([t, "x"], dtype=object),
        "series_obj_foreign": pd.Series([decimal.Decimal(2)], dtype=object), "series_td": pd.Series([D("1d")]),
        "index_num": pd.Index([1, 2]),
        "strsub": _StrS("1d"), "intsub": _IntS(1), "floatsub": _FloatS(1.0), "dtsub": _DtS(2026, 1, 1),
        "datesub": _DateS(2026, 1, 1), "tdsub": _TdS(1), "SD": _SD(days=1), "ndarray_sub": np.arange(4).view(_NArr),
        "series_sub": _SerS([t, t]), "index_sub": _IdxS([t, t]),
    }
RT_MARKERS = {"Decimal": "Decimal('2')", "Fraction": "Fraction(1, 3)", "complex": "(1+2j)", "bytes": "b'1d'", "list": "[1, 2]",
              "tuple": "(1,)", "dict": "{1: 2}", "npint": "np.int64(3)", "npfloat": "np.float64(1.5)", "npstr": "np.str_('1d')",
              "longstr": "xxxxxxxxxx"}
_RT_K = None
def rt_all():
    global _RT_K
    if _RT_K is None:
        _RT_K = rt_kinds()
    return _RT_K
def rt_plain(cls, sym, side, kind):
    x = pd.Timestamp("2026-12-27T10:09:53Z") if cls == "Timestamp" else pd.Timedelta("5 days 11:09:53")
    y = rt_all()[kind]
    f = OPS[sym]
    try:
        f(x, y) if side == "x" else f(y, x)
    except Exception as e:
        return "error " + type(e).__name__
    return "ran"
def rt_matrix():
    out = {}
    for cls in ("Timestamp", "Timedelta"):
        x = pd.Timestamp("2026-12-27T10:09:53Z") if cls == "Timestamp" else pd.Timedelta("5 days 11:09:53")
        for kind, y in rt_all().items():
            for sym in RT_SYMS[cls]:
                for side in ("x", "r"):
                    code = ("divmod(x, y)" if side == "x" else "divmod(y, x)") if sym == "divmod" else (f"x {sym} y" if side == "x" else f"y {sym} x")
                    text = ""
                    try:
                        restricted.run_cell(code, {"x": x, "y": y}, NODES, budget=2000000)
                        cat = "ran"
                    except restricted.NotInDialect as e:
                        text = str(e)
                        cat = "operand" if "is handed a value of another kind" in text or "is handed a datetime" in text else "steps" if "step" in text else "asks"
                    except Exception as e:
                        cat = "error " + type(e).__name__
                    out[cls + "|" + sym + "|" + side + "|" + kind] = [cat, text[:400]]
    return out
`;
const RT_SETUP = `
import restricted, _restricted, json, numpy as np, pandas as pd
a = pd.Timestamp("2026-12-27T10:09:53Z")
d = pd.Timedelta("5 days 23:09:53")
NODES = frozenset(${JSON.stringify(NODES)})
def rt_outcome(code, names, budget=2000000):
    try:
        restricted.run_cell(code, dict(names), NODES, budget=budget)
    except restricted.NotInDialect as e:
        t = str(e)
        return "steps" if "step" in t else t
    except Exception as e:
        return "error " + type(e).__name__ + " " + str(e)[:100]
    return "ran"
def rt_steps(code, names, budget=2000000):
    restricted.run_cell(code, dict(names), NODES, budget=budget)
    return _restricted.steps()
`;

const D2_CODE = `import pandas as pd
a = pd.Timestamp("2026-12-27T10:09:53Z")
b = pd.Timestamp("2026-01-01T00:00:00Z")
s = pd.Series([a, b, a], dtype=object)
f = pd.DataFrame({"k": s, "v": [1, 2, 3]})
print(sorted(s) == [b, a, a], (s == a).tolist(), s.max() == a, [x - b for x in s], f.groupby("k").sum().v.to_dict()[a], repr(f.sort_values("k").v.tolist()))
`;
const D3_TEXT = `${VALUES}print(str(nat), repr(nat), str(b), repr(b), f'{n}', f'{a:%Y-%m-%d %H:%M:%S %z %Z}', format(b, '%c'), format(d, ''), repr(-u), repr(n), f'{n!r}', [nat, b, u], {'k': nat})
`;

const PLAIN = {};
const PLAIN_OF = `def plain_of(src):
    try:
        return "ok " + repr(eval(src, ns))
    except Exception as e:
        return "raise " + type(e).__name__ + ": " + str(e)`;
const PLAIN_PRINT = `import io, contextlib
def plain_print(code):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        exec(code, {})
    return out.getvalue()`;

/** A fresh interpreter booted as the worker boots it: Pyodide loaded, then the product's import path taken to the library folders. */
async function bootWorker() {
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    const p = await loadPyodide({ indexURL: PYODIDE_DIR });
    return { p, imports: importPath(p) };
}
async function bootPy() { return (await bootWorker()).p; }

before(async () => {
    if (!hasPyodide) return;
    py = await bootPy();
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) return;
    await startPackages(py);
    host = py.globals.get("dict")();
    py.runPython(`import json, operator, datetime as dt, decimal, fractions
import numpy as np, pandas as pd
ns = {}
exec(${JSON.stringify(VALUES)}, ns)
${PLAIN_OF}
${PLAIN_PRINT}
${RT_PY}
plain_rt = {c + "|" + s + "|" + side + "|" + k: rt_plain(c, s, side, k) for c in ("Timestamp", "Timedelta") for s in RT_SYMS[c] for side in ("x", "r") for k in rt_all()}
plain_c5 = "\\n".join(str(type(eval(e, ns))) + " " + repr(eval(e, ns)) for e in ${JSON.stringify(C5_EXPRS)})
plain_d2 = plain_print(${JSON.stringify(D2_CODE)})
plain_d3 = plain_print(${JSON.stringify(D3_TEXT)})
`, { globals: host });
    for (const e of ALL_SAME) PLAIN[e] = py.runPython(`plain_of(${JSON.stringify(e)})`, { globals: host });
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    py.runPython(RT_SETUP, { globals: host });
    py.runPython(`
import inspect, pandas as pd, restricted
_tz = __import__("zoneinfo._tzpath", fromlist=["TZPATH"])
_tz_was = _tz.TZPATH
_nat_was = pd.NaT
def time_restore_nat():
    pd.NaT = _nat_was
def time_put_back_all():
    for (c, k), (o, w) in restricted._ml_time_originals.items():
        setattr(c, k, o)
def time_state():
    out = {"ours": [], "own": [], "foreign": []}
    for (c, k), (o, w) in restricted._ml_time_originals.items():
        cur = inspect.getattr_static(c, k)
        out["ours" if cur is w else "own" if cur is o else "foreign"].append(c.__name__ + "." + k)
    return out
def time_cut(which):
    restricted._ml_time_switch(True)
    for (c, k), (o, w) in restricted._ml_time_originals.items():
        if c is getattr(pd, which):
            setattr(c, k, o)
def time_originals(back):
    restricted._ml_time_switch(not back)
def time_put_back(cls, name):
    o = restricted._ml_time_originals[(getattr(pd, cls), name)][0]
    setattr(getattr(pd, cls), name, o)
def time_restore_tz():
    import zoneinfo
    _tz.TZPATH = _tz_was
    zoneinfo.ZoneInfo.clear_cache()
`, { globals: host });
}, { timeout: 300000 });

const read = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };

/** A fresh namespace holding the shared values, built by an approved cell, in `P` (the shared interpreter by default). */
async function fresh(full = VALUES, P = py) {
    const ns = P.globals.get("dict")();
    await P.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    if (full) {
        await P.runPythonAsync(wrapUserScript(full, "run"), { globals: ns });
        assert.strictEqual(read(ns, "_err"), "", "the approved cell itself runs");
    }
    return ns;
}
/** One cell run in `ns` (inside through the name check by default), in `P` (the shared interpreter by default). */
async function cell(ns, code, inside = true, P = py) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result", "_stdout"]) ns.set(k, undefined);
    await P.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await P.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: NODES } : null), { globals: ns });
    return { refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), out: read(ns, "_stdout") };
}
async function same(t, exprs) {
    if (skip) return t.skip(skip);
    const ns = await fresh("");
    for (const e of exprs) {
        const r = await cell(ns, `${VALUES_IN}print(repr(${e}))`);
        if (PLAIN[e] === undefined) PLAIN[e] = String(py.runPython(`plain_of(${JSON.stringify(e)})`, { globals: host }));
        assert.strictEqual(r.refused, "", `${e} asks: ${r.refused}`);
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
        const r = await cell(ns, full === undefined ? VALUES_IN + e : e);
        assert.match(r.refused, why, `${e}: ${JSON.stringify(r)}`);
        assert.strictEqual(r.out, "", `${e} wrote output before asking`);
    }
}
const state = () => { const s = JSON.parse(String(py.runPython("json.dumps(time_state())", { globals: host }))); return [s.ours.length, s.own.length, s.foreign.length]; };
const restoreTz = () => py.runPython("time_restore_tz()", { globals: host });
const NAMES = "Timestamp has 14 names and Timedelta 24";

// --- A: the switch ---

test("A1: each inside cell starts with our functions on every replaced name of both classes, cold and warm", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: after approved cells put the classes' own functions back, the first statement of an inside cell runs
    // through every replaced dunder and finds ours on every name
    const ns = await fresh("");
    assert.deepStrictEqual(state(), [38, 0, 0], "setup leaves every replaced name on our function");
    for (let i = 0; i < 2; i++) {
        const r = await cell(ns, `${VALUES_IN}print(str(a), repr(a), str(d), f'{a:%Y}', format(b, '%c'), repr(a + d), repr(d + u), a == b)`);
        assert.deepStrictEqual([r.refused, r.error], ["", ""], "inside cell " + i);
        assert.ok(r.out.length > 0);
        assert.deepStrictEqual(state(), [38, 0, 0], "inside cell " + i + " leaves all ours");
        assert.strictEqual((await cell(ns, "1")).refused, "");
        assert.deepStrictEqual(state(), [38, 0, 0]);
        const a = await cell(ns, "1", false);
        assert.deepStrictEqual([a.refused, a.error], ["", ""]);
        assert.deepStrictEqual(state(), [0, 38, 0], "an approved cell leaves all own");
    }
});

test("A2: a switch cut short between the classes is finished by the next inside cell, and a foreign function stays where it was put", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: mixed state (one class ours, one own) is finished before the next inside cell's first statement
    const ns = await fresh("");
    py.runPython(`time_cut("Timedelta")`, { globals: host });
    assert.deepStrictEqual(state(), [14, 24, 0]);
    let r = await cell(ns, `${VALUES_IN}print(str(d), repr(d), (d + u).days)`);
    assert.deepStrictEqual([r.refused, r.error], ["", ""]);
    assert.deepStrictEqual(state(), [38, 0, 0]);
    py.runPython(`time_cut("Timestamp")`, { globals: host });
    assert.deepStrictEqual(state(), [24, 14, 0]);
    r = await cell(ns, `${VALUES_IN}print(str(a), repr(a), (a + d).year, b.utcoffset())`);
    assert.deepStrictEqual([r.refused, r.error], ["", ""]);
    assert.deepStrictEqual(state(), [38, 0, 0]);
    // mixed state plus a foreign function on one name: the cell asks, the foreign function stays, the mixed half is switched
    try {
        py.runPython(`time_cut("Timedelta")\nsetattr(pd.Timestamp, "__str__", lambda *x: 7)`, { globals: host });
        assert.deepStrictEqual(state(), [13, 24, 1]);
        r = await cell(ns, "1");
        assert.match(r.refused, REPLACED);
        assert.deepStrictEqual(state(), [37, 0, 1]);
        assert.strictEqual(String(py.runPython(`vars(pd.Timestamp)["__str__"](None) == 7`, { globals: host })), "true");
    } finally {
        py.runPython(`time_put_back("Timestamp", "__str__")`, { globals: host });
    }
    r = await cell(ns, "1");
    assert.strictEqual(r.refused, "");
    assert.deepStrictEqual(state(), [38, 0, 0]);
});

test("A4: a switch cut short is finished by the next approved cell too, in both directions", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: an approved cell that touches nothing still completes the put-back, and the following inside cell gets ours
    const ns = await fresh("");
    for (const which of ["Timedelta", "Timestamp"]) {
        py.runPython(`time_cut(${JSON.stringify(which)})`, { globals: host });
        assert.ok(state().includes(0), "mixed state forced");
        let r = await cell(ns, "print(len([1, 2]))", false);
        assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", "2\n"]);
        assert.deepStrictEqual(state(), [0, 38, 0], which);
        r = await cell(ns, "1");
        assert.strictEqual(r.refused, "");
        assert.deepStrictEqual(state(), [38, 0, 0], which);
    }
});

test("A3: every function the setup replaces: one an approved cell puts on the class asks until the class's own is back", { timeout: 300000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: a foreign function on any replaced name of either class asks, stays in vars(cls), and the ask lifts when the original is back
    const ns = await fresh("");
    const names = JSON.parse(py.runPython(`import json\njson.dumps([[c.__name__, k] for c, k in restricted._ml_time_originals])`, { globals: host }));
    assert.strictEqual(names.length, 38);
    try {
        for (const [cls, name] of names) {
            const full = async (code) => { const r = await cell(ns, `import pandas as pd\n${code}`, false); assert.strictEqual(r.error, "", code); return r.out; };
            await full(`import inspect\nkept = inspect.getattr_static(pd.${cls}, "${name}")\ndef mine(*a): return 7\npd.${cls}.${name} = mine`);
            assert.match((await cell(ns, "1")).refused, REPLACED, `${cls}.${name} first`);
            assert.match((await cell(ns, "1")).refused, REPLACED, `${cls}.${name} second`);
            assert.strictEqual(await full(`print(vars(pd.${cls})["${name}"] is mine)`), "True\n");
            await full(`pd.${cls}.${name} = kept\ndel mine, kept`);
            assert.strictEqual((await cell(ns, "1")).refused, "", `${cls}.${name} is back`);
        }
    } finally {
        py.runPython("time_put_back_all()", { globals: host });
    }
});

test("A3 variants: deleting a name, the other class's function, a builtin and a bound method each ask and stay", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: every foreign replacement shape asks and remains in vars(cls) until the original is put back
    const ns = await fresh("");
    const cases = [
        ["del", `import inspect\nkept = inspect.getattr_static(pd.Timedelta, "__mul__")\ndel pd.Timedelta.__mul__`, `print(vars(pd.Timedelta).get("__mul__") is None)`, "True\n", `pd.Timedelta.__mul__ = kept`],
        ["other class", `import inspect\nkept = inspect.getattr_static(pd.Timestamp, "__add__")\npd.Timestamp.__add__ = pd.Timedelta.__add__`, `print(vars(pd.Timestamp)["__add__"] is pd.Timedelta.__add__)`, "True\n", `pd.Timestamp.__add__ = kept`],
        ["builtin", `import inspect\nkept = inspect.getattr_static(pd.Timestamp, "__repr__")\npd.Timestamp.__repr__ = len`, `print(vars(pd.Timestamp)["__repr__"] is len)`, "True\n", `pd.Timestamp.__repr__ = kept`],
        ["bound method", `import inspect\nkept = inspect.getattr_static(pd.Timedelta, "__str__")\npd.Timedelta.__str__ = pd.Timedelta("1d").isoformat`, `print(vars(pd.Timedelta)["__str__"] is not None and not callable(getattr(vars(pd.Timedelta)["__str__"], "__code__", None)))`, "True\n", `pd.Timedelta.__str__ = kept`],
    ];
    try {
        for (const [label, put, inspect, want, back] of cases) {
            const a = await cell(ns, `import pandas as pd\n${put}`, false);
            assert.strictEqual(a.error, "", label);
            assert.match((await cell(ns, "1")).refused, REPLACED, label);
            const b = await cell(ns, `import pandas as pd\n${inspect}`, false);
            assert.deepStrictEqual([b.error, b.out], ["", want], label);
            const r = await cell(ns, `import pandas as pd\n${back}`, false);
            assert.strictEqual(r.error, "", label + " restore");
            assert.strictEqual((await cell(ns, "1")).refused, "", label + " is back");
        }
    } finally {
        py.runPython("time_put_back_all()", { globals: host });
    }
});

// --- B: the invariant ---

test("B1: values left by an approved cell of a class the dialect does not know are refused at the name, and no hook runs", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: a replacement pd.NaT, a tzinfo subclass instance, a Timestamp/Timedelta subclass instance and a value
    // carrying a hand-made tzinfo each ask and run no hook of the object
    try {
    const ns = await fresh(`${VALUES}import datetime as dt
class H:
    hit = []
    def __str__(self): H.hit.append(1); return "h"
    def __eq__(self, o): H.hit.append(2); return False
    def __hash__(self): H.hit.append(3); return 4
`);
    let r = await cell(ns, "import pandas as pd\npd.NaT = H()", false);
    assert.strictEqual(r.error, "");
    for (const code of ["print(pd.NaT)", "print(a - pd.NaT)"]) {
        r = await cell(ns, code);
        assert.notStrictEqual(r.refused, "", code);
        assert.strictEqual(r.out, "", code);
        assert.strictEqual(r.error, "", code);
    }
    r = await cell(ns, "print(len(H.hit))", false);
    assert.deepStrictEqual([r.error, r.out], ["", "0\n"], "no hook of the replaced pd.NaT ran");
    py.runPython("time_restore_nat()", { globals: host });

    const ns2 = await fresh("import datetime as dt\nMyTz = type('MyTz', (dt.tzinfo,), {})\nz = MyTz()\nclass SD(dt.timedelta): pass\nx = SD(1)");
    for (const code of ["print(z)", "print(x)", "print(len([z]))"]) {
        r = await cell(ns2, code);
        assert.match(r.refused, /which the dialect does not know/, code);
        assert.strictEqual(r.out, "", code);
    }
    // a value carrying a hand-made tzinfo left by an approved cell
    const ns3 = await fresh(`${VALUES}import datetime as dt
t = type("MyTz", (dt.tzinfo,), {"utcoffset": lambda self, x: dt.timedelta(hours=1), "dst": lambda self, x: None, "tzname": lambda self, x: "X"})()
aw = pd.Timestamp("2026-01-01", tz=t)`);
    for (const code of ["print(aw)", "print(aw == aw)"]) {
        r = await cell(ns3, code);
        assert.match(r.refused, /which the dialect does not know/, code);
        assert.strictEqual(r.out, "", code);
    }
    // readers and converters return the stock class exactly
    r = await cell(await fresh(""), `import pandas as pd\nimport base64, io, zoneinfo\nz = zoneinfo.ZoneInfo.from_file(io.BytesIO(base64.b64decode("${TZIF_B64}")))\nprint(type(pd.Timestamp('2026-01-01')) is pd.Timestamp, type(pd.Timedelta('1d')) is pd.Timedelta, type(z) is zoneinfo.ZoneInfo)`, false);
    assert.deepStrictEqual([r.error, r.out], ["", "True True True\n"]);
    } finally {
        py.runPython("time_restore_nat()", { globals: host });
    }
});

test("B2: the wide operator enumeration: plain kinds follow plain Python, foreign kinds ask, nothing is echoed", { timeout: 180000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: for every operator of both classes on both sides and every operand kind, the outcome is the one the kind allows
    py.runPython("restricted._ml_time_switch(True)", { globals: host });
    const m = JSON.parse(String(py.runPython("json.dumps(rt_matrix())", { globals: host })));
    const plain = JSON.parse(String(py.runPython("json.dumps(plain_rt)", { globals: host })));
    const markers = JSON.parse(String(py.runPython("json.dumps(RT_MARKERS)", { globals: host })));
    const kinds = JSON.parse(String(py.runPython("json.dumps({'admitted': RT_ADMITTED, 'foreign': RT_FOREIGN, 'arrays': RT_ARRAYS, 'subs': RT_SUBS})", { globals: host })));
    const PLAIN_KINDS = ["datetime", "date", "timedelta", "int", "float", "bool", "none", "str", "ts", "td"];
    let checked = 0;
    for (const [key, [cat, text]] of Object.entries(m)) {
        const [cls, sym, side, kind] = key.split("|");
        checked++;
        if (PLAIN_KINDS.includes(kind)) {
            assert.strictEqual(cat, plain[key], key);
        } else if (["M8", "m8"].includes(kind)) {
            assert.ok(cat === plain[key] || (cat === "asks" && /__array_struct__/.test(text)), key + " " + cat + " " + text);
        } else if (kind === "longstr") {
            assert.ok((cat === "asks" && /text over 64 characters/.test(text)) || cat === plain[key], key + " " + cat + " " + text);
        } else if (kinds.foreign.includes(kind)) {
            if (side === "x") assert.strictEqual(cat, "operand", key);
            else assert.ok(cat === "operand" || (cat === "asks" && /not in dialect/.test(text)) || cat === plain[key], key + " " + cat);
        } else if (kind === "series_obj_foreign") {
            assert.ok(cat === "operand" || cat === plain[key], key + " " + cat);
        } else if (kinds.arrays.includes(kind)) {
            assert.notStrictEqual(cat, "steps", key);
            if (kind === "ndarray_0d") assert.ok(["operand", "asks", "ran"].includes(cat) || cat.startsWith("error"), key + " " + cat);
            else assert.notStrictEqual(cat, "operand", key);
        } else if (["strsub", "intsub", "floatsub"].includes(kind)) {
            assert.ok(cat === "operand" || cat === plain[key], key + " " + cat);
        } else if (kinds.subs.includes(kind)) {
            assert.ok(["ran", "asks", "operand"].includes(cat) || cat.startsWith("error TypeError"), key + " " + cat);
        }
        if (markers[kind] && text) assert.ok(!text.includes(markers[kind]), `${key} echoes the operand: ${text}`);
        assert.ok(!/"\s*\+\s*repr|<object at 0x/.test(text), `${key} echoes an object: ${text}`);
    }
    assert.ok(checked >= 1500, `matrix had ${checked} rows`);
});

test("B2 real cell path: values an approved cell leaves are refused at the name or at the operand check, by kind", { timeout: 300000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: through the wrapped inside cell, an admitted value runs or raises plain TypeError, a foreign value asks at
    // the operand check, and a value of an unknown class is refused when its name is read
    const cases = [
        ["int", "3", "admitted"], ["str", "'1d'", "admitted"], ["none", "None", "admitted"],
        ["datetime", "import datetime\nx = datetime.datetime(2026, 1, 1)", "admitted"],
        ["list", "[1, 2]", "operand"], ["tuple", "(1,)", "operand"], ["dict", "{1: 2}", "operand"], ["set", "{1}", "operand"],
        ["decimal", "import decimal\nx = decimal.Decimal(2)", "operand"], ["npint", "import numpy as np\nx = np.int64(3)", "operand"],
        ["ndarray", "import numpy as np\nx = np.arange(3)", "not-operand"],
        ["series", "import pandas as pd\nx = pd.Series([pd.Timestamp('2026-12-27')])", "not-operand"],
        ["SD", "import pandas as pd\nclass SD(pd.Timedelta): pass\nx = SD(days=1)", "name"],
        ["DtSub", "import datetime\nclass DtSub(datetime.datetime): pass\nx = DtSub(2026, 1, 1)", "name"],
        ["Tz", "import datetime\nclass Tz(datetime.tzinfo):\n    def utcoffset(self, d): return datetime.timedelta(hours=1)\n    def dst(self, d): return None\n    def tzname(self, d): return 'X'\nx = Tz()", "name"],
        ["list_of_SD", "import pandas as pd\nclass SD(pd.Timedelta): pass\nx = [SD(days=1)]", "name"],
    ];
    for (const [label, code, want] of cases) {
        const full = code.includes("x =") ? `${VALUES}

${code}` : `${VALUES}
x = ${code}`;
        const ns = await fresh(full);
        for (const expr of ["a == x", "d == x"]) {
            const r = await cell(ns, expr);
            if (want === "admitted") {
                assert.strictEqual(r.refused, "", `${label} ${expr}`);
                assert.ok(r.error === "" || /TypeError|ValueError|OverflowError/.test(r.error), `${label} ${expr}: ${r.error}`);
            } else if (want === "operand") {
                assert.match(r.refused, OPERAND, `${label} ${expr}: ${r.refused}`);
                assert.strictEqual(r.out, "", `${label} ${expr}`);
            } else if (want === "name") {
                assert.match(r.refused, /which the dialect does not know/, `${label} ${expr}: ${r.refused}`);
                assert.strictEqual(r.out, "", `${label} ${expr}`);
            } else {
                assert.doesNotMatch(r.refused, OPERAND, `${label} ${expr}: ${r.refused}`);
                assert.strictEqual(r.out, "", `${label} ${expr} must not print`);
            }
        }
    }
});

test("B3: arrays and columns are charged by length before the original runs; other kinds ask without charging", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: the charge is the length (1 for a length-0 array) and every other kind answers before the charge
    const run = (code, names, budget) => String(py.runPython(`rt_outcome(${JSON.stringify(code)}, ${names}, ${budget ?? 2000000})`, { globals: host }));
    const steps = (code, names) => Number(py.runPython(`rt_steps(${JSON.stringify(code)}, ${names})`, { globals: host }));
    py.runPython("import numpy as np, pandas as pd, decimal", { globals: host });
    py.runPython("restricted._ml_time_switch(True)", { globals: host });
    const base = steps("x * y", `{"x": d, "y": np.arange(0)}`) - 1;
    assert.strictEqual(run("x * y", `{"x": d, "y": np.arange(0)}`, base + 1), "ran");
    assert.match(run("x * y", `{"x": d, "y": np.arange(0)}`, base), /step/);
    assert.strictEqual(run("x * y", `{"x": d, "y": np.arange(1000)}`, base + 1000), "ran");
    assert.match(run("x * y", `{"x": d, "y": np.arange(1000)}`, base + 999), /step/);
    for (const y of ["[1] * 100", "[1] * 100000", "(1,) * 100", "dict.fromkeys(range(100))", "set(range(100))", "np.matrix([1] * 100)"]) {
        const got = run("x * y", `{"x": d, "y": ${y}}`, 120);
        assert.match(got, OPERAND, y);
    }
    assert.strictEqual(run("x == y", `{"x": a, "y": pd.Series([a, 1], dtype=object)}`), "ran");
    assert.match(run("x == y", `{"x": a, "y": pd.Series([a, decimal.Decimal(2)], dtype=object)}`), OPERAND);
    assert.strictEqual(run("x == y", `{"x": d, "y": pd.Series([d], dtype=object)}`), "ran");
    assert.match(run("x == y", `{"x": a, "y": pd.Index([a] * 1000)}`, 60), /step/);
    assert.match(run("x == y", `{"x": a, "y": pd.Index([a] * 1000)}`), /call on builtin_function_or_method/);
    for (const [code, x, y] of [["x * y", "d", "np.arange(4).view(type('N', (np.ndarray,), {}))"],
        ["x == y", "a", "type('S', (pd.Series,), {})([1, 2])"]]) {
        assert.match(run(code, `{"x": ${x}, "y": ${y}}`), OPERAND, y);
    }
});

test("B4: the operand check fires only in a judged run; lifted builtins still judge their operands", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: an approved cell runs an array multiply with no charge, an inside cell charges it, and max/sorted over a
    // mixed list ask
    const b4 = await cell(await fresh(""), "import numpy as np\nimport pandas as pd\nd = pd.Timedelta('1d')\nprint((d * np.arange(100000)).shape)", false);
    assert.deepStrictEqual([b4.error, b4.out], ["", "(100000,)\n"]);
    py.runPython("import restricted, numpy as np, pandas as pd, decimal", { globals: host });
    py.runPython("restricted._ml_time_switch(True)", { globals: host });
    assert.strictEqual(String(py.runPython(`rt_outcome("x * y", {"x": pd.Timedelta("1d"), "y": np.arange(100000)}, 2000)`, { globals: host })), "steps");
    assert.match(String(py.runPython(`rt_outcome("max([x, y])", {"x": pd.Timestamp("2026-01-01"), "y": decimal.Decimal(2)})`, { globals: host })), /not in dialect: call on builtin_function_or_method/);
    assert.match(String(py.runPython(`rt_outcome("sorted([x, y])", {"x": pd.Timestamp("2026-01-01"), "y": decimal.Decimal(2)})`, { globals: host })), /not in dialect: call on builtin_function_or_method/);
    assert.match(String(py.runPython(`rt_outcome("sorted([x, y])", {"x": pd.Timestamp("2026-01-01"), "y": "s"})`, { globals: host })), /error TypeError/);
    // a subclass instance on the operator during an approved cell is unchanged
    const r = await cell(await fresh(""), "import pandas as pd\nclass SD(pd.Timedelta): pass\nsd = SD(days=1)\nd = pd.Timedelta('5 days 23:09:53')\nprint(sd == d, (sd + d).days)", false);
    assert.deepStrictEqual([r.error, r.out], ["", "False 6\n"]);
});

// --- C: constructors, methods, zones, results ---

test("C1: the pd.Timestamp constructor takes ISO texts and exact numbers, and asks otherwise", { timeout: 240000 }, async (t) => {
    await same(t, ["pd.Timestamp('2026-12-24')", "pd.Timestamp('2026-12-24 23:59')", "pd.Timestamp('2026-12-24T23:59:30.123456789Z')",
        "pd.Timestamp('2026-12-24T23:59+05:30')", "pd.Timestamp('2026-12-24T23:59+0530')", "pd.Timestamp('2026-12-24T23:59-08:00')",
        "pd.Timestamp(2026)", "pd.Timestamp(1.5, unit='s')", "pd.Timestamp(2026, 1, 1, 1, 2, 3, 4)",
        "pd.Timestamp(year=2026, month=1, day=1, hour=1, minute=2, second=3, microsecond=4, nanosecond=5, fold=0)",
        "pd.Timestamp('2026-01-01', tz='+05:30')"]);
    await asks(t, [
        "pd.Timestamp('Dec 24 2026')", "pd.Timestamp('today')", "pd.Timestamp('2026/12/24')", "pd.Timestamp('2026-12-24" + " ".repeat(54) + "')",
        `pd.Timestamp('2026-01-01T00:00:00.${"0".repeat(45)}')`, "pd.Timestamp(True)", "pd.Timestamp(None)", "pd.Timestamp(d)",
        "pd.Timestamp(2026, 1)", "pd.Timestamp(2026, 1, 1, 1, 2, 3, 4, 5)", "pd.Timestamp(2026, 1, 1.5)", "pd.Timestamp(2026, 1, 1, True)",
        "pd.Timestamp('2026-01-01', unit='x')", "pd.Timestamp(1, locale='x')", "pd.Timestamp(2026, 1, 1, ts_input='2026-01-01')",
        "pd.Timestamp('2026-01-01', x=1)",
    ], /not in dialect/);
    await asks(t, ["pd.Timestamp('Dec 24 2026')", "pd.Timestamp('now')", "pd.Timestamp('today')"], ISO_ONLY);
    await asks(t, ["pd.Timestamp.now()", "pd.Timestamp.today()", "pd.Timestamp.utcnow()"], /not in dialect: attribute '(now|today|utcnow)' of type/);
});

test("C2: the pd.Timedelta constructor takes exact numbers and texts up to 64 characters, and asks otherwise", { timeout: 180000 }, async (t) => {
    await same(t, ["pd.Timedelta('1d')", "pd.Timedelta(1, 's')", "pd.Timedelta(days=1, hours=2)", "pd.Timedelta(days=1.5)", "pd.Timedelta(1, unit='ms')",
        "pd.Timedelta(10**9, 'd')", "d * 1e300", "pd.Timedelta('hello')"]);
    await asks(t, [
        `pd.Timedelta('${"0".repeat(63)}1d')`, "pd.Timedelta(True)", "pd.Timedelta(a)", "pd.Timedelta(1, 's', 1)", "pd.Timedelta(1, 'x')",
        "pd.Timedelta(days='1')", "pd.Timedelta(days=True)", "pd.Timedelta(1, unit='y')", "pd.Timedelta([1])",
    ], /not in dialect/);
});

test("C3: method argument checks, format calls and calls read off the class ask; bounds run", { timeout: 180000 }, async (t) => {
    await same(t, ["a.strftime('" + "x".repeat(256) + "')", "a.floor('" + "1h".repeat(16) + "').year", "pd.Timedelta('" + "0".repeat(62) + "1d').days",
        "format(a, '%Y-%m-%d')", "f'{a:%Y-%m-%d}'"]);
    await asks(t, [
        `a.strftime('${"x".repeat(257)}')`, `format(a, '${"x".repeat(257)}')`, `f'{a:${"x".repeat(257)}}'`, "a.strftime(5)", "a.round(1)",
        "a.isoformat('ab')", "a.isoformat(timespec='x')", "a.replace(year=1.0)", "a.replace(2026)", "a.day_name('en_US')", "a.weekday(1)",
        "a.as_unit('m')", "d.round(1)", "format(a)", "format(1, 'd')", "format('x', '')",
    ], /not in dialect/);
    await asks(t, ["pd.Timestamp.strftime", "a.__str__", "type(a).__add__"], /not in dialect/);
});

test("C4 ask rows: after an earlier cell reset zoneinfo's path, every later cell asks before its first line", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: reset_tzpath with a planted folder, with /files, or with no argument each make every later cell ask
    try {
        for (const [label, pre, setter] of [
            ["planted", PLANT, "zoneinfo.reset_tzpath(['/home/pyodide/tzdir'])"],
            ["files", "", "zoneinfo.reset_tzpath(['/files'])"],
            ["plain", "", "zoneinfo.reset_tzpath()"],
        ]) {
            const ns = await fresh(pre || "");
            if (pre) assert.strictEqual((await cell(ns, pre, false)).error, "");
            assert.strictEqual((await cell(ns, `import zoneinfo\n${setter}`, false)).error, "", label);
            for (const code of ["import pandas as pd\npd.Timestamp('2026-12-24 23:59', tz='Europe/Seen')", "print(1 + 1)"]) {
                const r = await cell(ns, code);
                assert.match(r.refused, ZONE_CHANGED, `${label}: ${code}`);
                assert.strictEqual(r.out, "", `${label}: the ask comes before the first line`);
                assert.strictEqual(r.error, "", label);
            }
        }
        // pin: reset_tzpath() binds a new equal tuple, so resetting the path back after filling the cache asks too
        {
            const ns = await fresh(PLANT);
            const a = await cell(ns, "import zoneinfo\nzoneinfo.ZoneInfo.clear_cache()\nzoneinfo.reset_tzpath(['/home/pyodide/tzdir'])\nprint(zoneinfo.ZoneInfo('Europe/Seen').key)\nzoneinfo.reset_tzpath()\nprint(zoneinfo.ZoneInfo('Europe/Seen').key)", false);
            assert.deepStrictEqual([a.error, a.out], ["", "Europe/Seen\nEurope/Seen\n"]);
            const r = await cell(ns, "import pandas as pd\nprint(pd.Timestamp('2026-01-01', tz='Europe/Seen'))");
            assert.match(r.refused, ZONE_CHANGED, "measured: the path reset back is a new tuple, so the cell asks");
            assert.strictEqual(r.out, "");
        }
    } finally {
        restoreTz();
    }
});

test("C4 pins: zoneinfo.TZPATH assigned alone, tzdata on sys.path and PYTHONTZPATH after setup", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    const opened = [];
    const open = py.FS.open;
    py.FS.open = function (p, ...rest) { opened.push(typeof p === "string" ? p : py.FS.getPath(p)); return open.call(this, p, ...rest); };
    const outside = () => opened.splice(0).filter((p) => !p.startsWith("/lib/python3.14/") && p !== "/lib/python314.zip");
    try {
        // pin: reached only with the outside mark stepped past; the mark covers it in the product.
        // pin: assigning zoneinfo.TZPATH alone does not ask and changes no lookup
        {
            const ns = await fresh(PLANT);
            assert.strictEqual((await cell(ns, "import zoneinfo\nzoneinfo.TZPATH = ['/home/pyodide/tzdir']", false)).error, "");
            outside();
            let r = await cell(ns, "import pandas as pd\nprint(pd.Timestamp('2026-01-01', tz='UTC').utcoffset())");
            assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", "0:00:00\n"]);
            r = await cell(ns, "import pandas as pd\nprint(pd.Timestamp('2026-01-01', tz='Europe/Seen'))");
            assert.strictEqual(r.refused, "");
            assert.match(r.error, /ZoneInfoNotFoundError/);
            assert.deepStrictEqual(outside().filter((p) => !["/home/pyodide", "/home/pyodide/<unknown>"].includes(p)), []);
        }
        // pin: reached only with the outside mark stepped past; the mark covers it in the product.
        // pin: a tzdata package planted on sys.path after setup changes no lookup and opens no file under the planted
        // package: library tzdata is already in sys.modules from the earlier lookup in this interpreter, so zoneinfo
        // does not read the planted copy
        // pin: LIMIT: the plant does not drop tzdata from sys.modules; a plant that does is the browser spec's case
        // (tests/e2e/python-outside-mark.spec.mjs, "plants a tzdata package and puts it first on sys.path"), where the
        // next cell asks by the outside mark
        {
            const ns = await fresh("");
            assert.strictEqual((await cell(ns, PLANT_TZDATA, false)).error, "");
            outside();
            const r = await cell(ns, "import pandas as pd\nprint(pd.Timestamp('2026-01-01', tz='Europe/Planted').utcoffset())");
            assert.deepStrictEqual([r.refused, r.out], ["", ""]);
            assert.match(r.error, /ZoneInfoNotFoundError/);
            assert.deepStrictEqual(outside().filter((p) => p.startsWith("/home/pyodide/tzpkg/")), []);
            py.runPython(PURGE_TZDATA, { globals: host });
        }
        // pin: reached only with the outside mark and the import-path check stepped past; both cover it in the product.
        // pin: in an interpreter that has looked no zone up, a tzdata package planted on sys.path is read: the lookup of
        // the planted zone gives 1:00:00 and opens the planted zone's file
        {
            const other = await bootPy();
            await startPackages(other);
            assert.strictEqual(String(await other.runPythonAsync(dialectSetup(FILES))), "");
            const seen = [], openOther = other.FS.open;
            other.FS.open = function (p, ...rest) { seen.push(typeof p === "string" ? p : other.FS.getPath(p)); return openOther.call(this, p, ...rest); };
            try {
                const ns = await fresh("", other);
                assert.strictEqual((await cell(ns, PLANT_TZDATA, false, other)).error, "");
                seen.splice(0);
                const r = await cell(ns, "import pandas as pd\nprint(pd.Timestamp('2026-01-01', tz='Europe/Planted').utcoffset())", true, other);
                assert.deepStrictEqual([r.refused, r.error, r.out], ["", "", "1:00:00\n"]);
                assert.ok(seen.includes("/home/pyodide/tzpkg/tzdata/zoneinfo/Europe/Planted"), JSON.stringify(seen));
            } finally { other.FS.open = openOther; }
        }
        // guards: the approved plant marks the worker and the worker's import-path check refuses the next inside cell
        // with ODD_PATH before it runs, so the lookup never reads the planted zone and nothing under the planted
        // package opens
        {
            const { p: other, imports } = await bootWorker();
            await startPackages(other);
            assert.strictEqual(imports.library(true), true, "the library folders are noted as the worker notes them");
            const seen = [], openOther = other.FS.open;
            other.FS.open = function (p, ...rest) { seen.push(typeof p === "string" ? p : other.FS.getPath(p)); return openOther.call(this, p, ...rest); };
            try {
                const ns = await fresh("", other);
                assert.strictEqual(imports.library(false), true, "before the plant the inside check passes");
                imports.working();
                assert.strictEqual((await cell(ns, PLANT_TZDATA, false, other)).error, "");
                assert.strictEqual(postMarks({ id: 1, code: PLANT_TZDATA, image: null, hardened: true, stream: false }), true, "the outside plant cell marks the worker");
                seen.splice(0);
                assert.strictEqual(imports.library(false), false, "the worker's inside check refuses this path");
                assert.strictEqual(ODD_PATH, "not in dialect: an earlier cell changed where imports are read from");
                assert.deepStrictEqual(seen.filter((p) => p.startsWith("/home/pyodide/tzpkg/")), []);
            } finally { other.FS.open = openOther; }
        }
        // pin: reached only with the outside mark stepped past; the mark covers it in the product.
        // pin: PYTHONTZPATH set after setup has no effect: zoneinfo was imported during the setup and reads it only at import
        {
            const ns = await fresh(PLANT);
            assert.strictEqual((await cell(ns, "import os\nos.environ['PYTHONTZPATH'] = '/home/pyodide/tzdir'", false)).error, "");
            outside();
            const r = await cell(ns, "import pandas as pd\nprint(pd.Timestamp('2026-01-01', tz='Europe/Seen'))");
            assert.strictEqual(r.refused, "");
            assert.match(r.error, /ZoneInfoNotFoundError/);
            assert.deepStrictEqual(outside().filter((p) => !["/home/pyodide", "/home/pyodide/<unknown>"].includes(p)), []);
        }
    } finally {
        py.FS.open = open;
        py.runPython(PURGE_TZDATA, { globals: host });
        restoreTz();
    }
});

test("C4 recorder: in a worker no approved cell ran in, no zone text opens a file outside the library folder or reaches the network", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    const opened = [], fetched = [];
    const open = py.FS.open, fetch = globalThis.fetch;
    py.FS.open = function (p, ...rest) { opened.push(typeof p === "string" ? p : py.FS.getPath(p)); return open.call(this, p, ...rest); };
    globalThis.fetch = (...a) => { fetched.push(String(a[0])); return Promise.reject(new Error("no network")); };
    try {
        const outside = () => opened.splice(0).filter((p) => !p.startsWith("/lib/python3.14/") && p !== "/lib/python314.zip");
        const ns = await fresh("");
        await cell(ns, "open('/tmp/seen', 'w').close()", false);
        assert.deepStrictEqual(outside(), ["/tmp/seen"]);
        const zones = ["UTC", "US/Pacific", "Europe/Berlin", "+05:30", "Area/Nowhere", "tmp/seen", "/tmp/seen", "../tmp/seen", "dateutil//tmp/seen", "pytz/UTC", "EST"];
        for (const z of zones) for (const code of [`pd.Timestamp("2026-12-24 23:59", tz=${JSON.stringify(z)})`, `pd.Timestamp("2026-12-24T23:59Z").tz_convert(${JSON.stringify(z)})`]) {
            const r = await cell(await fresh(""), `import pandas as pd\nprint(${code})`);
            const formatting = r.error ? ["/home/pyodide", "/home/pyodide/<unknown>"] : [];
            assert.deepStrictEqual(outside().filter((p) => !formatting.includes(p)), [], code);
        }
        assert.deepStrictEqual(fetched, []);
    } finally { py.FS.open = open; globalThis.fetch = fetch; }
});

test("C5: every admitted attribute, method and operator gives the stock class and plain Python's text", { timeout: 180000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: type(x) is the exact plain class and repr is plain's for every admitted attribute, method call and operator
    const plain = String(py.runPython("plain_c5", { globals: host }));
    const code = `${VALUES_IN}\n${C5_EXPRS.map((e) => `print(str(type(${e})), repr(${e}))`).join("\n")}`;
    const r = await cell(await fresh(""), code);
    assert.strictEqual(r.refused, "");
    assert.strictEqual(r.error, "");
    assert.strictEqual(r.out, plain + "\n");
});

// --- D: outside, text, pins, no-longer-needed, doc ---

test("D1: with the originals put back host-side, text dunders ask while the operators run unchecked", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: the replacements are what makes the operand check exist: with the class's own functions the operators run
    // with no operand check or charge, and only some text dunders are refused by the gate alone
    py.runPython("time_originals(True)", { globals: host });
    try {
        const out = (code, names, budget) => String(py.runPython(`rt_outcome(${JSON.stringify(code)}, ${names}${budget ? ", " + budget : ""})`, { globals: host }));
        const AT = "pd.Timestamp('2026-12-27T10:09:53Z')", DT = "pd.Timedelta('5 days 23:09:53')";
        for (const [v, x] of [["a", AT], ["d", DT]]) {
            for (const code of ["str(x)", "repr(x)", "f'{x}'", "hash(x)"]) {
                assert.match(out(code, `{"x": ${x}}`), /not in dialect/, `${code} on ${v}`);
            }
        }
        // pin: without the wrapper, format with an empty spec runs the class's own __format__; a spec reaches the core's missing name
        for (const x of [AT, DT]) assert.strictEqual(out("format(x, '')", `{"x": ${x}}`), "ran");
        assert.match(out("format(x, '%Y')", `{"x": ${AT}}`), /error KeyError/);
        assert.match(out("format(x, '%Y')", `{"x": ${DT}}`), /error TypeError/);
        // pin: with the originals back, every comparison and arithmetic runs with no operand check
        for (const [x, codes] of [[AT, ["x == y", "x < y", "x - y"]],
            [DT, ["x == y", "x < y", "x + y", "x - y", "x / y", "x // y", "x % y", "divmod(x, y)"]]]) {
            for (const code of codes) assert.strictEqual(out(code, `{"x": ${x}, "y": ${x}}`), "ran", code);
        }
        assert.strictEqual(out("x * y", `{"x": ${DT}, "y": __import__("numpy").arange(100000)}`, 2000), "ran", "an array operand is not charged");
    } finally {
        py.runPython("restricted._ml_time_switch(True)", { globals: host });
    }
    // at setup every name the operators and text dunders name is in the setup's record, replaced by ours on both classes
    const names = JSON.parse(py.runPython(`import json\njson.dumps(sorted(c.__name__ + "." + k for c, k in restricted._ml_time_originals))`, { globals: host }));
    const want = Object.entries(DIALECT_TIME_OPERATORS).flatMap(([c, ops]) => ["__str__", "__repr__", "__hash__", "__format__", ...ops].map((k) => `${c}.${k}`)).sort();
    assert.deepStrictEqual(names, want);
    assert.deepStrictEqual(state(), [38, 0, 0]);
});

test("D2: outside a judged run nothing changes: every admitted operator pair, object-column arithmetic, sort and groupby", { timeout: 180000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: with the classes' own functions, a direct Python operator call for every kind, and pandas' use of them in a cell, equal plain Python's
    const plain = JSON.parse(String(py.runPython("json.dumps(plain_rt)", { globals: host })));
    py.runPython("time_originals(True)", { globals: host });
    let now;
    try {
        now = JSON.parse(String(py.runPython(`import json\njson.dumps({c + "|" + s + "|" + side + "|" + k: rt_plain(c, s, side, k) for c in ("Timestamp", "Timedelta") for s in RT_SYMS[c] for side in ("x", "r") for k in rt_all()})`, { globals: host })));
    } finally {
        py.runPython("restricted._ml_time_switch(True)", { globals: host });
    }
    assert.deepStrictEqual(now, plain);
    const r = await cell(await fresh(""), D2_CODE, false);
    assert.strictEqual(r.error, "");
    assert.strictEqual(r.out, String(py.runPython("plain_d2", { globals: host })));
});

test("D3: text, hashing, pickling and mixing across Timestamp/datetime and Timedelta/timedelta", { timeout: 180000 }, async (t) => {
    if (skip) return t.skip(skip);
    // guards: text and print equal the untouched class's, hashes match the datetime ones, pickle round trips, and an aware
    // datetime as a dict key asks
    const r = await cell(await fresh(""), D3_TEXT, false);
    assert.deepStrictEqual([r.error, r.out], ["", String(py.runPython("plain_d3", { globals: host }))]);
    const h = await cell(await fresh(""), `${VALUES}print(hash(a) == hash(a.to_pydatetime()), hash(d) == hash(d.to_pytimedelta()), {a: 1}[a.to_pydatetime()], len({a, a.to_pydatetime()}))`, false);
    assert.deepStrictEqual([h.error, h.out], ["", "True True 1 1\n"]);
    const mix = await cell(await fresh(`${VALUES}w = a.tz_localize(None)\nx = w.to_pydatetime()`), "print({w: 1}[x], len({w, x}))");
    assert.deepStrictEqual([mix.refused, mix.error, mix.out], ["", "", "1 1\n"]);
    const pk = await cell(await fresh(""), `${VALUES}import pickle\nprint(all(type(y) is type(x) and repr(y) == repr(x) for x in (a, b, n, nat, d, u) for y in [pickle.loads(pickle.dumps(x))]))`, false);
    assert.deepStrictEqual([pk.error, pk.out], ["", "True\n"]);
    const aware = await fresh("import datetime\naw = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)");
    for (const code of ["print({aw: 1}[aw])", "print(hash(aw))"]) {
        const a = await cell(aware, code);
        assert.match(a.refused, /not in dialect/, code);
        assert.strictEqual(a.out, "", code);
    }
});

test("D4 pins: NaT on the left of every operator, NaT on the right, nan, comparisons and hash of an aware datetime", { timeout: 240000 }, async (t) => {
    // pin: a + pd.NaT asks while a - pd.NaT runs
    await asks(t, ["a + pd.NaT"], /NaTType/);
    await same(t, ["a - pd.NaT", "d * float('nan')", "a == 1", "d == None"]);
    // pin: pd.NaT on the left of every operator with each class on the right gives plain Python's result or error, or asks
    await same(t, NAT_LEFT);
});

test("D5: the spec's timestamp section states the invariant, the zone rule, the ISO-only constructor and the asks table", { timeout: 30000 }, () => {
    const doc = fs.readFileSync(path.resolve(import.meta.dirname, "../docs/spec/PYTHON_DIALECT.md"), "utf8");
    assert.ok(doc.includes("No value of a class the dialect does not know can be an operand inside: a cell cannot define a class, a name holding such a value asks when it is read"));
    assert.ok(doc.includes("`tz=` takes a fixed offset, an `Area/Name` text or an exact stock zone object; any other asks."));
    assert.ok(doc.includes("A constructor reads ISO date texts only, so `pd.Timestamp(\"Dec 24 2026\")` asks, and `now`, `today` and `utcnow` ask."));
    assert.ok(doc.includes("| any cell after an approved cell replaced one of the functions the setup covers |"));
    assert.ok(doc.includes("| any cell after an approved cell called `zoneinfo.reset_tzpath` | a zone text would be looked up in other folders |"));
    assert.ok(doc.includes("In a worker no approved cell ran in, a zone text opens no file outside the library folder."));
    assert.ok(doc.includes("src/python/python-dialect-timestamp.ts"));
    assert.ok(!/pytz|dateutil|tzdata/.test(doc), "the spec names no refused zone library");
    // the row list's constants are the ones the setup records
    assert.ok(Object.keys(DIALECT_TIME_ATTRIBUTES).length === 2 && Object.keys(DIALECT_TIME_METHODS).length === 2);
    assert.deepStrictEqual(Object.keys(DIALECT_TIME_OPERATORS).sort(), ["Timedelta", "Timestamp"]);
});
