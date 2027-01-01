// python-load-order.test.mjs — how the sandbox starts so that two starts can have one memory layout: packages loaded one
// at a time with dependencies first, and a hash seed drawn for each start (docs/spec/PYTHON_SNAPSHOT.md, Conditions 9, 10).
// The rows that need real Pyodide skip without dist/pyodide.

import "./no-cdn-fetch.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { drawHashSeed, loadInOrder, loadOrder, pinEnvironment, pyodideLoadOptions, startPackages, PY_LAZY_LOADS, PY_PACKAGE_LOADS, PYTHON_ENV } from "../src/python/python-env.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

/** An interpreter that records its `loadPackage` calls; `fail` names packages that do not load, as Pyodide has it: no throw. */
function recorder(packages, fail = []) {
    const calls = [], loadedPackages = {};
    let running = 0;
    return {
        calls, loadedPackages, _api: { lockfile: { packages } },
        async loadPackage(name) {
            assert.equal(running++, 0, "one load at a time");
            calls.push(name);
            await new Promise((r) => setImmediate(r));
            if (!fail.includes(name)) loadedPackages[name] = "default channel";
            running--;
        },
    };
}
const LOCK = { a: { depends: ["b", "C"] }, b: { depends: ["c"] }, c: { depends: [] }, d: { depends: ["a"] }, x: { depends: ["y"] }, y: { depends: ["x"] } };

// --- the order ---

test("load order: each package after what it depends on, none twice, names in the lock file's case", () => {
    assert.deepEqual(loadOrder(LOCK, ["D", "b", "a"]), ["c", "b", "a", "d"]);
    assert.deepEqual(loadOrder(LOCK, []), []);
});

test("load order: a dependency cycle ends, and a name the lock file does not list is kept, `constructor` included", () => {
    assert.deepEqual(loadOrder(LOCK, ["x"]), ["y", "x"]);
    assert.deepEqual(loadOrder(LOCK, ["nope", "constructor", "c"]), ["nope", "constructor", "c"]);
});

test("load order: one call per package, each finished before the next starts", async () => {
    const py = recorder(LOCK);
    await loadInOrder(py, ["d"]);
    assert.deepEqual(py.calls, ["c", "b", "a", "d"]);
});

test("load order: a package that fails to load mid-sequence does not stop the ones after it", async () => {
    const py = recorder(LOCK, ["b"]);
    await loadInOrder(py, ["d"]);
    assert.deepEqual(py.calls, ["c", "b", "a", "d"]);
    assert.deepEqual(Object.keys(py.loadedPackages), ["c", "a", "d"]);
});

test("load order: the start-up packages load one per call in load order, all before `placed` runs", async () => {
    const packages = Object.fromEntries(PY_PACKAGE_LOADS.map((name) => [name, { depends: ["dep"] }]));
    packages.dep = { depends: [] };
    const py = { ...recorder(packages), runPython() {} };
    let before;
    await startPackages(py, () => { before = [...py.calls]; });
    assert.deepEqual(before, ["dep", ...PY_PACKAGE_LOADS]);
    assert.deepEqual(before, loadOrder(packages, PY_PACKAGE_LOADS));
    assert.deepEqual(py.calls, before, "nothing loads after `placed`");
});

test("load order: for the shipped lock file, every start-up package comes after all of its dependencies", { skip }, () => {
    const { packages } = JSON.parse(fs.readFileSync(path.join(PYODIDE_DIR, "pyodide-lock.json"), "utf8"));
    const order = loadOrder(packages, [...PY_PACKAGE_LOADS, ...PY_LAZY_LOADS]);
    assert.equal(new Set(order).size, order.length);
    for (const name of [...PY_PACKAGE_LOADS, ...PY_LAZY_LOADS]) assert.ok(order.includes(name), name);
    for (const [i, name] of order.entries()) for (const d of packages[name].depends) assert.ok(order.indexOf(d.toLowerCase()) < i && order.includes(d.toLowerCase()), `${d} before ${name}`);
});

// --- the hash seed ---

test("hash seed: drawn for each start, 1 to 2^32-1, and a drawn 0 is drawn again", (t) => {
    const drawn = Array.from({ length: 200 }, () => drawHashSeed());
    for (const n of drawn) assert.ok(Number.isInteger(n) && n >= 1 && n <= 0xffffffff, String(n));
    assert.ok(new Set(drawn).size > 190, "not a constant");
    const next = [0, 0, 7];
    t.mock.method(crypto, "getRandomValues", (a) => { a[0] = next.shift(); return a; });
    assert.equal(drawHashSeed(), 7);
});

test("hash seed: the load options carry a new seed each time, and a given one as given", () => {
    const a = pyodideLoadOptions("/p/"), b = pyodideLoadOptions("/p/");
    assert.notEqual(a.env.PYTHONHASHSEED, b.env.PYTHONHASHSEED);
    assert.deepEqual(pyodideLoadOptions("/p/", 41), { indexURL: "/p/", packageBaseUrl: "/p/", env: { PYTHONHASHSEED: "41" } });
});

test("hash seed: the interpreter hashes by it, two starts differ, and no cell can read it from the environment", { skip, timeout: 120000 }, async () => {
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    const start = async (seed) => {
        const py = await loadPyodide({ ...pyodideLoadOptions(PYODIDE_DIR + "/", seed), stdout: () => {}, stderr: () => {} });
        pinEnvironment(py);
        return JSON.parse(py.runPython("import os, json, sys; json.dumps([hash('window'), dict(os.environ), sys.flags.hash_randomization])"));
    };
    const [one, same, other, fresh] = [await start(41), await start(41), await start(42), await start()];
    assert.equal(one[0], same[0]);
    assert.notEqual(one[0], other[0]);
    assert.notEqual(fresh[0], one[0]);
    for (const [, env, randomised] of [one, other, fresh]) {
        assert.deepEqual(env, { ...PYTHON_ENV });
        assert.equal(randomised, 1);
    }
});
