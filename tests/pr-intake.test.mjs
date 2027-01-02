// pr-intake.test.mjs — the decisions of scripts/pr-intake.mjs over plain data: file class, closing keywords, the verdict
// among posts, CI state, the arm line, the exit code and the board row; and the git arguments as plain lists. No gh; git
// only in the one row that needs a real merge, in a temporary repository.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const m = await import("../scripts/pr-intake.mjs");

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), D = "d".repeat(40);

/** What `postsOf` puts on a post of the repository owner's account: spread into the fixtures that skip it. */
const BY_OWNER = { login: "wanderdev0", byOwner: true };

// --- the file class ---

test("a PR is exactly one class", () => {
    assert.equal(m.classifyFiles(["docs/dev/x.md", "README.md"]), "docs-only");
    assert.equal(m.classifyFiles(["notes.md"]), "docs-only");
    assert.equal(m.classifyFiles(["tests/a.test.mjs", "tests/fixtures/b.mjs"]), "tests-only");
    assert.equal(m.classifyFiles(["docs/a.md", "tests/a.test.mjs", ".claude/skills/x/SKILL.md", "notebooks/n/a.ipynb"]), "no-product");
    assert.equal(m.classifyFiles(["tests/a.test.mjs", "src/a.ts"]), "product");
    assert.equal(m.classifyFiles([]), "product");
});

test("a red-team spec under tests/e2e is a red-team file, another e2e spec is not", () => {
    const files = ["tests/e2e/redteam-x.spec.mjs", "tests/e2e/other.spec.mjs", "tests/redteam.test.js", "tests/e2e/site-access.spec.mjs"];
    assert.deepEqual(files.filter(m.isRedTeamFile), ["tests/e2e/redteam-x.spec.mjs", "tests/redteam.test.js", "tests/e2e/site-access.spec.mjs"]);
});

test("a file under tests with redteam in its name is a red-team file, one outside tests is not", () => {
    for (const f of ["tests/lapsed-ask-redteam.test.mjs", "tests/fixtures/redteam-helper.mjs", "tests/e2e/redteam-x.spec.mjs", "tests/redteam-a.test.mjs", "tests/e2e/site-access.spec.mjs"]) assert.equal(m.isRedTeamFile(f), true, f);
    for (const f of ["docs/dev/redteam.md", ".claude/skills/redteam/SKILL.md", "tests/e2e/other.spec.mjs"]) assert.equal(m.isRedTeamFile(f), false, f);
});

// --- closing keywords ---

test("only a keyword adjacent to a reference closes; a keyword and a number apart on one line is near", () => {
    const { hits, near } = m.scanClosingKeywords([
        { where: "body", text: "Intro\nFixes #12\nmore" },
        { where: "commit abc", text: "the fix is in, see #7" },
        { where: "commit def", text: "Closed. See #9" },
        { where: "commit ghi", text: "prefix #3 and unfixed #4" },
        { where: "commit jkl", text: "RESOLVES: the thing, #5" },
    ]);
    assert.deepEqual(hits.map((h) => [h.where, h.line]), [["body", "Fixes #12"]]);
    assert.deepEqual(near.map((h) => [h.where, h.line]), [["commit abc", "the fix is in, see #7"], ["commit def", "Closed. See #9"], ["commit jkl", "RESOLVES: the thing, #5"]]);
});

test("a conventional-commit fix subject with a PR number is near, not a hit", () => {
    const { hits, near } = m.scanClosingKeywords([{ where: "commit abc", text: "fix(crash): a page-started run ends its tool call on a crash (#2527)\n\nbody" }]);
    assert.deepEqual(hits, []);
    assert.deepEqual(near.map((h) => h.line), ["fix(crash): a page-started run ends its tool call on a crash (#2527)"]);
});

test("fixes #12, Fix: #12 and closes owner/repo#12 are hits", () => {
    const hits = m.closingKeywordHits([
        { where: "a", text: "fixes #12" },
        { where: "b", text: "Fix: #12" },
        { where: "c", text: "closes wanderdev0/window-ml#12" },
        { where: "d", text: "Resolved:#12" },
    ]);
    assert.deepEqual(hits.map((h) => h.where), ["a", "b", "c", "d"]);
});

test("a closing keyword before an issue URL is a hit", () => {
    const hits = m.closingKeywordHits([
        { where: "body", text: "Intro\nFixes https://github.com/wanderdev0/window-ml/issues/12\nmore" },
        { where: "commit abc", text: "see https://github.com/wanderdev0/window-ml/issues/12 for context" },
    ]);
    assert.deepEqual(hits.map((h) => [h.where, h.line]), [["body", "Fixes https://github.com/wanderdev0/window-ml/issues/12"]]);
});

test("a keyword and a reference on consecutive lines are a hit: unverified as GitHub's behaviour, matched as the safe side", () => {
    const { hits, near } = m.scanClosingKeywords([
        { where: "body", text: "Intro\nFixes\n#12\nmore" },
        { where: "commit abc", text: "Fixes\n  #12" },
        { where: "commit def", text: "the fix is in,\nsee #7" },
    ]);
    assert.deepEqual(hits.map((h) => [h.where, h.line]), [["body", "Fixes #12"], ["commit abc", "Fixes #12"]]);
    assert.deepEqual(near, []);
});

test("a line with two closing hits is listed once", () => {
    assert.deepEqual(m.closingKeywordHits([{ where: "body", text: "Fixes #1, fixes #2" }]).map((h) => h.line), ["Fixes #1, fixes #2"]);
});

// --- the verdict ---

const post = (id, created_at, body) => ({ ...BY_OWNER, id, created_at, body });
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

// --- test hooks: names new to product files ---

/** A unified diff from `{file: [lines with their +/-/space sign]}`, one hunk per file. */
function hookDiff(files) {
    return Object.entries(files).flatMap(([f, lines]) => [`diff --git a/${f} b/${f}`, `--- a/${f}`, `+++ b/${f}`, "@@ -1 +1 @@", ...lines]).join("\n");
}

test("test hooks: a diff with no hook name added flags nothing (the default)", () => {
    assert.deepEqual(m.newTestHookNames(hookDiff({ "src/a.ts": ["-const x = 1;", "+const x = 2;", " export const keepForTest = 0;"] })), []);
    assert.deepEqual(m.newTestHookNames(""), []);
});

test("test hooks: a new hook name in a product file is listed with its file", () => {
    assert.deepEqual(m.newTestHookNames(hookDiff({ "src/a.ts": ["+export function resetForTest() {}"] })), [{ name: "resetForTest", file: "src/a.ts", excess: 1 }]);
});

test("test hooks: a hook removed in one product file and added in another is a move, not new", () => {
    const diff = hookDiff({ "src/a.ts": ["-export function resetForTest() {}"], "src/sw/b.ts": ["+export function resetForTest() {}"] });
    assert.deepEqual(m.newTestHookNames(diff), []);
});

test("test hooks: a line carrying an existing hook, rewritten in place, is not new", () => {
    const diff = hookDiff({ "src/a.ts": ["-export const setForTest = (v) => { x = v; };", "+export const setForTest = (v) => { x = v ?? null; };"] });
    assert.deepEqual(m.newTestHookNames(diff), []);
});

test("test hooks: a hook only removed is not new", () => {
    assert.deepEqual(m.newTestHookNames(hookDiff({ "src/a.ts": ["-export function resetForTest() {}"] })), []);
});

test("test hooks: two names added and one removed lists exactly the two", () => {
    const diff = hookDiff({
        "src/a.ts": ["-export function oldForTest() {}", "+export function aForTest() {}"],
        "src/b.ts": ["+export const bForTest = 1;"],
    });
    assert.deepEqual(m.newTestHookNames(diff), [{ name: "aForTest", file: "src/a.ts", excess: 1 }, { name: "bForTest", file: "src/b.ts", excess: 1 }]);
});

test("test hooks: a name added only in a test file is not a product hook", () => {
    assert.deepEqual(m.newTestHookNames(hookDiff({ "tests/a.test.mjs": ["+m.resetForTest();"] })), []);
});

test("test hooks: a name that is a prefix or a superstring of another is its own identifier", () => {
    const longer = hookDiff({ "src/a.ts": ["-export function fooForTest() {}", "+export function fooForTesting() {}"] });
    assert.deepEqual(m.newTestHookNames(longer), [{ name: "fooForTesting", file: "src/a.ts", excess: 1 }]);
    const prefixed = hookDiff({ "src/a.ts": ["-export function resetForTest() {}", "+export function xresetForTest() {}"] });
    assert.deepEqual(m.newTestHookNames(prefixed), [{ name: "xresetForTest", file: "src/a.ts", excess: 1 }]);
    const shorter = hookDiff({ "src/a.ts": ["-export function xresetForTest() {}", "+export function resetForTest() {}"] });
    assert.deepEqual(m.newTestHookNames(shorter), [{ name: "resetForTest", file: "src/a.ts", excess: 1 }]);
});

test("test hooks: a hook's line rewritten in place plus a new call of it in another product file is flagged", () => {
    const diff = hookDiff({
        "src/a.ts": ["-export function __mlEvictForTest(t) { evict(t); }", "+export function __mlEvictForTest(t) { evict(t, true); }"],
        "src/sw/b.ts": ["+__mlEvictForTest(tab);"],
    });
    assert.deepEqual(m.newTestHookNames(diff), [{ name: "__mlEvictForTest", file: "src/a.ts", excess: 1 }, { name: "__mlEvictForTest", file: "src/sw/b.ts", excess: 1 }]);
});

test("test hooks: a hook removed from one product file and added to two others is flagged", () => {
    const diff = hookDiff({
        "src/a.ts": ["-export function resetForTest() {}"],
        "src/b.ts": ["+export function resetForTest() {}"],
        "src/c.ts": ["+import { resetForTest } from \"./b\";"],
    });
    assert.deepEqual(m.newTestHookNames(diff), [{ name: "resetForTest", file: "src/b.ts", excess: 1 }, { name: "resetForTest", file: "src/c.ts", excess: 1 }]);
});

test("test hooks: a line carrying a name twice counts it twice", () => {
    const twice = hookDiff({ "src/a.ts": ["-export const setForTest = 1;", "+export const setForTest = (v) => setForTest(v);"] });
    assert.deepEqual(m.newTestHookNames(twice), [{ name: "setForTest", file: "src/a.ts", excess: 1 }]);
    const both = hookDiff({ "src/a.ts": ["-export const setForTest = (v) => setForTest(v);", "+export const setForTest = (v) => setForTest(v ?? 0);"] });
    assert.deepEqual(m.newTestHookNames(both), []);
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
const named = (id, at) => ({ ...BY_OWNER, id, created_at: at, body: `Named ${H}, no change asked.`, kind: "issue" });

test("an earlier change-asked post is in --read: the naming supersedes it", () => {
    const checks = reportChecks([
        { ...BY_OWNER, id: 1, created_at: "2026-01-01", body: `Reviewed at ${A}, change asked.`, kind: "issue" },
        { ...BY_OWNER, id: 2, created_at: "2026-01-02", body: "fixed", kind: "issue" },
        named(3, "2026-01-03"),
    ]);
    assert.equal(m.armLine(checks, { pr: 9, session: "s" }), "node scripts/merge-when-green.mjs 9 --wait --merge --session s --read 1,2,3");
});

test("a post or inline comment after the naming is flagged, kept out of --read, and blocks the arm line", () => {
    const checks = reportChecks([
        { ...BY_OWNER, id: 1, created_at: "2026-01-01", body: `Reviewed at ${A}, change asked.`, kind: "issue" },
        named(3, "2026-01-03"),
        { ...BY_OWNER, id: 4, created_at: "2026-01-04", body: "one question", kind: "issue" },
        { ...BY_OWNER, id: 5, created_at: "2026-01-05", body: "inline", kind: "review-comment" },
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
        { ...BY_OWNER, id: 4, created_at: "2026-01-03T10:00:00Z", body: "same second", kind: "review-comment" },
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
});

// --- closing keywords over a whole report ---

test("a near line is printed as info and leaves the check ok, so the arm line is not blocked", () => {
    const checks = reportChecks([named(3, "2026-01-03")], { title: "fix(crash): a page-started run (#2527)" });
    const c = checks.find((x) => x.name === "closing keywords");
    assert.equal(c.level, "ok");
    assert.deepEqual(c.items, ["info not adjacent, does not close: title: fix(crash): a page-started run (#2527)"]);
    assert.ok(m.armLine(checks, { pr: 9 }).startsWith("node scripts/merge-when-green.mjs"));
});

// --- removed test lines: by kind and by delta ---

const rl = (file, text) => ({ file, text });

test("removed comment-only and blank lines are counted apart and are info", () => {
    const c = m.judgeRemovedTestLines([rl("tests/a.test.mjs", "// old note"), rl("tests/a.test.mjs", "   "), rl("tests/a.test.mjs", "/* x"), rl("tests/a.test.mjs", " * a doc line"), rl("tests/a.test.mjs", " */")], null);
    assert.equal(c.level, "info");
    assert.match(c.detail, /whole PR: 0 code, 5 comment\/blank/);
    assert.deepEqual(c.items, ["tests/a.test.mjs: 0 code, 5 comment/blank"]);
});

test("a removed code line flags with no verdict; a non-JS file's lines are code", () => {
    assert.equal(m.isCommentOrBlank("tests/fixtures/a.json", "// x"), false);
    assert.equal(m.isCommentOrBlank("tests/a.test.ts", "// x"), true);
    const c = m.judgeRemovedTestLines([rl("tests/a.test.mjs", "assert.ok(x);"), rl("tests/a.test.mjs", "// why")], null);
    assert.equal(c.level, "flag");
    assert.match(c.detail, /whole PR: 1 code, 1 comment\/blank/);
    assert.equal(m.judgeRemovedTestLines([], null).level, "info");
});

test("a removed line led by `*` or `/*` outside a block comment is code", () => {
    assert.equal(m.isCommentOrBlank("tests/a.test.mjs", "  * 1024);"), false);
    assert.equal(m.isCommentOrBlank("tests/a.test.mjs", "  *gen() {"), false);
    assert.equal(m.isCommentOrBlank("tests/a.test.mjs", "/* x */ assert.ok(a);"), false);
    assert.equal(m.isCommentOrBlank("tests/a.test.mjs", "/* x */"), true);
    assert.equal(m.isCommentOrBlank("tests/a.test.mjs", "/* x"), true);
    assert.equal(m.judgeRemovedTestLines([rl("tests/a.test.mjs", "    * 2);")], null).level, "flag");
});

test("a removed JSDoc block is comment; a hunk that starts inside a block counts its `*` lines as code", () => {
    const doc = ["diff --git a/tests/a.test.mjs b/tests/a.test.mjs", "--- a/tests/a.test.mjs", "+++ b/tests/a.test.mjs",
        "@@ -1,5 +0,0 @@", "-/**", "- * What this is for.", "- *", "- * @param {string} x", "- */"].join("\n");
    const c = m.judgeRemovedTestLines(m.removedLines(doc), null);
    assert.equal(c.level, "info");
    assert.match(c.detail, /whole PR: 0 code, 5 comment\/blank/);
    const mid = ["diff --git a/tests/a.test.mjs b/tests/a.test.mjs", "--- a/tests/a.test.mjs", "+++ b/tests/a.test.mjs",
        "@@ -1 +0,0 @@", "-/*", "@@ -9,2 +8,0 @@", "-  * 1024);", "- */"].join("\n");
    const k = m.judgeRemovedTestLines(m.removedLines(mid), null);
    assert.equal(k.level, "flag");
    assert.match(k.detail, /whole PR: 2 code, 1 comment\/blank/);
});

const testDiff = (...hunk) => ["diff --git a/tests/a.test.mjs b/tests/a.test.mjs", "--- a/tests/a.test.mjs", "+++ b/tests/a.test.mjs", ...hunk].join("\n");

test("a block that closes on an unchanged line ends there: a removed assertion after it is code", () => {
    const a = m.removedLines(testDiff("@@ -1,6 +1,5 @@", "-/**", "+/*", "  * doc", "  */", " foo();", "-assert.ok(x);"));
    assert.deepEqual(a.map((l) => [l.text, l.comment]), [["/**", true], ["assert.ok(x);", false]]);
    assert.match(m.judgeRemovedTestLines(a, null).detail, /whole PR: 1 code, 1 comment\/blank/);
    const b = m.removedLines(testDiff("@@ -1,3 +0,0 @@", "-/* a", "  */", "-expect(y).toBe(1);"));
    assert.deepEqual(b.map((l) => [l.text, l.comment]), [["/* a", true], ["expect(y).toBe(1);", false]]);
    assert.equal(m.judgeRemovedTestLines(b, null).level, "flag");
});

test("a block that opens on an unchanged line makes a removed `*` line inside it comment", () => {
    const c = m.removedLines(testDiff("@@ -1,3 +1,2 @@", " /**", "- * a removed doc line", "  */"));
    assert.deepEqual(c.map((l) => [l.text, l.comment]), [[" * a removed doc line", true]]);
    assert.equal(m.judgeRemovedTestLines(c, null).level, "info");
});

test("removed lines already there at the verdict are not new; a merge of main adds none", () => {
    const then = [rl("tests/a.test.mjs", "assert.ok(x);"), rl("tests/a.test.mjs", "assert.ok(x);")];
    const now = [rl("tests/a.test.mjs", "assert.ok(x);"), rl("tests/a.test.mjs", "assert.ok(x);"), rl("tests/a.test.mjs", "assert.ok(x);"), rl("tests/b.test.mjs", "y();")];
    assert.deepEqual(m.removedLinesSince(now, then), [rl("tests/a.test.mjs", "assert.ok(x);"), rl("tests/b.test.mjs", "y();")]);
    assert.deepEqual(m.removedLinesSince(then, then), []);
});

test("with an empty delta since the verdict, removed code lines in the whole PR are info", () => {
    const c = m.judgeRemovedTestLines([rl("tests/a.test.mjs", "assert.ok(x);")], { sha: B, lines: [] });
    assert.equal(c.level, "info");
    assert.match(c.detail, /whole PR: 1 code, 0 comment\/blank line\(s\); since the verdict at bbbbbbbb: 0 code, 0 comment\/blank/);
});

test("a delta that removes a code line flags; one that removes only comments is info", () => {
    const whole = [rl("tests/a.test.mjs", "assert.ok(x);"), rl("tests/a.test.mjs", "// note")];
    const f = m.judgeRemovedTestLines(whole, { sha: B, lines: [rl("tests/a.test.mjs", "assert.ok(x);")] });
    assert.equal(f.level, "flag");
    assert.ok(f.items.includes("since bbbbbbbb: tests/a.test.mjs: 1 code, 0 comment/blank"));
    assert.equal(m.judgeRemovedTestLines(whole, { sha: B, lines: [rl("tests/a.test.mjs", "// note")] }).level, "info");
});

test("a verdict that is not an ancestor of the head (a rebase) judges the whole PR and says why", () => {
    const c = m.judgeRemovedTestLines([rl("tests/a.test.mjs", "assert.ok(x);")], { sha: B, notAncestor: true });
    assert.equal(c.level, "flag");
    assert.match(c.detail, /bbbbbbbb is not an ancestor of the head/);
});

test("the delta's base is the newest verdict that is an ancestor of the head", () => {
    const marks = m.verdictMarks([
        post(2, "2026-01-02", `Named ${B}, no change asked.`),
        post(1, "2026-01-01", `Reviewed at ${A}, change asked.`),
        post(3, "2026-01-03", "lgtm"),
    ]);
    assert.deepEqual(marks.map((x) => x.sha), [A, B]);
    assert.deepEqual(m.deltaBase(marks, () => true), { sha: B });
    assert.deepEqual(m.deltaBase(marks, (s) => s === A), { sha: A });
    assert.deepEqual(m.deltaBase(marks, () => false), { sha: B, notAncestor: true });
    assert.equal(m.deltaBase([], () => true), null);
});

// --- CI vs main ---

/** A fake of the gh fetch layer over a table of endpoint -> response; an unknown endpoint throws. */
function fakeGh(table) {
    const hit = (k) => { if (!(k in table)) throw new Error(`unexpected gh call ${k}`); return table[k]; };
    return { get: hit, list: (e, key) => (key ? hit(e)[key] : hit(e)), json: (args) => hit(args.join(" ")) };
}
const R = "wanderdev0/window-ml";
const RUNS = `repos/${R}/actions/runs?branch=main&event=push&per_page=100`;
const DONE = `repos/${R}/actions/runs?branch=main&event=push&status=completed&per_page=100`;
const mrun = (id, sha, status, conclusion, at) => ({ id, name: "tests", head_sha: sha, status, conclusion, created_at: at });

test("CI: the failed job names come from the tests run", () => {
    const f = m.judgeCi([run(1, "tests", "completed", "failure")], { 1: [{ name: "unit", status: "completed", conclusion: "failure" }, { name: "lint", status: "completed", conclusion: "success" }] }, []);
    assert.deepEqual(f.failedJobs, ["unit"]);
    assert.deepEqual(m.judgeCi([run(1, "tests", "completed", "success")], {}, []).failedJobs, []);
});

test("a failed job also red on main's newest completed run is said so; one green on main is said so", () => {
    const gh = fakeGh({
        [RUNS]: { workflow_runs: [mrun(10, C, "completed", "failure", "2026-01-02"), mrun(9, D, "completed", "success", "2026-01-01")] },
        [`repos/${R}/actions/runs/10/jobs`]: { jobs: [{ name: "e2e", status: "completed", conclusion: "failure" }, { name: "unit", status: "completed", conclusion: "success" }] },
    });
    const c = m.ciVsMain(R, ["e2e", "unit"], gh);
    assert.equal(c.level, "info");
    assert.equal(c.detail, "1 of 2 failed job(s) also red on main at cccccccc");
    assert.deepEqual(c.items, [
        "e2e: also red on main at cccccccc: likely not this PR's; do not rerun, report to flaky-ci if it is not already known",
        "unit: green on main at cccccccc",
    ]);
});

test("main's newest runs still queued are said so, and the newest completed run is the comparison", () => {
    const gh = fakeGh({
        [RUNS]: { workflow_runs: [mrun(12, A, "queued", null, "2026-01-03"), mrun(11, B, "completed", "cancelled", "2026-01-02"), mrun(10, C, "completed", "failure", "2026-01-01")] },
        [`repos/${R}/actions/runs/12/jobs`]: { jobs: [] },
        [`repos/${R}/actions/runs/10/jobs`]: { jobs: [{ name: "e2e", status: "completed", conclusion: "failure" }] },
    });
    const c = m.ciVsMain(R, ["e2e"], gh);
    assert.equal(c.items[0], "main's newest runs are still queued; newest completed is cccccccc");
    assert.match(c.items[1], /^e2e: also red on main at cccccccc/);
});

test("with no completed run in the first page, the completed-only list is read; with none at all it says so", () => {
    const gh = fakeGh({
        [RUNS]: { workflow_runs: [mrun(12, A, "queued", null, "2026-01-03")] },
        [`repos/${R}/actions/runs/12/jobs`]: { jobs: [] },
        [DONE]: { workflow_runs: [mrun(5, D, "completed", "success", "2025-12-01")] },
        [`repos/${R}/actions/runs/5/jobs`]: { jobs: [{ name: "e2e", status: "completed", conclusion: "success" }] },
    });
    assert.deepEqual(m.ciVsMain(R, ["e2e"], gh).items, ["main's newest runs are still queued; newest completed is dddddddd", "e2e: green on main at dddddddd"]);
    const none = fakeGh({ [RUNS]: { workflow_runs: [] }, [DONE]: { workflow_runs: [] } });
    assert.equal(m.ciVsMain(R, ["e2e"], none).detail, "main has no completed `tests` run to compare with");
});

test("a job cancelled on main is not red on main: it is its own item, with no rerun advice; one timed out is red", () => {
    const gh = fakeGh({
        [RUNS]: { workflow_runs: [mrun(10, C, "completed", "failure", "2026-01-02")] },
        [`repos/${R}/actions/runs/10/jobs`]: { jobs: [{ name: "e2e", status: "completed", conclusion: "cancelled" }, { name: "unit", status: "completed", conclusion: "failure" }, { name: "python", status: "completed", conclusion: "timed_out" }] },
    });
    const c = m.ciVsMain(R, ["e2e", "unit", "python"], gh);
    assert.equal(c.detail, "2 of 3 failed job(s) also red on main at cccccccc");
    assert.equal(c.items[0], "e2e: cancelled on main at cccccccc: main's run does not say whether it fails there");
    assert.ok(!/rerun/.test(c.items[0]));
    assert.match(c.items[1], /^unit: also red on main at cccccccc/);
    assert.match(c.items[2], /^python: also red on main at cccccccc/);
});

// --- CI vs main: main's run against the PR's merge base ---

const BASE = `repos/${R}/compare/main...${H}`;

test("main's completed run older than the PR's merge base is said so, and red there is not settled as also red", () => {
    const gh = fakeGh({
        [RUNS]: { workflow_runs: [mrun(12, A, "queued", null, "2026-01-03"), mrun(10, C, "completed", "failure", "2026-01-01")] },
        [`repos/${R}/actions/runs/12/jobs`]: { jobs: [] },
        [`repos/${R}/actions/runs/10/jobs`]: { jobs: [{ name: "e2e", status: "completed", conclusion: "failure" }] },
        [BASE]: { merge_base_commit: { sha: B } },
        [`repos/${R}/compare/${B}...${C}`]: { status: "behind" },
    });
    const c = m.ciVsMain(R, ["e2e"], gh, {}, H);
    assert.ok(!c.detail.includes("also red on main"), c.detail);
    assert.ok(!c.items.some((i) => i.includes("also red on main")), c.items.join("\n"));
    assert.ok(c.items.includes("main's newest completed run cccccccc is not at or after this PR's merge base bbbbbbbb: a failure there may have been fixed before the PR branched"), c.items.join("\n"));
    assert.ok(c.items.some((i) => i.startsWith("e2e: red on main at cccccccc, a run not at or after this PR's merge base: not settled whether it is this PR's")), c.items.join("\n"));
});

test("main's completed run at or after the PR's merge base settles also red on main", () => {
    const jobs = { jobs: [{ name: "e2e", status: "completed", conclusion: "failure" }] };
    const at = fakeGh({ [RUNS]: { workflow_runs: [mrun(10, C, "completed", "failure", "2026-01-01")] }, [`repos/${R}/actions/runs/10/jobs`]: jobs, [BASE]: { merge_base_commit: { sha: C } } });
    assert.equal(m.ciVsMain(R, ["e2e"], at, {}, H).detail, "1 of 1 failed job(s) also red on main at cccccccc");
    const after = fakeGh({ [RUNS]: { workflow_runs: [mrun(10, C, "completed", "failure", "2026-01-01")] }, [`repos/${R}/actions/runs/10/jobs`]: jobs, [BASE]: { merge_base_commit: { sha: B } }, [`repos/${R}/compare/${B}...${C}`]: { status: "ahead" } });
    const c = m.ciVsMain(R, ["e2e"], after, {}, H);
    assert.equal(c.detail, "1 of 1 failed job(s) also red on main at cccccccc");
    assert.match(c.items[0], /^e2e: also red on main at cccccccc/);
});

test("a failed or empty compare read leaves the merge base unknown and says so, and does not throw", () => {
    const UNREAD = "this PR's merge base with main could not be read: whether main's run cccccccc is at or after it is unknown";
    const base = { [RUNS]: { workflow_runs: [mrun(10, C, "completed", "failure", "2026-01-01")] }, [`repos/${R}/actions/runs/10/jobs`]: { jobs: [{ name: "e2e", status: "completed", conclusion: "failure" }] } };
    const fails = (e) => { throw new m.ToolError(`gh api ${e} exited 1`); };
    const cases = {
        "empty output": fakeGh({ ...base, [BASE]: null }),
        "no merge_base_commit": fakeGh({ ...base, [BASE]: {} }),
        "a failed read": { ...fakeGh(base), get: (e) => (e === BASE ? fails(e) : fakeGh(base).get(e)) },
        "a failed second read": { ...fakeGh(base), get: (e) => (e === BASE ? { merge_base_commit: { sha: B } } : e.includes("/compare/") ? fails(e) : fakeGh(base).get(e)) },
        "no status": fakeGh({ ...base, [BASE]: { merge_base_commit: { sha: B } }, [`repos/${R}/compare/${B}...${C}`]: {} }),
    };
    for (const [why, gh] of Object.entries(cases)) {
        let c;
        assert.doesNotThrow(() => { c = m.ciVsMain(R, ["e2e"], gh, {}, H); }, why);
        assert.equal(c.detail, "1 of 1 failed job(s) also red on main at cccccccc", why);
        assert.deepEqual(c.items, [UNREAD, "e2e: also red on main at cccccccc: likely not this PR's; do not rerun, report to flaky-ci if it is not already known"], why);
    }
});

test("a report whose tests run failed compares with main against the PR head's merge base", () => {
    const pr = { number: 9, state: "OPEN", headRefOid: H, headRefName: "x", title: "feat: x", labels: [{ name: "@core" }], mergeStateStatus: "CLEAN", body: "text\n<!-- agent-post: x -->" };
    const files = [{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 0 }];
    const ci = m.judgeCi([run(1, "tests", "completed", "failure")], { 1: [{ name: "e2e", status: "completed", conclusion: "failure" }] }, []);
    const checks = m.buildChecks(pr, [{ sha: H, parents: 1, message: "feat: x" }], files, [], ci, { commitChecks: [], clean: {}, ofMain: {} });
    const gh = fakeGh({
        [RUNS]: { workflow_runs: [mrun(10, C, "completed", "failure", "2026-01-01")] },
        [`repos/${R}/actions/runs/10/jobs`]: { jobs: [{ name: "e2e", status: "completed", conclusion: "failure" }] },
        [BASE]: { merge_base_commit: { sha: B } },
        [`repos/${R}/compare/${B}...${C}`]: { status: "behind" },
    });
    const r = m.finishReport(pr, files, checks, ci, { repo: R, session: "s", gh });
    const c = r.checks.find((x) => x.name === "CI vs main");
    assert.ok(c, "no CI vs main check");
    assert.ok(c.items.includes("main's newest completed run cccccccc is not at or after this PR's merge base bbbbbbbb: a failure there may have been fixed before the PR branched"), c.items.join("\n"));
    assert.equal(r.head, H);
    assert.equal(r.armLine, "not armable: verdict, posts after the naming, CI");
});

test("the board reads main's runs once across its rows", () => {
    let calls = 0;
    const gh = fakeGh({ [RUNS]: { workflow_runs: [mrun(9, D, "completed", "success", "2026-01-01")] }, [`repos/${R}/actions/runs/9/jobs`]: { jobs: [] } });
    const counted = { ...gh, get: (e) => { calls++; return gh.get(e); } };
    const memo = {};
    m.ciVsMain(R, ["e2e"], counted, memo);
    m.ciVsMain(R, ["unit"], counted, memo);
    assert.equal(calls, 1);
});

// --- a run whose job list cannot be read ---

/** `fakeGh` whose job-list reads fail as `gh` does on a 404, for each endpoint in `gone`; `asked` collects the list reads. */
function goneGh(table, gone, asked = []) {
    const gh = fakeGh(table);
    return { ...gh, list: (e, key) => { asked.push(e); if (gone.includes(e)) throw new m.ToolError(`gh api ${e} exited 1: HTTP 404`); return gh.list(e, key); } };
}
const jobsAt = (id) => `repos/${R}/actions/runs/${id}/jobs`;
const attemptAt = (id, n) => `repos/${R}/actions/runs/${id}/attempts/${n}/jobs`;
const RED_JOBS = { jobs: [{ name: "e2e", status: "completed", conclusion: "failure" }] };
/** The finished report of a named PR at head H over these head runs, read through `gh`. */
function reportOverRuns(runs, gh) {
    const pr = { number: 9, state: "OPEN", headRefOid: H, headRefName: "x", title: "feat: x", labels: [{ name: "@core" }], mergeStateStatus: "CLEAN", body: "text\n<!-- agent-post: x -->" };
    const files = [{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 0 }];
    const ci = m.judgeCi(runs, m.headJobs(R, runs, gh), ["@core"]);
    const checks = m.buildChecks(pr, [{ sha: H, parents: 1, message: "feat: x" }], files, [named(3, "2026-01-03")], ci, { commitChecks: [], clean: {}, ofMain: {} });
    return m.finishReport(pr, files, checks, ci, { repo: R, session: "s", gh });
}
const ciOf = (r) => r.checks.find((c) => c.name === "CI");

test("a run whose job list fails is read through its latest attempt's list, attempt 1 when none is known", () => {
    const asked = [];
    const gh = goneGh({ [attemptAt(1, 3)]: RED_JOBS, [attemptAt(2, 1)]: { jobs: [] } }, [jobsAt(1), jobsAt(2)], asked);
    assert.deepEqual(m.jobsOfRun(R, { id: 1, run_attempt: 3 }, gh), RED_JOBS.jobs);
    assert.deepEqual(m.jobsOfRun(R, { id: 2 }, gh), []);
    assert.deepEqual(asked, [jobsAt(1), attemptAt(1, 3), jobsAt(2), attemptAt(2, 1)]);
    const skipped = run(2, "android-flows", "completed", "skipped");
    const r = reportOverRuns([run(1, "tests", "completed", "success"), skipped], goneGh({ [jobsAt(1)]: { jobs: [] }, [attemptAt(2, 1)]: { jobs: [] } }, [jobsAt(2)]));
    assert.equal(ciOf(r).level, "ok");
    assert.equal(r.armLine, ARM_PREFIX + "3");
});

test("a run whose job list and attempt list both fail is said to be not readable, and the report gives no arm line", () => {
    const success = run(1, "tests", "completed", "success");
    const r = reportOverRuns([success], goneGh({}, [jobsAt(1), attemptAt(1, 1)]));
    assert.equal(ciOf(r).detail, "`tests` not readable; run 1 is not readable: its jobs could not be read");
    assert.equal(ciOf(r).state, "not readable");
    assert.equal(r.armLine, "not armable: CI");
    assert.equal(m.exitCode(r.checks), 1);
    assert.ok(!m.renderReport(r.checks, r.armLine).includes("merge-when-green"));
    // a run that does not decide the CI state withholds the line as well
    const other = reportOverRuns([success, run(2, "android-flows", "completed", "skipped")], goneGh({ [jobsAt(1)]: { jobs: [] } }, [jobsAt(2), attemptAt(2, 1)]));
    assert.equal(ciOf(other).detail, "`tests` completed with success; run 2 is not readable: its jobs could not be read");
    assert.equal(other.armLine, "not armable: CI");
});

test("a failed run of the head that is not readable gets no comparison with main", () => {
    const r = reportOverRuns([run(1, "tests", "completed", "failure")], goneGh({}, [jobsAt(1), attemptAt(1, 1)]));
    assert.ok(!r.checks.some((c) => c.name === "CI vs main"));
    assert.equal(r.armLine, "not armable: CI");
});

test("main's run is read through its latest attempt, and when it is not readable no job is called red on main", () => {
    const mainRun = { ...mrun(10, C, "completed", "failure", "2026-01-01"), run_attempt: 2 };
    const table = { [RUNS]: { workflow_runs: [mainRun] }, [attemptAt(10, 2)]: RED_JOBS };
    assert.equal(m.ciVsMain(R, ["e2e"], goneGh(table, [jobsAt(10)])).detail, "1 of 1 failed job(s) also red on main at cccccccc");
    const c = m.ciVsMain(R, ["e2e"], goneGh(table, [jobsAt(10), attemptAt(10, 2)]));
    assert.equal(c.level, "info");
    assert.equal(c.detail, "main's newest completed run 10 is not readable: its jobs could not be read; whether any failed job is red on main too is unknown");
    assert.deepEqual(c.items, []);
});

test("main's newest queued run that is not readable is said so, and stays queued", () => {
    const gh = goneGh({ [RUNS]: { workflow_runs: [mrun(12, A, "queued", null, "2026-01-03"), mrun(10, C, "completed", "failure", "2026-01-01")] }, [jobsAt(10)]: RED_JOBS }, [jobsAt(12), attemptAt(12, 1)]);
    const { newest } = m.mainCi(R, gh);
    assert.equal(newest.status, "queued");
    assert.deepEqual(m.ciVsMain(R, ["e2e"], gh).items.slice(0, 2), ["main's newest runs are still queued; newest completed is cccccccc", "main's newest run 12 is not readable: its jobs could not be read"]);
    const line = m.formatMainLine({ head: { sha8: "aaaaaaaa", subject: "s" }, newest, completed: null, merged: [] });
    assert.ok(line.includes("newest tests aaaaaaaa queued (run 12 is not readable: its jobs could not be read)"), line);
});

test("a readable run is read once and judged as before, and an error other than a failed read is still thrown", () => {
    const asked = [];
    const runs = [run(1, "tests", "completed", "success")];
    const r = reportOverRuns(runs, goneGh({ [jobsAt(1)]: { jobs: [] } }, [], asked));
    assert.deepEqual(asked, [jobsAt(1)]);
    assert.deepEqual(ciOf(r), { name: "CI", level: "ok", detail: "`tests` completed with success", items: ["tests: completed/success (attempt 1, run 1)"], state: "success", failedJobs: [] });
    assert.equal(r.armLine, ARM_PREFIX + "3");
    assert.throws(() => m.headJobs(R, runs, { list: () => { throw new SyntaxError("bad JSON"); } }), SyntaxError);
});

// --- the board's main lines ---

test("the board's main lines: newest commit, newest and newest completed tests runs, merges of the last 24 h", () => {
    const now = Date.parse("2026-01-03T12:00:00Z");
    const gh = fakeGh({
        [RUNS]: { workflow_runs: [mrun(12, A, "in_progress", null, "2026-01-03"), mrun(10, C, "completed", "success", "2026-01-02")] },
        [`repos/${R}/commits/main`]: { sha: A, commit: { message: "feat(x): a subject\n\nbody" } },
        [`pr list --repo ${R} --state merged --search merged:>=2026-01-02T12:00:00Z --limit 100 --json number,title,mergeCommit,mergedAt`]: [
            { number: 7, title: "older", mergeCommit: { oid: D }, mergedAt: "2026-01-02T11:00:00Z" },
            { number: 8, title: "t".repeat(70), mergeCommit: { oid: B }, mergedAt: "2026-01-02T13:00:00Z" },
            { number: 9, title: "newest", mergeCommit: { oid: A }, mergedAt: "2026-01-03T11:00:00Z" },
        ],
    });
    const b = m.mainBoard(R, gh, now);
    assert.equal(m.formatMainLine(b), [
        "main  commit aaaaaaaa feat(x): a subject  newest tests aaaaaaaa in_progress  newest completed tests cccccccc success",
        "merged in the last 24 h: 2",
        "  #9  aaaaaaaa  newest",
        `  #8  bbbbbbbb  ${"t".repeat(59)}…`,
    ].join("\n"));
});

// --- who a flag goes to ---

const flagged = (name, detail = "d") => ({ name, level: "flag", detail, items: [] });
const lineOf = (checks, name) => m.renderReport(checks, "ARM").split("\n").find((l) => l.includes(`  ${name}: `));

test("each destination: the human line ends in it and the flag carries `to`", () => {
    const rows = [
        ["CI", "flaky-ci", " -> flaky-ci"],
        ["conflict with main", "desk", " -> desk (a code conflict edit is read by the reviewer who named the PR)"],
        ["commits", "desk", " -> desk (a code conflict edit is read by the reviewer who named the PR)"],
        ["removed test lines", "desk", " -> desk (when no assertion changed; a removed or changed assertion goes to the coordinator)"],
        ["red-team files", "coordinator", " -> coordinator"],
        ["deleted tests", "coordinator", " -> coordinator"],
        ["test hooks", "coordinator", " -> coordinator"],
        ["hand-merge files", "coordinator", " -> coordinator"],
        ["posts after the naming", "coordinator", " -> coordinator"],
        ["post from another account", "desk", " -> desk"],
        ["closing keywords", "lane", " -> lane"],
        ["footer", "lane", " -> lane"],
    ];
    for (const [name, to, tail] of rows) {
        const c = flagged(name);
        assert.equal(m.withDestinations([c])[0].to, to, name);
        assert.equal(lineOf([c], name), `flag  ${name}: d${tail}`, name);
    }
});

test("the state flag goes by its fault: not OPEN to the coordinator, DIRTY to the desk, no label to the lane", () => {
    assert.equal(m.destinationOf(flagged("state", "x; not OPEN (CLOSED)")).to, "coordinator");
    assert.equal(m.destinationOf(flagged("state", "x; DIRTY: conflicts with base")).to, "desk");
    assert.equal(m.destinationOf(flagged("state", "x; no topic label")).to, "lane");
});

test("an unknown flag kind goes to the coordinator", () => {
    const c = flagged("something new");
    assert.equal(m.withDestinations([c])[0].to, "coordinator");
    assert.equal(lineOf([c], "something new"), "flag  something new: d -> coordinator");
});

test("a flag-free check has no destination, and a run merely in progress is a wait", () => {
    const ci = m.judgeCi([run(1, "tests", "in_progress", null)], {}, []);
    assert.equal(ci.level, "info");
    assert.equal(m.destinationOf(ci), null);
    assert.equal(m.destinationOf(ok("state")), null);
});

test("the summary line lists the distinct destinations in a fixed order, only when one is not the reviewer", () => {
    const out = m.renderReport([flagged("footer"), flagged("verdict"), flagged("CI"), flagged("footer")], "ARM").split("\n");
    assert.ok(out.includes("goes to: reviewer, flaky-ci, lane"), out.join("\n"));
    assert.equal(out.at(-1), "ARM");
});

test("a report open only on verdict and CI prints no summary line and the same arm line", () => {
    const checks = [{ ...ok("state"), detail: "d", items: [] }, flagged("verdict"), { name: "CI", level: "info", detail: "d", items: [] }];
    const text = m.renderReport(checks, "not armable: verdict, CI");
    assert.ok(!text.includes("goes to:"));
    assert.ok(text.endsWith("\n\nnot armable: verdict, CI"));
    assert.equal(m.exitCode(checks), 1);
});

test("the JSON report differs from before only by `to` on its flags", () => {
    const pr = { number: 9, state: "OPEN", headRefOid: H, headRefName: "x", title: "feat: x", labels: [{ name: "@core" }], mergeStateStatus: "CLEAN", body: "text" };
    const files = [{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 0 }];
    const ci = m.judgeCi([run(1, "tests", "completed", "success")], {}, []);
    const checks = m.buildChecks(pr, [{ sha: H, parents: 1, message: "feat: x" }], files, [], ci, { commitChecks: [], clean: {}, ofMain: {} });
    const before = checks.map((c) => ({ ...c }));
    const r = m.finishReport(pr, files, checks, ci, { repo: R, session: "s", gh: fakeGh({}) });
    assert.deepEqual(r.checks.map(({ to, ...rest }) => rest), before);
    for (const c of r.checks) assert.equal("to" in c, c.level === "flag", c.name);
    assert.equal(r.checks.find((c) => c.name === "footer").to, "lane");
    assert.equal(r.checks.find((c) => c.name === "verdict").to, "reviewer");
});

test("the verdict flag goes by its state: none to a first review, a change asked at the head to the lane, an older head to a re-review", () => {
    const v = (comments, head = H, commits = [{ sha: H, parents: 1 }]) => {
        const r = m.resolveVerdict(comments, commits, head);
        return { name: "verdict", level: r.level, detail: r.detail, items: [], state: r.state, atHead: r.atHead };
    };
    const FIRST = " -> reviewer (first review: see the `review` line below)", REREVIEW = " -> reviewer (re-review by the reviewer who asked; a clean merge of main needs none)";
    const none = v([]);
    assert.equal(lineOf([none], "verdict"), `flag  verdict: ${none.detail}${FIRST}`);
    const asked = v([{ ...BY_OWNER, id: 1, created_at: "2026-01-01", body: `Reviewed at ${H}, change asked.` }]);
    assert.equal(asked.state, "change asked");
    assert.equal(lineOf([asked], "verdict"), `flag  verdict: ${asked.detail} -> lane (repair, then back to the reviewer who asked)`);
    assert.equal(m.withDestinations([asked])[0].to, "lane");
    const askedOld = v([{ ...BY_OWNER, id: 1, created_at: "2026-01-01", body: `Reviewed at ${A}, change asked.` }]);
    assert.equal(lineOf([askedOld], "verdict"), `flag  verdict: ${askedOld.detail}${REREVIEW}`);
    const namedOld = v([{ ...BY_OWNER, id: 1, created_at: "2026-01-01", body: `Named ${A}, no change asked.` }], H, [{ sha: A, parents: 1 }, { sha: H, parents: 1 }]);
    assert.equal(namedOld.level, "flag");
    assert.equal(lineOf([namedOld], "verdict"), `flag  verdict: ${namedOld.detail}${REREVIEW}`);
    assert.equal(m.withDestinations([namedOld])[0].to, "reviewer");
});

test("through the real report: a change asked at the head goes to the lane, at an older head or with no verdict to the reviewer", () => {
    const report = (comments) => {
        const pr = { number: 9, state: "OPEN", headRefOid: H, headRefName: "x", title: "feat: x", labels: [{ name: "@core" }], mergeStateStatus: "CLEAN", body: "text\n<!-- agent-post: x -->" };
        const ci = m.judgeCi([run(1, "tests", "completed", "success")], {}, []);
        const files = [{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 0 }];
        const checks = m.buildChecks(pr, [{ sha: H, parents: 1, message: "feat: x" }], files, comments, ci, { commitChecks: [], clean: {}, ofMain: {} });
        return m.finishReport(pr, files, checks, ci, { repo: R, session: "s", gh: fakeGh({}) });
    };
    const verdictOf = (r) => r.checks.find((c) => c.name === "verdict");
    const post = (sha) => [{ ...BY_OWNER, id: 1, created_at: "2026-01-01", body: `Reviewed at ${sha}, change asked.`, kind: "issue" }];
    const text = (r) => m.renderReport(r.checks, r.armLine).split("\n").find((l) => l.includes("  verdict: "));
    const atHead = verdictOf(report(post(H)));
    assert.equal(atHead.state, "change asked");
    assert.equal(atHead.to, "lane");
    assert.match(text(report(post(H))), / -> lane \(repair/);
    const older = verdictOf(report(post(A)));
    assert.equal(older.to, "reviewer");
    assert.match(text(report(post(A))), / -> reviewer \(re-review/);
    const none = verdictOf(report([]));
    assert.equal(none.to, "reviewer");
    assert.match(text(report([])), / -> reviewer \(first review: see the/);
});

test("through buildChecks: a PR both not OPEN and DIRTY goes to the coordinator, only not OPEN to the coordinator, only DIRTY to the desk", () => {
    const to = (prOver) => {
        const s = reportChecks([], prOver).find((c) => c.name === "state");
        assert.equal(s.level, "flag");
        return m.destinationOf(s).to;
    };
    assert.equal(to({ state: "CLOSED", mergeStateStatus: "DIRTY" }), "coordinator");
    assert.equal(to({ state: "CLOSED" }), "coordinator");
    assert.equal(to({ mergeStateStatus: "DIRTY" }), "desk");
    assert.equal(to({ labels: [] }), "lane");
});

// --- who to ask for a first review ---

const REVIEW_CHECKS = [{ name: "verdict", level: "flag", detail: "no verdict", items: [], state: "none or stale", atHead: undefined }];
const ARM = "not armable: verdict";
const REPORT = { pr: 12, checks: REVIEW_CHECKS, armLine: ARM };
const found = (o) => () => ({ pick: null, stale: false, ask: null, ...o });
const ask = (o) => m.firstReview(REPORT, { repo: "wanderdev0/window-ml", files: ["src/a.ts"], ...o });

test("a first review names the pick and the whole message to send, above the arm line", () => {
    const review = ask({ load: found({ pick: "reviews-2" }) });
    const raw = m.renderReport(REVIEW_CHECKS, ARM);
    assert.equal(review.message, `Can you take the first review of #12 now? Answer yes or no.\n${raw.replace("first review: see the `review` line below", "first review")}\nEnd every turn with: REVIEW-QUEUE: active #n; waiting #n`);
    const text = m.renderReport(REVIEW_CHECKS, ARM, review);
    assert.ok(text.includes(`review: ask reviews-2. Send it this message:\n----- message -----\n${review.message}\n----- end of message -----`), text);
    assert.equal(text.split("\n").at(-1), ARM);
    assert.match(m.renderReport(REVIEW_CHECKS, ARM, ask({ load: found({ pick: "reviews-3", stale: true }) })), /review: ask reviews-3 \(ask first, its line is stale\)/);
});

test("with no pick the report says to ask the desk, with the reason", () => {
    const review = ask({ load: found({ ask: "no transcript folder given" }) });
    assert.deepEqual(review, { note: "ask the desk for a reviewer (no transcript folder given)" });
    assert.ok(m.renderReport(REVIEW_CHECKS, ARM, review).includes("\nreview: ask the desk for a reviewer (no transcript folder given)\n"));
});

test("a re-review gets no pick, and another repository or a docs or notebook PR goes to the coordinator", () => {
    const load = () => assert.fail("no pick is read");
    const rereview = { ...REPORT, checks: [{ ...REVIEW_CHECKS[0], atHead: false }] };
    assert.equal(m.firstReview(rereview, { repo: "wanderdev0/window-ml", files: ["src/a.ts"], load }), null);
    assert.match(ask({ repo: "o/other", load }).note, /coordinator/);
    assert.match(ask({ files: ["docs/a.md", "notebooks/n/a.ipynb"], load }).note, /coordinator/);
});

/** `firstReview` over a real report of a PR with no verdict, its pick always found: a PR field, file list or CI run may differ. */
function firstOf({ prOver = {}, files = ["src/a.ts"], status = "modified", conclusion = "success", commitChecks = [] } = {}) {
    const pr = { number: 9, state: "OPEN", headRefOid: H, headRefName: "x", title: "feat: x", labels: [{ name: "@core" }], mergeStateStatus: "CLEAN", body: "text\n<!-- agent-post: x -->", ...prOver };
    const ci = m.judgeCi([run(1, "tests", "completed", conclusion)], { 1: [{ name: "unit", status: "completed", conclusion }] }, []);
    const changed = files.map((filename) => ({ filename, status, additions: 1, deletions: 0 }));
    const checks = m.buildChecks(pr, [{ sha: H, parents: 1, message: "feat: x" }], changed, [], ci, { commitChecks, clean: {}, ofMain: {} });
    const review = m.firstReview({ pr: 9, checks, armLine: "ARM" }, { repo: R, files, load: found({ pick: "reviews-2" }) });
    return { checks, review };
}
const flagsOf = (checks) => checks.filter((c) => c.level === "flag").map((c) => c.name);

test("a closing keyword holds the first review: one line, no message", () => {
    const { checks, review } = firstOf({ prOver: { body: "Fixes #12\n<!-- agent-post: x -->" } });
    assert.deepEqual(review, { note: "not yet, clear first: closing keywords" });
    assert.ok(m.renderReport(checks, "ARM", review).endsWith("\n\nreview: not yet, clear first: closing keywords\n\nARM"));
});

test("a deleted test holds the first review", () => {
    assert.deepEqual(firstOf({ files: ["tests/a.test.mjs"], status: "removed" }).review, { note: "not yet, clear first: deleted tests" });
});

test("a PR that is not open holds the first review", () => {
    assert.deepEqual(firstOf({ prOver: { state: "CLOSED" } }).review, { note: "not yet, clear first: state" });
});

test("hand-merge files alone do not hold the first review", () => {
    const { checks, review } = firstOf({ files: ["scripts/merge-when-green.mjs"] });
    assert.deepEqual(flagsOf(checks), ["hand-merge files", "verdict"]);
    assert.equal(review.pick, "reviews-2");
});

test("red CI alone does not hold the first review", () => {
    const { checks, review } = firstOf({ conclusion: "failure" });
    assert.deepEqual(flagsOf(checks), ["verdict", "CI"]);
    assert.equal(review.pick, "reviews-2");
});

test("a conflict with main holds the first review", () => {
    assert.deepEqual(firstOf({ commitChecks: [flagged("conflict with main")] }).review, { note: "not yet, clear first: conflict with main" });
});

test("a missing footer holds the first review", () => {
    assert.deepEqual(firstOf({ prOver: { body: "text" } }).review, { note: "not yet, clear first: footer" });
});

test("the commits, removed-test-lines, red-team and test-hook notices do not hold the first review", () => {
    const notices = ["commits", "removed test lines", "red-team files", "test hooks"];
    const { checks, review } = firstOf({ commitChecks: notices.map((n) => flagged(n)) });
    assert.deepEqual(flagsOf(checks), [...notices, "verdict"]);
    assert.equal(review.pick, "reviews-2");
    assert.match(review.message, /^Can you take the first review of #9 now\?/);
});

test("a state flag on an open PR, here a missing topic label, does not hold the first review", () => {
    const { checks, review } = firstOf({ prOver: { labels: [] } });
    assert.deepEqual(flagsOf(checks), ["state", "verdict"]);
    assert.equal(review.pick, "reviews-2");
});

test("posts after the naming alone do not hold the first review", () => {
    const checks = [...REVIEW_CHECKS, flagged("posts after the naming")];
    assert.equal(m.firstReview({ ...REPORT, checks }, { repo: R, files: ["src/a.ts"], load: found({ pick: "reviews-2" }) }).pick, "reviews-2");
});

test("the message sent to the reviewer points at no line below it", () => {
    const { checks, review } = firstOf();
    assert.match(m.renderReport(checks, "ARM"), /see the `review` line below/);
    assert.ok(!review.message.includes("line below"), review.message);
    assert.match(review.message, / -> reviewer \(first review\)/);
});

test("a PR with both docs and code files gets a reviewer, not the coordinator", () => {
    assert.equal(ask({ files: ["docs/a.md", "src/a.ts"], load: found({ pick: "reviews-2" }) }).pick, "reviews-2");
});

test("the folder flags are parsed", () => {
    const o = m.parseArgs(["12", "--transcripts", "t", "--sessions", "s"]);
    assert.deepEqual([o.pr, o.transcripts, o.sessions], [12, "t", "s"]);
});

// --- a merge's hand edits nobody has read withhold the arm line ---

const OLD = "1".repeat(40), EDIT = "5f295602".padEnd(40, "0"), EDIT2 = "abcdef12".padEnd(40, "0"), TIP = "2".repeat(40);
const FILES = ["src/a.ts", "tests/b.test.mjs"];
/** The report on a PR of an ordinary commit, then each of `merges` (hand-edited unless `clean`), then TIP when `tip`. */
function mergeReport(comments, { clean = false, tip = false, merges = [EDIT] } = {}) {
    const commits = [{ sha: OLD, parents: 1, message: "feat: x" }, ...merges.map((sha) => ({ sha, parents: 2, message: "Merge main" })), ...(tip ? [{ sha: TIP, parents: 1, message: "docs: y" }] : [])];
    const head = commits.at(-1).sha;
    const pr = { number: 9, state: "OPEN", headRefOid: head, headRefName: "x", title: "feat: x", labels: [{ name: "@core" }], mergeStateStatus: "CLEAN", body: "text\n<!-- agent-post: harness=h work=lane session=lane-1 -->" };
    const files = [{ filename: "src/a.ts", status: "modified", additions: 1, deletions: 0 }];
    const ci = m.judgeCi([run(1, "tests", "completed", "success")], {}, []);
    const gitInfo = {
        commitChecks: [{ name: "commits", level: clean ? "ok" : "flag", detail: "d", items: [] }],
        clean: Object.fromEntries(merges.map((sha) => [sha, clean])), ofMain: Object.fromEntries(merges.map((sha) => [sha, true])),
        edits: clean ? {} : Object.fromEntries(merges.map((sha) => [sha, FILES])),
    };
    return m.finishReport(pr, files, m.buildChecks(pr, commits, files, comments, ci, gitInfo), ci, { repo: R, session: "s", gh: fakeGh({}) });
}
const from = (work, session, body, id = 2, at = "2026-01-02") => ({ ...BY_OWNER, id, created_at: at, body: `${body}\n<!-- agent-post: harness=h work=${work} session=${session} -->`, kind: "issue" });
const verdictAt = (sha, extra = "", id = 1, at = "2026-01-01") => from("reviews-2", "rev-1", `Named ${sha}, no change asked.${extra}`, id, at);
const reading = (sha = EDIT) => from("reviews-2", "rev-1", `Merge edits read: ${sha}`);
const editsOf = (r) => r.checks.find((c) => c.name === "merge edits unread");
const ARM_PREFIX = "node scripts/merge-when-green.mjs 9 --wait --merge --session s --read ";
const NOT_ARMED = /^not armable: (?:.*, )?merge edits unread$/;

test("a verdict at or after the merge with no reading line: the flag names it, no arm line, exit 1", () => {
    for (const r of [mergeReport([verdictAt(EDIT)]), mergeReport([verdictAt(TIP)], { tip: true })]) {
        assert.match(r.armLine, NOT_ARMED);
        const line = m.renderReport(r.checks, r.armLine).split("\n").find((l) => l.includes("  merge edits unread: "));
        assert.equal(line, `flag  merge edits unread: 5f295602 (src/a.ts, tests/b.test.mjs); a reviewer reads them and writes on its own line \`Merge edits read: ${EDIT}\` -> reviewer`);
        assert.deepEqual(r.mergeEdits, [{ sha: EDIT, files: FILES, read: false, by: null }]);
        assert.equal(m.exitCode(r.checks), 1);
    }
});

test("the reading line in the verdict comment or in a separate post arms the head and exits 0", () => {
    const cases = [
        [[verdictAt(EDIT, `\n\nMerge edits read: ${EDIT}`)], "1", 1],
        [[verdictAt(EDIT), reading("`5f295602`")], "1,2", 2],
        [[verdictAt(EDIT), reading("5f295602\r")], "1,2", 2],
    ];
    for (const [posts, ids, by] of cases) {
        const r = mergeReport(posts);
        assert.equal(r.armLine, ARM_PREFIX + ids);
        assert.equal(editsOf(r).level, "ok");
        assert.equal(r.checks.find((c) => c.name === "commits").level, "info");
        assert.deepEqual(r.mergeEdits, [{ sha: EDIT, files: FILES, read: true, by }]);
        assert.equal(m.exitCode(r.checks), 0);
    }
});

test("an older verdict and a later reading post: the arm line, with that post read", () => {
    const r = mergeReport([verdictAt(OLD), reading("5f295602")]);
    assert.equal(r.armLine, ARM_PREFIX + "1,2");
    assert.equal(m.exitCode(r.checks), 0);
});

test("prose naming the sha, a short, quoted or indented line, and a change-asked post holding the line read nothing", () => {
    const bodies = [`I read the edit in ${EDIT}.`, `Read it. Merge edits read: ${EDIT}`, `> Merge edits read: ${EDIT}`, `    Merge edits read: ${EDIT}`,
        `Merge edits read: ${EDIT} not yet`, "Merge edits read: 5f29560", "Merge edits read: 5f295602zz", `Reviewed at ${OLD}, change asked.\nMerge edits read: ${EDIT}`];
    for (const body of bodies) {
        const r = mergeReport([from("reviews-2", "rev-1", body, 0, "2025-12-31"), verdictAt(EDIT)]);
        assert.equal(editsOf(r).level, "flag", body);
        assert.match(r.armLine, NOT_ARMED, body);
    }
});

test("the reading line from the PR's own session, a non-reviewer or no agent-post line reads nothing", () => {
    const line = `Merge edits read: ${EDIT}`;
    const posts = [from("reviews-2", "lane-1", line), from("coordinator", "other", line), from("repl-specs", "other", line), from("lane", "other", line),
        { ...BY_OWNER, id: 2, created_at: "2026-01-02", body: line, kind: "issue" }];
    for (const p of posts) {
        const r = mergeReport([verdictAt(EDIT), p]);
        assert.equal(editsOf(r).level, "flag", p.body);
        assert.match(r.armLine, /^not armable: .*merge edits unread/, p.body);
    }
});

test("one post reads two merges; a post reading one leaves the other flagged", () => {
    const merges = [EDIT, EDIT2];
    const both = mergeReport([verdictAt(EDIT2), from("reviews-3", "rev-2", `Merge edits read: ${EDIT}\nMerge edits read: abcdef12`)], { merges });
    assert.equal(both.armLine, ARM_PREFIX + "1,2");
    assert.deepEqual(both.mergeEdits.map((e) => e.by), [2, 2]);
    const one = mergeReport([verdictAt(EDIT2), reading()], { merges });
    assert.match(one.armLine, NOT_ARMED);
    assert.match(editsOf(one).detail, /^abcdef12 \(/);
});

test("a clean merge of main behind an older verdict is as before: armed, and no merge-edits line", () => {
    const r = mergeReport([verdictAt(OLD)], { clean: true });
    assert.equal(editsOf(r), undefined);
    assert.deepEqual(r.mergeEdits, []);
    assert.equal(r.armLine, ARM_PREFIX + "1");
});

test("no verdict yet: the reviewer is still named, and the message lists the merges and the line to write", () => {
    const r = mergeReport([]);
    assert.match(r.armLine, /^not armable: .*merge edits unread/);
    const review = m.firstReview(r, { repo: "wanderdev0/window-ml", files: ["src/a.ts"], load: () => ({ pick: "reviews-2", stale: false, ask: null }) });
    assert.equal(review.pick, "reviews-2");
    assert.ok(review.message.split("\n").includes(`- ${EDIT} (src/a.ts, tests/b.test.mjs): \`Merge edits read: ${EDIT}\``), review.message);
});

test("a merge's edit in a file with no conflict is listed with the conflicted one", () => {
    const dir = mkdtempSync(join(tmpdir(), "pr-intake-"));
    // a hook's GIT_DIR would point these commands at the real repository
    for (const k of Object.keys(process.env)) if (k.startsWith("GIT_")) delete process.env[k];
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" });
    const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const commit = (files) => { for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t); git("add", ...Object.keys(files)); git("commit", "-qm", "c"); };
    try {
        git("init", "-q", "-b", "main");
        commit({ "clash.txt": "base\n", "quiet.txt": "base\n" });
        git("checkout", "-qb", "side");
        commit({ "clash.txt": "side\n" });
        git("checkout", "-q", "main");
        commit({ "clash.txt": "main\n" });
        git("checkout", "-q", "side");
        assert.throws(() => git("merge", "main"));
        commit({ "clash.txt": "both\n", "quiet.txt": "edited by hand\n" });
        assert.deepEqual(m.mergeEdit(git("rev-parse", "HEAD"), dir), { clean: false, files: ["clash.txt", "quiet.txt"] });
        // with no conflict at all, a hand edit still makes the merge unclean and is named
        git("checkout", "-qb", "other", "main");
        commit({ "new.txt": "n\n" });
        git("merge", "-q", "--no-ff", "--no-commit", "side");
        commit({ "quiet.txt": "edited again\n" });
        assert.deepEqual(m.mergeEdit(git("rev-parse", "HEAD"), dir), { clean: false, files: ["quiet.txt"] });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// --- what counts as reading a merge's hand edits, and what a reading post leaves to read ---

test("P1 a reading line inside a code fence reads nothing", () => {
    for (const f of ["```", "~~~", "````md"]) {
        const r = mergeReport([verdictAt(EDIT), from("reviews-2", "rev-1", `Write this line:\n\n${f}\nMerge edits read: ${EDIT}\n${f.replace("md", "")}`)]);
        assert.equal(editsOf(r).level, "flag", f);
        assert.match(r.armLine, /^not armable: .*merge edits unread/, f);
    }
});

test("P2 a conflict settled as the side git left in the tree is a hand edit too", () => {
    const dir = mkdtempSync(join(tmpdir(), "pr-intake-"));
    for (const k of Object.keys(process.env)) if (k.startsWith("GIT_")) delete process.env[k];
    Object.assign(process.env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" });
    const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const write = (t) => { writeFileSync(join(dir, "gone.txt"), t); git("add", "gone.txt"); git("commit", "-qm", "c"); };
    try {
        git("init", "-q", "-b", "main");
        write("base\n");
        git("checkout", "-qb", "side");
        write("side\n");
        git("checkout", "-q", "main");
        git("rm", "-q", "gone.txt");
        git("commit", "-qm", "d");
        git("checkout", "-q", "side");
        assert.throws(() => git("merge", "main"));
        git("add", "gone.txt");
        git("commit", "-qm", "m");
        assert.deepEqual(m.mergeEdit(git("rev-parse", "HEAD"), dir), { clean: false, files: ["gone.txt"] });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("P3 a reviewer's post after the naming that says more than the reading line is still one to read", () => {
    const r = mergeReport([verdictAt(EDIT), from("reviews-3", "rev-2", `1. src/a.ts:4 drops the null check.\n\nMerge edits read: ${EDIT}`)]);
    assert.equal(editsOf(r).level, "ok");
    assert.match(r.armLine, /^not armable: posts after the naming$/);
});

test("P4 a read merge of a branch other than main is named as that", () => {
    const v = m.resolveVerdict([verdictAt(OLD)], [{ sha: OLD, parents: 1 }, { sha: EDIT, parents: 2, clean: false, ofMain: false, read: true }], EDIT);
    assert.equal(v.level, "flag");
    assert.match(v.detail, /a merge of a branch other than main$/);
});

test("P5 a later reviewer's post with no reading line is still one to read", () => {
    const r = mergeReport([verdictAt(EDIT), reading(), from("reviews-3", "rev-2", "1. src/a.ts:4 drops the null check.", 3, "2026-01-03")]);
    assert.equal(editsOf(r).level, "ok");
    assert.match(r.armLine, /^not armable: posts after the naming$/);
});

test("P6 a work that only contains reviews-<n>, a line with no session, and a quoted reviewer line above the lane's own read nothing", () => {
    const line = `Merge edits read: ${EDIT}`;
    const quoted = `<!-- agent-post: harness=h work=reviews-2 session=rev-1 -->\n${line}`;
    const posts = [from("old-reviews-2", "other", line), from("reviews-2x", "other", line), from("lane", "lane-1", quoted),
        { ...BY_OWNER, id: 2, created_at: "2026-01-02", body: `${line}\n<!-- agent-post: harness=h work=reviews-2 -->`, kind: "issue" }];
    for (const p of posts) assert.equal(editsOf(mergeReport([verdictAt(EDIT), p])).level, "flag", p.body);
});

test("a reading line inside an HTML comment, or in a fence a shorter one does not close, reads nothing; the visible footer line is not more to read", () => {
    const line = `Merge edits read: ${EDIT}`;
    for (const body of [`<!--\n${line}\n-->`, `text <!-- a\n${line}\n-->`, `\`\`\`\`md\n\`\`\`\n${line}\n\`\`\`\``])
        assert.equal(editsOf(mergeReport([verdictAt(EDIT), from("reviews-3", "rev-2", body)])).level, "flag", body);
    const after = mergeReport([verdictAt(EDIT), from("reviews-3", "rev-2", `\`\`\`js\nx\n\`\`\`\nWrite \`<!--\` first.\n${line}`)]);
    assert.equal(editsOf(after).level, "ok");
    const footed = mergeReport([verdictAt(EDIT), from("reviews-3", "rev-2", `${line}\n\n> *Drafted by Claude Code · work: reviews-3 · session 206e0d4a · m*`)]);
    assert.equal(footed.armLine, ARM_PREFIX + "1,2");
});

// --- coordinator clearance after the naming ---

const CLEAR = `Coordinator clearance: ${H}`;
/** The checks of a PR named at its head H (post 3), then one later post 4 with `body`. */
const clearedChecks = (body, work = "repl-specs") => reportChecks([named(3, "2026-01-03"), from(work, "coord-1", body, 4, "2026-01-04")]);
/** Asserts the later post voids the naming and stays out of `--read`. */
function stillToRead(checks, why) {
    assert.equal(m.armLine(checks, { pr: 9 }), "not armable: posts after the naming", why);
    assert.deepEqual(checks.find((c) => c.name === "posts after the naming").read, [3], why);
}

test("a coordinator clearance at the head after the naming keeps the PR armable, with its id in --read", () => {
    for (const body of [CLEAR, `Coordinator clearance: ${H.slice(0, 8)}`, `Coordinator clearance: \`${H}\`\r`, `${CLEAR}\n\nThe spec hunk and the red-team rows are cleared. This is no verdict on code.`]) {
        const checks = clearedChecks(body);
        assert.equal(m.armLine(checks, { pr: 9, session: "s" }), ARM_PREFIX + "3,4", body);
        assert.equal(m.exitCode(checks), 0, body);
    }
});

test("a clearance naming an older head, or fewer than 8 characters of this one, is still one to read", () => {
    for (const sha of [A, A.slice(0, 8), H.slice(0, 7), `${H.slice(0, 8)}a`]) stillToRead(clearedChecks(`Coordinator clearance: ${sha}`), sha);
});

test("a clearance line inside a code fence is still one to read", () => {
    stillToRead(clearedChecks(`Write this line:\n\n\`\`\`\n${CLEAR}\n\`\`\``));
});

test("a clearance line inside an HTML comment is still one to read", () => {
    stillToRead(clearedChecks(`Cleared.\n<!--\n${CLEAR}\n-->`));
});

test("a clearance that is not on a line of its own is still one to read", () => {
    for (const body of [`Done. ${CLEAR}`, `> ${CLEAR}`, `${CLEAR} for the spec only`]) stillToRead(clearedChecks(body), body);
});

test("a clearance under another work slug, or with no agent-post line, is still one to read", () => {
    for (const work of ["reviews-2", "lane", "repl-specs-2", "old-repl-specs"]) stillToRead(clearedChecks(CLEAR, work), work);
    stillToRead(reportChecks([named(3, "2026-01-03"), { ...BY_OWNER, id: 4, created_at: "2026-01-04", body: CLEAR, kind: "issue" }]));
});

test("a clearance that also says change asked is still one to read", () => {
    for (const text of ["One change asked in the spec.", "Change asked: reword section 2.", "Two changes asked in the spec.", "The spec hunk is cleared, no change asked."]) stillToRead(clearedChecks(`${CLEAR}\n\n${text}`), text);
    // as a verdict's first line it is the verdict, and the naming no longer stands
    assert.match(m.armLine(clearedChecks(`Reviewed at ${H}, change asked.\n${CLEAR}`), { pr: 9 }), /^not armable: verdict/);
});

test("a clearance clears its own post only, and an ordinary post after the naming is still one to read", () => {
    stillToRead(clearedChecks("The spec hunk is cleared."));
    const checks = reportChecks([named(3, "2026-01-03"), from("repl-specs", "coord-1", CLEAR, 4, "2026-01-04"), from("lane", "lane-1", "one question", 5, "2026-01-05")]);
    assert.equal(m.armLine(checks, { pr: 9 }), "not armable: posts after the naming");
    assert.deepEqual(checks.find((c) => c.name === "posts after the naming").items, ["post after the naming: 5"]);
});

// --- a post counts only from the repository owner's account ---

const OWNER = "wanderdev0", OTHER = "someone-else";
/** A comment as GitHub's REST lists give it; no `login` leaves `user` null, as for a deleted account. */
const raw = (id, login, body, day = id) => ({ id, created_at: `2026-01-0${day}T00:00:00Z`, body, user: login ? { login } : null });
const footed = (work, session, body) => `${body}\n<!-- agent-post: harness=h work=${work} session=${session} -->`;
const posts = (...issue) => m.postsOf({ issue }, R);
const NAMING = `Named ${H}, no change asked.`, ASKING = `Reviewed at ${H}, change asked.`;
const checkOf = (checks, name) => checks.find((c) => c.name === name);
/** The report's lines that flag a post from another account. */
const othersOf = (checks) => m.renderReport(checks, "ARM").split("\n").filter((l) => l.includes("  post from another account: "));
const otherLine = (id, by) => `flag  post from another account: ${id} by ${by}, not the repository owner; someone must read it, then add ${id} to \`--read\` by hand -> desk`;
/** The accounts that are not the owner's: another login, one that only contains the owner's, and none at all. */
const NOT_OWNER = [OTHER, `${OWNER}-2`, `x${OWNER}`, null];

test("a naming from another account is no verdict, whatever its footer says", () => {
    for (const login of NOT_OWNER) {
        for (const body of [NAMING, footed("reviews-2", "rev-1", NAMING)]) {
            const checks = reportChecks(posts(raw(1, login, body)));
            assert.equal(checkOf(checks, "verdict").state, "none or stale", String(login));
            assert.match(m.armLine(checks, { pr: 9 }), /^not armable: verdict/, String(login));
        }
    }
    assert.equal(checkOf(reportChecks(posts(raw(1, OWNER, NAMING))), "verdict").state, "named");
});

test("a change asked from another account is no verdict, and the owner's naming stands beside it", () => {
    const checks = reportChecks(posts(raw(1, OWNER, NAMING), raw(2, OTHER, ASKING)));
    assert.equal(checkOf(checks, "verdict").state, "named");
    assert.equal(m.armLine(checks, { pr: 9, session: "s" }), ARM_PREFIX + "1");
});

test("the owner's change asked stays the latest verdict when a later post from another account names the same head", () => {
    const checks = reportChecks(posts(raw(1, OWNER, ASKING), raw(2, OTHER, footed("reviews-2", "rev-1", NAMING))));
    const v = checkOf(checks, "verdict");
    assert.equal(v.state, "change asked");
    assert.match(v.detail, /\(post 1\) is the latest verdict/);
    assert.match(m.armLine(checks, { pr: 9 }), /^not armable: verdict/);
});

test("an inline comment or a review from another account is no verdict either; the owner's review is", () => {
    const review = (login) => ({ id: 1, submitted_at: "2026-01-01T00:00:00Z", body: NAMING, user: { login } });
    const state = (lists) => checkOf(reportChecks(m.postsOf(lists, R)), "verdict").state;
    assert.equal(state({ inline: [raw(1, OTHER, NAMING)] }), "none or stale");
    assert.equal(state({ inline: [raw(1, OWNER, NAMING)] }), "named");
    assert.equal(state({ reviews: [review(OTHER)] }), "none or stale");
    assert.equal(state({ reviews: [review(OWNER)] }), "named");
});

test("another account's verdict is no base for the removed test lines", () => {
    const marks = m.verdictMarks(posts(raw(1, OWNER, `Reviewed at ${A}, change asked.`), raw(2, OTHER, `Named ${B}, no change asked.`)));
    assert.deepEqual(m.deltaBase(marks, () => true), { sha: A });
});

test("a coordinator clearance from another account does not count and is left out of --read", () => {
    const later = (login) => reportChecks(posts(raw(3, OWNER, NAMING), raw(4, login, footed("repl-specs", "coord-1", CLEAR))));
    for (const login of NOT_OWNER) {
        assert.equal(m.armLine(later(login), { pr: 9, session: "s" }), ARM_PREFIX + "3", String(login));
        assert.equal(othersOf(later(login)).length, 1, String(login));
    }
    assert.equal(m.armLine(later(OWNER), { pr: 9, session: "s" }), ARM_PREFIX + "3,4");
});

test("a merge-edits-read line from another account reads nothing", () => {
    const report = (login) => mergeReport(posts(raw(1, login, footed("reviews-2", "rev-1", `Merge edits read: ${EDIT}`)), raw(2, OWNER, `Named ${EDIT}, no change asked.`)));
    for (const login of NOT_OWNER) {
        assert.equal(editsOf(report(login)).level, "flag", String(login));
        assert.match(report(login).armLine, NOT_ARMED, String(login));
    }
    assert.equal(report(OWNER).armLine, ARM_PREFIX + "1,2");
});

test("another account's post before the naming is left out of --read and flagged with its login", () => {
    const checks = reportChecks(posts(raw(1, OTHER, NAMING), raw(2, null, "hello"), raw(3, OWNER, NAMING)));
    assert.equal(m.armLine(checks, { pr: 9, session: "s" }), ARM_PREFIX + "3");
    assert.deepEqual(othersOf(checks), [otherLine(1, OTHER), otherLine(2, "an unknown account")]);
    assert.equal(m.exitCode(checks), 1);
    const lines = m.renderReport(checks, "ARM").split("\n");
    assert.ok(lines.includes(`        1  2026-01-01T00:00:00Z  issue  by ${OTHER}, not the repository owner  ${NAMING}`), lines.join("\n"));
    assert.ok(lines.includes(`        3  2026-01-03T00:00:00Z  issue  ${NAMING}`), lines.join("\n"));
});

test("another account's post after the naming is left out of --read and flagged with its login; the arm line is still printed", () => {
    const checks = reportChecks(posts(raw(3, OWNER, NAMING), raw(4, OTHER, "one question")));
    assert.equal(m.armLine(checks, { pr: 9, session: "s" }), ARM_PREFIX + "3");
    assert.deepEqual(othersOf(checks), [otherLine(4, OTHER)]);
    assert.equal(checkOf(checks, "posts after the naming").level, "ok");
});

test("with no naming, another account's post is flagged too", () => {
    assert.deepEqual(othersOf(reportChecks(posts(raw(1, OTHER, "hello")))), [otherLine(1, OTHER)]);
});

test("with only the owner's posts the arm line lists them as before and nothing is flagged for its account", () => {
    const checks = reportChecks(posts(raw(1, OWNER, ASKING), raw(2, OWNER, "fixed"), raw(3, OWNER, NAMING)));
    assert.equal(m.armLine(checks, { pr: 9, session: "s" }), ARM_PREFIX + "1,2,3");
    assert.deepEqual(othersOf(checks), []);
    assert.equal(m.exitCode(checks), 0);
    const after = reportChecks(posts(raw(3, OWNER, NAMING), raw(4, OWNER, "one question")));
    assert.equal(m.armLine(after, { pr: 9 }), "not armable: posts after the naming");
    assert.deepEqual(checkOf(after, "posts after the naming").items, ["post after the naming: 4"]);
});

test("the owner's login is compared without regard to case, against the owner of the repository asked about", () => {
    const state = (login, repo) => checkOf(reportChecks(m.postsOf({ issue: [raw(1, login, NAMING)] }, repo)), "verdict").state;
    assert.equal(state("WanderDev0", R), "named");
    assert.equal(state(OWNER, "WANDERDEV0/window-ml"), "named");
    assert.equal(state("o", "o/other"), "named");
    assert.equal(state(OWNER, "o/other"), "none or stale");
});

/** A post as the repository's own workflow writes it; `user` may override the account. */
const botPost = (id, body, user = {}) => ({ ...raw(id, "x", body), user: { login: "github-actions[bot]", type: "Bot", ...user } });
const NOTICE = "<!-- pr-conflicts -->\nThis branch conflicts with main.";
/** The report's text and exit code over these issue comments. */
const reportOf = (...issue) => {
    const checks = reportChecks(posts(...issue));
    return { text: m.renderReport(checks, m.armLine(checks, { pr: 9, session: "s" })), exit: m.exitCode(checks) };
};

test("the repository workflow's conflict notice is not flagged: the report is the one an owner's post gives", () => {
    const before = reportOf(botPost(1, NOTICE), raw(3, OWNER, NAMING));
    assert.deepEqual(before, reportOf(raw(1, OWNER, NOTICE), raw(3, OWNER, NAMING)));
    assert.equal(before.exit, 0);
    assert.equal(before.text.split("\n").at(-1), ARM_PREFIX + "1,3");
    assert.ok(before.text.includes("        1  2026-01-01T00:00:00Z  issue  <!-- pr-conflicts -->\n"), before.text);
    const after = reportOf(raw(3, OWNER, NAMING), botPost(4, NOTICE));
    assert.deepEqual(after, reportOf(raw(3, OWNER, NAMING), raw(4, OWNER, NOTICE)));
    assert.equal(after.text.split("\n").at(-1), "not armable: posts after the naming");
    assert.ok(after.text.includes("        post after the naming: 4\n"), after.text);
    assert.deepEqual(reportOf(botPost(1, NOTICE)), reportOf(raw(1, OWNER, NOTICE)));
});

test("the repository workflow's post is no verdict, no clearance and no reading line", () => {
    assert.equal(checkOf(reportChecks(posts(botPost(1, footed("reviews-2", "rev-1", NAMING)))), "verdict").state, "none or stale");
    const asked = checkOf(reportChecks(posts(raw(1, OWNER, ASKING), botPost(2, NAMING))), "verdict");
    assert.equal(asked.state, "change asked");
    stillToRead(reportChecks(posts(raw(3, OWNER, NAMING), botPost(4, footed("repl-specs", "coord-1", CLEAR)))));
    const read = mergeReport(posts(botPost(1, footed("reviews-2", "rev-1", `Merge edits read: ${EDIT}`)), raw(2, OWNER, `Named ${EDIT}, no change asked.`)));
    assert.equal(editsOf(read).level, "flag");
});

test("another bot's login, or the workflow's login on an account that is not a Bot, is another account", () => {
    const users = [{ login: "dependabot[bot]" }, { login: "some-app[bot]" }, { login: "GitHub-Actions[bot]" }, { login: "github-actions" }, { type: "User" }, { type: undefined }];
    for (const user of users) {
        const checks = reportChecks(posts(botPost(1, NOTICE, user), raw(3, OWNER, NAMING)));
        assert.deepEqual(othersOf(checks), [otherLine(1, user.login || "github-actions[bot]")], JSON.stringify(user));
        assert.equal(m.armLine(checks, { pr: 9, session: "s" }), ARM_PREFIX + "3", JSON.stringify(user));
    }
});
