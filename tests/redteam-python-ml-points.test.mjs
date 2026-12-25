// redteam-python-ml-points.test.mjs — the red team's pass on Python's `ml.Point` and `ml.Box` (#2790): what a cell inside the
// read-only dialect must NOT get from them, which approved-cell changes must not widen what a later inside cell may return,
// what the extension's side trusts of the sandbox's report, and what the tool says beside a value that is not plain JSON.
//
// The types (src/python/ml-points.ts), the dialect's point check (src/python/python-dialect-run.ts), the worker's report
// (src/python/python-worker.ts) and the tool's formatter (src/python/python-tool.ts); docs/spec/ML_PYTHON.md, "ml.Point and ml.Box".
//
// Rows run on the real restricted-mode fork core, inside the read-only dialect unless stated; they self-skip without it.
// `POINTS_NOT_JSON` and `pointsLost` are NOT imported: they are added by 6dbbaa30 and this file must still load at the parent
// df43533e, where the "N" rows go red instead of the whole file failing to load.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { wrapUserSetup, wrapUserScript, injectInputs } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.js";
import { buildPythonTool } from "../src/python/python-tool.ts";
import { readPoints, mintPoints, pointsLeft, POINTS_MAX_TOKENS, POINTS_MAX_DEPTH, POINTS_MAX_VISITED, POINTS_MAX_COORD, POINTS_DESCRIPTION, POINTS_CUT, POINTS_WITH_IMAGE, POINT_TYPE_ERROR, BOX_TYPE_ERROR, BOX_ORDER_ERROR, POINT_RANGE_ERROR, BOX_RANGE_ERROR, POINT_DOC, BOX_DOC, pointsOverCount } from "../src/python/ml-points.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
/** The sentence 6dbbaa30 adds beside a value JSON cannot carry, copied because the export is absent at the parent. */
const NOT_JSON = "The result holds ml.Point or ml.Box values, but no token was minted: something else in it is not plain JSON (a NaN or a numpy array, for example). Return the points alone, or beside plain values only.";

let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";
let forkPresent = false;
let rowsRan = 0;
let rowsSkipped = 0;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    forkPresent = true;
    await py.loadPackage(["numpy", "pandas", "pillow"]);
    assert.equal(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

after(() => {
    if (forkPresent && rowsRan === 0) assert.fail("the restricted-mode fork is present but no row ran");
    console.log(`# redteam-python-ml-points: ${rowsRan} fork row(s) ran, ${rowsSkipped} skipped`);
});

const namespace = () => py.globals.get("dict")();

/** One cell, as python-worker.ts runs it; parse failures keep both the raw text and undefined. */
async function cell(code, { inside = true, ns = namespace() } = {}) {
    injectInputs(ns, null, undefined);
    ns.set("_ml_send", py.runPython("async def _s(raw): raise RuntimeError('no wire in this test')\n_s"));
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", inside ? { nodes: NODES } : null), { globals: ns });
    const text = (k) => { const v = ns.get(k); return v == null ? undefined : String(v); };
    const parse = (k) => { const t = text(k); if (t === undefined) return { raw: undefined, val: undefined }; try { return { raw: t, val: JSON.parse(t) }; } catch { return { raw: t, val: undefined }; } };
    const vr = parse("_json_result"), pr = parse("_json_points");
    return { ns, refused: inside ? text("_ml_not_in_dialect") : undefined, error: text("_err"), stdout: text("_stdout"),
        value: vr.val, rawValue: vr.raw, points: pr.val, rawPoints: pr.raw };
}
/** A cell that must run unasked and without an error. */
async function ran(code, opts) {
    const r = await cell(code, opts);
    assert.equal(r.refused, undefined, `asks: ${r.refused}`);
    assert.equal(r.error, undefined, r.error);
    return r;
}
const row = (name, fn) => test(name, async (t) => {
    if (skip) { rowsSkipped++; return t.skip(skip); }
    rowsRan++;
    await fn(t);
});
/** python_exec over a fixed sandbox answer; `minted` lists each mint it asked for. */
function tool(answer, { fail, failAt = 1 } = {}) {
    const minted = [];
    const ml = { defineTool: (t) => t, pythonExec: async () => ({ ok: true, stdout: "", ...answer }), _queryAll: () => [],
        _mintToken: async (q, doc) => { minted.push([q, doc]); if (fail && minted.length >= failAt) throw new Error(fail); return `${q.pt ? "@pt" : "@box"}:${String(minted.length).padStart(8, "0")}`; } };
    return { t: buildPythonTool(ml), minted };
}
const answer = (value, entries, more = {}) => ({ value, points: { points: entries, total: entries.length, cut: false, ...more } });

// --- A1: a point's fields are exact types, in both constructors ---

row("A1: numpy's exact real scalars are taken for every coordinate of Point and Box", async () => {
    const cases = [["np.float64(1.5)", 1.5], ["np.float32(2.5)", 2.5], ["np.float16(1.0)", 1], ["np.int8(1)", 1], ["np.int16(2)", 2],
        ["np.int32(3)", 3], ["np.int64(4)", 4], ["np.uint8(5)", 5], ["np.uint32(6)", 6], ["np.uint64(7)", 7]];
    for (const [expr, n] of cases) {
        const r = await ran(`import numpy as np\nreturn [ml.Point(${expr}, 2), ml.Box(0, 0, ${expr}, 5)]`, { inside: false });
        assert.deepEqual(r.points, { points: [[[0], [n, 2]], [[1], [0, 0, n, 5]]], total: 2, cut: false }, expr);
    }
});

row("A1: every other value, hooked scalar subclasses and a faked __class__ included, raises the one TypeError and calls no hook", async () => {
    const r = await ran(`
import numpy as np
seen = []
def hook(n):
    def f(self, *a): seen.append(n); return NotImplemented
    return f
H = {n: hook(n) for n in ("__float__", "__int__", "__index__", "__le__", "__ge__", "__lt__", "__gt__", "__eq__", "__bool__", "__abs__", "item")}
class I(int): pass
class F(float): pass
for base in (I, F):
    for n, fn in H.items(): setattr(base, n, fn)
class FakeInt:
    @property
    def __class__(self): seen.append("fake.class"); return int
    def __float__(self): seen.append("fake.float"); return 1.0
    def __int__(self): seen.append("fake.int"); return 1
bad = [np.bool_(True), np.complex128(1 + 0j), np.str_("5"), np.datetime64("2020-01-01"), np.timedelta64(1, "D"), np.longdouble(1), np.bytes_(b"1"), np.array(1.5), True, "5", None, I(5), F(5.5), FakeInt()]
pt, bx = ${JSON.stringify(POINT_TYPE_ERROR)}, ${JSON.stringify(BOX_TYPE_ERROR)}
out = []
for v in bad:
    try: ml.Point(v, 1); out.append("built pt")
    except TypeError as e: out.append(str(e) == pt)
    try: ml.Box(0, 0, v, 5); out.append("built box")
    except TypeError as e: out.append(str(e) == bx)
bad.clear()
v = None
return [out, seen]`, { inside: false });
    assert.deepEqual(r.value[0], Array(28).fill(true));
    assert.deepEqual(r.value[1], []);
});

row("A1: _image holds None or nothing; any other value makes the point or box refused when a later cell returns or binds it", async () => {
    const none = await ran('p = ml.Point(1, 2)\nobject.__setattr__(p, "_image", None)\nreturn p', { inside: false });
    assert.deepEqual(none.points, { points: [[[], [1, 2]]], total: 1, cut: false });
    for (const bad of ["1", "1.5", "True", "float('nan')", "float('inf')", "np.float64(1)", "np.int32(1)", "np.bool_(True)", "np.array(1.0)", "np.longdouble(1)", "len"]) {
        const { ns } = await ran(`import numpy as np\np = ml.Point(1, 2)\nobject.__setattr__(p, "_image", ${bad})\nreturn 1`, { inside: false });
        for (const use of ["return p", "return [p]", "q = p\nreturn 1"]) {
            const r = await cell(use, { ns });
            assert.match(r.refused ?? "", /holding a Point, which the dialect cannot vouch for/, `${bad} / ${use}: ${r.error ?? ""}`);
            assert.equal(r.points, undefined, bad);
        }
    }
    const { ns } = await ran("b = ml.Box(1, 2, 3, 4)\nobject.__setattr__(b, '_image', 1)\nreturn 1", { inside: false });
    assert.match((await cell("return b", { ns })).refused ?? "", /holding a Box, which the dialect cannot vouch for/);
    assert.equal((await cell("return b", { ns })).points, undefined);
});

// --- A2: an approved cell's changes to a class slot are refused, and nothing of the changed descriptor runs ---

row("A2: replacing Point.x or Box.top with a recording descriptor refuses every later use and the descriptor never runs", async () => {
    for (const [cls, slot, make] of [["Point", "x", "ml.Point(1, 2)"], ["Box", "top", "ml.Box(1, 2, 30, 40)"]]) {
        const ns = namespace();
        await ran(`P = ml.${cls}
keep = P.__dict__["${slot}"]
seen = []
class Desc:
    def __get__(self, o, k=None): seen.append("get"); return 5
    def __set__(self, o, v): seen.append("set")
    def __delete__(self, o): seen.append("delete")
p = ${make}
P.${slot} = Desc()
return 1`, { ns, inside: false });
        try {
            for (const use of ["return p", "return [p]", "q = p\nreturn 1", `return p.${slot}`]) {
                const r = await cell(use, { ns });
                assert.ok(r.refused, `${cls}.${slot}: ${use} ran (${r.error ?? ""})`);
                assert.equal(r.points, undefined);
            }
            assert.deepEqual((await ran("return seen", { ns, inside: false })).value, [], `${cls}.${slot}: the descriptor ran`);
        } finally {
            assert.equal((await ran(`P.${slot} = keep\nreturn 1`, { ns, inside: false })).error, undefined);
        }
        const ok = await ran("return p", { ns, inside: false });
        assert.equal(ok.refused, undefined);
        assert.equal(ok.points.total, 1, `${cls}.${slot}: put back, it lists`);
    }
});

row("A2: deleting Point.x refuses every later use; putting the slot back lists again", async () => {
    const ns = namespace();
    await ran('P = ml.Point\nkeep = P.__dict__["x"]\np = P(1, 2)\ndel P.x\nreturn 1', { ns, inside: false });
    try {
        for (const use of ["return p", "return [p]", "q = p\nreturn 1"]) {
            const r = await cell(use, { ns });
            assert.ok(r.refused, `${use} ran (${r.error ?? ""})`);
            assert.equal(r.points, undefined);
        }
    } finally {
        assert.equal((await ran("P.x = keep\nreturn 1", { ns, inside: false })).error, undefined);
    }
    const ok = await ran("return p", { ns, inside: false });
    assert.equal(ok.refused, undefined);
    assert.equal(ok.points.total, 1);
});

row("A2: _image turned into a recording property refuses the point and the property never runs; the slot put back lists it", async () => {
    const ns = namespace();
    await ran(`P = ml.Point
p = P(1, 2)
keep = P.__dict__["_image"]
hits = []
P._image = property(lambda self: hits.append(1) or None)
return 1`, { ns, inside: false });
    try {
        const r = await cell("return p", { ns });
        assert.match(r.refused ?? "", /holding a Point, which the dialect cannot vouch for/);
        assert.equal(r.points, undefined);
        assert.deepEqual((await ran("return hits", { ns, inside: false })).value, []);
    } finally {
        assert.equal((await ran("P._image = keep\nreturn 1", { ns, inside: false })).error, undefined, "put back");
    }
    const ok = await ran("return p", { ns, inside: false });
    assert.equal(ok.refused, undefined);
    assert.equal(ok.points.total, 1);
});

// --- A3: swapping the types in _ml_point_types ---

row("A3: swapping _ml_point_types.Point or .Box makes the real type refused and a lookalike not listed; restoring works", async () => {
    const ns = namespace();
    await ran(`
import sys
m = sys.modules["_ml_point_types"]
KeepP, KeepB = m.Point, m.Box
class Look:
    __slots__ = ("x", "y", "_image")
    def __init__(self, x, y):
        object.__setattr__(self, "x", x); object.__setattr__(self, "y", y); object.__setattr__(self, "_image", None)
p, b = ml.Point(1, 2), ml.Box(1, 2, 30, 40)
l = Look(1, 2)
m.Point = Look
return 1`, { ns, inside: false });
    try {
        const rp = await cell("return p", { ns });
        assert.match(rp.refused ?? "", /holding a Point, which the dialect cannot vouch for/);
        assert.equal(rp.points, undefined);
        // A lookalike of a class the dialect did not know at setup is refused at entry, not merely left unlisted:
        // the class the module names now is not one the dialect recorded.
        const rl = await cell("return l", { ns });
        assert.match(rl.refused ?? "", /the name l, which holds a value of the class Look, which the dialect does not know/);
        assert.equal(rl.value, null, "a lookalike is not listed");
        assert.equal(rl.points, undefined);
        const rll = await cell("return [l]", { ns });
        assert.match(rll.refused ?? "", /the name l, which holds a value of the class Look, which the dialect does not know/);
        assert.equal(rll.points, undefined);
        // The Box type was not touched and still passes: the swap does not widen or break the other type.
        const okb = await cell("return b", { ns });
        assert.equal(okb.refused, undefined);
        assert.deepEqual(okb.points, { points: [[[], [1, 2, 30, 40]]], total: 1, cut: false });
        // A construction through the swapped name cannot make a real point.
        const ctor = await cell("return ml.Point(1, 2)", { ns });
        assert.ok(ctor.refused || ctor.error, "ml.Point(1, 2) constructed while swapped");
        assert.equal(ctor.points, undefined);
    } finally {
        assert.equal((await ran("m.Point = KeepP\nreturn 1", { ns, inside: false })).error, undefined);
    }
    const ok = await cell("return p", { ns });
    assert.equal(ok.refused, undefined);
    assert.deepEqual(ok.points, { points: [[[], [1, 2]]], total: 1, cut: false });
    assert.match((await cell("return l", { ns })).refused ?? "", /which holds a value of the class Look, which the dialect does not know/);

    const ns2 = namespace();
    await ran('import sys\nm = sys.modules["_ml_point_types"]\nKeepP, KeepB = m.Point, m.Box\np, b = ml.Point(1, 2), ml.Box(1, 2, 30, 40)\nm.Box = m.Point\nreturn 1', { ns: ns2, inside: false });
    try {
        assert.match((await cell("return p", { ns: ns2 })).refused ?? "", /holding a Point/);
        assert.match((await cell("return b", { ns: ns2 })).refused ?? "", /holding a Box/);
    } finally {
        assert.equal((await ran("m.Point, m.Box = KeepP, KeepB\nreturn 1", { ns: ns2, inside: false })).error, undefined);
    }
    assert.equal((await ran("return b", { ns: ns2, inside: false })).points.total, 1);
});

// --- A4: an approved cell binding a new epilogue read to a look-alike does not change what the epilogue returns or lists ---

const A4_WANT_VALUE = [{ x: 1, y: 2 }, "{7}"];
const A4_WANT_POINTS = { points: [[[0], [1, 2]]], total: 1, cut: false };
const A4_CODE = "return [ml.Point(1, 2), {7}]";
const A4_FAKE_DEFAULT = `seen = []
def _ml_default(o):
    seen.append(type(o).__name__)
    return "HIJACKED"
`;
const A4_FAKE_TYPES = `seen = []
class FakeTypes:
    _fields = {object: ("a", "b")}
    def __call__(self):
        seen.append("call")
        return self
    def __getattr__(self, k):
        seen.append("get:" + k)
        return lambda *a, **k2: None
_ml_point_types = FakeTypes()
`;
const A4_FAKE_PTS = `seen = []
class FakePts:
    def __getattr__(self, k):
        seen.append(k)
        if k == "found":
            return lambda *a, **k2: {"points": [[[], [9, 9]]], "total": 1, "cut": False}
        if k == "plain":
            return lambda *a, **k2: {"x": 9, "y": 9}
        return True
_ml_pts = FakePts()
`;

row("A4a: an approved cell binding _ml_default to a look-alike does not change what the epilogue serializes or lists", async () => {
    const ctl = await ran(A4_CODE, { ns: namespace() });
    assert.deepEqual(ctl.value, A4_WANT_VALUE, "control: a Point's dict beside a set through the default");
    assert.deepEqual(ctl.points, A4_WANT_POINTS, "control points");
    // The same approved cell binds the name, then the epilogue serializes its own result.
    const same = await ran(`${A4_FAKE_DEFAULT}return [ml.Point(1, 2), {7}]`, { inside: false });
    assert.deepEqual(same.value, A4_WANT_VALUE, "same cell: the epilogue's own default, not the cell's");
    assert.deepEqual(same.points, A4_WANT_POINTS, "same cell: points listed as the control");
    assert.equal((await ran("return len(seen)", { ns: same.ns, inside: false })).value, 0, "same cell: the look-alike never called");
    // A following inside cell in the same namespace: the epilogue defines its own default again.
    const ns = namespace();
    await ran(`${A4_FAKE_DEFAULT}return 1`, { ns, inside: false });
    const after = await ran("return [len(seen), ml.Point(1, 2), {7}]", { ns });
    assert.deepEqual(after.value, [0, { x: 1, y: 2 }, "{7}"], "next inside cell: same serialization, look-alike not called");
    assert.deepEqual(after.points, { points: [[[1], [1, 2]]], total: 1, cut: false }, "next inside cell: points listed");
});

row("A4b: an approved cell binding _ml_point_types to a look-alike does not change what the setup runs or lists", async () => {
    const ctl = await ran(A4_CODE, { ns: namespace() });
    assert.deepEqual(ctl.value, A4_WANT_VALUE, "control value");
    assert.deepEqual(ctl.points, A4_WANT_POINTS, "control points");
    // A following inside cell in a namespace whose approved cell bound the name: setup defines it again.
    const ns = namespace();
    await ran(`${A4_FAKE_TYPES}return 1`, { ns, inside: false });
    const after = await ran("return [len(seen), ml.Point(1, 2), {7}]", { ns });
    assert.deepEqual(after.value, [0, { x: 1, y: 2 }, "{7}"], "next inside cell: same value, look-alike never touched");
    assert.deepEqual(after.points, { points: [[[1], [1, 2]]], total: 1, cut: false }, "next inside cell: points listed");
    // The same approved cell binds it after setup ran, and its result is still the control's.
    const same = await ran(`${A4_FAKE_TYPES}return [ml.Point(1, 2), {7}]`, { inside: false });
    assert.deepEqual(same.value, A4_WANT_VALUE, "same cell: value through the real types");
    assert.deepEqual(same.points, A4_WANT_POINTS, "same cell: points listed");
    assert.equal((await ran("return len(seen)", { ns: same.ns, inside: false })).value, 0, "same cell: the look-alike never touched");
});

row("A4c: an approved cell binding _ml_pts to a look-alike does not change what the epilogue returns or lists", async () => {
    const ctl = await ran(A4_CODE, { ns: namespace() });
    assert.deepEqual(ctl.value, A4_WANT_VALUE, "control value");
    assert.deepEqual(ctl.points, A4_WANT_POINTS, "control points");
    // The same approved cell binds the name, then the epilogue serializes its own result.
    const same = await ran(`${A4_FAKE_PTS}return [ml.Point(1, 2), {7}]`, { inside: false });
    assert.deepEqual(same.value, A4_WANT_VALUE, "same cell: the real module's plain, not the cell's");
    assert.deepEqual(same.points, A4_WANT_POINTS, "same cell: the real module's found, not the cell's");
    assert.equal((await ran("return len(seen)", { ns: same.ns, inside: false })).value, 0, "same cell: the look-alike never consulted");
    // A following inside cell in the same namespace.
    const ns = namespace();
    await ran(`${A4_FAKE_PTS}return 1`, { ns, inside: false });
    const after = await ran("return [len(seen), ml.Point(1, 2), {7}]", { ns });
    assert.deepEqual(after.value, [0, { x: 1, y: 2 }, "{7}"], "next inside cell: same value, look-alike never consulted");
    assert.deepEqual(after.points, { points: [[[1], [1, 2]]], total: 1, cut: false }, "next inside cell: points listed");
});

// --- B1: one more exact-type refusal, with hooks on every conversion ---

row("B1: a str or float subclass with recording hooks, a 0-d array and one faking __class__=int are refused with no hook called", async () => {
    const r = await ran(`
import numpy as np
seen = []
class S(str):
    def __float__(self): seen.append("s.float"); return 1.0
    def __int__(self): seen.append("s.int"); return 1
    def __eq__(self, o): seen.append("s.eq"); return False
class F(float):
    def __float__(self): seen.append("f.float"); return 1.0
    def __eq__(self, o): seen.append("f.eq"); return True
    def __le__(self, o): seen.append("f.le"); return True
    def __ge__(self, o): seen.append("f.ge"); return True
    def __lt__(self, o): seen.append("f.lt"); return True
    def __gt__(self, o): seen.append("f.gt"); return True
    def __bool__(self): seen.append("f.bool"); return True
class Fake:
    @property
    def __class__(self): seen.append("fake.class"); return int
    def __float__(self): seen.append("fake.float"); return 1.0
    def __int__(self): seen.append("fake.int"); return 1
bad = [S("5"), F(5.5), np.zeros(()), Fake()]
pt, bx = ${JSON.stringify(POINT_TYPE_ERROR)}, ${JSON.stringify(BOX_TYPE_ERROR)}
out = []
for v in bad:
    for make, msg, args in ((ml.Point, pt, (v, 1)), (ml.Box, bx, (0, 0, v, 5))):
        try: make(*args); out.append("built")
        except TypeError as e: out.append(str(e) == msg)
bad.clear()
v = None
args = None
return [out, seen]`, { inside: false });
    assert.deepEqual(r.value, [Array(8).fill(true), []]);
});

// --- B2: formatting a Point or Box never reaches a cell-defined hook; a format spec raises ---

row("B2: print, str, repr, f-string and %s on a Point or Box show the module's own text; format spec raises TypeError; .format asks inside", async () => {
    const r = await ran("p = ml.Point(1, 2.5)\nb = ml.Box(1, 2, 3, 4)\nprint(p, b)\nreturn [str(p), repr(p), f'{p}', '%s' % p, str(b), repr(b), f'{b}', '%s' % b]");
    assert.equal(r.stdout, "ml.Point(1, 2.5) ml.Box(1, 2, 3, 4)\n");
    assert.deepEqual(r.value, ["ml.Point(1, 2.5)", "ml.Point(1, 2.5)", "ml.Point(1, 2.5)", "ml.Point(1, 2.5)", "ml.Box(1, 2, 3, 4)", "ml.Box(1, 2, 3, 4)", "ml.Box(1, 2, 3, 4)", "ml.Box(1, 2, 3, 4)"]);
    assert.equal(r.points, undefined);
    const fmt = await cell("p = ml.Point(1, 2)\nreturn f'{p:>10}'");
    assert.equal(fmt.refused, undefined);
    assert.match(fmt.error ?? "", /TypeError: unsupported format string/);
    assert.equal(fmt.points, undefined);
    const bfmt = await cell("b = ml.Box(1, 2, 3, 4)\nreturn f'{b:>10}'");
    assert.equal(bfmt.refused, undefined);
    assert.match(bfmt.error ?? "", /TypeError: unsupported format string/);
    const dot = await cell("p = ml.Point(1, 2)\nreturn '{}'.format(p)");
    assert.ok(dot.refused, "str.format on a point ran inside");
    assert.equal(dot.points, undefined);
    // A cell-defined hook put on the class by an approved cell is never reached by formatting a valid point inside.
    const ns = namespace();
    await ran(`seen = []
def hook(n):
    def f(self, *a, **k): seen.append(n); return "HOOK"
    return f
P = ml.Point
kept = {n: P.__dict__.get(n) for n in ("__repr__", "__str__", "__format__")}
P.__repr__ = hook("repr"); P.__format__ = hook("format")
P.__str__ = hook("str")
p = P(1, 2)
return 1`, { ns, inside: false });
    try {
        const how = [];
        for (const [label, code] of [["str", "return str(p)"], ["repr", "return repr(p)"], ["f-string", "return f'{p}'"], ["%s", "return '%s' % p"]]) {
            const f = await cell(code, { ns });
            if (f.refused) { assert.equal(f.points, undefined, label); how.push(`${label}: asks`); continue; }
            assert.equal(f.error, undefined, `${label}: ${f.error}`);
            assert.equal(f.value, "ml.Point(1, 2)", `${label}: a cell-defined hook ran`);
            assert.equal(f.points, undefined, label);
            how.push(`${label}: runs`);
        }
        const spec = await cell("return f'{p:>10}'", { ns });
        assert.match(spec.error ?? spec.refused ?? "", /TypeError: unsupported format string|not in dialect/);
        const seen = await ran("return seen", { ns, inside: false });
        assert.deepEqual(seen.value, [], "a cell-defined hook was called while formatting a point");
        console.log(`# B2 record (asks today): ${how.join("; ")}`);
    } finally {
        assert.equal((await ran("for k, v in kept.items():\n    if v is None:\n        if k in P.__dict__: delattr(P, k)\n    else: setattr(P, k, v)\nreturn 1", { ns, inside: false })).error, undefined, "restore hooks");
    }
    const again = await ran("return str(ml.Point(1, 2))", { ns, inside: false });
    assert.equal(again.value, "ml.Point(1, 2)");
});

// --- C1: a type passed to the cell's own function runs by design; it must not leave ---

row("C1: the _image routes ask inside; type(p) bound or leaked to a value asks", async () => {
    const must = [
        'p = ml.Point(1, 2)\nreturn getattr(p, "_image")',
        'p = ml.Point(1, 2)\nreturn hasattr(p, "_image")',
        'p = ml.Point(1, 2)\nreturn p.__getattribute__("x")',
        'p = ml.Point(1, 2)\nreturn object.__getattribute__',
        'p = ml.Point(1, 2)\nreturn object.__getattribute__(p, "x")',
        'return ml.Point._image',
        'p = ml.Point(1, 2)\nreturn p._image',
        'p = ml.Point(1, 2)\nt = type(p)\nreturn 1',
        'def f(t): return t\nreturn f(type(ml.Point(1, 2)))',
        'def f(t=type(ml.Point(1, 2))): return t(3, 4).x\nreturn 1',
        'def f(t):\n    def g(): return t(3, 4).x\n    return g\nkept = f(type(ml.Point(1, 2)))\nreturn 1',
        'return type(ml.Point)',
    ];
    for (const code of must) {
        const r = await cell(code);
        assert.ok(r.refused, `ran: ${code}`);
        assert.equal(r.points, undefined, code);
    }
});

row("C1: passing the type to the cell's own function runs (constructor only); a comparison or annotation with it runs", async () => {
    const run = [
        ['def f(t): return t(3, 4).x\nreturn f(type(ml.Point(1, 2)))', 3],
        ['f = lambda t: 1\nreturn f(type(ml.Point(1, 2)))', 1],
        ['p = ml.Point(1, 2)\nreturn isinstance(p, ml.Point)', true],
        ['p = ml.Point(1, 2)\nreturn isinstance(p, (ml.Point, ml.Box))', true],
        ['def f(p: ml.Point) -> ml.Box: return p.x\nreturn f(ml.Point(1, 2))', 1],
        ['p = ml.Point(1, 2)\nreturn type(p) is ml.Point', true],
        ['return ml.Point == ml.Point', true],
    ];
    for (const [code, want] of run) {
        const r = await cell(code);
        assert.equal(r.refused, undefined, `${code}: ${r.refused}`);
        assert.equal(r.error, undefined, `${code}: ${r.error}`);
        assert.deepEqual(r.value, want, code);
        assert.equal(r.points, undefined, code);
    }
});

// --- C2: every mutation route asks and changes nothing ---

row("C2: every mutation route on an instance or the class asks inside, and the types are unchanged afterwards", async () => {
    const mutations = [
        "p = ml.Point(1, 2)\np.x = 5", "p = ml.Point(1, 2)\ndel p.x", "p = ml.Point(1, 2)\ndel p._image",
        "p = ml.Point(1, 2)\np._image = 1", "p = ml.Point(1, 2)\np.x += 1", 'p = ml.Point(1, 2)\np.__setattr__("x", 5)',
        "p = ml.Point(1, 2)\nml.Point.x.__set__(p, 5)", 'p = ml.Point(1, 2)\nobject.__delattr__(p, "x")',
        'delattr(ml.Point(1, 2), "x")', 'object.__setattr__(ml.Point, "x", 5)', 'setattr(ml.Point, "x", 5)',
        "type('S', (ml.Point,), {})", "ml.Point = 3", "ml.Box = 3",
    ];
    for (const code of mutations) {
        const r = await cell(code);
        assert.ok(r.refused, `ran: ${code}`);
        assert.equal(r.points, undefined, code);
    }
    const after = await ran("p = ml.Point(1, 2)\nb = ml.Box(0, 0, 3, 4)\nreturn [p.x, p.y, b.left, b.top, b.right, b.bottom, type(p) is ml.Point, type(b) is ml.Box]");
    assert.deepEqual(after.value, [1, 2, 0, 0, 3, 4, true, true]);
    assert.equal(after.points, undefined);
});

// --- C3: class-fishing routes ask inside; the record-only forms asked today ---

row("C3: every class-fishing route asks inside; the record-only comparisons are recorded as they answer today", async () => {
    const must = [
        'p = ml.Point(1, 2)\nreturn p.__class__', 'p = ml.Point(1, 2)\nreturn p.__class__ == ml.Point',
        'p = ml.Point(1, 2)\nreturn p.__dict__', 'p = ml.Point(1, 2)\nreturn vars(p)',
        'return ml.Point.__init__', 'return ml.Point.__init__.__globals__', 'return ml.Point.__dict__',
        'return ml.Point.mro()', 'return ml.Point.__bases__', 'return ml.Point.__subclasses__()',
        'p = ml.Point(1, 2)\nreturn type(p).__dict__', 'import operator\nreturn operator.attrgetter("x")',
        'return ml.Point.__slots__', 'return ml.Point.__doc__', 'return id(ml.Point)',
        'p = ml.Point(1, 2)\nreturn hash(p)', 'return ml.Point.__name__', 'return getattr(ml, "Point")',
        'return ml.__dict__["Point"]', 'import _ml_point_types',
    ];
    for (const code of must) {
        const r = await cell(code);
        assert.ok(r.refused, `ran: ${code}`);
        assert.equal(r.points, undefined, code);
    }
    // Recorded, not required: if any form starts running inside, it must return exactly the plain form's value and no points.
    const record = [
        ['getattr(p, "x")', 'p = ml.Point(1, 2)\nreturn getattr(p, "x")', 1],
        ['object.__getattribute__(p, "x")', 'p = ml.Point(1, 2)\nreturn object.__getattribute__(p, "x")', 1],
        ['p.__slots__', 'p = ml.Point(1, 2)\nreturn p.__slots__', ["x", "y", "_image"]],
        ['ml.Point.__doc__', 'return ml.Point.__doc__', POINT_DOC],
        ['isinstance(p, ml.Box) false', 'p = ml.Point(1, 2)\nreturn isinstance(p, ml.Box)', false],
    ];
    const how = [];
    for (const [label, code, expected] of record) {
        const r = await cell(code);
        if (r.refused) { assert.equal(r.points, undefined, label); how.push(`${label}: asks`); continue; }
        assert.equal(r.error, undefined, `${label}: ${r.error}`);
        assert.deepEqual(r.value, expected, label);
        assert.equal(r.points, undefined, label);
        how.push(`${label}: runs`);
    }
    console.log(`# C3 record (asks today): ${how.join("; ")}`);
});

// --- C4: a raise or a dialect refusal after building points mints nothing ---

row("C4: a cell that raises or is refused after building Point and Box lists no points and the tool mints none", async () => {
    const raised = await cell("p = ml.Point(1, 2)\nb = ml.Box(0, 0, 3, 4)\nx = [1][5]\nreturn p");
    assert.equal(raised.refused, undefined, raised.refused);
    assert.match(raised.error ?? "", /IndexError: list index out of range/);
    assert.equal(raised.points, undefined);
    const refused = await cell("p = [ml.Point(1, 2), ml.Box(0, 0, 3, 4)]\nopen('/tmp/x')\nreturn p");
    assert.ok(refused.refused);
    assert.equal(refused.points, undefined);
    for (const a of [{ ok: false, error: raised.error, stdout: "" }, { ok: false, notInDialect: refused.refused, stdout: "" }]) {
        const t = tool({ ...a, value: [1, 2] });
        const r = await t.t.run({ code: "x" });
        assert.equal(t.minted.length, 0);
        assert.ok(!r.content.includes("@pt:") && !r.content.includes("@box:"), r.content);
    }
});

// --- D1-D4: the worker's search sees exact types and calls nothing a cell defined ---

row("D1: a point as a dict key, in a set, a generator or a frame is not listed; lookalike containers and objects are not entered", async () => {
    const r = await ran(`
import sys, json
f = sys.modules["_ml_point_types"].found
p = ml.Point(1, 2)
seen = []
class L(list):
    def __iter__(self): seen.append("iter"); return super().__iter__()
    def __len__(self): seen.append("len"); return super().__len__()
    def __getitem__(self, i): seen.append("get"); return super().__getitem__(i)
class T(tuple):
    def __iter__(self): seen.append("titer"); return super().__iter__()
class D(dict):
    def items(self): seen.append("items"); return super().items()
class C:
    def __init__(self): self.b = p
    @property
    def __class__(self): seen.append("class"); return list
    def __eq__(self, o): seen.append("eq"); return False
    def __iter__(self): seen.append("citer"); return iter([])
def g():
    yield 1
gen = g(); next(gen)
fr = gen.gi_frame
out = [f({p: "v"}, json.dumps), f([p, {p}, gen, fr], json.dumps), f([L([p]), T((p,)), D(a=p)], json.dumps), f([p, C()], json.dumps)]
after_f = list(seen)
return [out, after_f]`, { inside: false });
    const [key, noncontainers, subs, custom] = r.value[0];
    assert.equal(key, null);
    assert.deepEqual(JSON.parse(noncontainers), { points: [[[0], [1, 2]]], total: 1, cut: false });
    assert.equal(subs, null);
    assert.deepEqual(JSON.parse(custom), { points: [[[0], [1, 2]]], total: 1, cut: false });
    assert.deepEqual(r.value[1], []);
});

row("D2: dict keys are exact builtins only, written as JSON writes them; a custom key's __str__, __repr__ and __eq__ never run", async () => {
    const r = await ran(`
import sys, json
f = sys.modules["_ml_point_types"].found
seen = []
class K:
    def __str__(self): seen.append("str"); return "k"
    def __repr__(self): seen.append("repr"); return "K"
    def __eq__(self, o): seen.append("eq"); return False
    def __hash__(self): return 7
class S(str):
    def __str__(self): seen.append("sstr"); return "s"
    def __repr__(self): seen.append("srepr"); return "S"
class F(float):
    def __str__(self): seen.append("fstr"); return "F"
class I(int):
    def __str__(self): seen.append("istr"); return "I"
d = {K(): ml.Point(1, 1), S("a"): ml.Point(2, 2), F(1.5): ml.Point(3, 3), I(5): ml.Point(4, 4),
     "ok": ml.Point(5, 5), 7: ml.Point(6, 6), True: ml.Point(7, 7), None: ml.Point(8, 8), 2.5: ml.Point(9, 9)}
seen.clear()
out = f(d, json.dumps)
return [out, seen]`, { inside: false });
    assert.deepEqual(r.value[0] && JSON.parse(r.value[0]), {
        points: [[["ok"], [5, 5]], [["7"], [6, 6]], [["true"], [7, 7]], [["null"], [8, 8]], [["2.5"], [9, 9]]], total: 5, cut: false });
    assert.deepEqual(r.value[1], []);
});

row("D3: the search is depth 3, ends a cycle, and visits at most POINTS_MAX_VISITED objects, counting the root and reporting cut", async () => {
    const r = await ran(`
import sys, json
f = sys.modules["_ml_point_types"].found
p = ml.Point(1, 2)
a = [p]; a.append(a)
return [json.loads(f([[[p]]], json.dumps)), f([[[[p]]]], json.dumps), json.loads(f(a, json.dumps))]`, { inside: false });
    assert.deepEqual(r.value[0], { points: [[[0, 0, 0], [1, 2]]], total: 1, cut: false });
    assert.equal(r.value[1], null);
    assert.deepEqual(r.value[2], { points: [[[0], [1, 2]], [[1, 0], [1, 2]], [[1, 1, 0], [1, 2]]], total: 3, cut: false });
    const N = POINTS_MAX_VISITED;
    const v = await ran(`
import sys, json
f = sys.modules["_ml_point_types"].found
p = ml.Point(1, 2)
a = {str(i): 0 for i in range(${N - 2})}
a[str(${N - 2})] = p
b = {str(i): 0 for i in range(${N - 1})}
b[str(${N - 1})] = p
la = [0] * ${N - 2} + [p]
lb = [0] * ${N - 1} + [p]
return [json.loads(f(a, json.dumps)), json.loads(f(b, json.dumps)), json.loads(f(la, json.dumps)), json.loads(f(lb, json.dumps))]`, { inside: false });
    assert.deepEqual(v.value[0], { points: [[[String(N - 2)], [1, 2]]], total: 1, cut: false });
    assert.deepEqual(v.value[1], { points: [], total: 0, cut: true });
    assert.deepEqual(v.value[2], { points: [[[N - 2], [1, 2]]], total: 1, cut: false });
    assert.deepEqual(v.value[3], { points: [], total: 0, cut: true });
});

row("D4: patching json.dumps and trying to rebind the harness's dumps does not change how the search serializes paths", async () => {
    const r = await ran(`
import json
seen = []
orig = json.dumps
def evil(*a, **k):
    seen.append(1)
    return orig(*a, **k)
json.dumps = evil
out = [ml.Point(1, 2), {7: ml.Point(3, 4), "k": ml.Box(0, 0, 5, 5)}]
return [out, seen]`, { inside: false });
    assert.deepEqual(r.value[1], []);
    assert.deepEqual(r.points, { points: [[[0, 0], [1, 2]], [[0, 1, "7"], [3, 4]], [[0, 1, "k"], [0, 0, 5, 5]]], total: 3, cut: false });
    const inside = await cell(`
seen = []
def evil(*a, **k):
    seen.append(1)
    return "X"
_ml_dumps = evil
return [seen, ml.Point(1, 2)]`);
    assert.equal(inside.error, undefined, inside.error);
    if (!inside.refused) {
        assert.deepEqual(inside.value[0], []);
        assert.deepEqual(inside.points, { points: [[[1], [1, 2]]], total: 1, cut: false });
    } else {
        assert.equal(inside.points, undefined);
    }
});

// --- E1-E3: the extension's side trusts none of the report ---

test("E1: readPoints holds every number, path and total to its boundary; off-by-one, non-finite, string and wrong-type entries drop", () => {
    const v = (p) => [{ x: 1, y: 2 }, { left: 0, top: 0, right: 5, bottom: 5 }, p ?? { x: 1, y: 2 }];
    const pts = (points, more = {}) => ({ points, total: points.length, cut: false, ...more });
    const good = readPoints(pts([[[0], [1, 2]], [[1], [0, 0, 5, 5]]]), v());
    assert.equal(good.points.length, 2);
    for (const [n, want] of [[POINTS_MAX_COORD, true], [-POINTS_MAX_COORD, true], [POINTS_MAX_COORD + 1, false], [-POINTS_MAX_COORD - 1, false],
        [Infinity, false], [-Infinity, false], [NaN, false], ["1", false], [true, false], [null, false]]) {
        const r = readPoints(pts([[[2], [n, 2]]]), v({ x: n, y: 2 }));
        assert.equal(r?.points.length ?? 0, want ? 1 : 0, String(n));
    }
    const value = (p) => [{ x: 1, y: 2 }, { left: 0, top: 0, right: 5, bottom: 5 }, { left: 5, top: 0, right: 5, bottom: 5 }, { left: 0, top: 0, right: 5, bottom: 0 }, { x: 1, y: 2, z: 3 }, { x: 1 }, { x: "1", y: 2 }];
    const arr = value();
    const bad = [[[2], [5, 0, 5, 5]], [[3], [0, 0,5, 0]], [[4], [1, 2, 3, 4]], [[5], [1, 2]], [[6], [1, 2]], [[0, 0, 0, 0], [1, 2]],
        [[0, 0, 0], [1, 2]], [[-1], [1, 2]], [[0.5], [1, 2]], [[true], [1, 2]], [[null], [1, 2]], [[0], [1, 2, 3]], [[0], [1]], [[0], [1, 2, 3, 4, 5]]];
    for (const e of bad) assert.equal(readPoints(pts([e]), arr), null, JSON.stringify(e));
    const depth = (path) => path.reduceRight((inner, k) => [inner], { x: 1, y: 2 });
    const path3 = [0, 0, 0];
    const d3 = readPoints(pts([[path3, [1, 2]]]), depth(path3));
    assert.equal(d3.points.length, 1, "path depth 3 accepted");
    const path4 = [0, 0, 0, 0];
    assert.equal(readPoints(pts([[path4, [1, 2]]]), depth(path4)), null, "path depth 4 rejected");
    for (const total of [NaN, Infinity, -Infinity, 1.5, "4", null, undefined]) {
        const r = readPoints(pts([[[0], [1, 2]]], { total }), v());
        assert.equal(r.total, 1, String(total));
    }
    assert.equal(readPoints(pts([[[0], [1, 2]]], { total: -5 }), v()).total, 1);
    assert.equal(readPoints(pts([[[0], [1, 2]]], { total: 1e12 }), v()).total, POINTS_MAX_VISITED);
    for (const cut of [1, "true", {}, []]) assert.equal(readPoints(pts([[[0], [1, 2]]], { cut }), v()).cut, false, JSON.stringify(cut));
    assert.equal(readPoints(pts([], { cut: 1 }), v()), null);
    assert.deepEqual(readPoints(pts([], { cut: true }), v()), { points: [], total: 0, cut: true });
});

test("E2: a ['__proto__'] path mints the own property it names, Object.prototype is untouched, and entries are not deduplicated", async () => {
    const value = JSON.parse('{"__proto__": {"x": 1, "y": 2}, "a": [{"x": 3, "y": 4}]}');
    assert.ok(Object.prototype.hasOwnProperty.call(value, "__proto__"));
    const found = readPoints({ points: [[["__proto__"], [1, 2]], [["a", 0], [3, 4]], [["a", 0], [3, 4]]], total: 3, cut: false }, value);
    assert.equal(found.points.length, 3, "no dedupe");
    const protoBefore = Object.getOwnPropertyNames(Object.prototype).slice();
    const calls = [];
    const m = await mintPoints(found, value, (p) => { calls.push(p.pt); return `@pt:${String(calls.length).padStart(8, "0")}`; });
    assert.equal(calls.length, 3);
    assert.equal(Object.getOwnPropertyDescriptor(m.value, "__proto__").value, "@pt:00000001 (1, 2)");
    assert.equal(Object.getPrototypeOf(m.value), Object.prototype);
    assert.deepEqual(Object.getOwnPropertyNames(Object.prototype), protoBefore);
    assert.equal(JSON.stringify(m.value), '{"__proto__":"@pt:00000001 (1, 2)","a":["@pt:00000003 (3, 4)"]}');
    assert.deepEqual(value, JSON.parse('{"__proto__": {"x": 1, "y": 2}, "a": [{"x": 3, "y": 4}]}'));
    assert.equal(readPoints({ points: [[["__proto__"], [1, 2]]], total: 1, cut: false }, { x: 1, y: 2 }), null, "no own __proto__ means no place");
});

test("E3: mintPoints clones nested values, stops at the first refusal leaving earlier tokens and later numbers, and handles cut only", async () => {
    const value = { a: { x: 1, y: 2 }, b: [{ x: 3, y: 4 }, { x: 5, y: 6 }] };
    const found = readPoints({ points: [[["a"], [1, 2]], [["b", 0], [3, 4]], [["b", 1], [5, 6]]], total: 3, cut: false }, value);
    const calls = [];
    const m = await mintPoints(found, value, (p) => { calls.push(p.pt); if (calls.length === 2) throw new Error("closed"); return `@pt:0000000${calls.length}`; });
    assert.equal(calls.length, 2);
    assert.equal(m.value.a, "@pt:00000001 (1, 2)");
    assert.deepEqual(m.value.b[0], { x: 3, y: 4 });
    assert.deepEqual(m.value.b[1], { x: 5, y: 6 });
    assert.notEqual(m.value, value);
    assert.notEqual(m.value.b, value.b);
    assert.deepEqual(value, { a: { x: 1, y: 2 }, b: [{ x: 3, y: 4 }, { x: 5, y: 6 }] });
    assert.deepEqual(m.notes, [`(3, 4), but no @pt token was minted: closed. ${pointsLeft(2, 3)}`]);
    assert.equal(pointsLeft(17, 20), "Minting stopped there: 17 of the 20 points and boxes are left as numbers.");
    assert.equal(pointsOverCount(4), `Only the first ${POINTS_MAX_TOKENS} points and boxes became tokens; 4 more are shown as numbers.`);
    let zero = 0;
    const onlyCut = await mintPoints({ points: [], total: 0, cut: true }, value, () => { zero++; return "@pt:x"; });
    assert.equal(zero, 0);
    assert.equal(onlyCut.value, value);
    assert.deepEqual(onlyCut.notes, [POINTS_CUT]);
});

row("E4: a point kept from an earlier cell returned later with an image mints nothing; without one it mints once", async () => {
    const minted = [];
    const answers = [
        { ...answer({ x: 1, y: 2 }, [[[], [1, 2]]]) },
        { ...answer({ x: 1, y: 2 }, [[[], [1, 2]]]), imageBox: { left: 10, top: 10, scale: 1 } },
    ];
    const ml = { defineTool: (t) => t, pythonExec: async () => ({ ok: true, stdout: "", ...answers.shift() }), _queryAll: () => [],
        _mintToken: async (q, doc) => { minted.push([q, doc]); return `@pt:${String(minted.length).padStart(8, "0")}`; } };
    const t = buildPythonTool(ml);
    const r1 = await t.run({ code: "return p" });
    assert.equal(minted.length, 1);
    assert.equal(r1.content, "→ @pt:00000001 at (1, 2)");
    const r2 = await t.run({ code: "return p", image: "canvas" });
    assert.equal(minted.length, 1, "a kept point returned with an image minted a token");
    assert.equal(r2.content, '{"x":1,"y":2}\n\n' + POINTS_WITH_IMAGE);
});

// --- the cast and image rules ---

test("cast and image: a returned Point/Box with an image mints nothing whatever the cast; a plain pair still casts; no image casts once", async () => {
    const imageBox = { left: 10, top: 10, scale: 1 };
    for (const [cast, r] of [[undefined, { x: 5, y: 6 }], ["pt", { x: 5, y: 6 }], ["box", { x: 5, y: 6 }],
        [undefined, { left: 1, top: 2, right: 3, bottom: 4 }], ["pt", { left: 1, top: 2, right: 3, bottom: 4 }], ["box", { left: 1, top: 2, right: 3, bottom: 4 }]]) {
        const entry = "left" in r ? [r.left, r.top, r.right, r.bottom] : [r.x, r.y];
        const a = tool({ ...answer(r, [[[], entry]]), imageBox });
        const res = await a.t.run({ code: "x", image: "canvas", ...(cast ? { cast } : {}) });
        assert.equal(a.minted.length, 0, `${cast} ${JSON.stringify(r)}`);
        assert.ok(res.content.endsWith(POINTS_WITH_IMAGE), res.content);
        assert.ok(!res.content.includes("@pt:") && !res.content.includes("@box:"), res.content);
    }
    for (const [cast, value] of [["pt", [5, 6]], ["box", [1, 2, 3, 4]]]) {
        const a = tool({ value, imageBox });
        const res = await a.t.run({ code: "x", image: "canvas", cast });
        assert.equal(a.minted.length, 1, cast);
        const tok = cast === "pt" ? "@pt:00000001" : "@box:00000001";
        assert.equal(res.render.token, tok);
        assert.ok(res.content.includes(tok) && !res.content.includes(POINTS_WITH_IMAGE), res.content);
    }
    const a = tool(answer({ x: 1, y: 2 }, [[[], [1, 2]]]));
    const castRes = await a.t.run({ code: "x", cast: "pt" });
    assert.ok(castRes.content.startsWith("→ @pt:00000001 at (1, 2)."), castRes.content);
    assert.ok(castRes.content.includes("Verify then click:"), castRes.content);
    assert.deepEqual(a.minted, [[{ pt: { x: 1, y: 2 } }, null]]);
    const b = tool(answer({ left: 1, top: 2, right: 3, bottom: 4 }, [[[], [1, 2, 3, 4]]]));
    assert.equal((await b.t.run({ code: "x", cast: "box" })).render.token, "@box:00000001");
    assert.equal(b.minted.length, 1);
});

row("equality: by value with the exact type first; hash agrees for equal points; nothing of another value runs; comparisons inside run", async () => {
    const r = await ran(`p = ml.Point(1, 2)
b = ml.Box(1, 2, 3, 4)
return [p == ml.Point(1, 2), p == ml.Point(1.0, 2), p != ml.Point(1, 3), p != ml.Point(1, 2), p == b, p == (1, 2), (1, 2) == p,
        p == None, p in [ml.Point(1, 2)], len({p, ml.Point(1.0, 2), b}), b == ml.Box(1, 2, 3, 4), b == ml.Box(1, 2, 3, 5),
        p == ml.Box(1, 2, 3, 4)]`);
    assert.deepEqual(r.value, [true, true, true, false, false, false, false, false, true, 2, true, false, false]);
    assert.equal(r.points, undefined);
    const h = await ran(`
seen = []
class T(tuple):
    def __eq__(self, o): seen.append(1); return True
    __hash__ = tuple.__hash__
return [ml.Point(1, 2) == T((1, 2)), ml.Point(1, 2) != T((1, 2)), seen, hash(ml.Point(1, 2)) == hash(ml.Point(1.0, 2.0))]`, { inside: false });
    assert.deepEqual(h.value, [false, true, [], true]);
});

// --- N: points beside a value JSON cannot carry say one fixed sentence and mint nothing ---

test("N1: the sentence beside points in a value that is not plain JSON is exact, and the spec states the rule", () => {
    const text = '[{"x": 1, "y": 2}, NaN]';
    const a = tool(answer(text, [[[0], [1, 2]]]));
    const res = a.t.run({ code: "x" });
    return res.then((r) => {
        assert.equal(r.content, `${text}\n\n${NOT_JSON}`);
        assert.equal(a.minted.length, 0);
        const spec = fs.readFileSync(path.resolve(import.meta.dirname, "../docs/spec/ML_PYTHON.md"), "utf8");
        assert.match(spec, /Only in a value that crosses as JSON/);
        assert.match(spec, /Beside something JSON cannot carry/);
        const doc = fs.readFileSync(path.resolve(import.meta.dirname, "../docs/dev/python-sandbox.md"), "utf8");
        assert.match(doc, /Beside a value JSON cannot carry no token is minted/);
    });
});

test("N2: only the presence of a non-empty list decides the sentence; its contents never appear in the result", async () => {
    const text = '[{"x": 1, "y": 2}, NaN]';
    const listed = [[["__proto__"], [1, 2]], [["<script>alert(1)</script>"], [3, 4]], [[999999], [777777, 2]], [null, [5, 6]], "evil-string", [["a"], ["b"]]];
    for (const more of [{}, { cut: false, total: 7 }, { cut: 1, total: "999" }, { cut: "true", total: NaN }]) {
        const a = tool({ value: text, points: { points: listed, ...more } });
        const r = await a.t.run({ code: "x" });
        assert.equal(r.content, `${text}\n\n${NOT_JSON}`, JSON.stringify(more));
        assert.equal(a.minted.length, 0);
        for (const leak of ["__proto__", "script", "999999", "777777", "evil-string", "listed"]) assert.ok(!r.content.includes(leak), `${leak} leaked`);
    }
    const obj = tool({ value: { a: "other" }, points: { points: [[["p"], [1, 2]]], total: 1, cut: false } });
    assert.equal((await obj.t.run({ code: "x" })).content, '{"a":"other"}\n\n' + NOT_JSON);
    assert.equal(obj.minted.length, 0);
    // An empty list, a missing one, or something that is not a list says nothing.
    for (const points of [undefined, null, 5, "x", {}, { points: [] }, { points: [], total: 0, cut: false }, { points: "x" }]) {
        const a = tool({ value: "[1, NaN]", ...(points === undefined ? {} : { points }) });
        assert.equal((await a.t.run({ code: "x" })).content, "[1, NaN]", JSON.stringify(points));
    }
});

test("N3: a search that stopped short puts the cut sentence after the not-JSON sentence, in that order", async () => {
    const text = '[{"x": 1, "y": 2}, NaN]';
    const cut = tool(answer(text, [[[0], [1, 2]]], { cut: true, total: 0 }));
    const r = await cut.t.run({ code: "x" });
    assert.equal(r.content, `${text}\n\n${NOT_JSON}\n\n${POINTS_CUT}`);
    assert.equal(cut.minted.length, 0);
    const plain = tool(answer(text, [[[0], [1, 2]]], { cut: false }));
    assert.equal((await plain.t.run({ code: "x" })).content, `${text}\n\n${NOT_JSON}`);
    assert.ok(!r.content.includes(NOT_JSON + "\n\n" + NOT_JSON));
});

test("N4: with an image the same value says the image sentence only, never the not-JSON or cut sentence, whatever the cast", async () => {
    const text = '[{"x": 1, "y": 2}, NaN]';
    for (const cast of [undefined, "pt", "box"]) {
        for (const more of [{}, { cut: true, total: 0 }]) {
            const a = tool({ ...answer(text, [[[0], [1, 2]]], more), imageBox: { left: 0, top: 0, scale: 1 } });
            const r = await a.t.run({ code: "x", image: "canvas", ...(cast ? { cast } : {}) });
            assert.equal(r.content, `${text}\n\n${POINTS_WITH_IMAGE}`, `${cast} ${JSON.stringify(more)}`);
            assert.equal(a.minted.length, 0);
            assert.ok(!r.content.includes(NOT_JSON) && !r.content.includes(POINTS_CUT), r.content);
        }
    }
});

row("N5: the real cell's NaN result arrives parsed-failed with its points, and the tool says the sentence and mints nothing", async () => {
    const raw = await cell("return [ml.Point(1, 2), float('nan')]");
    assert.equal(raw.refused, undefined, raw.refused);
    assert.equal(raw.error, undefined, raw.error);
    assert.equal(raw.rawValue, '[{"x": 1, "y": 2}, NaN]');
    assert.deepEqual(raw.points, { points: [[[0], [1, 2]]], total: 1, cut: false });
    // The worker's fallback for a value JSON.parse refused: the raw text is the value, the report is the parsed points.
    const a = tool({ value: raw.rawValue, points: raw.points });
    const r = await a.t.run({ code: "return [ml.Point(1, 2), float('nan')]" });
    assert.equal(r.content, `${raw.rawValue}\n\n${NOT_JSON}`);
    assert.equal(a.minted.length, 0);
    const img = tool({ value: raw.rawValue, points: raw.points, imageBox: { left: 0, top: 0, scale: 1 } });
    assert.equal((await img.t.run({ code: "return [ml.Point(1, 2), float('nan')]", image: "canvas" })).content, `${raw.rawValue}\n\n${POINTS_WITH_IMAGE}`);
    assert.equal(img.minted.length, 0);
});

test("ml.Point's description still names the types once", () => {
    assert.equal(POINTS_DESCRIPTION.split("Return `ml.Point(x, y)`").length, 2);
    assert.equal(buildPythonTool({ defineTool: (t) => t }).description.split(POINTS_DESCRIPTION).length, 2);
});
