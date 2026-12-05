// shared-packages-py.test.mjs — the installed packages are read-only to a cell and show at `/shared/packages/`
// (FILE_ATTACHMENTS.md, "`/shared/packages/`"): a cell's write, create, rename, delete or mode change under the tree
// fails with EROFS and the path. What the bridge gate claims is not this file's: the import routes only
// (PYODIDE_LOCKDOWN.md, step 2).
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

// --- the premise: today a cell writes into site-packages ---------------------------------------------------------

test("a cell cannot create a file in site-packages: EROFS naming the path", { skip }, async () => {
    const target = `${sitePackages}/_wml_probe_write.py`;
    const r = await cell(attempt(`open(${JSON.stringify(target)}, "w").write("X = 1\\n")`));
    assert.equal(r.error, null, `setup: the cell ran, got ${r.error}`);
    assert.equal(r.value, `EROFS:${target}`, `a cell's write under site-packages must fail with EROFS and the path, got ${r.value}`);
});
