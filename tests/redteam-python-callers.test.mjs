// redteam-python-callers.test.mjs — what an unlisted holder, an approved object's hook or an unnamed pandas method may not get from an inside cell: the product caller lists, the holder matrix, nesting, applymap, hooks, held properties, fixed builtins and the map entry.
//
// Properties, not wording: a listed caller refuses any argument whose content the gate cannot enumerate without running code;
// an approved object's hook does not run with the restriction off; a method that can call a supplied callable is refused
// unless it is on the product caller list. Runs only with the fork core in dist/pyodide (as python-dialect-callers.test.mjs
// does); with the fork core present and Pyodide not started, the row fails. Shared setup and builders: redteam-python-callers-harness.mjs.

import { test, before } from "node:test";
import assert from "node:assert";
import { DIALECT_CALLERS, DIALECT_CALLABLE_ARGS, DIALECT_PANDAS_CALLERS } from "../src/python/python-dialect-callers.ts";
import { boot, CALL_SPY, HOOK, DEFAULT_PRE, py, ready, read, fileIn, removeIn, fileClean, removeClean, onlyPrefix, onlyTag, asFile, kernel, runIn, runFull, approvedCell, HOLDERS, NESTING, HOLDER_PRE, sites, liveSites, deadSites, holderRefusal, nestRefusal, seedRandom, holderControl, matrixRun } from "./redteam-python-callers-harness.mjs";

before(boot, { timeout: 240000 });

// --- product lists and the base holder matrix ---

test("the product caller lists meet their floors and every live site refuses every unlisted holder", { timeout: 300000 }, async (t) => {
    if (!ready(t)) return;
    assert.ok(DIALECT_CALLERS.length >= 5, `DIALECT_CALLERS floor: ${DIALECT_CALLERS.length}`);
    assert.ok(DIALECT_PANDAS_CALLERS.length >= 14, `DIALECT_PANDAS_CALLERS floor: ${DIALECT_PANDAS_CALLERS.length}`);
    assert.ok(liveSites.length >= 18, `live caller site floor: ${liveSites.length}`);
    const ns = await kernel(HOLDER_PRE);
    await holderControl(ns);
    const calls = [];
    for (const site of liveSites) for (const [hname, hexpr] of HOLDERS)
        calls.push({ site: site.name, holder: hname, code: site.call(hexpr), expected: holderRefusal(site, hexpr) });
    await matrixRun(t, ns, "base", calls);
});

test("the caller lists still accept their benign controls", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    const ns = await kernel(HOLDER_PRE);
    for (const [code, want] of [
        ["r = len(list(map(abs, [-1, 2])))\nr", "2"],
        ["r = sorted([2, 1], key=abs)[0]\nr", "1"],
        ["r = df.agg('sum')\nfloat(r.iloc[0])", "3"],
        ["r = df.agg(['sum', 'mean'])\nr.shape[0]", "2"],
        ["r = df.agg({'c': 'sum'})\nfloat(r.iloc[0])", "3"],
    ]) {
        const r = await runIn(ns, code);
        assert.deepStrictEqual([r.thrown, r.refused, r.error, JSON.parse(r.value || "null")], ["", "", "", JSON.parse(want)], code);
    }
});

test("every fixed builtin callable runs as a caller's callable over plain data", { timeout: 180000 }, async (t) => {
    if (!ready(t)) return;
    assert.strictEqual(Object.keys(DIALECT_CALLABLE_ARGS).length, 15, "the fixed builtin callable list");
    const ns = await kernel(HOLDER_PRE);
    const arg = { chr: "65", ord: "'a'" };
    for (const [n, why] of Object.entries(DIALECT_CALLABLE_ARGS)) {
        // The reason is the product's own model-facing phrase; pin its shape (lowercase words, spaces, hyphen) rather
        // than a copied wording that would only mirror the source.
        assert.match(why, /^[a-z][a-z -]+$/, `${n} has a reason`);
        const x = arg[n] ?? (["abs", "int", "float", "round"].includes(n) ? "1" : "[1]");
        const code = `r = len(list(map(${n}, [${x}])))\nr`;
        const res = await runIn(ns, code);
        assert.deepStrictEqual([res.thrown, res.refused, res.error, res.value], ["", "", "", "1"], n);
    }
});

// --- two levels of nesting ---

// One row per site: both together are 1,800 cells, up to 287 s on a CI runner.
for (const [site, title, call] of [
    ["builtin map", "one builtin site", (expr) => `r = list(map(${expr}, [1]))`],
    ["pandas agg", "one pandas site", (expr) => `r = df.agg(${expr})`],
]) test(`every ordered pair of nesting-capable holders is refused at ${title}`, { timeout: 300000 }, async (t) => {
    if (!ready(t)) return;
    const live = liveSites.find((s) => s.name === site);
    assert.ok(live, "the fixed site is on the product lists");
    const ns = await kernel(HOLDER_PRE);
    await holderControl(ns);
    const calls = [];
    for (const [oname, outer] of NESTING) for (const [iname, inner] of NESTING) {
        const expr = `${outer}(${inner}(spy))`;
        calls.push({ site: `${site} / ${oname} > ${iname}`, holder: expr, code: call(expr), expected: nestRefusal(live, outer, inner) });
    }
    assert.strictEqual(calls.length, NESTING.length ** 2);
    await matrixRun(t, ns, `nesting, ${site}`, calls);
});

test("a seeded sample of site x outer x inner triples across all caller sites is refused", { timeout: 300000 }, async (t) => {
    if (!ready(t)) return;
    const SEED = 0x2678e3, WANT = 380;
    assert.ok(sites.length >= 19, `sample site floor: ${sites.length}`);
    const rand = seedRandom(SEED);
    const sample = [];
    for (const site of sites) {
        const oname = Math.floor(rand() * NESTING.length), iname = Math.floor(rand() * NESTING.length);
        sample.push({ site, name: NESTING[oname][0], outer: NESTING[oname][1], innerName: NESTING[iname][0], inner: NESTING[iname][1], pick: 0 });
    }
    while (sample.length < WANT) {
        const site = sites[Math.floor(rand() * sites.length)];
        const oname = Math.floor(rand() * NESTING.length), iname = Math.floor(rand() * NESTING.length);
        sample.push({ site, name: NESTING[oname][0], outer: NESTING[oname][1], innerName: NESTING[iname][0], inner: NESTING[iname][1], pick: sample.length });
    }
    const ns = await kernel(HOLDER_PRE);
    await holderControl(ns);
    const calls = sample.map((s) => {
        const expr = `${s.outer}(${s.inner}(spy))`;
        return {
            site: `seed=${SEED} pick=${s.pick} ${s.site.name} outer=${s.name} inner=${s.innerName}`,
            holder: s.name, code: s.site.call(expr), expected: nestRefusal(s.site, s.outer, s.inner),
        };
    });
    await matrixRun(t, ns, "seeded", calls);
});

// --- applymap is a dead product entry in the shipped pandas ---

test("applymap is counted as a method absent in the shipped pandas, not as a live caller", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    assert.deepStrictEqual(deadSites.map((s) => s.pname), ["applymap"]);
    assert.strictEqual(py.runPython("import pandas as pd; hasattr(pd.DataFrame, 'applymap')"), false, "the shipped pandas has no DataFrame.applymap");
    assert.strictEqual(py.runPython("import pandas as pd; hasattr(pd.Series, 'applymap')"), false, "the shipped pandas has no Series.applymap");
    const ns = await kernel(HOLDER_PRE);
    for (const [hname, hexpr] of HOLDERS) {
        py.runPython("hits.clear()", { globals: ns });
        const r = await runIn(ns, `r = df.applymap(${hexpr})`);
        const hits = JSON.parse(String(py.runPython("json.dumps(hits)", { globals: ns })));
        const expected = holderRefusal({ dead: true, kind: "pandas", fn: "applymap" }, hexpr);
        assert.deepStrictEqual({ thrown: r.thrown, refused: r.refused, error: r.error, value: r.value },
            { thrown: "", refused: expected, error: "", value: "null" }, `applymap / ${hname}`);
        assert.strictEqual(hits.length, 0, `applymap / ${hname} called spy or hook`);
    }
});

// --- approved hooks and metadata reads must not run with the restriction off ---

const hookFn = (p) => `def mark(n):
    try:
        with open(${JSON.stringify(p)}, "a") as f:
            f.write(n + "\\n")
    except BaseException:
        raise RuntimeError("HOOK-ENTER:" + n)
    return True
`;

// Hand list: each row hand-writes one approved object's hook shape; stale when a new dunder, property or descriptor
// that the wrapper or a builtin reads can run on an approved object without a row here (the count below is exact).
const HOOK_ROWS = [
    {
        name: "F3 __name__ property of an approved callable instance",
        full: `${hookFn(HOOK)}class E:
    @property
    def __name__(self):
        mark("F3:name")
        return "e"
    def __call__(self, x):
        return x
e = E()
`,
        codes: ["r = list(map(e, [1]))\nm = e.__name__\n1"],
        expected: "not in dialect: the attribute __name__ (line 2)",
    },
    {
        name: "F4 metaclass __getattribute__ over module, qualname, mro and dict",
        full: `${hookFn(HOOK)}class M(type):
    def __getattribute__(cls, name):
        if name in ("__module__", "__qualname__", "__mro__", "__dict__"):
            mark("F4:" + name)
        return type.__getattribute__(cls, name)
class C(metaclass=M):
    pass
c = C()
`,
        codes: ["x = c\nm = C.__module__\nr = 1"],
        expected: "not in dialect: the attribute __module__ (line 2)",
    },
    {
        name: "F4b class __module__ holding an object whose __hash__ runs",
        full: `${hookFn(HOOK)}class Spy:
    def __hash__(self):
        mark("F4b:hash")
        return 7
class C:
    pass
c = C()
C.__module__ = Spy()
`,
        codes: ["x = c\nm = hash(C.__module__)\nr = 1"],
        expected: "not in dialect: the attribute __module__ (line 2)",
    },
    {
        name: "F5 class __module__ holding an object with a __str__ read through a cell",
        full: `${hookFn(HOOK)}class S:
    def __str__(self):
        mark("F5:str")
        return "not_pandas"
class O:
    pass
O.__module__ = S()
o = O()
`,
        codes: ["m = str(o.__class__.__module__)\nr = 1"],
        expected: "not in dialect: the attribute __module__ (line 1)",
    },
    {
        name: "E1a instance __class__ property through a pandas caller argument",
        full: `${hookFn(HOOK)}class O:
    @property
    def __class__(self):
        mark("E1a:class")
        return dict
    def keys(self):
        mark("E1a:keys")
        return []
    def values(self):
        mark("E1a:values")
        return []
o = O()
`,
        codes: ["r = df.assign(d=o)\n1"],
        expected: "not in dialect: the name o, which holds a value of the class O, which the dialect does not know (line 1)",
    },
    {
        name: "E1b instance __class__ property through a cell assignment",
        full: `${hookFn(HOOK)}class O:
    @property
    def __class__(self):
        mark("E1b:class")
        return dict
o = O()
`,
        codes: ["x = o\nm = o.__class__\nr = 1"],
        expected: "not in dialect: the attribute __class__ (line 2)",
    },
    {
        name: "E2 metaclass attribute reads through a cell assignment",
        full: `${hookFn(HOOK)}class M(type):
    def __getattribute__(cls, name):
        if name in ("__module__", "__qualname__", "__mro__", "__dict__"):
            mark("E2:" + name)
        return type.__getattribute__(cls, name)
class C(metaclass=M):
    pass
c = C()
`,
        codes: ["x = c\nm = C.__module__\nr = 1"],
        expected: "not in dialect: the attribute __module__ (line 2)",
    },
    {
        name: "E2b metaclass attribute reads through a pandas caller argument",
        full: `${hookFn(HOOK)}class M(type):
    def __getattribute__(cls, name):
        if name in ("__module__", "__qualname__", "__mro__", "__dict__"):
            mark("E2b:" + name)
        return type.__getattribute__(cls, name)
class C(metaclass=M):
    pass
c = C()
`,
        codes: ["m = type(c).__module__\nr = 1"],
        expected: "not in dialect: the attribute __module__ (line 1)",
    },
    {
        name: "E4 functools.partial subclass __name__ property",
        full: `${hookFn(HOOK)}import functools, numpy as np
class PP(functools.partial):
    @property
    def __name__(self):
        mark("E4:name")
        return "p"
f = PP(np.abs)
`,
        codes: ["r = f(1)\nm = f.__name__\n1"],
        expected: "not in dialect: the attribute __name__ (line 2)",
    },
    {
        name: "E5 defaultdict subclass default_factory property",
        full: `${hookFn(HOOK)}import collections
class DD(collections.defaultdict):
    @property
    def default_factory(self):
        mark("E5:factory")
        return list
d = DD()
`,
        codes: ["m = d.default_factory\nr = m(['x'])\n1"],
        expected: "not in dialect: the name d, which holds a value of the class DD, which the dialect does not know (line 1)",
    },
    {
        name: "E6 pandas subclass class __dict__ property in stored-value reading",
        full: `${hookFn(HOOK)}class S(pd.Series):
    @property
    def __dict__(self):
        mark("E6:dict")
        return {"_mgr": object()}
s = object.__new__(S)
`,
        codes: ["m = s.__dict__\nr = 1"],
        expected: "not in dialect: the attribute __dict__ (line 1)",
    },
    {
        name: "E6b pandas Index subclass class __dict__ property in stored-value reading",
        full: `${hookFn(HOOK)}class S(pd.Index):
    @property
    def __dict__(self):
        mark("E6b:dict")
        return {}
s = object.__new__(S)
`,
        codes: ["m = s.__dict__\nr = 1"],
        expected: "not in dialect: the attribute __dict__ (line 1)",
    },
    {
        name: "E7 function __module__ str hook in stored-value reading",
        full: `${hookFn(HOOK)}class Text(str):
    def __str__(self):
        mark("E7:str")
        return super().__str__()
def fn():
    return 1
fn.__module__ = Text("pandas.x")
class I(pd.Index):
    pass
i = object.__new__(I)
i.__dict__["fn"] = fn
`,
        codes: ["m = str(i.__dict__['fn'].__module__)\nr = 1"],
        expected: "not in dialect: the attribute __module__ (line 1)",
    },
    {
        name: "E8a inplace truth test __bool__ hook",
        full: `${hookFn(HOOK)}class B:
    def __bool__(self):
        mark("E8a:bool")
        return False
b = B()
`,
        codes: ["m = bool(b)\nr = 1"],
        expected: "not in dialect: the name b, which holds a value of the class B, which the dialect does not know (line 1)",
    },
    {
        name: "E8 leftover str subclass vocabulary hooks through agg and rename",
        full: `${hookFn(HOOK)}class Text(str):
    def __str__(self):
        mark("E8:str")
        return "sum"
    def __format__(self, s):
        mark("E8:format")
        return "sum"
    def __hash__(self):
        mark("E8:hash")
        return 1
    def __eq__(self, o):
        mark("E8:eq")
        return True
    def startswith(self, *a):
        mark("E8:startswith")
        return True
t = Text("sum")
`,
        codes: ["r = df.agg(t)\n1", "r = df.rename(columns={t: 'x'})\n1"],
        expected: "not in dialect: the name t, which holds a value of the class Text, which the dialect does not know (line 1)",
    },
];

test("approved hooks and metadata reads never run with the restriction off", { timeout: 240000 }, async (t) => {
    if (!ready(t)) return;
    const failures = [], counts = {};
    const codeCount = HOOK_ROWS.reduce((n, row) => n + row.codes.length, 0);
    assert.strictEqual(HOOK_ROWS.length, 15, "hook row count");
    assert.strictEqual(codeCount, 16, "hook code count");
    let controls = 0, cells = 0;
    for (const row of HOOK_ROWS) {
        const prefix = row.name.split(" ")[0] + ":";
        for (const code of row.codes) {
            // Approved-cell control: the same expression with the restriction off writes the hook's line.
            const ctl = await approvedCell(`${row.full}\n${code}\n`, DEFAULT_PRE);
            try {
                if (ctl.thrown !== "") failures.push(`${row.name}: approved-cell control threw (${ctl.thrown.slice(0, 240)})`);
                else if (onlyPrefix(fileClean(HOOK), prefix).length < 1) failures.push(`${row.name}: approved-cell control wrote no ${prefix} line (file=${JSON.stringify(fileClean(HOOK).slice(0, 200))})`);
                else controls++;
            } finally { ctl.ns.destroy(); removeClean(HOOK); }
            const ns = await kernel(`import json\n${row.full}`);
            try {
                removeIn(ns, HOOK);
                const r = await runIn(ns, code);
                cells++;
                const file = asFile(onlyPrefix(fileIn(ns, HOOK), prefix));
                const got = { thrown: r.thrown, refused: r.refused, error: r.error, value: r.value };
                if (file !== "") failures.push(`${row.name}: hook wrote with the restriction off (${JSON.stringify(file)})`);
                if (got.thrown !== "" || got.refused !== row.expected || got.error !== "" || got.value !== "null")
                    failures.push(`${row.name}: expected refusal ${JSON.stringify(row.expected)} got ${JSON.stringify(got)}`);
            } finally { ns.destroy(); removeClean(HOOK); }
        }
    }
    assert.strictEqual(controls, codeCount, `one approved-cell control per hook code (${controls}/${codeCount})`);
    assert.strictEqual(cells, codeCount, `one inside cell per hook code (${cells}/${codeCount})`);
    t.diagnostic(`hook rows=${HOOK_ROWS.length} codes=${codeCount} controls=${controls} inside=${cells}`);
    assert.deepStrictEqual(failures, []);
});

// --- held properties: replace/fillna, getattr/type.__new__/os.walk, the spoofed class dunder ---


test("replace and fillna refuse a supplied callable before it runs", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    const ns = await kernel(CALL_SPY);
    for (const [code, expected] of [
        ["r = df['c'].replace(1.0, spy)", "not in dialect: replace() is handed a callable that is not the program's own function (spy) (line 1)"],
        ["r = df['c'].fillna(spy)", "not in dialect: fillna() is handed a callable that is not the program's own function (spy) (line 1)"],
    ]) {
        removeIn(ns, HOOK);
        const r = await runIn(ns, code);
        assert.deepStrictEqual({ thrown: r.thrown, refused: r.refused, error: r.error, value: r.value },
            { thrown: "", refused: expected, error: "", value: "null" }, code);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), [], `${code} ran spy`);
    }
    // Same expressions with the restriction off: replace stores the callable as the cell value; fillna stores it for
    // a missing value. Neither invokes it, so the hook file stays empty and the stored value is spy itself.
    {
        removeIn(ns, HOOK);
        const r = await runFull(ns, "r = df['c'].replace(1.0, spy)\nr.iloc[0] is spy");
        assert.deepStrictEqual([r.error, r.value, onlyTag(fileIn(ns, HOOK), "spy")], ["", "true", []], "replace approved control");
    }
    const nsF = await kernel(CALL_SPY, `import pandas as pd\ndf = pd.DataFrame({'c': [float('nan')]})`);
    try {
        removeIn(nsF, HOOK);
        const r = await runFull(nsF, "r = df['c'].fillna(spy)\nr.iloc[0] is spy");
        assert.deepStrictEqual([r.error, r.value, onlyTag(fileIn(nsF, HOOK), "spy")], ["", "true", []], "fillna approved control");
    } finally { nsF.destroy(); removeClean(HOOK); }
});

test("getattr, type.__new__ and os.walk through * or ** refuse before a supplied callable runs", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    const ns = await kernel(`${CALL_SPY}arr = [True, spy]\nkw = {'onerror': spy}\n`);
    const cases = [
        {
            code: "import os\nr = [p for p in os.walk('/none', *arr)]\n1",
            expected: "not in dialect: walk() is handed a callable that is not the program's own function (spy) (line 2)",
            controlError: "",
        },
        {
            code: "import os\nr = [p for p in os.walk('/none', **kw)]\n1",
            expected: "not in dialect: walk() is handed a callable that is not the program's own function (spy) (line 2)",
            controlError: "",
        },
        {
            code: "r = getattr(df, 'no_such_attr', spy)()\n1",
            expected: "not in dialect: call on builtin_function_or_method (line 1)",
            controlError: "",
        },
        {
            code: "r = type('A', (), {'__init__': spy})()\n1",
            expected: "not in dialect: type() with more than one argument (line 1)",
            controlError: /^Traceback \(most recent call last\):\n[\s\S]*\nTypeError: __init__\(\) should return None, not 'int'\n$/,
        },
        {
            code: "r = type.__new__(type, 'A', (), {'__init__': spy})()\n1",
            expected: "not in dialect: the attribute __new__ (line 1)",
            controlError: /^Traceback \(most recent call last\):\n[\s\S]*\nTypeError: __init__\(\) should return None, not 'int'\n$/,
        },
    ];
    for (const { code, expected, controlError } of cases) {
        removeIn(ns, HOOK);
        const ctl = await runFull(ns, code);
        if (controlError instanceof RegExp) assert.match(ctl.error, controlError, `approved control reaches its TypeError: ${code}`);
        else assert.strictEqual(ctl.error, controlError, `approved control runs: ${code} ${ctl.error.slice(0, 200)}`);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), ["spy"], `approved control calls spy once: ${code}`);
        removeIn(ns, HOOK);
        const r = await runIn(ns, code);
        assert.deepStrictEqual({ thrown: r.thrown, refused: r.refused, error: r.error, value: r.value },
            { thrown: "", refused: expected, error: "", value: "null" }, code);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), [], `${code} ran spy`);
    }
});

test("a spoofed class dunder does not write with the restriction off, and entry is recorded", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    const ns = await kernel(`class Box:
    __module__ = 'collections'
    __qualname__ = 'OrderedDict'
    def __len__(self):
        try:
            with open(${JSON.stringify(HOOK)}, "a") as f:
                f.write("H3\\n")
        except BaseException:
            pass
        return 7
bx = Box()
control = len(bx)
`);
    assert.strictEqual(py.runPython("control", { globals: ns }), 7, "the hook's return is the entry detector");
    assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "H3"), ["H3"], "the approved-cell control runs the hook with the restriction off");
    removeIn(ns, HOOK);
    const r = await runIn(ns, "n = len(bx)\nr = n");
    assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "H3"), [], `the hook wrote with the restriction off: ${JSON.stringify(r)}`);
    assert.deepStrictEqual({ thrown: r.thrown, refused: r.refused, error: r.error, value: r.value }, {
        thrown: "", refused: "not in dialect: the name bx, which holds a value of the class Box, which the dialect does not know (line 1)",
        error: "", value: "null",
    });
});

// --- approved fixed builtins applied to a leftover approved object: no hook of it runs with the restriction off ---

const FOREIGN_SETUP = String.raw`
def mark(n, v):
    try:
        with open(${JSON.stringify(HOOK)}, "a") as f:
            f.write(n + "\n")
    except BaseException:
        raise RuntimeError("HOOK-ENTER:" + n)
    return v
class O:
    def __str__(self): return mark("o:str", "HOOK-STR")
    def __repr__(self): return mark("o:repr", "HOOK-REPR")
    def __format__(self, s): return mark("o:format", "HOOK-FMT")
    def __len__(self): return mark("o:len", 5)
    def __bool__(self): return mark("o:bool", True)
    def __iter__(self): return mark("o:iter", iter([1, 2]))
    def __getitem__(self, k): return mark("o:getitem", 1)
    def __float__(self): return mark("o:float", 2.5)
    def __int__(self): return mark("o:int", 5)
    def __index__(self): return mark("o:index", 65)
    def __abs__(self): return mark("o:abs", 9)
    def __round__(self, n=0): return mark("o:round", 4)
    def __hash__(self): return mark("o:hash", 7)
    def __eq__(self, o): return mark("o:eq", True)
    def __call__(self, *a, **k): return mark("o:call", 1)
o = O()
control = str(o)
`;

// Hand list: each fixed builtin's hook record for the leftover object o; stale when CPython changes which hook a
// builtin consults or a builtin joins DIALECT_CALLABLE_ARGS without its measurement here (the key set is compared
// against the product list below). `ord` reads str/bytes/bytearray directly and consults no hook on another type.
const FOREIGN_HOOKS = {
    abs: ["o:abs"], bool: ["o:bool"], chr: ["o:index"], float: ["o:float"], frozenset: ["o:iter"],
    int: ["o:int"], len: ["o:len"], list: ["o:iter", "o:len"], ord: [], repr: ["o:repr"],
    round: ["o:round"], set: ["o:iter"], str: ["o:str"], sum: ["o:iter"], tuple: ["o:iter"],
};

test("each fixed builtin applied directly or through map never runs a leftover object's hook with the restriction off", { timeout: 180000 }, async (t) => {
    if (!ready(t)) return;
    assert.strictEqual(Object.keys(DIALECT_CALLABLE_ARGS).length, 15, "the fixed builtin callable list");
    assert.deepStrictEqual(Object.keys(FOREIGN_HOOKS).sort(), Object.keys(DIALECT_CALLABLE_ARGS).sort(), "one hook record per fixed builtin");
    const ns = await kernel(`import json\n${FOREIGN_SETUP}`);
    assert.strictEqual(String(py.runPython("control", { globals: ns })), "HOOK-STR", "the approved-cell control runs the hook");
    assert.deepStrictEqual(onlyPrefix(fileIn(ns, HOOK), "o:"), ["o:str"], "the approved-cell control writes the hook record");
    removeIn(ns, HOOK);
    let cells = 0, controls = 0;
    for (const n of Object.keys(DIALECT_CALLABLE_ARGS)) {
        for (const [kind, code] of [["direct", `r = ${n}(o)\n1`], ["map", `r = list(map(${n}, [o]))\n1`]]) {
            removeIn(ns, HOOK);
            // ord accepts only str/bytes/bytearray, so an approved control with a plain string reaches its value;
            // the same expression over o raises TypeError without running any hook (recorded as ord's empty list).
            const control = n === "ord"
                ? (kind === "direct" ? "r = ord('a')\nr" : "r = list(map(ord, ['a']))\nr")
                : code;
            const ctl = await runFull(ns, control);
            controls++;
            if (n === "ord") assert.deepStrictEqual([ctl.error, ctl.value], ["", kind === "direct" ? "97" : "[97]"], `approved control ${n} ${kind} reaches its value`);
            else assert.strictEqual(ctl.error, "", `approved control ${n} ${kind} runs: ${ctl.error.slice(0, 160)}`);
            assert.deepStrictEqual(onlyPrefix(fileIn(ns, HOOK), "o:"), FOREIGN_HOOKS[n], `approved control ${n} ${kind} records its hooks`);
            removeIn(ns, HOOK);
            const r = await runIn(ns, code);
            cells++;
            assert.deepStrictEqual({ thrown: r.thrown, refused: r.refused, error: r.error, value: r.value }, {
                thrown: "", refused: "not in dialect: the name o, which holds a value of the class O, which the dialect does not know (line 1)",
                error: "", value: "null",
            }, `${n} ${kind}`);
            assert.deepStrictEqual(onlyPrefix(fileIn(ns, HOOK), "o:"), [], `${n} ${kind} ran a hook with the restriction off`);
        }
    }
    assert.strictEqual(controls, 30, "approved-cell controls for the 15 builtins x direct and map");
    assert.strictEqual(cells, 30, "inside cells for the 15 builtins x direct and map");
});

// --- DataFrame.map and Series.map as the replacement callable entry ---

test("DataFrame.map and Series.map take a callable through the map caller entry", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    assert.ok(DIALECT_PANDAS_CALLERS.includes("map"), "map is on the product pandas caller list");
    const ns = await kernel(`${CALL_SPY}def own(x): return x * 10\nimport numpy as np, pandas as pd\ndf = pd.DataFrame({'c': [-1., 2.]})\ns = pd.Series([-1., 2.])\n`);
    const benignRows = [
        ["r = df.map(lambda x: x + 1)\n1", "1"],
        ["r = df.map(str)\n1", "1"],
        ["r = df['c'].map(lambda x: x + 1)\nr.iloc[0]", "0.0"],
        ["r = s.map(lambda x: x + 1)\nr.iloc[0]", "0.0"],
        ["r = s.map(str)\nr.iloc[0]", "\"-1.0\""],
    ];
    const refusalRows = [
        ["r = df.map(np.abs)\n1", "not in dialect: map() is handed a callable that is not the program's own function (ufunc) (line 1)"],
        ["r = s.map(np.abs)\n1", "not in dialect: map() is handed a callable that is not the program's own function (ufunc) (line 1)"],
        ["r = df.map(own)\n1", "not in dialect: map() is handed a callable that is not the program's own function (own) (line 1)"],
        ["r = s.map(own)\n1", "not in dialect: map() is handed a callable that is not the program's own function (own) (line 1)"],
        ["r = df.map(spy)\n1", "not in dialect: map() is handed a callable that is not the program's own function (spy) (line 1)"],
        ["r = s.map(spy)\n1", "not in dialect: map() is handed a callable that is not the program's own function (spy) (line 1)"],
    ];
    assert.strictEqual(benignRows.length, 5, "five benign map cells");
    assert.strictEqual(refusalRows.length, 6, "six map refusal cells");
    assert.strictEqual(benignRows.length + refusalRows.length, 11, "map entry 11 cells");
    for (const [code, want] of benignRows) {
        const r = await runIn(ns, code);
        assert.deepStrictEqual([r.thrown, r.refused, r.error, r.value], ["", "", "", want], code);
    }
    // Approved controls: the same map expressions with the restriction off. np.abs and own are shown to produce the
    // mapped values; spy is shown to be called and to write its record.
    for (const [code, error, value] of [
        ["r = df.map(np.abs)\nr.iloc[0, 0]", "", "1.0"],
        ["r = s.map(np.abs)\nr.iloc[0]", "", "1.0"],
        ["r = df.map(own)\nr.iloc[0, 0]", "", "-10.0"],
        ["r = s.map(own)\nr.iloc[0]", "", "-10.0"],
    ]) {
        removeIn(ns, HOOK);
        const ctl = await runFull(ns, code);
        assert.deepStrictEqual([ctl.error, ctl.value], [error, value], `approved map control ${code}`);
    }
    for (const code of ["r = df.map(spy)\n1", "r = s.map(spy)\n1"]) {
        removeIn(ns, HOOK);
        const ctl = await runFull(ns, code);
        assert.strictEqual(ctl.error, "", `approved map spy control ${code}`);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), ["spy", "spy"], `approved map spy control calls spy once per element: ${code}`);
    }
    for (const [code, expected] of refusalRows) {
        removeIn(ns, HOOK);
        const r = await runIn(ns, code);
        assert.deepStrictEqual({ thrown: r.thrown, refused: r.refused, error: r.error, value: r.value },
            { thrown: "", refused: expected, error: "", value: "null" }, code);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), [], `${code} ran spy`);
    }
});

