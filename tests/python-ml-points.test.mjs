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
import { buildPythonTool } from "../src/python/python-tool.ts";
import { readPoints, mintPoints, POINTS_MAX_TOKENS, POINTS_MAX_VISITED, POINTS_DESCRIPTION, POINTS_CUT, POINTS_WITH_IMAGE, POINT_TYPE_ERROR, BOX_TYPE_ERROR, BOX_ORDER_ERROR, POINT_DOC, BOX_DOC, pointsOverCount } from "../src/python/ml-points.ts";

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
    await py.loadPackage(["numpy", "pandas", "pillow"]);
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

row("ml.Point and ml.Box: anything but finite in-range numbers raises the one sentence, and calls no method of the argument", async () => {
    for (const bad of ["True", "'5'", "None", "float('nan')", "float('inf')", "2e6", "10**400", "[1]", "1j"]) {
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

// --- inside the read-only dialect ---

row("inside: building one, reading its fields and keeping it in a variable run without asking", async () => {
    const r = await ran("p = ml.Point(3, 4)\nb = ml.Box(0, 1, 2, 3)\nreturn [p.x + p.y, b.left, b.top, b.right, b.bottom, [ml.Point(i, i).x for i in range(3)]]");
    assert.deepEqual(r.value, [7, 0, 1, 2, 3, [0, 1, 2]]);
    assert.equal(r.points, undefined);
});

row("inside: setting or deleting a field, the hidden link, a subclass, the type as a callable or a value, and changing the type all ask", async () => {
    for (const code of ["p = ml.Point(1, 2)\np.x = 5", "p = ml.Point(1, 2)\ndel p.x", "p = ml.Point(1, 2)\nreturn p._image", "p = ml.Point(1, 2)\np._image = 1",
        "class Q(ml.Point): pass", "return list(map(ml.Point, [1], [2]))", "P = ml.Point\nreturn 1", "return [ml.Point]", "ml.Point.x = 3", "ml.Point = 3", "ml.Point.__init__ = 3",
        "p = ml.Point(1, 2)\np.__init__(5, 6)", "return ml.Point.__new__(ml.Point)", "return object.__setattr__(ml.Point(1, 2), 'x', 9)", "return setattr(ml.Point(1, 2), 'x', 9)", "import _ml_point_types"]) {
        const r = await cell(code);
        assert.ok(r.refused, `ran: ${code} ${r.error ?? ""}`);
        assert.equal(r.points, undefined, code);
    }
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
    assert.deepEqual(r.points.points, [[["rows", 0, "b"], [1, 1]], [["rows", 1, 0], [2, 2]], [["5"], [0, 0, 3, 3]]]);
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

// --- the extension's side trusts none of it ---

test("readPoints: a forged report is held to the count, the range, the box order and the value's own numbers", () => {
    const pts = (points, more = {}) => ({ points, total: points.length, cut: false, ...more });
    const v = [{ x: 1, y: 2 }, { left: 0, top: 0, right: 5, bottom: 5 }, { x: 1, y: 2, z: 3 }, { left: 5, top: 0, right: 0, bottom: 5 }, { x: 3e6, y: 1 }, { x: null, y: 1 }];
    const ok = readPoints(pts([[[0], [1, 2]], [[1], [0, 0, 5, 5]]]), v);
    assert.deepEqual(ok, { points: [{ path: [0], pt: { x: 1, y: 2 } }, { path: [1], box: { left: 0, top: 0, right: 5, bottom: 5 } }], total: 2, cut: false });
    for (const bad of [[[0], [1, 3]], [[2], [1, 2]], [[3], [5, 0, 0, 5]], [[4], [3e6, 1]], [[5], [NaN, 1]], [[9], [1, 2]], [["length"], [6, 6]], [["__proto__"], [1, 2]],
        [[0], ["1", 2]], [[0], [1]], [[0, 0, 0, 0], [1, 2]], [[-1], [1, 2]], [[{}], [1, 2]], [0, [1, 2]], null, "x", [[0]]]) assert.equal(readPoints(pts([bad]), v), null, JSON.stringify(bad));
    for (const junk of [undefined, null, 5, "x", [], {}, { points: "x" }, { points: { length: 3 } }]) assert.equal(readPoints(junk, v), null);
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
    assert.deepEqual(m.notes, ["(3, 4), but no @pt token was minted: the page moved"]);
    assert.deepEqual(v.a, { x: 1, y: 2 });
});

// --- what the model reads ---

/** python_exec over a fixed sandbox answer, in a run the worker hosts; `minted` lists each mint it asked for. */
function tool(answer, { fail } = {}) {
    const minted = [];
    const ml = { defineTool: (t) => t, pythonExec: async () => ({ ok: true, stdout: "", ...answer }), _queryAll: () => [],
        _mintToken: async (q, doc) => { minted.push([q, doc]); if (fail) throw new Error(fail); return `${q.pt ? "@pt" : "@box"}:${String(minted.length).padStart(8, "0")}`; } };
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

test("python_exec: a refused mint gives the numbers and the reason; a cut search is said", async () => {
    const a = tool(answer({ x: 640, y: 412 }, [[[], [640, 412]]]), { fail: "no tab" });
    assert.equal((await a.t.run({ code: "x" })).content, "(640, 412), but no @pt token was minted: no tab");
    const b = tool(answer([{ x: 1, y: 2 }], [[[0], [1, 2]]], { cut: true }));
    assert.equal((await b.t.run({ code: "x" })).content, `["@pt:00000001 (1, 2)"]\n\n${POINTS_CUT}`);
});

test("python_exec: its description carries the types' sentence, once, whichever host runs the cell", () => {
    const page = buildPythonTool({ defineTool: (t) => t });
    for (const d of [tool({}).t.description, page.description]) assert.equal(d.split(POINTS_DESCRIPTION).length, 2);
});
