// python-tzdata.test.mjs — a time zone given by NAME resolves in the sandbox, from the shipped `tzdata` wheel.
// The sandbox has no system zone files, so `zoneinfo` (and pandas' `tz="US/Pacific"`) reads `tzdata` or nothing.
//
// Real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it), booted as the readonly worker boots: the pinned
// environment, `startPackages` with the packages moved to the shared tree, `lockdownReadonly`, then cells through
// `wrapUserCode`. Genre: python.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { wrapUserCode, wrapUserScript, wrapUserSetup, injectInputs, LOADERS_INSTALL } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { lockdownReadonly } from "../src/python/lockdown.ts";
import { startPackages, pinEnvironment, pyodideLoadOptions, PY_PACKAGE_LOADS, PY_LAZY_LOADS, PY_PACKAGE_LABELS } from "../src/python/python-env.ts";
import { sharePackages } from "../src/python/shared-packages.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let py = null, harness = null, bridges = null, inside = null;
/** Every URL the realm's `fetch` was asked for since the boot ended. */
const fetched = [];

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide(pyodideLoadOptions(PYODIDE_DIR));
    py.setStdout({ batched: () => {} });
    py.setStderr({ batched: () => {} });
    pinEnvironment(py);
    await startPackages(py, async () => {
        await py.loadPackage(PY_LAZY_LOADS);
        const site = String(py.runPython("import site\nsite.getsitepackages()[0]"));
        // Real zone data where an odd name would lead, so a name that reached one would also RESOLVE. Written here
        // because the shared tree is read-only to everything once it is made.
        const blob = py.FS.readFile(`${site}/tzdata/zoneinfo/US/Pacific`);
        py.FS.mkdirTree("/etc");
        for (const p of [`${site}/x`, `${site}/tzdata/x`, "/etc/passwd"]) py.FS.writeFile(p, blob);
        sharePackages(py, site, true);
    });
    ({ harness = null, bridges } = await lockdownReadonly(py, {}));
    const real = globalThis.fetch;
    globalThis.fetch = (input, init) => { fetched.push(String(input?.url ?? input)); return real(input, init); };
}, { timeout: 240000 });

/** One cell as a hardened `python_exec` runs it; `lift` also lets it reach the JavaScript bridge, for a control. */
async function cell(code, lift = false) {
    injectInputs(py.globals, null, harness);
    if (lift) bridges(true);
    try { await py.runPythonAsync(wrapUserCode(code, true)); } finally { if (lift) bridges(false); }
    const err = py.globals.get("_err");
    const jr = py.globals.get("_json_result");
    let value;
    try { value = JSON.parse(jr); } catch { value = jr === undefined ? null : String(jr); }
    return { error: err ? String(err) : null, value };
}

// --- a zone by name resolves, with the offset of the season ---

test("zoneinfo resolves a zone by name, with its winter and summer offsets", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(`from datetime import datetime
from zoneinfo import ZoneInfo
[[datetime(2026, m, 15, 12, tzinfo=ZoneInfo(z)).utcoffset().total_seconds() / 3600 for m in (1, 7)]
 for z in ("US/Pacific", "Europe/London", "Australia/Lord_Howe")]`);
    assert.deepStrictEqual(r, { error: null, value: [[-8, -7], [0, 1], [11, 10.5]] });
});

test("pandas takes a zone by name: Timestamp, tz_localize and tz_convert, winter and summer", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const r = await cell(`import pandas as pd
stamps = [pd.Timestamp(d, tz="US/Pacific") for d in ("2026-12-21 11:00", "2026-06-21 11:00")]
s = pd.Series(pd.to_datetime(["2026-01-15 12:00", "2026-07-15 12:00"])).dt.tz_localize("UTC").dt.tz_convert("US/Pacific")
[[t.utcoffset().total_seconds() / 3600 for t in stamps], s.dt.hour.tolist(), str(s.dtype)]`);
    assert.deepStrictEqual(r, { error: null, value: [[-8, -7], [4, 5], "datetime64[us, US/Pacific]"] });
});

// --- a name that is no zone is an ordinary error, and opens nothing outside the package ---

/** The odd names, as Python literals, with the exception each one raises. */
const ODD = [
    [`"Mars/Olympus"`, "ZoneInfoNotFoundError"],
    [`"../x"`, "ValueError"],
    [`"/etc/passwd"`, "ValueError"],
    [`"Europe/../../x"`, "ValueError"],
    [`".."`, "ValueError"],
    [`""`, "ValueError"],
    [`"Europe/Lon\\x00don"`, "ValueError"],
];

test("an unknown name and a name with path parts each end the cell in an ordinary Python error", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [name, kind] of ODD) {
        const r = await cell(`from zoneinfo import ZoneInfo\nZoneInfo(${name})`);
        assert.match(r.error ?? "", new RegExp(`${kind}\\b`), `${name}: ${JSON.stringify(r)}`);
        t.diagnostic(`${name}: ${r.error.trim().split("\n").pop()}`);
    }
    assert.deepStrictEqual((await cell("1 + 1")), { error: null, value: 2 }, "the interpreter goes on");
});

test("no odd name opens a file outside the tzdata package, with a real zone file planted where each would lead", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    // Recorded by an audit hook, which sees every `open` Python makes. Its state is held in closures: each cell
    // resets the globals, and a hook that looked a name up there would raise inside the cell's own `open`.
    const root = String(py.runPython("import os, tzdata\nos.path.dirname(tzdata.__file__)"));
    const [record, drain] = py.runPython(`
def _tz_make():
    import json, os, sys
    opens, on = [], [False]
    def hook(event, args):
        if on[0] and event == "open":
            opens.append(os.fsdecode(args[0]) if isinstance(args[0], (str, bytes)) else repr(args[0]))
    def record(value):
        on[0] = value
    def drain():
        got = json.dumps(opens)
        opens.clear()
        return got
    sys.addaudithook(hook)
    return [record, drain]
_tz_make()`).toJs();
    const opened = () => JSON.parse(drain());
    try {
        // Caught in the cell, so formatting a traceback opens nothing of its own.
        const attempt = (name) => `from zoneinfo import ZoneInfo
try:
    ZoneInfo(${name})
    r = "resolved"
except Exception as e:
    r = type(e).__name__
r`;
        // The controls: the hook sees a zone being read, and sees an open of a planted file.
        record(true);
        assert.deepStrictEqual(await cell(attempt(`"Asia/Tokyo"`)), { error: null, value: "resolved" });
        assert.ok(opened().includes(`${root}/zoneinfo/Asia/Tokyo`), "the hook must see the zone's file opened");
        const planted = [`${root}/x`, path.posix.join(root, "../x"), "/etc/passwd"];
        assert.deepStrictEqual(await cell(`[open(p, "rb").read(4).decode() for p in ${JSON.stringify(planted)}]`), { error: null, value: ["TZif", "TZif", "TZif"] });
        const seen = opened();
        for (const p of planted) assert.ok(seen.includes(p), `the hook must see the planted ${p} opened`);
        for (const [name, kind] of ODD) {
            assert.deepStrictEqual(await cell(attempt(name)), { error: null, value: kind }, name);
            const outside = opened().filter((p) => !path.posix.normalize(p).startsWith(`${root}/`));
            assert.deepStrictEqual(outside, [], name);
        }
    } finally {
        record(false);
    }
});

// --- nothing is fetched at run time, and the model is not told of the package ---

test("resolving zones fetches nothing and loads no package", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    // The control: a fetch from a cell is seen here.
    await cell(`import js\nawait js.fetch("data:text/plain,seen")\nNone`, true);
    assert.deepStrictEqual(fetched.splice(0), ["data:text/plain,seen"], "the control: the spy must see the interpreter's fetch");
    const loaded = () => Object.keys(py.loadedPackages).sort();
    const before = loaded();
    const r = await cell(`from zoneinfo import ZoneInfo, available_timezones
import pandas as pd
[str(ZoneInfo("Africa/Cairo")), pd.Timestamp("2026-12-21", tz="Asia/Kolkata").utcoffset().total_seconds(), len(available_timezones()) > 400]`);
    assert.deepStrictEqual(r, { error: null, value: ["Africa/Cairo", 19800, true] });
    assert.deepStrictEqual(fetched, []);
    assert.deepStrictEqual(loaded(), before);
});

test("tzdata loads at start and is not in the list the model reads", () => {
    assert.ok(PY_PACKAGE_LOADS.includes("tzdata"));
    assert.ok(!PY_LAZY_LOADS.includes("tzdata"));
    assert.doesNotMatch(PY_PACKAGE_LABELS, /tzdata/);
});

// --- inside the read-only dialect, which this change does not touch: what a cell there can do with a zone name -------

test("a cell inside the dialect and a zone by name", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) return t.skip("the stock core has no dialect");
    const own = () => py.globals.get("dict")();
    await py.runPythonAsync("import pandas as pd\nfrom PIL import Image\n" + LOADERS_INSTALL, { globals: own() });
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES), { globals: own() })), "");
    const ns = own();
    injectInputs(ns, null, harness);
    await py.runPythonAsync(wrapUserSetup(true, "run"), { globals: ns });
    const run = async (code) => {
        for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
        await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
        if (ns.get("_ml_not_in_dialect")) return { refused: String(ns.get("_ml_not_in_dialect")) };
        if (ns.get("_err")) return { error: String(ns.get("_err")).trim().split("\n").pop() };
        return { value: JSON.parse(String(ns.get("_json_result"))) };
    };
    assert.deepStrictEqual(await run("1 + 1"), { value: 2 }, "the control: a cell runs inside");
    assert.deepStrictEqual(await run(`from zoneinfo import ZoneInfo\nstr(ZoneInfo("US/Pacific"))`), { refused: "not in dialect: import 'zoneinfo' (line 1)" });
    // pandas builds the zone itself from a name; which of its routes a cell may take is the dialect's to say.
    for (const code of [
        `import pandas as pd\npd.to_datetime(["2026-01-15 12:00"]).tz_localize("US/Pacific").hour.tolist()`,
        `import pandas as pd\npd.to_datetime(["2026-01-15 12:00"], utc=True).tz_convert("US/Pacific").hour.tolist()`,
        `import io, pandas as pd\nt = pd.read_csv(io.StringIO("d\\n2026-01-15 12:00"), parse_dates=["d"])\nt["d"].dt.tz_localize("US/Pacific").dt.hour.tolist()`,
        `import pandas as pd\npd.date_range("2026-01-15 12:00", periods=1, tz="US/Pacific").hour.tolist()`,
        `import pandas as pd\npd.Timestamp("2026-12-21 11:00", tz="US/Pacific").utcoffset().total_seconds()`,
        `import pandas as pd\npd.Timestamp("2026-12-21 11:00").tz_localize("US/Pacific").utcoffset().total_seconds()`,
        `import pandas as pd\npd.Series(pd.to_datetime(["2026-01-15 12:00"])).dt.tz_localize("US/Pacific").dt.hour.tolist()`,
    ]) t.diagnostic(`${code.split("\n").pop()} => ${JSON.stringify(await run(code))}`);
});
