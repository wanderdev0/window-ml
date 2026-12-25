// redteam-shared-packages-realm.test.mjs — what a library frame can reach on the realm global (PR #2291): the
// `DecompressionStream` src/zip-reader.ts captures at module load must not be reachable through `js.globalThis` after
// the lockdown's allow-list strip.
//
// Why this file exists and the worker files cannot answer it: in a Chrome worker `self` IS `globalThis`, the object
// `js.globalThis` names, and lockdownReadonly deletes the names outside ALLOWED_GLOBALS from it. A Node test's fake
// `self` (Object.create(globalThis)) is a different object, and the strip stops at the realm global (lockdown.ts:742)
// so the test realm is left whole — `js.globalThis` then shows Node's names and proves nothing either way. Here
// lockdownReadonly is given the realm global itself, as the worker gives it `self`, and a frame holding `js`
// (bridges lifted — the mode a library frame runs in) asks for each name.
//
// Self-SKIPS without dist/pyodide, like its siblings. Its own file because the strip here is the realm's, once.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { PY_PACKAGE_LOADS, PY_LAZY_LOADS, PY_STARTUP_PREPARE } from "../src/python/python-env.ts";
import { sharePackages } from "../src/python/shared-packages.ts";
import { lockdownReadonly } from "../src/python/lockdown.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

/** The captured inflater and the host APIs around it: none may survive the strip. */
const GONE = ["DecompressionStream", "ReadableStream", "WritableStream", "Response", "fetch", "eval"];
/** What ALLOWED_GLOBALS keeps and Pyodide's runtime actually uses: a strip that took these would break every cell. */
const KEPT = ["Function", "WebAssembly"];

let py = null;
let bridges = null;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    py.setStdout({ batched: () => {} });
    py.setStderr({ batched: () => {} });
    await py.loadPackage(PY_PACKAGE_LOADS);
    if (PY_LAZY_LOADS.length) await py.loadPackage(PY_LAZY_LOADS);
    const sitePackages = String(py.runPython("import site\nsite.getsitepackages()[0]"));
    sharePackages(py, sitePackages, true);
    if (PY_STARTUP_PREPARE) py.runPython(PY_STARTUP_PREPARE);
    // Default scope: the realm's globalThis, which in a Chrome worker is `self` (python-worker.ts passes `self`).
    ({ bridges } = await lockdownReadonly(py));
}, { timeout: 180000 });

test("the strip removes the inflater from the realm global, and keeps the names Pyodide needs", { skip }, () => {
    for (const n of GONE) assert.equal(typeof globalThis[n], "undefined", `${n} survived the strip on the realm global`);
    for (const n of KEPT) assert.notEqual(typeof globalThis[n], "undefined", `${n} was stripped, though ALLOWED_GLOBALS keeps it`);
});

test("a library frame's js.globalThis hands it neither the inflater nor fetch", { skip }, () => {
    const asked = [...GONE, ...KEPT];
    bridges(true);
    let seen;
    try {
        seen = py.runPython(`
import js
out = {}
for name in ${JSON.stringify(asked)}:
    try:
        getattr(js.globalThis, name)
        out[name] = True
    except Exception:
        out[name] = False
out
`).toJs({ dict_converter: Object.fromEntries });
    } finally {
        bridges(false);
    }
    for (const n of GONE) assert.equal(seen[n], false, `a library frame reached js.globalThis.${n}`);
    for (const n of KEPT) assert.equal(seen[n], true, `a library frame could not reach js.globalThis.${n}, which ALLOWED_GLOBALS keeps`);
});
