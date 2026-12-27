// e2e-host-specs.test.mjs — the e2e specs that need a real process host all run in CI's host job (scripts/host-specs.mjs):
// the list has every one of them, and a skipped test there is a failure.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HOST_MARKER, hostSpecs, reportProblem, skippedTests } from "../scripts/host-specs.mjs";

const ROOT = path.resolve(import.meta.dirname, ".."), E2E = path.join(ROOT, "tests", "e2e"), SCRIPT = path.join(ROOT, "scripts", "host-specs.mjs");
const read = (f) => fs.readFileSync(path.join(E2E, f), "utf8");
const folder = (t, files) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wml-host-specs-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
    return dir;
};

// --- the list and the specs cannot drift apart ---

test("every spec that takes the host from its helper is in the list, and every listed spec takes it", () => {
    const takesHost = fs.readdirSync(E2E).filter((f) => f.endsWith(".spec.mjs") && /^import\b.*from "\.\/native-host\.mjs"|^import\b.*\bWMLHOST\b/m.test(read(f))).sort();
    assert.ok(takesHost.length >= 7, `${takesHost.length} specs take the host`);
    assert.deepEqual(hostSpecs(), takesHost.map((f) => `tests/e2e/${f}`));
});

test("the marker is a test.skip that names wmlhost, and not a comment, another skip or a helper file", (t) => {
    for (const line of ['    test.skip(!BIN, "no built wmlhost: run it");', "    test.skip(!WMLHOST, NO_WMLHOST);", 'test.skip(!BIN, "needs wmlhost");']) assert.match(`a\n${line}\nb`, HOST_MARKER);
    for (const line of ["// test.skip(!BIN, wmlhost)", "test.skip(!HAS_PYODIDE, NO_PYODIDE);", "// Skips without a built `wmlhost`."]) assert.doesNotMatch(`a\n${line}\nb`, HOST_MARKER);
    const skip = 'test.skip(!BIN, "no wmlhost");\n', dir = folder(t, { "b.spec.mjs": skip, "a.spec.mjs": skip, "helpers.mjs": skip, "c.spec.mjs": "test.skip(!X, 1);\n" });
    assert.deepEqual(hostSpecs(dir), ["tests/e2e/a.spec.mjs", "tests/e2e/b.spec.mjs"]);
});

// --- a skip, or nothing run, is a failure ---

test("a report with a skipped test is a failure that names it, and so is one where nothing ran", () => {
    const report = (stats, status) => ({ stats, suites: [{ file: "x.spec.mjs", specs: [], suites: [{ title: "group", specs: [{ title: "needs a host", tests: [{ status }] }] }] }] });
    assert.equal(reportProblem(report({ expected: 1, skipped: 0 }, "expected")), null);
    assert.equal(reportProblem(report({ expected: 0, flaky: 1, skipped: 0 }, "flaky")), null);
    assert.equal(reportProblem(report({ expected: 4, skipped: 1 }, "skipped")), "1 test(s) skipped, and this job has everything they need:\n  x.spec.mjs: needs a host");
    for (const empty of [report({ expected: 0, skipped: 0 }, "expected"), {}, null]) assert.equal(reportProblem(empty), "no test ran");
});

test("a test parked with test.fixme is named and does not fail the run, unless something else skipped it too", () => {
    const report = (...types) => ({ stats: { expected: 1, skipped: 1 }, suites: [{ file: "x.spec.mjs", specs: [{ title: "parked", tests: [{ status: "skipped", annotations: types.map((type) => ({ type })) }] }] }] });
    assert.deepEqual(skippedTests(report("fixme")), { parked: ["x.spec.mjs: parked"], missing: [] });
    assert.equal(reportProblem(report("fixme")), null);
    for (const types of [["skip"], ["fixme", "skip"], []]) assert.match(reportProblem(report(...types)), /^1 test\(s\) skipped[^]*x\.spec\.mjs: parked$/);
});

test("the parked tests of the listed specs are exactly these: name a new one here, with what it waits for", () => {
    const parked = hostSpecs().flatMap((f) => [...fs.readFileSync(path.join(ROOT, f), "utf8").matchAll(/\btest(?:\.describe)?\.fixme\((?:\s*(["'`])(.*?)\1)?/g)].map((m) => `${path.basename(f)}: ${(m[2] ?? "").split(" ")[0]}`));
    // S1 waits for plan (B) of a detached cell's asks, which rewrites it.
    assert.deepEqual(parked, ["task-ask-policy.spec.mjs: S1"]);
});

test("the command line: the list, a good and a bad report, no report, and a wrong call", (t) => {
    const dir = folder(t, { "good.json": '{"stats":{"expected":2,"skipped":0}}', "bad.json": '{"stats":{"expected":2,"skipped":1}}' });
    const go = (...args) => { const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" }); return [r.status, r.stdout.trim().split("\n"), r.stderr]; };
    assert.deepEqual(go("list"), [0, hostSpecs(), ""]);
    assert.deepEqual(go("check", path.join(dir, "good.json")).slice(0, 2), [0, ["0 test(s) parked with test.fixme"]]);
    for (const [args, said] of [[["check", path.join(dir, "bad.json")], /1 test\(s\) skipped/], [["check", path.join(dir, "none.json")], /cannot read the report/], [["check"], /usage/], [[], /usage/]]) {
        const [code, , err] = go(...args);
        assert.equal(code, 1); assert.match(err, said);
    }
});
