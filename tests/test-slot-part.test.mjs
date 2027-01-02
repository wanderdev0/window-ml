// A waiting run of named test files or genres and the box: which commands, which worktrees, what is sent, and where it runs.
// Throwaway git repositories and a queue folder of its own; no real box, and nothing under ~/.config is read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NEVER_LEAVES, boxMark, partNames, partOnBox, partPlan, pushedBase, setBoxMark, sharedNever, PART_LONG_MS, PART_RUN_MAX_MS } from "../scripts/test-slot-part.mjs";
import { CHANGE_MAX_BYTES, CHANGE_MAX_FILES, CHANGE_MAX_PACKED } from "../scripts/box-patch.mjs";
import { attemptBoxJob, autoPartsEnabled, failedTitles } from "../scripts/test-slot-box.mjs";
import { acquire, beforeLeaving, look, placePart, routeToBox, startTime, stayedWhy } from "../scripts/test-slot.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MIN = 60_000, NODE = process.execPath, SHA = "a".repeat(40);
const TABLE = { ALL: ["a.test.mjs", "b.test.mjs", "new.test.mjs", "live.test.js"], GENRES: { core: {}, panel: {} } };
const iso = (ms) => new Date(ms).toISOString();
/** A fresh folder, removed when the test ends. */
const tmp = (t) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "slot-part-"))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

// --- which commands name tests ---

test("partNames reads plain lists of test files and genres, and nothing with an option that changes the run", () => {
    const read = (cmd, o = {}) => partNames({ cmd, cwd: "/r", repo: "/r", ...o });
    for (const [cmd, names] of [
        [["node", "scripts/test.mjs", "core"], ["core"]],
        [[NODE, "/r/scripts/test.mjs", "--files", "tests/a.test.mjs", "b.test.mjs"], ["tests/a.test.mjs", "b.test.mjs"]],
        [["node", "scripts/test.mjs", "--jobs", "2", "core", "--jobs=3"], ["core"]],
        [["npm", "test", "--", "core", "panel"], ["core", "panel"]],
        [["npm", "run", "test", "--", "--files", "a.test.mjs"], ["a.test.mjs"]],
        [["node", "--import", "tsx", "--test", "--test-timeout=60000", "tests/a.test.mjs", "./tests/b.test.mjs"], ["tests/a.test.mjs", "tests/b.test.mjs"]],
        [["node", "--import=tsx", "--test", "--test-concurrency=2", "tests/a.test.mjs"], ["tests/a.test.mjs"]],
    ]) assert.deepEqual(read(cmd), names, cmd.join(" "));
    for (const cmd of [
        ["npm", "test"], ["node", "scripts/test.mjs"], ["node", "scripts/test.mjs", "--jobs", "2"], ["npm", "run", "test:e2e"], ["npm", "test", "core"],
        ["node", "scripts/test.mjs", "--test-name-pattern", "x", "core"], ["node", "scripts/test.mjs", "--shard=1/3"], ["node", "scripts/test.mjs", "--jobs", "core"],
        ["node", "--test", "--test-name-pattern=x", "tests/a.test.mjs"], ["node", "--test", "--test-reporter-destination=f", "tests/a.test.mjs"],
        ["node", "--import", "./hook.mjs", "--test", "tests/a.test.mjs"], ["node", "--test"], ["node", "tests/a.test.mjs"], ["node", "--import", "tsx", "tests/a.test.mjs"],
        ["node", "--test", "/tmp/a.test.mjs"], ["node", "--test", "tests/sub/a.test.mjs"], ["node", "--test", "tests/a.test.mjs", "--import=x"],
        ["bash", "-c", "node --test tests/a.test.mjs"], ["timeout", "9", "node", "--test", "tests/a.test.mjs"], ["node", "scripts/other.mjs", "core"], [], null,
    ]) assert.equal(read(cmd), null, JSON.stringify(cmd));
    assert.equal(read(["npm", "test", "--", "core"], { kind: "batch" }), null);
    assert.equal(read(["npm", "test", "--", "core"], { cwd: "/other" }), null, "another checkout's command");
});

// --- the worktree's own setting ---

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
/** A clone with two committed test files and a second worktree. */
function clone(t) {
    const dir = tmp(t), main = path.join(dir, "main"), other = path.join(dir, "other");
    fs.mkdirSync(path.join(main, "tests"), { recursive: true });
    git(main, "init", "-q", "-b", "main");
    git(main, "config", "user.email", "test@example.invalid");
    git(main, "config", "user.name", "Test");
    for (const f of ["a", "b"]) fs.writeFileSync(path.join(main, "tests", `${f}.test.mjs`), "one\n");
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "first");
    git(main, "worktree", "add", "-q", "--detach", other);
    return { main, other, sha: git(main, "rev-parse", "HEAD"), edit: (cwd, f = "a", text = "two\n") => fs.writeFileSync(path.join(cwd, "tests", `${f}.test.mjs`), text) };
}

test("testslot.box: never is the only no, from the worktree or the clone, and unset and changes both send the worktree as it is", (t) => {
    const c = clone(t), marks = () => [boxMark(c.main), boxMark(c.other)];
    assert.deepEqual(marks(), ["changes", "changes"], "unset");
    git(c.main, "config", "testslot.box", "changes");
    assert.deepEqual(marks(), ["changes", "changes"]);
    git(c.main, "config", "extensions.worktreeConfig", "true");
    git(c.other, "config", "--worktree", "testslot.box", "never");
    assert.deepEqual(marks(), ["changes", "never"], "one worktree's no is no other's");
    git(c.other, "config", "--worktree", "testslot.box", "changes");
    git(c.main, "config", "testslot.box", "never");
    assert.deepEqual(marks(), ["never", "never"], "a shared no wins over a worktree's yes");
    git(c.main, "config", "testslot.box", "changes");
    for (const odd of ["no", "false", "Changess", ""]) { git(c.main, "config", "--worktree", "testslot.box", odd); assert.equal(boxMark(c.main), "never", JSON.stringify(odd)); }
    assert.equal(boxMark(path.join(c.main, "missing")), "never", "git cannot answer");
});

test("the box command writes one worktree's mark, removes it again, and a shared never still holds and is told apart", (t) => {
    const c = clone(t), marks = () => [boxMark(c.main), boxMark(c.other)];
    assert.deepEqual(setBoxMark(c.main, "unset"), { mark: "changes" }, "nothing to remove");
    assert.deepEqual(setBoxMark(c.main, "never"), { mark: "never" });
    assert.deepEqual([marks(), sharedNever(c.main)], [["never", "changes"], false], "the other worktree keeps its own");
    git(c.main, "worktree", "add", "-q", "--detach", path.join(c.main, "..", "third"));
    assert.equal(boxMark(path.join(c.main, "..", "third")), "never", "git copies the mark into a worktree made from this one");
    assert.deepEqual([setBoxMark(c.main, "unset"), setBoxMark(c.main, "unset")], [{ mark: "changes" }, { mark: "changes" }]);
    git(c.main, "config", "--local", "testslot.box", "never");
    assert.deepEqual([setBoxMark(c.other, "changes"), sharedNever(c.other)], [{ mark: "never" }, true]);
    assert.match(setBoxMark(c.main, "commits").refused, /never, changes or unset/);
    assert.match(setBoxMark(os.tmpdir(), "never").refused, /not a git worktree/);
});

test("the box command leaves a clone alone whose shared config cannot be split by worktree", (t) => {
    const c = clone(t);
    git(c.main, "config", "core.worktree", c.main);
    assert.match(setBoxMark(c.main, "never").refused, /core\.worktree or core\.bare/);
    assert.equal(git(c.main, "config", "--local", "--list").includes("worktreeconfig"), false, "nothing was written");
});

// --- what would be sent ---

/** Commit everything in a worktree and answer the new sha. */
const commit = (cwd, text = "more") => { git(cwd, "add", "-A"); git(cwd, "commit", "-q", "-m", text); return git(cwd, "rev-parse", "HEAD"); };
/** A plan for a worktree when the remote holds `heads`. */
const planned = (cwd, heads, names = ["a.test.mjs"], table = TABLE) => partPlan({ names, cwd, table, remoteHeads: () => heads });

test("partPlan: each condition that keeps a run here, and a clean pushed commit goes alone", (t) => {
    const c = clone(t), plan = (names) => planned(c.main, [c.sha], names);
    assert.deepEqual(plan(["a.test.mjs", "tests/b.test.mjs"]), { sha: c.sha, only: "tests/a.test.mjs tests/b.test.mjs", change: null });
    assert.deepEqual(plan(["core"]), { sha: c.sha, only: "core", change: null });
    assert.match(plan(["a.test.mjs", "core"]).stays, /not both/);
    assert.match(planned(c.main, [c.sha], ["core"], null).stays, /cannot read/);
    assert.equal(plan(["new.test.mjs"]).stays, "a named test file is not in the commit");
    for (const none of [null, []]) assert.equal(planned(c.main, none).stays, "cannot read pushed branch heads from the GitHub remote");
    assert.match(planned(c.main, ["c".repeat(40)]).stays, /no ancestor of this commit is on a pushed branch/);
    assert.match(planned(os.tmpdir(), [c.sha]).stays, /./);
    git(c.main, "config", "testslot.box", "never");
    assert.equal(partPlan({ names: ["a.test.mjs"], cwd: c.main, table: TABLE, remoteHeads: () => assert.fail("the remote was asked") }).stays, NEVER_LEAVES);
});

test("partPlan: a slow file goes to the box like any other, named or through its genre", (t) => {
    const slow = "redteam-python-callers.test.mjs", table = { ALL: ["a.test.mjs", slow], GENRES: { slow: { files: ["a.test.mjs", slow] } } };
    const c = clone(t);
    c.edit(c.main, slow.replace(".test.mjs", ""));
    const sha = commit(c.main);
    assert.deepEqual(planned(c.main, [sha], ["a.test.mjs", slow], table), { sha, only: `tests/a.test.mjs tests/${slow}`, change: null });
    assert.deepEqual(planned(c.main, [sha], ["slow"], table), { sha, only: "slow", change: null });
});

test("partPlan with nothing set: tracked edits, new files under the four folders and commits that are not pushed go as one diff on the pushed ancestor", (t) => {
    const c = clone(t), plan = (...names) => planned(c.main, [c.sha], names);
    c.edit(c.main);
    const edit = plan("a.test.mjs");
    assert.deepEqual([edit.sha, edit.only, edit.change.files], [c.sha, "tests/a.test.mjs", ["tests/a.test.mjs"]]);
    assert.match(edit.change.patch.toString(), /\+two/);
    const head = commit(c.main);
    assert.notEqual(head, c.sha);
    assert.deepEqual([plan("a.test.mjs").sha, plan("a.test.mjs").change.files], [c.sha, ["tests/a.test.mjs"]], "a clean tree whose commit is not pushed");
    c.edit(c.main, "new", "new\n");
    for (const dir of ["src", "scripts", "docs"]) { fs.mkdirSync(path.join(c.main, dir)); fs.writeFileSync(path.join(c.main, dir, "n.txt"), "n\n"); }
    assert.deepEqual(plan("new.test.mjs").change.files, ["docs/n.txt", "scripts/n.txt", "src/n.txt", "tests/a.test.mjs", "tests/new.test.mjs"]);
    git(c.main, "add", "tests/new.test.mjs");
    assert.ok(plan("new.test.mjs").change.files.includes("tests/new.test.mjs"), "staged or not");
    assert.deepEqual(planned(c.main, [c.sha, head]).sha, head, "pushed, it is the base itself");
});

test("partPlan with nothing set: a new file elsewhere, a refused name, a deleted test that is named or a change over the limits keeps the run here and is named", (t) => {
    const c = clone(t), stays = () => planned(c.main, [c.sha]).stays, put = (f, text = "x\n") => { fs.mkdirSync(path.dirname(path.join(c.main, f)), { recursive: true }); fs.writeFileSync(path.join(c.main, f), text); };
    const clear = () => { git(c.main, "reset", "-q", "--hard", c.sha); git(c.main, "clean", "-fdq"); };
    for (const stray of ["notes.txt", "tools/x.mjs", "srcs/x.ts", "notes/src/x.js"]) {
        put(stray);
        assert.equal(stays(), `"${stray}": a new file in no commit, outside src/, tests/, scripts/, docs/`);
        git(c.main, "add", "-A");
        assert.ok(stays().startsWith(`"${stray}": a new file`), "staged too");
        clear();
    }
    for (const name of ["src/.env", "tests/id_rsa"]) { put(name); assert.match(stays(), /: a private name$/, name); commit(c.main); assert.match(stays(), /: a private name$/, `${name}, committed`); clear(); }
    fs.rmSync(path.join(c.main, "tests", "b.test.mjs"));
    assert.equal(planned(c.main, [c.sha], ["b.test.mjs"]).stays, "a named test file is deleted here");
    assert.deepEqual(planned(c.main, [c.sha], ["a.test.mjs"]).change.deleted, ["tests/b.test.mjs"], "a run of another file takes the deletion along");
    clear();
    put("src/big.ts", "x".repeat(CHANGE_MAX_BYTES));
    assert.match(stays(), /^the diff is \d+ bytes; the limit is /);
    clear();
    put("src/dense.ts", randomBytes(CHANGE_MAX_PACKED).toString("hex"));
    assert.match(stays(), /^the compressed diff is \d+ characters; the limit is /);
    clear();
    const many = Array.from({ length: 3_000 }, (_, i) => `a-test-file-with-quite-a-long-name-${i}.test.mjs`);
    assert.equal(planned(c.main, [c.sha], many, { ...TABLE, ALL: [...TABLE.ALL, ...many] }).stays, "the change and the names of the tests are together over the box's limit");
    clear();
    for (let i = 0; i <= CHANGE_MAX_FILES; i++) put(`src/f${i}.ts`);
    assert.equal(stays(), `${CHANGE_MAX_FILES + 1} files changed; the limit is ${CHANGE_MAX_FILES}`);
    clear();
    assert.equal(planned(c.main, [c.sha]).change, null, "and a tree put back goes as the commit alone");
});

test("pushedBase: the newest ancestor the remote holds, over a merge too, and a head this clone lacks is passed over", (t) => {
    const c = clone(t), at = (n) => { process.env.GIT_COMMITTER_DATE = `2026-01-0${n}T00:00:00Z`; };
    t.after(() => { delete process.env.GIT_COMMITTER_DATE; });
    at(2); c.edit(c.main, "a", "2\n"); const second = commit(c.main);
    at(3); c.edit(c.main, "a", "3\n"); const third = commit(c.main);
    assert.deepEqual([[c.sha], [c.sha, second], [second, "d".repeat(40)], [third], ["d".repeat(40)]].map((h) => pushedBase(c.main, third, h)), [c.sha, second, second, third, null]);
    // main moved on and was merged into the unpushed work: the diff is then against main, not against the old branch point.
    at(4); fs.writeFileSync(path.join(c.other, "tests", "b.test.mjs"), "main\n"); const main = commit(c.other);
    at(5); git(c.main, "merge", "-q", "--no-edit", main);
    const merged = git(c.main, "rev-parse", "HEAD");
    assert.deepEqual([pushedBase(c.main, merged, [main]), pushedBase(c.main, merged, [main, second])], [main, main]);
    assert.deepEqual(planned(c.main, [main]).change.files, ["tests/a.test.mjs"]);
});

test("upgrade: marks written for version 12 are read under the new default", (t) => {
    // Upgrade fixture: every state `testslot.box` could be in when unset meant pushed commits only.
    const c = clone(t), state = () => (c.edit(c.main), planned(c.main, [c.sha])), sends = (p) => p.change?.files.length === 1;
    assert.ok(sends(state()), "unset: an edit goes now");
    git(c.main, "config", "testslot.box", "changes");
    assert.ok(sends(state()), "a shared changes, which counted for nothing");
    git(c.main, "config", "extensions.worktreeConfig", "true");
    git(c.main, "config", "--worktree", "testslot.box", "changes");
    assert.ok(sends(state()), "the worktree's own changes");
    git(c.main, "config", "--worktree", "testslot.box", "never");
    assert.equal(state().stays, NEVER_LEAVES, "never stays never");
});

// --- where it runs ---

test("partOnBox: a free slot and a run that fits its ten minutes, else it is not offered", () => {
    const at = (box, onBox = [], here = []) => partOnBox({ box, onBox, here, median: (d) => d.at(-1) });
    assert.equal(at({ free: true }), 47_500);
    assert.equal(at({ free: true }, [10_000], [90_000]), 32_500, "its own record on the box first");
    assert.equal(at({ free: true }, [], [90_000]), 112_500, "else the laptop's");
    assert.equal(at({ free: true }, [], [PART_RUN_MAX_MS]), PART_RUN_MAX_MS + 22_500);
    for (const box of [null, undefined, { free: false }]) assert.equal(at(box), null);
    assert.equal(at({ free: true }, [], [PART_RUN_MAX_MS + 1]), null);
});

test("partOnBox: a long run leaves the box's last free place to short ones, whatever fills the others", () => {
    const at = (running, queued, ms) => partOnBox({ box: { free: running + queued < 5, running, queued, slots: 5 }, onBox: [ms], here: [], median: (d) => d.at(-1) });
    for (let running = 0; running <= 5; running++) for (let queued = 0; running + queued <= 5; queued++) {
        const places = 5 - running - queued;
        assert.equal(at(running, queued, PART_LONG_MS) != null, places >= 1, `short, ${running} running, ${queued} queued`);
        assert.equal(at(running, queued, PART_LONG_MS + 1) != null, places >= 2, `long, ${running} running, ${queued} queued`);
    }
});

test("placePart: every state of the laptop, with the box free, full and silent", (t) => {
    const dir = tmp(t), NOW = Date.now(), FREE = { free: true }, FULL = { free: false };
    fs.writeFileSync(path.join(dir, "footprints.jsonl"), `${JSON.stringify({ kind: "unit", shape: "s", durationMs: 5_000 })}\n`);
    const job = (o = {}) => ({ ticket: "me", kind: "unit", shape: "s", part: true, state: "queued", submittedAt: iso(NOW), fits: true, ...o });
    const run = (min) => ({ ticket: `r${min}`, kind: "unit", shape: "other", state: "running", grantedAt: iso(NOW - (3 - min) * MIN) });
    const at = (j, running, box) => placePart({ job: j, state: { jobs: [...running, j] }, box, dir, now: NOW });
    const three = [run(1), run(2), run(3)];
    for (const [what, j, running, chosen] of [
        ["room now", job(), [run(3)], "laptop"],
        ["room now, after a wait", job({ submittedAt: iso(NOW - 9 * MIN) }), [], "laptop"],
        ["no room, just submitted, a run in the way", job({ fits: false }), [run(1)], "box"],
        ["no room, just submitted, nothing of ours runs", job({ fits: false }), [], "laptop"],
        ["no room for minutes, nothing of ours runs", job({ fits: false, submittedAt: iso(NOW - 2 * MIN) }), [], "box"],
        ["every slot taken", job({ fits: false }), three, "box"],
        ["a long run of its own, and a short wait", job({ shape: "unknown", fits: false }), [run(1)], "box"],
    ]) {
        assert.equal(at(j, running, FREE).chosen, chosen, what);
        for (const box of [FULL, null]) assert.deepEqual([at(j, running, box).chosen, at(j, running, box).est.box], ["laptop", undefined], what);
    }
});

// --- the switch, and a waiting run from end to end ---

test("the switch for parts is off unless both files are there", (t) => {
    const dir = tmp(t), on = (...files) => { for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f)); for (const f of files) fs.writeFileSync(path.join(dir, f), ""); return autoPartsEnabled(dir); };
    assert.deepEqual([on(), on("auto_route"), on("auto_route_parts"), on("auto_route", "auto_route_parts")], [false, false, false, true]);
});

/** A queue folder where three live runs fill the laptop, so a run submitted there waits. */
function fullLaptop(t) {
    const dir = tmp(t), started = startTime(process.pid), at = iso(Date.now());
    const jobs = ["a", "b", "c"].map((x) => ({ ticket: x, mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: x, clone: "/c", shape: x, by: { pid: process.pid, started }, started, state: "running", pid: process.pid, jobs: 2, grantedAt: at, submittedAt: at, capMs: 60 * MIN }));
    fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify({ jobs }));
    return dir;
}
const mine = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs.filter((j) => j.part);
const until = async (what, ok) => { for (let i = 0; i < 500; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error(`never: ${what}`); };
/** A waiting `npm test -- core`; given up when the test ends. */
function start(t, dir, deps, env = {}) {
    const ac = new AbortController(), said = [], printed = [];
    t.after(() => ac.abort(new Error("the test is over")));
    const got = acquire({ cmd: ["npm", "test", "--", "core"], cwd: ROOT, env: { TEST_SLOT_DIR: dir, TEST_SLOT_POLL_MS: "20", PATH: process.env.PATH, ...env }, log: (s) => said.push(s), out: (s) => printed.push(s), signal: ac.signal,
        deps: { autoRouteEnabled: () => true, autoPartsEnabled: () => true, boxReadMs: 20, readParts: async () => ({ free: true }), partPlan: () => ({ sha: SHA, only: "core", change: null }), boxMark: () => "changes", boxRefusal: () => ({ ok: true }), ...deps } });
    got.catch(() => { /* a failed row never awaits it */ });
    return { got, ac, said, printed };
}

test("a waiting part goes to the box as planned, and a failed test there is the run's result, with the names", { timeout: 30_000 }, async (t) => {
    const dir = fullLaptop(t), asked = [];
    const { got, printed } = start(t, dir, { attemptBoxJob: async (o) => { asked.push([o.job, o.sha, o.only, o.change, mine(dir).map((j) => j.state)]); return { ok: true, exit: 1, summary: "box part x: failed", label: "l", rawLogPath: null, failing: ["one"] }; } });
    const r = await got;
    assert.deepEqual(asked, [["part", SHA, "core", null, ["boxed"]]], "its ticket ended before the box was asked");
    assert.deepEqual([r.box, r.code, printed], [true, 1, ["box part x: failed", "  ✖ one"]]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "part-runs.jsonl"), "utf8")).durationMs >= 1_000, true);
    assert.ok(!fs.existsSync(path.join(dir, "box-runs.jsonl")), "it measures no whole suite");
});

test("the plan's change goes to the box with the run, and the tree is looked at again just before it is sent", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs routePart (change, cleanTree)
    const c = clone(t), change = { patch: Buffer.from("diff"), sha256: "b".repeat(64), files: ["tests/a.test.mjs"], deleted: [] };
    let sent = null;
    const { got } = start(t, fullLaptop(t), { partPlan: () => ({ sha: SHA, only: "core", change }), attemptBoxJob: async (o) => { sent = o; return { ok: true, exit: 0, summary: "s", label: "l", rawLogPath: null }; } });
    await got;
    assert.equal(sent.change, change);
    assert.equal(sent.cleanTree(c.main), true);
    c.edit(c.main);
    assert.equal(sent.cleanTree(c.main), false, "an edit since the plan is seen");
});

test("the line about a change that is sent names its files and holds no line of the change", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs routePart (the log line)
    const text = "-the old secret line\n+the new secret line\n", files = ["src/one.ts", "tests/a.test.mjs"];
    const change = { patch: Buffer.from(text), sha256: "b".repeat(64), files, deleted: [] };
    const { got, said, printed } = start(t, fullLaptop(t), { partPlan: () => ({ sha: SHA, only: "core", change }), attemptBoxJob: async () => ({ ok: true, exit: 0, summary: "s", label: "l", rawLogPath: null }) });
    await got;
    assert.deepEqual(said.filter((s) => s.includes("sending the box")), [`test-slot: sending the box this worktree's change on ${SHA.slice(0, 12)}, 2 file(s): src/one.ts, tests/a.test.mjs`]);
    assert.doesNotMatch([...said, ...printed].join("\n"), /secret line/);
});

test("a part the box stopped is the run's result, and its time is not kept", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs tryBox (part-runs.jsonl)
    for (const stop of ["memoryStopped", "timedOut"]) {
        const dir = fullLaptop(t), { got } = start(t, dir, { attemptBoxJob: async () => ({ ok: true, exit: 1, summary: "box part x: failed; stopped", label: "l", rawLogPath: null, [stop]: true }) });
        assert.equal((await got).code, 1);
        assert.equal(fs.existsSync(path.join(dir, "part-runs.jsonl")), false, stop);
    }
});

test("no result from the box: the run is back in its old place, with one line, and is not offered again", { timeout: 30_000 }, async (t) => {
    for (const [answer, line] of [[{ ok: false, reason: "busy", busy: true }, /no result from the box \(busy\); this run is back in its old place/], [{ ok: false, reason: "no test counts" }, /\(no test counts\)/], [{ refused: "commit is not pushed" }, /stays on the laptop: commit is not pushed/]]) {
        const dir = fullLaptop(t);
        let asks = 0;
        const { got, ac, said } = start(t, dir, { attemptBoxJob: async () => { asks++; return answer; } });
        await until("back", () => asks === 1 && mine(dir).some((j) => j.state === "queued"));
        await new Promise((r) => setTimeout(r, 300));
        assert.equal(asks, 1);
        const [was, now] = ["boxed", "queued"].map((s) => mine(dir).find((j) => j.state === s));
        assert.equal(now.submittedAt, was.submittedAt);
        assert.equal(said.filter((s) => line.test(s)).length, 1, said.join("\n"));
        ac.abort(new Error("enough"));
        await assert.rejects(got, /enough/);
    }
});

test("a part stays without a word to the box when the switch is off, the plan says no, or no slot is free", { timeout: 30_000 }, async (t) => {
    for (const [what, deps, line, env] of [
        ["the default: the parts switch is not set", { autoPartsEnabled: undefined, autoRouteConfigDir: tmp(t) }, null],
        ["the plan keeps it", { partPlan: () => ({ stays: "a named test file is not in the commit" }) }, /stays on the laptop: a named test file is not in the commit/],
        ["a full box", { readParts: async () => ({ free: false }) }, null],
        ["a silent box", { readParts: async () => null }, null],
        ["a variable the box would not have", {}, null, { LIVE: "1" }],
    ]) {
        const dir = fullLaptop(t);
        let asks = 0;
        const { got, ac, said } = start(t, dir, { attemptBoxJob: async () => { asks++; return { ok: false, reason: "busy" }; }, ...deps }, env);
        await until("queued", () => mine(dir).length === 1);
        await new Promise((r) => setTimeout(r, 300));
        assert.deepEqual([asks, mine(dir).map((j) => j.state)], [0, ["queued"]], what);
        assert.equal(said.filter((s) => /stays on the laptop/.test(s)).length, line ? 1 : 0, what);
        if (line) assert.ok(said.some((s) => line.test(s)));
        ac.abort(new Error("enough"));
        await assert.rejects(got, /enough/);
    }
});

const decisions = (dir) => fs.readFileSync(path.join(dir, "decisions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("a run that may not be sent keeps its one ticket and makes no request: a commit that is not pushed, an unreadable remote, a marked worktree", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs beforeLeaving (boxMark, boxRefusal, asked before withdraw)
    for (const [what, heads, mark, why] of [
        ["not pushed", ["c".repeat(40)], "changes", "commit is not reachable from a pushed branch of window-ml on GitHub"],
        ["the remote cannot be read", null, "changes", "cannot read pushed branch heads from the GitHub remote"],
        ["marked never, though pushed", [SHA], "never", NEVER_LEAVES],
    ]) {
        const dir = fullLaptop(t);
        let reads = 0, asks = 0;
        const { got, ac, said } = start(t, dir, { boxRefusal: undefined, boxMark: () => mark, readParts: async () => { reads++; return { free: true }; },
            boxAttemptOptions: { headSha: () => SHA, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git", remoteHeads: () => { asks++; return heads; }, isAncestor: () => false, fetchImpl: () => assert.fail("a request was made") }, partPlan: () => ({ sha: SHA, only: "core", change: { patch: Buffer.from("d"), sha256: "b".repeat(64), files: [] } }) });
        await until("decided", () => fs.existsSync(path.join(dir, "decisions.jsonl")));
        await new Promise((r) => setTimeout(r, 300));
        assert.deepEqual(mine(dir).map((j) => j.state), ["queued"], what);
        assert.deepEqual([reads > 0, asks], mark === "never" ? [false, 0] : [true, 1], `${what}: a marked worktree is no candidate`);
        assert.equal(said.filter((s) => s === `test-slot: this run stays on the laptop: ${why}`).length, 1, said.join("\n"));
        assert.deepEqual(decisions(dir).map((d) => [d.what, d.went, d.why, d.ticket]), [["part", "laptop", why, mine(dir)[0].ticket]], what);
        ac.abort(new Error("enough"));
        await assert.rejects(got, /enough/);
    }
});

test("a part's decision line: back with the box's reason, or run there, each with the estimates and the free slot", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs acquire (sent, onBack)
    for (const [answer, went, why] of [[{ ok: false, reason: "busy", busy: true }, "back", "busy"], [{ refused: "working tree is dirty" }, "back", "working tree is dirty"], [{ ok: true, exit: 1, summary: "s", label: "l", rawLogPath: null }, "box", "ran there"]]) {
        const dir = fullLaptop(t), { ac } = start(t, dir, { attemptBoxJob: async () => answer });
        await until("decided", () => fs.existsSync(path.join(dir, "decisions.jsonl")));
        const [d, ...more] = decisions(dir);
        assert.deepEqual([d.what, d.went, d.why, d.free, more.length], ["part", went, why, true, 0]);
        assert.ok(d.est.box > 0 && d.est.laptop > d.est.box && Number.isFinite(d.tookMs));
        ac.abort(new Error("enough"));
    }
});

test("a part granted a slot here leaves one line, with the reason of the last read", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs acquire (the grant of a named-tests run)
    const dir = fullLaptop(t), bin = tmp(t), file = path.join(dir, "queue.json");
    fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh\ntouch "${bin}/ran-here"\n`, { mode: 0o755 });
    let reads = 0;
    const { got } = start(t, dir, { readParts: async () => { reads++; return { free: false }; }, attemptBoxJob: async () => assert.fail("a full box is not asked") }, { PATH: `${bin}:${process.env.PATH}` });
    await until("read, and looked at again", () => reads >= 3);
    fs.writeFileSync(file, JSON.stringify({ jobs: mine(dir) }));
    await got;
    assert.ok(fs.existsSync(path.join(bin, "ran-here")));
    assert.deepEqual(decisions(dir).map((d) => [d.what, d.went, d.why, d.free]), [["part", "laptop", "no free slot on the box", false]]);
});

test("a part that came back from the box, or may not go there, and is then granted a slot here leaves only that one line", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs acquire (the grant of a named-tests run, partDone)
    for (const [deps, went, why] of [[{ attemptBoxJob: async () => ({ ok: false, reason: "busy", busy: true }) }, "back", "busy"], [{ boxMark: () => "never" }, "laptop", NEVER_LEAVES]]) {
        const dir = fullLaptop(t), bin = tmp(t), file = path.join(dir, "queue.json");
        fs.writeFileSync(path.join(bin, "npm"), "#!/bin/sh\n", { mode: 0o755 });
        const { got } = start(t, dir, deps, { PATH: `${bin}:${process.env.PATH}` });
        await until("decided, and waiting again", () => fs.existsSync(path.join(dir, "decisions.jsonl")) && mine(dir).some((j) => j.state === "queued"));
        fs.writeFileSync(file, JSON.stringify({ jobs: mine(dir).filter((j) => j.state === "queued") }));
        await got;
        assert.deepEqual(decisions(dir).map((d) => [d.what, d.went, d.why]), [["part", went, why]]);
    }
});

test("beforeLeaving: a part may be sent from a worktree with one untracked file, and a whole suite may not", (t) => {
    // guards: scripts/test-slot.mjs beforeLeaving (trackedClean)
    const c = clone(t), deps = { boxMark: () => "changes", boxAttemptOptions: { remoteUrl: () => "https://github.com/wanderdev0/window-ml.git", remoteHeads: () => [c.sha] } };
    const may = () => [beforeLeaving({ job: "part", plan: { sha: c.sha, only: "core", change: null }, cwd: c.main, deps }).refused, beforeLeaving({ job: "unit", cwd: c.main, deps }).refused];
    assert.deepEqual(may(), [undefined, undefined]);
    fs.writeFileSync(path.join(c.main, "notes.txt"), "untracked\n");
    assert.deepEqual(may(), [undefined, "working tree is dirty or not a git checkout"]);
    c.edit(c.main);
    assert.equal(may()[0], "working tree is dirty or not a git checkout", "an edit to a tracked file keeps it");
});

test("beforeLeaving: the sender is given the pushed branches already read, so the remote is asked once", () => {
    let asks = 0;
    const o = { headSha: () => SHA, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git", remoteHeads: () => { asks++; return [SHA]; }, isAncestor: () => false };
    const may = beforeLeaving({ job: "part", plan: { sha: SHA, only: "core", change: {} }, cwd: ROOT, deps: { boxMark: () => "changes", boxAttemptOptions: o } });
    assert.deepEqual([may.refused, may.deps.boxAttemptOptions.remoteHeads(), asks], [undefined, [SHA], 1]);
});

test("stayedWhy: every state of the box has its own reason", () => {
    const est = { laptop: 5, box: 1 }, on = true, asked = true;
    const why = [{ on: false }, { on, asked: false }, { on, asked: false, back: "busy" }, { on, asked, back: "busy", box: null }, { on, asked, box: { free: false }, est: { laptop: 5 } }, { on, asked, box: { free: true }, est: { laptop: 5 } }, { on, asked, box: { free: true }, est }, { on, asked, box: { free: false }, est }].map((o) => stayedWhy(o));
    assert.equal(new Set(why).size, 8, why.join("\n"));
    assert.match(why[4], /no free slot/);
    assert.match(why[5], /too long/);
});

test("stayedWhy: a run that started here while the box would have been earlier says a slot came free, not that the box was slow", () => {
    const why = (est, o = {}) => stayedWhy({ on: true, asked: true, box: { free: true, running: 0, queued: 0, slots: 5 }, est, ...o });
    assert.match(why({ laptop: 1_509_022, box: 47_500 }), /came free here first/);
    assert.match(why({ laptop: 57_500, box: 47_500 }), /not finish it enough earlier/, "earlier by the margin and no more");
    assert.match(why({ laptop: 57_501, box: 47_500 }), /came free here first/);
    assert.match(why({ laptop: 57_501, box: 47_500 }, { margin: 20_000 }), /not finish it enough earlier/, "a suite's own margin");
    assert.match(stayedWhy({ on: true, asked: true, box: { free: true, running: 4, queued: 0, slots: 5 }, est: { laptop: 9 } }), /last free place/);
});

test("tickets written by version 11, waiting and gone to the box, are read by this version", (t) => {
    // Upgrade fixture: the fields version 11 wrote for a waiting part, a waiting suite and a run that left for the box.
    const dir = tmp(t), started = startTime(process.pid), at = iso(Date.now());
    const v11 = (ticket, extra) => ({ ticket, mode: "attached", kind: "unit", cmd: ["npm", "test", "--", "core"], shape: ticket, cwd: ROOT, key: ticket, clone: "/c", head: "h", dirty: "", by: { pid: process.pid, started }, state: "queued", sv: 11, submittedAt: at, capMs: 60 * MIN, workers: 1, ...extra });
    fs.writeFileSync(path.join(dir, "script-version"), "11\n");
    fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify({ jobs: [v11("part", { part: true }), v11("suite", { full: true, cmd: ["npm", "test"], hold: { until: iso(Date.now() + 3 * MIN) } }), v11("gone", { part: true, state: "boxed", endedAt: at, exit: null, groupGoneAt: at })] }));
    const seen = ["part", "suite", "gone"].map((x) => look(x, { dir }).job);
    assert.deepEqual(seen.map((j) => [j.sv, j.submittedAt]), [[11, at], [11, at], [11, at]]);
    assert.equal(seen[0].state, "running", "the waiting part is started");
    assert.equal(seen[2].state, "boxed", "a run that left stays ended");
    assert.ok(["queued", "running"].includes(seen[1].state));
});

test("testslot.box never keeps a full suite here as well, before any request, and says so", async (t) => {
    const refused = [], ask = (mark) => routeToBox({ cmd: ["npm", "test"], cwd: ROOT, env: { TEST_SLOT_DIR: tmp(t) }, log: () => {}, out: () => {}, onRefused: (why) => refused.push(why),
        deps: { autoRouteEnabled: () => true, autoRouteConfigDir: tmp(t), headSha: () => SHA, boxMark: () => mark, attemptBoxJob: async () => { assert.notEqual(mark, "never", "the box was asked"); return { ok: true, exit: 0, summary: "s", label: "l", rawLogPath: null }; } } });
    assert.equal(await ask("never"), null);
    assert.deepEqual(refused, [NEVER_LEAVES]);
    assert.equal((await ask("changes")).code, 0);
});

test("a tree that changed after the plan was made is refused before any request", async (t) => {
    const c = clone(t), cfg = tmp(t);
    c.edit(c.main);
    const r = await attemptBoxJob({ job: "part", sha: c.sha, only: "core", cwd: c.main, configDir: cfg, cleanTree: (await import("../scripts/test-slot-part.mjs")).trackedClean, fetchImpl: () => assert.fail("a request was made") });
    assert.match(r.refused, /dirty/);
});

test("failedTitles: each failed test once, cut short, with nothing a terminal acts on", () => {
    const log = `✖ first (1.2ms)\nok\n  ✖ inner \u001b[31mred\u001b[0m (3ms)\n✖ failing tests:\n✖ first (1.2ms)\n✖ ${"x".repeat(300)}\n`;
    assert.deepEqual(failedTitles(log), ["first", "inner [31mred[0m", "x".repeat(200)]);
    assert.equal(failedTitles(Array.from({ length: 50 }, (_, i) => `✖ t${i} (1ms)`).join("\n")).length, 20);
});
