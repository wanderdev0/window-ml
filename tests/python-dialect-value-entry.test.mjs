// python-dialect-value-entry.test.mjs — every way a value can enter a cell run inside the dialect, and what holds each.
//
// The rule these rows hold is in docs/spec/PYTHON_DIALECT.md, "What an inside run may leave behind is data, never code":
// no value of a class the dialect does not know can be an operand inside. The operators of pd.Timestamp and pd.Timedelta
// rely on it. A restored snapshot is not here: restore brings its own rows. Self-SKIPS without the fork core in
// dist/pyodide, as python-dialect-inside.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { ML_FACADE } from "../src/python/ml-facade.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const MAN = Object.fromEntries(Object.entries(FILES).map(([f, t]) => [f.replace(/^manifest-|\.json$/g, ""), JSON.parse(t)]));
const NODES = MAN.whitelist.nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

const read = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
async function kernel(approved = "") {
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    if (approved) {
        await py.runPythonAsync(wrapUserScript(approved, "run"), { globals: ns });
        assert.strictEqual(read(ns, "_err"), "", "the approved cell itself runs");
    }
    return ns;
}
/** One cell inside, in `ns`, through the name check. No mark here: that layer is the offscreen document's. */
async function cell(ns, code) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result", "_stdout"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
    return { refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), out: read(ns, "_stdout") };
}
const runs = async (ns, code, out) => {
    const r = await cell(ns, code);
    assert.deepStrictEqual([r.refused, r.error], ["", ""], code);
    if (out !== undefined) assert.strictEqual(r.out, out, code);
};
const asks = async (ns, code, why = /./) => assert.match((await cell(ns, code)).refused, why, code);

// An approved cell's leftovers: a hand-made zone, a value of a class made there, and each inside a container.
const HOST_NAMES = "[('INJECTED_IMAGE_B64', 'NoneType'), ('Image', 'module'), ('MlError', 'type'), ('base64', 'module'), ('contextlib', 'module'), ('io', 'module'), ('ml', '_Ml'), ('np', 'module'), ('pd', 'module'), ('sys', 'module'), ('to_base64', 'function')]";
/** (the value's class, what `d == v` does, whether the name check asks for a name holding it). */
const CODEC_ROWS = "[('dict', 'asks', False), ('bytes', 'asks', False), ('MlSecret', 'asks', True), ('MlPointer', 'asks', True), ('MlError', 'asks', True), ('str', 'ran', False), ('int', 'ran', False), ('float', 'ran', False), ('bool', 'ran', False), ('NoneType', 'ran', False), ('list', 'asks', False)]";
/** (class, what `v == d` does, what `d == v` does). A DataFrame on the left runs its own comparison, column by column. */
const CONSTRUCTED_ROWS = "[('csv.DictReader', 'asks', 'asks'), ('decimal.Decimal', 'asks', 'asks'), ('io.BytesIO', 'asks', 'asks'), ('io.StringIO', 'asks', 'asks'), ('pandas.DataFrame', 'ran', 'asks'), ('pandas.io.common.StringIO', 'asks', 'asks'), ('numpy.bool_', 'asks', 'asks'), ('numpy.complex128', 'asks', 'asks'), ('numpy.complex64', 'asks', 'asks'), ('numpy.float16', 'asks', 'asks'), ('numpy.float32', 'asks', 'asks'), ('numpy.float64', 'asks', 'asks'), ('numpy.int16', 'asks', 'asks'), ('numpy.int32', 'asks', 'asks'), ('numpy.int64', 'asks', 'asks'), ('numpy.int8', 'asks', 'asks'), ('numpy.uint16', 'asks', 'asks'), ('numpy.uint32', 'asks', 'asks'), ('numpy.uint64', 'asks', 'asks'), ('numpy.uint8', 'asks', 'asks')]";
const FOREIGN = `import datetime, pandas as pd, numpy as np
class Zone(datetime.tzinfo):
    def utcoffset(self, x): return datetime.timedelta(0)
    def dst(self, x): return datetime.timedelta(0)
    def tzname(self, x): return "Z"
class Foreign:
    def __radd__(self, o): return 0
    def __eq__(self, o): return True
    __hash__ = object.__hash__
odd = Foreign()
aware = datetime.datetime(2026, 1, 1, tzinfo=Zone())
listed = [aware]
boxed = pd.DataFrame({"c": [aware]}, dtype=object)["c"]
index = pd.DatetimeIndex(["2026-01-01"]).tz_localize(Zone())
frame = pd.DataFrame({"t": index})
stamp = pd.Timestamp("2026-01-01").tz_localize(Zone())
a = pd.Timestamp("2026-12-27T10:09:53Z")`;

// --- 1: a name an earlier inside cell left ---

test("1: each admitted value an inside cell leaves is there for the next one", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await kernel();
    await runs(ns, `import pandas as pd\nx = [pd.Timestamp('2026-01-01'), pd.Timedelta(1, 'd'), pd.NaT, {'k': pd.Timestamp('2026-01-01', tz='+01:00')}]`);
    await runs(ns, "print(x[0] + x[1], x[2], x[3]['k'])", "2026-01-02 00:00:00 NaT 2026-01-01 00:00:00+01:00\n");
});
test("1: a class, a builtin, a bound method or an instance of another class an inside cell would leave asks", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of ["import pandas as pd\nx = pd.Timestamp", "x = len", "import pandas as pd\nx = pd.Timestamp('2026-01-01').weekday", "x = object()", "import pandas as pd\nx = [pd.Timedelta]"]) {
        const ns = await kernel();
        await asks(ns, code);
        await asks(ns, "x", /./).catch(async () => assert.match((await cell(ns, "x")).error, /NameError/, code));
    }
});

// --- 2: a name an earlier approved cell left: the mark, through the offscreen document ---

const posted = [];
let send = null;
async function offscreen() {
    if (send) return send;
    const listeners = [];
    class FakeWorker {
        postMessage(m) { if (typeof m.id === "number" && "code" in m) { posted.push(m); this.onmessage({ data: { id: m.id, ok: true, stdout: "" } }); } }
        terminate() {}
    }
    globalThis.Worker = FakeWorker;
    globalThis.chrome = {
        runtime: { id: "test", getURL: (p) => `chrome-extension://test/${p}`, onMessage: { addListener: (fn) => listeners.push(fn) }, sendMessage: () => Promise.resolve(undefined) },
    };
    await import("../src/offscreen.ts");
    send = (msg) => new Promise((resolve) => { for (const fn of listeners) { if (fn(msg, { id: "test" }, resolve) === true) return; } resolve(undefined); });
    return send;
}
test("2: after an approved cell that replaced pd.NaT, left a name, left a zone or wrote a zone file, no later cell of that worker is tried inside", { timeout: 60000 }, async () => {
    const post = await offscreen();
    const approved = ["import pandas as pd\npd.NaT = object()", "odd = object()", "import datetime\nclass Z(datetime.tzinfo): pass\naware = datetime.datetime(2026, 1, 1, tzinfo=Z())",
        "import os\nos.makedirs('/usr/share/zoneinfo/Europe', exist_ok=True)\nopen('/usr/share/zoneinfo/Europe/Planted', 'wb').write(b'TZif')"];
    for (const [i, code] of approved.entries()) {
        const principal = `run:entry${i}`;
        await post({ type: "PY_RUN", principal, code, hardened: true });
        const before = posted.length;
        const answer = await post({ type: "PY_RUN", principal, code: "x = 1", hardened: true, inside: true });
        assert.strictEqual(posted.length, before, "the worker never sees the inside try");
        assert.strictEqual(answer.marked, true);
    }
});

// --- 3: the same names with no mark: the name check ---

test("3: with no mark, a hand-made zone or a value of another class asks, however it is held", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const name of ["aware", "listed", "boxed", "index", "frame", "stamp", "odd"]) {
        const ns = await kernel(FOREIGN);
        await asks(ns, `print(${name})`);
        await asks(ns, `import pandas as pd\nprint(pd.Timedelta(1, 'd') == ${name})`);
    }
});

// --- 4: values set aside under a builtin's name ---

test("4: a foreign value an approved cell left under a builtin's name asks", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await asks(await kernel(`${FOREIGN}\nlen = odd`), "x = len\nx == 1");
    await asks(await kernel(`${FOREIGN}\nlen = aware`), "x = len\nx == x");
});

// --- 5: a fresh worker ---

test("5: a fresh worker's namespace holds no earlier name", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await kernel("odd = 1");
    assert.strictEqual(py.runPython("'odd' in globals()", { globals: await kernel() }), false);
});

// --- 7: what the host puts in a cell's namespace ---

test("7: the names the wrapper defines before a cell are ml and MlError", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = py.globals.get("dict")();
    ns.set("_ml_send", () => "{}");
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    const names = py.runPython(`sorted((k, type(v).__name__) for k, v in dict(globals()).items() if not k.startswith("_"))`, { globals: ns }).toString();
    assert.strictEqual(names, HOST_NAMES);
});

// --- 8: an answer of an ml call ---

/** Every kind of value the wire codec builds, made by the facade itself from a scripted answer. */
const CODEC = `${ML_FACADE}
import json, base64
_answers = [{"value": {"s": "x", "i": 1, "f": 1.5, "b": True, "n": None, "l": []}}, {"value": {"$bytes": "eA=="}}, {"value": {"$secret": "n"}},
            {"pointer": {"token": "@tool:a1b2c3f", "label": "x", "size": 1}}, {"error": {"code": "Denied", "message": "no"}}]
_seq = [0]
async def _send(req):
    _seq[0] += 1
    return json.dumps({"seq": json.loads(req)["seq"], **_answers[_seq[0] - 1]})
def _run_sync(c):
    try:
        c.send(None)
    except StopIteration as e:
        return e.value
class _Codec:
    loads, dumps, b64encode, b64decode = json.loads, json.dumps, base64.b64encode, base64.b64decode
    run_sync = staticmethod(_run_sync)
ml, MlError = _ml_make(_send, _Codec)
got = []
for _ in _answers:
    try:
        v = ml.fetch("https://example.test/")
    except MlError as e:
        v = e
    got.append(v)
got += list(got[0].values())
`;
test("8: each value the ml codec builds is data, or asks as an operand and at the name", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const g = py.globals.get("dict")();
    g.set("CODEC", CODEC);
    // The gate is called with no wrapper here, so what an inside cell's wrapper does first is done by hand.
    const got = py.runPython(`import restricted
restricted._ml_time_switch(True)
exec(CODEC)
d = __import__("pandas").Timedelta(1, "d")
def outcome(v):
    try:
        restricted.run_cell("d == v", {"d": d, "v": v}, frozenset(NODES))
    except restricted.NotInDialect:
        return "asks"
    except Exception as e:
        return type(e).__name__
    return "ran"
NODES = ${JSON.stringify(NODES)}
repr([(type(v).__name__, outcome(v), bool(restricted._ml_names("v", {"v": v}, frozenset(NODES)))) for v in got])`, { globals: g });
    assert.strictEqual(got, CODEC_ROWS);
});

// --- 9 and 11: what a file read and a library call hand back ---

test("9, 11: a reader and a converter give the stock zone class and exact Timestamp and Timedelta", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const ns = await kernel();
    await runs(ns, `import pandas as pd, io
f = pd.read_csv(io.StringIO("t,u,m\\n2026-01-01 10:00+05:00,2026-01-01T00:00Z,2026-01-01 00:00+01:00\\n2026-01-02 10:00+05:00,2026-01-02T00:00Z,2026-01-02 00:00+02:00\\n"), parse_dates=["t", "u", "m"])
g = f["t"].astype("datetime64[ns, +03:00]")
e = pd.DataFrame({"d": [pd.Timedelta(1, "d")]})`);
    const got = py.runPython(`import pathlib
def zones(v):
    return sorted({type(x.tzinfo).__module__ + "." + type(x.tzinfo).__name__ for x in v})
repr([(type(f.t.iloc[0]).__name__, zones(f.t)), zones(f.u), type(f.m.iloc[0]).__name__, zones(g), type(e.d.iloc[0]).__name__])`, { globals: ns });
    assert.strictEqual(got, "[('Timestamp', ['datetime.timezone']), ['datetime.timezone'], 'str', ['datetime.timezone'], 'Timedelta']");
});
test("9: a path read gives str or bytes", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    py.runPython(`open("/tmp/ml-entry", "w").write("x")`);
    await runs(await kernel(), "import pathlib\np = pathlib.Path('/tmp/ml-entry')\nprint(type(p.read_text()) is str, type(p.read_bytes()) is bytes)", "True True\n");
});

// --- 10, 12, 13: unpickling, a class made inside, an import inside ---

test("10, 12, 13: unpickling, making a class and importing an unlisted module ask", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [
        "import pickle", "import copyreg", "import pandas as pd\npd.read_pickle('/tmp/x')", "import numpy as np\nnp.load('/tmp/x')",
        "class C:\n    pass", "type('C', (), {})", "from collections import namedtuple\nnamedtuple('C', 'a')", "import enum",
        "import dataclasses\ndataclasses.make_dataclass('C', ['a'])", "import types\ntypes.new_class('C')",
    ]) await asks(await kernel(), code);
});

// --- 14: an admitted class with its own reflected operators ---

test("14: an instance of every class a manifest lets a cell construct asks as an operand of pd.Timedelta unless its type is admitted", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const named = [...Object.entries(MAN.stdlib.modules).flatMap(([m, ns]) => ns.map((n) => `${m}.${n}`)),
        ...["pandas", "numpy"].flatMap((m) => MAN[m].functions.map((f) => `${m}.${typeof f === "string" ? f : f.name}`))];
    const g = py.globals.get("dict")();
    g.set("NAMED", JSON.stringify(named));
    g.set("NODES", JSON.stringify(NODES));
    const got = py.runPython(`import json, importlib, restricted, pandas as pd
d = pd.Timedelta(1, "d")
rows = []
for dotted in json.loads(NAMED):
    parts = dotted.split(".")
    try:
        o = importlib.import_module(parts[0])
        for p in parts[1:]:
            o = getattr(o, p)
    except (ImportError, AttributeError):
        continue
    if not isinstance(o, type):
        continue
    for args in ((), (1,), ("1",), ([1],)):
        try:
            v = o(*args)
            break
        except Exception:
            v = None
    if v is None:
        continue
    try:
        restricted.run_cell("v == d", {"d": d, "v": v}, frozenset(json.loads(NODES)))
        res = "ran"
    except restricted.NotInDialect:
        res = "asks"
    except Exception as e:
        res = type(e).__name__
    try:
        restricted.run_cell("d == v", {"d": d, "v": v}, frozenset(json.loads(NODES)))
        other = "ran"
    except restricted.NotInDialect:
        other = "asks"
    except Exception as e:
        other = type(e).__name__
    rows.append((dotted, res, other))
repr(rows)`, { globals: g });
    assert.strictEqual(got, CONSTRUCTED_ROWS);
});

// --- 15: a store onto something shared ---

test("15: a store onto a module, a class or an object's class asks, and nothing changes", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const state = () => py.runPython(`(lambda pd: repr((id(pd.NaT), id(pd.Timestamp), id(pd.Timestamp.__dict__["__sub__"]), id(pd.DataFrame))))(__import__("pandas"))`);
    const at = state();
    for (const code of [
        "pd.NaT = 1", "pd.Timestamp = len", "pd.Timestamp.__sub__ = len", "setattr(pd, 'NaT', 1)", "x = pd.Timestamp('2026-01-01')\nx.__class__ = int",
        "vars(pd)['NaT'] = 1", "pd.__dict__['NaT'] = 1", "for pd.NaT in [1]:\n    pass", "del pd.NaT", "pd.NaT += 1", "[pd.NaT] = [1]",
    ]) await asks(await kernel(), `import pandas as pd\n${code}`);
    assert.strictEqual(state(), at);
});

// --- 16: a callable handed to a registry that runs it later ---

test("16: no registry that keeps a callable is admitted", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [
        "import pandas as pd\npd.set_option('display.float_format', str)", "import pandas as pd\npd.options.display.float_format = str",
        "import numpy as np\nnp.set_printoptions(formatter={'int': str})", "import pandas as pd\npd.api.extensions.register_series_accessor('x')",
        "import pandas as pd\npd.api.extensions.register_extension_dtype(str)", "import warnings\nwarnings.showwarning = print",
        "import sys\nsys.displayhook = print", "import sys\nsys.excepthook = print", "import atexit\natexit.register(print)",
    ]) await asks(await kernel(), code);
});

// --- 17, 18: another run on the worker, and a caught exception ---

// 17: the mark is the worker's (offscreen.ts, `outsideMarks.set(w, …)`), so whatever run posts to a marked worker asks.
test("18: a cell cannot catch an exception, so it holds none", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    await asks(await kernel(), "try:\n    x = 1\nexcept Exception as e:\n    x = e", /Try/);
});
