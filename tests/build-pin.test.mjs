// build-pin.test.mjs — build.mjs refuses a pyodide-core/ whose .pin disagrees with tools/pyodide-dist.json, or whose signal check is not the one it repairs, and a refused build leaves dist/ byte-identical.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { STOP_READ } from "../scripts/stop-glue.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

/** Every file under `dir` as "relative path -> sha256", sorted: what "byte-identical" compares. */
function snapshot(dir) {
    const out = [];
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else out.push(`${path.relative(dir, p)} ${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}`);
        }
    };
    walk(dir);
    return out.sort();
}

/** A copy of this checkout to build in, with an empty pyodide-core/ and a dist/ that holds the previous build's marker. The caller removes it. */
function buildTree() {
    // A copy of the working tree (tracked + untracked, minus ignored), so the real dist/ and pyodide-core/
    // are never touched; node_modules is shared. `--others` matters: a tracked file importing a new
    // untracked one would make esbuild fail before the pin check runs (2026-11-17).
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "build-pin-"));
    const tracked = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 }).stdout.split("\0").filter(Boolean);
    for (const f of tracked) {
        if (!fs.existsSync(path.join(ROOT, f))) continue;
        fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
        fs.copyFileSync(path.join(ROOT, f), path.join(tmp, f));
    }
    fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(tmp, "node_modules"));
    fs.mkdirSync(path.join(tmp, "dist"));
    fs.writeFileSync(path.join(tmp, "dist/marker.txt"), "the previous build\n");
    fs.mkdirSync(path.join(tmp, "pyodide-core"));
    return tmp;
}

// --- the pin check refuses before anything is replaced ---

test("a pyodide-core/ whose .pin disagrees with tools/pyodide-dist.json fails the build, names the mismatch, and leaves dist/ byte-identical", () => {
    const tmp = buildTree();
    try {
        fs.writeFileSync(path.join(tmp, "pyodide-core/pyodide.mjs"), "");
        const pinned = JSON.parse(fs.readFileSync(path.join(tmp, "tools/pyodide-dist.json"), "utf8")).artefact.sha256;
        assert.ok(pinned, "the dist manifest pins a sha256, or the check has nothing to compare");
        const wrong = "0".repeat(64);
        assert.notEqual(wrong, pinned);
        fs.writeFileSync(path.join(tmp, "pyodide-core/.pin"), `pyodide-core.tar.gz ${wrong}\n`);

        const before = snapshot(path.join(tmp, "dist"));
        const r = spawnSync(process.execPath, ["build.mjs"], { cwd: tmp, encoding: "utf8", timeout: 240000 });
        assert.notEqual(r.status, 0, "the build fails");
        const out = r.stdout + r.stderr;
        assert.ok(out.includes(`holds sha256 ${wrong}`) && out.includes(`pins ${pinned}`), `the mismatch is named:\n${out.slice(-600)}`);
        assert.deepEqual(snapshot(path.join(tmp, "dist")), before, "dist/ is byte-identical");
        assert.equal(fs.existsSync(path.join(tmp, "dist.stage")), false, "the stage is cleaned up");
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

// --- the signal check the build repairs (scripts/stop-glue.mjs) ---

test("a core whose signal check is missing, or there twice, fails the build, names the file and the command, and leaves dist/ byte-identical", () => {
    const tmp = buildTree();
    try {
        const core = path.join(tmp, "pyodide-core"), sha = JSON.parse(fs.readFileSync(path.join(tmp, "tools/pyodide-dist.json"), "utf8")).artefact.sha256;
        for (const f of ["pyodide.mjs", "pyodide.asm.wasm", "python_stdlib.zip"]) fs.writeFileSync(path.join(core, f), "");
        fs.copyFileSync(path.join(ROOT, "node_modules/pyodide/pyodide-lock.json"), path.join(core, "pyodide-lock.json"));
        fs.writeFileSync(path.join(core, ".pin"), `pyodide-core.tar.gz ${sha}\n`);
        const before = snapshot(path.join(tmp, "dist"));
        for (const times of [0, 2]) {
            fs.writeFileSync(path.join(core, "pyodide.asm.mjs"), `a();${STOP_READ.repeat(times)}b();`);
            const r = spawnSync(process.execPath, ["build.mjs"], { cwd: tmp, encoding: "utf8", timeout: 240000 });
            const out = r.stdout + r.stderr;
            assert.notEqual(r.status, 0, `${times} times: the build fails`);
            assert.ok(out.includes(`pyodide-core/pyodide.asm.mjs: the signal check`) && out.includes(`is there ${times} times, not once`) && out.includes("npm run fetch-pyodide"), `${times} times is named:\n${out.slice(-600)}`);
            assert.deepEqual(snapshot(path.join(tmp, "dist")), before, `${times} times: dist/ is byte-identical`);
        }
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
