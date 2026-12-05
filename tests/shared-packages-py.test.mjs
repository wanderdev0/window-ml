// shared-packages-py.test.mjs — the installed packages are read-only to a cell and show at `/shared/packages/`
// (FILE_ATTACHMENTS.md, "`/shared/packages/`"): a cell's write, create, rename, delete or mode change under the tree
// fails with EROFS and the path, and a module a cell could have written there is never library code to the bridge gate.
//
// Real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it), booted in the readonly worker's order: packages, their
// `prepare`, `lockdownReadonly`, then cells through `wrapUserCode`. Its own file because `lockdown()` is once per realm.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { wrapUserCode, injectInputs } from "../src/python/python-runtime.ts";
import { lockdownReadonly } from "../src/python/lockdown.ts";
import { PY_PACKAGE_LOADS, PY_STARTUP_PREPARE } from "../src/python/python-env.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let py = null;
/** The harness module `lockdownReadonly` captured at boot; re-bound into every cell by `injectInputs`. */
let harness = null;
/** The bridge lift `lockdownReadonly` returned. */
let bridges = null;
/** `site.getsitepackages()[0]` as the worker reads it at boot. */
let sitePackages = "";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    py.setStdout({ batched: () => {} });
    py.setStderr({ batched: () => {} });
    await py.loadPackage(PY_PACKAGE_LOADS);
    if (PY_STARTUP_PREPARE) py.runPython(PY_STARTUP_PREPARE);
    sitePackages = String(py.runPython("import site\nsite.getsitepackages()[0]"));
    ({ harness = null, bridges } = await lockdownReadonly(py, {}));
}, { timeout: 180000 });

/** Run one approved cell the way the readonly worker does. `{ error, value }`. */
async function cell(code) {
    injectInputs(py.globals, null, harness);
    await py.runPythonAsync(wrapUserCode(code, true));
    const err = py.globals.get("_err");
    const jr = py.globals.get("_json_result");
    let value;
    try { value = JSON.parse(jr); } catch { value = jr === undefined ? null : String(jr); }
    return { error: err ? String(err) : null, value };
}

/** A cell's attempt as Python: the errno's name it raised, or "ok". */
const attempt = (body) => `import errno as _e\ntry:\n${body.split("\n").map((l) => "    " + l).join("\n")}\n    _r = "ok"\nexcept OSError as _x:\n    _r = _e.errorcode.get(_x.errno, str(_x.errno)) + ":" + str(_x.filename)\n_r`;

// --- the premise: today a cell writes into site-packages, and the gate reads what it wrote as library -----------------

test("a cell cannot create a file in site-packages: EROFS naming the path", { skip }, async () => {
    const target = `${sitePackages}/_wml_probe_write.py`;
    const r = await cell(attempt(`open(${JSON.stringify(target)}, "w").write("X = 1\\n")`));
    assert.equal(r.error, null, `setup: the cell ran, got ${r.error}`);
    assert.equal(r.value, `EROFS:${target}`, `a cell's write under site-packages must fail with EROFS and the path, got ${r.value}`);
});

test("a module a cell writes into site-packages is not library code to the bridge gate", { skip }, async () => {
    // The gate answers a bridge lookup from a frame compiled from a file under the stdlib's directory, site-packages
    // included, while it runs its own import (`<module>`). So a module the cell wrote there would import `js` at import
    // time and hand it back. With the tree read-only the write fails and the import finds nothing.
    const name = "_wml_probe_gate";
    const r = await cell(`${attempt(`open(${JSON.stringify(`${sitePackages}/${name}.py`)}, "w").write("import js\\nX = js.Object\\n")`)}
import importlib
importlib.invalidate_caches()
try:
    m = importlib.import_module(${JSON.stringify(name)})
    _got = "reached:" + type(m.X).__name__
except ImportError as _x:
    _got = "refused:" + type(_x).__name__
[_r, _got]`);
    assert.equal(r.error, null, `setup: the cell ran, got ${r.error}`);
    assert.deepEqual(r.value, [`EROFS:${sitePackages}/${name}.py`, "refused:ModuleNotFoundError"], `the planted module must neither be written nor reach js, got ${JSON.stringify(r.value)}`);
});
