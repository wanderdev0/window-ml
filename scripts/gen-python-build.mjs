// gen-python-build.mjs — writes dist/python-build.json: the sha256 of every file of ours the Python sandbox starts from, which a saved state is bound to.
//
// Called by build.mjs once the bundles and the core are in place (src/python/snapshot-build.ts reads it). The wheels are
// named by sha256 in the lock file, and Pyodide checks each against it, so the lock's own hash covers them.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The files the sandbox starts from, relative to the build. */
export const PYTHON_BUILD_FILES = ["python-worker.js", "pyodide/pyodide.mjs", "pyodide/pyodide.asm.mjs", "pyodide/pyodide.asm.wasm", "pyodide/python_stdlib.zip", "pyodide/pyodide-lock.json"];

/** Write the list into a build. A build with no core has no Python, so it gets none. @param dir the build's folder */
export function writePythonBuild(dir) {
    if (!PYTHON_BUILD_FILES.every((f) => existsSync(join(dir, f)))) return;
    const row = Object.fromEntries(PYTHON_BUILD_FILES.map((f) => [f, createHash("sha256").update(readFileSync(join(dir, f))).digest("hex")]));
    writeFileSync(join(dir, "python-build.json"), JSON.stringify(row, null, 1) + "\n");
}
