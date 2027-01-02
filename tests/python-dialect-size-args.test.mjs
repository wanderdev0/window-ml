// python-dialect-size-args.test.mjs — a built-in method whose result is as long as an argument says is charged by the number the method reads from it.
//
// The checks run on the shipped core with a stand-in for the gate that records each charge, so a price is read exactly and
// a value a cell cannot make can be tried. The rows under "in a cell" run the same calls inside the dialect.
// Self-SKIPS without the fork core in dist/pyodide.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { SCAN_METHODS, SCANS_SETUP } from "../src/python/python-dialect-scan.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const WL = JSON.parse(FILES["whitelist.json"]);

/** Every argument a charged method converts to a whole number, by position (the receiver is 0). A "size" is how long the result
 *  gets and is charged. A "byte" is one byte to look for in bytes, so the receiver's length is the whole charge. A "bound" only cuts down what is read or written, and the most it could be is charged whatever it says. */
const NUMBERS = {
    "str.center": { 1: "size" }, "str.ljust": { 1: "size" }, "str.rjust": { 1: "size" }, "str.zfill": { 1: "size" }, "str.expandtabs": { 1: "size" },
    "bytes.center": { 1: "size" }, "bytes.ljust": { 1: "size" }, "bytes.rjust": { 1: "size" }, "bytes.zfill": { 1: "size" }, "bytes.expandtabs": { 1: "size" },
    "int.to_bytes": { 1: "size" }, "bool.to_bytes": { 1: "size" },
    ...Object.fromEntries(["str", "bytes"].flatMap((t) => [
        ...["count", "endswith", "find", "index", "rfind", "rindex", "startswith"].map((m) => [`${t}.${m}`, { 2: "bound", 3: "bound" }]),
        ...["split", "rsplit"].map((m) => [`${t}.${m}`, { 2: "bound" }]), [`${t}.replace`, { 3: "bound" }]])),
    ...Object.fromEntries(["count", "find", "index", "rfind", "rindex"].map((m) => [`bytes.${m}`, { 1: "byte", 2: "bound", 3: "bound" }])),
    "bytes.hex": { 2: "bound" },
    "list.index": { 2: "bound", 3: "bound" }, "tuple.index": { 2: "bound", 3: "bound" }, "list.insert": { 1: "bound" }, "list.pop": { 1: "bound" },
};
const SIZED = Object.entries(NUMBERS).filter(([, at]) => at[1] === "size").map(([m]) => m);

/** The checks over a recording gate. `price(m, *args)` is [steps charged, "" or why it asks]; `Spy` records its `__index__`. */
const HARNESS = /* python */ `
import collections, itertools, json, sys, types
import numpy as np, pandas as pd
class _Asked(Exception): pass
_paid, _found = [], {}
_gate = types.SimpleNamespace(charge=_paid.append, allow_kind=lambda *a: None, allow_dynamic=lambda *a: None,
                              allow_call=lambda f, fresh, check: _found.__setitem__(f, check))
# The built-in types alone: what collections adds to the checks is left out.
_ml_std, _ml_collections = {"collections": collections}, lambda *a: ({}, {})
_ml_scans(_gate, types.SimpleNamespace(NotInDialect=_Asked, MUTATORS={}), {})
RECV = {"str": "a\\tb", "bytes": b"a\\tb", "int": 7, "bool": True, "list": [1, 2, 3], "tuple": (1, 2, 3), "set": {1}, "frozenset": frozenset([1])}
def method(m):
    t, n = m.split(".")
    return getattr({"str": str, "bytes": bytes, "int": int, "bool": bool, "list": list, "tuple": tuple, "dict": dict, "set": set, "frozenset": frozenset, "range": range}[t], n)
def price(m, *args, **kw):
    _paid.clear()
    f, recv = method(m), RECV[m.split(".")[0]]
    try:
        _found[f](f, None, (recv, *args), kw or None)
    except _Asked as e:
        return [sum(_paid), str(e)]
    return [sum(_paid), ""]
def answer(m, *args):
    try:
        return repr(method(m)(RECV[m.split(".")[0]], *args))
    except Exception as e:
        return type(e).__name__
spied = []
class Spy:
    def __index__(self):
        spied.append(1)
        return 2
class Lies(int):
    def __index__(self):
        spied.append(1)
        return 1
    def _no(self, other):
        spied.append(1)
        return 0
    __lt__ = __gt__ = __mul__ = __rmul__ = __add__ = __radd__ = __floordiv__ = _no
class Whole(np.int64): pass
class Array(np.ndarray): pass
def held(x):
    a = np.empty((), dtype=object)
    a[()] = x
    return a
`;

let py = null, H = null, skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    H = py.globals.get("dict")();
    py.runPython(SCANS_SETUP + HARNESS, { globals: H });
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

/** What the Python expression answers, over the harness. */
const get = (expr) => JSON.parse(String(py.runPython(`json.dumps(${expr})`, { globals: H })));
const row = (name, fn, timeout = 120000) => test(name, { timeout }, async (t) => { if (skip) return t.skip(skip); await fn(t); });

// --- which arguments are numbers ---

row("ENUMERATED: every argument a charged method converts to a whole number is in the table, and no other", () => {
    const names = Object.entries(SCAN_METHODS).flatMap(([t, ms]) => ms.map((m) => `${t}.${m}`));
    const found = JSON.parse(String(py.runPython(`
def probe(m):
    f, t, out = method(m), m.split(".")[0], set()
    recv = {"str": "a,b", "bytes": b"a,b", "int": 7, "bool": True, "list": [1, 2, 3], "tuple": (1, 2, 3), "dict": {1: 2}, "set": {1}, "frozenset": frozenset([1]), "range": range(3)}[t]
    text = b"a" if t == "bytes" else "a"
    for count in range(1, 5):
        for at in range(count):
            for others in itertools.product((text, 1, b"," if t == "bytes" else ","), repeat=count - 1):
                args = [*others[:at], Spy(), *others[at:]]
                del spied[:]
                try:
                    f(type(recv)(recv) if t in ("list", "dict", "set") else recv, *args)
                except Exception:
                    pass
                if spied:
                    out.add(at + 1)
    return sorted(out)
json.dumps({m: probe(m) for m in json.loads(${JSON.stringify(JSON.stringify(names))}) if probe(m)})`, { globals: H })));
    assert.deepEqual(found, Object.fromEntries(names.filter((m) => NUMBERS[m]).map((m) => [m, Object.keys(NUMBERS[m]).map(Number)])));
    assert.deepEqual(Object.keys(NUMBERS).filter((m) => !names.includes(m)), []);
});

// --- the price is the number the method reads ---

const N = 100, BIG = 1_000_000;
for (const m of SIZED) {
    row(`${m}: a size of each kind costs what the plain number costs, and the method answers the same`, () => {
        assert.ok(get(`price("${m}", ${BIG})`)[0] > 1000, "a plain number is charged");
        for (const [n, kinds] of [[BIG, ["np.int64(N)", "np.uint32(N)", "np.array(N)", "np.int32(N)", "Lies(N)"]], [N, ["np.uint8(N)", "np.array(N, dtype='u1')", "np.int8(N)"]], [1, ["True"]], [-3, ["np.int64(N)", "np.array(N)", "Lies(N)"]]]) for (const k of kinds) {
            const v = k.replaceAll("N", String(n));
            assert.deepEqual(get(`price("${m}", ${v})`), get(`price("${m}", ${n})`), v);
            assert.equal(get(`answer("${m}", ${v}) == answer("${m}", ${n})`), true, v);
        }
    });
    row(`${m}: an int subclass is priced by the number it holds, which is the one the method uses`, () => {
        assert.deepEqual(get(`[spied.clear(), price("${m}", Lies(${BIG}))[1], answer("${m}", Lies(50)) == answer("${m}", 50), len(spied)]`), [null, "", true, 0]);
    });
    row(`${m}: a value with no __index__ costs no more than none, and the method raises TypeError`, () => {
        for (const v of ["2.5", "'a'", "None", "[1]", "np.float64(3)", "np.bool_(True)"])
            assert.deepEqual(get(`[price("${m}", ${v}) == price("${m}", 0), answer("${m}", ${v})]`), [true, "TypeError"], v);
    });
    row(`${m}: any other type that has __index__ asks, and its __index__ is not run`, () => {
        for (const v of ["Spy()", "Whole(3)", "np.array(3).view(Array)"]) {
            const [, why, ran] = get(`[spied.clear(), price("${m}", ${v})[1], len(spied)]`);
            assert.deepEqual([why, ran], [`not in dialect: .${m.split(".")[1]}() with a size that is not a plain whole number`, 0], v);
        }
    });
    row(`${m}: an array numpy will not convert costs no more than none and raises, an object it holds left alone`, () => {
        for (const v of ["np.array([1, 2])", "np.array([[3]])", "np.array(2.5)", "np.array(True)", "held(Spy())", "held(5)"])
            assert.deepEqual(get(`[spied.clear(), price("${m}", ${v}) == price("${m}", 0), answer("${m}", ${v}), len(spied)]`).slice(1), [true, "TypeError", 0], v);
    });
}

row("ENUMERATED: no numpy scalar type gives a method a size it was not charged for", () => {
    const got = JSON.parse(String(py.runPython(`
def kinds(t):
    return {t, *(k for s in t.__subclasses__() if s.__module__ == "numpy" for k in kinds(s))}
def one(t):
    try:
        v = t(3, "s") if t is np.timedelta64 or t is np.datetime64 else t(3)
    except Exception:
        return None
    a = answer("str.ljust", v)
    return [a, price("str.ljust", v)[1] != "", price("int.to_bytes", v) == price("int.to_bytes", 3), a == answer("str.ljust", 3)]
json.dumps({t.__name__: one(t) for t in kinds(np.generic) if one(t)})`, { globals: H })));
    assert.ok(Object.keys(got).length > 15, Object.keys(got).join(" "));
    for (const [name, [answer, asks, priced, accepted]] of Object.entries(got)) assert.ok(asks || (accepted ? priced : answer === "TypeError"), `${name}: ${answer}`);
    assert.deepEqual(["int8", "uint8", "int64", "uint64"].filter((n) => !(got[n][3] && got[n][2] && !got[n][1])), []);
});

row("a bound of any kind never costs less than the same plain number", () => {
    const calls = { "str.find": ["'b'", "V"], "str.replace": ["'a'", "'b' * 100000", "V"], "bytes.replace": ["b'a'", "b'b' * 100000", "V"], "str.split": ["','", "V"], "list.index": ["2", "V"], "bytes.hex": ["':'", "V"] };
    for (const [m, args] of Object.entries(calls)) for (const v of ["np.int64(1)", "np.array(1)", "Lies(1)"]) {
        const at = (x) => `price("${m}", ${args.join(", ").replace("V", x)})`;
        assert.equal(get(`${at(v)}[0] >= ${at("1")}[0]`), true, `${m} ${v}`);
    }
});

row("expandtabs by keyword costs what it costs by position, and a negative tab size still pays for the text it reads", () => {
    assert.deepEqual(get(`price("str.expandtabs", tabsize=${BIG})`), get(`price("str.expandtabs", ${BIG})`));
    assert.ok(get(`[RECV.update(str="a" * ${BIG} + "\\t"), price("str.expandtabs", -${BIG}), RECV.update(str="a\\tb")]`)[1][0] > 0);
});

row("center pays for a long receiver whatever the width", () => {
    assert.ok(get(`[RECV.update(bytes=b"a" * ${BIG}), price("bytes.center", 1), RECV.update(bytes=b"a\\tb")]`)[1][0] > 0);
});

row("a set method given a dict's items pays for the pairs, more than for the keys alone", () => {
    const [items, keys] = get(`[price("set.issubset", dict.fromkeys(range(100000)).items())[0], price("set.issubset", dict.fromkeys(range(100000)))[0]]`);
    assert.ok(items > keys, `${items} ${keys}`);
});

// --- a stated limit: an array's items are not charged ---

/** The charged methods that take the items of an argument. */
const TAKES = ["list.extend", "str.join", "set.update", ...["difference", "intersection", "symmetric_difference"].flatMap((m) => [`set.${m}`, `set.${m}_update`]),
    ...["isdisjoint", "issubset", "issuperset", "union"].map((m) => `set.${m}`), ...SCAN_METHODS.frozenset.map((m) => `frozenset.${m}`)];

// pin: an array, a Series and an Index are read through an iterator, which docs/spec/PYTHON_DIALECT.md states is not charged by length.
for (const [kind, made] of Object.entries({ array: "np.arange(N)", Series: "pd.Series(np.arange(N))", Index: "pd.Index(np.arange(N))" }))
    row(`an ${kind} given to a method that takes its items costs what an empty one costs`, () => {
        for (const m of TAKES) assert.deepEqual(get(`price("${m}", ${made.replace("N", "100000")})`), get(`price("${m}", ${made.replace("N", "0")})`), m);
    });

// --- in a cell ---

const text = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
/** One cell inside the dialect in a new namespace: `ran` its value as JSON, `ask` why it left the dialect, `err` what it raised. */
async function once(code) {
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserScript(code, "run", { nodes: WL.nodes }), { globals: ns });
    return { ask: text(ns, "_ml_not_in_dialect"), err: text(ns, "_err").trim().split("\n").at(-1), ran: text(ns, "_json_result") };
}

row("a size of each kind runs in a cell, and a loop of large ones asks when the budget is spent, however the size is given", async () => {
    for (const [recv, call] of [['"a"', "ljust"], ['"\\t"', "expandtabs"], ["(1)", "to_bytes"]]) for (const v of ["N", "np.int64(N)", "np.array(N)"]) {
        const code = (n, times) => `import numpy as np\nn = ${v.replace("N", n)}\nfor i in range(${times}):\n    x = ${recv}.${call}(n)\nlen(x)`;
        assert.deepEqual(await once(code(5, 1)), { ask: "", err: "", ran: "5" }, `${call} ${v}`);
        assert.match((await once(code(5000000, 400))).ask, /step budget/, `${call} ${v}`);
    }
});

// pin: the same stated limit, in a cell.
row("an array, a Series and an Index given to extend, set.update and join run", async () => {
    const r = await once('import numpy as np\nimport pandas as pd\ndf = pd.DataFrame({"a": ["x", "y"]}, index=["p", "q"])\nout = [len(set([0]).union(np.array([0, 1, 2, 3, 4])))]\nd = set(["x"])\nx = []\nfor v in [np.array(["m", "n"]), df["a"], df.index]:\n    x.extend(v)\n    d.update(v)\n    out.append(",".join(v))\n[*out, len(x), len(d)]');
    assert.deepEqual([r.ask, r.err, JSON.parse(r.ran || "null")], ["", "", [5, "m,n", "x,y", "p,q", 6, 6]]);
});
