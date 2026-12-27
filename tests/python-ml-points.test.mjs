// python-ml-points.test.mjs — Python's `ml.Point` and `ml.Box`: what a cell may do with them, which ones become tokens, and the bounds.
//
// docs/spec/ML_PYTHON.md, "ml.Point and ml.Box". The cells run through the worker's own wrapper on the real fork core, inside
// the read-only dialect unless a row says otherwise, and self-SKIP without it (python-dialect-inside.test.mjs says how to get it).
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { wrapUserSetup, wrapUserScript, injectInputs } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.js";
import { startPackages } from "../src/python/python-env.ts";
import { buildPythonTool } from "../src/python/python-tool.ts";
import { readPoints, mintPoints, POINTS_MAX_TOKENS, POINTS_MAX_VISITED, POINTS_DESCRIPTION, POINTS_CUT, POINTS_NOT_JSON, POINTS_WITH_IMAGE, POINT_TYPE_ERROR, BOX_TYPE_ERROR, BOX_ORDER_ERROR, POINT_RANGE_ERROR, BOX_RANGE_ERROR, POINT_DOC, BOX_DOC, pointsOverCount } from "../src/python/ml-points.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.equal(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

const namespace = () => py.globals.get("dict")();
/** One cell, as python-worker.ts runs it. */
async function cell(code, { inside = true, ns = namespace() } = {}) {
    injectInputs(ns, null, undefined);
    ns.set("_ml_send", py.runPython("async def _s(raw): raise RuntimeError('no wire in this test')\n_s"));
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: NODES } : null), { globals: ns });
    const text = (k) => { const v = ns.get(k); return v == null ? undefined : String(v); };
    const json = (k) => { const v = text(k); return v === undefined ? undefined : JSON.parse(v); };
    return { ns, refused: inside ? text("_ml_not_in_dialect") : undefined, error: text("_err"), stdout: text("_stdout"), value: json("_json_result"), points: json("_json_points") };
}
/** A cell that must run unasked and without an error. */
async function ran(code, opts) {
    const r = await cell(code, opts);
    assert.equal(r.refused, undefined, `asks: ${r.refused}`);
    assert.equal(r.error, undefined, r.error);
    return r;
}
const row = (name, fn) => test(name, async (t) => { if (skip) return t.skip(skip); await fn(t); });

// --- building one, and which arguments it takes ---

row("ml.Point: a returned point is listed with its numbers, and its place in the value holds them as a plain dict", async () => {
    const r = await ran("return ml.Point(640, 412.5)");
    assert.deepEqual(r.value, { x: 640, y: 412.5 });
    assert.deepEqual(r.points, { points: [[[], [640, 412.5]]], total: 1, cut: false });
});

row("ml.Box: by position or by keyword, listed as left, top, right, bottom", async () => {
    for (const args of ["1, 2, 30, 40", "left=1, top=2, right=30, bottom=40"]) {
        const r = await ran(`ml.Box(${args})`);
        assert.deepEqual(r.value, { left: 1, top: 2, right: 30, bottom: 40 });
        assert.deepEqual(r.points.points, [[[], [1, 2, 30, 40]]]);
    }
});

row("ml.Point: a numpy real scalar is taken by its exact type, as xs.mean() gives one", async () => {
    const r = await ran("import numpy as np\nxs = np.array([1.0, 2.0])\nreturn ml.Point(np.mean(xs), np.int32(7))");
    assert.deepEqual(r.points.points, [[[], [1.5, 7]]]);
});

row("ml.Point and ml.Box: anything but finite numbers raises the one sentence, and calls no method of the argument", async () => {
    for (const bad of ["True", "'5'", "None", "float('nan')", "float('inf')", "[1]", "1j"]) {
        const p = await cell(`return ml.Point(1, ${bad})`);
        assert.equal(p.refused, undefined, p.refused);
        assert.ok(p.error?.trim().endsWith(`TypeError: ${POINT_TYPE_ERROR}`), `${bad}: ${p.error}`);
        const b = await cell(`return ml.Box(0, 0, ${bad}, 5)`);
        assert.ok(b.error?.trim().endsWith(`TypeError: ${BOX_TYPE_ERROR}`), `${bad}: ${b.error}`);
    }
    // A subclass whose every hook records: refused by its type, nothing called. Only an approved cell can define one.
    const r = await ran(`
seen = []
def hook(n):
    def f(self, *a): seen.append(n); return NotImplemented
    return f
H = {n: hook(n) for n in ("__float__", "__int__", "__index__", "__le__", "__ge__", "__lt__", "__gt__", "__eq__", "__bool__", "__abs__", "item")}
out = []
for base in (int, float, object):
    T = type("T", (base,), dict(H))
    try: ml.Point(T(), 1); out.append("built")
    except TypeError: out.append("refused")
return [out, seen]`, { inside: false });
    assert.deepEqual(r.value, [["refused", "refused", "refused"], []]);
});

row("ml.Box: a box out of order raises, naming the order", async () => {
    for (const args of ["10, 10, 5, 50", "10, 10, 50, 10", "10, 10, 10, 50"]) {
        const r = await cell(`return ml.Box(${args})`);
        assert.ok(r.error?.trim().endsWith(`ValueError: ${BOX_ORDER_ERROR}`), r.error);
    }
});

row("ml.Point and ml.Box: a finite number past the limit is told the limit, and a wrong type beside it wins", async () => {
    assert.equal(POINT_RANGE_ERROR, "ml.Point takes coordinates in viewport pixels, at most 1,000,000 from zero");
    for (const far of ["2e6", "-1000001", "10**400"]) {
        assert.ok((await cell(`return ml.Point(1, ${far})`)).error?.trim().endsWith(`ValueError: ${POINT_RANGE_ERROR}`), far);
        assert.ok((await cell(`return ml.Box(0, 0, ${far}, 5)`)).error?.trim().endsWith(`ValueError: ${BOX_RANGE_ERROR}`), far);
    }
    assert.ok((await cell("return ml.Point(2e6, 'x')")).error?.trim().endsWith(`TypeError: ${POINT_TYPE_ERROR}`));
    assert.deepEqual((await ran("return ml.Point(1000000, -1e6)")).points.points, [[[], [1000000, -1e6]]]);
});

// --- inside the read-only dialect ---

row("ml.Point, ml.Box and ml.table are read off ml in one cell inside: admitting the types keeps the table", async () => {
    const r = await cell("p = ml.Point(1, 2)\nb = ml.Box(0, 0, 5, 5)\nreturn ml.table('t')");
    assert.equal(r.refused, undefined, `asks: ${r.refused}`);
    assert.match(r.error ?? "", /no wire in this test/, "the table call reached the wire");
});

row("inside: a format spec on a point raises, and a float subclass's __repr__ is never reached by printing", async () => {
    const r = await cell("p = ml.Point(1, 2)\nreturn f'{p:>10}'");
    assert.equal(r.refused, undefined, r.refused);
    assert.match(r.error, /TypeError: unsupported format string/);
    const s = await ran(`
seen = []
class F(float):
    def __repr__(self): seen.append("repr"); return "F"
    def __format__(self, spec): seen.append("format"); return "F"
try: print(ml.Point(F(1), 2))
except TypeError: seen.append("refused")
return seen`, { inside: false });
    assert.deepEqual(s.value, ["refused"]);
});

row("a point an earlier cell kept is read unasked by a later one: alone, in a container, in a function's closure and as an argument", async () => {
    const { ns } = await ran("p, b = ml.Point(1, 2), ml.Box(1, 2, 3, 4)\nrows = [{'at': p}, (b,)]\ndef mid(): return (b.left + b.right) / 2");
    const r = await ran("return [p, rows, mid(), p.x, sorted([p, ml.Point(0, 5)], key=lambda q: q.x)[0].y, p == ml.Point(1, 2), {p: 1}[p]]", { ns });
    assert.deepEqual(r.value, [{ x: 1, y: 2 }, [{ at: { x: 1, y: 2 } }, [{ left: 1, top: 2, right: 3, bottom: 4 }]], 2, 1, 5, true, 1]);
});

row("a kept point whose field holds something other than a number is not read: what the field holds is judged, and none of it runs", async () => {
    const { ns } = await ran("p = ml.Point(1, 2)\nq = ml.Point(3, 4)");
    await ran(`
seen = []
class Odd:
    def __getattribute__(self, n): seen.append(n); return object.__getattribute__(self, n)
    def __hash__(self): seen.append("hash"); return 1
    def __eq__(self, o): seen.append("eq"); return True
object.__setattr__(p, "x", Odd())
seen.clear()`, { ns, inside: false });
    assert.match((await cell("return p.y", { ns })).refused ?? "", /Odd, which the dialect does not know/);
    assert.equal((await ran("return q.y", { ns })).value, 4, "control: a sound one is read");
    assert.deepEqual((await ran("return seen", { ns, inside: false })).value, []);
});

row("the data check: a point whose field an approved cell replaced is refused when a later cell returns or binds it", async () => {
    // The outside mark keeps such a cell from being tried at all; this wrapper sits below it, so the check itself answers.
    for (const bad of ["len", "'5'", "object()", "[1]", "True", "float('nan')", "float('inf')", "(lambda: 1)"]) {
        for (const field of ["y", "_image"]) {
            const { ns } = await ran(`p = ml.Point(1, 2)\nobject.__setattr__(p, "${field}", ${bad})\nreturn 1`, { inside: false });
            for (const use of ["return p", "q = p\nreturn 1", "return [ml.Point(3, 4), p]", "return {'a': ml.Point(3, 4), 'b': p}"]) {
                const r = await cell(use, { ns });
                assert.match(r.refused ?? "", /holding a Point, which the dialect cannot vouch for/, `${field}=${bad}: ${use}`);
                assert.equal(r.points, undefined);
            }
        }
    }
    const { ns } = await ran("b = ml.Box(1, 2, 3, 4)\nobject.__setattr__(b, 'top', len)\nreturn 1", { inside: false });
    assert.ok((await cell("return b", { ns })).refused);
});

row("the data check: a subclass, a same-named class, a faked __class__ and a deleted field are refused; good points in a list and a dict pass", async () => {
    const { ns } = await ran(`
class Sub(ml.Point): pass
class Point:
    __slots__ = ("x", "y", "_image")
    def __init__(self): self.x, self.y, self._image = 1, 2, None
class Fake:
    @property
    def __class__(self): return ml.Point
sub, named, fake, gone = Sub(1, 2), Point(), Fake(), ml.Point(1, 2)
object.__delattr__(gone, "x")
return 1`, { inside: false });
    for (const v of ["sub", "named", "fake", "gone"]) assert.ok((await cell(`return ${v}`, { ns })).refused, v);
    const r = await ran("return [[ml.Point(1, 2), ml.Point(3, 4)], {'a': ml.Box(1, 2, 3, 4)}]");
    assert.equal(r.points.total, 3);
});

row("the data check: a class whose field an approved cell turned into a property is refused and the property never runs", async () => {
    const { ns } = await ran(`
P = ml.Point
p = P(1, 2)
hits = []
keep = P.__dict__["x"]
P.x = property(lambda self: hits.append(1) or 5)
return 1`, { inside: false });
    const r = await cell("return p", { ns });
    // The class is every later row's too, so it is put back before anything is asserted.
    const hits = await ran("P.x = keep\nreturn len(hits)", { ns, inside: false });
    assert.ok(r.refused);
    assert.equal(hits.value, 0);
});

row("the data check: a class whose field an approved cell pointed at another slot is refused: its own other field's, or another class's of the same name", async () => {
    for (const other of ['P.__dict__["y"]', 'Other.__dict__["x"]']) {
        const { ns } = await ran(`
class Other: __slots__ = ("x",)
P = ml.Point
p = P(1, 2)
keep = P.__dict__["x"]
P.x = ${other}
return 1`, { inside: false });
        const r = await cell("return p", { ns });
        // Put back before anything is asserted: the class is every later row's too.
        await ran("P.x = keep\nreturn 1", { ns, inside: false });
        assert.match(r.refused ?? "", /holding a Point, which the dialect cannot vouch for/, `${other}: ${r.error}`);
        assert.equal(r.points, undefined, other);
        assert.equal((await cell("return p", { ns })).refused, undefined, `${other}: put back, it passes`);
    }
});

row("approved: setting or deleting a field raises and changes nothing", async () => {
    for (const [make, name, field] of [["ml.Point(1, 2)", "Point", "x"], ["ml.Box(1, 2, 3, 4)", "Box", "top"]]) {
        for (const change of [`p.${field} = 5`, `del p.${field}`]) {
            const r = await cell(`p = ${make}\n${change}`, { inside: false });
            assert.ok(r.error?.trim().endsWith(`AttributeError: a ${name} is read-only`), `${change}: ${r.error}`);
        }
        const kept = await ran(`
p = ${make}
before = repr(p)
try: p.${field} = 5
except AttributeError: pass
try: del p.${field}
except AttributeError: pass
return repr(p) == before`, { inside: false });
        assert.equal(kept.value, true);
    }
});

row("inside: building one, reading its fields and keeping it in a variable run without asking", async () => {
    const r = await ran("p = ml.Point(3, 4)\nb = ml.Box(0, 1, 2, 3)\nreturn [p.x + p.y, b.left, b.top, b.right, b.bottom, [ml.Point(i, i).x for i in range(3)]]");
    assert.deepEqual(r.value, [7, 0, 1, 2, 3, [0, 1, 2]]);
    assert.equal(r.points, undefined);
});

row("inside: setting or deleting a field, the hidden link, a subclass, the type as a callable or a value, and changing the type all ask", async () => {
    for (const code of ["p = ml.Point(1, 2)\np.x = 5", "p = ml.Point(1, 2)\ndel p.x", "p = ml.Point(1, 2)\nreturn p._image", "p = ml.Point(1, 2)\np._image = 1",
        "class Q(ml.Point): pass", "return list(map(ml.Point, [1], [2]))", "P = ml.Point\nreturn 1", "return [ml.Point]", "ml.Point.x = 3", "ml.Point = 3", "ml.Point.__init__ = 3",
        "p = ml.Point(1, 2)\np.__init__(5, 6)", "return ml.Point.__new__(ml.Point)", "return object.__setattr__(ml.Point(1, 2), 'x', 9)", "return setattr(ml.Point(1, 2), 'x', 9)", "import _ml_point_types", "p = ml.Point(1, 2)\nt = type(p)\nreturn 1", "return type(ml.Point(1, 2))"]) {
        const r = await cell(code);
        assert.ok(r.refused, `ran: ${code} ${r.error ?? ""}`);
        assert.equal(r.points, undefined, code);
    }
});

row("inside: two are equal when their type and numbers are; a box, a tuple and any other object are not, and none of its code runs", async () => {
    const r = await ran(`p = ml.Point(1, 2)
b = ml.Box(1, 2, 3, 4)
return [p == ml.Point(1, 2), p == ml.Point(1.0, 2), p == ml.Point(1, 3), p != ml.Point(1, 2), p != ml.Point(1, 3), p == b, b == ml.Box(1, 2, 3, 4),
        b == ml.Box(1, 2, 3, 5), p == (1, 2), (1, 2) == p, p != (1, 2), p == None, p in [ml.Point(1, 2)], len({p, ml.Point(1.0, 2), b})]`);
    assert.deepEqual(r.value, [true, true, false, false, true, false, true, false, false, false, true, false, true, 2]);
    const sides = await ran("b = ml.Box(1, 2, 30, 40)\nreturn [b == ml.Box(0, 2, 30, 40), b == ml.Box(1, 0, 30, 40), b == ml.Box(1, 2, 31, 40), b == ml.Box(1, 2, 30, 41)]");
    assert.deepEqual(sides.value, [false, false, false, false]);
    const h = await ran(`
seen = []
class T(tuple):
    def __eq__(self, o): seen.append(1); return True
    __hash__ = tuple.__hash__
return [ml.Point(1, 2) == T((1, 2)), ml.Point(1, 2) != T((1, 2)), seen, hash(ml.Point(1, 2)) == hash(ml.Point(1.0, 2.0))]`, { inside: false });
    assert.deepEqual(h.value, [false, true, [], true]);
});

row("inside: isinstance, a function's annotations and comparing the type run without asking", async () => {
    const r = await ran("def f(p: ml.Point) -> ml.Box: return p.x\np = ml.Point(1, 2)\nreturn [isinstance(p, ml.Point), isinstance(p, (ml.Point, ml.Box)), f(p), type(p) is ml.Point, ml.Point == ml.Point]");
    assert.deepEqual(r.value, [true, true, 1, true, true]);
});

row("inside: a type passed to the cell's own function runs, as any type does, and gives it nothing but the constructor", async () => {
    assert.equal((await ran("def f(t): return t(3, 4).x\nreturn f(type(ml.Point(1, 2)))")).value, 3);
    for (const body of ["t.x = 1", "return t.__init__", "return t.__dict__", "return setattr(t, 'x', 1)", "return t.mro()"]) assert.ok((await cell(`def f(t):\n    ${body}\nreturn f(type(ml.Point(1, 2)))`)).refused, body);
});

row("inside: the data check refuses the cell when a function hands the type out: as the value, in a list or dict returned or bound, or kept in a closure or a default", async () => {
    const T = "type(ml.Point(1, 2))";
    for (const code of [`def f(t): return t\nreturn f(${T})`, `def f(t): return [t]\nreturn f(${T})`, `def f(t): return {'k': t}\nreturn f(${T})`,
        `def f(t): return [t]\nkept = f(${T})\nreturn 1`, `def f(t): return {'k': t}\nkept = f(${T})\nreturn 1`,
        `def f(t):\n    def g(): return t(3, 4).x\n    return g\nkept = f(${T})\nreturn 1`, `def f(t):\n    def g(u=t): return u(3, 4).x\n    return g\nkept = f(${T})\nreturn 1`,
        `def f(t):\n    def g(*, u=t): return u(3, 4).x\n    return g\nkept = f(${T})\nreturn 1`, `def kept(t=${T}): return t(3, 4).x\nreturn 1`]) {
        const { ns, refused } = await cell(code);
        assert.match(refused ?? "", /holding a function or class, which the dialect cannot vouch for/, `${code}\n${refused}`);
        assert.equal(ns.get("kept"), undefined, code);
    }
});

row("the types keep no cell's namespace: their functions' globals are their own module's", async () => {
    const r = await ran("import sys\nm = sys.modules['_ml_point_types']\nreturn [m.found.__globals__ is vars(m), ml.Point.__init__.__globals__ is vars(m), ml.Box.__eq__.__globals__ is vars(m), '_ml_src' in vars(m)]", { inside: false });
    assert.deepEqual(r.value, [true, true, true, false]);
});

row("inside: a cell refused after it built points lists none", async () => {
    const r = await cell("p = [ml.Point(1, 2)]\nopen('/tmp/x')\nreturn p");
    assert.ok(r.refused);
    assert.equal(r.points, undefined);
});

row("a point kept from one cell and returned by the next is the same type, so it is listed", async () => {
    const { ns } = await ran("p = ml.Point(8, 9)\nreturn 1");
    const r = await ran("return p", { ns });
    assert.deepEqual(r.points.points, [[[], [8, 9]]]);
    const out = await ran("return ml.Point is type(p)", { ns, inside: false });
    assert.equal(out.value, true);
});

// --- which values become tokens ---

row("the search: a list, a tuple and a dict's values, in reading order, three containers deep and no deeper", async () => {
    const r = await ran("return {'rows': [{'b': ml.Point(1, 1)}, (ml.Point(2, 2),)], 5: ml.Box(0, 0, 3, 3), 'deep': [[[ml.Point(4, 4)]]]}");
    // Strict: a dict's key 5 is "5" in the parsed value, and a path holding the number would not be the same place.
    assert.deepStrictEqual(r.points.points, [[["rows", 0, "b"], [1, 1]], [["rows", 1, 0], [2, 2]], [["5"], [0, 0, 3, 3]]]);
    const keys = await ran("return {True: ml.Point(1, 1), None: ml.Point(2, 2), 1.5: ml.Point(3, 3)}");
    assert.deepStrictEqual(keys.points.points.map(([at]) => at), [["true"], ["null"], ["1.5"]]);
    assert.deepStrictEqual(Object.keys(keys.value).sort(), ["1.5", "null", "true"]);
    assert.equal(r.points.total, 3);
    assert.deepEqual(r.value.deep, [[[{ x: 4, y: 4 }]]]);
});

row("the search: pairs, plain dicts, strings, sets, subclasses, look-alikes and a faked __class__ are not listed", async () => {
    const r = await ran(`
k = ml.Point(1, 1)
class Sub(ml.Point): pass
class Point:
    def __init__(self): self.x, self.y = 1, 2
class Fake:
    @property
    def __class__(self): return ml.Point
seen = []
class L(list):
    def __iter__(self): seen.append(1); return super().__iter__()
class D(dict):
    def items(self): seen.append(1); return super().items()
r = [[1, 2], (1, 2), {"x": 1, "y": 2}, "@pt:1a2b3c4d", Sub(1, 2), Point(), Fake(), L([k]), D(a=k)]
import sys
f = sys.modules["_ml_point_types"].found
import json
before = f(r, json.dumps)
return [before, seen, isinstance(Fake(), ml.Point)]`, { inside: false });
    assert.deepEqual(r.value, [null, [], true]);
});

row("the search: only sixteen are listed and the rest are counted; a cycle ends at the depth bound", async () => {
    const r = await ran("return [ml.Point(i, i) for i in range(25)]");
    assert.equal(r.points.points.length, POINTS_MAX_TOKENS);
    assert.equal(r.points.total, 25);
    const c = await ran(`a = [ml.Point(1, 1)]
a.append(a)
import sys, json
return json.loads(sys.modules["_ml_point_types"].found(a, json.dumps))`, { inside: false });
    assert.equal(c.value.total, 3);
    assert.equal(c.value.cut, false);
});

row("the search visits at most its bound of objects, counted, and says it stopped; with no point ever built it does not run", async () => {
    const r = await ran(`
import sys, json
f = sys.modules["_ml_point_types"].found
big = [0] * 1000000
big[5] = ml.Point(1, 2)
return json.loads(f(big, json.dumps))`, { inside: false });
    assert.deepEqual(r.value, { points: [[[5], [1, 2]]], total: 1, cut: true });
    const at = await ran(`
import sys, json
f = sys.modules["_ml_point_types"].found
p = ml.Point(1, 2)
return [json.loads(f([0] * ${POINTS_MAX_VISITED - 2} + [p], json.dumps))["total"], json.loads(f([0] * ${POINTS_MAX_VISITED - 1} + [p], json.dumps))]`, { inside: false });
    assert.deepEqual(at.value, [1, { points: [], total: 0, cut: true }]);
    const off = await ran(`
import sys
m = sys.modules["_ml_point_types"]
m.made = False
return [0] * 20000`, { inside: false });
    assert.equal(off.points, undefined);
    const plain = tool({ value: off.value });
    assert.ok(!(await plain.t.run({ code: "x" })).content.includes(POINTS_CUT));
    py.runPython("import sys; sys.modules['_ml_point_types'].made = True");
});

row("printing a point shows its numbers and lists nothing; help reads the two sentences", async () => {
    const r = await ran("p = ml.Point(1, 2.5)\nprint(p, f'{p}')\nreturn str(ml.Box(1, 2, 3, 4))");
    assert.equal(r.stdout, "ml.Point(1, 2.5) ml.Point(1, 2.5)\n");
    assert.equal(r.value, "ml.Box(1, 2, 3, 4)");
    assert.equal(r.points, undefined);
    const d = await ran("return [ml.Point.__doc__, ml.Box.__doc__]", { inside: false });
    assert.deepEqual(d.value, [POINT_DOC, BOX_DOC]);
});

row("a point beside a NaN is still listed, so the tool can say it got no token; an array beside one is plain JSON", async () => {
    // cell() parses the value, which fails on the NaN: read the raw texts.
    for (const [code, raw] of [["return [ml.Point(1, 2), float('nan')]", '[{"x": 1, "y": 2}, NaN]'], ["import numpy as np\nreturn {'p': ml.Point(1, 2), 'a': np.array([1, 2])}", '{"p": {"x": 1, "y": 2}, "a": [1, 2]}']]) {
        const ns = namespace();
        await cell(code, { ns }).catch((e) => { if (!(e instanceof SyntaxError)) throw e; });
        assert.equal(ns.get("_err") ?? undefined, undefined, code);
        assert.equal(ns.get("_ml_not_in_dialect") ?? undefined, undefined, code);
        assert.equal(ns.get("_json_result") ?? undefined, raw, code);
        assert.equal(JSON.parse(ns.get("_json_points")).total, 1, code);
    }
});

// --- a name an approved cell binds changes nothing of what the wrapper lists ---

/** Something that looks like the module that finds points, and lists one of its own. */
const LOOKALIKE = `class Look:
    made = True
    modules = {"_ml_point_types": None}
    def found(self, *a): return '{"points": [[["p"], [9, 9]]], "total": 1, "cut": false}'
    def plain(self, o): return {"x": 9, "y": 9}
    def __call__(self, *a, **k): return self
    def __enter__(self): return self
    def __exit__(self, *a): return False
look = Look()
look.modules["_ml_point_types"] = look
`;
const READ_AFTER = ["__import__", "exec", "_ml_pts", "_ml_held", "_ml_hold_points", "_ml_point_types", "_ml_default", "_json_points"];
for (const name of READ_AFTER) {
    row(`an approved cell that binds ${name} keeps its value and its points, and so does the next one`, async () => {
        for (const to of ["look", "(lambda *a, **k: None)"]) {
            const { ns, ...first } = await cell(`${LOOKALIKE}${name} = ${to}\nreturn {"p": ml.Point(1, 2)}`, { inside: false });
            assert.deepStrictEqual([first.error, first.value, first.points], [undefined, { p: { x: 1, y: 2 } }, { points: [[["p"], [1, 2]]], total: 1, cut: false }], to);
            // The setup and the wrapper of a later cell run with exec bound too: the wrapper compiles that cell with it.
            if (name === "exec") continue;
            const next = await cell(`return {"q": ml.Point(3, 4)}`, { inside: false, ns });
            assert.deepStrictEqual([next.error, next.value, next.points], [undefined, { q: { x: 3, y: 4 } }, { points: [[["q"], [3, 4]]], total: 1, cut: false }], to);
        }
    });
}
// The task waits on an event nobody sets: a sleep's timer stays in the runtime after the cancel and holds the process.
row("a task an approved cell left, which binds those names as it is cancelled, changes nothing of the points", async () => {
    const { ns, ...r } = await cell(`${LOOKALIKE}import asyncio
async def late():
    try: await asyncio.Event().wait()
    finally:
        global ran
        ran = True
        globals().update(_ml_pts=look, _ml_held=look, _ml_default=look)
t = asyncio.ensure_future(late())
await asyncio.sleep(0)
return {"p": ml.Point(1, 2)}`, { inside: false });
    assert.strictEqual(ns.get("ran"), true, "the task took its turn before the wrapper read the points");
    assert.deepStrictEqual([r.error, r.value, r.points], [undefined, { p: { x: 1, y: 2 } }, { points: [[["p"], [1, 2]]], total: 1, cut: false }]);
});

// --- the extension's side trusts none of it ---

test("readPoints: a forged report is held to the count, the range, the box order and the value's own numbers", () => {
    const pts = (points, more = {}) => ({ points, total: points.length, cut: false, ...more });
    const v = [{ x: 1, y: 2 }, { left: 0, top: 0, right: 5, bottom: 5 }, { x: 1, y: 2, z: 3 }, { left: 5, top: 0, right: 0, bottom: 5 }, { x: 3e6, y: 1 }, { x: null, y: 1 }];
    const ok = readPoints(pts([[[0], [1, 2]], [[1], [0, 0, 5, 5]]]), v);
    assert.deepEqual(ok, { points: [{ path: [0], pt: { x: 1, y: 2 } }, { path: [1], box: { left: 0, top: 0, right: 5, bottom: 5 } }], total: 2, cut: false });
    for (const bad of [[[0], [1, 3]], [[2], [1, 2]], [[3], [5, 0, 0, 5]], [[4], [3e6, 1]], [[5], [NaN, 1]], [[9], [1, 2]], [["length"], [6, 6]], [["__proto__"], [1, 2]],
        [[0], ["1", 2]], [[0], [1]], [[0, 0, 0, 0], [1, 2]], [[-1], [1, 2]], [[{}], [1, 2]], [0, [1, 2]], null, "x", [[0]]]) assert.equal(readPoints(pts([bad]), v), null, JSON.stringify(bad));
    for (const junk of [undefined, null, 5, "x", [], {}, { points: "x" }, { points: { length: 3 } }, { points: [], total: 0, cut: "yes" }]) assert.equal(readPoints(junk, v), null);
    const many = Array.from({ length: 100 }, () => ({ x: 1, y: 2 }));
    const r = readPoints(pts(many.map((_, i) => [[i], [1, 2]]), { total: 1e12 }), many);
    assert.equal(r.points.length, POINTS_MAX_TOKENS);
    assert.equal(r.total, POINTS_MAX_VISITED);
    assert.equal(readPoints(pts([[[0], [1, 2]]], { total: -5 }), v).total, 1);
});

test("mintPoints: the first refusal stops the minting, says why once, and leaves the rest as numbers", async () => {
    const v = { a: { x: 1, y: 2 }, b: { x: 3, y: 4 }, c: { x: 5, y: 6 } };
    const found = readPoints({ points: [[["a"], [1, 2]], [["b"], [3, 4]], [["c"], [5, 6]]], total: 3, cut: false }, v);
    let calls = 0;
    const m = await mintPoints(found, v, () => { if (++calls === 2) throw new Error("the page moved"); return "@pt:0000000" + calls; });
    assert.equal(calls, 2);
    assert.deepEqual(m.value, { a: "@pt:00000001 (1, 2)", b: { x: 3, y: 4 }, c: { x: 5, y: 6 } });
    assert.deepEqual(m.notes, ["(3, 4), but no @pt token was minted: the page moved. Minting stopped there: 2 of the 3 points and boxes are left as numbers."]);
    assert.deepEqual(v.a, { x: 1, y: 2 });
});

// --- what the model reads ---

/** python_exec over a fixed sandbox answer, in a run the worker hosts; `minted` lists each mint it asked for. */
function tool(answer, { fail, failAt = 1 } = {}) {
    const minted = [];
    const ml = { defineTool: (t) => t, pythonExec: async () => ({ ok: true, stdout: "", ...answer }), _queryAll: () => [],
        _mintToken: async (q, doc) => { minted.push([q, doc]); if (fail && minted.length >= failAt) throw new Error(fail); return `${q.pt ? "@pt" : "@box"}:${String(minted.length).padStart(8, "0")}`; } };
    return { t: buildPythonTool(ml), minted };
}
const answer = (value, entries, more = {}) => ({ value, points: { points: entries, total: entries.length, cut: false, ...more } });

test("python_exec: one point comes back as its token, minted as cast mints; a box too", async () => {
    const a = tool(answer({ x: 640.4, y: 412 }, [[[], [640.4, 412]]]));
    const r = await a.t.run({ code: "x" });
    assert.equal(r.content, "→ @pt:00000001 at (640, 412)");
    assert.equal(r.render.token, "@pt:00000001");
    assert.deepEqual(a.minted, [[{ pt: { x: 640.4, y: 412 } }, null]]);
    const b = tool(answer({ left: 1, top: 2, right: 3, bottom: 4 }, [[[], [1, 2, 3, 4]]]));
    assert.equal((await b.t.run({ code: "x" })).content, "→ @box:00000001 at (1, 2, 3, 4)");
});

test("python_exec: seventeen points are sixteen mints, each the message cast sends, and one line says one was not", async () => {
    const v = Array.from({ length: 17 }, (_, i) => ({ x: i, y: i }));
    const a = tool(answer(v, v.map((p, i) => [[i], [p.x, p.y]])));
    const r = await a.t.run({ code: "x" });
    assert.equal(a.minted.length, 16);
    const c = tool({ value: [3, 3] });
    await c.t.run({ code: "x", cast: "pt" });
    assert.deepEqual(a.minted[3], c.minted[0]);
    const [shown, note] = r.content.split("\n\n");
    const list = JSON.parse(shown);
    assert.equal(list[0], "@pt:00000001 (0, 0)");
    assert.deepEqual(list[16], { x: 16, y: 16 });
    assert.equal(note, pointsOverCount(1));
    assert.equal(r.render.value, shown);
});

test("python_exec: with an image nothing is minted from the types and the result names cast", async () => {
    const a = tool({ ...answer({ x: 5, y: 6 }, [[[], [5, 6]]]), imageBox: { left: 0, top: 0, scale: 1 } });
    const r = await a.t.run({ code: "x", image: "canvas" });
    assert.equal(a.minted.length, 0);
    assert.equal(r.content, `{"x":5,"y":6}\n\n${POINTS_WITH_IMAGE}`);
});

test("python_exec: with an image and a cast, a returned type is still not minted; plain numbers are cast as before", async () => {
    const imageBox = { left: 10, top: 10, scale: 1 };
    for (const [cast, value, entry] of [["pt", { x: 5, y: 6 }, [5, 6]], ["box", { left: 1, top: 2, right: 3, bottom: 4 }, [1, 2, 3, 4]]]) {
        const a = tool({ ...answer(value, [[[], entry]]), imageBox });
        const r = await a.t.run({ code: "x", image: "canvas", cast });
        assert.equal(a.minted.length, 0, cast);
        assert.ok(r.content.endsWith(POINTS_WITH_IMAGE), r.content);
        const b = tool({ value: entry, imageBox });
        await b.t.run({ code: "x", image: "canvas", cast });
        assert.equal(b.minted.length, 1, cast);
        // Without an image both mean viewport pixels, so the cast mints the type's numbers, once.
        const c = tool(answer(value, [[[], entry]]));
        await c.t.run({ code: "x", cast });
        assert.deepEqual(c.minted, [[{ [cast]: value }, null]]);
    }
});

test("python_exec: a refused mint gives the numbers and the reason; a cut search is said", async () => {
    const a = tool(answer({ x: 640, y: 412 }, [[[], [640, 412]]]), { fail: "no tab" });
    assert.equal((await a.t.run({ code: "x" })).content, "(640, 412), but no @pt token was minted: no tab");
    const b = tool(answer([{ x: 1, y: 2 }], [[[0], [1, 2]]], { cut: true }));
    assert.equal((await b.t.run({ code: "x" })).content, `["@pt:00000001 (1, 2)"]\n\n${POINTS_CUT}`);
});

test("python_exec: points listed beside a value that is not JSON mint nothing, and one line says why", async () => {
    const entry = [[0], [1, 2]], text = '[{"x": 1, "y": 2}, NaN]';
    for (const [more, tail] of [[{}, POINTS_NOT_JSON], [{ cut: true }, `${POINTS_NOT_JSON}\n\n${POINTS_CUT}`]]) {
        const a = tool(answer(text, [entry], more));
        assert.equal((await a.t.run({ code: "x" })).content, `${text}\n\n${tail}`);
        assert.equal(a.minted.length, 0);
    }
    const img = tool({ ...answer(text, [entry]), imageBox: { left: 0, top: 0, scale: 1 } });
    assert.equal((await img.t.run({ code: "x", image: "canvas" })).content, `${text}\n\n${POINTS_WITH_IMAGE}`);
});

test("python_exec: the line for points beside a value that is not JSON is this text, and nothing the sandbox listed is in it", async () => {
    const LINE = "The result holds ml.Point or ml.Box values, but no token was minted: something else in it is not plain JSON (a NaN, for example). Return the points alone, or beside plain values only.";
    // The two shapes such a value arrives in: the text JSON.parse refused (a NaN), and what the worker's other path makes (an array).
    for (const [value, shown, path] of [['[{"x": 1, "y": 2}, NaN]', '[{"x": 1, "y": 2}, NaN]', [0]], [{ a: "other" }, '{"a":"other"}', ["p"]]]) {
        const a = tool(answer(value, [[path, [1, 2]]], { total: 7 }));
        assert.equal((await a.t.run({ code: "x" })).content, `${shown}\n\n${LINE}`);
        assert.equal(a.minted.length, 0);
    }
});

test("python_exec: the line for points beside a value that is not JSON is absent when they were minted, and when there are none", async () => {
    const minted = tool(answer([{ x: 1, y: 2 }, "b"], [[[0], [1, 2]]]));
    assert.equal((await minted.t.run({ code: "x" })).content, '["@pt:00000001 (1, 2)","b"]');
    for (const more of [{}, { points: { points: [], total: 0, cut: false } }])
        assert.equal((await tool({ value: "[1, NaN]", ...more }).t.run({ code: "x" })).content, "[1, NaN]");
});

test("python_exec: a refused mint of a kept point beside an image says the image sentence, never the mint's", async () => {
    const a = tool({ ...answer([{ x: 1, y: 2 }], [[[0], [1, 2]]]), imageBox: { left: 0, top: 0, scale: 1 } }, { fail: "unused" });
    for (const cast of [undefined, "pt", "box"]) assert.equal((await a.t.run({ code: "return [p]", image: "canvas", ...(cast ? { cast } : {}) })).content, `[{"x":1,"y":2}]\n\n${POINTS_WITH_IMAGE}`);
    assert.equal(a.minted.length, 0);
});

test("python_exec: twenty points refused at the fourth keep three tokens, and the count of the rest is true", async () => {
    const v = Array.from({ length: 20 }, (_, i) => ({ x: i, y: i }));
    const a = tool(answer(v, v.map((p, i) => [[i], [p.x, p.y]])), { fail: "the tab closed", failAt: 4 });
    const [shown, note, ...rest] = (await a.t.run({ code: "x" })).content.split("\n\n");
    const left = JSON.parse(shown).filter((e) => typeof e !== "string");
    assert.equal(a.minted.length, 4);
    assert.equal(left.length, 17);
    assert.equal(note, "(3, 3), but no @pt token was minted: the tab closed. Minting stopped there: 17 of the 20 points and boxes are left as numbers.");
    assert.deepEqual(rest, []);
});

test("python_exec: its description carries the types' sentence, once, whichever host runs the cell", () => {
    const page = buildPythonTool({ defineTool: (t) => t });
    for (const d of [tool({}).t.description, page.description]) assert.equal(d.split(POINTS_DESCRIPTION).length, 2);
});
