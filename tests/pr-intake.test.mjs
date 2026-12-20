// pr-intake.test.mjs — the decisions of scripts/pr-intake.mjs over plain data: file class, closing keywords, the verdict
// among posts, CI state, the arm line, the exit code and the board row. No gh, no git.

import { test } from "node:test";
import assert from "node:assert/strict";

const m = await import("../scripts/pr-intake.mjs");

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), D = "d".repeat(40);

// --- the file class ---

test("a PR is exactly one class", () => {
    assert.equal(m.classifyFiles(["docs/dev/x.md", "README.md"]), "docs-only");
    assert.equal(m.classifyFiles(["notes.md"]), "docs-only");
    assert.equal(m.classifyFiles(["tests/a.test.mjs", "tests/fixtures/b.mjs"]), "tests-only");
    assert.equal(m.classifyFiles(["docs/a.md", "tests/a.test.mjs", ".claude/skills/x/SKILL.md", "notebooks/n/a.ipynb"]), "no-product");
    assert.equal(m.classifyFiles(["tests/a.test.mjs", "src/a.ts"]), "product");
    assert.equal(m.classifyFiles([]), "product");
});

// --- closing keywords ---

test("a closing keyword near a reference is a hit, in a body or a commit", () => {
    const hits = m.closingKeywordHits([
        { where: "body", text: "Intro\nFixes #12\nmore" },
        { where: "commit abc", text: "the fix is in, see #7" },
        { where: "commit def", text: "Closed. See #9" },
        { where: "commit ghi", text: "prefix #3 and unfixed #4" },
        { where: "commit jkl", text: "RESOLVES: the thing, #5" },
    ]);
    assert.deepEqual(hits.map((h) => [h.where, h.line]), [
        ["body", "Fixes #12"],
        ["commit abc", "the fix is in, see #7"],
        ["commit jkl", "RESOLVES: the thing, #5"],
    ]);
});

// --- the verdict ---

const post = (id, created_at, body) => ({ id, created_at, body });
const plain = (sha) => ({ sha, parents: 1 });
const merge = (sha, clean) => ({ sha, parents: 2, clean });

test("a verdict naming the head is ok", () => {
    const v = m.resolveVerdict([post(1, "2026-01-01", `Named ${B}, no change asked.`)], [plain(A), plain(B)], B);
    assert.equal(v.level, "ok");
    assert.equal(v.state, "named");
});

test("a sha in backticks is read as the sha", () => {
    assert.equal(m.resolveVerdict([post(1, "2026-01-01", `Named \`${B}\`, no change asked.`)], [plain(B)], B).level, "ok");
    assert.equal(m.resolveVerdict([post(1, "2026-01-01", `Reviewed at \`${B}\`, change asked.`)], [plain(B)], B).state, "change asked");
});

test("a verdict one clean merge behind the head is ok", () => {
    const v = m.resolveVerdict([post(1, "2026-01-01", `Named ${B}, no change asked.`)], [plain(A), plain(B), merge(C, true)], C);
    assert.equal(v.level, "ok");
});

test("a verdict behind a merge that carries a conflict edit is flagged", () => {
    const v = m.resolveVerdict([post(1, "2026-01-01", `Named ${B}, no change asked.`)], [plain(A), plain(B), merge(C, false)], C);
    assert.equal(v.level, "flag");
    assert.equal(v.state, "none or stale");
    assert.match(v.detail, /conflict edit/);
});

test("a verdict behind an ordinary commit is flagged", () => {
    const v = m.resolveVerdict([post(1, "2026-01-01", `Named ${B}, no change asked.`)], [plain(A), plain(B), plain(C)], C);
    assert.equal(v.level, "flag");
    assert.match(v.detail, /not a merge of main/);
});

test("a change asked after a naming is the verdict", () => {
    const v = m.resolveVerdict([
        post(1, "2026-01-01", `Named ${B}, no change asked.`),
        post(2, "2026-01-02", `Reviewed at ${B}, change asked.`),
    ], [plain(A), plain(B)], B);
    assert.equal(v.level, "flag");
    assert.equal(v.state, "change asked");
});

test("a naming after a change asked is the verdict, and the latest by time wins over list order", () => {
    const v = m.resolveVerdict([
        post(2, "2026-01-03", `Named ${B}, no change asked.`),
        post(1, "2026-01-02", `Reviewed at ${A}, change asked.`),
    ], [plain(A), plain(B)], B);
    assert.equal(v.level, "ok");
});

test("no comments, or a named sha that is not on the PR, is flagged", () => {
    assert.equal(m.resolveVerdict([], [plain(A)], A).level, "flag");
    assert.equal(m.resolveVerdict([post(1, "2026-01-01", "looks fine")], [plain(A)], A).state, "none or stale");
    assert.equal(m.resolveVerdict([post(1, "2026-01-01", `Named ${D}, no change asked.`)], [plain(A)], A).level, "flag");
});

// --- CI ---

const run = (id, name, status, conclusion) => ({ id, name, status, conclusion, run_attempt: 1, created_at: "2026-01-01T00:00:00Z" });

test("CI: success is ok, pending is info, failure is flag and names the jobs", () => {
    assert.equal(m.judgeCi([run(1, "tests", "completed", "success")], {}, []).level, "ok");
    assert.equal(m.judgeCi([], {}, []).level, "info");
    const f = m.judgeCi([run(1, "tests", "completed", "failure")], { 1: [{ name: "unit", status: "completed", conclusion: "failure" }, { name: "lint", status: "completed", conclusion: "skipped" }] }, []);
    assert.equal(f.level, "flag");
    assert.ok(f.items.some((i) => i.includes("unit")));
    assert.ok(!f.items.some((i) => i.includes("lint")));
});

test("CI: a run listed queued whose jobs run is in progress", () => {
    const c = m.judgeCi([run(1, "tests", "queued", null)], { 1: [{ name: "unit", status: "in_progress", conclusion: null }] }, []);
    assert.equal(c.level, "info");
    assert.equal(c.state, "in_progress");
});

test("CI: the android label also requires the android-flows run", () => {
    const tests = run(1, "tests", "completed", "success");
    assert.equal(m.judgeCi([tests], {}, ["run:android-flows"]).level, "info");
    assert.equal(m.judgeCi([tests, run(2, "android-flows", "completed", "success")], {}, ["run:android-flows"]).level, "ok");
    assert.equal(m.judgeCi([tests, run(2, "android-flows", "completed", "failure")], {}, ["run:android-flows"]).level, "flag");
});

// --- diffs ---

test("added and removed lines are read inside hunks only", () => {
    const diff = ["diff --git a/src/a.ts b/src/a.ts", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1,2 +1,2 @@", "-old", "+export const setForTest = 1;", "+plain"].join("\n");
    assert.deepEqual(m.addedLinesMatching(diff, /ForTest/), [{ file: "src/a.ts", text: "export const setForTest = 1;" }]);
    assert.deepEqual(m.removedLineCounts(diff), { "src/a.ts": 1 });
    assert.deepEqual(m.removedLineCounts("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- dashed\n+new"), { x: 1 });
});

// --- the arm line and the exit code ---

const ok = (name) => ({ name, level: "ok" });
const allOk = ["state", "hand-merge files", "deleted tests", "verdict", "CI"].map(ok);

test("the arm line lists every comment id, or names what fails", () => {
    assert.equal(m.armLine(allOk, { pr: 5, session: "s1", readIds: [11, 22, 33] }), "node scripts/merge-when-green.mjs 5 --wait --merge --session s1 --read 11,22,33");
    const bad = allOk.map((c) => (c.name === "verdict" || c.name === "CI" ? { ...c, level: "flag" } : c));
    assert.equal(m.armLine(bad, { pr: 5, readIds: [] }), "not armable: verdict, CI");
});

test("exit code is 1 when any check flags, else 0", () => {
    assert.equal(m.exitCode([ok("a"), { name: "b", level: "info" }]), 0);
    assert.equal(m.exitCode([ok("a"), { name: "b", level: "flag" }]), 1);
});

// --- the board ---

test("a board row is one line of the fixed columns", () => {
    const report = {
        pr: 42, head: "0123456789abcdef".repeat(2) + "01234567", class: "tests-only", armLine: "not armable: verdict",
        checks: [{ name: "state", level: "ok" }, { name: "verdict", level: "flag", state: "none or stale" }, { name: "CI", level: "info", state: "in_progress" }],
    };
    const row = m.boardRow(report, { branch: "tools/x", mergeState: "CLEAN" });
    assert.equal(m.formatBoardRow(row), "#42  01234567  tools/x  tests-only  CLEAN  tests in_progress  verdict none or stale  flags 1  armable no");
    assert.equal(m.formatBoardRow({ pr: 7, error: "gh timed out" }), "#7  error: gh timed out");
    assert.equal(m.formatMainLine({ sha8: "89abcdef", status: "completed", conclusion: "success" }), "main  89abcdef  tests completed/success");
    assert.equal(m.formatMainLine({ sha8: "89abcdef", status: "in_progress", conclusion: null }), "main  89abcdef  tests in_progress");
});
