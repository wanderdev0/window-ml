// shared-packages-full-py.test.mjs — in the full worker the installed packages move to `/shared/packages` but stay
// writable, and what a listing shows agrees: write bits in `stat`, and a write succeeds (FILE_ATTACHMENTS.md,
// "`/shared/packages/`", the full worker's departure). A full cell holds `js` and with it the FS, so a mark there would
// claim nothing.
//
// Real Pyodide in Node (`dist/pyodide/`, self-SKIPS without it), booted in the full worker's order: packages,
// `sharePackages` unmarked, no lockdown. Its own file because the readonly file's `lockdown()` freezes its realm.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { sharePackages, SHARED_PACKAGES } from "../src/python/shared-packages.ts";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));
const skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

let py = null;

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    py.setStdout({ batched: () => {} });
    py.setStderr({ batched: () => {} });
    await py.loadPackage(PY_PACKAGE_LOADS);
    sharePackages(py, String(py.runPython("import site\nsite.getsitepackages()[0]")), false);
}, { timeout: 180000 });

// --- the full worker: moved, not marked, and the listing says so -----------------------------------------------------

test("the full worker's tree is at /shared/packages, shows its write bits, and a write there succeeds", { skip }, () => {
    const r = py.runPython(`import os, stat, json, six
p = ${JSON.stringify(`${SHARED_PACKAGES}/_wml_full.py`)}
modes = [stat.S_IMODE(os.stat(x).st_mode) & 0o222 != 0 for x in (${JSON.stringify(`${SHARED_PACKAGES}/six.py`)}, ${JSON.stringify(SHARED_PACKAGES)})]
open(p, "w").write("X = 1\\n")
wrote = open(p).read() == "X = 1\\n"
os.remove(p)
json.dumps([six.__file__, modes, os.access(${JSON.stringify(SHARED_PACKAGES)}, os.W_OK), wrote])`);
    assert.deepEqual(JSON.parse(r), [`${SHARED_PACKAGES}/six.py`, [true, true], true, true]);
});

test("no run reaches the full worker: nothing in src/ sends `hardened: false`, so the departure line still holds", () => {
    // FILE_ATTACHMENTS.md's departure rests on this: the day a run can reach the full worker, revisit that line.
    const found = [];
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else if (/\.(ts|tsx|mjs|js)$/.test(e.name) && /hardened\s*:\s*false/.test(fs.readFileSync(p, "utf8"))) found.push(p);
        }
    };
    walk(path.resolve(import.meta.dirname, "../src"));
    assert.deepEqual(found, []);
});
