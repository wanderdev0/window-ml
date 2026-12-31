// python-start-packages.test.mjs — every test interpreter loads the packages the worker loads, from the same function.
// What a value is stored as depends on which packages are there: with pyarrow loaded, pandas keeps text in its arrays.

import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

/** A `loadPackage` call that names pandas or the start-up list itself. */
const OWN_LIST = /\.loadPackage\(\s*(?:\[[^\]]*["'](?:pandas|numpy)["']|["'](?:pandas|numpy)["']|PY_PACKAGE_LOADS)/;

// --- one list, loaded one way ---

test("the worker loads its start-up packages through startPackages and nowhere else", () => {
    const src = read("src/python/python-worker.ts");
    assert.strictEqual(src.match(/\bstartPackages\(py\b/g)?.length, 1);
    assert.ok(!OWN_LIST.test(src));
});

test("the worker loads its lazy packages at the start one at a time, through loadInOrder", () => {
    // `complete()` keeps a `loadPackage(PY_LAZY_LOADS)` of its own, for a worker that did not load them at its start.
    const boot = read("src/python/python-worker.ts").match(/await startPackages\(py, async \(\) => \{[\s\S]*?\n {8}\}\);/)?.[0] ?? "";
    assert.strictEqual(boot.match(/await loadInOrder\(py, PY_LAZY_LOADS\)/g)?.length, 1);
    assert.ok(!/\bpy\.loadPackage\(/.test(boot.replace(/^\s*\/\/.*$/gm, "")));
});

test("no test interpreter loads numpy or pandas from a list of its own", () => {
    // The red-team files are changed by whoever owns them.
    const files = fs.readdirSync(path.join(ROOT, "tests")).filter((f) => /\.test\.m?js$/.test(f) && !f.includes("redteam"));
    const own = files.filter((f) => f !== path.basename(import.meta.filename) && OWN_LIST.test(read(`tests/${f}`)));
    assert.deepStrictEqual(own, [], "load them with startPackages(py), src/python/python-env.ts");
});

test("the scan sees each way of naming a list", () => {
    for (const s of [`py.loadPackage(["numpy", "pandas"])`, `own.loadPackage(["pillow", 'pandas'])`, `py.loadPackage("numpy")`, `py.loadPackage(PY_PACKAGE_LOADS)`])
        assert.ok(OWN_LIST.test(s), s);
    for (const s of [`py.loadPackage("sympy")`, `py.loadPackage(["jedi"])`]) assert.ok(!OWN_LIST.test(s), s);
});
