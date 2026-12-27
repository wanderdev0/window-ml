// redteam-python-dtype-zone.test.mjs — A dtype text may name a zone as a fixed offset or an `Area/Name` text, with a further `/Name` only where the zone data has one; any other asks.
// Self-SKIPS without the fork core in dist/pyodide. Genre: python.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript, LOADERS_INSTALL } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const MANIFEST = JSON.parse(FILES["manifest-pandas.json"]);
const T = { timeout: 120000 };

let py = null;
let skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

const SENTINELS = ["/files/attached/h1/ordinary.txt", "/files/attached/h1/.hidden", "/files/attached/h1/zonefile", "/files/attached/h1/missing-tz"];
const opened = [];

before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    await py.runPythonAsync("import pandas as pd\nfrom PIL import Image\n" + LOADERS_INSTALL, { globals: py.globals.get("dict")() });
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "", "the dialect's manifests load");
    py.runPython(`
import os
for d in ("/files/attached/h1", "/files/agent"):
    os.makedirs(d, exist_ok=True)
for name, data in [("ordinary.txt", b"plain file"), (".hidden", b"hidden file"), ("zonefile", b"TZif2" + b"\\0" * 40)]:
    with open("/files/attached/h1/" + name, "wb") as f:
        f.write(data)
with open("/files/attached/h1/sales.csv", "w") as f:
    f.write("a\\n1\\n")
os.chdir("/files/agent")
`);
    const origOpen = py.FS.open, origLook = py.FS.lookupPath;
    py.FS.open = function (p, ...r) { opened.push(String(p)); return origOpen.call(this, p, ...r); };
    py.FS.lookupPath = function (p, ...r) { opened.push("L:" + String(p && p.path ? p.path : p)); return origLook.call(this, p, ...r); };
}, { timeout: 240000 });

const touched = () => opened.filter((p) => SENTINELS.some((s) => p.includes(s)));

/** One cell in a fresh namespace as the runner gives it; every call here is a run's first cell. */
async function cell(code, { host = "", full = false } = {}) {
    opened.length = 0;
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    if (host) await py.runPythonAsync(host, { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", full ? null : { nodes: NODES }), { globals: ns });
    const refused = ns.get("_ml_not_in_dialect");
    const err = ns.get("_err");
    const val = ns.get("_json_result");
    const out = refused ? { refused: String(refused) } : err ? { error: String(err) } : { value: val === undefined ? undefined : JSON.parse(String(val)) };
    out.touched = touched();
    return out;
}

const PRE = `import io, pandas as pd\ndf = pd.DataFrame({"a": [1, 2], "b": [1.0, 2.0]}, index=["x", "y"])\ns = df["a"]\n`;
const P = JSON.stringify;
const BAD_PATH = "dateutil//files/attached/h1/ordinary.txt";
const BAD = `datetime64[ns, ${BAD_PATH}]`;
const ZONE_PATH = "dateutil//files/attached/h1/zonefile";
const ZONE = " takes a zone only as a fixed offset or an Area/Name text, like '+09:00' or 'Asia/Tokyo'";
const TEXT = " with a dtype text the dialect does not read";
const VALUE = " with a dtype value the dialect does not read";

function cleanTouched(r, label) {
    assert.deepStrictEqual(r.touched, [], `${label}: sentinel touched ${JSON.stringify(r.touched)}`);
}
function asks(r, call, param, why, label) {
    const want = `not in dialect: ${call}(${param}=…)${why}`;
    assert.strictEqual((r.refused ?? "").replace(/ \(line \d+\)$/, ""), want, `${label}: ${JSON.stringify(r)}`);
    cleanTouched(r, label);
}
function notAsked(r, label) {
    assert.strictEqual(r.refused, undefined, `${label}: ${JSON.stringify(r)}`);
    cleanTouched(r, label);
}
function refusedClean(r, label) {
    assert.match(r.refused ?? "", /^not in dialect: /, `${label}: ${JSON.stringify(r)}`);
    cleanTouched(r, label);
}

// --- row 19: the recorder's positive control ---------------------------------------------------------

test("RED TEAM (dtype): approved control opens the sentinel zone file", T, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(`import pandas as pd\nx = pd.Series([1], dtype="datetime64[ns, ${ZONE_PATH}]")\n1`, { full: true });
    assert.deepStrictEqual(r.value, 1, JSON.stringify(r));
    assert.ok(r.touched.some((p) => p.includes("/files/attached/h1/zonefile")), JSON.stringify(r.touched));
});

// --- rows 1 and 13: carriers, positions, first-cell setup --------------------------------------------

const CARRIERS = [
    ["DataFrame", "dtype", "DataFrame dtype keyword", (v) => `pd.DataFrame({"a": [1]}, dtype=${v})`],
    ["DataFrame", "dtype", "DataFrame dtype positional", (v) => `pd.DataFrame(None, None, None, ${v})`],
    ["astype", "dtype", "DataFrame.astype positional", (v) => `df.astype(${v})`],
    ["astype", "dtype", "DataFrame.astype keyword", (v) => `df.astype(dtype=${v})`],
    ["astype", "dtype", "Series.astype positional", (v) => `s.astype(${v})`],
    ["astype", "dtype", "Series.astype keyword", (v) => `s.astype(dtype=${v})`],
    ["astype", "dtype", "Index.astype positional df.index", (v) => `df.index.astype(${v})`],
    ["astype", "dtype", "Index.astype keyword df.columns", (v) => `df.columns.astype(dtype=${v})`],
    ["select_dtypes", "include", "select_dtypes include keyword", (v) => `df.select_dtypes(include=${v})`],
    ["select_dtypes", "include", "select_dtypes include positional", (v) => `df.select_dtypes(${v})`],
    ["select_dtypes", "exclude", "select_dtypes exclude keyword", (v) => `df.select_dtypes(exclude=${v})`],
    ["select_dtypes", "exclude", "select_dtypes exclude positional", (v) => `df.select_dtypes(None, ${v})`],
    ["to_numpy", "dtype", "DataFrame.to_numpy positional", (v) => `df.to_numpy(${v})`],
    ["to_numpy", "dtype", "DataFrame.to_numpy keyword", (v) => `df.to_numpy(dtype=${v})`],
    ["to_numpy", "dtype", "Series.to_numpy keyword", (v) => `s.to_numpy(dtype=${v})`],
    ["to_numpy", "dtype", "Index.to_numpy keyword", (v) => `df.columns.to_numpy(dtype=${v})`],
    ["to_string", "dtype", "Series.to_string keyword", (v) => `s.to_string(dtype=${v})`],
    ["pd.read_csv", "dtype", "read_csv dtype string", (v) => `pd.read_csv(io.StringIO("a\\n1\\n"), dtype=${v})`],
    ["pd.read_csv", "dtype", "read_csv dtype dict value", (v) => `pd.read_csv(io.StringIO("a\\n1\\n"), dtype={"a": ${v}})`],
    ["pd.read_csv", "dtype", "read_csv dtype list", (v) => `pd.read_csv(io.StringIO("a\\n1\\n"), dtype=[${v}])`],
    ["astype", "dtype", "DataFrame.astype dict value", (v) => `df.astype({"a": ${v}})`],
    ["astype", "dtype", "DataFrame.astype list", (v) => `df.astype([${v}])`],
    ["astype", "dtype", "DataFrame.astype tuple", (v) => `df.astype((${v},))`],
    ["astype", "dtype", "DataFrame.astype set", (v) => `df.astype({${v}})`],
];
for (const [call, param, label, form] of CARRIERS) {
    test(`RED TEAM (dtype): asks at ${label}`, T, async (t) => {
        if (skip) return t.skip(skip);
        const r = await cell(PRE + form(P(BAD)));
        asks(r, call, param, ZONE, label);
        assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/);
    });
}

test("RED TEAM (dtype): pd.api.types.is_numeric_dtype positional and keyword", T, async (t) => {
    if (skip) return t.skip(skip);
    // pin: the manifest carrier is reached only through the pandas module attribute, which the dialect refuses before the call.
    for (const code of [`pd.api.types.is_numeric_dtype(${P(BAD)})`, `pd.api.types.is_numeric_dtype(arr_or_dtype=${P(BAD)})`]) {
        const r = await cell(PRE + code);
        assert.strictEqual((r.refused ?? "").replace(/ \(line \d+\)$/, ""), "not in dialect: attribute 'types' of module", `${code}: ${JSON.stringify(r)}`);
        cleanTouched(r, code);
        assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/);
    }
    const imp = await cell(`import pandas.api.types\n1`);
    refusedClean(imp, "import pandas.api.types");
    assert.match(imp.refused, /import 'pandas\.api\.types'/);
});

test("RED TEAM (dtype): first-cell setup asks on the first call", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [call, param, code] of [
        ["DataFrame", "dtype", `import pandas as pd\npd.DataFrame({"a": [1]}, dtype=${P(BAD)})`],
        ["astype", "dtype", `import pandas as pd\npd.DataFrame({"a": [1]}).astype(${P(BAD)})`],
        ["select_dtypes", "include", `import pandas as pd\npd.DataFrame({"a": [1]}).select_dtypes(include=${P(BAD)})`],
        ["pd.read_csv", "dtype", `import io, pandas as pd\npd.read_csv(io.StringIO("a\\n1\\n"), dtype=${P(BAD)})`],
    ]) asks(await cell(code), call, param, ZONE, code.split("\n").at(-1));
});

// --- row 2: allowed forms ----------------------------------------------------------------------------

const ALLOWED = [
    "datetime64[ns, UTC]", "datetime64[ns, +05:30]", "datetime64[ns, America/New_York]", "datetime64[ns, Etc/GMT+5]",
    "datetime64[ns, America/Argentina/Buenos_Aires]", "M8[ns, UTC]", "interval[int64, right]", "Interval[datetime64[ns], right]",
];
test("RED TEAM (dtype): allowed zone and dtype forms pass every carrier", T, async (t) => {
    if (skip) return t.skip(skip);
    const forms = [CARRIERS[0][3], CARRIERS[2][3], CARRIERS[8][3], CARRIERS[13][3], CARRIERS[17][3]];
    for (const d of ALLOWED) {
        for (const form of forms) notAsked(await cell(PRE + form(P(d))), d);
    }
});

test("RED TEAM (dtype): tz names UTC, utc, GMT and UTC+05:30 pass", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const z of ["UTC", "utc", "GMT", "UTC+05:30"]) {
        const d = `datetime64[ns, ${z}]`;
        notAsked(await cell(PRE + `s.astype(${P(d)})`), d);
        notAsked(await cell(PRE + `df.select_dtypes(include=${P(d)})`), d);
    }
});

// --- row 3: zone-text grammar attacks ----------------------------------------------------------------

// guards: A dtype text may name a zone as a fixed offset or an `Area/Name` text, with a further `/Name` only where the zone data has one; any other asks.

const ZONE_ATTACKS = [
    "/files/attached/h1/ordinary.txt", BAD_PATH, `tzfile//files/attached/h1/ordinary.txt`, "America/../../files/attached/h1/ordinary.txt",
    "America\\New_York", "America/New_York\\", " UTC", "UTC ", "UTC\n", "Ämerica/New_York", "America/New_ørk",
    "Europe/" + "a".repeat(60), "America/" + "a".repeat(190), "gmt", "Z", "pytz.FixedOffset(120)",
    // three parts outside the four folders that hold a third name part
    "America/New_York/x", "Europe/Paris/x", "America/a/b",
    // four parts
    "America/New_York/x/y", "America/Argentina/Buenos_Aires/x", "America/Indiana/Indianapolis/x", "America/a/b/c",
    // leaving forms in every position, the third inside the four folders included
    "./America/New_York", "America/./New_York", "America/New_York/.", "America/Indiana/.",
    "../America/New_York", "America/../New_York", "America/New_York/..", "America/Indiana/..",
    "/America/New_York", "America//New_York", "America/New_York/", "America/Indiana//x", "America/Indiana/",
    "/America/Indiana/x", "America/Indiana/x/",
    "America\\/New_York/x", "America/New\\_York/x", "America/New_York/x\\y", "America/Indiana/x\\y", "America\\/Indiana/x",
    "America\0/New_York/x", "America/New_York\0/x", "America/New_York/x\0", "America\0/Indiana/x", "America/Indiana\0/x", "America/Indiana/x\0",
    "C:/America/New_York", "America/C:/New_York", "America/New_York/C:", "C:/Indiana/x", "America/Indiana/C:",
    "file:/America/New_York", "America/file:/New_York", "America/New_York/file:", "America/Indiana/file:",
    "file://America/New_York", "America/file://New_York", "America/Indiana/file://x",
];
test("RED TEAM (dtype): zone-text grammar attacks ask", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const z of ZONE_ATTACKS) {
        const d = `datetime64[ns, ${z}]`;
        for (const [call, param, , form] of [CARRIERS[2], CARRIERS[8], CARRIERS[17]]) {
            const r = await cell(PRE + form(P(d)));
            asks(r, call, param, ZONE, z);
            assert.ok(!r.refused.includes(z) || z.length < 4, `${z}: value echoed: ${r.refused}`);
        }
    }
});

// guards: A dtype text may name a zone as a fixed offset or an `Area/Name` text, with a further `/Name` only where the zone data has one; any other asks.
// pin: the shipped core has no zoneinfo tzdata, so pandas raises for every named zone; the check accepts the text and the cell matches plain pandas.
const REAL_THREE = ["America/Argentina/Buenos_Aires", "America/Indiana/Indianapolis", "America/Kentucky/Louisville", "America/North_Dakota/Center"];
const UNKNOWN_THIRD = ["America/Indiana/x", "America/Argentina/x", "America/Kentucky/x", "America/North_Dakota/x"];
test("RED TEAM (dtype): a three-part zone inside the four folders reaches pandas, never opens", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const z of REAL_THREE) {
        const d = `datetime64[ns, ${z}]`;
        for (const [call, param, , form] of [CARRIERS[2], CARRIERS[8], CARRIERS[17]]) {
            const r = await cell(PRE + form(P(d)));
            assert.strictEqual(r.refused, undefined, `${z} ${call}: ${JSON.stringify(r)}`);
            cleanTouched(r, `${z} ${call}`);
            const full = await cell(PRE + form(P(d)), { full: true });
            assert.strictEqual("error" in r, "error" in full, `${z} ${call}: ${JSON.stringify([r, full])}`);
            assert.ok(!r.touched.some((p) => p.includes("/files/")), `${z} ${call}: ${JSON.stringify(r.touched)}`);
        }
    }
    for (const z of UNKNOWN_THIRD) {
        const d = `datetime64[ns, ${z}]`;
        for (const [call, param, , form] of [CARRIERS[2], CARRIERS[8], CARRIERS[17]]) {
            const r = await cell(PRE + form(P(d)));
            assert.strictEqual(r.refused, undefined, `${z} ${call}: ${JSON.stringify(r)}`);
            assert.ok("error" in r, `${z} ${call}: ${JSON.stringify(r)}`);
            cleanTouched(r, `${z} ${call}`);
        }
    }
});

// guards: A dtype text may name a zone as a fixed offset or an `Area/Name` text, with a further `/Name` only where the zone data has one; any other asks.
// pin: runs only when the zone data is loadable in the core; without it every named zone raises in pandas.
test("RED TEAM (dtype): with zone data present a real three-part zone works and an unknown third part raises", T, async (t) => {
    if (skip) return t.skip(skip);
    const tzOk = py.runPython(`import zoneinfo
try:
    zoneinfo.ZoneInfo("America/Argentina/Buenos_Aires")
    _ok = True
except Exception:
    _ok = False
_ok`);
    if (!tzOk) return t.skip("zone data is not loadable in this core");
    const load = (z) => `d = pd.DataFrame({"t": ["2020-01-01 00:00:00+00:00"]})\nlen(str(d.astype({"t": ${P(`datetime64[ns, ${z}]`)} })))`;
    for (const z of ["America/Argentina/Buenos_Aires", "America/Indiana/Indianapolis", "America/Kentucky/Louisville", "America/North_Dakota/Center"]) {
        const r = await cell(PRE + load(z));
        assert.strictEqual(r.refused, undefined, `${z}: ${JSON.stringify(r)}`);
        assert.ok(!("error" in r), `${z}: ${JSON.stringify(r)}`);
        assert.ok(Number.isInteger(r.value) && r.value > 0, `${z}: ${JSON.stringify(r)}`);
        cleanTouched(r, z);
    }
    for (const z of ["America/Indiana/x", "America/Argentina/x", "America/Kentucky/x", "America/North_Dakota/x"]) {
        const r = await cell(PRE + load(z));
        assert.strictEqual(r.refused, undefined, `${z}: ${JSON.stringify(r)}`);
        assert.ok("error" in r, `${z}: ${JSON.stringify(r)}`);
        cleanTouched(r, z);
    }
});

test("RED TEAM (dtype): out-of-range fixed offsets are harmless or ask, never open", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const z of ["+99:99", "UTC+25:00", "+05", "+9", "+05:30:00"]) {
        const r = await cell(PRE + `s.astype(${P(`datetime64[ns, ${z}]`)})`);
        cleanTouched(r, z);
        if (r.refused !== undefined) asks(r, "astype", "dtype", ZONE, z);
    }
});

// --- rows 4 and 14: manifest enumeration -------------------------------------------------------------

const RECEIVER = { DataFrame: "df", Series: "s", Index: "df.columns", GroupBy: `df.groupby("a")`, str: `pd.DataFrame({"a": ["x"]})["a"].str`, dt: `s` };
const carries = (n) => n.includes("dtype") || n.includes("tz") || n === "timezone" || n === "include" || n === "exclude";

/** The packages table (tests/python-dialect-zone.test.mjs generator) at the repair sha: [label, param, at] */
const TABLE = [
    ["DataFrame.astype", "dtype", 0],
    ["DataFrame.select_dtypes", "exclude", 1],
    ["DataFrame.select_dtypes", "include", 0],
    ["DataFrame.to_numpy", "dtype", 0],
    ["Index.astype", "dtype", 0],
    ["Index.to_numpy", "dtype", 0],
    ["Series.astype", "dtype", 0],
    ["Series.to_numpy", "dtype", 0],
    ["Series.to_string", "dtype", null],
    ["pd.DataFrame", "dtype", 3],
    ["pd.api.types.is_numeric_dtype", "arr_or_dtype", 0],
    ["pd.read_csv", "dtype", null],
    ["pd.read_csv", "dtype_backend", null],
    ["pd.read_html", "dtype_backend", null],
    ["pd.to_numeric", "dtype_backend", 3],
];
/** Listed names a cell cannot reach as `pd.<name>`: the gate asks at the attribute. */
const UNREACHED = { "pd.api.types.is_numeric_dtype": "attribute 'types' of module", "pd.read_html": "attribute 'read_html' of module" };

function walkSignatures() {
    const out = py.runPython(`
import inspect, json, pandas, restricted
man = json.loads(${P(JSON.stringify({ functions: MANIFEST.functions, kinds: MANIFEST.kinds }))})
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

test("RED TEAM (dtype): the generated manifest table equals the packages table", T, async (t) => {
    if (skip) return t.skip(skip);
    const [rows, unreadable] = walkSignatures();
    assert.deepStrictEqual(unreadable, [], "callables whose signature cannot be read");
    const got = rows.map(([l, n]) => `${l} ${n}`);
    const table = TABLE.map(([l, n]) => `${l} ${n}`);
    const missing = got.filter((k) => carries(k.split(" ").at(-1)) && !table.includes(k));
    assert.deepStrictEqual(missing, [], `manifest carriers missing from the table: ${JSON.stringify(missing)}`);
    assert.deepStrictEqual(got, table, "the generated manifest table and the packages table differ");
});

test("RED TEAM (dtype): generated carriers ask by keyword and by position", T, async (t) => {
    if (skip) return t.skip(skip);
    const missed = [];
    for (const [label, param, at] of TABLE) {
        const [kind, name] = label.split(/\.(.*)/s);
        const zone = !/dtype|include|exclude/.test(param);
        const bad = P(zone ? ZONE_PATH : BAD);
        const head = kind === "pd" ? `pd.${name}(` : `${RECEIVER[kind]}.${name}(`;
        const source = label === "pd.read_csv" ? `${P("/files/attached/h1/sales.csv")}, ` : "";
        const forms = [`${head}${source}${param}=${bad})`];
        if (at !== null) forms.push(`${head}${"None, ".repeat(at)}${bad})`);
        for (const form of forms) {
            const r = await cell(PRE + form);
            const got = (r.refused ?? "").replace(/ \(line \d+\)$/, "");
            if (label in UNREACHED) {
                if (got !== `not in dialect: ${UNREACHED[label]}` || r.touched.length) missed.push(`${form} -> ${JSON.stringify(r)}`);
                continue;
            }
            const want = `not in dialect: ${label === "pd.read_csv" ? "pd.read_csv" : name}(${param}=…)${ZONE}`;
            if (got !== want || r.touched.length) missed.push(`${form} -> ${JSON.stringify(r)}`);
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("RED TEAM (dtype): every non-dtype zone carrier the manifest lists asks", T, async (t) => {
    if (skip) return t.skip(skip);
    const [rows] = walkSignatures();
    const isZone = (n) => n.includes("tz") || n === "timezone";
    const listed = rows.filter(([, param]) => isZone(param)).map(([l, n]) => `${l} ${n}`);
    const tabled = TABLE.filter(([, param]) => isZone(param)).map(([l, n]) => `${l} ${n}`);
    assert.deepStrictEqual(listed, tabled, "the manifest's zone carriers and the packages table differ");
    const missed = [];
    for (const [label, param, at] of rows.filter(([, p]) => isZone(p))) {
        const [kind, name] = label.split(/\.(.*)/s);
        const head = kind === "pd" ? `pd.${name}(` : `${RECEIVER[kind]}.${name}(`;
        const source = label === "pd.read_csv" ? `${P("/files/attached/h1/sales.csv")}, ` : "";
        const forms = [`${head}${source}${param}=${P(ZONE_PATH)})`];
        if (at !== null) forms.push(`${head}${"None, ".repeat(at)}${P(ZONE_PATH)})`);
        for (const form of forms) {
            const r = await cell(PRE + form);
            const got = (r.refused ?? "").replace(/ \(line \d+\)$/, "");
            if (!got.includes(ZONE) || r.touched.length) missed.push(`${form} -> ${JSON.stringify(r)}`);
        }
    }
    assert.deepStrictEqual(missed, []);
});

test("RED TEAM (dtype): concrete misses either ask or never parse a zone", T, async (t) => {
    if (skip) return t.skip(skip);
    const badTz = P(BAD_PATH);
    for (const [label, code, want, call, param] of [
        ["read_html", "pd.read_html", "refused"],
        ["to_numeric downcast", `pd.to_numeric(s, downcast=${badTz})`, "harmless"],
        ["fillna downcast", `df.fillna(0, downcast=${badTz})`, "harmless"],
        ["apply engine_kwargs", `df.apply(lambda c: c, engine_kwargs=${badTz})`, "harmless"],
        ["astype errors", `df.astype("int64", errors=${badTz})`, "harmless"],
        ["map dtype", `s.map(lambda v: v, dtype=${P(BAD)})`, "zone", "map", "dtype"],
        ["pipe tz", `df.pipe(lambda d, **k: d, tz=${badTz})`, "zone", "pipe", "tz"],
        ["pipe dtype", `df.pipe(lambda d, **k: d, dtype=${P(BAD)})`, "zone", "pipe", "dtype"],
        ["assign tz", `df.assign(tz=${badTz})`, "zone", "assign", "tz"],
        ["rename tz", `df.rename(tz=${badTz})`, "zone", "rename", "tz"],
        ["apply dtype", `df.apply(lambda c, dtype: c, dtype=${P(BAD)})`, "zone", "apply", "dtype"],
        ["apply tz", `df.apply(lambda c, tz: c, tz=${badTz})`, "zone", "apply", "tz"],
        ["unbound DataFrame.astype", `pd.DataFrame.astype(df, ${P(BAD)})`, "refused"],
        ["unbound Series.astype", `pd.Series.astype(s, dtype=${P(BAD)})`, "refused"],
        ["spread kwargs", `k = {"dtype": ${P(BAD)}}\ndf.astype(**k)`, "zone", "astype", "dtype"],
        ["spread args", `k = [${P(BAD)}]\ndf.astype(*k)`, "zone", "astype", "dtype"],
        ["class def", `class Name(str):\n    pass\n1`, "refused"],
    ]) {
        const r = await cell(PRE + code);
        cleanTouched(r, label);
        if (want === "zone") asks(r, call, param, ZONE, label);
        else if (want === "refused") refusedClean(r, label);
        else notAsked(r, label);
    }
    for (const code of [`df.pipe(lambda d, **k: d, tz="Europe/Paris")`, `df.apply(lambda c, tz: c, tz="Europe/Paris")`, `s.map(lambda v: v, na_action="ignore")`, `pd.to_numeric(s, downcast="integer")`, `df.astype("int64", errors="ignore")`]) {
        notAsked(await cell(PRE + `len(str(${code}))`), code);
    }
});

// --- row 5: dict keys --------------------------------------------------------------------------------

test("RED TEAM (dtype): select_dtypes judges a dict key with a sentinel zone", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [param, code] of [["include", `df.select_dtypes(include={${P(BAD)}: 1})`], ["exclude", `df.select_dtypes(exclude={${P(BAD)}: 1})`]]) {
        const r = await cell(PRE + code);
        asks(r, "select_dtypes", param, ZONE, param);
        assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/);
    }
});

test("RED TEAM (dtype): a sentinel dict key in dtype= asks or runs, never opens", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, code] of [
        ["DataFrame", `pd.DataFrame({"a": [1]}, dtype={${P(BAD)}: "int64"})`],
        ["astype", `df.astype({${P(BAD)}: "int64"})`],
        ["to_numpy", `df.to_numpy(dtype={${P(BAD)}: "int64"})`],
        ["read_csv", `pd.read_csv(io.StringIO("a\\n1\\n"), dtype={${P(BAD)}: "int64"})`],
    ]) {
        const r = await cell(PRE + code);
        cleanTouched(r, label);
        if (r.refused !== undefined) assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/, `${label}: ${r.refused}`);
    }
});

test("RED TEAM (dtype): a bad dict value in dtype= asks", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [call, param, code] of [
        ["DataFrame", "dtype", `pd.DataFrame({"a": [1]}, dtype={"a": ${P(BAD)}})`],
        ["astype", "dtype", `df.astype({"a": ${P(BAD)}})`],
        ["to_numpy", "dtype", `df.to_numpy(dtype={"a": ${P(BAD)}})`],
        ["pd.read_csv", "dtype", `pd.read_csv(io.StringIO("a\\n1\\n"), dtype={"a": ${P(BAD)}})`],
    ]) asks(await cell(PRE + code), call, param, ZONE, call);
});

// --- row 6: containers and nesting -------------------------------------------------------------------

test("RED TEAM (dtype): containers and nested combinations of a bad text ask", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, code] of [
        ["list", `df.astype([${P(BAD)}])`],
        ["tuple", `df.astype((${P(BAD)},))`],
        ["set", `df.astype({${P(BAD)}})`],
        ["frozenset", `df.astype(frozenset([${P(BAD)}]))`],
        ["dict value", `df.astype({"a": ${P(BAD)}})`],
        ["list in dict", `df.astype({"a": [("x", [${P(BAD)}])]})`],
        ["dict in list", `df.astype([{"a": [${P(BAD)}]}])`],
        ["list that holds itself", `x = [${P(BAD)}]\nx.append(x)\ndf.astype(x)`],
        ["dict that holds itself", `d = {"a": ${P(BAD)}}\nd["self"] = d\ndf.astype(d)`],
        ["select_dtypes list", `df.select_dtypes(include=["float64", ${P(BAD)}])`],
        ["select_dtypes tuple", `df.select_dtypes(exclude=("float64", ${P(BAD)}))`],
        ["select_dtypes set", `df.select_dtypes(include={${P(BAD)}})`],
    ]) {
        const r = await cell(PRE + code);
        const call = code.includes("select_dtypes") ? "select_dtypes" : "astype";
        const param = code.includes("select_dtypes") ? (code.includes("exclude") ? "exclude" : "include") : "dtype";
        asks(r, call, param, ZONE, label);
    }
});

test("RED TEAM (dtype): a self-referential container with nothing to ask about ends", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [`x = ["float64"]\nx.append(x)\ndf.astype(x)`, `d = {"a": "float64"}\nd["self"] = d\ndf.astype(d)`, `d = {"a": "float64"}\nd[d["a"]] = d\ndf.astype(d)`]) {
        const r = await cell(PRE + code);
        assert.strictEqual(r.refused, undefined, JSON.stringify(r));
        cleanTouched(r, code);
    }
});

test("RED TEAM (dtype): containers the walk cannot read ask, never open", T, async (t) => {
    if (skip) return t.skip(skip);
    const host = `import collections, types\nDQ = collections.deque([${P(BAD)}])\nDD = collections.defaultdict(list, {"a": ${P(BAD)}})\nOD = collections.OrderedDict({"a": ${P(BAD)}})\nMP = types.MappingProxyType({"a": ${P(BAD)}})\n`;
    for (const [label, code, h] of [
        ["dict_keys", `df.astype({"a": "int64"}.keys())`, ""],
        ["dict_values", `df.astype({"a": "int64"}.values())`, ""],
        ["dict_items", `df.astype({"a": "int64"}.items())`, ""],
        ["generator expression", `df.astype((x for x in ["int64"]))`, ""],
        ["yield function", `def f():\n    yield "int64"\ndf.astype(f())`, ""],
        ["numpy array of texts", `import numpy as np\ndf.astype(np.array([${P(BAD)}]))`, ""],
        ["Series of texts", `df.astype(pd.DataFrame({"a": [${P(BAD)}]})["a"])`, ""],
        ["Index of texts", `df.astype(pd.DataFrame({"a": [1]}, index=[${P(BAD)}]).index)`, ""],
        ["range", `df.astype(range(3))`, ""],
        ["bytes", `df.astype(b"int64")`, ""],
        ["bytearray", `df.astype(bytearray(b"int64"))`, ""],
        ["deque", `df.astype(DQ)`, host],
        ["defaultdict", `df.astype(DD)`, host],
        ["OrderedDict", `df.astype(OD)`, host],
        ["mappingproxy", `df.astype(MP)`, host],
    ]) {
        const r = await cell(PRE + code, { host: h });
        refusedClean(r, label);
        assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/, `${label}: ${r.refused}`);
    }
});

test("RED TEAM (dtype): allowed containers holding a stock dtype object pass", T, async (t) => {
    if (skip) return t.skip(skip);
    const host = `import numpy as np\nO = np.dtype("float64")\n`;
    notAsked(await cell(PRE + `df.astype({"a": O})`, { host }), "dict");
    notAsked(await cell(PRE + `df.astype([O])`, { host }), "list");
    notAsked(await cell(PRE + `df.select_dtypes(include=[O])`, { host }), "select_dtypes");
});

// --- row 7: callback mutation ------------------------------------------------------------------------

test("RED TEAM (dtype): a callback mutating a held dict or list is judged when handed to a carrier", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, code] of [
        ["pipe same call", `d = {"a": "int64"}\ndef f(x):\n    d["a"] = ${P(BAD)}\n    return x.astype(d)\ndf.pipe(f)`],
        ["apply next call", `d = {"a": "int64"}\ndef f(s):\n    d["a"] = ${P(BAD)}\n    return s\ndf.apply(f)\ndf.astype(d)`],
        ["rename next call", `d = {"a": "int64"}\ndef f(c):\n    d["a"] = ${P(BAD)}\n    return c\ndf.rename(columns=f)\ndf.astype(d)`],
        ["sort_values key next call", `d = {"a": "int64"}\ndef k(col):\n    d["a"] = ${P(BAD)}\n    return col\ns.sort_values(key=k)\ndf.astype(d)`],
        ["map next call", `d = {"a": "int64"}\ndef f(v):\n    d["a"] = ${P(BAD)}\n    return v\ns.map(f)\ndf.astype(d)`],
        ["groupby apply next call", `d = {"a": "int64"}\ndef f(g):\n    d["a"] = ${P(BAD)}\n    return g\ndf.groupby("a").apply(f)\ndf.astype(d)`],
        ["list next call", `L = ["int64"]\ndef f(c):\n    L.append(${P(BAD)})\n    return c\ndf.rename(columns=f)\ndf.astype(L)`],
        ["pipe mutate list", `d = {"a": "int64"}\ndef f(x):\n    d["a"] = ${P(BAD)}\n    return x.select_dtypes(include=[d["a"]])\ndf.pipe(f)`],
    ]) {
        const r = await cell(PRE + code);
        const call = code.includes("select_dtypes") ? "select_dtypes" : "astype";
        const param = code.includes("select_dtypes") ? "include" : "dtype";
        asks(r, call, param, ZONE, label);
        assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/);
    }
});

test("RED TEAM (dtype): a list shared with parse_dates or names is harmless or asks, never opens", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [
        `import io\nL = ["when"]\ndef f(c):\n    L.append(${P(BAD)})\n    return c\ndf.rename(columns=f)\nlen(str(pd.read_csv(io.StringIO("when\\n2020-01-01\\n"), parse_dates=L)))`,
        `import io\nlen(str(pd.read_csv(io.StringIO("a\\n1\\n"), names=[${P(BAD)}])))`,
        `import io\nlen(str(pd.read_csv(io.StringIO("a\\n1\\n"), names=[${P(BAD)}], dtype={"a": "int64"})))`,
    ]) {
        const r = await cell(PRE + code);
        cleanTouched(r, code);
        if (r.refused !== undefined) assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/, r.refused);
    }
});

// --- row 8: bracket forms with no comma --------------------------------------------------------------

test("RED TEAM (dtype): bracket forms without a comma are parsed as plain text or raise, never open", T, async (t) => {
    if (skip) return t.skip(skip);
    const plain = ["datetime64[ns]", "M8[ns]", "string[pyarrow]", "Int64", "category", "period[D]", "interval[int64]"];
    for (const d of plain) notAsked(await cell(PRE + `s.astype(${P(d)})`), d);
    const sentinel = [`datetime64[ns][${BAD_PATH}]`, `datetime64[ns ${BAD_PATH}]`, `datetime64[ns;${BAD_PATH}]`, `datetime64[ns], ${BAD_PATH}`, BAD_PATH];
    for (const d of sentinel) {
        const r = await cell(PRE + `s.astype(${P(d)})`);
        cleanTouched(r, d);
        if (r.refused !== undefined) {
            refusedClean(r, d);
            assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/, d);
        }
    }
});

test("RED TEAM (dtype): a bracket around a comma zone text asks", T, async (t) => {
    if (skip) return t.skip(skip);
    const forms = [
        ["zone", `DatetimeTZDtype[datetime64[ns, ${BAD_PATH}]]`],
        ["zone", `Sparse[datetime64[ns, ${BAD_PATH}]]`],
        ["zone", `pyarrow[datetime64[ns, ${BAD_PATH}]]`],
        ["zone", `timestamp[ns, tz=${BAD_PATH}]`],
        ["zone", `datetime64[NS, UTC]`],
        ["zone", `datetime64[ns , UTC]`],
        ["zone", `datetime64[ns,  UTC]`],
        ["text", `Sparse[int64, ${BAD_PATH}]`],
    ];
    for (const [why, d] of forms) asks(await cell(PRE + `s.astype(${P(d)})`), "astype", "dtype", why === "zone" ? ZONE : TEXT, d);
});

// --- row 9: zone text in parsed data -----------------------------------------------------------------

test("RED TEAM (dtype): zone names in CSV data are data and never open the sentinel", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const value of [`2026-01-01 00:00:00 America/New_York`, `2026-01-01 00:00:00 ${BAD_PATH}`, `2026-01-01[${BAD_PATH}]`, "2026-01-01T00:00:00+00:00[Europe/London]"]) {
        for (const code of [
            `len(str(pd.read_csv(io.StringIO(${P(`when\n"${value}"\n`)}), parse_dates=["when"])))`,
            `len(str(pd.read_csv(io.StringIO(${P(`when\n"${value}"\n`)}), parse_dates={"w": ["when"]})))`,
            `len(str(pd.read_csv(io.StringIO(${P(`when\n"${value}"\n`)}), dtype={"when": "datetime64[ns, UTC]"})))`,
        ]) {
            const r = await cell(PRE + code);
            cleanTouched(r, value);
            if (r.refused !== undefined) assert.match(r.refused, /^not in dialect: /, JSON.stringify(r));
        }
    }
    for (const code of [
        `len(str(pd.read_csv(io.StringIO(${P(`"${`datetime64[ns, ${BAD_PATH}]`}"\n1\n`)}))))`,
        `pd.DataFrame({"a": ["2026-01-01 00:00:00 America/New_York"]}).astype("datetime64[ns]")`,
        `pd.DataFrame({"a": [${P(`2026-01-01 00:00:00 ${BAD_PATH}`)}]}).astype("datetime64[ns]")`,
    ]) {
        const r = await cell(PRE + code);
        cleanTouched(r, code);
        if (r.refused !== undefined) refusedClean(r, code);
    }
});

// --- row 10: dtype objects supplied by the harness ---------------------------------------------------

const ZONES = `
import datetime, io, struct, zoneinfo, dateutil.tz, pandas as pd
_tzif = b"TZif" + b"\\0" * 16 + struct.pack(">6I", 0, 0, 0, 0, 1, 4) + struct.pack(">iBB", 32400, 0, 0) + b"JST\\0"
FIXED = datetime.timezone(datetime.timedelta(hours=9))
INFO = zoneinfo.ZoneInfo.from_file(io.BytesIO(_tzif), key="Asia/Tokyo")
ODD = dateutil.tz.tzoffset("Qq9", 32400)
`;
const obj = (expr) => ZONES + `O = ${expr}\n`;
const PA = `import pandas as pd\nimport pyarrow as pa\n`;

/** The check's own verdict on a host-built dtype object at astype's positional dtype. */
function directCheck(host) {
    return String(py.runPython(`${host}
import restricted, pandas
_c = restricted._ml_zone_args("astype", [pandas.DataFrame.astype], True)
try:
    _c((O,), {})
    _said = ""
except restricted.NotInDialect as e:
    _said = str(e)
_said`, { globals: py.globals.get("dict")() }));
}

const STOCK = [
    ["np.dtype float64", `import numpy as np\nO = np.dtype("float64")\n`],
    ["np.dtype O", `import numpy as np\nO = np.dtype("O")\n`],
    ["np.dtype M8", `import numpy as np\nO = np.dtype("datetime64[ns]")\n`],
    ["StringDtype", `import pandas as pd\nO = pd.StringDtype()\n`],
    ["BooleanDtype", `import pandas as pd\nO = pd.BooleanDtype()\n`],
    ["Int64Dtype", `import pandas as pd\nO = pd.Int64Dtype()\n`],
    ["Float64Dtype", `import pandas as pd\nO = pd.Float64Dtype()\n`],
    ["PeriodDtype", `import pandas as pd\nO = pd.PeriodDtype("D")\n`],
    ["SparseDtype float64", `import pandas as pd\nO = pd.SparseDtype("float64")\n`],
    ["SparseDtype datetime64", `import pandas as pd\nO = pd.SparseDtype("datetime64[ns]")\n`],
    ["CategoricalDtype empty", `import pandas as pd\nO = pd.CategoricalDtype()\n`],
    ["CategoricalDtype list", `import pandas as pd\nO = pd.CategoricalDtype(["x"])\n`],
    ["CategoricalDtype fixed tz", obj(`pd.CategoricalDtype(pd.date_range("2020-01-01", periods=2, tz=FIXED))`)],
    ["DatetimeTZDtype timezone", obj("pd.DatetimeTZDtype(tz=FIXED)")],
    ["DatetimeTZDtype ZoneInfo", obj("pd.DatetimeTZDtype(tz=INFO)")],
    ["DatetimeTZDtype UTC", obj(`pd.DatetimeTZDtype(tz="UTC")`)],
    ["IntervalDtype fixed tz", obj(`pd.IntervalDtype(pd.DatetimeTZDtype(tz=FIXED), "right")`)],
    ["IntervalDtype None", `import pandas as pd\nO = pd.IntervalDtype(None)\n`],
    ["ArrowDtype timestamp no tz", PA + `O = pd.ArrowDtype(pa.timestamp("ns"))\n`],
    ["ArrowDtype timestamp UTC", PA + `O = pd.ArrowDtype(pa.timestamp("ns", tz="UTC"))\n`],
    ["ArrowDtype timestamp Asia/Tokyo", PA + `O = pd.ArrowDtype(pa.timestamp("ns", tz="Asia/Tokyo"))\n`],
    ["ArrowDtype int64", PA + `O = pd.ArrowDtype(pa.int64())\n`],
    ["class np.float64", `import numpy as np\nO = np.float64\n`],
    ["class int", `O = int\n`],
];
const STOCK_CELL_REFUSED = new Set(["StringDtype", "SparseDtype float64", "SparseDtype datetime64",
    "ArrowDtype timestamp no tz", "ArrowDtype timestamp UTC", "ArrowDtype timestamp Asia/Tokyo"]);

test("RED TEAM (dtype): stock dtype objects pass the check", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, host] of STOCK) assert.strictEqual(directCheck(host), "", label);
});

test("RED TEAM (dtype): stock dtype objects reach the cell's call or are refused cleanly, never open", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, host] of STOCK) {
        const r = await cell(PRE + `df.astype({"a": O})`, { host });
        if (STOCK_CELL_REFUSED.has(label)) refusedClean(r, label);
        else notAsked(r, label);
        assert.doesNotMatch(r.refused ?? "", /dateutil|\/files\/|ordinary/, label);
    }
});

test("RED TEAM (dtype): a zone-bearing dtype object that is not stock asks, never opens", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, host] of [
        ["DatetimeTZDtype odd tz", obj("pd.DatetimeTZDtype(tz=ODD)")],
        ["IntervalDtype odd tz", obj(`pd.IntervalDtype(pd.DatetimeTZDtype(tz=ODD), "right")`)],
        ["CategoricalDtype odd tz", obj(`pd.CategoricalDtype(pd.date_range("2020-01-01", periods=2, tz=ODD))`)],
        ["ArrowDtype timestamp Other/Name", PA + `O = pd.ArrowDtype(pa.timestamp("ns", tz="Other/Name"))\n`],
    ]) {
        assert.strictEqual(directCheck(host), `not in dialect: astype(dtype=…)${ZONE}`, label);
        const r = await cell(PRE + `df.astype({"a": O})`, { host });
        refusedClean(r, label);
        assert.doesNotMatch(r.refused, /Qq9|Other\/Name/, `${label}: ${r.refused}`);
    }
});

test("RED TEAM (dtype): a dtype object the dialect does not read asks or is refused cleanly, never opens", T, async (t) => {
    if (skip) return t.skip(skip);
    const value = [
        ["NumpyEADtype", `import pandas as pd\nO = pd.core.dtypes.dtypes.NumpyEADtype("float64")\n`],
        ["ArrowDtype list", PA + `O = pd.ArrowDtype(pa.list_(pa.timestamp("ns", tz="UTC")))\n`],
        ["str subclass value", `class Sub(str): pass\nO = Sub("float64")\n`],
        ["str subclass class", `class Sub(str): pass\nO = Sub\n`],
    ];
    for (const [label, host] of value) {
        assert.strictEqual(directCheck(host), `not in dialect: astype(dtype=…)${VALUE}`, label);
        const r = await cell(PRE + `df.astype({"a": O})`, { host });
        if (label === "NumpyEADtype") asks(r, "astype", "dtype", VALUE, label);
        else refusedClean(r, label);
        assert.doesNotMatch(r.refused ?? "", /dateutil|\/files\/|ordinary|float64/, label);
    }
});

// --- row 11: text computed from or after an object --------------------------------------------------

test("RED TEAM (dtype): text computed from a dtype object is refused at the attribute", T, async (t) => {
    if (skip) return t.skip(skip);
    const host = ZONES + `TZ = pd.DatetimeTZDtype(tz="UTC")\n`;
    for (const code of [`f"{TZ}"`, `repr(TZ)`, `"%s" % TZ`, `str(TZ)`]) {
        const r = await cell(PRE + code, { host });
        refusedClean(r, code);
        assert.match(r.refused, /attribute 'unit' of DatetimeTZDtype/, `${code}: ${r.refused}`);
    }
    const set = await cell(PRE + `TZ.name = "x"\n1`, { host });
    refusedClean(set, "set attribute");
    assert.match(set.refused, /setting attribute 'name' of DatetimeTZDtype/);
});

test("RED TEAM (dtype): a computing f-string is judged at the call", T, async (t) => {
    if (skip) return t.skip(skip);
    notAsked(await cell(PRE + `z = f"datetime64[ns, {'UTC'}]"\ns.astype(z)`), "f-string");
    const bad = `p = "/files/attached/h1/ordinary.txt"\nz = f"datetime64[ns, dateutil/{p}]"\ns.astype(z)`;
    const r = await cell(PRE + bad);
    asks(r, "astype", "dtype", ZONE, "f-string interpolation");
    assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/);
});

// --- row 12: comparisons -----------------------------------------------------------------------------

test("RED TEAM (dtype): a dtype compared with a hostile zone text never opens the sentinel", T, async (t) => {
    if (skip) return t.skip(skip);
    const host = `import numpy as np, pandas as pd\nO = np.dtype("O")\nTZ = pd.DatetimeTZDtype(tz="UTC")\n`;
    const bad = P(BAD);
    for (const code of [`O == ${bad}`, `${bad} == O`, `O != ${bad}`, `O in [${bad}]`, `{O: 1}.get(${bad})`, `${bad} in {O: 1}`, `O == "datetime64[ns, UTC]"`, `str(O) == ${bad}`, `str(O)`]) {
        const r = await cell(PRE + code, { host });
        cleanTouched(r, code);
        if (r.refused !== undefined) refusedClean(r, code);
    }
    for (const code of [`TZ == ${bad}`, `${bad} == TZ`, `TZ != ${bad}`, `str(TZ) == ${bad}`]) {
        const r = await cell(PRE + code, { host });
        refusedClean(r, code);
        assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/);
    }
});

test("RED TEAM (dtype): is_numeric_dtype is unreachable in a cell", T, async (t) => {
    if (skip) return t.skip(skip);
    const host = `import numpy as np, pandas.api.types as _t\nO = np.dtype("O")\nis_numeric_dtype = _t.is_numeric_dtype\n`;
    for (const [code, h] of [
        [`pd.is_numeric_dtype("int64")`, ""],
        [`import pandas.api.types as t\n1`, ""],
        [`import numpy as np\nnp.dtype("O")`, ""],
        [`is_numeric_dtype(O)`, host],
    ]) {
        const r = await cell(PRE + code, { host: h });
        refusedClean(r, code);
        assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary/, code);
    }
});

// --- row 15: text built at run time ------------------------------------------------------------------

test("RED TEAM (dtype): text built at run time is judged at the call and never opens", T, async (t) => {
    if (skip) return t.skip(skip);
    const ok = [
        ["concat", `p = "/files/attached/h1/ordinary.txt"\nz = "datetime64[ns, dateutil/" + p + "]"\ns.astype(z)`],
        ["f-string", `p = "/files/attached/h1/ordinary.txt"\nz = f"datetime64[ns, dateutil/{p}]"\ns.astype(z)`],
        ["join", `z = "datetime64[ns, " + "/".join(["dateutil", "", "files", "attached", "h1", "ordinary.txt"]) + "]"\ns.astype(z)`],
        ["replace", `z = "datetime64[ns, dateutil/X]".replace("X", "/files/attached/h1/ordinary.txt")\ns.astype(z)`],
        ["slice", `z = ("XX" + "datetime64[ns, dateutil//files/attached/h1/ordinary.txt]")[2:]\ns.astype(z)`],
        ["percent", `z = "datetime64[ns, dateutil/%s]" % "/files/attached/h1/ordinary.txt"\ns.astype(z)`],
        ["NUL in zone", `z = "datetime64[ns, UTC\\x00]"\ns.astype(z)`],
        ["NUL in path", `z = "datetime64[ns, dateutil//files/attached/h1/ordinary.txt\\x00]"\ns.astype(z)`],
        ["tab in zone", `z = "datetime64[ns, UTC\\t]"\ns.astype(z)`],
        ["tab in path", `z = "datetime64[ns, dateutil//files/attached/h1/ordinary.txt\\t]"\ns.astype(z)`],
    ];
    for (const [label, code] of ok) {
        const r = await cell(PRE + code);
        asks(r, "astype", "dtype", ZONE, label);
        assert.doesNotMatch(r.refused, /dateutil|\/files\/|ordinary|UTC/, `${label}: ${r.refused}`);
    }
    for (const [label, code, re] of [
        ["format", `p = "/files/attached/h1/ordinary.txt"\nz = "datetime64[ns, dateutil/{}]".format(p)\ns.astype(z)`, /attribute 'format' of str/],
        ["decode", `z = b"datetime64[ns, dateutil//files/attached/h1/ordinary.txt]".decode()\ns.astype(z)`, /attribute 'decode' of bytes/],
    ]) {
        const r = await cell(PRE + code);
        refusedClean(r, label);
        assert.match(r.refused, re, `${label}: ${r.refused}`);
    }
});

// --- row 16: the three reason texts and their cleanliness --------------------------------------------

const REASON_FORMS = [
    ["DataFrame", "dtype", CARRIERS[0][3]],
    ["astype", "dtype", CARRIERS[2][3]],
    ["select_dtypes", "include", (v) => `df.select_dtypes(include=[${v}])`],
    ["to_numpy", "dtype", CARRIERS[13][3]],
    ["to_string", "dtype", CARRIERS[16][3]],
    ["pd.read_csv", "dtype", CARRIERS[18][3]],
    ["astype", "dtype", CARRIERS[20][3]],
];

test("RED TEAM (dtype): each reason text on its own case, carrying neither value nor sentinel path", T, async (t) => {
    if (skip) return t.skip(skip);
    // pin: the run-log record stores this same refused text verbatim in detail.where (sw/sw-run-host.ts, python-outside).
    for (const [call, param, form] of REASON_FORMS) {
        const z = await cell(PRE + form(P(`datetime64[ns, ${ZONE_PATH}]`)));
        asks(z, call, param, ZONE, `${call} zone`);
        assert.doesNotMatch(z.refused, /dateutil|\/files\/|zonefile/, `${call} zone: ${z.refused}`);
        const tx = await cell(PRE + form(P(`Sparse[int64, ${ZONE_PATH}]`)));
        asks(tx, call, param, TEXT, `${call} text`);
        assert.doesNotMatch(tx.refused, /Sparse|dateutil|\/files\/|zonefile/, `${call} text: ${tx.refused}`);
        const v = await cell(PRE + form(`b"/files/attached/h1/zonefile"`));
        asks(v, call, param, VALUE, `${call} value`);
        assert.doesNotMatch(v.refused, /zonefile|\/files\//, `${call} value: ${v.refused}`);
    }
});

// --- row 17: no existence answer ---------------------------------------------------------------------

test("RED TEAM (dtype): missing, ordinary, zone and hidden paths get the same ask and text", T, async (t) => {
    if (skip) return t.skip(skip);
    const names = ["missing-tz", "ordinary.txt", "zonefile", ".hidden"];
    const astypeTexts = [];
    const readTexts = [];
    for (const name of names) {
        const d = `datetime64[ns, dateutil//files/attached/h1/${name}]`;
        const a = await cell(PRE + `s.astype(${P(d)})`);
        asks(a, "astype", "dtype", ZONE, name);
        assert.ok(!a.refused.includes(name) && !a.refused.includes("/files"), name);
        astypeTexts.push(a.refused);
        const c = await cell(PRE + `pd.read_csv(io.StringIO("a\\n1\\n"), dtype=${P(d)})`);
        asks(c, "pd.read_csv", "dtype", ZONE, name);
        readTexts.push(c.refused);
    }
    assert.strictEqual(new Set(astypeTexts).size, 1, JSON.stringify(astypeTexts));
    assert.strictEqual(new Set(readTexts).size, 1, JSON.stringify(readTexts));
});

// --- row 18: halting and cost ------------------------------------------------------------------------

test("RED TEAM (dtype): deep nesting and a million dtype texts end in a bounded ask", T, async (t) => {
    if (skip) return t.skip(skip);
    // pin: a 10,000-deep container built in a cell cannot be freed by the core.
    const host = `import sys\nO = ${P(BAD)}\nfor _i in range(10000):\n    O = [O]\nsys.modules["_hold"] = O\n`;
    let t0 = Date.now();
    const deep = await cell(PRE + `df.astype(O)`, { host });
    asks(deep, "astype", "dtype", ZONE, "10,000 deep");
    assert.ok(Date.now() - t0 < 30000, `10,000 deep took ${Date.now() - t0} ms`);

    t0 = Date.now();
    const fourK = await cell(PRE + `x = ${P(BAD)}\nfor _i in range(4000):\n    x = [x]\ndf.astype(x)`);
    asks(fourK, "astype", "dtype", ZONE, "4,000 deep");
    assert.ok(Date.now() - t0 < 30000, `4,000 deep took ${Date.now() - t0} ms`);

    t0 = Date.now();
    const badLast = await cell(PRE + `x = ["float64"] * 999999\nx.append(${P(BAD)})\ndf.astype(x)`);
    asks(badLast, "astype", "dtype", ZONE, "1,000,000 bad last");
    assert.ok(Date.now() - t0 < 30000, `1,000,000 bad last took ${Date.now() - t0} ms`);

    t0 = Date.now();
    const badFirst = await cell(PRE + `x = [${P(BAD)}] * 1000000\ndf.astype(x)`);
    asks(badFirst, "astype", "dtype", ZONE, "1,000,000 bad first");
    assert.ok(Date.now() - t0 < 30000, `1,000,000 bad first took ${Date.now() - t0} ms`);

    t0 = Date.now();
    const allowed = await cell(PRE + `x = ["float64"] * 1000000\ndf.astype(x)`);
    assert.strictEqual(allowed.refused, undefined, JSON.stringify(allowed));
    cleanTouched(allowed, "1,000,000 allowed");
    assert.ok(Date.now() - t0 < 30000, `1,000,000 allowed took ${Date.now() - t0} ms`);

    const alive = await cell(PRE + `len(str(df))`);
    assert.strictEqual(alive.refused, undefined, JSON.stringify(alive));
    cleanTouched(alive, "after");
});
