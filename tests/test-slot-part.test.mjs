// A waiting run of named test files or genres and the box: which commands, which worktrees, what is sent, and where it runs.
// Throwaway git repositories and a queue folder of its own; no real box, and nothing under ~/.config is read.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NEVER_LEAVES, boxMark, partNames, partOnBox, partPlan, PART_RUN_MAX_MS } from "../scripts/test-slot-part.mjs";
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

test("testslot.box: a yes counts from the worktree alone, a no from anywhere, and unset sends commits only", (t) => {
    const c = clone(t), marks = () => [boxMark(c.main), boxMark(c.other)];
    assert.deepEqual(marks(), ["commits", "commits"], "unset");
    git(c.main, "config", "testslot.box", "changes");
    assert.deepEqual(marks(), ["commits", "commits"], "a shared yes is no yes, also where git reads --worktree as the shared config");
    git(c.main, "config", "extensions.worktreeConfig", "true");
    assert.deepEqual(marks(), ["commits", "commits"], "a shared yes is no yes");
    git(c.main, "config", "--worktree", "testslot.box", "changes");
    assert.deepEqual(marks(), ["changes", "commits"], "the worktree's own yes, and no other's");
    git(c.other, "config", "--worktree", "testslot.box", "never");
    assert.deepEqual(marks(), ["changes", "never"], "the worktree's own no");
    git(c.main, "config", "testslot.box", "never");
    assert.deepEqual(marks(), ["never", "never"], "a shared no wins over a worktree's yes");
    git(c.main, "config", "testslot.box", "changes");
    for (const odd of ["no", "false", "Changess", ""]) { git(c.main, "config", "--worktree", "testslot.box", odd); assert.equal(boxMark(c.main), "never", JSON.stringify(odd)); }
    assert.equal(boxMark(path.join(c.main, "missing")), "never", "git cannot answer");
});

// --- what would be sent ---

test("partPlan: each condition that keeps a run here, and what goes when all hold", (t) => {
    const c = clone(t), plan = (names, cwd = c.main) => partPlan({ names, cwd, table: TABLE });
    assert.deepEqual(plan(["a.test.mjs", "tests/b.test.mjs"]), { sha: c.sha, only: "tests/a.test.mjs tests/b.test.mjs", change: null });
    assert.deepEqual(plan(["core"]), { sha: c.sha, only: "core", change: null });
    assert.match(plan(["a.test.mjs", "core"]).stays, /not both/);
    assert.match(partPlan({ names: ["core"], cwd: c.main, table: null }).stays, /cannot read/);
    fs.writeFileSync(path.join(c.main, "tests", "new.test.mjs"), "new\n");
    assert.deepEqual(plan(["a.test.mjs"]).change, null, "an untracked file that is not named changes nothing for a clean commit");
    const named = plan(["new.test.mjs"]);
    assert.equal(named.stays, "a named test file is not in the commit");
    assert.doesNotMatch(JSON.stringify(named), /new\.test/, "its name is in nothing that is handed on");
    fs.rmSync(path.join(c.main, "tests", "new.test.mjs"));
    c.edit(c.main);
    assert.equal(plan(["b.test.mjs"]).stays, "there are uncommitted changes");
    git(c.main, "add", "-A");
    assert.equal(plan(["b.test.mjs"]).stays, "there are uncommitted changes", "staged ones too");
    git(c.main, "reset", "-q", "--hard");
    git(c.main, "config", "testslot.box", "never");
    assert.match(plan(["a.test.mjs"]).stays, /keeps this worktree's runs here/);
    assert.match(partPlan({ names: ["core"], cwd: os.tmpdir(), table: TABLE }).stays, /./);
});

test("partPlan with a worktree's yes: a tracked change goes as the diff, a new file, staged or not, or a private name keeps the run here", (t) => {
    const c = clone(t), plan = (...names) => partPlan({ names, cwd: c.main, table: TABLE });
    git(c.main, "config", "extensions.worktreeConfig", "true");
    git(c.main, "config", "--worktree", "testslot.box", "changes");
    c.edit(c.main);
    const p = plan("a.test.mjs");
    assert.deepEqual([p.sha, p.only, p.change.files], [c.sha, "tests/a.test.mjs", ["tests/a.test.mjs"]]);
    assert.match(p.change.patch.toString(), /\+two/);
    c.edit(c.main, "new", "new\n");
    assert.match(plan("a.test.mjs").stays, /1 new file\(s\) in no commit are not sent/);
    git(c.main, "add", "tests/new.test.mjs");
    assert.match(plan("new.test.mjs").stays, /1 new file\(s\) in no commit are not sent/, "staging a new file does not send it");
    git(c.main, "rm", "-q", "-f", "tests/new.test.mjs");
    fs.writeFileSync(path.join(c.main, ".env"), "K=1\n");
    git(c.main, "add", "-f", ".env");
    git(c.main, "commit", "-q", "-m", "a private name in a commit");
    fs.writeFileSync(path.join(c.main, ".env"), "K=2\n");
    assert.match(plan("a.test.mjs").stays, /private name/);
    git(c.main, "reset", "-q", "--hard");
    assert.equal(plan("a.test.mjs").change, null, "a clean tree sends the commit alone");
    c.edit(c.other);
    assert.equal(partPlan({ names: ["a.test.mjs"], cwd: c.other, table: TABLE }).stays, "there are uncommitted changes", "the other worktree said nothing");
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
        deps: { autoRouteEnabled: () => true, autoPartsEnabled: () => true, boxReadMs: 20, readParts: async () => ({ free: true }), partPlan: () => ({ sha: SHA, only: "core", change: null }), boxMark: () => "commits", boxRefusal: () => ({ ok: true }), ...deps } });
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
    const c = clone(t), change = { patch: Buffer.from("diff"), sha256: "b".repeat(64), files: ["tests/a.test.mjs"] };
    let sent = null;
    const { got } = start(t, fullLaptop(t), { partPlan: () => ({ sha: SHA, only: "core", change }), attemptBoxJob: async (o) => { sent = o; return { ok: true, exit: 0, summary: "s", label: "l", rawLogPath: null }; } });
    await got;
    assert.equal(sent.change, change);
    assert.equal(sent.cleanTree(c.main), true);
    c.edit(c.main);
    assert.equal(sent.cleanTree(c.main), false, "an edit since the plan is seen");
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
        ["not pushed", ["c".repeat(40)], "commits", "commit is not reachable from a pushed branch of window-ml on GitHub"],
        ["the remote cannot be read", null, "commits", "cannot read pushed branch heads from the GitHub remote"],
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

test("beforeLeaving: a part may be sent from a worktree with one untracked file, and a whole suite may not", (t) => {
    // guards: scripts/test-slot.mjs beforeLeaving (trackedClean)
    const c = clone(t), deps = { boxMark: () => "commits", boxAttemptOptions: { remoteUrl: () => "https://github.com/wanderdev0/window-ml.git", remoteHeads: () => [c.sha] } };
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
    const may = beforeLeaving({ job: "part", plan: { sha: SHA, only: "core", change: {} }, cwd: ROOT, deps: { boxMark: () => "commits", boxAttemptOptions: o } });
    assert.deepEqual([may.refused, may.deps.boxAttemptOptions.remoteHeads(), asks], [undefined, [SHA], 1]);
});

test("stayedWhy: every state of the box has its own reason", () => {
    const est = { laptop: 5, box: 1 }, on = true, asked = true;
    const why = [{ on: false }, { on, asked: false }, { on, asked: false, back: "busy" }, { on, asked, back: "busy", box: null }, { on, asked, box: { free: false }, est: { laptop: 5 } }, { on, asked, box: { free: true }, est: { laptop: 5 } }, { on, asked, box: { free: true }, est }, { on, asked, box: { free: false }, est }].map((o) => stayedWhy(o));
    assert.equal(new Set(why).size, 8, why.join("\n"));
    assert.match(why[4], /no free slot/);
    assert.match(why[5], /too long/);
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
    assert.deepEqual([(await ask("commits")).code, (await ask("changes")).code], [0, 0]);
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
