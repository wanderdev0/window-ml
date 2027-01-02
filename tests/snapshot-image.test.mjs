// snapshot-image.test.mjs — a Python worker's memory saved as bytes and put into a fresh interpreter (src/python/snapshot-image.ts), on the real core.

// The rows on the core skip themselves without `dist/pyodide`.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages, loadInOrder, PY_LAZY_LOADS, pyodideLoadOptions, pinEnvironment } from "../src/python/python-env.ts";
import { unpackWheel } from "../src/python/pkg-archive.ts";
import { sharePackages } from "../src/python/shared-packages.ts";
import { bootState, cannotRestore, describeImage, layoutDiff, loadedLate, lostRef, packMemory, restoreImage, watchProxies } from "../src/python/snapshot-image.ts";

const DIR = path.resolve(import.meta.dirname, "../dist/pyodide"), MIB = 1 << 20;
const skip = fs.existsSync(path.join(DIR, "pyodide.mjs")) ? false : "no dist/pyodide";
const SEED = 1234567;

const share = (py) => sharePackages(py, String(py.runPython("import site\nsite.getsitepackages()[0]")), true);

/** A fresh interpreter started as the worker starts one, with its boot noted. */
async function fresh(seed = SEED, names) {
    const { loadPyodide } = await import(path.join(DIR, "pyodide.mjs"));
    const py = await loadPyodide(pyodideLoadOptions(DIR + "/", seed));
    pinEnvironment(py);
    await startPackages(py, async () => { await loadInOrder(py, PY_LAZY_LOADS); share(py); });
    const mainDict = Number(py.runPython("import __main__; id(__main__.__dict__)"));
    return { py, m: py._module, boot: bootState(py._module, [mainDict], names) };
}

let maker, image, packed;
before(async () => {
    if (skip) return;
    maker = await fresh(SEED, new Map([["given", globalThis.JSON]]));
    maker.py.registerJsModule("held", { lost: { a: 1 }, given: globalThis.JSON, one: (i) => ({ i }) });
    maker.py.runPython(`
import numpy as np, pandas as pd, ctypes, held, random, scipy.stats, matplotlib.pyplot, pyarrow, jedi
lib = ctypes.CDLL(np.linalg._umath_linalg.__file__)
frame = pd.DataFrame({"a": range(1000), "b": np.arange(1000) * 0.5})
class Point:
    def __init__(self, x): self.x = x
    def twice(self): return self.x * 2
point = Point(21)
def count():
    n = 0
    while True: n += 1; yield n
numbers = count(); next(numbers)
big = np.ones(6_000_000)
order = list({"alpha", "beta", "gamma", "delta", "epsilon"})
lost, given = held.lost, held.given
many = [held.one(i) for i in range(5000)]
open("/tmp/old.txt", "w").write("old")
old = open("/tmp/old.txt")
random.seed(5); random.random()
`);
    image = describeImage(maker.m, maker.boot);
    packed = await packMemory(maker.m, 256 * MIB, () => false);
});
const bytes = async () => new Uint8Array(await new Blob(packed).arrayBuffer());

// --- a restore ------------------------------------------------------------------------------------------------------

test("a fresh interpreter becomes the saved one: names, objects, generators, arrays and hash order", { skip }, async () => {
    const b = await fresh(SEED, new Map([["given", globalThis.JSON]]));
    // The record travels as JSON.
    const state = JSON.parse(JSON.stringify(image));
    assert.strictEqual(cannotRestore(b.m, b.boot, state), null);
    await restoreImage(b.m, b.boot, state, await bytes());
    assert.deepStrictEqual(describeImage(b.m, b.boot).handles, image.handles, "the handles put back are the ones recorded");
    const ask = (code) => b.py.runPython(code);
    const PROBE = `repr((float(frame.b.sum()), frame.groupby(frame.a % 3).b.mean().tolist(), point.twice(), next(numbers), float(big.sum()), order, list(set(order)), random.random(), float(np.linalg.det(np.eye(3)))))`;
    assert.strictEqual(ask(PROBE), maker.py.runPython(PROBE));

    // A JS object the boot did not hand over is an ordinary error; one it did is that object again.
    assert.match(ask("try:\n    lost.a\n    r = 'no error'\nexcept Exception as e: r = type(e).__name__ + ': ' + str(e)\nr"), /^JsException: .*was not restored/);
    assert.strictEqual(ask("given.stringify(5)"), "5");

    assert.strictEqual(ask("def dead(o):\n    try: o.i; return False\n    except Exception: return True\nall(dead(o) for o in many)"), true, "more of them than a fresh start has room for");
    ask("del many");

    // A library opened before is still open: a symbol not looked up yet is found through its handle.
    assert.match(ask("repr(lib.PyInit__umath_linalg)"), /_FuncPtr/);

    // An old descriptor is dead, and a file opened now does not answer through it.
    ask("open('/tmp/new.txt', 'w').write('new')\nnow = open('/tmp/new.txt')");
    assert.match(ask("import os\ntry:\n    os.read(old.fileno(), 3); r = 'read'\nexcept OSError as e: r = str(e.errno)\nr"), /^8$/);
    assert.strictEqual(ask("now.read()"), "new");

    // It goes on working: new classes, an import not made before, and another save of it.
    assert.strictEqual(ask("import fractions\nclass P2(Point): pass\nstr(fractions.Fraction(1, 3) + P2(1).twice())"), "7/3");
    assert.ok(describeImage(b.m, b.boot), "a restored worker can be saved again");
});

// --- what is refused before a byte is written -----------------------------------------------------------------------

test("another hash seed gives another layout, and is refused with the memory untouched", { skip }, async () => {
    const other = await fresh(SEED + 1);
    other.py.runPython("mine = 7");
    assert.ok(layoutDiff(image.layout, other.boot.layout));
    assert.ok(cannotRestore(other.m, other.boot, image));
    assert.strictEqual(other.py.runPython("mine"), 7);
});

test("each part of the layout that differs is refused", { skip }, () => {
    const here = image.layout, [lib, ...rest] = here.libs;
    for (const [what, l] of Object.entries({
        table: { ...here, table: here.table + 1 }, refs: { ...here, refs: here.refs + 1 }, interned: { ...here, interned: here.interned - 1 },
        handed: { ...here, handed: [here.handed[0] + 8] }, "a handed object more": { ...here, handed: [...here.handed, 8] },
        "a library gone": { ...here, libs: rest }, "its name": { ...here, libs: [["x.so", lib[1], lib[2]], ...rest] },
        "its memory": { ...here, libs: [[lib[0], lib[1] + 16, lib[2]], ...rest] }, "its table slots": { ...here, libs: [[lib[0], lib[1], lib[2] + 1], ...rest] },
    })) assert.ok(layoutDiff(here, l), what);
    assert.strictEqual(layoutDiff(here, structuredClone(here)), null);
});

test("an image naming a function no library here has is refused before the write", { skip }, async () => {
    const m = { ...maker.m, wasmTable: { length: maker.boot.layout.table }, __hiwire_get: (i) => { if (i >= maker.boot.refs.length) throw new Error("end"); return maker.boot.refs[i]; } };
    assert.strictEqual(cannotRestore(m, maker.boot, image), null, "control: this worker would be accepted");
    for (const slot of [["gone.so", "PyInit_x"], [image.layout.libs[0][0], "no_such_export"]]) assert.match(cannotRestore(m, maker.boot, { ...image, table: [slot] }), /no library here/);
    assert.match(cannotRestore(m, maker.boot, { ...image, handles: [...image.handles, [8, "/shared/packages/gone.so"]] }), /not loaded here/);
    assert.match(cannotRestore(m, maker.boot, { ...image, heap: 1 }), /smaller/);
    assert.match(cannotRestore(maker.m, maker.boot, image), /already run something/);
});

test("every object JS holds from the boot is in the layout, whoever asked for it, and a destroyed one is not", { skip }, async () => {
    const start = async (extra) => {
        const { loadPyodide } = await import(path.join(DIR, "pyodide.mjs"));
        const py = await loadPyodide(pyodideLoadOptions(DIR + "/", SEED)), watch = watchProxies(py._module);
        const kept = py.runPython("import operator\noperator.is_"), gone = py.runPython("import json\njson.loads");
        gone.destroy();
        const more = extra ? py.runPython("json.dumps") : null;
        return { py, watch, kept, more, at: watch.addresses() };
    };
    const a = await start(false), b = await start(false), c = await start(true);
    const id = (py, what) => Number(py.runPython(`id(${what})`));
    assert.ok(a.at.includes(id(a.py, "operator.is_")));
    assert.ok(!a.at.includes(id(a.py, "json.loads")), "destroyed");
    assert.deepStrictEqual(a.at, b.at, "the same start gives the same addresses");
    assert.strictEqual(c.at.length, a.at.length + 1);
    // A module added to the boot is caught with no list to keep.
    const layout = (x) => bootState(x.py._module, x.at).layout;
    assert.strictEqual(layoutDiff(layout(a), layout(b)), null);
    assert.ok(layoutDiff(layout(a), layout(c)));
    a.watch.stop();
    const late = a.py.runPython("json.dumps");
    assert.ok(late);
    assert.deepStrictEqual(a.watch.addresses(), a.at, "nothing is added once it stops");
});

// --- a save that is not made ----------------------------------------------------------------------------------------

test("a save over the limit, or given up, hands back no bytes", { skip }, async () => {
    assert.strictEqual(await packMemory(maker.m, MIB, () => false), "size");
    let asked = 0;
    assert.strictEqual(await packMemory(maker.m, 256 * MIB, () => ++asked > 2), "stopped");
    assert.strictEqual(maker.py.runPython("point.twice()"), 42, "the worker goes on");
});

test("importing packages the start loaded opens handles and loads nothing, so it stops no save", { skip }, () => {
    assert.ok(image.handles.length > 50, `${image.handles.length} handles opened`);
    assert.strictEqual(loadedLate(maker.m, maker.boot), false);
    assert.ok(new Set(image.handles.map(([, lib]) => lib)).size > 50);
});

test("an installed wheel stops a save once its compiled part is imported: not installed alone, and never without one", { skip }, async () => {
    // Two wheels the core ships, put in place as the product puts an installed one, over a start that left them out.
    const { loadPyodide } = await import(path.join(DIR, "pyodide.mjs"));
    const py = await loadPyodide(pyodideLoadOptions(DIR + "/", SEED));
    await loadInOrder(py, ["numpy"]);
    const shared = share(py);
    const boot = bootState(py._module, []), late = () => loadedLate(py._module, boot);
    const put = async (start) => shared.put((await unpackWheel(new Uint8Array(fs.readFileSync(path.join(DIR, fs.readdirSync(DIR).find((f) => f.startsWith(start) && f.endsWith(".whl"))))))).files);
    await put("cycler-");
    py.runPython("import numpy, cycler");
    assert.strictEqual(late(), false, "no compiled part");
    await put("contourpy-");
    py.runPython("import importlib; importlib.invalidate_caches()");
    assert.strictEqual(late(), false, "installed, not imported");
    py.runPython("import contourpy");
    assert.strictEqual(late(), true, "imported");
    py.runPython("import sys\nfor n in [n for n in sys.modules if n.startswith('contourpy')]: del sys.modules[n]");
    assert.strictEqual(late(), true, "Python forgetting it changes nothing");
});

test("a slot the boot freed is never given to the run, and a boot slot written later leaves the worker unsaved", { skip }, async () => {
    const { m, boot } = await fresh();
    assert.ok(describeImage(m, boot), "control");
    assert.ok(m.getEmptyTableSlot() >= boot.layout.table);
    m.wasmTable.set(boot.layout.table, null);
    assert.ok(describeImage(m, boot), "past the boot's end is where the image looks");
    m.wasmTable.set(boot.layout.table - 1, null);
    assert.equal(describeImage(m, boot), null);
});

test("a function no library exports leaves the worker unsaved", { skip }, () => {
    const t = maker.m.wasmTable, real = (i) => t.get(i);
    const m = { ...maker.m, wasmTable: { length: t.length + 1, get: (i) => (i === t.length ? () => 1 : real(i)) } };
    assert.strictEqual(describeImage(m, maker.boot), null);
});

test("every use of a lost object throws, and the reads Pyodide makes first do not", () => {
    const o = lostRef();
    for (const use of [() => o.x, () => { o.x = 1; }, () => o(), () => new o(), () => "x" in o, () => Object.keys(o), () => { delete o.x; }]) assert.throws(use, /was not restored/);
    assert.strictEqual(o.then, undefined);
});
