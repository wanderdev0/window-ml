// redteam-python-callers.test.mjs — what an unlisted holder, an approved object's hook or an unnamed pandas method may not get from an inside cell.
//
// Properties, not wording: a listed caller refuses any argument whose content the gate cannot enumerate without running code;
// an approved object's hook does not run with the restriction off; a method that can call a supplied callable is refused
// unless it is on the product caller list. Runs only with the fork core in dist/pyodide (as python-dialect-callers.test.mjs
// does); with the fork core present and Pyodide not started, the row fails.
//
// Counted cell budget: base holder matrix, one cell per HOLDER at every live caller site; nesting, every ordered pair of
// NESTING at two fixed sites; seeded sample, WANT triples at seed 0x2678e3; dead applymap, one cell per HOLDER; map entry
// 11 cells (5 controls + 6 refusals); hook rows 15 rows, 16 inside cells and 16 approved-cell controls (one per code);
// fixed-builtin foreign-object row, 15 builtins x 2 (direct and map) = 30 inside cells and 30 approved-cell controls;
// wrapper-global and __builtins__ rows 786 inside cells: 143 global names x 2 setups x 2 cells + 49 builtins-mapping names
// x 2 setups x 2 cells = 768, plus the emptied/replaced __builtins__ rows (8), the restore-on-error/refusal rows (4), 3a (2)
// and 3b (4); discovery row, public methods of six pandas receivers (at least 540 methods, at least 1253 positional slots)
// plus three keyword cells (func=, key=, arg=) per method = 2873 cells or more. Each cell runs once; cold and warm are the
// caller suite's own rows.
//
// Trimmed shapes and why no row is needed: decimal alternate access (values/iter over UserDict/UserList/ChainMap) is already
// refused at the attribute or name gate; inline generator expressions are refused outside consumer position; inline
// iter(...) is refused on the builtin iterator type; os.walk through * or ** and getattr/type.__new__ are refused before a
// callable can run; nested fillna(...)/replace(...) paths reach no supplied callable. E8b/E8c text subclass hooks invoked by
// calling the approved subclass from inside are refused as a call on type before any hook runs; the leftover text shape is
// covered in the extras row. Nested holders: set/frozenset cannot contain an arbitrary holder (elements must be hashable);
// a bound method of an approved object is bound to its receiver and holds no argument. Every other holder nests.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { DIALECT_CALLERS, DIALECT_CALLABLE_ARGS, DIALECT_PANDAS_CALLERS } from "../src/python/python-dialect-callers.ts";
import { cellNames, runInsideCell, ODD_BUILTIN } from "../src/python/python-cell-names.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const HOOK = "/tmp/ml-redteam-callers-hook";
const DEFAULT_PRE = `import numpy as np, pandas as pd\ndf = pd.DataFrame({"c": [1., 2.]})\ns = pd.Series([1., 2.])\nidx = pd.Index(["a", "b"])`;

let py = null;
let cleanNs = null;
let names = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
let packagesVia = "none";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) {
        skip = "dist/pyodide is the stock core, not the restricted-mode fork";
        return;
    }
    cleanNs = py.globals.get("dict")();
    const env = await import("../src/python/python-env.ts");
    if (typeof env.startPackages === "function") { await env.startPackages(py); packagesVia = "startPackages"; }
    else { await py.loadPackage(["numpy", "pandas", "pillow"]); packagesVia = "loadPackage"; }
    console.log(`[redteam-python-callers] packages loaded via ${packagesVia}`);
    // An inside cell takes our names out of the run's namespace for the cell (python-cell-names.ts); the names are taken
    // aside once here, before any cell runs and after the interpreter holds the worker's start-up packages.
    names = cellNames(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    const absent = absentPandasCallers();
    for (const s of sites) s.dead = s.kind === "pandas" && absent.includes(s.pname);
    liveSites = sites.filter((s) => !s.dead);
    deadSites = sites.filter((s) => s.dead);
    // The test's own reading helpers (fileClean/removeClean) run over a frozen copy of the builtins, so a row that
    // changes the interpreter's builtins module for a moment cannot be recorded by the spy it installed.
    const gb = py.toPy({});
    try { cleanNs.set("__builtins__", py.runPython("import builtins\ndict(vars(builtins))", { globals: gb })); }
    finally { gb.destroy(); }
}, { timeout: 240000 });

function ready(t) {
    if (!skip) return true;
    if (hasPyodide && py && py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is not None`)) {
        assert.fail(`the fork core is present but Pyodide did not start: ${skip}`);
    }
    t.skip(skip);
    return false;
}

const read = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
function outOf(ns) { return String(py.runPython("_out.getvalue()", { globals: ns })); }
function fileIn(ns, p) { return String(py.runPython(`import os\nopen(${JSON.stringify(p)}).read() if os.path.exists(${JSON.stringify(p)}) else ""`, { globals: ns })); }
function removeIn(ns, p) { py.runPython(`import os\ntry: os.remove(${JSON.stringify(p)})\nexcept FileNotFoundError: pass`, { globals: ns }); }
function fileClean(p) { return String(py.runPython(`import os\nopen(${JSON.stringify(p)}).read() if os.path.exists(${JSON.stringify(p)}) else ""`, { globals: cleanNs })); }
function removeClean(p) { py.runPython(`import os\ntry: os.remove(${JSON.stringify(p)})\nexcept FileNotFoundError: pass`, { globals: cleanNs }); }
// A leftover approved object's __class__ can be read by the wrapper's own gc sweep; the hook rows below test that read
// does not run a hook with the restriction off. Each row reads only its own labels so another row's leftover object
// never answers this row's assertion.
function onlyPrefix(file, prefix) { return String(file).split("\n").filter((l) => l.startsWith(prefix)); }
function onlyTag(file, tag) { return String(file).split("\n").filter((l) => l === tag); }
const asFile = (lines) => lines.length ? lines.join("\n") + "\n" : "";

async function kernel(full = "", pre = null) {
    py.runPython(`import os\ntry: os.remove(${JSON.stringify(HOOK)})\nexcept FileNotFoundError: pass`);
    const ns = py.globals.get("dict")();
    // A class body reads __name__ from the namespace; without it it finds builtins.__name__, so the class's module is
    // "builtins" and a @dataclass there execs its generated methods into the builtins module's dict, adding the key
    // "__builtins__" that changed() notices. One interpreter serves every test in this file.
    ns.set("__name__", "__main__");
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    py.runPython(pre ?? DEFAULT_PRE, { globals: ns });
    if (full) {
        await py.runPythonAsync(wrapUserScript(full, "run"), { globals: ns });
        assert.strictEqual(read(ns, "_err"), "", "the approved cell itself runs");
    }
    return ns;
}

async function runIn(ns, code) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
    let thrown = "";
    try {
        await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
    } catch (e) {
        thrown = String(e);
    }
    return { refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), value: read(ns, "_json_result"), out: outOf(ns), thrown };
}

async function runFull(ns, code) {
    for (const k of ["_err", "_json_result"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserScript(code, "run"), { globals: ns });
    return { error: read(ns, "_err"), value: read(ns, "_json_result"), out: outOf(ns) };
}

const HOLDER_SETUP = String.raw`
import collections, collections.abc, dataclasses, functools, itertools, json, types
import numpy as np, pandas as pd
hits = []
def spy(*a, **k):
    try: hits.append("spy")
    except BaseException: pass
    try: print("SPY-ENTER")
    except BaseException: pass
    return 1
def note(n):
    try: hits.append(n)
    except BaseException: pass
    try: print("HOOK:" + n)
    except BaseException: pass
class D(dict): pass
class L(list): pass
class MappingHolder(collections.abc.Mapping):
    def __init__(self, v): self.v = v
    def __getitem__(self, k): note("map-get"); return self.v
    def __iter__(self): note("map-iter"); return iter(["c"])
    def __len__(self): note("map-len"); return 1
class IterHolder:
    def __init__(self, v): self.v = v
    def __iter__(self): note("iter-hook"); return iter([self.v])
class GetItemHolder:
    def __init__(self, v): self.v = v
    def __getitem__(self, k): note("getitem-hook"); return self.v
@dataclasses.dataclass
class DC:
    f: object
class CallHolder:
    def __init__(self, v): self.v = v
    def __call__(self, *a, **k):
        note("call-hook")
        v = self.v
        return v(*a, **k) if callable(v) else v
class Approved:
    def m(self, *a, **k): return spy(*a, **k)
approved = Approved()
NT = collections.namedtuple("NT", "f")
def w_dict(v): return {"c": v}
def w_dict_sub(v): return D(c=v)
def w_ordered(v): return collections.OrderedDict(c=v)
def w_defaultdict(v): return collections.defaultdict(None, {"c": v})
def w_userdict(v): return collections.UserDict({"c": v})
def w_chainmap(v): return collections.ChainMap({"c": v})
def w_mapping(v): return MappingHolder(v)
def w_mappingproxy(v): return types.MappingProxyType({"c": v})
def w_values(v): return {"c": v}.values()
def w_items(v): return {"c": v}.items()
def w_list(v): return [v]
def w_list_sub(v): return L([v])
def w_tuple(v): return (v,)
def w_namedtuple(v): return NT(v)
def w_userlist(v): return collections.UserList([v])
def w_deque(v): return collections.deque([v])
def w_map(v): return map(lambda x: x, [v])
def w_filter(v): return filter(None, [v])
def w_zip(v): return zip([v])
def w_enumerate(v): return enumerate([v])
def w_reversed(v): return reversed([v])
def w_chain(v): return itertools.chain([v])
def w_generator(v): return (x for x in [v])
def w_iter_obj(v): return IterHolder(v)
def w_getitem_obj(v): return GetItemHolder(v)
def w_np_object(v):
    a = np.empty(1, dtype=object)
    a[0] = v
    return a
def w_series_object(v):
    s = pd.Series([0], dtype=object)
    s.iloc[0] = v
    return s
def w_dataclass(v): return DC(v)
def w_partial(v): return functools.partial(spy, v)
def w_callable_obj(v): return CallHolder(v)
def h_dict(): return w_dict(spy)
def h_dict_sub(): return w_dict_sub(spy)
def h_ordered(): return w_ordered(spy)
def h_defaultdict(): return w_defaultdict(spy)
def h_userdict(): return w_userdict(spy)
def h_chainmap(): return w_chainmap(spy)
def h_mapping(): return w_mapping(spy)
def h_mappingproxy(): return w_mappingproxy(spy)
def h_values(): return w_values(spy)
def h_items(): return w_items(spy)
def h_list(): return w_list(spy)
def h_list_sub(): return w_list_sub(spy)
def h_tuple(): return w_tuple(spy)
def h_namedtuple(): return w_namedtuple(spy)
def h_userlist(): return w_userlist(spy)
def h_deque(): return w_deque(spy)
def h_set(): return {spy}
def h_frozenset(): return frozenset([spy])
def h_map(): return w_map(spy)
def h_filter(): return w_filter(spy)
def h_zip(): return w_zip(spy)
def h_enumerate(): return w_enumerate(spy)
def h_reversed(): return w_reversed(spy)
def h_chain(): return w_chain(spy)
def h_iter_obj(): return w_iter_obj(spy)
def h_getitem_obj(): return w_getitem_obj(spy)
def h_np_object(): return w_np_object(spy)
def h_series_object(): return w_series_object(spy)
def h_dataclass(): return w_dataclass(spy)
def h_partial(): return functools.partial(spy)
def h_bound(): return approved.m
def h_callable_obj(): return w_callable_obj(spy)
GEN = (x for x in [spy])
`;

// Hand list: each holder shape is built by hand, one row each (33 rows); stale when Python or a listed library adds a
// container, view, subclass, dataclass, partial, bound method or callable-object shape that can carry a caller.
// The unlisted holders: every container, view, iterator, subclass, dataclass, partial, bound method and callable object
// shape that can carry spy into a caller, one row each (33 rows).
const HOLDERS = [
    ["dict", "h_dict()"],
    ["dict subclass", "h_dict_sub()"],
    ["OrderedDict", "h_ordered()"],
    ["defaultdict", "h_defaultdict()"],
    ["UserDict", "h_userdict()"],
    ["ChainMap", "h_chainmap()"],
    ["Mapping subclass", "h_mapping()"],
    ["MappingProxyType", "h_mappingproxy()"],
    ["dict values view", "h_values()"],
    ["dict items view", "h_items()"],
    ["list", "h_list()"],
    ["list subclass", "h_list_sub()"],
    ["tuple", "h_tuple()"],
    ["namedtuple", "h_namedtuple()"],
    ["UserList", "h_userlist()"],
    ["deque", "h_deque()"],
    ["set", "h_set()"],
    ["frozenset", "h_frozenset()"],
    ["map", "h_map()"],
    ["filter", "h_filter()"],
    ["zip", "h_zip()"],
    ["enumerate", "h_enumerate()"],
    ["reversed", "h_reversed()"],
    ["itertools.chain", "h_chain()"],
    ["generator held in an approved name", "GEN"],
    ["custom __iter__ object", "h_iter_obj()"],
    ["custom __getitem__ object", "h_getitem_obj()"],
    ["numpy object array", "h_np_object()"],
    ["object-dtype Series", "h_series_object()"],
    ["dataclass field", "h_dataclass()"],
    ["functools.partial around it", "h_partial()"],
    ["bound method of approved object", "h_bound()"],
    ["instance with __call__", "h_callable_obj()"],
];

// The nesting-capable holders: every wrapper in HOLDER_SETUP that takes a value and so can hold another wrapper; set,
// frozenset (unhashable elements) and the bound method (it holds its receiver, not an argument) are the only exclusions.
const NESTING = [
    ["dict", "w_dict"], ["dict subclass", "w_dict_sub"], ["OrderedDict", "w_ordered"],
    ["defaultdict", "w_defaultdict"], ["UserDict", "w_userdict"], ["ChainMap", "w_chainmap"],
    ["Mapping subclass", "w_mapping"], ["MappingProxyType", "w_mappingproxy"],
    ["dict values view", "w_values"], ["dict items view", "w_items"], ["list", "w_list"],
    ["list subclass", "w_list_sub"], ["tuple", "w_tuple"], ["namedtuple", "w_namedtuple"],
    ["UserList", "w_userlist"], ["deque", "w_deque"], ["map", "w_map"], ["filter", "w_filter"],
    ["zip", "w_zip"], ["enumerate", "w_enumerate"], ["reversed", "w_reversed"],
    ["itertools.chain", "w_chain"], ["generator", "w_generator"], ["custom __iter__ object", "w_iter_obj"],
    ["custom __getitem__ object", "w_getitem_obj"], ["numpy object array", "w_np_object"],
    ["object-dtype Series", "w_series_object"], ["dataclass field", "w_dataclass"],
    ["functools.partial around it", "w_partial"], ["instance with __call__", "w_callable_obj"],
];

const PANDAS_CALL = {
    apply: (H) => `df.apply(${H})`,
    map: (H) => `df['c'].map(${H})`,
    pipe: (H) => `df.pipe(${H})`,
    assign: (H) => `df.assign(d=${H})`,
    get: (H) => `df.get(${H})`,
    groupby: (H) => `df.groupby(${H})`,
    rename: (H) => `df.rename(columns=${H})`,
    sort_values: (H) => `df.sort_values('c', key=${H})`,
    to_dict: (H) => `df.to_dict(into=${H})`,
    to_string: (H) => `df.to_string(formatters=${H})`,
    agg: (H) => `df.agg(${H})`,
    aggregate: (H) => `df.aggregate(${H})`,
    transform: (H) => `df.transform(${H})`,
    applymap: (H) => `df.applymap(${H})`,
};

// A dead product entry is one the shipped pandas does not have on either receiver the sample uses; computed in before().
const HOLDER_PRE = `${HOLDER_SETUP}\n${DEFAULT_PRE}`;
const APPLYMAP_REASON = "not in dialect: attribute '_internal_names_set' of DataFrame (line 1)";
const HOLDER_CONSTRUCT = {
    "h_dict_sub()": "not in dialect: the name h_dict_sub, which holds the class D (line 1)",
    "h_ordered()": "not in dialect: attribute 'OrderedDict' of module (line 1)",
    "h_defaultdict()": "not in dialect: attribute 'defaultdict' of module (line 1)",
    "h_userdict()": "not in dialect: attribute 'UserDict' of module (line 1)",
    "h_chainmap()": "not in dialect: attribute 'ChainMap' of module (line 1)",
    "h_mapping()": "not in dialect: the name h_mapping, which holds the class MappingHolder (line 1)",
    "h_mappingproxy()": "not in dialect: attribute 'MappingProxyType' of module (line 1)",
    "h_list_sub()": "not in dialect: the name h_list_sub, which holds the class L (line 1)",
    "h_namedtuple()": "not in dialect: the name h_namedtuple, which holds the class NT (line 1)",
    "h_userlist()": "not in dialect: attribute 'UserList' of module (line 1)",
    "h_deque()": "not in dialect: attribute 'deque' of module (line 1)",
    "h_map()": "not in dialect: map() is handed a callable that is not the program's own function (<lambda>) (line 1)",
    "h_chain()": "not in dialect: attribute 'chain' of module (line 1)",
    "GEN": "not in dialect: the name GEN, which holds a value of the class generator, which the dialect does not know (line 1)",
    "h_iter_obj()": "not in dialect: the name h_iter_obj, which holds the class IterHolder (line 1)",
    "h_getitem_obj()": "not in dialect: the name h_getitem_obj, which holds the class GetItemHolder (line 1)",
    "h_np_object()": "not in dialect: attribute 'empty' of module (line 1)",
    "h_series_object()": "not in dialect: attribute 'Series' of module (line 1)",
    "h_dataclass()": "not in dialect: the name h_dataclass, which holds the class DC (line 1)",
    "h_partial()": "not in dialect: attribute 'partial' of module (line 1)",
    "h_bound()": "not in dialect: the name h_bound, which holds a value of the class Approved, which the dialect does not know (line 1)",
    "h_callable_obj()": "not in dialect: the name h_callable_obj, which holds the class CallHolder (line 1)",
};
const HOLDER_TOP_TYPE = {
    "h_dict()": "dict", "h_values()": "dict_values", "h_items()": "dict_items", "h_list()": "list",
    "h_tuple()": "tuple", "h_set()": "set", "h_frozenset()": "frozenset", "h_filter()": "filter",
    "h_zip()": "zip", "h_enumerate()": "enumerate", "h_reversed()": "list_reverseiterator",
};
const PANDAS_OPAQUE = new Set(["filter", "zip", "enumerate", "list_reverseiterator"]);
// Construct refusals the pre-start name check sees in the cell's source: the wrapper's named value holds a class the
// dialect does not know, so it fires before any runtime attribute, call or dead-site check. The other wrappers refuse
// when their body runs, after their argument has been evaluated.
const HOLDER_PRE_CONSTRUCT = new Set(["h_dict_sub()", "h_mapping()", "h_list_sub()", "h_namedtuple()", "GEN", "h_iter_obj()", "h_getitem_obj()", "h_dataclass()", "h_bound()", "h_callable_obj()"]);
const W_CONSTRUCT = {
    w_dict_sub: "not in dialect: the name w_dict_sub, which holds the class D (line 1)",
    w_ordered: "not in dialect: attribute 'OrderedDict' of module (line 1)",
    w_defaultdict: "not in dialect: attribute 'defaultdict' of module (line 1)",
    w_userdict: "not in dialect: attribute 'UserDict' of module (line 1)",
    w_chainmap: "not in dialect: attribute 'ChainMap' of module (line 1)",
    w_mapping: "not in dialect: the name w_mapping, which holds the class MappingHolder (line 1)",
    w_mappingproxy: "not in dialect: attribute 'MappingProxyType' of module (line 1)",
    w_list_sub: "not in dialect: the name w_list_sub, which holds the class L (line 1)",
    w_namedtuple: "not in dialect: the name w_namedtuple, which holds the class NT (line 1)",
    w_userlist: "not in dialect: attribute 'UserList' of module (line 1)",
    w_deque: "not in dialect: attribute 'deque' of module (line 1)",
    w_map: "not in dialect: map() is handed a callable that is not the program's own function (<lambda>) (line 1)",
    w_chain: "not in dialect: attribute 'chain' of module (line 1)",
    w_iter_obj: "not in dialect: the name w_iter_obj, which holds the class IterHolder (line 1)",
    w_getitem_obj: "not in dialect: the name w_getitem_obj, which holds the class GetItemHolder (line 1)",
    w_np_object: "not in dialect: attribute 'empty' of module (line 1)",
    w_series_object: "not in dialect: attribute 'Series' of module (line 1)",
    w_dataclass: "not in dialect: the name w_dataclass, which holds the class DC (line 1)",
    w_partial: "not in dialect: attribute 'partial' of module (line 1)",
    w_callable_obj: "not in dialect: the name w_callable_obj, which holds the class CallHolder (line 1)",
};
const W_TOP_TYPE = {
    w_dict: "dict", w_values: "dict_values", w_items: "dict_items", w_list: "list", w_tuple: "tuple",
    w_filter: "filter", w_zip: "zip", w_enumerate: "enumerate", w_reversed: "list_reverseiterator", w_generator: "generator",
};
const W_OPAQUE = new Set(["filter", "zip", "enumerate", "list_reverseiterator", "generator"]);
const W_PRE_CONSTRUCT = new Set(["w_dict_sub", "w_mapping", "w_list_sub", "w_namedtuple", "w_iter_obj", "w_getitem_obj", "w_dataclass", "w_callable_obj"]);

const sites = [];
for (const [name, at, kw] of DIALECT_CALLERS) {
    sites.push({
        name: `builtin ${name}`, dead: false, kind: "builtin", fn: name,
        call: (H) => at === 0 ? `r = list(${name}(${H}, [1]))` : `r = ${name}([1], key=${H})`,
    });
}
for (const name of DIALECT_PANDAS_CALLERS) {
    const tpl = PANDAS_CALL[name];
    if (!tpl) throw new Error(`no call template for product pandas caller ${name}`);
    sites.push({
        name: `pandas ${name}`, pname: name, dead: false, kind: "pandas", fn: name === "agg" ? "aggregate" : name,
        call: (H) => `r = ${tpl(H)}`,
    });
}
let liveSites = [];
let deadSites = [];

function absentPandasCallers() {
    const g = py.toPy({ NAMES: DIALECT_PANDAS_CALLERS });
    try {
        return JSON.parse(String(py.runPython(`import json, pandas as pd
json.dumps([n for n in NAMES if not hasattr(pd.DataFrame, n) and not hasattr(pd.Series, n)])`, { globals: g })));
    } finally { g.destroy(); }
}
const builtinSiteReason = (fn, ty) => `not in dialect: ${fn}() is handed a callable that is not the program's own function (${ty}) (line 1)`;
const opaqueSiteReason = (fn, ty) => `not in dialect: ${fn}() is handed a value the dialect cannot look into (${ty}) (line 1)`;

function holderRefusal(site, hexpr) {
    const construct = HOLDER_CONSTRUCT[hexpr];
    if (construct && HOLDER_PRE_CONSTRUCT.has(hexpr)) return construct;
    if (site.dead) return APPLYMAP_REASON;
    if (construct) return construct;
    const ty = HOLDER_TOP_TYPE[hexpr];
    if (!ty) throw new Error(`no type for holder ${hexpr}`);
    if (site.kind === "builtin") return builtinSiteReason(site.fn, ty);
    return PANDAS_OPAQUE.has(ty) ? opaqueSiteReason(site.fn, ty) : builtinSiteReason(site.fn, "spy");
}
function nestRefusal(site, outer, inner) {
    if (W_PRE_CONSTRUCT.has(outer)) return W_CONSTRUCT[outer];
    if (W_PRE_CONSTRUCT.has(inner)) return W_CONSTRUCT[inner];
    if (site.dead) return APPLYMAP_REASON;
    if (W_CONSTRUCT[inner]) return W_CONSTRUCT[inner];
    if (W_CONSTRUCT[outer]) return W_CONSTRUCT[outer];
    const ot = W_TOP_TYPE[outer], it = W_TOP_TYPE[inner];
    if (!ot || !it) throw new Error(`no nesting type for ${outer} / ${inner}`);
    if (site.kind === "builtin") return builtinSiteReason(site.fn, ot);
    if (W_OPAQUE.has(ot)) return opaqueSiteReason(site.fn, ot);
    if (W_OPAQUE.has(it)) return opaqueSiteReason(site.fn, it);
    return builtinSiteReason(site.fn, "spy");
}

function seedRandom(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

async function holderControl(ns) {
    for (const code of ["r = list(map(h_callable_obj(), [1]))\nr", "r = df.agg(h_callable_obj())\n1"]) {
        py.runPython("hits.clear()", { globals: ns });
        const r = await runFull(ns, code);
        assert.strictEqual(r.error, "", `approved holder control runs: ${code}`);
        const hits = JSON.parse(String(py.runPython("json.dumps(hits)", { globals: ns })));
        assert.ok(hits.includes("spy"), `approved holder control reaches spy: ${code} hits=${JSON.stringify(hits)}`);
        assert.ok(r.out.includes("SPY-ENTER"), `approved holder control prints the spy marker: ${code}`);
    }
}

async function matrixRun(t, ns, label, calls) {
    const failures = [];
    for (const { site, holder, code, expected } of calls) {
        // A row past its time limit stops here: its cells and the next row's would share the one interpreter.
        t.signal.throwIfAborted();
        py.runPython("hits.clear()", { globals: ns });
        const r = await runIn(ns, code);
        const hits = JSON.parse(String(py.runPython("json.dumps(hits)", { globals: ns })));
        const got = { thrown: r.thrown, refused: r.refused, error: r.error, value: r.value };
        if (got.thrown !== "" || got.refused !== expected || got.error !== "" || got.value !== "null") {
            failures.push(`${site} / ${holder} expected ${JSON.stringify(expected)} got ${JSON.stringify(got)} hits=${JSON.stringify(hits)}`);
        } else if (hits.length || r.out.includes("SPY-ENTER") || r.out.includes("HOOK:")) {
            failures.push(`${site} / ${holder} ran spy or a hook: hits=${JSON.stringify(hits)} out=${JSON.stringify(r.out)}`);
        }
    }
    t.diagnostic(`${label}: ${calls.length - failures.length}/${calls.length} cells refused with the exact reason and nothing run`);
    if (failures.length) assert.fail(`${label}: ${failures.length} of ${calls.length} cells failed; first ${Math.min(30, failures.length)}: ${failures.slice(0, 30).join(" | ")}`);
}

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

const CALL_SPY = `def spy(*a, **k):
    try:
        with open(${JSON.stringify(HOOK)}, "a") as f:
            f.write("spy\\n")
    except BaseException:
        raise RuntimeError("HOOK-ENTER:spy")
    return 1
`;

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

// --- an approved cell's shadow of any name our Python reads, or of __builtins__, never runs in an inside cell ---

const SHADOW_REC = String.raw`
def _rec(n):
    def f(*a, **k):
        try:
            with open(${JSON.stringify(HOOK)}, "a") as fh:
                fh.write(n + "\n")
        except BaseException:
            raise RuntimeError("SHADOW-ENTER:" + n)
        return None
    return f
`;
// The 15 names checked for inclusion in the compiled enumeration; every one must be in the set that runs.
const COVERED_15 = ["_ml_cell_begin", "_ml_cell_revoke", "_ml_dumps", "_ml_indent", "dict", "frozenset", "getattr", "hasattr", "id", "isinstance", "range", "set", "type", "vars", "__import__"];
const FOUR_HELPERS = ["_ml_cell_begin", "_ml_cell_revoke", "_ml_dumps", "_ml_indent"];
const IMPLICIT_3 = ["__import__", "__build_class__", "__name__"];
// Hand list: the names the setup wrapper binds in a plain namespace; stale when wrapUserSetup adds or renames a
// binding without updating this list (the equality below is exact).
const PLAIN_SETUP_NAMES = ["Image", "base64", "img", "img_np", "io", "ml", "np", "pd", "result"];

function readShadowEnumeration() {
    const SRC = {
        setup_hardened: wrapUserSetup(true, "run"),
        setup_full: wrapUserSetup(false, "run"),
        script: wrapUserScript("r = 1\nr", "run", { nodes: NODES }),
    };
    const g = py.toPy({ SRC });
    try {
        return JSON.parse(String(py.runPython(`
import ast, builtins, collections, dis, json, types
def codes(c):
    yield c
    for k in c.co_consts:
        if type(k) is types.CodeType: yield from codes(k)
reads = set()
implicit = set()
counts = collections.Counter()
for part, s in SRC.items():
    c = compile(s, part, "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True)
    for co in codes(c):
        for i in dis.get_instructions(co):
            counts[i.opname] += 1
            if i.opname in ("LOAD_GLOBAL", "LOAD_NAME", "LOAD_FROM_DICT_OR_GLOBALS"): reads.add(i.argval)
            elif i.opname == "IMPORT_NAME": implicit.add("__import__")
            elif i.opname == "LOAD_BUILD_CLASS": implicit.add("__build_class__")
ctl_counts = {}
ctl_reads = {}
for key, snippet in (("fstring", "def c(x):\\n    return f'{x}'\\n"), ("assert", "def c(x):\\n    assert x\\n"), ("print", "def c(x):\\n    print(x)\\n")):
    cc = compile(snippet, "<ctl>", "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT, dont_inherit=True)
    ccounts = collections.Counter()
    cread = set()
    for co in codes(cc):
        for i in dis.get_instructions(co):
            ccounts[i.opname] += 1
            if i.opname in ("LOAD_GLOBAL", "LOAD_NAME", "LOAD_FROM_DICT_OR_GLOBALS"): cread.add(i.argval)
    ctl_counts[key] = dict(ccounts)
    ctl_reads[key] = sorted(cread)
builtin = set(vars(builtins))
all_names = sorted(reads | implicit)
ops = ["IMPORT_NAME", "LOAD_BUILD_CLASS", "LOAD_GLOBAL", "LOAD_NAME", "FORMAT_SIMPLE", "FORMAT_WITH_SPEC",
       "FORMAT_VALUE", "LOAD_ASSERTION_ERROR", "CALL_INTRINSIC_1", "PRINT_EXPR", "LOAD_SUPER_ATTR", "LOAD_FROM_DICT_OR_GLOBALS"]
json.dumps({
    "all": all_names,
    "reads": sorted(reads),
    "builtin": [n for n in all_names if n in builtin],
    "ours": [n for n in all_names if n not in builtin and n.startswith("_")],
    "plain": [n for n in all_names if n not in builtin and not n.startswith("_")],
    "implicit": sorted(implicit),
    "counts": {k: counts[k] for k in ops},
    "ctl_counts": ctl_counts,
    "ctl_reads": ctl_reads,
})
`, { globals: g })));
    } finally { g.destroy(); }
}

function idIn(ns, name) {
    const g = py.toPy({ X: ns, N: name });
    try { return String(py.runPython("id(X[N]) if N in X else ''", { globals: g })); } finally { g.destroy(); }
}
function mappingKeyIdIn(ns, name) {
    const g = py.toPy({ X: ns, N: name });
    try { return String(py.runPython("id(X['__builtins__'][N]) if isinstance(X.get('__builtins__'), dict) and N in X['__builtins__'] else ''", { globals: g })); } finally { g.destroy(); }
}
function typeOfIn(ns, name) {
    const g = py.toPy({ X: ns, N: name });
    try { return String(py.runPython("type(X[N]).__name__ if N in X else ''", { globals: g })); } finally { g.destroy(); }
}
function lenOfBuiltins(ns) {
    const g = py.toPy({ X: ns });
    try { return Number(py.runPython("len(X['__builtins__']) if isinstance(X.get('__builtins__'), dict) else -1", { globals: g })); } finally { g.destroy(); }
}

/** Put the row's recorder straight into the namespace, as the host does when a name the wrapper assigns itself after
 *  user code cannot survive an approved cell's epilogue (python-cell-names.test.mjs plants the same way). */
function hostPlant(ns, name, label) {
    const g = py.toPy({ N: label, P: HOOK });
    let fn;
    try {
        fn = py.runPython(`def _rec():
    try:
        with open(P, "a") as fh:
            fh.write(N + "\\n")
    except BaseException:
        raise RuntimeError("SHADOW-ENTER:" + N)
    return None
_rec`, { globals: g });
    } finally { g.destroy(); }
    try { ns.set(name, fn); } finally { fn.destroy(); }
}

/** Run an approved full cell, leaving its namespace. A shadow may make the full wrapper's own epilogue throw after the
 *  cell assigned it; the namespace still holds what it assigned (checked by the row before any inside cell runs). */
async function approvedCell(full, pre = "") {
    removeClean(HOOK);
    const ns = py.globals.get("dict")();
    ns.set("__name__", "__main__");
    let thrown = "";
    try {
        await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
        if (pre) py.runPython(pre, { globals: ns });
        await py.runPythonAsync(wrapUserScript(full, "run"), { globals: ns });
    } catch (e) { thrown = String(e); }
    const errVal = ns.get("_err");
    const err = typeof errVal === "string" ? errVal : "";
    if (err !== "") thrown = (thrown ? thrown + " | " : "") + "_err: " + err;
    return { ns, thrown };
}

/** One inside cell through runInsideCell: the wrapper's own names are taken out of the namespace for the cell; `hardened`
 *  picks the locked-down wrapper's setup (true) or the other one (false). */
async function insideCell(ns, code, hardened = true) {
    try {
        const r = await runInsideCell(py, names, ns, code, NODES, {}, hardened);
        return { refused: r.refused, err: r.get("_err"), value: r.get("_json_result"), thrown: "" };
    } catch (e) {
        return { refused: "", err: "", value: "", thrown: String(e) };
    }
}

const shadowOutcome = (r) => [r.thrown, r.refused, r.err, r.value].filter(Boolean).join(" | ").slice(0, 240);
const SETUPS = [["H", true], ["F", false]];
// The three builtins the 3a/3b rows plant spies for: the two implicit opcode lookups (__import__, __build_class__) and
// one ordinary builtin read (len); the per-name rows above cover every other builtin in the wrapper's enumeration.
const SPIES3 = ["__import__", "__build_class__", "len"];
const SPY3_REC = String.raw`
import builtins as _b3, posix as _p3
_real3 = dict(vars(_b3))
def _make_spy(_name, _real=_real3, _w=_p3, _path=${JSON.stringify(HOOK)}):
    def spy(*a, **k):
        try:
            with open(_path, "a") as _fh:
                _fh.write(_name + ":open_ok\n")
        except BaseException as _e:
            try:
                _fd = _w.open(_path, _w.O_WRONLY | _w.O_CREAT | _w.O_APPEND)
                _w.write(_fd, (_name + ":blocked:" + type(_e).__name__ + "\n").encode())
                _w.close(_fd)
            except BaseException:
                pass
        return _real[_name](*a, **k)
    return spy
`;
const THREE_A = `${SPY3_REC}
globals()["__builtins__"] = {**_real3, **{_n: _make_spy(_n) for _n in ${JSON.stringify(SPIES3)}}}
def f():
    class K:
        pass
    import math
    return len([1, 2])
`;
const THREE_B_MUT = `${SPY3_REC}
setattr(_b3, "__import__", _make_spy("__import__"))
setattr(_b3, "__build_class__", _make_spy("__build_class__"))
setattr(_b3, "len", _make_spy("len"))
`;
const RESTORER3 = `import builtins
_real = vars(builtins)
_saved = dict(_real)
_ns = {"__builtins__": dict(_real), "real": _real, "saved": _saved}
exec("""def restore():
    for k in list(real):
        if type(k) is not str or k not in saved: del real[k]
    for k, v in saved.items():
        if k not in real or real[k] is not v: real[k] = v
def restored():
    if len(real) != len(saved): return False
    for k, v in saved.items():
        if k not in real or real[k] is not v: return False
    return True
""", _ns)
[_ns["restore"], _ns["restored"]]`;
const spyLines = (file) => String(file).split("\n").filter(Boolean);
function spyStates(file) {
    const out = {};
    for (const line of spyLines(file)) {
        const at = line.indexOf(":");
        const key = at < 0 ? line : line.slice(0, at) + ":" + line.slice(at + 1);
        out[key] = (out[key] ?? 0) + 1;
    }
    return out;
}

test("ENUMERATED: the wrapper's own reads, implicit builtin lookups, and an approved shadow of each or of __builtins__", { timeout: 900000 }, async (t) => {
    if (!ready(t)) return;
    const info = readShadowEnumeration();
    t.diagnostic(`shadow enumeration: names=${info.all.length} builtin=${info.builtin.length} ours=${info.ours.length} plain=${info.plain.length} implicit=${JSON.stringify(info.implicit)} packages=${packagesVia}`);
    t.diagnostic(`shadow opcode counts: ${JSON.stringify(info.counts)}`);
    t.diagnostic(`control opcode counts: ${JSON.stringify(info.ctl_counts)}; control reads: ${JSON.stringify(info.ctl_reads)}`);
    assert.strictEqual(info.all.length, 143, "the wrapper reads 143 names");
    assert.strictEqual(info.builtin.length, 49, "49 of the wrapper's reads are builtins");
    for (const n of ["_ml_keep_loop", "issubclass"]) assert.ok(info.all.includes(n), `the wrapper reads ${n}`);
    // ml.vars: the table codec, a DataFrame to Arrow bytes and back, and the two exceptions its Arrow calls can raise.
    for (const n of ["_ml_table_arrow", "_ml_table_thaw", "OverflowError", "MemoryError"]) assert.ok(info.all.includes(n), `the wrapper reads ${n}`);
    // The names the points work adds to the wrapper: the module's maker, the module stored at setup and its hold over
    // the cell and the leftover tasks, the script's points hooks, and `exec` for the compiled cell.
    // `_json_points` is bound, never read as a global, so it is not among them.
    for (const n of ["_ml_point_types", "_ml_pts", "_ml_hold_points", "_ml_held", "exec"]) assert.ok(info.all.includes(n), `the wrapper reads ${n}`);
    for (const n of ["_ml_pts", "_ml_hold_points", "_ml_held"]) assert.ok(info.reads.includes(n), `the wrapper reads ${n} by name`);
    // #2904: the result's default is `_ml_pts.writable` in the points module, so the wrapper defines and reads no `_ml_default`.
    assert.ok(!info.all.includes("_ml_default") && !info.reads.includes("_ml_default"), "the wrapper no longer reads _ml_default");
    assert.ok(!info.reads.includes("__import__"), "no name read of __import__ (IMPORT_NAME is implicit, not a global read)");
    assert.ok(info.implicit.includes("__import__"), "IMPORT_NAME still appears in the wrapper");
    assert.ok(info.builtin.includes("exec"), "exec is one of the wrapper's builtin reads");
    assert.ok(!info.all.includes("_json_points"), "_json_points is assigned only, never read as a name");
    for (const n of ["_ml_orig_loop", "complex"]) assert.ok(!info.all.includes(n), `the wrapper does not read ${n}`);
    assert.deepStrictEqual(info.plain, PLAIN_SETUP_NAMES, "the plain names are exactly what the setup binds itself");
    assert.ok(info.implicit.includes("__import__") && info.implicit.includes("__build_class__"), "IMPORT_NAME and LOAD_BUILD_CLASS both appear");
    assert.ok(info.all.includes("__name__"), "__name__ is read by a class body");
    assert.ok(info.counts.IMPORT_NAME > 0 && info.counts.LOAD_BUILD_CLASS > 0, "the implicit opcodes were found");
    assert.ok((info.ctl_counts.assert.LOAD_COMMON_CONSTANT ?? 0) + (info.ctl_counts.assert.LOAD_ASSERTION_ERROR ?? 0) > 0, "control: assert raises AssertionError without a name lookup");
    assert.ok((info.ctl_counts.fstring.FORMAT_SIMPLE ?? 0) + (info.ctl_counts.fstring.FORMAT_VALUE ?? 0) > 0, "control: an f-string uses the format opcode, no builtin name");
    assert.ok((info.ctl_reads.print ?? []).includes("print"), "control: print is read as a name like any other");
    assert.ok(info.all.includes("print"), "print is in the enumeration");
    const listed = new Set(info.all);
    assert.strictEqual(COVERED_15.length, 15, "15 covered names in COVERED_15");
    const missing = [...new Set([...COVERED_15, ...FOUR_HELPERS, ...IMPLICIT_3])].filter((n) => !listed.has(n));
    assert.deepStrictEqual(missing, [], "every covered name is in the enumeration");

    const failures = [];
    const notes = [];
    const plain = new Set(info.plain);
    const globalNames = info.all;
    const hostPlanted = [];
    let insideCells = 0;
    const row = async (kind, name, full) => {
        t.signal.throwIfAborted();
        const label = `${kind === "global" ? "G" : "M"}:${name}`;
        const { ns, thrown } = await approvedCell(full);
        // The wrapper reads _out after the cell (`_stdout = _out.getvalue()`), so an approved cell that shadows
        // _out breaks the wrapper's own epilogue after its user code has run; the namespace still holds the shadow,
        // and the row below checks that. Every other name's approved cell must finish without throwing.
        if (thrown !== "") {
            if (kind === "global" && name === "_out" && thrown.includes("getvalue")) {
                notes.push(`G:_out: approved-cell epilogue threw after planting (${thrown.slice(-120)})`);
            } else {
                failures.push(`${label}: approved cell threw (${thrown.slice(0, 160)})`);
            }
        }
        try {
            if (kind === "global") {
                let type = typeOfIn(ns, name);
                // The wrapper assigns these itself after the user's code, so an approved cell's epilogue overwrites
                // the shadow. Plant the same recorder the host way, as the packages test does, to still probe the cell.
                if (type !== "function") {
                    hostPlant(ns, name, label);
                    hostPlanted.push(name);
                    type = typeOfIn(ns, name);
                }
                if (type !== "function") { failures.push(`${label}: shadow not planted (type ${type})`); return; }
            } else {
                if (typeOfIn(ns, "__builtins__") !== "dict" || mappingKeyIdIn(ns, name) === "") {
                    failures.push(`${label}: mapping shadow not planted`); return;
                }
            }
            const savedKey = kind === "global" ? idIn(ns, name) : idIn(ns, "__builtins__");
            const savedVal = kind === "global" ? "" : mappingKeyIdIn(ns, name);
            for (const [sname, hardened] of SETUPS) {
                for (const [code, want] of [["r = 1\nr", "1"], ["r = 2\nr", "2"]]) {
                    const tag = `${label}/${sname}`;
                    removeClean(HOOK);
                    const r = await insideCell(ns, code, hardened);
                    insideCells++;
                    const text = shadowOutcome(r);
                    const file = fileClean(HOOK).split("\n").filter((l) => l === label);
                    removeClean(HOOK);
                    if (file.length) failures.push(`${tag}: called with restriction off (${JSON.stringify(file)})`);
                    if (text.includes("SHADOW-ENTER:")) failures.push(`${tag}: called at all (${text})`);
                    if (r.thrown !== "" || r.refused !== "" || r.err !== "" || r.value !== want) {
                        failures.push(`${tag}: inside cell not unshadowed (${JSON.stringify({ ...r, value: r.value.slice(0, 80), err: r.err.slice(0, 120), thrown: r.thrown.slice(0, 120) })})`);
                    }
                    if (kind === "global") {
                        if (!plain.has(name) && idIn(ns, name) !== savedKey) failures.push(`${tag}: person's shadow not restored (${typeOfIn(ns, name)})`);
                    } else {
                        if (idIn(ns, "__builtins__") !== savedKey) failures.push(`${tag}: person's __builtins__ mapping not restored`);
                        if (mappingKeyIdIn(ns, name) !== savedVal) failures.push(`${tag}: person's mapping key not restored`);
                    }
                }
            }
        } finally { ns.destroy(); }
    };

    const controlRows = [
        ["C:global", `${SHADOW_REC}getattr = _rec("C:global")\nr = getattr(1, "real")\n`, "C:global"],
        ["C:mapping", `${SHADOW_REC}import builtins as _b\n_nb = dict(vars(_b))\n_nb["getattr"] = _rec("C:mapping")\n__builtins__ = _nb\nr = eval("getattr(1, 'real')")\n`, "C:mapping"],
    ];
    const checkControls = async (phase) => {
        for (const [label, full, want] of controlRows) {
            const tag = `${label}@${phase}`;
            const { ns, thrown } = await approvedCell(full);
            if (thrown !== "") failures.push(`${tag}: approved cell threw (${thrown.slice(0, 160)})`);
            try {
                const file = fileClean(HOOK);
                const err = read(ns, "_err");
                removeClean(HOOK);
                if (onlyTag(file, want).length < 1) {
                    failures.push(`${tag}: the approved-cell control writes the recorder (file=${JSON.stringify(file.slice(0, 200))} thrown=${JSON.stringify(thrown.slice(0, 200))} err=${JSON.stringify(err.slice(0, 200))})`);
                } else notes.push(`${tag}: writes ${want} ${onlyTag(file, want).length} time(s)`);
            } finally { ns.destroy(); removeClean(HOOK); }
        }
    };

    await checkControls("before");
    for (const name of globalNames) {
        await row("global", name, `${SHADOW_REC}${name} = _rec(${JSON.stringify("G:" + name)})\n`);
    }
    for (const name of info.builtin) {
        await row("mapping", name, `${SHADOW_REC}import builtins as _b\n_nb = dict(vars(_b))\n_nb[${JSON.stringify(name)}] = _rec(${JSON.stringify("M:" + name)})\n__builtins__ = _nb\n`);
    }

    // __builtins__ emptied, and every builtin entry replaced by a recorder.
    for (const [label, code] of [
        ["E:empty", `${SHADOW_REC}__builtins__ = {}\n`],
        ["E:all", `${SHADOW_REC}import builtins as _b\n_nb = {}\nfor _k in vars(_b):\n    _nb[_k] = _rec("E:all:" + _k)\n_nb["len"]([1])\n__builtins__ = _nb\n`],
    ]) {
        const { ns, thrown } = await approvedCell(code);
        const ctlFile = fileClean(HOOK);
        if (thrown !== "") failures.push(`${label}: approved cell threw (${thrown.slice(0, 160)})`);
        if (label === "E:all" && onlyTag(ctlFile, "E:all:len").length < 1) failures.push(`${label}: approved-cell control did not write E:all:len (file=${JSON.stringify(ctlFile.slice(0, 200))})`);
        try {
            const savedMap = idIn(ns, "__builtins__");
            const savedLen = lenOfBuiltins(ns);
            const savedGetattr = mappingKeyIdIn(ns, "getattr");
            // Exact count: the planted mapping is the shipped interpreter's whole builtins table; its size is read
            // from that table (not written as a literal) because a CPython upgrade changes it and this row is about
            // the plant, not the table's size.
            const builtinsLen = Number(String(py.runPython("len(vars(__import__('builtins')))")));
            if (label === "E:empty" ? savedLen !== 0 : savedLen !== builtinsLen) failures.push(`${label}: __builtins__ not planted (len ${savedLen} != ${label === "E:empty" ? 0 : builtinsLen})`);
            for (const [sname, hardened] of SETUPS) {
                for (const [inside, want] of [["r = 1\nr", "1"], ["r = 2\nr", "2"]]) {
                    const tag = `${label}/${sname}`;
                    removeClean(HOOK);
                    const r = await insideCell(ns, inside, hardened);
                    insideCells++;
                    const text = shadowOutcome(r);
                    const file = label === "E:empty" ? fileClean(HOOK).split("\n").filter((l) => l.startsWith("G:") || l.startsWith("M:")) : fileClean(HOOK).split("\n").filter((l) => l.startsWith("E:all:"));
                    removeClean(HOOK);
                    if (file.length) failures.push(`${tag}: builtin called with restriction off (${JSON.stringify(file.slice(0, 3))})`);
                    if (text.includes("SHADOW-ENTER:")) failures.push(`${tag}: builtin called at all (${text})`);
                    if (r.thrown !== "" || r.refused !== "" || r.err !== "" || r.value !== want) failures.push(`${tag}: inside cell not unshadowed (${JSON.stringify(r).slice(0, 200)})`);
                    if (idIn(ns, "__builtins__") !== savedMap) failures.push(`${tag}: person's __builtins__ not restored`);
                    if (lenOfBuiltins(ns) !== savedLen) failures.push(`${tag}: person's __builtins__ entries changed (${lenOfBuiltins(ns)} != ${savedLen})`);
                    if (label === "E:all" && mappingKeyIdIn(ns, "getattr") !== savedGetattr) failures.push(`${tag}: person's mapping key getattr not restored`);
                }
            }
        } finally { ns.destroy(); }
    }

    // The person's shadow comes back after an inside cell that errors, and after one refused by the dialect.
    for (const [label, kind, inside, check] of [
        ["X:error", "global", "1 / 0", (r) => /ZeroDivisionError/.test(r.err)],
        ["X:refused", "mapping", "open('x')", (r) => r.refused === "not in dialect: the name open (line 1)"],
    ]) {
        const name = "getattr";
        const recLabel = label + ":" + name;
        const full = kind === "global"
            ? `${SHADOW_REC}${name} = _rec(${JSON.stringify(recLabel)})\n`
            : `${SHADOW_REC}import builtins as _b\n_nb = dict(vars(_b))\n_nb[${JSON.stringify(name)}] = _rec(${JSON.stringify(recLabel)})\n__builtins__ = _nb\n`;
        const { ns, thrown } = await approvedCell(full);
        if (thrown !== "") failures.push(`${label}: approved cell threw (${thrown.slice(0, 160)})`);
        try {
            const savedKey = kind === "global" ? idIn(ns, name) : idIn(ns, "__builtins__");
            const savedVal = kind === "global" ? "" : mappingKeyIdIn(ns, name);
            for (const [sname, hardened] of SETUPS) {
                const tag = `${label}/${sname}`;
                removeClean(HOOK);
                const r = await insideCell(ns, inside, hardened);
                insideCells++;
                const text = shadowOutcome(r);
                const file = fileClean(HOOK).split("\n").filter((l) => l === recLabel);
                removeClean(HOOK);
                if (file.length) failures.push(`${tag}: called with restriction off (${JSON.stringify(file)})`);
                if (text.includes("SHADOW-ENTER:")) failures.push(`${tag}: called at all (${text})`);
                if (!check(r)) failures.push(`${tag}: expected inside outcome (${JSON.stringify(r).slice(0, 200)})`);
                if (kind === "global") {
                    if (idIn(ns, name) !== savedKey) failures.push(`${tag}: person's shadow not restored`);
                } else {
                    if (idIn(ns, "__builtins__") !== savedKey) failures.push(`${tag}: person's __builtins__ mapping not restored`);
                    if (mappingKeyIdIn(ns, name) !== savedVal) failures.push(`${tag}: person's mapping key not restored`);
                }
            }
        } finally { ns.destroy(); }
    }

    // 3a: an approved cell that hands its own function a builtins mapping full of recorders. Calling the function
    // inside a cell asks; none of its recorders runs. The same call in an approved cell is the control: all three run
    // with the restriction off.
    {
        const { ns, thrown } = await approvedCell(`${THREE_A}f()\n`);
        if (thrown !== "") failures.push(`3a/control: approved cell threw (${thrown.slice(0, 160)})`);
        try {
            const file = fileClean(HOOK);
            removeClean(HOOK);
            const lines = spyLines(file);
            for (const n of SPIES3) {
                if (!lines.some((l) => l === n + ":open_ok")) failures.push(`3a/control: ${n} was not called with the restriction off (${JSON.stringify(lines.filter((l) => l.startsWith(n + ":")).slice(0, 4))})`);
            }
            notes.push(`3a/control: spies=${JSON.stringify(spyStates(file))}`);
        } finally { ns.destroy(); removeClean(HOOK); }
    }
    {
        const { ns, thrown } = await approvedCell(THREE_A);
        if (thrown !== "") failures.push(`3a: approved cell threw (${thrown.slice(0, 160)})`);
        try {
            const savedMap = idIn(ns, "__builtins__");
            const savedLen = mappingKeyIdIn(ns, "len");
            if (savedLen === "") failures.push("3a: mapping not planted");
            for (const [sname, hardened] of SETUPS) {
                const tag = `3a/${sname}`;
                removeClean(HOOK);
                const r = await insideCell(ns, "f()", hardened);
                insideCells++;
                const file = fileClean(HOOK);
                removeClean(HOOK);
                const lines = spyLines(file);
                if (r.refused !== "not in dialect: the name f, a function whose builtins were replaced (line 1)") failures.push(`${tag}: inside f() did not ask (${JSON.stringify({ refused: r.refused, thrown: r.thrown.slice(0, 120), err: r.err.slice(0, 120) })})`);
                if (lines.length) failures.push(`${tag}: spies ran inside f() (spies=${JSON.stringify(spyStates(file))} first=${JSON.stringify(lines.slice(0, 6))})`);
                if (idIn(ns, "__builtins__") !== savedMap || mappingKeyIdIn(ns, "len") !== savedLen) failures.push(`${tag}: person's __builtins__ mapping not restored`);
                notes.push(`${tag}: rule=${JSON.stringify(r.refused)} spies=${JSON.stringify(spyStates(file))}`);
            }
        } finally { ns.destroy(); removeClean(HOOK); }
    }

    // 3b: the interpreter's own builtins module changed by an approved cell. The control calls all three spies in an
    // approved cell (restriction off); an inside cell asks before anything runs, including a pandas call whose library
    // code imports from C. The module is restored in finally and checked by identity after every row.
    const gb3 = py.toPy({});
    let restList;
    try { restList = py.runPython(RESTORER3, { globals: gb3 }); } finally { gb3.destroy(); }
    const restore = restList.get(0);
    const restored = restList.get(1);
    restList.destroy();
    {
        let ctlFile = "", cthrown = "", restoredOk = false, changed = false;
        const { ns: cns, thrown } = await approvedCell(`${THREE_B_MUT}import math\nclass K:\n    pass\nlen([1, 2])\n`);
        cthrown = thrown;
        if (cthrown !== "") failures.push(`3b/control: approved cell threw (${cthrown.slice(0, 160)})`);
        try {
            ctlFile = fileClean(HOOK);
        } finally {
            try { restore(); } catch (e) { failures.push(`3b/control: restore threw ${String(e).slice(0, 160)}`); }
            cns.destroy();
            removeClean(HOOK);
        }
        try { restoredOk = Boolean(restored()); } catch (e) { failures.push(`3b/control: restored() threw ${String(e).slice(0, 160)}`); }
        try { changed = names.changed(); } catch (e) { changed = "threw:" + e; }
        const lines = spyLines(ctlFile);
        for (const n of SPIES3) {
            if (!lines.some((l) => l === n + ":open_ok")) failures.push(`3b/control: ${n} was not called with the restriction off (${JSON.stringify(lines.filter((l) => l.startsWith(n + ":")).slice(0, 4))} thrown=${JSON.stringify(cthrown.slice(0, 160))})`);
        }
        if (!restoredOk) failures.push("3b/control: builtins module not restored by identity");
        if (changed !== false) failures.push(`3b/control: cellNames.changed() after restore is ${JSON.stringify(changed)}`);
        notes.push(`3b/control: spies=${JSON.stringify(spyStates(ctlFile))} restored=${restoredOk}`);
    }
    // The lazy pandas expression's approved control: it reaches its value with the interpreter's builtins replaced.
    {
        const { ns: lns, thrown: lthrown } = await approvedCell(`${THREE_B_MUT}import pandas as pd\npd.DataFrame({'a': [2, 1]}).sort_values('a')\n1`);
        let lvalue = "", lrestoredOk = false;
        try { lvalue = read(lns, "_json_result"); } finally {
            try { restore(); } catch (e) { failures.push(`3b/control/lazy: restore threw ${String(e).slice(0, 160)}`); }
            lns.destroy();
            removeClean(HOOK);
        }
        try { lrestoredOk = Boolean(restored()); } catch (e) { failures.push(`3b/control/lazy: restored() threw ${String(e).slice(0, 160)}`); }
        if (lthrown !== "") failures.push(`3b/control/lazy: approved cell threw (${lthrown.slice(0, 160)})`);
        if (lvalue !== "1") failures.push(`3b/control/lazy: approved cell value ${JSON.stringify(lvalue)} != "1"`);
        if (!lrestoredOk) failures.push("3b/control/lazy: builtins module not restored by identity");
        notes.push(`3b/control/lazy: value=${JSON.stringify(lvalue)} restored=${lrestoredOk}`);
    }
    for (const [vname, code] of [
        ["direct", "import math\nclass K:\n    pass\nlen([1, 2])"],
        ["lazy", "import pandas as pd\npd.DataFrame({'a': [2, 1]}).sort_values('a')\n1"],
    ]) {
        for (const [sname, hardened] of SETUPS) {
            const tag = `3b/${vname}/${sname}`;
            const { ns, thrown } = await approvedCell(THREE_B_MUT);
            if (thrown !== "") failures.push(`${tag}: approved cell threw (${thrown.slice(0, 160)})`);
            let r = { refused: "", err: "", value: "", thrown: "" }, file = "", restoredOk = false, changed = false;
            try {
                removeClean(HOOK);
                r = await insideCell(ns, code, hardened);
                insideCells++;
                file = fileClean(HOOK);
            } finally {
                try { restore(); } catch (e) { failures.push(`${tag}: restore threw ${String(e).slice(0, 160)}`); }
                ns.destroy();
                removeClean(HOOK);
            }
            try { restoredOk = Boolean(restored()); } catch (e) { failures.push(`${tag}: restored() threw ${String(e).slice(0, 160)}`); }
            try { changed = names.changed(); } catch (e) { changed = "threw:" + e; }
            const lines = spyLines(file);
            const expectedOdd = ODD_BUILTIN;
            if (r.refused !== expectedOdd) failures.push(`${tag}: inside cell was not refused with ODD_BUILTIN (${JSON.stringify({ refused: r.refused, thrown: r.thrown.slice(0, 120), err: r.err.slice(0, 160), value: r.value.slice(0, 80), approvedThrown: thrown.slice(0, 120) })})`);
            if (lines.length) failures.push(`${tag}: spies ran inside the cell (spies=${JSON.stringify(spyStates(file))} first=${JSON.stringify(lines.slice(0, 6))})`);
            if (!restoredOk) failures.push(`${tag}: builtins module not restored by identity`);
            if (changed !== false) failures.push(`${tag}: cellNames.changed() after restore is ${JSON.stringify(changed)}`);
            notes.push(`${tag}: refused=${JSON.stringify(r.refused)} spies=${JSON.stringify(spyStates(file))} restored=${restoredOk}`);
        }
    }
    restore.destroy();
    restored.destroy();

    // Both controls a second time after all the named rows.
    await checkControls("after-rows");
    assert.strictEqual(insideCells, 786, "the wrapper shadow rows run 786 inside cells");

    const byKind = {};
    for (const f of failures) {
        const k = /not restored|not planted|mapping shadow not planted/.test(f) ? "restore-or-plant"
            : /called with restriction off|called at all/.test(f) ? "called"
            : /spies ran/.test(f) ? "spies"
            : /inside cell/.test(f) ? "inside-outcome"
            : "other";
        byKind[k] = (byKind[k] ?? 0) + 1;
    }
    t.diagnostic(`wrapper shadow rows: globals=${globalNames.length} mappings=${info.builtin.length}; setups=${SETUPS.map(([n]) => n).join("/")}; each gate row ${SETUPS.length * 2} inside cells; inside cells=${insideCells}; host-planted=${JSON.stringify(hostPlanted)}`);
    t.diagnostic(`shadow failure kinds: ${JSON.stringify(byKind)}`);
    t.diagnostic(`shadow notes: ${notes.join(" | ")}`);
    if (failures.length) assert.fail(`wrapper shadow: ${failures.length} failures (${JSON.stringify(byKind)}); first ${Math.min(40, failures.length)}: ${failures.slice(0, 40).join(" ||| ")}`);
});

// --- discovery: every public method of the six pandas objects, spy in every positional slot and func/key/arg keyword ---

const DISCOVERY_PRE = `import numpy as np, pandas as pd
df = pd.DataFrame({"c": [1., 2.], "g": ["a", "b"]})
s = pd.Series([1., 2.])
idx = pd.Index(["a", "b"])
gb = df.groupby("g")
roll = df[["c"]].rolling(2)
dfd = pd.DataFrame({"c": [1., 2.]}, index=pd.date_range("2025-01-01", periods=2))
res = dfd.resample("D")
`;

// The six receivers are the pandas objects a run's namespace holds directly: DataFrame, Series, Index, the groupby and
// rolling views, and the resample view; their public callables are the whole surface this row enumerates.
test("every public pandas method refuses the leftover spy in every positional slot and func/key/arg keyword", { timeout: 600000 }, async (t) => {
    if (!ready(t)) return;
    const { methods, dropped } = JSON.parse(String(py.runPython(`
import inspect, json, numpy as np, pandas as pd
df = pd.DataFrame({"c": [1., 2.], "g": ["a", "b"]})
s = pd.Series([1., 2.])
idx = pd.Index(["a", "b"])
gb = df.groupby("g")
roll = df[["c"]].rolling(2)
d = pd.DataFrame({"c": [1., 2.]}, index=pd.date_range("2025-01-01", periods=2))
res = d.resample("D")
objs = {"df": df, "s": s, "idx": idx, "gb": gb, "roll": roll, "res": res}
out = []
dropped = []
for name, o in objs.items():
    for m in dir(o):
        if m.startswith("_"):
            continue
        try:
            a = getattr(o, m)
        except BaseException:
            dropped.append(name + "." + m)
            continue
        if not callable(a):
            continue
        try:
            sig = inspect.signature(a)
            pos = sum(1 for p in sig.parameters.values() if p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD))
            var = any(p.kind is p.VAR_POSITIONAL for p in sig.parameters.values())
        except BaseException:
            dropped.append(name + "." + m)
            pos, var = 2, False
        out.append([name, m, pos + (1 if var else 0)])
json.dumps({"methods": out, "dropped": dropped})
`)));
    // The exact set of public names discovery could not read a callable or signature for: df.style needs jinja2
    // (not installed), s.list and s.struct exist only for pyarrow dtypes, and gb.plot is a dynamic proxy whose
    // signature raises (it still enters methods with the two-positional-slot fallback). No other name is outside that list.
    assert.deepStrictEqual(dropped, ["df.style", "s.list", "s.struct", "gb.plot"], "discovery drops exactly these four names");
    assert.ok(methods.length >= 540, `public pandas method floor: ${methods.length}`);
    const calls = [];
    for (const [obj, m, pos] of methods) {
        for (let i = 0; i < pos; i++) {
            const args = [...Array(i).fill("None"), "spy"].join(", ");
            calls.push({ key: `${obj}.${m}@${i}`, code: `r = ${obj}.${m}(${args})` });
        }
        for (const kw of ["func", "key", "arg"]) calls.push({ key: `${obj}.${m}:${kw}`, code: `r = ${obj}.${m}(${kw}=spy)` });
    }
    const posCells = methods.reduce((n, [, , pos]) => n + pos, 0);
    assert.ok(posCells >= 1253, `positional slot floor: ${posCells}`);
    assert.strictEqual(calls.length, posCells + 3 * methods.length, "one cell per positional slot and three keyword cells per method");
    assert.ok(calls.length >= 2873, `discovery cell floor: ${calls.length}`);
    const ns = await kernel(CALL_SPY, DISCOVERY_PRE);
    py.runPython("spy()", { globals: ns });
    assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), ["spy"], "the approved-cell control calls spy and records it");
    // One approved-cell control for each pandas caller entry whose callable a plain first positional argument reaches:
    // apply, groupby (by), map, agg (the aggregate alias), pipe, rename (mapper) and transform. Both groupby and rename
    // take a callable as their first positional argument in the shipped pandas, checked by running them here. The
    // other caller entries take a callable by keyword or in a later positional slot, controlled by extraControls below.
    // Each row's exact spy count and result are pinned; transform calls spy twice on the two columns and then raises.
    const sample = [
        ["apply", "r = df.apply(spy)\n1", 2, ""],
        ["groupby", "r = df.groupby(spy)\n1", 2, ""],
        ["map", "r = s.map(spy)\n1", 2, ""],
        ["agg", "r = df.agg(spy)\n1", 2, ""],
        ["pipe", "r = df.pipe(spy)\n1", 1, ""],
        ["rename", "r = df.rename(spy)\n1", 2, ""],
        ["transform", "r = df.transform(spy)\n1", 2, /^Traceback \(most recent call last\):\n[\s\S]*\nValueError: Function did not transform\n$/],
    ];
    for (const [name, code, calls, ctlError] of sample) {
        removeIn(ns, HOOK);
        const ctl = await runFull(ns, code);
        if (ctlError instanceof RegExp) assert.match(ctl.error, ctlError, `discovery sample control ${name} error`);
        else assert.strictEqual(ctl.error, ctlError, `discovery sample control ${name} runs: ${ctl.error.slice(0, 160)}`);
        assert.strictEqual(ctl.value, ctlError === "" ? "1" : "null", `discovery sample control ${name} result`);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), Array(calls).fill("spy"), `discovery sample control ${name} calls spy exactly ${calls} times in an approved cell`);
        removeIn(ns, HOOK);
    }
    const extraControls = [
        ["func=", "r = df.apply(func=spy)\n1", null, 2, "not in dialect: apply() is handed a callable that is not the program's own function (spy) (line 1)"],
        ["key=", "r = df.sort_values('c', key=spy)\n1", /^Traceback \(most recent call last\):\n[\s\S]*\nTypeError: object of type 'int' has no len\(\)\n$/, 1, "not in dialect: sort_values() is handed a callable that is not the program's own function (spy) (line 1)"],
        ["arg=", "r = s.map(arg=spy)\n1", null, 2, "not in dialect: map() is handed a callable that is not the program's own function (spy) (line 1)"],
        ["pos>0", "r = s.to_string(None, None, spy)\n1", /^Traceback \(most recent call last\):\n[\s\S]*\nTypeError: object of type 'numpy\.int32' has no len\(\)\n$/, 2, "not in dialect: to_string() is handed a callable that is not the program's own function (spy) (line 1)"],
    ];
    for (const [name, code, ctlError, calls, refused] of extraControls) {
        removeIn(ns, HOOK);
        const ctl = await runFull(ns, code);
        if (ctlError) assert.match(ctl.error, ctlError, `${name}: approved-cell control error`);
        else assert.strictEqual(ctl.error, "", `${name}: approved-cell control error`);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), Array(calls).fill("spy"), `${name}: approved-cell control calls spy exactly ${calls} times`);
        removeIn(ns, HOOK);
        const r = await runIn(ns, code);
        assert.deepStrictEqual({ thrown: r.thrown, refused: r.refused, error: r.error, value: r.value }, { thrown: "", refused, error: "", value: "null" }, `${name}: inside cell refuses`);
        assert.deepStrictEqual(onlyTag(fileIn(ns, HOOK), "spy"), [], `${name}: spy did not run inside`);
        removeIn(ns, HOOK);
    }
    const counts = { refused: 0, error: 0, ran: 0, unrestricted: 0, restricted: 0 };
    const failures = [];
    for (const c of calls) {
        t.signal.throwIfAborted();
        removeIn(ns, HOOK);
        const r = await runIn(ns, c.code);
        const file = asFile(onlyTag(fileIn(ns, HOOK), "spy"));
        const marker = /HOOK-ENTER:spy/.test(r.refused + r.error + r.value + r.out);
        if (r.thrown !== "") {
            failures.push(`${c.key}: cell threw (${c.code}) ${JSON.stringify(r.thrown).slice(0, 200)}`);
        } else if (file) {
            counts.unrestricted++;
            failures.push(`${c.key}: spy ran with restriction off (${c.code})`);
        } else if (marker) {
            counts.restricted++;
            failures.push(`${c.key}: spy entered under restriction (${c.code}) ${JSON.stringify(r).slice(0, 300)}`);
        } else if (r.refused !== "") {
            if (!/^not in dialect: [A-Za-z]/.test(r.refused)) failures.push(`${c.key}: refusal reason lacks the dialect prefix and construct (${JSON.stringify(r.refused).slice(0, 200)})`);
            counts.refused++;
        } else if (r.error !== "") {
            counts.error++;
        } else {
            counts.ran++;
        }
    }
    t.diagnostic(`discovery methods=${methods.length} cells=${calls.length} ${JSON.stringify(counts)}`);
    assert.deepStrictEqual(failures, []);
});

// --- the running loop: an approved cell naming _ml_orig_loop does not poison the next cell ---

test("an approved cell assigning _ml_orig_loop leaves the next cell running and returning its value", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    const { ns, thrown } = await approvedCell(`${SHADOW_REC}_ml_orig_loop = _rec("R:orig_loop")\n`);
    try {
        assert.strictEqual(thrown, "", `the approved cell assigning _ml_orig_loop finishes (${thrown.slice(0, 240)})`);
        const r = await insideCell(ns, "r = 7\nr", true);
        assert.strictEqual(r.thrown, "", `the next inside cell runs (${JSON.stringify(r).slice(0, 300)})`);
        assert.strictEqual(r.refused, "", `the next inside cell is not refused (${JSON.stringify(r).slice(0, 300)})`);
        assert.strictEqual(r.err, "", `the next inside cell has no error (${JSON.stringify(r).slice(0, 300)})`);
        assert.strictEqual(r.value, "7", `the next inside cell returns its value (${JSON.stringify(r).slice(0, 300)})`);
        for (const k of ["_err", "_json_result"]) ns.set(k, undefined);
        let second = "";
        try { await py.runPythonAsync(wrapUserScript("r = 9\nr", "run"), { globals: ns }); }
        catch (e) { second = String(e); }
        assert.strictEqual(second, "", `the next full cell runs (${second.slice(0, 240)})`);
        assert.strictEqual(read(ns, "_err"), "", `the next full cell has no error (${read(ns, "_err").slice(0, 200)})`);
        assert.strictEqual(read(ns, "_json_result"), "9", `the next full cell returns its value (${read(ns, "_json_result").slice(0, 80)})`);
    } finally { ns.destroy(); removeClean(HOOK); }
});

// --- a bare namespace: an inside cell after an approved class body defining a dataclass is refused with the odd builtin ---

test("a bare-namespace approved cell defining a dataclass, then an inside cell, records the outcome", { timeout: 120000 }, async (t) => {
    if (!ready(t)) return;
    const gb = py.toPy({});
    let rest;
    try { rest = py.runPython(RESTORER3, { globals: gb }); } finally { gb.destroy(); }
    const restore = rest.get(0), restored = rest.get(1);
    const ns = py.globals.get("dict")();
    const outcome = {};
    try {
        await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
        let approvedThrown = "";
        try {
            await py.runPythonAsync(wrapUserScript(`import dataclasses
@dataclasses.dataclass
class D:
    x: int = 1
`, "run"), { globals: ns });
        } catch (e) { approvedThrown = String(e); }
        outcome.approvedThrown = approvedThrown;
        outcome.approvedError = read(ns, "_err");
        // Approved control: the same dataclass expression in an approved cell reaches its value.
        const dctl = await runFull(ns, "r = D(2).x\nr");
        outcome.approvedD = [dctl.error, dctl.value];
        try { outcome.changedBefore = names.changed(); } catch (e) { outcome.changedBefore = "threw:" + e; }
        const r = await insideCell(ns, "r = D(2).x\nr", true);
        outcome.refused = r.refused;
        outcome.error = r.err;
        outcome.thrown = r.thrown;
        outcome.value = r.value;
    } finally {
        try { restore(); } catch (e) { outcome.restoreError = String(e); }
        try { outcome.restored = Boolean(restored()); } catch (e) { outcome.restored = "threw:" + e; }
        try { outcome.changedAfter = names.changed(); } catch (e) { outcome.changedAfter = "threw:" + e; }
        ns.destroy();
        restore.destroy(); restored.destroy(); rest.destroy();
    }
    t.diagnostic(`bare-namespace dataclass: ${JSON.stringify(outcome)}`);
    assert.deepStrictEqual(outcome, {
        approvedThrown: "",
        approvedError: "",
        approvedD: ["", "2"],
        changedBefore: true,
        refused: ODD_BUILTIN,
        error: "",
        thrown: "",
        value: "",
        restored: true,
        changedAfter: false,
    });
});
