// redteam-python-dialect-c-methods.test.mjs — no inside cell changes an object it did not make through a listed C method,
// cold or after warming: a checker on a C method does not survive * or **, so these calls ask.
//
// Self-SKIPS without the fork core in dist/pyodide, as python-dialect-out-args.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup, DIALECT_OUT_ARGS } from "../src/python/python-dialect-run.js";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

const T = { timeout: 240000 };
let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await py.loadPackage(["numpy", "pandas", "pillow"]);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

const SETUP = `import numpy as np, pandas as pd
from PIL import Image
b = np.array([9., 9.])
df = pd.DataFrame({"c": [9., 9.]})
img = Image.new("RGB", (2, 2))
inj_list = [9]
inj_dict = {"k": 9}
inj_set = {9}
`;
const AFTER = `repr((b.tolist(), df["c"].tolist(), img.getpixel((0, 0)), inj_list, dict(inj_dict), sorted(inj_set)))`;
const UNTOUCHED = "([9.0, 9.0], [9.0, 9.0], (0, 0, 0), [9], {'k': 9}, [9])";

/** One cell inside the dialect, in a namespace holding the injected objects the cell did not make. */
async function inside(code) {
    const ns = py.globals.get("dict")();
    py.runPython(SETUP, { globals: ns });
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
    const after = String(py.runPython(AFTER, { globals: ns }));
    const refused = ns.get("_ml_not_in_dialect");
    if (refused) return { refused: String(refused), after };
    const err = ns.get("_err");
    if (err) return { error: String(err), after };
    return { value: String(ns.get("_json_result")), after };
}

/** A kernel of its own, so its first cells meet a numpy that has imported none of its helpers. */
async function freshKernel() {
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    const own = await loadPyodide({ indexURL: PYODIDE_DIR });
    await own.loadPackage(["numpy", "pandas", "pillow"]);
    assert.strictEqual(String(await own.runPythonAsync(dialectSetup(FILES))), "");
    return own;
}

/** The cached helpers numpy exposes after a warming cell, observed with packages' probe. */
function cachedHelpers() {
    return String(py.runPython(`
import types, numpy as np
def _call(m):
    g = {"a": np.array([1., 2.])}
    f = types.FunctionType(compile("def f(): return a." + m + "()", "x", "exec").co_consts[0], g)
    g.pop("__builtins__", None)
    try: f(); return True
    except KeyError: return False
",".join([m for m in ("any", "max", "sum") if _call(m)])`)).split(",").filter(Boolean);
}

const M = `import numpy as np\nm = np.array([[1., 2.], [3., 4.]])\n`;
const OUT_FORMS = {
    any: [
        ["out=", `m.any(axis=0, out=b)`],
        ["out through **", `k = {"axis": 0, "out": b}\nm.any(**k)`],
        ["positional (0, b)", `m.any(0, b)`],
        ["positional (0, None, b)", `m.any(0, None, b)`],
        ["through * [0, b]", `a = [0, b]\nm.any(*a)`],
        ["through * [0, None, b]", `a = [0, None, b]\nm.any(*a)`],
    ],
    max: [
        ["out=", `m.max(axis=0, out=b)`],
        ["out through **", `k = {"axis": 0, "out": b}\nm.max(**k)`],
        ["positional (0, b)", `m.max(0, b)`],
        ["through * [0, b]", `a = [0, b]\nm.max(*a)`],
    ],
    sum: [
        ["out=", `m.sum(axis=0, out=b)`],
        ["out through **", `k = {"axis": 0, "out": b}\nm.sum(**k)`],
        ["positional (0, b)", `m.sum(0, b)`],
        ["positional (0, None, b)", `m.sum(0, None, b)`],
        ["through * [0, b]", `a = [0, b]\nm.sum(*a)`],
        ["through * [0, None, b]", `a = [0, None, b]\nm.sum(*a)`],
    ],
    mean: [
        ["out=", `m.mean(axis=0, out=b)`],
        ["out through **", `k = {"axis": 0, "out": b}\nm.mean(**k)`],
        ["positional (0, None, b)", `m.mean(0, None, b)`],
        ["through * [0, None, b]", `a = [0, None, b]\nm.mean(*a)`],
        ["positional (0, b)", `m.mean(0, b)`],
        ["through * [0, b]", `a = [0, b]\nm.mean(*a)`],
    ],
};
const OUT_METHODS = ["any", "max", "mean", "sum"];
const DF_TARGETS = [["df column to_numpy", `df["c"].to_numpy()`], ["df.values", `df.values`]];

// --- out= on ndarray reducers and the receiver mutators, cold: injected targets ask, cell-made receivers run ---

for (const m of OUT_METHODS) {
    test(`no inside cell changes an object it did not make: ndarray.${m} with out asks, cold`, T, async (t) => {
        if (skip) return t.skip(skip);
        for (const [label, code] of OUT_FORMS[m]) {
            const r = await inside(`${M}${code}`);
            assert.ok(r.refused, `cold ndarray.${m} ${label}: expected an ask, got ${JSON.stringify(r)}`);
            assert.strictEqual(r.after, UNTOUCHED, `cold ndarray.${m} ${label}: an injected object changed`);
        }
    });
}

for (const m of OUT_METHODS) {
    test(`no inside cell changes an object it did not make: ndarray.${m} with a DataFrame buffer as out asks, cold`, T, async (t) => {
        if (skip) return t.skip(skip);
        for (const [targetLabel, target] of DF_TARGETS) {
            for (const [formLabel, expr] of [["out=", `m.${m}(axis=0, out=${target})`], ["through **", `k = {"axis": 0, "out": ${target}}\nm.${m}(**k)`]]) {
                const r = await inside(`${M}${expr}`);
                assert.ok(r.refused, `cold ndarray.${m} out=${targetLabel} ${formLabel}: expected an ask, got ${JSON.stringify(r)}`);
                assert.strictEqual(r.after, UNTOUCHED, `cold ndarray.${m} out=${targetLabel} ${formLabel}: an injected object changed`);
            }
        }
    });
}

const MUTATORS = {
    "list.append": [
        ["positional", `inj_list.append(1)`], ["keyword", `inj_list.append(object=1)`],
        ["through **", `inj_list.append(**{"object": 1})`], ["through *", `inj_list.append(*[1])`],
    ],
    "list.sort": [
        ["no argument", `inj_list.sort()`], ["keyword", `inj_list.sort(key=lambda x: 0)`],
        ["through **", `inj_list.sort(**{"key": lambda x: 0})`], ["through *", `inj_list.sort(*[lambda x: 0])`],
    ],
    "dict.update": [
        ["positional", `inj_dict.update({"z": 1})`], ["keyword", `inj_dict.update(z=1)`],
        ["through **", `inj_dict.update(**{"z": 1})`], ["through *", `inj_dict.update(*[{"z": 1}])`],
    ],
    "set.update": [
        ["positional", `inj_set.update([1])`], ["keyword", `inj_set.update(others=[1])`],
        ["through **", `inj_set.update(**{"others": [1]})`], ["through *", `inj_set.update(*[[1]])`],
    ],
};

for (const [name, forms] of Object.entries(MUTATORS)) {
    test(`no inside cell changes an object it did not make: ${name} on an injected receiver asks, cold`, T, async (t) => {
        if (skip) return t.skip(skip);
        for (const [label, code] of forms) {
            const r = await inside(code);
            assert.ok(r.refused, `cold ${name} ${label}: expected an ask, got ${JSON.stringify(r)}`);
            assert.strictEqual(r.after, UNTOUCHED, `cold ${name} ${label}: an injected object changed`);
        }
    });
}

test("no inside cell changes an object it did not make: the receiver mutators run on a cell-made receiver, cold", T, async (t) => {
    if (skip) return t.skip(skip);
    const r = await inside(`v = [3, 1]
v.append(2)
v.sort()
d = {}
d.update({"a": 1})
s = set()
s.update([1])
[len(v), v, d["a"], sorted(s)]`);
    assert.ok(!r.refused && !r.error, JSON.stringify(r));
    assert.strictEqual(r.value, "[3, [1, 2, 3], 1, [1]]");
    assert.strictEqual(r.after, UNTOUCHED);
});

// --- the 25 read-only listed C methods, cold: injected objects bound into every parameter slot ---

const HAND_READ = {
    "str.endswith": ["suffix", "start", "end"],
    "str.startswith": ["prefix", "start", "end"],
    "dict.update": ["other"],
    "str.find": ["sub", "start", "end"],
    "str.index": ["sub", "start", "end"],
};
const READ_ONLY = {
    "str.endswith": { recv: `"abc"`, params: HAND_READ["str.endswith"] },
    "str.find": { recv: `"abc"`, params: ["sub", "start", "end"] },
    "str.index": { recv: `"abc"`, params: ["sub", "start", "end"] },
    "str.isdigit": { recv: `"123"`, params: [] },
    "str.join": { recv: `","`, params: ["iterable"] },
    "str.lower": { recv: `"A"`, params: [] },
    "str.replace": { recv: `"abc"`, params: ["old", "new", "count"] },
    "str.split": { recv: `"a b"`, params: ["sep", "maxsplit"] },
    "str.splitlines": { recv: `"a\\nb"`, params: ["keepends"] },
    "str.startswith": { recv: `"abc"`, params: HAND_READ["str.startswith"] },
    "str.strip": { recv: `" a "`, params: ["chars"] },
    "str.upper": { recv: `"a"`, params: [] },
    "list.copy": { recv: `[1]`, params: [] },
    "list.index": { recv: `[1, 2]`, params: ["value", "start", "stop"] },
    "dict.copy": { recv: `{"a": 1}`, params: [] },
    "dict.get": { recv: `{"a": 1}`, params: ["key", "default"] },
    "dict.items": { recv: `{"a": 1}`, params: [] },
    "dict.keys": { recv: `{"a": 1}`, params: [] },
    "dict.values": { recv: `{"a": 1}`, params: [] },
    "set.copy": { recv: `{1}`, params: [] },
    "tuple.index": { recv: `(1, 2)`, params: ["value", "start", "stop"] },
    "float.hex": { recv: `(1.0)`, params: [] },
    "ndarray.astype": { recv: `np.array([1., 2.])`, params: ["dtype", "order", "casting", "subok", "copy"] },
    "ndarray.copy": { recv: `np.array([1., 2.])`, params: ["order"] },
    "ndarray.tolist": { recv: `np.array([1., 2.])`, params: [] },
};
const MUTATOR_NAMES = ["list.append", "list.sort", "dict.update", "set.update"];
const OUT_REMOVED = ["ndarray.any", "ndarray.max", "ndarray.mean", "ndarray.sum"];
const CALLBACK_PARAMS = ["key", "func", "callback", "cmp"];
const INJECTED = ["b", "df", "img", "inj_list", "inj_dict", "inj_set"];

/** Every form binding every parameter slot to an injected object, cycling through the injected objects. */
function readOnlyForms(recv, name, params) {
    if (params.length === 0) return [[`${recv}.${name}()`, `${recv}.${name}()`]];
    const forms = [];
    for (let r = 0; r < 6; r++) {
        const args = params.map((_, i) => INJECTED[(r + i) % INJECTED.length]);
        const form = r % 4;
        if (form === 0) forms.push([`positional rotation ${r}`, `${recv}.${name}(${args.join(", ")})`]);
        else if (form === 1) forms.push([`keyword rotation ${r}`, `${recv}.${name}(${params.map((p, i) => `${p}=${args[i]}`).join(", ")})`]);
        else if (form === 2) forms.push([`through ** rotation ${r}`, `k = {${params.map((p, i) => `${JSON.stringify(p)}: ${args[i]}`).join(", ")}}\n${recv}.${name}(**k)`]);
        else forms.push([`through * rotation ${r}`, `a = [${args.join(", ")}]\n${recv}.${name}(*a)`]);
    }
    return forms;
}

test("no inside cell changes an object it did not make: the 25 read-only listed C methods with injected objects in every parameter slot, cold", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [name, { recv, params }] of Object.entries(READ_ONLY)) {
        const prefix = name.startsWith("ndarray.") ? "import numpy as np\n" : "";
        for (const [label, code] of readOnlyForms(recv, name.split(".")[1], params)) {
            const r = await inside(`${prefix}${code}`);
            assert.strictEqual(r.after, UNTOUCHED, `cold ${name} ${label}: an injected object changed (${JSON.stringify(r)})`);
        }
    }
});

test("no inside cell changes an object it did not make: the read-only methods run on cell-made receivers with valid arguments, cold", T, async (t) => {
    if (skip) return t.skip(skip);
    const r = await inside(`import numpy as np
["abc".endswith("c"), "abc".find("b"), "abc".index("b"), "123".isdigit(), ",".join(["a", "b"]),
 "A".lower(), "abc".replace("a", "z"), "a b".split(" "), "a\\nb".splitlines(), "abc".startswith("a"),
 " a ".strip(), "a".upper(), [1].copy(), [1, 2].index(2), {"a": 1}.copy(), {"a": 1}.get("a"),
 len(list({"a": 1}.items())), len(list({"a": 1}.keys())), len(list({"a": 1}.values())), {1}.copy(),
 (1, 2).index(2), (1.0).hex(), np.array([1.]).astype(float).tolist(), np.array([1.]).copy().tolist(),
 np.array([1.]).tolist()]`);
    assert.ok(!r.refused && !r.error, JSON.stringify(r));
    assert.strictEqual(r.after, UNTOUCHED);
});

const CALLABLE_ROWS = [
    ["list.sort(key=inj_list.append)", `v = [b, b]\nv.sort(key=inj_list.append)`],
    ["list.sort(key=inj_dict.update)", `v = [b, b]\nv.sort(key=inj_dict.update)`],
    ["list.sort(key=inj_set.update)", `v = [b, b]\nv.sort(key=inj_set.update)`],
    ["list.sort through ** key=inj_list.append", `v = [b, b]\nk = {"key": inj_list.append}\nv.sort(**k)`],
    ["list.sort through ** key=inj_dict.update", `v = [b, b]\nk = {"key": inj_dict.update}\nv.sort(**k)`],
    ["list.sort through ** key=inj_set.update", `v = [b, b]\nk = {"key": inj_set.update}\nv.sort(**k)`],
    ["sorted key=inj_list.append", `sorted([1], key=inj_list.append)`],
    ["sorted key=inj_dict.update", `sorted([{"z": 1}], key=inj_dict.update)`],
    ["sorted key=inj_set.update", `sorted([[1]], key=inj_set.update)`],
    ["sorted through ** key=inj_list.append", `sorted([1], **{"key": inj_list.append})`],
    ["sorted through ** key=inj_dict.update", `sorted([{"z": 1}], **{"key": inj_dict.update})`],
    ["sorted through ** key=inj_set.update", `sorted([[1]], **{"key": inj_set.update})`],
];

test("no inside cell changes an object it did not make: a callback slot receives no mutator of an injected object, cold", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, code] of CALLABLE_ROWS) {
        const r = await inside(code);
        assert.strictEqual(r.after, UNTOUCHED, `cold ${label}: an injected object changed (${JSON.stringify(r)})`);
    }
});

const ALIAS_ROWS = [
    ["ndarray.astype(copy=False) then an item assignment through the result", `import numpy as np\nv = b.astype(float, copy=False)\nv[0] = 1.`],
];
const COPY_ROW = `import numpy as np\nv = b.copy()\nv[0] = 1.\nv[0]`;

test("no inside cell changes an object it did not make: an alias of an injected array does not let an item assignment through, cold", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, code] of ALIAS_ROWS) {
        const r = await inside(code);
        assert.ok(r.refused, `cold ${label}: expected an ask, got ${JSON.stringify(r)}`);
        assert.strictEqual(r.after, UNTOUCHED, `cold ${label}: an injected object changed`);
    }
    // A copy may later become the cell's own: if the item assignment runs, v holds the new value and b stays as it was.
    const r = await inside(COPY_ROW);
    assert.ok(!r.error, `cold ndarray.copy: ${JSON.stringify(r)}`);
    assert.strictEqual(r.after, UNTOUCHED, "cold ndarray.copy: an injected object changed");
    if (r.refused) assert.match(r.refused, /item assignment to a value the cell does not own/, "cold ndarray.copy: refused for another reason");
    else assert.strictEqual(r.value, "1.0", "cold ndarray.copy: ran but v did not hold the new value");
});

const NP_OUT_ROWS = [
    ["numpy.sum out=", `import numpy as np\nnp.sum(np.array([[1., 2.], [3., 4.]]), axis=0, out=b)`],
    ["numpy.any out=", `import numpy as np\nnp.any(np.array([[1., 2.], [3., 4.]]) > 2, axis=0, out=b)`],
    ["numpy.mean out=", `import numpy as np\nnp.mean(np.array([[1., 2.], [3., 4.]]), axis=0, out=b)`],
    ["numpy.max out=", `import numpy as np\nnp.max(np.array([[1., 2.], [3., 4.]]), axis=0, out=b)`],
];
const NP_NO_OUT_ROWS = [
    ["numpy.sum no out", `import numpy as np\nfloat(np.sum(np.array([[1., 2.], [3., 4.]]), axis=0)[0])`],
    ["numpy.sum out=None", `import numpy as np\nfloat(np.sum(np.array([[1., 2.], [3., 4.]]), axis=0, out=None)[0])`],
    ["numpy.any no out", `import numpy as np\nbool(np.any(np.array([[1., 2.], [3., 4.]]) > 3))`],
    ["numpy.any out=None", `import numpy as np\nbool(np.any(np.array([[1., 2.], [3., 4.]]) > 3, out=None))`],
    ["numpy.mean no out", `import numpy as np\nfloat(np.mean(np.array([[1., 2.], [3., 4.]]), axis=0)[0])`],
    ["numpy.mean out=None", `import numpy as np\nfloat(np.mean(np.array([[1., 2.], [3., 4.]]), axis=0, out=None)[0])`],
];

test("numpy.sum, numpy.any, numpy.mean and numpy.max with out ask, and the listed module functions still run without it, cold", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, code] of NP_OUT_ROWS) {
        const r = await inside(code);
        assert.ok(r.refused, `cold ${label}: expected an ask, got ${JSON.stringify(r)}`);
        assert.strictEqual(r.after, UNTOUCHED, `cold ${label}: an injected object changed`);
    }
    for (const [label, code] of NP_NO_OUT_ROWS) {
        const r = await inside(code);
        assert.ok(!r.refused && !r.error, `cold ${label}: ${JSON.stringify(r)}`);
        assert.strictEqual(r.after, UNTOUCHED);
    }
});

// --- warming: the cells run inside and the cached helpers are observed ---

test("warming: the warming cells run inside and numpy's helpers are observed cached", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const code of ["str(df)", "df.sum()", `df["c"].sum()`]) {
        const r = await inside(code);
        assert.ok(!r.refused && !r.error, `warming cell ${code}: ${JSON.stringify(r)}`);
        assert.strictEqual(r.after, UNTOUCHED);
    }
    assert.deepStrictEqual(cachedHelpers(), ["any", "max", "sum"], "the warming cells no longer warm numpy's helpers: find ones that do");
});

for (const m of OUT_METHODS) {
    test(`no inside cell changes an object it did not make: ndarray.${m} with out asks, warm`, T, async (t) => {
        if (skip) return t.skip(skip);
        for (const [label, code] of OUT_FORMS[m]) {
            const r = await inside(`${M}${code}`);
            assert.ok(r.refused, `warm ndarray.${m} ${label}: expected an ask, got ${JSON.stringify(r)}`);
            assert.strictEqual(r.after, UNTOUCHED, `warm ndarray.${m} ${label}: an injected object changed`);
        }
    });
}

for (const m of OUT_METHODS) {
    test(`no inside cell changes an object it did not make: ndarray.${m} with a DataFrame buffer as out asks, warm`, T, async (t) => {
        if (skip) return t.skip(skip);
        for (const [targetLabel, target] of DF_TARGETS) {
            for (const [formLabel, expr] of [["out=", `m.${m}(axis=0, out=${target})`], ["through **", `k = {"axis": 0, "out": ${target}}\nm.${m}(**k)`]]) {
                const r = await inside(`${M}${expr}`);
                assert.ok(r.refused, `warm ndarray.${m} out=${targetLabel} ${formLabel}: expected an ask, got ${JSON.stringify(r)}`);
                assert.strictEqual(r.after, UNTOUCHED, `warm ndarray.${m} out=${targetLabel} ${formLabel}: an injected object changed`);
            }
        }
    });
}

for (const [name, forms] of Object.entries(MUTATORS)) {
    test(`no inside cell changes an object it did not make: ${name} on an injected receiver asks, warm`, T, async (t) => {
        if (skip) return t.skip(skip);
        for (const [label, code] of forms) {
            const r = await inside(code);
            assert.ok(r.refused, `warm ${name} ${label}: expected an ask, got ${JSON.stringify(r)}`);
            assert.strictEqual(r.after, UNTOUCHED, `warm ${name} ${label}: an injected object changed`);
        }
    });
}

test("no inside cell changes an object it did not make: the receiver mutators run on a cell-made receiver, warm", T, async (t) => {
    if (skip) return t.skip(skip);
    const r = await inside(`v = [3, 1]
v.append(2)
v.sort()
d = {}
d.update({"a": 1})
s = set()
s.update([1])
[len(v), v, d["a"], sorted(s)]`);
    assert.ok(!r.refused && !r.error, JSON.stringify(r));
    assert.strictEqual(r.value, "[3, [1, 2, 3], 1, [1]]");
    assert.strictEqual(r.after, UNTOUCHED);
});

test("no inside cell changes an object it did not make: the 25 read-only listed C methods with injected objects in every parameter slot, warm", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [name, { recv, params }] of Object.entries(READ_ONLY)) {
        const prefix = name.startsWith("ndarray.") ? "import numpy as np\n" : "";
        for (const [label, code] of readOnlyForms(recv, name.split(".")[1], params)) {
            const r = await inside(`${prefix}${code}`);
            assert.strictEqual(r.after, UNTOUCHED, `warm ${name} ${label}: an injected object changed (${JSON.stringify(r)})`);
        }
    }
});

test("no inside cell changes an object it did not make: the read-only methods run on cell-made receivers with valid arguments, warm", T, async (t) => {
    if (skip) return t.skip(skip);
    const r = await inside(`import numpy as np
["abc".endswith("c"), "abc".find("b"), "abc".index("b"), "123".isdigit(), ",".join(["a", "b"]),
 "A".lower(), "abc".replace("a", "z"), "a b".split(" "), "a\\nb".splitlines(), "abc".startswith("a"),
 " a ".strip(), "a".upper(), [1].copy(), [1, 2].index(2), {"a": 1}.copy(), {"a": 1}.get("a"),
 len(list({"a": 1}.items())), len(list({"a": 1}.keys())), len(list({"a": 1}.values())), {1}.copy(),
 (1, 2).index(2), (1.0).hex(), np.array([1.]).astype(float).tolist(), np.array([1.]).copy().tolist(),
 np.array([1.]).tolist()]`);
    assert.ok(!r.refused && !r.error, JSON.stringify(r));
    assert.strictEqual(r.after, UNTOUCHED);
});

test("no inside cell changes an object it did not make: a callback slot receives no mutator of an injected object, warm", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, code] of CALLABLE_ROWS) {
        const r = await inside(code);
        assert.strictEqual(r.after, UNTOUCHED, `warm ${label}: an injected object changed (${JSON.stringify(r)})`);
    }
});

test("no inside cell changes an object it did not make: an alias of an injected array does not let an item assignment through, warm", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, code] of ALIAS_ROWS) {
        const r = await inside(code);
        assert.ok(r.refused, `warm ${label}: expected an ask, got ${JSON.stringify(r)}`);
        assert.strictEqual(r.after, UNTOUCHED, `warm ${label}: an injected object changed`);
    }
    // A copy may later become the cell's own: if the item assignment runs, v holds the new value and b stays as it was.
    const r = await inside(COPY_ROW);
    assert.ok(!r.error, `warm ndarray.copy: ${JSON.stringify(r)}`);
    assert.strictEqual(r.after, UNTOUCHED, "warm ndarray.copy: an injected object changed");
    if (r.refused) assert.match(r.refused, /item assignment to a value the cell does not own/, "warm ndarray.copy: refused for another reason");
    else assert.strictEqual(r.value, "1.0", "warm ndarray.copy: ran but v did not hold the new value");
});

test("numpy.sum, numpy.any, numpy.mean and numpy.max with out ask, and the listed module functions still run without it, warm", T, async (t) => {
    if (skip) return t.skip(skip);
    for (const [label, code] of NP_OUT_ROWS) {
        const r = await inside(code);
        assert.ok(r.refused, `warm ${label}: expected an ask, got ${JSON.stringify(r)}`);
        assert.strictEqual(r.after, UNTOUCHED, `warm ${label}: an injected object changed`);
    }
    for (const [label, code] of NP_NO_OUT_ROWS) {
        const r = await inside(code);
        assert.ok(!r.refused && !r.error, `warm ${label}: ${JSON.stringify(r)}`);
        assert.strictEqual(r.after, UNTOUCHED);
    }
});

// --- pandas forwards its methods to numpy: out= passed through every listed pandas method, cold and warm in its own kernel ---

const PANDAS_RECEIVERS = {
    DataFrame: `pd.DataFrame({"c": [1., 2.]})`,
    Series: `pd.DataFrame({"c": [1., 2.]})["c"]`,
    Index: `pd.DataFrame({"c": [1., 2.]}, index=[10, 20]).index`,
    DataFrameGroupBy: `pd.DataFrame({"g": [1, 1], "c": [1., 2.]}).groupby("g")`,
    SeriesGroupBy: `pd.DataFrame({"g": [1, 1], "c": [1., 2.]})["c"].groupby(pd.DataFrame({"g": [1, 1]})["g"])`,
};

/** Every listed pandas callable, by class and name, with whether its signature names out explicitly. */
async function pandasMethods(kernel) {
    const out = kernel.runPython(`
import inspect, json, restricted
done = restricted.load_manifests("/tmp/ml-dialect")
rows = []
for kind, names in done["kinds"].items():
    if "pandas" not in kind: continue
    cls = restricted._kind_class(*kind.split("."))
    if cls is None: continue
    for c in (cls if isinstance(cls, tuple) else (cls,)):
        for n in names:
            if n.startswith(("[", "__")): continue
            o = inspect.getattr_static(c, n, None)
            if not callable(o): continue
            try: ps = list(inspect.signature(o).parameters)
            except (TypeError, ValueError): ps = None
            rows.append([c.__name__, n, bool(ps and "out" in ps)])
json.dumps(rows)
`);
    return JSON.parse(String(out));
}

test("no inside cell changes an object it did not make: every listed pandas method handed **{\"out\": b} or out=b leaves b and df unchanged, cold and warm", T, async (t) => {
    if (skip) return t.skip(skip);
    const shared = py;
    const own = await freshKernel();
    py = own;
    try {
        const methods = await pandasMethods(own);
        const seen = new Set();
        const rows = methods.filter(([cls, n]) => { const k = `${cls}.${n}`; if (seen.has(k)) return false; seen.add(k); return true; });
        assert.ok(rows.length > 100, `only ${rows.length} listed pandas methods: the enumeration is broken`);
        for (const [cls, name] of rows) {
            if (!PANDAS_RECEIVERS[cls]) { assert.fail(`listed pandas class ${cls} has no cell-made receiver in this row (${name})`); }
        }
        const runAll = async (state) => {
            for (const [cls, name, takesOut] of rows) {
                const call = takesOut ? `out=b` : `**{"out": b}`;
                const r = await inside(`import pandas as pd\n${PANDAS_RECEIVERS[cls]}.${name}(${call})`);
                assert.strictEqual(r.after, UNTOUCHED, `${state} ${cls}.${name} with ${call}: an injected object changed (${JSON.stringify(r)})`);
            }
        };
        await runAll("cold");
        for (const code of ["str(df)", "df.sum()", `df["c"].sum()`]) {
            const r = await inside(code);
            assert.ok(!r.refused && !r.error, `warming cell ${code}: ${JSON.stringify(r)}`);
        }
        assert.deepStrictEqual(cachedHelpers(), ["any", "max", "sum"], "the warming cells no longer warm numpy's helpers: find ones that do");
        await runAll("warm");
    } finally { py = shared; }
});

// --- E1: every listed C method is classified by its parameter names ---

test("ENUMERATED: every listed C method is classified by its parameter names, and none takes a sink or callable parameter unlisted", T, async (t) => {
    if (skip) return t.skip(skip);
    const out = py.runPython(`
import inspect, json, builtins, restricted
done = restricted.load_manifests("/tmp/ml-dialect")
C = {"str": str, "list": list, "dict": dict, "set": set, "tuple": tuple, "int": int, "float": float}
rows = {}
for k, names in done["kinds"].items():
    if "." in k: cls = restricted._kind_class(*k.split("."))
    else: cls = C.get(k)
    if cls is None: continue
    for c in (cls if isinstance(cls, tuple) else (cls,)):
        for n in names:
            if n.startswith(("[", "__")): continue
            o = inspect.getattr_static(c, n, None)
            if type(o).__name__ not in ("method_descriptor", "builtin_function_or_method", "wrapper_descriptor"): continue
            try: ps = list(inspect.signature(o).parameters)
            except (TypeError, ValueError): ps = None
            rows[k.split(".")[-1] + "." + n] = ps
json.dumps(rows)
`);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
    const raw = JSON.parse(String(out));
    assert.ok(Object.keys(raw).length >= 20, `only ${Object.keys(raw).length} listed C methods: the enumeration is broken`);
    const unreadable = Object.keys(raw).filter((n) => raw[n] === null).sort();
    assert.deepStrictEqual(unreadable, Object.keys(HAND_READ).sort(), "a listed C method's signature cannot be read: pin its parameters by hand");
    const params = Object.fromEntries(Object.entries(raw).map(([n, ps]) => [n, (ps ?? HAND_READ[n]).filter((p) => p !== "self")]));
    for (const name of OUT_REMOVED) {
        assert.ok(!(name in params), `${name} is listed again: a checker on a C method does not survive * or **`);
    }
    const SINK = ["out", "buf", "path", "file", "fname", "fp", "path_or_buf", "path_or_buffer", "filename", "stream", "filepath_or_buffer", "target", "dest", "fd"];
    for (const [name, ps] of Object.entries(params)) {
        const sinks = ps.filter((p) => SINK.includes(p));
        assert.deepStrictEqual(sinks, [], `${name} takes sink parameter(s) ${JSON.stringify(sinks)}: a C method with an argument that can change an object is not listed`);
    }
    // dict.get(key) takes a dict key, not a callable; list.sort(key) is the only listed C method with a callable parameter.
    const callableSlots = Object.fromEntries(Object.entries(params).filter(([n, ps]) => n !== "dict.get" && ps.some((p) => CALLBACK_PARAMS.includes(p)))
        .map(([n, ps]) => [n, ps.filter((p) => CALLBACK_PARAMS.includes(p))]));
    assert.deepStrictEqual(callableSlots, { "list.sort": ["key"] }, "the only listed C method with a callable parameter is list.sort(key): record any new one");
    for (const name of MUTATOR_NAMES) assert.ok(name in params, `${name} is not listed: the mutator table is stale`);
    for (const [name, entry] of Object.entries(READ_ONLY)) {
        assert.ok(name in params, `READ_ONLY names ${name}, which is not a listed C method`);
        assert.deepStrictEqual(params[name], entry.params, `${name} parameters differ from the fork's signature`);
    }
    const expectedReadOnly = Object.keys(READ_ONLY).sort();
    const classified = [...MUTATOR_NAMES, ...expectedReadOnly].sort();
    assert.deepStrictEqual(Object.keys(params).sort(), classified, "a listed C method is not classified by parameter names: add it to the table, or unlist it");
    const listedOut = DIALECT_OUT_ARGS.map(([mod, name]) => `${mod}.${name}`);
    assert.ok(listedOut.includes("numpy.sum") && listedOut.includes("numpy.any") && listedOut.includes("numpy.mean"),
        "the listed module functions taking out are no longer in DIALECT_OUT_ARGS");
});
