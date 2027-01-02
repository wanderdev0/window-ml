// python-build-files.test.mjs — every byte of ours a Python worker starts from is in the list a saved state is bound to (scripts/gen-python-build.mjs, docs/spec/PYTHON_SNAPSHOT.md, Conditions 2).

// The rows skip themselves without `dist/pyodide`.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { PYTHON_BUILD_FILES } from "../scripts/gen-python-build.mjs";

const ROOT = path.resolve(import.meta.dirname, ".."), DIST = path.join(ROOT, "dist");
const skip = fs.existsSync(path.join(DIST, "pyodide/pyodide.mjs")) ? false : "no dist/pyodide";
const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(path.join(DIST, f))).digest("hex");

test("the build's own list holds each file's hash as it is in the build", { skip }, () => {
    const row = JSON.parse(fs.readFileSync(path.join(DIST, "python-build.json"), "utf8"));
    assert.deepEqual(Object.keys(row), PYTHON_BUILD_FILES);
    for (const f of PYTHON_BUILD_FILES) assert.equal(row[f], sha(f), f);
});

test("every file a worker's start reads is in the list, or is a wheel whose hash the listed lock holds", { skip, timeout: 200_000 }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wml-reads-"));
    try {
        const log = path.join(tmp, "reads"), steps = path.join(tmp, "steps.json");
        fs.writeFileSync(steps, JSON.stringify([{ code: "import numpy, pandas, matplotlib.pyplot, scipy.stats, sympy, PIL\n1" }]));
        const out = execFileSync(process.execPath, ["--import", "tsx", "--import", path.join(ROOT, "tests/fixtures/log-dist-reads.mjs"), path.join(ROOT, "tests/fixtures/snapshot-worker-driver.mjs"), steps], { cwd: ROOT, env: { ...process.env, WML_READ_LOG: log }, encoding: "utf8", maxBuffer: 1 << 26, timeout: 170_000 });
        assert.match(out, /SNAPSHOT-DRIVER \[\{.*"ok":true/, "positive control: the worker started and ran a cell");
        const read = [...new Set(fs.readFileSync(log, "utf8").trim().split("\n"))], wheels = read.filter((f) => f.endsWith(".whl"));
        const lock = Object.values(JSON.parse(fs.readFileSync(path.join(DIST, "pyodide/pyodide-lock.json"), "utf8")).packages);
        assert.ok(wheels.length > 5, `wheels read: ${wheels.length}`);
        for (const w of wheels) assert.equal(lock.find((p) => p.file_name === path.basename(w))?.sha256, sha(w), w);
        const rest = read.filter((f) => !f.endsWith(".whl"));
        assert.deepEqual(rest.filter((f) => !PYTHON_BUILD_FILES.includes(f)), [], "read by the start and not in the list");
        // The worker's own source runs here in place of its bundle, which the next row reads.
        assert.deepEqual(PYTHON_BUILD_FILES.filter((f) => f !== "python-worker.js" && !rest.includes(f)), [], "in the list and never read");
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("the worker's bundle names no other file of the build", { skip }, () => {
    const js = fs.readFileSync(path.join(DIST, "python-worker.js"), "utf8");
    const own = fs.readdirSync(DIST).filter((f) => /\.(m?js|wasm|json|zip)$/.test(f) && f !== "python-worker.js");
    assert.ok(js.includes("pyodide/pyodide.mjs"), "positive control: the one it loads is found this way");
    assert.ok(own.length > 10);
    assert.deepEqual(own.filter((f) => js.includes(`"${f}"`) || js.includes(`/${f}`)), []);
});
