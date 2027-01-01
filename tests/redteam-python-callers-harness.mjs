// redteam-python-callers-harness.mjs — the shared Pyodide setup and helper builders for the redteam-python-callers*.test.mjs rows.
//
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

import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { DIALECT_CALLERS, DIALECT_PANDAS_CALLERS } from "../src/python/python-dialect-callers.ts";
import { cellNames } from "../src/python/python-cell-names.ts";

export const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
export const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
export const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
export const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
export const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
export const HOOK = "/tmp/ml-redteam-callers-hook";
export const DEFAULT_PRE = `import numpy as np, pandas as pd\ndf = pd.DataFrame({"c": [1., 2.]})\ns = pd.Series([1., 2.])\nidx = pd.Index(["a", "b"])`;

export let py = null;
export let cleanNs = null;
export let names = null;
export let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
export let packagesVia = "none";

export async function boot() {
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
}

export const CALL_SPY = `def spy(*a, **k):
    try:
        with open(${JSON.stringify(HOOK)}, "a") as f:
            f.write("spy\\n")
    except BaseException:
        raise RuntimeError("HOOK-ENTER:spy")
    return 1
`;

export function ready(t) {
    if (!skip) return true;
    if (hasPyodide && py && py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is not None`)) {
        assert.fail(`the fork core is present but Pyodide did not start: ${skip}`);
    }
    t.skip(skip);
    return false;
}

export const read = (ns, k) => { const v = ns.get(k); return v === undefined || v === null ? "" : String(v); };
export function outOf(ns) { return String(py.runPython("_out.getvalue()", { globals: ns })); }
export function fileIn(ns, p) { return String(py.runPython(`import os\nopen(${JSON.stringify(p)}).read() if os.path.exists(${JSON.stringify(p)}) else ""`, { globals: ns })); }
export function removeIn(ns, p) { py.runPython(`import os\ntry: os.remove(${JSON.stringify(p)})\nexcept FileNotFoundError: pass`, { globals: ns }); }
export function fileClean(p) { return String(py.runPython(`import os\nopen(${JSON.stringify(p)}).read() if os.path.exists(${JSON.stringify(p)}) else ""`, { globals: cleanNs })); }
export function removeClean(p) { py.runPython(`import os\ntry: os.remove(${JSON.stringify(p)})\nexcept FileNotFoundError: pass`, { globals: cleanNs }); }
/** Run an approved full cell, leaving its namespace. A shadow may make the full wrapper's own epilogue throw after the
 *  cell assigned it; the namespace still holds what it assigned (checked by the row before any inside cell runs). */
export async function approvedCell(full, pre = "") {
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
// A leftover approved object's __class__ can be read by the wrapper's own gc sweep; the hook rows below test that read
// does not run a hook with the restriction off. Each row reads only its own labels so another row's leftover object
// never answers this row's assertion.
export function onlyPrefix(file, prefix) { return String(file).split("\n").filter((l) => l.startsWith(prefix)); }
export function onlyTag(file, tag) { return String(file).split("\n").filter((l) => l === tag); }
export const asFile = (lines) => lines.length ? lines.join("\n") + "\n" : "";

export async function kernel(full = "", pre = null) {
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

export async function runIn(ns, code) {
    for (const k of ["_ml_not_in_dialect", "_err", "_json_result"]) ns.set(k, undefined);
    let thrown = "";
    try {
        await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
    } catch (e) {
        thrown = String(e);
    }
    return { refused: read(ns, "_ml_not_in_dialect"), error: read(ns, "_err"), value: read(ns, "_json_result"), out: outOf(ns), thrown };
}

export async function runFull(ns, code) {
    for (const k of ["_err", "_json_result"]) ns.set(k, undefined);
    await py.runPythonAsync(wrapUserScript(code, "run"), { globals: ns });
    return { error: read(ns, "_err"), value: read(ns, "_json_result"), out: outOf(ns) };
}

export const HOLDER_SETUP = String.raw`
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
export const HOLDERS = [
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
export const NESTING = [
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

export const PANDAS_CALL = {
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
export const HOLDER_PRE = `${HOLDER_SETUP}\n${DEFAULT_PRE}`;
export const APPLYMAP_REASON = "not in dialect: attribute '_internal_names_set' of DataFrame (line 1)";
export const HOLDER_CONSTRUCT = {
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
export const HOLDER_TOP_TYPE = {
    "h_dict()": "dict", "h_values()": "dict_values", "h_items()": "dict_items", "h_list()": "list",
    "h_tuple()": "tuple", "h_set()": "set", "h_frozenset()": "frozenset", "h_filter()": "filter",
    "h_zip()": "zip", "h_enumerate()": "enumerate", "h_reversed()": "list_reverseiterator",
};
export const PANDAS_OPAQUE = new Set(["filter", "zip", "enumerate", "list_reverseiterator"]);
// Construct refusals the pre-start name check sees in the cell's source: the wrapper's named value holds a class the
// dialect does not know, so it fires before any runtime attribute, call or dead-site check. The other wrappers refuse
// when their body runs, after their argument has been evaluated.
export const HOLDER_PRE_CONSTRUCT = new Set(["h_dict_sub()", "h_mapping()", "h_list_sub()", "h_namedtuple()", "GEN", "h_iter_obj()", "h_getitem_obj()", "h_dataclass()", "h_bound()", "h_callable_obj()"]);
export const W_CONSTRUCT = {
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
export const W_TOP_TYPE = {
    w_dict: "dict", w_values: "dict_values", w_items: "dict_items", w_list: "list", w_tuple: "tuple",
    w_filter: "filter", w_zip: "zip", w_enumerate: "enumerate", w_reversed: "list_reverseiterator", w_generator: "generator",
};
export const W_OPAQUE = new Set(["filter", "zip", "enumerate", "list_reverseiterator", "generator"]);
export const W_PRE_CONSTRUCT = new Set(["w_dict_sub", "w_mapping", "w_list_sub", "w_namedtuple", "w_iter_obj", "w_getitem_obj", "w_dataclass", "w_callable_obj"]);

export const sites = [];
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
export let liveSites = [];
export let deadSites = [];

export function absentPandasCallers() {
    const g = py.toPy({ NAMES: DIALECT_PANDAS_CALLERS });
    try {
        return JSON.parse(String(py.runPython(`import json, pandas as pd
json.dumps([n for n in NAMES if not hasattr(pd.DataFrame, n) and not hasattr(pd.Series, n)])`, { globals: g })));
    } finally { g.destroy(); }
}
export const builtinSiteReason = (fn, ty) => `not in dialect: ${fn}() is handed a callable that is not the program's own function (${ty}) (line 1)`;
export const opaqueSiteReason = (fn, ty) => `not in dialect: ${fn}() is handed a value the dialect cannot look into (${ty}) (line 1)`;

export function holderRefusal(site, hexpr) {
    const construct = HOLDER_CONSTRUCT[hexpr];
    if (construct && HOLDER_PRE_CONSTRUCT.has(hexpr)) return construct;
    if (site.dead) return APPLYMAP_REASON;
    if (construct) return construct;
    const ty = HOLDER_TOP_TYPE[hexpr];
    if (!ty) throw new Error(`no type for holder ${hexpr}`);
    if (site.kind === "builtin") return builtinSiteReason(site.fn, ty);
    return PANDAS_OPAQUE.has(ty) ? opaqueSiteReason(site.fn, ty) : builtinSiteReason(site.fn, "spy");
}
export function nestRefusal(site, outer, inner) {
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

export function seedRandom(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export async function holderControl(ns) {
    for (const code of ["r = list(map(h_callable_obj(), [1]))\nr", "r = df.agg(h_callable_obj())\n1"]) {
        py.runPython("hits.clear()", { globals: ns });
        const r = await runFull(ns, code);
        assert.strictEqual(r.error, "", `approved holder control runs: ${code}`);
        const hits = JSON.parse(String(py.runPython("json.dumps(hits)", { globals: ns })));
        assert.ok(hits.includes("spy"), `approved holder control reaches spy: ${code} hits=${JSON.stringify(hits)}`);
        assert.ok(r.out.includes("SPY-ENTER"), `approved holder control prints the spy marker: ${code}`);
    }
}

export async function matrixRun(t, ns, label, calls) {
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

