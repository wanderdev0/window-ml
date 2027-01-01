// Where a full unit suite runs: the estimates and the choice (test-slot-place.mjs), then in the queue (test-slot.mjs) its
// three workers, its hold for the box, and the way there and back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NEVER_LEAVES } from "../scripts/test-slot-part.mjs";
import { FULL_AGE_MS, HOLD_MS, SCRIPT_VERSION, MOVED_EXIT, acquire, admit, placeWaiting, recordBoxRun, routeToBox, startNext, startTime, submit, waitingLine } from "../scripts/test-slot.mjs";
import { HANDLERS, MOVE_MARGIN_MS, choose, durationOn, finishOn, remaining, slotWait } from "../scripts/test-slot-place.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GB = 1024 ** 3, NOW = Date.parse("2026-12-25T12:00:00Z"), MIN = 60_000;
const tmpDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "slot-hold-")));
const iso = (ms) => new Date(ms).toISOString();
/** A queued attached unit job; `full` by default. */
const queued = (ticket, extra = {}) => ({ ticket, mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: ticket, clone: "/c", shape: ticket, by: { pid: process.pid, started: "s" }, state: "queued", sv: SCRIPT_VERSION, submittedAt: iso(NOW - MIN), full: true, ...extra });
const running = (ticket, extra = {}) => ({ ...queued(ticket), full: undefined, state: "running", pid: process.pid, jobs: 2, grantedAt: iso(NOW), ...extra });
/** startNext with `room` GB above the reserve, 1 GB a worker, eight cores' worth of workers, at NOW. */
const pass = (jobs, room, extra = {}) => {
    const state = { jobs };
    const started = startNext(state, tmpDir(), { memory: () => ({ available: room * GB, coming: 0, total: 0, cores: 10 }), kind: () => ({ perWorker: GB, cap: 8 }), resident: () => 0, now: NOW, joinBench: () => {}, spawnJob: () => ({}), ...extra });
    return { state, started: started.map((j) => [j.ticket, j.jobs]) };
};

// --- estimates ---

test("durationOn: the handler's default without a record, else the median of its last five", () => {
    assert.equal(durationOn("laptop"), 1_500_000);
    assert.equal(durationOn("box"), 900_000);
    assert.equal(durationOn("box", [700_000]), 700_000);
    assert.equal(durationOn("box", [1, 2, 3, 4]), 2.5);
    assert.equal(durationOn("box", [9_999_999, 10, 50, 30, 20, 40]), 30, "the sixth from the end is out");
    assert.equal(durationOn("box", [NaN, 0, -5, undefined]), 900_000, "an unusable record is no record");
});

test("remaining: a job past its estimate still counts for a tenth of it, never for zero or less", () => {
    assert.equal(remaining(10 * MIN, 4 * MIN), 6 * MIN);
    assert.equal(remaining(10 * MIN, 9.5 * MIN), 1 * MIN);
    assert.equal(remaining(10 * MIN, 10 * MIN), 1 * MIN);
    assert.equal(remaining(10 * MIN, 60 * MIN), 1 * MIN);
});

test("slotWait: slots free in order, waiting jobs ahead take them first in, first out", () => {
    assert.equal(slotWait(3), 0);
    assert.equal(slotWait(3, [5, 9]), 0, "one slot is free");
    assert.equal(slotWait(3, [5, 9, 7]), 5);
    assert.equal(slotWait(3, [5, 9, 7], [4]), 7, "the job ahead takes the slot at 5 and holds it until 9");
    assert.equal(slotWait(1, [5], [4, 3]), 12);
    assert.equal(slotWait(2, [5, 6, 7]), 6, "three running on two slots: the third counts behind the first");
    assert.equal(slotWait(0, [5]), 5, "never fewer than one slot");
});

test("finishOn: the box adds its set-up and half a poll, the laptop nothing", () => {
    assert.equal(finishOn("laptop"), 1_500_000);
    assert.equal(finishOn("box"), 20_000 + 900_000 + 7_500);
    assert.equal(finishOn("box", { wait: 60_000, durations: [600_000] }), 60_000 + 20_000 + 600_000 + 7_500);
    assert.deepEqual(Object.keys(HANDLERS), ["laptop", "box"], "no other handler is offered");
});

// --- the choice ---

test("choose: a move needs a gain of more than the margin, and a second look does not bounce", () => {
    const at = 1_000_000;
    for (const [gain, want] of [[-1, "laptop"], [0, "laptop"], [119_000, "laptop"], [MOVE_MARGIN_MS, "laptop"], [121_000, "box"]])
        assert.equal(choose({ laptop: at, box: at - gain }), want, `gain ${gain}`);
    const est = { laptop: at, box: at - 121_000 };
    assert.equal(choose(est, choose(est)), "box");
    assert.equal(choose({ laptop: at - 119_000, box: at }, "box"), "box");
    assert.equal(choose({ laptop: at - 121_000, box: at }, "box"), "laptop");
});

test("choose: a handler that is gone is left at once, without the margin; a tie goes to the laptop", () => {
    assert.equal(choose({ laptop: 9_000_000 }, "box"), "laptop");
    assert.equal(choose({ laptop: 5, box: 5 }, "gone"), "laptop");
    assert.equal(choose({ box: 5, laptop: 5 }, "gone"), "laptop");
    assert.equal(choose({ laptop: 6, box: 5 }, "gone"), "box");
    assert.equal(choose({ laptop: 5, box: NaN }, "box"), "laptop", "no estimate is no offer");
    assert.equal(choose({}, "box"), "laptop");
});

// --- three workers for a full suite ---

test("a full suite is not admitted with two workers, alone or beside a run, and is admitted with three", () => {
    const at = (room, runs) => admit({ kind: "unit", running: runs, workers: 0, room: room * GB, price: { base: 0, slope: GB }, cap: 8, floor: 3, maxWorkers: 8, full: true });
    for (const runs of [0, 1]) {
        assert.equal(at(2, runs).jobs, 0);
        assert.match(at(2, runs).why, /^a full suite needs three workers; memory: /);
        assert.equal(at(3, runs).jobs, 3);
    }
    assert.deepEqual(pass([queued("full")], 2).started, []);
    assert.deepEqual(pass([queued("full")], 3).started, [["full", 3]]);
    assert.deepEqual(pass([queued("part", { full: undefined })], 2).started, [["part", 2]], "another unit run keeps its two");
    assert.deepEqual(pass([queued("full", { workerCap: 2 })], 2).started, [["full", 2]], "a command that asks for two gets two");
});

test("submit marks a full suite by the rule that sends one to the box, and nothing else", () => {
    const mark = (cmd, kind = "unit") => {
        const dir = tmpDir();
        fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify({ jobs: [] }));
        const { ticket } = submit({ cmd, cwd: ROOT, kind, mode: "attached", env: {}, dir, deps: { memory: () => ({ available: 99 * GB, total: 0, cores: 10 }), joinBench: () => {} }, tree: { clone: "/c", head: "h", dirty: "d" } });
        return JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs.find((j) => j.ticket === ticket).full;
    };
    assert.equal(mark(["npm", "test"]), true);
    assert.equal(mark(["npm", "test", "--", "core"]), undefined);
    assert.equal(mark([process.execPath, "--test", "tests/a.test.mjs"]), undefined);
    assert.equal(mark(["npm", "test"], "batch"), undefined);
});

test("the waiting line says what a full suite itself waits for when another job heads the queue", () => {
    const job = queued("full", { why: "a full suite needs three workers; memory: low" });
    assert.match(waitingLine({ job, ahead: 1, why: "other" }), /\(other\); 1 ahead of you; this run: a full suite needs three workers/);
    assert.doesNotMatch(waitingLine({ job, ahead: 0, why: job.why }), /this run/);
});

// --- thirty minutes: no later run passes ---

test("a full suite that waited 30 minutes and does not fit is passed by no later run while something runs", () => {
    const jobs = (age) => [running("r"), queued("full", { submittedAt: iso(NOW - age) }), queued("late", { full: undefined, submittedAt: iso(NOW - 1) })];
    assert.deepEqual(pass(jobs(FULL_AGE_MS - 1), 4.5, { resident: () => 0 }).started, [["late", 2]], "before: the small run fits and goes");
    assert.deepEqual(pass(jobs(FULL_AGE_MS), 4.5).started, []);
    assert.deepEqual(pass(jobs(FULL_AGE_MS).slice(1), 2.5).started, [["late", 2]], "nothing runs, so waiting frees no memory: the queue does not stand still");
});

test("a full suite that has waited 30 minutes and could not fit with every running job ended is passed by the runs behind it", () => {
    // guards: scripts/test-slot.mjs startNext (freed)
    const free = { sizing: { base: 0, slope: 0 } }, old = { submittedAt: iso(NOW - FULL_AGE_MS) };
    const at = (room, resident) => pass([running("r", free), queued("full", old), queued("late", { full: undefined })], room, { resident: () => resident * GB });
    assert.deepEqual(at(2.5, 0).started, [["late", 2]], "2.5 GB with everything ended, and it needs 3");
    assert.deepEqual(at(2.5, 0.49).started, [["late", 2]]);
    assert.deepEqual(at(2.5, 0.5).started, [], "the running job's half gigabyte makes the three");
    const two = pass([running("r", free), running("s", free), queued("full", old), queued("late", { full: undefined })], 2.5, { resident: () => 0.25 * GB });
    assert.deepEqual(two.started, [], "what all running jobs hold is counted together");
});

test("every job left waiting has its own reason, and one behind an old full suite names that suite", () => {
    // guards: scripts/test-slot.mjs startNext (job.why, behind), waitingLine
    const whys = ({ state }) => Object.fromEntries(state.jobs.filter((j) => j.state === "queued").map((j) => [j.ticket, j.why]));
    const jobs = (age) => [running("r"), queued("full", { submittedAt: iso(NOW - age) }), queued("late", { full: undefined }), queued("work", { full: undefined, kind: "batch", want: 1 })];
    const behind = whys(pass(jobs(FULL_AGE_MS), 4.5));
    assert.match(behind.full, /^a full suite needs three workers; memory: /);
    assert.equal(behind.late, "behind the full suite full, which has waited over 30 min and starts next");
    assert.equal(behind.work, behind.late, "a batch job too");
    const before = whys(pass(jobs(0), 3.5));
    assert.match(before.late, /memory: /);
    assert.doesNotMatch(before.late, /full suite/);
    assert.match(waitingLine({ job: { why: behind.late }, ahead: 1, why: behind.full }), /; 1 ahead of you; this run: behind the full suite full, /, "a run that is no full suite says its own reason");
});

test("status shows on a waiting job's own row why it waits", (t) => {
    // guards: scripts/test-slot.mjs printStatus
    const dir = tmpDir(), started = startTime(process.pid), at = new Date().toISOString(), by = { pid: process.pid, started };
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const jobs = [running("held", { by, started, grantedAt: at, submittedAt: at }), queued("waits", { full: undefined, by, started, submittedAt: at })];
    fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify({ jobs }));
    const st = spawnSync(process.execPath, [path.join(ROOT, "scripts", "test-slot.mjs"), "status"], { cwd: ROOT, env: { ...process.env, TEST_SLOT_DIR: dir, TEST_SLOT_MAX_RUNS: "1" }, encoding: "utf8" });
    const { why } = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs.find((j) => j.ticket === "waits");
    assert.ok(why, "the pass left its reason");
    assert.ok(st.stdout.split("\n").find((l) => l.includes("waits")).endsWith(`: ${why}`), st.stdout + st.stderr);
});

// --- the hold ---

test("a held full suite is passed over; the hold ends by its time, and at 30 minutes", () => {
    const hold = { until: iso(NOW + 1) }, late = queued("late", { full: undefined });
    const held = pass([queued("full", { hold }), late], 8);
    assert.deepEqual(held.started.map((x) => x[0]), ["late"]);
    assert.match(held.state.waiting.why, /held for the box/);
    assert.deepEqual(pass([queued("full", { hold: { until: iso(NOW) } })], 8).started, [["full", 8]], "nobody renewed it");
    const old = { hold: { until: iso(NOW + HOLD_MS) }, submittedAt: iso(NOW - FULL_AGE_MS) };
    assert.deepEqual(pass([queued("full", old)], 8).started, [["full", 8]], "the laptop takes it as soon as it fits");
    assert.deepEqual(pass([running("r"), queued("full", old), late], 4.5).started, [], "and nobody passes it");
});

test("placeWaiting: judged on every look, both ways, and only the laptop is offered while the box is silent", () => {
    const dir = tmpDir(), job = queued("full");
    const runs = [running("a"), running("b"), running("c")], on = (jobs, box, j = job) => placeWaiting({ job: j, state: { jobs: [...jobs, j] }, box, dir, now: NOW });
    const full = { free: false, running: 2, queued: 0, slots: 2 };
    assert.deepEqual(on(runs, { ...full, free: true, running: 1 }), { chosen: "box", est: { laptop: 180_000 + 1_500_000, box: 927_500 } });
    assert.equal(on(runs, full).chosen, "laptop", "a full box with unknown starts counts whole runs");
    fs.writeFileSync(path.join(dir, "box-runs.jsonl"), `${JSON.stringify({ durationMs: 700_000 })}\n`);
    assert.equal(on(runs, full).est.box, 700_000 + 20_000 + 700_000 + 7_500);
    assert.equal(on(runs, full).chosen, "box");
    const two = [running("a", { full: true }), running("b", { full: true }), running("c")];
    assert.equal(on([...two, queued("other")], null).est.laptop, 1_500_000 + 1_500_000, "a full suite ahead takes the slot that frees first");
    assert.equal(on([...two, queued("other", { hold: { until: iso(NOW + 1) } })], null).est.laptop, 180_000 + 1_500_000, "one held for the box takes none");
    const held = queued("full", { hold: { until: iso(NOW + MIN) } });
    assert.equal(on([], { ...full, queued: 2 }, held).chosen, "laptop", "the box never frees and the laptop does: the hold goes");
    assert.deepEqual(on(runs, null, held), { chosen: "laptop", est: { laptop: 1_680_000 } });
});

test("a full suite that finds a free slot here but no room goes to the box; one that has room stays", () => {
    // guards: scripts/test-slot.mjs placeWaiting, startNext
    const dir = tmpDir(), box = { free: true, running: 0, queued: 0, slots: 2 };
    fs.writeFileSync(path.join(dir, "box-runs.jsonl"), `${JSON.stringify({ durationMs: 23 * MIN })}\n`);
    const judged = (jobs, avail) => {
        const { state } = pass(jobs, avail), job = state.jobs.find((j) => j.ticket === "full");
        return { fits: job.fits, ...placeWaiting({ job, state, box, dir, now: NOW }) };
    };
    const at = (min, over = {}) => queued("full", { submittedAt: iso(NOW - min * MIN), ...over });
    const low = judged([running("r"), at(10)], 4.5);
    assert.equal(low.fits, false);
    assert.equal(low.est.laptop, 10 * MIN + 1_500_000, "as long again as it has waited");
    assert.equal(low.chosen, "box");
    assert.equal(judged([running("r"), at(0)], 4.5).est.laptop, 180_000 + 1_500_000, "just submitted: until the first running job ends");
    assert.equal(judged([at(10)], 1).chosen, "box", "nothing of ours runs and the memory is taken all the same");
    const hold = { until: iso(NOW + MIN) };
    assert.equal(judged([running("r"), at(10, { hold })], 4.5).chosen, "box", "a held one is judged for room too");
    const roomy = judged([at(10, { hold })], 8);
    assert.deepEqual([roomy.fits, roomy.est.laptop], [true, 1_500_000], "with room it waits for nothing");
    assert.equal(judged([running("r"), queued("first", { submittedAt: iso(NOW - FULL_AGE_MS) }), at(10)], 4.5).chosen, "box", "one the pass never reached does not start either");
});

test("the wait for room: only while a slot is free, until the FIRST running job ends, and never less than the wait for a slot", () => {
    // guards: scripts/test-slot.mjs placeWaiting
    const dir = tmpDir(), SUITE = 1_500_000, USUAL = 180_000;
    const at = (jobs, waited) => { const job = queued("full", { fits: false, submittedAt: iso(NOW - waited * MIN) }); return placeWaiting({ job, state: { jobs: [...jobs, job] }, box: null, dir, now: NOW }).est.laptop - SUITE; };
    const older = running("a", { grantedAt: iso(NOW - 2 * MIN) });
    assert.equal(at([running("a"), running("b"), running("c")], 10), USUAL, "every slot taken: the wait is for a slot, whatever it has waited");
    assert.equal(at([older, running("b")], 0), USUAL - 2 * MIN, "two runs: the one that ends first");
    assert.equal(at([older, queued("x", { full: undefined }), queued("y", { full: undefined }), queued("z", { full: undefined })], 0), USUAL, "three jobs ahead of it take the free slots first");
});

test("a box run that was stopped, or was over too soon to be a suite, is no measurement of one", async () => {
    const dir = tmpDir(), file = path.join(dir, "box-runs.jsonl");
    for (const flag of ["memoryStopped", "timedOut", "noResult"]) {
        const attemptBoxJob = async () => (flag === "noResult" ? { ok: false, fallback: false, reason: "still running at this script's limit" } : { ok: true, exit: 1, summary: "s", label: "l", rawLogPath: null, [flag]: true });
        const r = await routeToBox({ cmd: ["npm", "test"], cwd: ROOT, env: { TEST_SLOT_DIR: dir }, log: () => {}, out: () => {}, deps: { autoRouteEnabled: () => true, boxMark: () => "commits", headSha: () => "a".repeat(40), attemptBoxJob } });
        assert.equal(r[flag], true, "routeToBox passes the stop on");
        recordBoxRun(dir, r, 20 * MIN);
    }
    recordBoxRun(dir, { code: 1 }, 20_000);
    recordBoxRun(dir, { code: 1 }, 2 * MIN - 1);
    assert.ok(!fs.existsSync(file));
    recordBoxRun(dir, { code: 1 }, 10 * MIN);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).durationMs, 10 * MIN - 27_500, "failed tests in a whole suite still measure it");
});

test("what an earlier pass said of a full suite goes when a pass ends before it judges the suite again", () => {
    const three = ["a", "b", "c"].map((t) => running(t));
    const { state } = pass([...three, queued("first", { full: undefined }), queued("full", { why: "held for the box, where it should finish first" })], 8);
    const job = state.jobs.at(-1);
    assert.equal(job.state, "queued");
    assert.doesNotMatch(waitingLine({ job, ahead: 1, why: state.waiting.why }), /this run/);
});

test("wait on a ticket whose run left for the box says so, with an exit that is neither a pass nor a failure", () => {
    const dir = tmpDir(), at = iso(Date.now());
    fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify({ jobs: [queued("gone", { state: "boxed", submittedAt: at, endedAt: at, exit: null, groupGoneAt: at })] }));
    const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/test-slot.mjs"), "wait", "gone"], { env: { PATH: process.env.PATH, HOME: dir, TEST_SLOT_DIR: dir }, encoding: "utf8", timeout: 20_000 });
    assert.equal(r.status, MOVED_EXIT);
    assert.match(r.stderr, /left the laptop queue for the box/);
});

// --- the waiting run itself, with a stand-in for npm and no real box ---

/** A queue folder where three live runs fill the laptop, so a run submitted there waits. */
const fullLaptop = () => {
    const dir = tmpDir(), started = startTime(process.pid);
    const jobs = ["a", "b", "c"].map((t) => ({ ...running(t), by: { pid: process.pid, started }, started, grantedAt: iso(Date.now()), submittedAt: iso(Date.now()), capMs: 60 * MIN }));
    fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify({ jobs }));
    fs.writeFileSync(path.join(dir, "box-runs.jsonl"), `${JSON.stringify({ durationMs: 300_000 })}\n`);
    return dir;
};
/** A command the queue reads as `npm test` that only leaves a mark when it runs. */
const fakeNpm = (dir) => { const f = path.join(dir, "npm"); fs.writeFileSync(f, `#!/bin/sh\ntouch "${dir}/ran-here"\n`, { mode: 0o755 }); return [f, "test"]; };
const BUSY = { ok: false, fallback: false, busy: true }, FULL_BOX = { free: false, running: 2, queued: 0, slots: 2 };
const mine = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs.filter((j) => j.full);
/** Poll until `ok()` holds; rejects after ten seconds with what it waited for. */
const until = async (what, ok) => { for (let i = 0; i < 500; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error(`never: ${what}`); };
/** Start the waiting run; it is given up when the test ends, so a row that fails ends too and does not poll on. */
const start = (t, dir, deps, log = () => {}) => {
    const ac = new AbortController();
    t.after(() => ac.abort(new Error("the test is over")));
    const got = acquire({ cmd: fakeNpm(dir), cwd: ROOT, env: { TEST_SLOT_DIR: dir, TEST_SLOT_POLL_MS: "20", PATH: process.env.PATH }, log, out: () => {}, signal: ac.signal, deps: { autoRouteEnabled: () => true, boxMark: () => "commits", headSha: () => "a".repeat(40), boxRefusal: () => ({ ok: true }), boxReadMs: 30, ...deps } });
    got.catch(() => { /* a failed row never awaits it */ });
    return { got, ac };
};

test("a run waiting here goes to the box when a slot frees there: held first, its ticket ended before the box is asked", { timeout: 30_000 }, async (t) => {
    const dir = fullLaptop(), asked = [];
    let box = FULL_BOX;
    const { got, ac } = start(t, dir, { boxSuiteMinMs: 0, readBox: async () => box, attemptBoxJob: async () => {
        asked.push(mine(dir).map((j) => j.state));
        return asked.length === 1 ? BUSY : { ok: true, exit: 0, summary: "s", label: "box unit x", rawLogPath: null };
    } });
    await until("held", () => mine(dir)[0]?.hold);
    assert.equal(asked.length, 1, "a full box is read, not asked");
    box = { free: true, running: 1, queued: 0, slots: 2 };
    const r = await got;
    assert.deepEqual([r.box, r.code, asked], [true, 0, [[], ["boxed"]]]);
    assert.deepEqual(mine(dir).map((j) => j.state), ["boxed"]);
    assert.ok(!fs.existsSync(path.join(dir, "ran-here")));
    const line = JSON.parse(fs.readFileSync(path.join(dir, "placements.jsonl"), "utf8"));
    assert.deepEqual([line.chosen, Object.keys(line).sort()], ["box", ["at", "chosen", "est", "ticket", "tookMs"]]);
});

test("a box that refuses the run at the last moment gives it back its old place", { timeout: 30_000 }, async (t) => {
    const dir = fullLaptop();
    let asks = 0;
    const { got, ac } = start(t, dir, { readBox: async () => ({ free: asks < 2, running: 1, queued: 0, slots: 2 }), attemptBoxJob: async () => { asks++; return BUSY; } });
    await until("tried and back", () => asks === 2 && mine(dir).some((j) => j.state === "queued"));
    const [first, second] = mine(dir);
    const [was, now] = first.state === "boxed" ? [first, second] : [second, first];
    assert.equal(was.state, "boxed");
    assert.equal(now.submittedAt, was.submittedAt);
    ac.abort(new Error("enough"));
    await assert.rejects(got, /enough/);
});

test("a commit the box refuses is offered once: it says why, keeps one ticket, and is never held for the box", { timeout: 30_000 }, async (t) => {
    // Refused before it queues here, and refused only on the second offer, after it was held.
    for (const answers of [["no"], ["busy", "no"]]) {
        const dir = fullLaptop(), said = [];
        let asks = 0, reads = 0;
        const { got, ac } = start(t, dir, { readBox: async () => { reads++; return { free: true, running: 0, queued: 0, slots: 2 }; }, attemptBoxJob: async () => (answers[asks++] === "busy" ? BUSY : { refused: "commit is not pushed" }) }, (s) => said.push(s));
        await until("refused, and waiting here", () => asks === answers.length && mine(dir).some((j) => j.state === "queued"));
        const before = reads, looks = said.length;
        await new Promise((r) => setTimeout(r, 400));   // some twenty polls, and as many box reads as boxReadMs allows
        assert.equal(asks, answers.length, "not offered again");
        assert.equal(reads, before, "and the box is not read for it");
        const tickets = mine(dir);
        assert.deepEqual(tickets.map((j) => [j.state, !!j.hold]).sort(), answers.length === 1 ? [["queued", false]] : [["boxed", false], ["queued", false]].sort());
        assert.deepEqual(said.filter((s) => /stays on the laptop/.test(s)), ["test-slot: this run stays on the laptop: commit is not pushed"], `${looks} lines`);
        ac.abort(new Error("enough"));
        await assert.rejects(got, /enough/);
    }
});

const decisions = (dir) => fs.readFileSync(path.join(dir, "decisions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("a suite whose commit stopped being sendable while it waited keeps its ticket, and the reason is recorded", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs acquire (beforeLeaving before withdraw)
    for (const [deps, why] of [[{ boxRefusal: () => ({ refused: "commit is not pushed" }) }, "commit is not pushed"], [{ boxMark: (() => { let n = 0; return () => (n++ ? "never" : "commits"); })() }, NEVER_LEAVES]]) {
        const dir = fullLaptop();
        let asks = 0;
        const { got, ac } = start(t, dir, { readBox: async () => ({ free: true, running: 0, queued: 0, slots: 2 }), attemptBoxJob: async () => { asks++; return BUSY; }, ...deps });
        await until("decided", () => fs.existsSync(path.join(dir, "decisions.jsonl")));
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(asks, 1, "only the first offer, before it queued, reached the sender");
        assert.deepEqual(mine(dir).map((j) => [j.state, !!j.hold]), [["queued", false]]);
        assert.deepEqual(decisions(dir).map((d) => [d.what, d.went, d.why, d.ticket, d.free]), [["suite", "laptop", why, mine(dir)[0].ticket, true]]);
        ac.abort(new Error("enough"));
        await assert.rejects(got, /enough/);
    }
});

test("a suite's decision lines: sent and back with the reason, then where it ended", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs acquire (sent)
    const dir = fullLaptop(), answers = [BUSY, BUSY, { ok: false, fallback: true, reason: "timed out" }, { ok: true, exit: 0, summary: "s", label: "l", rawLogPath: null }];
    let asks = 0;
    const { got } = start(t, dir, { boxSuiteMinMs: 0, readBox: async () => ({ free: true, running: 0, queued: 0, slots: 2 }), attemptBoxJob: async () => answers[asks++] });
    await got;
    const lines = decisions(dir);
    assert.deepEqual(lines.map((d) => [d.went, d.why, d.free]), [["back", "busy", true], ["back", "timed out", true], ["box", "ran there", true]]);
    assert.ok(lines.every((d) => d.est.box > 0 && d.est.laptop > 0 && d.sv === SCRIPT_VERSION && Number.isFinite(d.tookMs)));
    assert.notEqual(lines[0].ticket, lines[1].ticket, "each names the ticket it was decided for");
});

/** End the three runs that fill the laptop, so the waiting run is granted at its next look. */
const empty = (dir) => { const f = path.join(dir, "queue.json"), q = JSON.parse(fs.readFileSync(f, "utf8")); q.jobs = q.jobs.filter((j) => j.full); fs.writeFileSync(f, JSON.stringify(q)); };

test("a suite that starts here before the box is read again names what came of its last offer", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs acquire (back, asked), stayedWhy
    for (const [answer, why] of [[BUSY, "busy"], [{ ok: false, fallback: true, reason: "timed out" }, "timed out"]]) {
        // A slot is free here at once: only the offer before the queue was made.
        const first = fullLaptop();
        empty(first);
        await start(t, first, { boxReadMs: 60_000, attemptBoxJob: async () => answer }).got;
        assert.deepEqual(decisions(first).map((d) => [d.went, d.why, d.free]), [["laptop", `offered to the box first: ${why}`, null]]);
        // The slot comes free while the box has the run, so it starts here as soon as it is back.
        const later = fullLaptop();
        let asks = 0;
        await start(t, later, { readBox: async () => ({ free: true, running: 0, queued: 0, slots: 2 }), attemptBoxJob: async () => { if (asks++) empty(later); return answer; } }).got;
        assert.deepEqual(decisions(later).map((d) => [d.went, d.why]), [["back", why], ["laptop", `offered to the box first: ${why}`]]);
    }
});

test("the first offer of a suite leaves one line: run there, or refused and then started here", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs acquire (the offer before the queue; no second line at the grant of a refused suite)
    for (const [answer, went, why] of [[{ ok: true, exit: 0, summary: "s", label: "l", rawLogPath: null }, "box", "ran there"], [{ refused: "commit is not pushed" }, "laptop", "commit is not pushed"]]) {
        const dir = fullLaptop();
        empty(dir);
        await start(t, dir, { attemptBoxJob: async () => answer }).got;
        assert.deepEqual(decisions(dir).map((d) => [d.what, d.went, d.why, d.ticket]), [["suite", went, why, null]]);
        assert.equal(fs.existsSync(path.join(dir, "ran-here")), went === "laptop");
    }
});

test("a suite granted here after the box was read gives the reason of that read, not of the offer before it", { timeout: 30_000 }, async (t) => {
    // guards: scripts/test-slot.mjs acquire (asked, set by the suite's read)
    const dir = fullLaptop();
    let reads = 0;
    const { got } = start(t, dir, { readBox: async () => { reads++; return null; }, attemptBoxJob: async () => BUSY });
    await until("read, and looked at again", () => reads >= 3);
    empty(dir);
    await got;
    assert.deepEqual(decisions(dir).map((d) => [d.what, d.went, d.why, d.free]), [["suite", "laptop", "the box did not answer", null]]);
});

test("a run that comes back from the box stands before the jobs submitted after it, and behind the earlier ones", () => {
    const dir = fullLaptop(), t0 = Date.now() - MIN;
    const add = (name, since = null) => submit({ cmd: ["node", "--test", name], cwd: ROOT, kind: "unit", mode: "attached", env: {}, dir, since, tree: { clone: "/c", head: "h", dirty: name } });
    add("earlier", iso(t0));
    add("later");
    add("back", iso(t0 + 1));
    const order = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs.filter((j) => j.state === "queued").map((j) => j.cmd[2]);
    assert.deepEqual(order, ["earlier", "back", "later"]);
});

test("a run that goes on waiting for the box renews its hold", { timeout: 30_000 }, async (t) => {
    const dir = fullLaptop();
    start(t, dir, { readBox: async () => FULL_BOX, attemptBoxJob: async () => BUSY });
    await until("held", () => mine(dir)[0]?.hold);
    const first = mine(dir)[0].hold.until;
    await until("renewed", () => mine(dir)[0].hold?.until > first);
});

test("a silent box, a failed read and a switch turned off each release the hold at the next look", { timeout: 30_000 }, async (t) => {
    for (const how of ["silent", "failed", "off"]) {
        const dir = fullLaptop();
        let box = FULL_BOX, on = true;
        const { got, ac } = start(t, dir, { readBox: async () => { if (box === "failed") throw new Error("no answer"); return box; }, autoRouteEnabled: () => on, attemptBoxJob: async () => BUSY });
        await until("held", () => mine(dir)[0]?.hold);
        if (how === "silent") box = null; else if (how === "failed") box = "failed"; else on = false;
        await until(`released: ${how}`, () => !mine(dir)[0].hold);
        ac.abort(new Error("enough"));
        await assert.rejects(got, /enough/);
    }
});
