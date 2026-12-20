// pr-intake.test.mjs — the decisions of scripts/pr-intake.mjs over plain data: file class, closing keywords, the verdict
// among posts, CI state, the arm line, the exit code and the board row; and the git arguments as plain lists. No gh, no git.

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

test("a closing keyword before an issue URL is a hit", () => {
    const hits = m.closingKeywordHits([
        { where: "body", text: "Intro\nFixes https://github.com/wanderdev0/window-ml/issues/12\nmore" },
        { where: "commit abc", text: "see https://github.com/wanderdev0/window-ml/issues/12 for context" },
    ]);
    assert.deepEqual(hits.map((h) => [h.where, h.line]), [["body", "Fixes https://github.com/wanderdev0/window-ml/issues/12"]]);
});

// --- the verdict ---

const post = (id, created_at, body) => ({ id, created_at, body });
const plain = (sha) => ({ sha, parents: 1 });
const merge = (sha, clean, ofMain = true) => ({ sha, parents: 2, clean, ofMain });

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

test("a verdict behind a clean merge of a branch other than main is flagged", () => {
    const v = m.resolveVerdict([post(1, "2026-01-01", `Named ${B}, no change asked.`)], [plain(A), plain(B), merge(C, true, false)], C);
    assert.equal(v.level, "flag");
    assert.match(v.detail, /a branch other than main/);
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

test("a change asked whose later line quotes the naming phrase is a change asked", () => {
    const v = m.resolveVerdict([post(1, "2026-01-01", `Reviewed at ${B}, change asked.\n\n1. My earlier \`Named ${B}, no change asked.\` above is withdrawn.`)], [plain(A), plain(B)], B);
    assert.equal(v.state, "change asked");
});

test("a lane's reply that quotes the change asked and requests the naming phrase is no verdict", () => {
    const v = m.resolveVerdict([
        post(1, "2026-01-01", `Reviewed at ${A}, change asked.`),
        post(2, "2026-01-02", `> Reviewed at ${A}, change asked.\n\nFixed at ${B}. Please post \`Named ${B}, no change asked.\` if it holds.`),
    ], [plain(A), plain(B)], B);
    assert.equal(v.level, "flag");
    assert.equal(v.state, "change asked");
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

test("CI: the newest tests run for the head decides, not the oldest", () => {
    const older = { ...run(1, "tests", "completed", "success"), created_at: "2026-01-01T00:00:00Z" };
    const newer = { ...run(2, "tests", "completed", "failure"), created_at: "2026-01-02T00:00:00Z" };
    assert.equal(m.judgeCi([older, newer], {}, []).level, "flag");
    assert.equal(m.judgeCi([newer, older], {}, []).level, "flag");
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

test("the PR diff turns renames off, so a renamed test file shows its removed lines", () => {
    assert.deepEqual(m.prDiffArgs("refs/b", "refs/h", "tests"), ["diff", "-U0", "--no-renames", "refs/b...refs/h", "--", "tests"]);
});

// --- git fetch ---

test("the fetch moves no remote-tracking ref and no FETCH_HEAD", () => {
    const a = m.fetchArgs("origin", 7);
    assert.ok(a.includes("--refmap="));
    assert.ok(a.includes("--no-write-fetch-head"));
    assert.ok(a.indexOf("--refmap=") < a.indexOf("origin") && a.indexOf("--no-write-fetch-head") < a.indexOf("origin"));
    assert.deepEqual(a.slice(a.indexOf("origin") + 1), ["+refs/pull/7/head:refs/pr-intake/7", "+refs/heads/main:refs/pr-intake/base-7"]);
});

// --- deleted tests ---

test("a test file removed, or renamed to a non-test name, is a deleted test", () => {
    assert.deepEqual(m.deletedTestFiles([
        { filename: "tests/a.test.mjs", status: "removed" },
        { filename: "tests/x.mjs", status: "renamed", previous_filename: "tests/x.test.mjs" },
        { filename: "tests/y2.test.mjs", status: "renamed", previous_filename: "tests/y.test.mjs" },
        { filename: "tests/helper.mjs", status: "removed" },
        { filename: "src/b.ts", status: "renamed", previous_filename: "src/a.ts" },
    ]), ["tests/a.test.mjs", "tests/x.test.mjs -> tests/x.mjs"]);
});

// --- the arm line and the exit code ---

const ok = (name) => ({ name, level: "ok" });
const NEEDED = ["state", "closing keywords", "hand-merge files", "deleted tests", "verdict", "posts after the naming", "CI"];
const allOk = NEEDED.map((n) => (n === "posts after the naming" ? { ...ok(n), read: [11, 22, 33] } : ok(n)));
const failingOnly = (name) => allOk.map((c) => (c.name === name ? { ...c, level: "flag" } : c));

test("the arm line reads its --read from the naming check, or names what fails", () => {
    assert.equal(m.armLine(allOk, { pr: 5, session: "s1" }), "node scripts/merge-when-green.mjs 5 --wait --merge --session s1 --read 11,22,33");
    const bad = allOk.map((c) => (c.name === "verdict" || c.name === "CI" ? { ...c, level: "flag" } : c));
    assert.equal(m.armLine(bad, { pr: 5 }), "not armable: verdict, CI");
});

test("the arm line with only state failing is not armable", () => {
    assert.equal(m.armLine(failingOnly("state"), { pr: 5 }), "not armable: state");
});

test("the arm line with only hand-merge files failing is not armable", () => {
    assert.equal(m.armLine(failingOnly("hand-merge files"), { pr: 5 }), "not armable: hand-merge files");
});

test("the arm line with only deleted tests failing is not armable", () => {
    assert.equal(m.armLine(failingOnly("deleted tests"), { pr: 5 }), "not armable: deleted tests");
});

test("the arm line with only a closing-keyword hit is not armable", () => {
    assert.equal(m.armLine(failingOnly("closing keywords"), { pr: 5 }), "not armable: closing keywords");
});

// --- the arm line over a whole report ---

const H = "e".repeat(40);
/** A report's checks for a PR at head H with every other check passing, over `comments`. */
function reportChecks(comments, prOver = {}) {
    const pr = { number: 9, state: "OPEN", headRefOid: H, headRefName: "x", title: "feat: x", labels: [{ name: "@core" }], mergeStateStatus: "CLEAN", body: "text\n<!-- agent-post: x -->", ...prOver };
    const ci = m.judgeCi([run(1, "tests", "completed", "success")], {}, []);
    return m.buildChecks(pr, [{ sha: H, parents: 1, message: "feat: x" }], [{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 0 }], comments, ci, { commitChecks: [], clean: {}, ofMain: {} });
}
const named = (id, at) => ({ id, created_at: at, body: `Named ${H}, no change asked.`, kind: "issue" });

test("an earlier change-asked post is in --read: the naming supersedes it", () => {
    const checks = reportChecks([
        { id: 1, created_at: "2026-01-01", body: `Reviewed at ${A}, change asked.`, kind: "issue" },
        { id: 2, created_at: "2026-01-02", body: "fixed", kind: "issue" },
        named(3, "2026-01-03"),
    ]);
    assert.equal(m.armLine(checks, { pr: 9, session: "s" }), "node scripts/merge-when-green.mjs 9 --wait --merge --session s --read 1,2,3");
});

test("a post or inline comment after the naming is flagged, kept out of --read, and blocks the arm line", () => {
    const checks = reportChecks([
        { id: 1, created_at: "2026-01-01", body: `Reviewed at ${A}, change asked.`, kind: "issue" },
        named(3, "2026-01-03"),
        { id: 4, created_at: "2026-01-04", body: "one question", kind: "issue" },
        { id: 5, created_at: "2026-01-05", body: "inline", kind: "review-comment" },
    ]);
    const c = checks.find((x) => x.name === "posts after the naming");
    assert.equal(c.level, "flag");
    assert.deepEqual(c.items, ["post after the naming: 4", "post after the naming: 5"]);
    assert.deepEqual(c.read, [1, 3]);
    assert.equal(m.armLine(checks, { pr: 9 }), "not armable: posts after the naming");
});

test("a post created in the naming's own second counts as after the naming", () => {
    const checks = reportChecks([
        named(3, "2026-01-03T10:00:00Z"),
        { id: 4, created_at: "2026-01-03T10:00:00Z", body: "same second", kind: "review-comment" },
    ]);
    const c = checks.find((x) => x.name === "posts after the naming");
    assert.equal(c.level, "flag");
    assert.deepEqual(c.items, ["post after the naming: 4"]);
    assert.deepEqual(c.read, [3]);
    assert.equal(m.armLine(checks, { pr: 9 }), "not armable: posts after the naming");
});

test("the arm line with CI pending (info) and every other check ok is not armable", () => {
    const pending = allOk.map((c) => (c.name === "CI" ? { ...c, level: "info" } : c));
    assert.equal(m.armLine(pending, { pr: 5 }), "not armable: CI");
});

test("a closing keyword in the title is a hit and blocks the arm line", () => {
    const checks = reportChecks([named(3, "2026-01-03")], { title: "fix: the thing, closes #12" });
    const c = checks.find((x) => x.name === "closing keywords");
    assert.equal(c.level, "flag");
    assert.deepEqual(c.items, ["title: fix: the thing, closes #12"]);
    assert.equal(m.armLine(checks, { pr: 9 }), "not armable: closing keywords");
});

test("exit code is 1 when any check flags, else 0", () => {
    assert.equal(m.exitCode([ok("a"), { name: "b", level: "info" }]), 0);
    assert.equal(m.exitCode([ok("a"), { name: "b", level: "flag" }]), 1);
});

test("the board exits 2 when any row is a tool error, else 0", () => {
    assert.equal(m.boardExitCode([{ pr: 1, flags: 3 }, { pr: 2, flags: 0 }]), 0);
    assert.equal(m.boardExitCode([{ pr: 1, flags: 0 }, { pr: 2, error: "gh timed out" }]), 2);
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
