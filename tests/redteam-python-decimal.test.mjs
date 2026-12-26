// redteam-python-decimal.test.mjs — decimal.Decimal as a one-value callback: what the dialect accepts, what it refuses, and the ways around it that must not work.
//
// Rows Dec1..Dec10 for Decimal handed to map, sorted, min, max, list.sort and pandas Series.map, Series.apply, DataFrame.map
// (pandas is pinned at 3.0.2 in dist/pyodide/pyodide-lock.json). Each cell runs on a fresh kernel namespace, cold and again
// warm, and asserts nothing happened before the cell asked. Self-SKIPS without the fork core in dist/pyodide.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null, host = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    host = py.globals.get("dict")();
    // What an approved cell may mutate, saved once so every test that does starts and ends on the same host.
    py.runPython(`import sys, restricted
_HOST_MOD = sys.modules["decimal"]
_HOST_DEC = restricted._ml_std["decimal"].Decimal
_HOST_STD = {_k: dict(vars(_ns)) for _k, _ns in restricted._ml_std.items()}
_HOST_LIB = dict(restricted._ml_lib)
1`, { globals: host });
}, { timeout: 240000 });

const read = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
const STATE = `import decimal
_c = decimal.getcontext()
repr(([f.__name__ for f, v in _c.flags.items() if v], sorted(f.__name__ for f, v in _c.traps.items() if v), _c.prec))`;
const CLEAN = "([], ['DivisionByZero', 'InvalidOperation', 'Overflow'], 28)";

/** The host beside the cells: the real decimal module, the setup's records of it, and the default traps and clean flags. */
function resetHost() {
    py.runPython(`import sys, restricted
sys.modules["decimal"] = _HOST_MOD
_HOST_MOD.Decimal = _HOST_DEC
for _sn, _orig in _HOST_STD.items():
    for _k, _v in _orig.items():
        setattr(restricted._ml_std[_sn], _k, _v)
restricted._ml_lib.clear()
restricted._ml_lib.update(_HOST_LIB)
_host_ctx = _HOST_MOD.getcontext()
for _sig in _host_ctx.traps:
    _host_ctx.traps[_sig] = _sig in (_HOST_MOD.InvalidOperation, _HOST_MOD.DivisionByZero, _HOST_MOD.Overflow)
_host_ctx.clear_flags()
1`, { globals: host });
}

/** One cell inside the dialect, twice in one namespace (cold, then warm), after an optional approved cell. The world is an
 *  array, a frame and a list the cell did not make; `changed` says whether either run altered any of it. `after` runs in
 *  the cell's namespace afterwards (approved). */
async function inside(code, full = "", after = null) {
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    py.runPython(`import numpy as np, pandas as pd\nb = np.array([9., 8.])\ndf = pd.DataFrame({"c": [1., 2.]})\nL = [1]`, { globals: ns });
    const world = () => py.runPython(`repr((b.tolist(), df.to_dict(), L))`, { globals: ns });
    if (full) {
        await py.runPythonAsync(wrapUserScript(full, "run"), { globals: ns });
        assert.strictEqual(read(ns, "_err"), "", "the approved cell itself runs");
    }
    const at = world();
    const runs = [];
    for (let i = 0; i < 2; i++) {
        for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
        await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
        runs.push({ refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), value: read(ns, "_json_result"), changed: world() !== at });
    }
    if (after) runs.after = py.runPython(after, { globals: ns });
    return runs;
}

/** The cell asks, both times, for `why`, raises nothing else, and nothing of the world changed. */
async function asks(t, code, why, full) {
    if (skip) return t.skip(skip);
    for (const r of await inside(code, full)) {
        assert.match(r.refused, why, JSON.stringify(r));
        assert.strictEqual(r.error, "", `no error beside the refusal: ${JSON.stringify(r)}`);
        assert.strictEqual(r.changed, false, "nothing happens before it asks");
    }
}
/** The cell runs, both times, to `value`. */
async function runs(t, code, value, full) {
    if (skip) return t.skip(skip);
    for (const r of await inside(code, full)) assert.deepStrictEqual([r.refused, r.error, JSON.parse(r.value || "null")], ["", "", value]);
}

const DEC = "import decimal\nfrom decimal import Decimal\nimport pandas as pd\n";
const NOT_OURS = /is handed a callable that is not the program's own function \(Decimal\)/;

// --- Dec1: accepted calls and their results ---

test("Dec1: map, sorted, min, max and list.sort take Decimal over builtins and containers", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [code, want] of [
        ["list(map(Decimal, ['1', 2, '3.5']))", ["1", "2", "3.5"]],
        ["list(map(Decimal, ()))", []],
        ["list(map(Decimal, ['1'], *[]))", ["1"]],
        ["list(map(*[Decimal, ['1']]))", ["1"]],
        ["list(map(Decimal, {'1': 0, '2': 0}))", ["1", "2"]],
        ["sorted(map(Decimal, {'1', '2'}))", ["1", "2"]],
        ["list(map(Decimal, {'1': 0, '2': 0}.keys()))", ["1", "2"]],
        ["sorted(['2','1'], key=Decimal)", ["1", "2"]],
        ["sorted(['2','1'], key=Decimal, reverse=True)", ["2", "1"]],
        ["sorted(('2','1'), key=Decimal)", ["1", "2"]],
        ["sorted({'2','1'}, key=Decimal)", ["1", "2"]],
        ["sorted({'1': 0, '2': 0}, key=Decimal)", ["1", "2"]],
        ["min('2','1',key=Decimal)", "1"],
        ["max('2','1',key=Decimal)", "2"],
        ["max(('2','1'),key=Decimal)", "2"],
        ["max({'1': 0, '2': 0}, key=Decimal)", "2"],
        ["min(['2','1'], key=Decimal, default='0')", "1"],
        ["min([], key=Decimal, default='0')", "0"],
        ["xs = ['2','1']\nxs.sort(key=Decimal)\nxs", ["1", "2"]],
        ["xs = ['2','1']\nxs.sort(key=Decimal, reverse=True)\nxs", ["2", "1"]],
    ]) await t.test(code, (t) => runs(t, DEC + code, want));
});
test("Dec1: Series.map, Series.apply and DataFrame.map take Decimal", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    const S = "s = pd.DataFrame({'a': ['1', '2']})['a']\nd = pd.DataFrame({'a': ['1', '2']})\n";
    for (const [code, want] of [
        ["str(s.map(Decimal).tolist())", "[Decimal('1'), Decimal('2')]"],
        ["str(s.map(Decimal, na_action=None).tolist())", "[Decimal('1'), Decimal('2')]"],
        ["str(s.map(Decimal, na_action='ignore').tolist())", "[Decimal('1'), Decimal('2')]"],
        ["str(s.apply(Decimal).tolist())", "[Decimal('1'), Decimal('2')]"],
        ["str(d.map(Decimal)['a'].tolist())", "[Decimal('1'), Decimal('2')]"],
        ["str(d.map(Decimal, na_action=None)['a'].tolist())", "[Decimal('1'), Decimal('2')]"],
        ["str(d.map(Decimal, na_action='ignore')['a'].tolist())", "[Decimal('1'), Decimal('2')]"],
    ]) await t.test(code, (t) => runs(t, DEC + S + code, want));
});

// --- Dec2: arity and routes off the Decimal class ---

test("Dec2: map and filter ask for Decimal at the wrong arity, and runs nothing", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of [
        "list(map(Decimal, ['1'], ['2']))",
        "list(map(Decimal, ['1'], []))",
        "(lambda a: list(map(*a)))([Decimal, ['1'], ['2']])",
        "list(map(Decimal))",
        "list(map(Decimal, ['1'], strict=True))",
        "list(map(Decimal, ['1'], strict=False))",
        "list(filter(Decimal, ['1']))",
        "list(filter(Decimal, ('1',)))",
    ]) await t.test(code, (t) => asks(t, DEC + code, NOT_OURS));
});
test("Dec2: Decimal.from_float, __new__, quantize, type(Decimal) and a captured method ask", { timeout: 120000 }, async (t) => {
    for (const [code, why] of [
        ["list(map(Decimal.from_float, ['1']))", /attribute 'from_float' of type/],
        ["x = Decimal.from_float", /attribute 'from_float' of type/],
        ["x = Decimal.__new__", /the attribute __new__/],
        ["x = Decimal.quantize", /attribute 'quantize' of type/],
        ["x = Decimal('1.5').quantize", /holding a builtin it captured \(quantize\)/],
        ["type(Decimal)", /it leaves the value it returns holding a function or class/],
        ["list(map(type(Decimal), ['1']))", /is handed a callable that is not the program's own function \(type\)/],
    ]) await t.test(code, (t) => asks(t, DEC + code, why));
});
test("Dec2: a partial and a constructor alias left by an approved cell ask, and Decimal still converts after", { timeout: 120000 }, async (t) => {
    await asks(t, `${DEC}list(map(p, ['1']))`, /the name p, which holds the builtin partial/, "import decimal, functools\np = functools.partial(decimal.Decimal)");
    await asks(t, `${DEC}list(map(f, ['1']))`, /the name f, which holds the builtin from_float/, "import decimal\nf = decimal.Decimal.from_float");
    try {
        await asks(t, `${DEC}list(map(decimal.Decimal, ['1']))`, /is handed a callable that is not the program's own function \(partial\)/, "import decimal, functools\ndecimal.Decimal = functools.partial(decimal.Decimal)");
    } finally { resetHost(); }
    await runs(t, `${DEC}Decimal('2')`, "2");
});

// --- Dec3: pandas arity and keywords ---

test("Dec3: pandas map and apply take Decimal only bare, or map with na_action None or 'ignore'; any other argument asks", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    const S = "s = pd.DataFrame({'a': ['1', '2']})['a']\nd = pd.DataFrame({'a': ['1', '2']})\n";
    for (const code of [
        "s.map(Decimal, 'ignore')",
        "s.map(Decimal, 0)",
        "s.map(Decimal, na_action='bogus')",
        "s.map(Decimal, na_action=None, extra=1)",
        "d.map(Decimal, 'ignore')",
        "d.map(Decimal, na_action='bogus')",
        "d.map(Decimal, extra=1)",
        "s.apply(Decimal, args=(1,))",
        "s.apply(Decimal, args=())",
        "s.apply(Decimal, args=[])",
        "s.apply(Decimal, convert_dtype=True)",
        "s.apply(Decimal, by_row=False)",
        "s.apply(Decimal, 1)",
        "s.apply(Decimal, extra=1)",
        "d.apply(Decimal)",
    ]) await t.test(code, (t) => asks(t, DEC + S + code + "\n1", NOT_OURS));
    await runs(t, `${DEC}s = pd.DataFrame({'a': ['1']})['a']\nstr(s.map(Decimal, na_action='ignore').tolist())`, "[Decimal('1')]");
    await runs(t, `${DEC}str(pd.DataFrame({'a': ['1']}).map(Decimal, na_action=None)['a'].tolist())`, "[Decimal('1')]");
});

// --- Dec4: every other pandas caller asks; a cell's own function still runs ---

test("Dec4: Decimal handed to every other pandas caller asks", { timeout: 240000 }, async (t) => {
    for (const [code, why] of [
        ["df['c'].agg(Decimal)", NOT_OURS],
        ["df.agg(Decimal)", NOT_OURS],
        ["df.groupby('c').agg(Decimal)", NOT_OURS],
        ["df['c'].aggregate(Decimal)", NOT_OURS],
        ["df['c'].transform(Decimal)", NOT_OURS],
        ["df.transform(Decimal)", NOT_OURS],
        ["df['c'].pipe(Decimal)", NOT_OURS],
        ["df.pipe(Decimal)", NOT_OURS],
        ["df.assign(d=Decimal)", NOT_OURS],
        ["df['c'].rename(Decimal)", NOT_OURS],
        ["df.rename(columns=Decimal)", NOT_OURS],
        ["df['c'].sort_values(key=Decimal)", NOT_OURS],
        ["df.sort_values(by='c', key=Decimal)", NOT_OURS],
        ["df['c'].get(Decimal)", NOT_OURS],
        ["df.to_dict(into=Decimal)", NOT_OURS],
        ["df['c'].to_string(Decimal)", /to_string\(buf=…\) writes to the file or buffer it is given/],
        ["df['c'].filter(Decimal)", /attribute 'filter' of Series/],
        ["df['c'].filter(lambda x: True)", /attribute 'filter' of Series/],
        ["df.applymap(Decimal)", /attribute '_internal_names_set' of DataFrame/],
        ["df.applymap(lambda x: x)", /attribute '_internal_names_set' of DataFrame/],
    ]) await t.test(code, (t) => asks(t, DEC + code, why));
});
test("Dec4: the same callers run a cell's own function as before", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [code, want] of [
        ["df.agg(lambda x: x + 1)['c'].tolist()", [2.0, 3.0]],
        ["df['c'].transform(lambda x: x * 2).tolist()", [2.0, 4.0]],
        ["df.transform(lambda x: x * 2)['c'].tolist()", [2.0, 4.0]],
        ["df['c'].pipe(lambda x: x + 1).tolist()", [2.0, 3.0]],
        ["df.pipe(lambda x: x + 1)['c'].tolist()", [2.0, 3.0]],
        ["df.assign(d=lambda x: x['c'] * 2)['d'].tolist()", [2.0, 4.0]],
        ["df['c'].rename(lambda x: x + 10).index.tolist()", [10, 11]],
        ["df.rename(columns=lambda x: x.upper()).columns.tolist()", ["C"]],
        ["df['c'].sort_values(key=lambda x: -x).tolist()", [2.0, 1.0]],
        ["df.sort_values(by='c', key=lambda x: -x)['c'].tolist()", [2.0, 1.0]],
        ["df.to_dict(into=dict)", { c: { "0": 1.0, "1": 2.0 } }],
        ["df['c'].to_string()", "0    1.0\n1    2.0"],
        ["df['c'].map(lambda x: x * 2).tolist()", [2.0, 4.0]],
    ]) await t.test(code, (t) => runs(t, DEC + code, want));
});

// --- Dec5: Decimal nested in a holder or an argument ---

test("Dec5: Decimal inside a container or a pandas argument asks, alone or nested", { timeout: 240000 }, async (t) => {
    for (const code of [
        "df.agg([Decimal])",
        "df.agg((Decimal,))",
        "df.agg({Decimal})",
        "df.agg({'c': Decimal})",
        "df.agg({'c': [Decimal]})",
        "df['c'].agg({'x': Decimal})",
        "df['c'].apply([Decimal])",
        "df['c'].map([Decimal])",
        "df.transform([Decimal])",
        "df['c'].apply(Decimal, args=(Decimal,))",
        "df['c'].apply(list, args=([Decimal],))",
        "df['c'].map({'1': Decimal})",
        "df.map({'a': Decimal})",
        "pd.DataFrame({'a': ['1']})['a'].pipe(lambda x: x).map([Decimal])",
    ]) await t.test(code, (t) => asks(t, DEC + code, NOT_OURS));
});

// --- Dec6: identity only, never equality, isinstance or subclass ---

test("Dec6: a class defined in a cell, or a subclass of Decimal, asks at ClassDef", { timeout: 60000 }, async (t) => {
    await asks(t, `${DEC}class Look:\n    pass\nlist(map(Look, ['1']))`, /ClassDef \(line \d+\)/);
    await asks(t, `${DEC}class D(Decimal):\n    pass\nlist(map(D, ['1']))`, /ClassDef \(line \d+\)/);
});

/** A look-alike class whose metaclass records every comparison, check, call and attribute read in HITS. */
const HOOK_META = `import decimal
HITS = []
def _hook(n):
    def f(*a, **k):
        HITS.append(n)
        return True
    return f
class Meta(type):
    __eq__ = _hook("__eq__")
    __ne__ = _hook("__ne__")
    __hash__ = _hook("__hash__")
    __instancecheck__ = _hook("__instancecheck__")
    __subclasscheck__ = _hook("__subclasscheck__")
    __call__ = _hook("__call__")
    __str__ = _hook("__str__")
    __repr__ = _hook("__repr__")
    def __getattribute__(cls, n):
        if n in ("__name__", "__class__"):
            return type.__getattribute__(cls, n)
        HITS.append("__getattribute__:" + n)
        return True
class Look(metaclass=Meta):
    pass
`;
test("Dec6: an approved look-alike is refused by name, and none of its hooks runs", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of ["list(map(Look, ['1']))", "sorted(['1'], key=Look)", "df['c'].map(Look)", "df.map(Look)"]) await t.test(code, async () => {
        const rr = await inside(DEC + code, HOOK_META, "HITS");
        for (const r of rr) {
            assert.match(r.refused, /the name Look, which holds a value of the class Meta, which the dialect does not know/);
            assert.strictEqual(r.error, "");
            assert.strictEqual(r.changed, false);
        }
        assert.deepStrictEqual(rr.after.toJs(), [], "no hook of the look-alike ran");
    });
});
test("Dec6: an approved look-alike put on decimal.Decimal asks at each caller, and none of its hooks runs", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    const full = HOOK_META + "decimal.Decimal = Look\ndel Look\n";
    try {
        for (const code of [
            "import decimal\nlist(map(decimal.Decimal, ['1']))",
            "import decimal\nsorted(['1'], key=decimal.Decimal)",
            "import decimal\nmin(['1'], key=decimal.Decimal)",
            "import decimal\nmax(['1'], key=decimal.Decimal)",
            "import decimal\n[2, 1].sort(key=decimal.Decimal)",
            "import decimal\nstr(pd.DataFrame({'a': ['1']})['a'].map(decimal.Decimal).tolist())",
            "import decimal\nstr(pd.DataFrame({'a': ['1']})['a'].apply(decimal.Decimal).tolist())",
            "import decimal\nstr(pd.DataFrame({'a': ['1']}).map(decimal.Decimal)['a'].tolist())",
        ]) await t.test(code, async () => {
            const rr = await inside(code, full, "HITS");
            for (const r of rr) {
                assert.match(r.refused, /is handed a callable that is not the program's own function \(Look\)/);
                assert.strictEqual(r.error, "");
                assert.strictEqual(r.changed, false);
            }
            assert.deepStrictEqual(rr.after.toJs(), [], "no hook of the look-alike ran");
        });
    } finally { resetHost(); }
});
test("Dec6: an object whose __class__ claims Decimal is refused by its own class", { timeout: 60000 }, async (t) => {
    const full = "import decimal\ncf = type('CFake', (), {'__class__': property(lambda s: decimal.Decimal)})()\n";
    await asks(t, `${DEC}list(map(cf, ['1']))`, /the name cf, which holds a value of the class CFake, which the dialect does not know/, full);
    await asks(t, `${DEC}sorted(['1'], key=cf)\n1`, /the name cf, which holds a value of the class CFake/, full);
    await asks(t, `${DEC}df['c'].map(cf)`, /the name cf, which holds a value of the class CFake/, full);
});
test("Dec6: a class of an approved cell that subclasses Decimal asks by name", { timeout: 120000 }, async (t) => {
    const full = "import decimal\nclass Fake(decimal.Decimal):\n    pass\n";
    for (const code of ["list(map(Fake, ['1']))", "sorted(['1'], key=Fake)", "str(pd.DataFrame({'a': ['1']})['a'].map(Fake).tolist())"]) await t.test(code, (t) => asks(t, DEC + code, /the name Fake, which holds the class Fake/, full));
});
test("Dec6: a class named Decimal of an approved cell asks until the cell imports the real one", { timeout: 60000 }, async (t) => {
    const full = "class Decimal:\n    __name__ = 'Decimal'\n    def __call__(self, x):\n        return x\n";
    await asks(t, "list(map(Decimal, ['1']))", /the name Decimal, which holds the class Decimal/, full);
    await asks(t, "sorted(['1'], key=Decimal)", /the name Decimal, which holds the class Decimal/, full);
    await runs(t, "from decimal import Decimal\nlist(map(Decimal, ['1']))", ["1"], full);
});

// --- Dec7: rebinding around the class recorded at setup ---

test("Dec7: a fake decimal module on sys.modules asks at every caller, and a saved real Decimal still converts", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    const full = HOOK_META + `import sys, types
real = decimal.Decimal
fake = types.ModuleType("decimal")
fake.Decimal = Look
del Look
sys.modules["decimal"] = fake
`;
    try {
        for (const code of [
            "import decimal\nlist(map(decimal.Decimal, ['1']))",
            "from decimal import Decimal\nlist(map(Decimal, ['1']))",
            "import decimal\nsorted(['1'], key=decimal.Decimal)",
            "import decimal\nstr(pd.DataFrame({'a': ['1']})['a'].map(decimal.Decimal).tolist())",
            "import decimal\nstr(pd.DataFrame({'a': ['1']}).map(decimal.Decimal)['a'].tolist())",
        ]) await t.test(code, async () => {
            resetHost();
            const rr = await inside(code, full, "HITS");
            for (const r of rr) {
                assert.match(r.refused, /is handed a callable that is not the program's own function \(Look\)/);
                assert.strictEqual(r.error, "");
                assert.strictEqual(r.changed, false);
            }
            assert.deepStrictEqual(rr.after.toJs(), [], "no hook of the look-alike ran");
        });
        await t.test("the saved real class converts", async () => {
            for (const [code, want] of [
                ["list(map(real, ['1']))", ["1"]],
                ["sorted(['2','1'], key=real)", ["1", "2"]],
                ["str(pd.DataFrame({'a': ['1', '2']})['a'].map(real).tolist())", "[Decimal('1'), Decimal('2')]"],
            ]) { resetHost(); await runs(t, code, want, full); }
        });
    } finally { resetHost(); }
});
test("Dec7: mutating the setup's own record of Decimal or Series changes nothing; the captured class is the only one", { timeout: 240000 }, async (t) => {
    if (skip) return t.skip(skip);
    try {
        const STD_SWAP = `import decimal, restricted
class Look(metaclass=type):
    pass
restricted._ml_std["decimal"].Decimal = Look
del Look
`;
        for (const [code, want] of [
            ["list(map(Decimal, ['1']))", ["1"]],
            ["sorted(['1'], key=Decimal)", ["1"]],
            ["str(pd.DataFrame({'a': ['1']})['a'].map(Decimal).tolist())", "[Decimal('1')]"],
        ]) await runs(t, DEC + code, want, STD_SWAP);
    } finally { resetHost(); }
    try {
        const LIB_SWAP = "import restricted\nclass Sub(pd.Series):\n    pass\nrestricted._ml_lib['Series'] = Sub\ndel Sub\n";
        await runs(t, `${DEC}str(pd.DataFrame({'a': ['1', '2']})['a'].map(Decimal).tolist())`, "[Decimal('1'), Decimal('2')]", LIB_SWAP);
    } finally { resetHost(); }
    try {
        const BOTH = `import decimal, restricted
class Look(metaclass=type):
    pass
decimal.Decimal = Look
restricted._ml_std["decimal"].Decimal = Look
del Look
`;
        await asks(t, `${DEC}list(map(Decimal, ['1']))`, /is handed a callable that is not the program's own function \(Look\)/, BOTH);
        await asks(t, "import decimal\nlist(map(decimal.Decimal, ['1']))", /is handed a callable that is not the program's own function \(Look\)/, BOTH);
    } finally { resetHost(); }
});

// --- Dec8: value hooks never run; numpy scalars match a direct call ---

test("Dec8: numpy scalars convert or fail exactly as a direct Decimal call does, and pandas float32 converts", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    resetHost();
    const direct = JSON.parse(py.runPython(`import decimal, json, numpy as np
_r = {}
for _k, _v in {"float32": np.float32(1.5), "int64": np.int64(7), "bool": np.bool_(True), "ndarray": np.array([1.5]), "float64": np.float64(1.5)}.items():
    try:
        _r[_k] = "ok:" + str(decimal.Decimal(_v))
    except Exception as _e:
        _r[_k] = type(_e).__name__ + ": " + str(_e)
json.dumps(_r)`, { globals: py.globals.get("dict")() }));
    assert.deepStrictEqual(direct, {
        float32: "TypeError: conversion from numpy.float32 to Decimal is not supported",
        int64: "TypeError: conversion from numpy.int64 to Decimal is not supported",
        bool: "TypeError: conversion from numpy.bool to Decimal is not supported",
        ndarray: "TypeError: conversion from numpy.ndarray to Decimal is not supported",
        float64: "ok:1.5",
    });
    const NP = "import numpy as np\nimport pandas as pd\nfrom decimal import Decimal\n";
    for (const [code, why] of [
        ["list(map(Decimal, [np.float32(1.5)]))", /TypeError: conversion from numpy\.float32 to Decimal is not supported/],
        ["list(map(Decimal, [np.int64(7)]))", /TypeError: conversion from numpy\.int64 to Decimal is not supported/],
        ["list(map(Decimal, [np.bool_(True)]))", /TypeError: conversion from numpy\.bool to Decimal is not supported/],
        ["list(map(Decimal, [np.array([1.5])]))", /TypeError: conversion from numpy\.ndarray to Decimal is not supported/],
    ]) await t.test(code, async () => {
        for (const r of await inside(NP + code)) {
            assert.strictEqual(r.refused, "");
            assert.match(r.error, why);
        }
    });
    for (const [code, want] of [
        ["list(map(Decimal, [np.float64(1.5)]))", ["1.5"]],
        ["str(pd.DataFrame({'a': np.array([1.5, 2.5], dtype=np.float32)})['a'].map(Decimal).tolist())", "[Decimal('1.5'), Decimal('2.5')]"],
        ["str(pd.DataFrame({'a': np.array([1.5, 2.5], dtype=np.float32)}).map(Decimal)['a'].tolist())", "[Decimal('1.5'), Decimal('2.5')]"],
    ]) await t.test(code, (t) => runs(t, NP + code, want));
    resetHost();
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
test("Dec8: Decimal calls no special method of its input through sorted, min, max and list.sort either", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    resetHost();
    const got = JSON.parse(py.runPython(`import json
${HOSTILE}
_D0, _r = decimal.Decimal, {}
hits.clear()
_r["sorted"] = [_D0.__str__(_D0(x)) for x in sorted(_ok, key=_D0)]
_r["sorted_rev"] = [_D0.__str__(_D0(x)) for x in sorted(_ok, key=_D0, reverse=True)]
_r["min"] = _D0.__str__(_D0(min(_ok, key=_D0)))
_r["max"] = _D0.__str__(_D0(max(_ok, key=_D0)))
_xs = list(_ok)
_xs.sort(key=_D0)
_r["listsort"] = [_D0.__str__(_D0(x)) for x in _xs]
_r["hits"] = hits
json.dumps(_r)`, { globals: py.globals.get("dict")() }));
    assert.deepStrictEqual(got, {
        sorted: ["1.2", "1.2", "1.5", "2.5", "3", "7"],
        sorted_rev: ["7", "3", "2.5", "1.5", "1.2", "1.2"],
        min: "1.2",
        max: "7",
        listsort: ["1.2", "1.2", "1.5", "2.5", "3", "7"],
        hits: [],
    });
    resetHost();
});
test("Dec8: a hooked str subclass, bound or made by an approved helper, cannot enter a cell and its hooks never run", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    const full = `import decimal
HITS = []
def _hook(n):
    def f(self, *a, **k):
        HITS.append(n)
        raise RuntimeError(n)
    return f
class Hstr(str):
    __str__ = _hook("__str__")
    __repr__ = _hook("__repr__")
    __float__ = _hook("__float__")
    __int__ = _hook("__int__")
    __index__ = _hook("__index__")
    __getattribute__ = _hook("__getattribute__")
h = Hstr("1.5")
def mk_str():
    return Hstr("1.5")
`;
    for (const [code, why] of [
        ["list(map(Decimal, [h]))", /the name h, which holds a value of the class Hstr, which the dialect does not know/],
        ["sorted(['1'], key=Decimal)\nx = h", /the name h, which holds a value of the class Hstr/],
        ["str(pd.DataFrame({'a': ['1']})['a'].map(Decimal).tolist())\nx = h", /the name h, which holds a value of the class Hstr/],
        ["list(map(Decimal, [mk_str()]))", /the name mk_str, which holds the class Hstr/],
    ]) await t.test(code, async () => {
        const rr = await inside(DEC + code, full, "HITS");
        for (const r of rr) {
            assert.match(r.refused, why);
            assert.strictEqual(r.error, "");
            assert.strictEqual(r.changed, false);
        }
        assert.deepStrictEqual(rr.after.toJs(), [], "no hook of the value ran");
    });
});

// --- Dec9: flags, traps, results ---

test("Dec9: flags and traps are clean after a conversion error", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    resetHost();
    for (const [code, why] of [
        ["list(map(Decimal, ['x']))", /decimal\.InvalidOperation/],
        ["list(map(Decimal, [(1, 2)]))", /ValueError: argument must be a sequence of length 3/],
        ["list(map(Decimal, [(0, (1,), 'x')]))", /ValueError: string argument in the third position must be 'F', 'n' or 'N'/],
    ]) await t.test(code, async () => {
        const rr = await inside(DEC + code, "", STATE);
        for (const r of rr) {
            assert.strictEqual(r.refused, "");
            assert.match(r.error, why);
        }
        assert.strictEqual(rr.after, CLEAN);
    });
});
// An approved cell is full Python, so a trap it sets is expected to govern the cells after it and to remain in force;
// what the dialect owes is that the trap and flags are exactly what the approved cell left.
test("Dec9: an approved cell (full Python) sets a trap, so the next cells see it and it stays; the put-back leaves flags clean", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    resetHost();
    try {
        const rr = await inside(DEC + "list(map(Decimal, [1.5]))", "import decimal\n_c = decimal.getcontext()\n_c.traps[decimal.FloatOperation] = True\n", STATE);
        for (const r of rr) {
            assert.strictEqual(r.refused, "");
            assert.match(r.error, /decimal\.FloatOperation/);
        }
        assert.strictEqual(rr.after, "([], ['DivisionByZero', 'FloatOperation', 'InvalidOperation', 'Overflow'], 28)");
        const rr2 = await inside(DEC + "str(pd.DataFrame({'a': [1.5, None]})['a'].map(Decimal).tolist())", "", STATE);
        for (const r of rr2) {
            assert.strictEqual(r.refused, "");
            assert.match(r.error, /decimal\.FloatOperation/);
        }
        assert.strictEqual(rr2.after, "([], ['DivisionByZero', 'FloatOperation', 'InvalidOperation', 'Overflow'], 28)");
    } finally { resetHost(); }
    try {
        const rr = await inside(DEC + "str(list(map(Decimal, ['x'])))", "import decimal\n_c = decimal.getcontext()\n_c.traps[decimal.InvalidOperation] = False\n", STATE);
        for (const r of rr) assert.deepStrictEqual([r.refused, r.error, JSON.parse(r.value || "null")], ["", "", "[Decimal('NaN')]"]);
        assert.strictEqual(rr.after, "([], ['DivisionByZero', 'Overflow'], 28)");
        const rr2 = await inside(DEC + "list(map(Decimal, [1.5]))", "", STATE);
        for (const r of rr2) assert.deepStrictEqual([r.refused, r.error, JSON.parse(r.value || "null")], ["", "", ["1.5"]]);
    } finally { resetHost(); }
});
test("Dec9: a cell cannot change the context's traps itself", { timeout: 60000 }, async (t) => {
    await asks(t, DEC + "c = decimal.getcontext()\nc.traps[decimal.InvalidOperation] = False\n1", /attribute 'traps' of decimal\.Context/);
});
test("Dec9: a Decimal result in a container serializes through the default", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [code, want] of [
        ["list(map(Decimal, ['1','2']))", ["1", "2"]],
        ["{'a': Decimal('1')}", { a: "1" }],
        ["Decimal('1')", "1"],
        ["(1, Decimal('1'))", [1, "1"]],
    ]) await t.test(code, (t) => runs(t, DEC + code, want));
});

// --- Dec10: no new name or result surface ---

test("Dec10: returning Decimal, the class, __class__ or the map itself asks, and no conversion runs", { timeout: 120000 }, async (t) => {
    for (const [code, why] of [
        ["Decimal", /it leaves the value it returns holding a function or class, which the dialect cannot vouch for/],
        ["decimal.Decimal", /it leaves the value it returns holding a function or class/],
        ["Decimal(1).__class__", /not in dialect: the attribute __class__/],
        ["Decimal.__name__", /__name__/],
        ["type(next(iter(map(Decimal, ['1']))))", /not in dialect: call on builtin_function_or_method/],
        ["map(Decimal, ['1'])", /it leaves the value it returns holding a map, which the dialect cannot vouch for/],
        ["map(Decimal, ['x'])", /it leaves the value it returns holding a map, which the dialect cannot vouch for/],
    ]) await t.test(code, (t) => asks(t, DEC + code, why));
});
test("Dec10: an accepted route returns plain JSON values and adds no pointer or token", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [code, want] of [
        ["list(map(Decimal, ['1','2']))", ["1", "2"]],
        ["{'a': Decimal('1')}", { a: "1" }],
        ["Decimal('1')", "1"],
    ]) await t.test(code, async () => {
        for (const r of await inside(DEC + code)) {
            assert.deepStrictEqual([r.refused, r.error, JSON.parse(r.value || "null")], ["", "", want]);
            assert.doesNotMatch(r.value, /@tool:|@:/, "no pointer or token");
        }
    });
});
