// python-name-record.test.mjs — which names each cell of a run set or removed, as the real Python worker records it.
//
// The real python-worker.ts under a fake `self` with the real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it), as
// tests/python-worker-bridges.test.mjs boots it. Every row that can runs its cells approved and inside the dialect.
// The record is display only (docs/spec/CELL_FACTS.md); who stores it and draws it is tested with those.
import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { armFileGuard } from "./helpers-fileguard.mjs";
import { PY_RESERVED_NAMES } from "../src/python/python-env.ts";

// The same gap python-bench-stop's header names: `before()` boots real Pyodide and can block this thread, where
// no test timeout can fire. Armed at module load so the boot is covered (helpers-fileguard.mjs).
const disarmFileGuard = armFileGuard({ label: "python-name-record" });

const DIST = path.resolve(import.meta.dirname, "../dist");
const hasPyodide = fs.existsSync(path.join(DIST, "pyodide", "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let shim = null;
const posted = [];
let handler = null;
let nextId = 1;

before(async () => {
    if (!hasPyodide) return;
    // Pyodide in Node wants a filesystem path where the worker hands it a URL, so the worker is pointed at a stand-in
    // `pyodide/pyodide.mjs` that forwards to the real one with the path (nothing else about the runtime is faked).
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-worker-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(path.join(DIST, "pyodide") + "/")}, packageBaseUrl: ${JSON.stringify(path.join(DIST, "pyodide") + "/")} });\n`);
    // Inherits the realm's intrinsics: the TypeScript loader reads them off `self` when it compiles the worker's imports.
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m) => { posted.push(m); },
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
}, { timeout: 180000 });

after(() => {
    disarmFileGuard();
    if (shim) fs.rmSync(shim, { recursive: true, force: true });
});

/** Post one cell the way the offscreen document does and wait for the worker's answer to it. */
async function cell(code, extra = {}) {
    const id = nextId++;
    handler({ data: { id, code, image: null, hardened: true, tables: null, ...extra } });
    for (let i = 0; i < 6000; i++) {
        const done = posted.find((m) => m.id === id && typeof m.ok === "boolean");
        if (done) return done;
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id);
}

/** Run cells in one run and give each answer's record. */
async function records(run, cells, extra = {}) {
    const out = [];
    for (const c of cells) {
        const r = await cell(c, { run, ...extra });
        assert.equal(r.notInDialect, undefined, `${c}: ${r.notInDialect}`);
        assert.equal(r.ok, true, `${c}: ${JSON.stringify(r)}`);
        out.push(r.names);
    }
    return out;
}
const sorted = (r) => r && { ...r, set: [...r.set].sort(), gone: [...r.gone].sort() };
const T = { skip, timeout: 180000 };

// --- what a record holds ---

for (const inside of [false, true]) {
    const how = inside ? "inside" : "approved", extra = { inside };
    test(`${how}: a record names what the cell set and removed, and nothing for a cell that changed no name`, T, async () => {
        const got = await records(`rec-${how}`, ["a = [1]\nb = [2]", "len(a)", "a = [3]\nimport math as m", "del b", "result = 7", "_p = 5"].filter((c) => !inside || !c.startsWith("del")), extra);
        const want = [
            { set: ["a", "b"], gone: [] }, { set: [], gone: [] }, { set: ["a", "m"], gone: [] }, { set: [], gone: ["b"] },
            // The wrapper resets `result` before every cell, and a name that starts with "_" is ours.
            { set: [], gone: [] }, { set: [], gone: [] },
        ];
        // Inside, `del` of an earlier cell's name is an error today (#2745), so only the approved path has one.
        assert.deepEqual(got.map(sorted), want.filter((w) => !inside || !w.gone.length));
    });

    test(`${how}: a cell that raises records the names it kept`, T, async () => {
        const r = await cell("x = [1]\ny = x[5]", { run: `raise-${how}`, ...extra });
        assert.match(r.error, /IndexError/);
        // Inside, a cell that raises keeps none of its names; approved, it keeps those set before the error.
        assert.deepEqual(r.names, { set: inside ? [] : ["x"], gone: [] });
        const next = await cell("1 + 1", { run: `raise-${how}`, ...extra });
        assert.deepEqual(next.names, { set: [], gone: [] });
    });

    test(`${how}: names that Python gives a prototype's word are plain names`, T, async () => {
        const [r] = await records(`proto-${how}`, ["constructor = [1]\ntoString = [2]"], extra);
        assert.deepEqual(sorted(r), { set: ["constructor", "toString"], gone: [] });
    });
}

test("a refused inside try gives no record, and its approved run is recorded with nothing unsure", T, async () => {
    const run = "refused";
    await records(run, ["a = [1]"]);
    const code = "b = [2]\nimport socket";
    const tried = await cell(code, { run, inside: true });
    assert.ok(tried.notInDialect, "positive control: the try is refused");
    assert.equal(tried.names, undefined);
    assert.deepEqual(sorted((await records(run, [code]))[0]), { set: ["b", "socket"], gone: [] });
});

test("the names the setup binds are the reserved list, and it binds them again before the next cell", T, async () => {
    // Everything a cell can be given: an image (one pixel) and the wire `ml` calls through.
    const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
    const found = await cell("','.join(k for k in globals() if k[:1] != '_')", { run: "bound", image, wire: true });
    assert.equal(found.ok, true, found.error);
    assert.deepEqual(String(found.value).split(",").sort(), [...PY_RESERVED_NAMES].sort());
    const run = "rebound";
    assert.deepEqual((await records(run, ["pd = 3\nnp = 4"])).map(sorted), [{ set: ["np", "pd"], gone: [] }]);
    const next = await cell("type(pd).__name__ + type(np).__name__", { run });
    assert.equal(next.value, "modulemodule", JSON.stringify(next));
    assert.deepEqual(next.names, { set: [], gone: [] });
    // The image's names are bound again only by a cell that has one.
    await records(run, ["H = 3"]);
    assert.equal((await cell("H", { run })).value, 3);
    assert.equal((await cell("H", { run, image })).value, 1);
});

test("a cell of no run has no record", T, async () => {
    const r = await cell("a = 1");
    assert.equal(r.ok, true, r.error);
    assert.equal(r.names, undefined);
});

test("a name absent from the source is counted, never written down", T, async () => {
    const [r] = await records("others", ["seen = [1]\nglobals()['hid' + 'den'] = [2]\nglobals()['not a name'] = [3]"]);
    assert.deepEqual(r, { set: ["seen"], gone: [], others: 2 });
});

test("past 128 names or 4,096 characters the rest are counted in cut; past the walk limit there is no record", T, async () => {
    const [many] = await records("cut-count", [Array.from({ length: 130 }, (_, i) => `n${i} = [${i}]`).join("\n")]);
    assert.equal(many.set.length, 128);
    assert.equal(many.cut, 2);
    const long = (i) => `${"x".repeat(110)}${String(i).padStart(3, "0")}`;
    const [chars] = await records("cut-chars", [Array.from({ length: 60 }, (_, i) => `${long(i)} = [${i}]`).join("\n") + `\n${"y".repeat(121)} = [1]`]);
    assert.ok(JSON.stringify([...chars.set, ...chars.gone]).length <= 4_096 + 2);
    assert.equal(chars.set.length + chars.cut, 61);
    assert.ok(!chars.set.some((n) => n.startsWith("y")), "a name past 120 characters is left out");
    const [alone] = await records("cut-one", [`${"y".repeat(121)} = [1]`]);
    assert.deepEqual(alone, { set: [], gone: [], cut: 1 });
    const [past, after] = await records("walk", ["for i in range(20001): globals()['k%d' % i] = i", "z = [1]"]);
    assert.equal(past, undefined);
    assert.equal(after, undefined);
});

// --- unsure: the namespace changed between two cells ---

test("late code of an earlier cell changes no name and sets nothing unsure", T, async () => {
    const run = "late";
    const late = "import asyncio\nv = [1]\nasync def f():\n    global v\n    await asyncio.sleep(0.05)\n    v = [2]\n_t = asyncio.ensure_future(f())\nasyncio.get_running_loop().call_later(0.05, lambda: globals().update(v=[3]))";
    await records(run, [late]);
    await new Promise((r) => setTimeout(r, 200));
    const r = await cell("v[0]", { run });
    assert.equal(r.value, 1, "the late code did not run");
    assert.deepEqual(r.names, { set: [], gone: [] });
});

// --- the comparison changes nothing of a cell ---

test("a value the next cell drops is freed: the comparison keeps numbers, not the value", T, async () => {
    const [, freed] = await records("freed", ["import weakref, gc\nclass V: pass\nv = V()\nw = weakref.ref(v)", "del v\ngc.collect()\nfree = w() is None"]);
    assert.deepEqual(sorted(freed), { set: ["free"], gone: ["v"] });
    assert.equal((await cell("free", { run: "freed" })).value, true);
});

test("a cell finds nothing of the recorder in its namespace, inside or approved", T, async () => {
    for (const inside of [false, true]) {
        const run = `hidden-${inside}`;
        await records(run, ["a = [1]"], { inside });
        const r = await cell("sorted(k for k in globals() if 'snap' in k or 'record' in k or 'before' in k)", { run });
        assert.deepEqual(r.value, []);
    }
});
