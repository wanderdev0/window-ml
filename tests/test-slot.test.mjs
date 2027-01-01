// The machine-wide test queue (scripts/test-slot.mjs): a few runs at once under a memory budget, workers from free
// memory, a dead holder reclaimed, detached jobs that outlive their submitter. Every test uses its own queue folder.
// The tests from "who skips" on run with TEST_SLOT_MAX_RUNS=1 (one at a time); admission's own tests pass `maxRuns`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
// Read through createRequire so both this file and scripts/test-slot.mjs share one loaded instance under tsx.
const { ALL, GENRES } = createRequire(import.meta.url)("../scripts/test-genres.mjs");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SLOT = path.join(ROOT, "scripts", "test-slot.mjs");
// The bench's ledger, which a granted job joins: this file's own, set before the import reads it.
process.env.BENCH_LEDGER_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "test-slot-ledger-")), "ledger.json");
const { ledger, register, unregister, fmtBytes, processTable } = await import("../tests/e2e/bench/memory-budget.mjs");
const { readFootprints, filesIn, jobsFor, capFor, skipReason, submit, finish, exitOf, look, cancel, waitFor: waitForJob, acquire, waitingLine, jobEnv, procLive, startTime, startTimeLocal, startKey, sameStart, staleStart, staleWriter, priceFor, classOf, runShape, priceIn, priceAt, priceOfSizing, fitIn, shapeOf, SHAPE_MAX, BASE_DEFAULT, SLOPE_DEFAULT, SLOPE_MIN, SLOPE_MAX, UNIT_ONE_WORKER_MIN, grantLine, admit, minWorkersFor, maxWorkersFor, promisedBy, MAX_RUNS, BATCH_OVERRUN_MS, BATCH_MAX_WORKERS, BATCH_TIME_CAP_MS, BATCH_AGE_MS, BATCH_CAP_VERSION, batchRefusal, batchTimeRefusal, usualMsFor, timeCapFor, enforceCap, parseMaxTime, TIME_CAP_MIN_MS, TIME_CAP_FACTOR, KILL_GRACE_MS, MAX_TIME_MAX_MIN, ARCHIVE_KEEP, signalJob, safePgid, ownPgid, groupAlive, memoryCapFor, memoryCapOf, memoryCeiling, memorySampleMs, samplePeak, footprintReaderExpected, MEMORY_CAP_FACTOR, MEMORY_CAP_HEADROOM, MEMORY_CEILING_MAX, MEMORY_CEILING_FRACTION, MEMORY_SAMPLE_FAR_MS, MEMORY_SAMPLE_NEAR_MS, MEMORY_GROWTH_NEAR, trackTree, treeLive, SCRIPT_VERSION, readFloor, versionRefusal, copyAtMain, raiseFloor, raiseFloorLine, SHORT_MEMORY_BYTES, SHORT_CAP_MS, SHORT_COMMANDS, shortCommandFor, capStopReason } = await import(SLOT);

process.env.TEST_SLOT_POLL_MS = "50";
process.env.TEST_SLOT_MAX_RUNS = "1";
const GB = 1024 ** 3;
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "test-slot-"));
const memory = () => ({ available: 16 * GB, total: 32 * GB, perWorker: GB, cap: 4, cores: 15 });
const tree = (dirty = null) => ({ clone: "/c", head: "abc", dirty });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** How long a test waits for a job to end: far past any job here, far short of the CI job's limit. */
const WAIT_END_MS = 120_000;
/** A pid that existed and has exited. */
const deadPid = () => spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" }).stdout.trim() * 1;
const writeQueue = (dir, jobs) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify({ jobs })); };
const holder = (pid, started, extra = {}) => ({ ticket: "held", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "k0", clone: "/other", by: { pid, started }, state: "running", sv: SCRIPT_VERSION, pid, started, grantedAt: new Date().toISOString(), jobs: 2, ...extra });
/** Until `pred()` holds, or fail after `ms`. */
async function until(pred, ms = 10_000, what = "condition") {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await pred()) return;
    assert.fail(`timed out waiting for ${what}`);
}
/** Whether `file` has its content: a file exists before it is written, so a wait for one that is READ next asks this. */
const written = (file) => { try { return fs.statSync(file).size > 0; } catch { return false; } };
/** The queue's `waitFor`, which has no end of its own, given one: a job that never ends fails its test with the queue's
 *  state, and does not hold the file open until the CI job is cut. */
async function waitFor(ticket, o = {}) {
    const end = AbortSignal.timeout(WAIT_END_MS);
    try { return await waitForJob(ticket, { ...o, signal: o.signal ? AbortSignal.any([o.signal, end]) : end }); }
    catch (e) {
        if (!end.aborted || e !== end.reason) throw e;
        const jobs = look(null, { dir: o.dir }).state.jobs.map((j) => `${j.ticket} ${j.state} pid ${j.pid ?? "none"} exit ${j.exit ?? "none"}`);
        assert.fail(`${ticket} did not end in ${WAIT_END_MS / 1000} s; the queue holds: ${jobs.join("; ") || "nothing"}`);
    }
}

// --- how many workers a run gets ---

test("jobsFor: free memory above the 25% reserve, at base + slope a worker, between 1 and the cap", () => {
    const total = 32 * GB;
    // Enumerated over available × base × slope × cap, against the formula written out.
    for (const available of [0, 4 * GB, 8 * GB, 8.5 * GB, 12 * GB, 20 * GB, 32 * GB]) {
        for (const base of [0, GB, 2.5 * GB]) {
            for (const slope of [0.5 * GB, GB, 1.7 * GB]) {
                for (const cap of [1, 3, 8]) {
                    const want = Math.max(1, Math.min(cap, Math.floor((available - 8 * GB - base) / slope)));
                    assert.equal(jobsFor({ available, total, base, slope, cap }), Math.max(1, want < 0 ? 1 : want), `${available / GB} GB free, ${base / GB} + ${slope / GB} a worker, cap ${cap}`);
                }
            }
        }
    }
    assert.equal(jobsFor({ available: 0, total, cap: 8 }), 1, "a machine under pressure still gets one worker");
    assert.equal(jobsFor({ available: total, total, cap: 8 }), 8, "the cap holds with room to spare");
    assert.equal(jobsFor({ available: 11 * GB, total, cap: 8 }), 5, "the default price is 1 GB + 0.4 GB a worker: 3 GB of room is 5 workers");
    assert.deepEqual([BASE_DEFAULT, SLOPE_DEFAULT], [GB, 0.4 * GB]);
});

test("capFor: test.mjs's cores − 2 at most 8, Playwright's half the cores, never 0", () => {
    assert.deepEqual([1, 2, 4, 10, 16].map((c) => capFor("unit", c)), [1, 1, 2, 8, 8]);
    assert.deepEqual([1, 2, 4, 10, 16].map((c) => capFor("e2e", c)), [1, 1, 2, 5, 8]);
});

test("priceIn: reads the footprints file, skipping lines that do not parse and other kinds", () => {
    const dir = tmpDir();
    assert.deepEqual(priceIn("unit", null, dir), { base: GB, slope: 0.4 * GB, measured: 0, from: "default" });
    const lines = [...Array(10)].map((_, i) => ({ kind: "unit", jobs: 2, peakRss: (i + 1) * 100 })).concat([{ kind: "e2e", jobs: 2, peakRss: 9e9 }]);
    fs.writeFileSync(path.join(dir, "footprints.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\nnot json\n`);
    // One worker count: the default slope; the base is the p90 of max(0, peak − 0.4 GB × 2): all under it.
    assert.deepEqual(priceIn("unit", null, dir), { base: 0, slope: 0.4 * GB, measured: 10, from: "kind" });
    assert.deepEqual(priceIn("e2e", null, dir), { base: 9e9 - 0.8 * GB, slope: 0.4 * GB, measured: 1, from: "kind" });
});

// --- the price: base + slope × workers, fitted from the footprints ---

/** A footprint line: a kind's run of `jobs` workers that peaked at `peak` bytes, of command shape `shape` when given. */
const fp = (kind, jobs, peak, shape) => ({ kind, jobs, peakRss: peak, perWorker: Math.round(peak / jobs), ...(shape ? { shape } : {}) });
/** Eight-plus points on a line: peak = 1 GB + `slope` × jobs over 2, 4, 6 and 8 workers, twice each. */
const onLine = (kind, slope, shape, base = GB) => [2, 4, 6, 8, 2, 4, 6, 8].map((j) => fp(kind, j, base + slope * j, shape));

test("priceFor: the shape's footprints win from three on; fewer fall back to the kind's, then to the defaults", () => {
    const core = "scripts/test.mjs core", all = "scripts/test.mjs";
    const lines = [...onLine("unit", 0.2 * GB, all, 3 * GB), fp("unit", 2, 0.5 * GB, core), fp("unit", 2, 0.5 * GB, core), fp("unit", 2, 0.5 * GB, core), fp("e2e", 2, 9 * GB, core)];
    const shaped = priceFor(lines, { kind: "unit", shape: all });
    assert.deepEqual([shaped.from, shaped.measured], ["shape", 8]);
    assert.ok(Math.abs(shaped.slope - 0.2 * GB) < 1 && Math.abs(shaped.base - 3 * GB) < 1, "the full suite's own line: 3 GB + 0.2 GB a worker");
    assert.deepEqual([priceFor(lines, { kind: "unit", shape: core }).from, priceFor(lines, { kind: "unit", shape: core }).measured], ["shape", 3], "three is enough");
    assert.ok(priceFor(lines, { kind: "unit", shape: core }).base < GB, "the one-file shape is priced by its own runs, not the suite's");
    // Two of a shape are not enough: the kind's 11 unit lines price it.
    const two = priceFor([...lines.slice(0, 8), fp("unit", 2, GB, "other"), fp("unit", 2, GB, "other")], { kind: "unit", shape: "other" });
    assert.deepEqual([two.from, two.measured], ["kind", 10]);
    assert.equal(priceFor(lines, { kind: "unit", shape: "never run" }).from, "kind");
    assert.equal(priceFor(lines, { kind: "unit" }).from, "kind", "no shape asked for");
    // A line from before shapes counts at kind level only, even for a null shape.
    assert.equal(priceFor(onLine("unit", 0.2 * GB), { kind: "unit", shape: "x" }).from, "kind");
    assert.deepEqual(priceFor([], { kind: "unit", shape: "x" }), { base: BASE_DEFAULT, slope: SLOPE_DEFAULT, measured: 0, from: "default" });
    assert.deepEqual(priceFor([fp("e2e", 2, GB)], { kind: "unit" }), { base: BASE_DEFAULT, slope: SLOPE_DEFAULT, measured: 0, from: "default" }, "another kind's lines never count");
    assert.equal(priceFor([{ kind: "unit", jobs: 2 }, { kind: "unit", peakRss: 5 }, null], { kind: "unit" }).from, "default", "lines without a peak or workers are not footprints");
});

test("priceFor: the kind's sample is its last 40; the shape's is its last 40", () => {
    const old = [...Array(30)].map(() => fp("unit", 2, 9 * GB, "s")), fresh = [...Array(40)].map(() => fp("unit", 2, GB, "s"));
    const got = priceFor([...old, ...fresh], { kind: "unit", shape: "s" });
    assert.deepEqual([got.measured, got.base < 1.2 * GB], [40, true], "the 30 old 9 GB runs fell out of the window");
    assert.equal(priceFor([...old, ...fresh], { kind: "unit" }).measured, 40);
});

test("priceFor: the slope is least squares, clamped to [0.1 GB, 1.5 GB]; a default with under 8 points or one worker count", () => {
    assert.deepEqual([SLOPE_MIN, SLOPE_MAX], [0.1 * GB, 1.5 * GB]);
    for (const slope of [0.2 * GB, 0.7 * GB, 1.2 * GB]) {
        const got = priceFor(onLine("unit", slope), { kind: "unit" });
        assert.ok(Math.abs(got.slope - slope) < 1, `fitted ${slope / GB} GB`);
        assert.ok(Math.abs(got.base - GB) < 1, "the base is what the line leaves");
    }
    assert.equal(priceFor(onLine("unit", 0), { kind: "unit" }).slope, 0.1 * GB, "a flat sample is clamped up, not free");
    assert.equal(priceFor(onLine("unit", -0.3 * GB, undefined, 4 * GB), { kind: "unit" }).slope, 0.1 * GB, "a falling line is clamped up too");
    assert.equal(priceFor(onLine("unit", 3 * GB), { kind: "unit" }).slope, 1.5 * GB, "a steep one is clamped down");
    // Seven points on a line: too few to fit, so the default slope.
    assert.equal(priceFor(onLine("unit", 0.9 * GB).slice(0, 7), { kind: "unit" }).slope, 0.4 * GB);
    // Many points, one worker count: nothing to fit a slope to.
    const same = [...Array(12)].map((_, i) => fp("unit", 4, (2 + i * 0.1) * GB));
    assert.equal(priceFor(same, { kind: "unit" }).slope, 0.4 * GB);
});

test("priceFor: the base is the p90 of what the slope leaves of each peak, never below 0", () => {
    // One worker count (default slope 0.4 GB): residuals peak − 0.8 GB for jobs = 2, over ten runs of 1..10 GB.
    const lines = [...Array(10)].map((_, i) => fp("unit", 2, (i + 1) * GB));
    const got = priceFor(lines, { kind: "unit" });
    assert.equal(got.base, 9 * GB - 0.8 * GB, "nearest-rank p90 of ten is the ninth");
    assert.equal(priceFor([fp("unit", 4, 0.5 * GB)], { kind: "unit" }).base, 0, "a peak under the slope's share leaves 0");
    assert.equal(priceFor([...lines, fp("unit", 2, 500 * GB)], { kind: "unit" }).base, 10 * GB - 0.8 * GB, "eleven runs: the p90 is the tenth, so one huge outlier moves it to the next rank only");
});

test("the ratchet: the price barely depends on the workers a run was granted, and a 2-worker run does not raise the next price", () => {
    // Peak flat in the workers (1.7 GB at 2 or at 8), as measured on 536 unit footprints: the old per-worker figure
    // would have been 0.85 GB at 2 workers and 0.21 GB at 8.
    const flat = (jobs) => fp("unit", jobs, 1.7 * GB + 0.01 * GB * (jobs % 3), "scripts/test.mjs");
    const history = [2, 8, 4, 6, 8, 2, 8, 4, 6, 2, 8, 4].map(flat);
    const p = priceFor(history, { kind: "unit", shape: "scripts/test.mjs" });
    assert.equal(p.slope, 0.1 * GB, "flat: the clamp floor");
    assert.ok(priceAt(p, 8) - priceAt(p, 2) < 6 * 0.1 * GB + 1, "8 workers cost 6 slopes more than 2, nothing like 4x");
    // Feed it back its own 2-worker grants again and again: the price must not climb.
    let lines = history;
    const prices = [];
    for (let i = 0; i < 30; i++) {
        const q = priceFor(lines, { kind: "unit", shape: "scripts/test.mjs" });
        prices.push(priceAt(q, 2));
        lines = [...lines, flat(2)];
    }
    assert.ok(Math.max(...prices) - prices[0] < 0.1 * GB, `30 runs granted 2 workers each moved the 2-worker price by ${(Math.max(...prices) - prices[0]) / GB} GB`);
    // The old model on the same lines, for the record: the p90 of peak / jobs after only 2-worker runs is 0.85 GB a worker.
    const old = (ls) => { const v = ls.map((l) => l.perWorker).sort((a, b) => a - b); return v[Math.ceil(0.9 * v.length) - 1]; };
    assert.ok(old(lines.slice(-20)) > 0.8 * GB, "per-worker division would have quadrupled the figure");
    // And a whole queue of them grants more than 2 workers on a roomy machine.
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "footprints.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const deps = { memory: () => ({ available: 20 * GB, coming: 0, total: 24 * GB, cores: 15 }), maxRuns: 3, resident: () => 0, startTime: () => startTime(process.pid) };
    const t = submit({ cmd: ["scripts/test.mjs"], mode: "attached", dir, deps, tree: { clone: "/c", head: "a", dirty: null } }).ticket;
    const job = look(t, { dir, deps }).job;
    assert.equal(job.jobs, 8, "14 GB of room less a ~1.7 GB base: the cap of 8 workers");
    assert.equal(job.sizing.from, "shape", "the ticket's command is the history's shape");
});

test("classOf: the runner is a suite (by genre), named test files are files, anything else is nothing", () => {
    const table = [
        // From the queue's own records and the test-slot skill.
        ["node scripts/test.mjs", "suite"],
        ["node scripts/test.mjs core", "suite:core"],
        ["node scripts/test.mjs runner", "suite:runner"],
        ["node scripts/test.mjs --jobs 4", "suite"],
        ["node scripts/test.mjs --jobs 4 core", "suite:core"],
        ["npm test", "suite"],
        ["npm test -- --jobs 4", "suite"],
        ["npm test -- core", "suite:core"],
        ["npm run test -- core", "suite:core"],
        ["npm test -- --files tests/a.test.mjs", "files"],
        ["node scripts/test.mjs --files tests/a.test.mjs", "files"],
        ["node scripts/test.mjs --jobs 2 --files a.test.mjs b.test.mjs", "files"],
        ["npm run test:core", "suite:core"],
        ["npm run test:python", "suite:python"],
        ["node --import tsx --test tests/test-slot.test.mjs", "files"],
        ["node --import tsx --test tests/cdp-stream.test.mjs tests/exec-page-label.test.mjs", "files"],
        ["node --import tsx --test --test-reporter=spec --test-reporter-destination=/dev/null --test-reporter=scripts/test-times-reporter.mjs --test-reporter-destination=/s/cdp.jsonl tests/cdp-stream.test.mjs tests/exec-page-label.test.mjs", "files"],
        ['node --import tsx --test "tests/a b.test.mjs"', "files"],
        ["node --import tsx --test tests/foo.test.ts", "files"],
        ["node scripts/test-slot.mjs status", null],
        ["node --import tsx --test", null],
        ["npm run build", null],
        ["npx playwright test", null],
        ["node scripts/probe.mjs --url x", null],
        [null, null],
        ["", null],
    ];
    for (const [shape, want] of table) assert.equal(classOf(shape), want, String(shape));
    assert.equal(classOf(shapeOf([process.execPath, "/w/clone/scripts/test.mjs", "core"], "/w/clone")), "suite:core", "from a real command in any clone");
});

test("priceFor: a run of named files is priced by the runs that name about as many, and not by the suites", () => {
    // guards: scripts/test-slot.mjs priceFor, classOfFootprint
    const names = (n, x = "f") => Array.from({ length: n }, (_, i) => `tests/${x}${i}.test.mjs`).join(" ");
    const suites = Array.from({ length: 40 }, () => fp("unit", 5, 8 * GB, "node scripts/test.mjs"));
    // As a copy before this rule recorded them: a suite named after the first file.
    const old = (n, peak) => Array.from({ length: 8 }, (_, i) => { const shape = `node scripts/test.mjs --files ${names(n, `o${i}x`)}`; return { ...fp("unit", 1, peak, shape), class: `suite:tests/o${i}x0.test.mjs` }; });
    const history = [...old(1, 1 * GB), ...old(3, 2 * GB), ...old(6, 3 * GB), ...old(9, 6 * GB), ...suites];
    const total = (n, cmd = "node --import tsx --test") => { const p = priceFor(history, { kind: "unit", shape: `${cmd} ${names(n, "new")}` }); return [p.from, (p.base + p.slope) / GB]; };
    for (const [n, gb] of [[1, 1], [2, 2], [3, 2], [4, 3], [6, 3], [7, 6], [30, 6]]) for (const cmd of ["node --import tsx --test", "node scripts/test.mjs --files", "npm test -- --files"]) {
        const [from, price] = total(n, cmd);
        assert.equal(from, "files", `${cmd} ${n}`);
        assert.ok(Math.abs(price - gb) < 0.01, `${cmd} with ${n} file(s): ${price} GB`);
    }
    const few = priceFor([...history.slice(1)], { kind: "unit", shape: `node --test ${names(1, "new")}` });
    assert.equal(few.from, "class", "seven runs alike are not enough: every run of named files counts");
    const cut = priceFor(history, { kind: "unit", shape: "node --import …+8 #01760807", cls: "files", files: 1 });
    assert.ok(Math.abs(cut.base + cut.slope - GB) < 0.01 * GB, "the number the job recorded wins over a shape that lost its names");
    assert.equal(priceFor(history, { kind: "unit", shape: "node scripts/test.mjs" }).base > 5 * GB, true, "a whole suite keeps its price");
});

test("a footprint records how many files its run named, and the next run whose shape lost them is priced by that number", () => {
    // guards: scripts/test-slot.mjs readKind (job.files), the footprint line's files
    const dir = tmpDir(), deps = laptop(20 * GB, { cap: 1 }), tree = { clone: "/work/clone-a", head: "h", dirty: null };
    const cmd = (i, n) => ["node", "--import", `./${"long/".repeat(60)}${i}.mjs`, "--test", ...Array.from({ length: n }, (_, k) => `tests/r${i}x${k}.test.mjs`)];
    let i = 0;
    const run = (n, peak) => { const t = submit({ cmd: cmd(i++, n), mode: "attached", dir, deps, tree }).ticket; edit(dir, t, (j) => { j.grantedAt = new Date(Date.now() - 60_000).toISOString(); }); finish(t, 0, { dir, deps, peak }); };
    for (let k = 0; k < 8; k++) { run(1, GB); run(9, 6 * GB); }
    const lines = fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => l.files), Array.from({ length: 8 }, () => [1, 9]).flat());
    assert.deepEqual([...new Set(lines.map((l) => filesIn(l.shape)))], [null], "the shapes alone do not tell");
    const real = { memory: deps.memory, maxRuns: 3, resident: () => 0, startTime: deps.startTime };
    const sizing = (n) => { const t = submit({ cmd: cmd(i++, n), mode: "attached", dir, deps: real, tree }).ticket, { sizing: s } = look(t, { dir, deps: real }).job; cancel(t, { dir, deps: real }); return s; };
    for (const [n, gb] of [[1, 1], [9, 6]]) { const s = sizing(n); assert.equal(s.from, "files"); assert.ok(Math.abs(s.base + s.slope - gb * GB) < 0.01 * GB, `${n} file(s): ${(s.base + s.slope) / GB} GB`); }
});

test("a run recorded as a whole suite by `npm test -- core` counts for that genre, and a sample by file count keeps the fixed slope", () => {
    const asSuite = Array.from({ length: 3 }, () => ({ ...fp("unit", 2, 2 * GB, "npm test -- core"), class: "suite" }));
    assert.deepEqual([priceFor(asSuite, { kind: "unit", shape: "node scripts/test.mjs core" })].map((p) => [p.from, p.measured]), [["class", 3]]);
    const steep = Array.from({ length: 8 }, (_, i) => fp("unit", 1 + (i % 4), (1 + (i % 4)) * GB, `node --test tests/s${i}.test.mjs`));
    assert.deepEqual([priceFor(steep, { kind: "unit", shape: "node --test tests/new.test.mjs" })].map((p) => [p.from, p.slope]), [["files", SLOPE_DEFAULT]]);
});

test("filesIn counts the files a shape names, with those a long shape dropped", () => {
    for (const [shape, n] of [["node --test tests/a.test.mjs", 1], ["node --test tests/a.test.mjs tests/b.test.js tests/a.test.mjs", 2], ["node --test tests/a.test.mjs …+4 #0123abcd", 5], ["node scripts/test.mjs", null], [null, null]]) assert.equal(filesIn(shape), n, String(shape));
});

test("priceFor: a run naming test files gets the defaults, not the kind's suite-heavy history, until files-class history exists", () => {
    const suites = [...onLine("unit", 0.2 * GB, "node scripts/test.mjs", 4 * GB)];
    const files = (n, peak) => [...Array(n)].map((_, i) => fp("unit", 2, peak + i * 0.01 * GB, `node --import tsx --test tests/f${i}.test.mjs`));
    const ask = "node --import tsx --test tests/a.test.mjs tests/b.test.mjs";
    assert.ok(priceFor(suites, { kind: "unit" }).base > 3.5 * GB, "the kind alone is priced as a suite");
    const none = priceFor(suites, { kind: "unit", shape: ask });
    assert.deepEqual(none, { base: BASE_DEFAULT, slope: SLOPE_DEFAULT, measured: 0, from: "default" }, "no class history: the defaults, 1 GB + 0.4 GB a worker");
    assert.equal(priceFor([...suites, ...files(2, 0.5 * GB)], { kind: "unit", shape: ask }).from, "default", "two files-class lines are not enough");
    // Three distinct file sets (no shape repeats) are enough, and the suites do not leak in.
    const three = priceFor([...suites, ...files(3, 0.5 * GB)], { kind: "unit", shape: ask });
    assert.deepEqual([three.from, three.measured], ["class", 3]);
    assert.ok(three.base < GB, `priced from the three small runs, not the suites: ${three.base / GB} GB`);
    // The same shape three times wins over the class.
    const same = [...Array(3)].map(() => fp("unit", 2, 3 * GB, ask));
    assert.equal(priceFor([...files(5, 0.5 * GB), ...same], { kind: "unit", shape: ask }).from, "shape");
    // A footprint with a recorded class and no shape counts too; suites of another genre do not mix with this genre's.
    const rec = [...Array(3)].map(() => ({ ...fp("unit", 2, 0.6 * GB), class: "files" }));
    assert.equal(priceFor(rec, { kind: "unit", shape: ask }).from, "class");
    const core = [...Array(4)].map(() => fp("unit", 2, 2 * GB, "node scripts/test.mjs core"));
    assert.deepEqual([priceFor([...core, ...suites], { kind: "unit", shape: "node scripts/test.mjs core" }).from, priceFor(core, { kind: "unit", shape: "node scripts/test.mjs panel" }).from], ["shape", "kind"], "a suite genre with no history of its own falls back to the kind");
    assert.equal(priceFor([...suites, ...core], { kind: "unit", shape: "node scripts/test.mjs core --jobs 3" }).from, "class", "a flag makes a new shape but the same class");
});

test("shapeOf: the clone's path made relative, so the same command in two clones is one shape", () => {
    const a = shapeOf([process.execPath, "/Users/sb/git/window-ml-x/scripts/test.mjs", "core"], "/Users/sb/git/window-ml-x");
    const b = shapeOf([process.execPath, "/Users/sb/git/window-ml-queue/scripts/test.mjs", "core"], "/Users/sb/git/window-ml-queue");
    assert.equal(a, "node scripts/test.mjs core");
    assert.equal(a, b);
    assert.equal(shapeOf(["node", "--import", "tsx", "--test", "/c/tests/a b.test.mjs"], "/c"), 'node --import tsx --test "tests/a b.test.mjs"');
    assert.equal(shapeOf(["x", "/c"], "/c"), "x .", "the clone itself is a dot");
    assert.equal(shapeOf(["x", "/cc/y"], "/c"), "x /cc/y", "a sibling directory with the clone as a prefix is left alone");
});

test("shapeOf: a long command keeps whole arguments and names what it dropped, so two that differ at the end are two shapes", () => {
    // Review of #1953: a character cut made the 267- and 283-character commands below one shape, and cut through an argument.
    const head = ["node", "--import", "tsx", "--test", "--test-reporter=spec", "--test-reporter-destination=/dev/null", "--test-reporter=scripts/test-times-reporter.mjs", "--test-reporter-destination=/s/cdp.jsonl"];
    const a = shapeOf([...head, "tests/cdp-stream.test.mjs", "tests/exec-page-label.test.mjs", "tests/a.test.mjs"], "/c");
    const b = shapeOf([...head, "tests/cdp-stream.test.mjs", "tests/exec-page-label.test.mjs", "tests/a-much-longer-name.test.mjs", "tests/b.test.mjs"], "/c");
    for (const s of [a, b]) {
        assert.ok(s.length <= SHAPE_MAX, `${s.length} characters`);
        assert.match(s, / …\+\d+ #[0-9a-f]{8}$/);
        const kept = s.replace(/ …\+\d+ #[0-9a-f]{8}$/, "").split(" ");
        assert.deepEqual(kept, [...head, "tests/cdp-stream.test.mjs", "tests/exec-page-label.test.mjs"].slice(0, kept.length), "only whole arguments, in order");
    }
    assert.notEqual(a, b);
    assert.equal(shapeOf([...head, "tests/x.test.mjs"], "/c", Infinity), [...head, "tests/x.test.mjs"].join(" "), "uncapped, it is the whole command");
    assert.equal(shapeOf(["node", "scripts/test.mjs"], "/c"), "node scripts/test.mjs", "a short command is unchanged");
});

test("a job's class is read from its WHOLE command, so a long file run whose paths fell past the cap is still `files`", () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, "footprints.jsonl"), [...onLine("unit", 0.2 * GB, "node scripts/test.mjs", 4 * GB)].map((l) => JSON.stringify(l)).join("\n") + "\n");
    const flags = [...Array(3)].flatMap((_, i) => [`--test-reporter=scripts/reporter-number-${i}.mjs`, `--test-reporter-destination=/private/tmp/some/long/scratch/dir/out-${i}.jsonl`]);
    const cmd = ["node", "--import", "tsx", "--test", ...flags, "tests/a.test.mjs", "tests/b.test.mjs"];
    assert.equal(classOf(shapeOf(cmd, "/c")), null, "the capped shape has lost the test paths");
    const real = { memory: () => ({ available: 20 * GB, coming: 0, total: 24 * GB, cores: 10 }), maxRuns: 3, resident: () => 0, startTime: () => startTime(process.pid) };
    const t = submit({ cmd, mode: "attached", dir, deps: real, tree: { clone: "/c", head: "h", dirty: null } }).ticket;
    const job = look(t, { dir, deps: real }).job;
    assert.equal(job.class, "files");
    assert.equal(job.sizing.from, "default", "priced as a file run with no history, not from the suites");
});

// --- reading the run history: what was read is kept, and only what was added is read ---

test("the run history is read whole once, then only what was added; a cut, replaced or rewritten file is read again from its start", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slot-history-")), file = path.join(dir, "footprints.jsonl");
    const line = (n, pad = "") => `${JSON.stringify({ kind: "unit", n, pad })}\n`, ns = () => readFootprints(dir).map((f) => f.n);
    const real = fs.readSync;
    let read = 0;
    try {
        fs.readSync = (...a) => { const got = real(...a); read += got; return got; };
        syncBuiltinESMExports();
        assert.deepEqual(ns(), [], "no file: no history");
        // Longer than one chunk, with characters of several bytes, so lines and characters cross the chunk's edge.
        const many = Array.from({ length: 900 }, (_, i) => line(i, "\u00e9\u6f22".repeat(40)));
        fs.writeFileSync(file, many.join(""));
        const size = fs.statSync(file).size;
        assert.ok(size > 3 * 64 * 1024, "the fixture: more than three chunks");
        const first = readFootprints(dir);
        assert.deepEqual(first.map((f) => f.n), Array.from({ length: 900 }, (_, i) => i));
        assert.ok(first.every((f) => f.pad === "\u00e9\u6f22".repeat(40)), "no character is broken at a chunk's edge");
        read = 0;
        assert.equal(ns().length, 900);
        assert.equal(read, 0, "an unchanged file is not read again");
        fs.appendFileSync(file, `${line(900)}not json\n`);
        assert.equal(ns().at(-1), 900);
        assert.ok(read > 0 && read < 1000, `only the added lines are read, not the ${size} bytes before them (${read})`);
        const half = line(901);
        fs.appendFileSync(file, half.slice(0, 9));
        assert.equal(ns().at(-1), 900, "half a line is no record");
        fs.appendFileSync(file, half.slice(9));
        assert.deepEqual(ns().slice(-2), [900, 901], "and it is read whole once it is finished");
        fs.appendFileSync(file, line(902).trimEnd());
        assert.deepEqual(ns().slice(-2), [901, 902], "a last line with no newline counts");
        fs.appendFileSync(file, `\n${line(903)}`);
        assert.deepEqual(ns().slice(-3), [901, 902, 903], "and counts once");
        fs.writeFileSync(file, line(1) + line(2));
        assert.deepEqual(ns(), [1, 2], "a cut file");
        fs.writeFileSync(file, line(5) + line(6) + line(7));
        assert.deepEqual(ns(), [5, 6, 7], "a file rewritten in place, longer than before");
        fs.writeFileSync(`${file}.new`, line(5) + line(6) + line(7) + line(8));
        fs.renameSync(`${file}.new`, file);
        assert.deepEqual(ns(), [5, 6, 7, 8], "another file in its place");
        fs.writeFileSync(file, line(4) + line(3) + line(2) + line(1));
        fs.utimesSync(file, 1, 1);
        assert.deepEqual(ns(), [4, 3, 2, 1], "the same length with other lines");
        fs.rmSync(file);
        assert.deepEqual(ns(), [], "a removed file");
    } finally { fs.readSync = real; syncBuiltinESMExports(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// --- booking: the files and jobs a unit command names ---

const TEST_MJS_PATH = path.join(ROOT, "scripts", "test.mjs");
const testMjs = (...args) => [process.execPath, TEST_MJS_PATH, ...args];
const runOf = (cmd, opts = {}) => runShape(cmd, { cwd: ROOT, ...opts });

test("runShape: --files counts the distinct test files named, with or without the tests/ prefix and in any order", () => {
    assert.deepEqual(runOf(testMjs("--files", "tests/a.test.mjs")), { files: 1, jobs: null });
    assert.deepEqual(runOf(testMjs("--files", "tests/a.test.mjs", "a.test.mjs", "b.test.mjs")), { files: 2, jobs: null }, "tests/a.test.mjs and a.test.mjs are one file, as the runner dedupes them");
    assert.deepEqual(runOf(["node", "scripts/test.mjs", "--files", "tests/a.test.mjs", "tests/b.test.mjs"]), { files: 2, jobs: null }, "the relative runner path from the repo root");
});

test("runShape: --files counts a path the runner refuses as missing, and a -- before or between files keeps the count", () => {
    assert.deepEqual(runOf(testMjs("--files", "tests/zz-no-such.test.mjs")), { files: 1, jobs: null }, "named, so the job is booked for 1 worker; the runner exits before running it");
    assert.deepEqual(runOf(testMjs("--files", "--", "tests/a.test.mjs", "tests/b.test.mjs")), { files: 2, jobs: null });
    assert.deepEqual(runOf(testMjs("--", "--files", "tests/a.test.mjs")), { files: 1, jobs: null });
    assert.deepEqual(runOf(testMjs("--files", "tests/a.test.mjs", "--", "tests/b.test.mjs")), { files: 2, jobs: null });
});

test("runShape: --test-name-pattern beside files leaves the count at the file count", () => {
    assert.deepEqual(runOf(testMjs("--files", "tests/a.test.mjs", "tests/b.test.mjs", "--test-name-pattern=foo")), { files: 2, jobs: null });
    assert.deepEqual(runOf(testMjs("--files", "tests/a.test.mjs", "--test-name-pattern", "foo")), { files: 1, jobs: null });
    assert.deepEqual(runOf(["node", "--test", "--test-name-pattern", "foo", "tests/a.test.mjs"]), { files: 1, jobs: null });
    assert.deepEqual(runOf(["node", "--test", "tests/a.test.mjs", "--test-name-pattern=x"]), { files: null, jobs: null }, "an option after a file is an order the parser does not vouch for");
});

test("runShape: a genre expands through the GENRES table, no argument is all of tests/, and a bare number or unknown name is unknown", () => {
    assert.deepEqual(runOf(testMjs("runner")), { files: 6, jobs: null });
    assert.deepEqual(GENRES.runner.files, ["live-rows.test.mjs", "run-test-files.test.mjs", "test-cover.test.mjs", "test-index.test.mjs", "test-slot.test.mjs", "test-times.test.mjs"], "the runner genre holds the runner's six tests, not files another genre owns");
    assert.deepEqual(runOf(testMjs("live")), { files: 1, jobs: null });
    assert.deepEqual(runOf(testMjs("core", "live", "core")), { files: new Set([...GENRES.core.files, ...GENRES.live.files]).size, jobs: null }, "genres union their files; a repeated genre adds none");
    assert.deepEqual(runOf(testMjs()), { files: ALL.length, jobs: null });
    assert.deepEqual(runOf(testMjs("2")), { files: null, jobs: null });
    assert.deepEqual(runOf(testMjs("no-such-genre")), { files: null, jobs: null });
    assert.deepEqual(runOf(testMjs("core", "--test-timeout=5")), { files: null, jobs: null }, "an option the runner does not have is not placed");
});

test("runShape: --jobs N and --jobs=N is a ceiling, alone or beside --files; a value that is not a positive whole number is unknown", () => {
    for (const a of [["--jobs", "1"], ["--jobs=1"]]) assert.deepEqual(runOf(testMjs(...a, "core")), { files: GENRES.core.files.length, jobs: 1 }, a.join(" "));
    assert.deepEqual(runOf(testMjs("--jobs=4", "--files", "tests/a.test.mjs")), { files: 1, jobs: 4 }, "a ceiling above the file count keeps both figures");
    assert.deepEqual(runOf(testMjs("--files", "tests/a.test.mjs", "--jobs", "3")), { files: 1, jobs: 3 });
    assert.deepEqual(runOf(testMjs("--jobs", "2")), { files: ALL.length, jobs: 2 });
    for (const bad of ["0", "-1", "x", "1.5", ""]) assert.deepEqual(runOf(testMjs(`--jobs=${bad}`, "core")), { files: null, jobs: null }, `--jobs=${bad}`);
});

test("runShape: node --test counts its explicit test files, the coverage shape included, with --test-concurrency as its ceiling", () => {
    assert.deepEqual(runOf(["node", "--test", "tests/a.test.mjs"]), { files: 1, jobs: null });
    assert.deepEqual(runOf(["node", "--import", "tsx", "--test", "tests/a.test.mjs", "tests/b.test.mjs", "tests/c.test.js"]), { files: 3, jobs: null });
    const coverage = ["node", "--import", "tsx", "--import", "./tests/no-cdn-fetch.mjs", "--test", "--enable-source-maps", "--experimental-test-coverage", "--test-reporter=lcov", "--test-reporter-destination=coverage/lcov.info", "--test-reporter=spec", "--test-reporter-destination=stdout", "--test-concurrency=1", "tests/a.test.js", "tests/b.test.mjs"];
    assert.deepEqual(runOf(coverage), { files: 2, jobs: 1 });
    assert.deepEqual(runOf(["node", "--test", "--", "tests/a.test.mjs"]), { files: 1, jobs: null });
    assert.deepEqual(runOf(["node", "--import", "tsx", "--test", "--test-timeout=20000", "--test-concurrency", "2", "tests/a.test.mjs"]), { files: 1, jobs: 2 });
});

test("runShape: npm test unwraps to the runner, npm test -- passes its arguments, and other npm forms are unknown", () => {
    assert.deepEqual(runOf(["npm", "test"]), { files: ALL.length, jobs: null });
    assert.deepEqual(runOf(["npm", "test", "--", "--files", "tests/a.test.mjs", "tests/b.test.mjs"]), { files: 2, jobs: null });
    assert.deepEqual(runOf(["npm", "test", "--", "--jobs", "1", "--files", "tests/a.test.mjs"]), { files: 1, jobs: 1 });
    assert.deepEqual(runOf(["npm", "run", "test", "--", "--files", "tests/a.test.mjs"]), { files: 1, jobs: null });
    assert.deepEqual(runOf(["npm", "run", "test:core"]), { files: null, jobs: null });
    assert.deepEqual(runOf(["npm", "test"], { cwd: tmpDir() }), { files: null, jobs: null }, "npm test outside this repo's root is not this runner");
});

test("runShape: an unknown shape answers unknown: no files, a glob, a directory, a script, another kind, a runner in another clone", () => {
    assert.deepEqual(runOf(["node", "--test"]), { files: null, jobs: null });
    assert.deepEqual(runOf(["node", "--test", "tests/*.test.mjs"]), { files: null, jobs: null }, "an unexpanded glob");
    assert.deepEqual(runOf(["node", "--test", "tests"]), { files: null, jobs: null }, "a directory is expanded by node, not by this parser");
    assert.deepEqual(runOf(["node", "build.mjs"]), { files: null, jobs: null });
    assert.deepEqual(runOf([process.execPath, "-e", "0"]), { files: null, jobs: null });
    assert.deepEqual(runOf(["npx", "playwright", "test"], { kind: "e2e" }), { files: null, jobs: null });
    assert.deepEqual(runOf(["node", "--test", "tests/a.test.mjs"], { kind: "e2e" }), { files: null, jobs: null }, "another kind is never booked by files");
    assert.deepEqual(runOf(testMjs("core"), { kind: "batch" }), { files: null, jobs: null });
    assert.deepEqual(runOf([process.execPath, "/work/other-clone/scripts/test.mjs", "core"]), { files: null, jobs: null }, "a runner path outside this clone");
    assert.deepEqual(runOf(testMjs("--files")), { files: null, jobs: null }, "--files with nothing after it");
    assert.deepEqual(runOf(testMjs("--files", "not-a-test.txt")), { files: null, jobs: null });
    assert.deepEqual(runOf(testMjs("--files", "tests/a.test.mjs", "--test-timeout=5")), { files: null, jobs: null }, "an option the runner itself does not know is not passed on");
});

test("runShape: an extglob argument is unknown, not one file", () => {
    for (const p of ["@(t1|t2).test.mjs", "+(t1|t2).test.mjs", "!(t9).test.mjs"]) {
        assert.deepEqual(runOf(["node", "--test", p]), { files: null, jobs: null }, `node --test ${p}`);
        assert.deepEqual(runOf(testMjs("--files", p)), { files: null, jobs: null }, `--files ${p}`);
    }
});

test("a broken genres file leaves status and cancel working, and a runner shape books the kind cap", () => {
    // A copy of scripts/ in a temp repo whose test-genres.mjs lists live twice, so loading it throws.
    // realpath: Node resolves the entry script's import.meta.url through /private/var, and the CLI guard compares it
    // with argv[1], so an unresolved tmpdir path would make the copy print nothing.
    const base = fs.realpathSync(tmpDir()), scripts = path.join(base, "scripts");
    fs.mkdirSync(scripts, { recursive: true });
    for (const name of fs.readdirSync(path.join(ROOT, "scripts"))) {
        if (name === "test-slot.mjs" || name === "test-genres.mjs") continue;
        fs.symlinkSync(path.join(ROOT, "scripts", name), path.join(scripts, name));
    }
    fs.copyFileSync(SLOT, path.join(scripts, "test-slot.mjs"));
    fs.symlinkSync(path.join(ROOT, "tests"), path.join(base, "tests"));
    const src = fs.readFileSync(path.join(ROOT, "scripts", "test-genres.mjs"), "utf8"), anchor = "    live: {";
    assert.ok(src.includes(anchor), "the probe anchor exists in scripts/test-genres.mjs");
    fs.writeFileSync(path.join(scripts, "test-genres.mjs"), src.replace(anchor, '    live: { about: "duplicate probe", files: [] },\n' + anchor));
    const brokenSlot = path.join(scripts, "test-slot.mjs");
    // status and cancel run in a child process: neither may load the broken table.
    const dir = tmpDir(), started = startTime(process.pid);
    const running = holder(process.pid, started, { ticket: "20261219T000000-r00001", sizing: { base: 0, slope: GB } });
    const queued = { ticket: "20261219T000000-q00001", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "k1", clone: "/c", by: { pid: process.pid, started }, state: "queued", sv: SCRIPT_VERSION, submittedAt: new Date().toISOString() };
    writeQueue(dir, [running, queued]);
    const env = slotEnv(dir);
    const st = spawnSync(process.execPath, [brokenSlot, "status"], { cwd: base, env, encoding: "utf8" });
    assert.equal(st.status, 0, st.stderr);
    assert.ok(!/GENRES lists/.test(`${st.stdout}${st.stderr}`), "status never loaded the broken table");
    assert.match(st.stdout, new RegExp(queued.ticket));
    const c = spawnSync(process.execPath, [brokenSlot, "cancel", queued.ticket], { cwd: base, env, encoding: "utf8" });
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, new RegExp(`cancelled ${queued.ticket}`));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs.find((j) => j.ticket === queued.ticket).state, "cancelled");
    // submit in the broken copy: the genre run is unknown because the table throws, so it books the kind cap.
    const dir2 = tmpDir();
    const probe = `
        const m = await import(${JSON.stringify(pathToFileURL(brokenSlot).href)});
        const cmd = [process.execPath, "scripts/test.mjs", "core"];
        const shape = m.runShape(cmd, { cwd: ${JSON.stringify(base)} });
        const deps = { memory: () => ({ available: 40 * ${GB}, coming: 0, total: 48 * ${GB}, cores: 15 }), maxRuns: 1, resident: () => 0, joinBench: () => {} };
        const out = m.submit({ cmd, mode: "attached", cwd: ${JSON.stringify(base)}, dir: ${JSON.stringify(dir2)}, deps, tree: { clone: ${JSON.stringify(base)}, head: "h", dirty: null } });
        console.log(JSON.stringify({ shape, ticket: out.ticket ?? null, refused: out.refused ?? null }));
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { cwd: base, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.deepEqual(out.shape, { files: null, jobs: null }, "a genre run is unknown while the table cannot load");
    const job = JSON.parse(fs.readFileSync(path.join(dir2, "queue.json"), "utf8")).jobs.find((j) => j.ticket === out.ticket);
    assert.equal("files" in job, false);
    assert.equal("workerCap" in job, false);
    assert.equal(job.jobs, 8, "booked at the kind cap, not a file count");
});

test("test.mjs and test-slot.mjs read one GENRES table: every genre the runner lists matches the table and test-slot's count, enumerated", async () => {
    // A temp copy with a snapshot tests/ of symlinks: genre-claims.test.mjs writes probe rows into the real tests/
    // while another test file runs beside it, so both readings come from a directory no one is writing to.
    // The probe names are excluded from the snapshot; they are never part of the tree the table describes.
    const base = fs.realpathSync(tmpDir()), scripts = path.join(base, "scripts"), tests = path.join(base, "tests");
    fs.mkdirSync(scripts, { recursive: true });
    fs.mkdirSync(tests, { recursive: true });
    for (const name of fs.readdirSync(path.join(ROOT, "scripts"))) {
        if (name === "test-slot.mjs" || name === "test-genres.mjs" || name === "test.mjs") continue;
        fs.symlinkSync(path.join(ROOT, "scripts", name), path.join(scripts, name));
    }
    for (const name of ["test-slot.mjs", "test-genres.mjs", "test.mjs"]) fs.copyFileSync(path.join(ROOT, "scripts", name), path.join(scripts, name));
    fs.copyFileSync(path.join(ROOT, ".nvmrc"), path.join(base, ".nvmrc"));
    for (const name of fs.readdirSync(path.join(ROOT, "tests"))) {
        if (/zz-(?:genre|python)-probe\.test\.mjs$/.test(name)) continue;
        fs.symlinkSync(path.join(ROOT, "tests", name), path.join(tests, name));
    }
    const out = spawnSync(process.execPath, [path.join(scripts, "test.mjs"), "--list"], { cwd: base, encoding: "utf8" });
    assert.equal(out.status, 0, out.stderr);
    const listed = new Map();
    let name = null;
    for (const line of out.stdout.split("\n")) {
        const header = line.match(/^(\S+) — .* \((\d+) files\)$/);
        if (header) { name = header[1]; listed.set(name, new Set()); continue; }
        if (name && line.startsWith("  ")) for (const f of line.trim().split(/\s+/)) if (f) listed.get(name).add(f);
    }
    // Imported from the temp copy, and runShape called on it, so the table and the count both come from that copy.
    const slot = await import(pathToFileURL(path.join(scripts, "test-slot.mjs")).href);
    const table = createRequire(path.join(scripts, "test-slot.mjs"))("./test-genres.mjs");
    assert.deepEqual([...listed.keys()].sort(), Object.keys(table.GENRES).sort(), "the runner lists exactly the table's genres");
    for (const [g, files] of listed) {
        assert.deepEqual([...files].sort(), [...new Set(table.GENRES[g].files)].sort(), `${g}: the runner's --list expansion equals the table's`);
        assert.deepEqual(slot.runShape([process.execPath, path.join(scripts, "test.mjs"), g], { cwd: base }), { files: files.size, jobs: null }, `${g}: test-slot counts that same expansion`);
    }
    assert.equal(slot.runShape([process.execPath, path.join(scripts, "test.mjs")], { cwd: base }).files, table.ALL.length, "no argument is ALL");
    // The real tree's table is the copy's, apart from the excluded probes.
    assert.deepEqual(Object.keys(table.GENRES).sort(), Object.keys(GENRES).sort());
});

test("the worker cap follows the reading's cores, not the machine the queue runs on", () => {
    // Review of #1953: the grant took its cap from os.cpus(), so a 15-core reading got 2 workers on a 4-vCPU runner.
    for (const cores of [1, 2, 3, 4, 8, 10, 15, 32]) {
        const dir = tmpDir();
        const deps = { memory: () => ({ available: 40 * GB, coming: 0, total: 48 * GB, cores }), maxRuns: 3, resident: () => 0, startTime: () => startTime(process.pid) };
        const t = submit({ cmd: ["scripts/test.mjs"], mode: "attached", dir, deps, tree: { clone: "/c", head: "h", dirty: null } }).ticket;
        assert.equal(look(t, { dir, deps }).job.jobs, Math.min(8, Math.max(1, cores - 2)), `${cores} cores`);
        assert.equal(capFor("e2e", cores), Math.max(1, Math.floor(cores / 2)));
    }
});

test("a footprint records the shape of its command, and the next grant is priced from that shape", () => {
    const dir = tmpDir(), deps = laptop(20 * GB, { cap: 2 });
    const backdate = (t) => edit(dir, t, (j) => { j.grantedAt = new Date(Date.now() - 60_000).toISOString(); });
    const run = (cmd, peak) => { const t = submit({ cmd, mode: "attached", dir, deps, tree: { clone: "/work/clone-a", head: "h", dirty: null } }).ticket; backdate(t); finish(t, 0, { dir, deps, peak }); return t; };
    const t = run(["/work/clone-a/scripts/test.mjs", "core"], 3 * GB);
    const line = JSON.parse(fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim());
    assert.equal(line.shape, "scripts/test.mjs core");
    assert.equal(line.class, "suite:core", "the class is recorded too");
    assert.equal(line.ticket, t);
    assert.equal(line.perWorker, 1.5 * GB, "the old field is still written");
    run(["/work/clone-a/scripts/test.mjs", "core"], 3 * GB);
    run(["/work/clone-a/scripts/test.mjs", "core"], 3 * GB);
    run(["/work/clone-a/scripts/other.mjs"], 0.5 * GB);
    // Measured, not injected: the real sizing path reads the file. Another clone's same command is the same shape.
    const real = { memory: deps.memory, maxRuns: 3, resident: () => 0, startTime: deps.startTime };
    const a = submit({ cmd: ["/work/clone-b/scripts/test.mjs", "core"], mode: "attached", dir, deps: real, tree: { clone: "/work/clone-b", head: "h", dirty: null } }).ticket;
    const j = look(a, { dir, deps: real }).job;
    assert.deepEqual([j.shape, j.sizing.from, j.sizing.measured], ["scripts/test.mjs core", "shape", 3]);
    assert.deepEqual([j.sizing.slope, j.sizing.base], [0.4 * GB, 3 * GB - 0.8 * GB], "three 2-worker runs at 3 GB: the default slope, the rest is base");
});

test("the upgrade: a running job with only sizing.perWorker still counts its plan, and a footprints file with no shape prices at kind level", () => {
    // The record an older copy wrote: perWorker, no base, slope or from.
    const dir = tmpDir(), deps = { ...laptop(20 * GB), resident: () => 0 };
    const oldJob = holder(process.pid, startTime(process.pid), { jobs: 6, sizing: { available: 20 * GB, coming: 0, total: 24 * GB, perWorker: 1.5 * GB, runs: 1, workers: 6 } });
    writeQueue(dir, [oldJob]);
    assert.deepEqual(priceOfSizing(oldJob.sizing), { base: 0, slope: 1.5 * GB });
    assert.equal(promisedBy([oldJob], () => 0), 9 * GB, "6 workers at 1.5 GB each, as it was granted");
    assert.deepEqual(priceOfSizing({}), { base: GB, slope: 0.4 * GB });
    assert.deepEqual(priceOfSizing({ base: 2 * GB, slope: 0.3 * GB }), { base: 2 * GB, slope: 0.3 * GB });
    assert.match(grantLine({ jobs: 6, sizing: oldJob.sizing }), /^test-slot: 6 workers \(~9\.0 GB for the run: 1\.5 GB a worker; 20\.0 GB available, 6\.0 GB reserved\)$/);
    // The next job is admitted against that plan: 20 GB - 6 reserved - 9 planned = 5 GB of room.
    const b = submit({ cmd: ["b"], mode: "attached", dir, deps, tree: tree() });
    assert.equal(look(b.ticket, { dir, deps }).job.jobs, 5, "5 GB of room at 1 GB a worker");
    // A footprints file written before shapes: no shape field anywhere, 12 lines. It prices the kind and every shape alike.
    const old = tmpDir();
    fs.writeFileSync(path.join(old, "footprints.jsonl"), onLine("unit", 0.3 * GB).map((l) => JSON.stringify({ at: "2026-11-10T00:00:00Z", runs: 1, durationMs: 60_000, ticket: "t", ...l })).join("\n") + "\n");
    const got = priceIn("unit", "scripts/test.mjs", old);
    assert.deepEqual([got.from, got.measured], ["kind", 8]);
    assert.ok(Math.abs(got.slope - 0.3 * GB) < 1 && Math.abs(got.base - GB) < 1);
});

test("the grant line names the run's price, where it came from and the reading", () => {
    const sizing = { available: 18.2 * GB, coming: 0, total: 24 * GB, base: 1.6 * GB, slope: 0.2 * GB, from: "shape", measured: 12, runs: 1, workers: 5 };
    assert.equal(grantLine({ jobs: 5, sizing }), "test-slot: 5 workers (~2.6 GB for the run: 1.6 GB + 205 MB a worker, from 12 runs of this command; 18.2 GB available, 6.0 GB reserved)");
    assert.match(grantLine({ jobs: 1, sizing: { ...sizing, from: "kind", measured: 1, coming: 2 * GB, runs: 2, workers: 7 } }), /^test-slot: 1 worker \(~1\.8 GB for the run: 1\.6 GB \+ 205 MB a worker, from 1 run of this kind; 18\.2 GB available, 2\.0 GB of it promised to bench browsers and other test runs starting up, 6\.0 GB reserved; run 2 at once, 7 workers between them\)$/);
    assert.match(grantLine({ jobs: 2, sizing: { ...sizing, from: "class", measured: 3 } }), /, from 3 runs of commands like this one;/);
    assert.match(grantLine({ jobs: 2, sizing: { ...sizing, from: "default", measured: 0 } }), /, unmeasured: the defaults;/);
});

test("a run the alone rule started below its kind's floor says so on the grant line, with the figures", () => {
    // 7 GB free, 6 reserved: 1 GB of room, so one worker fits and the unit floor of two does not.
    const dir = tmpDir(), deps = { ...laptop(7 * GB), resident: () => 0 };
    const b = submit({ cmd: ["npm test"], mode: "attached", dir, deps, tree: tree() });
    const job = look(b.ticket, { dir, deps }).job;
    assert.equal(job.jobs, 1, "the alone rule starts it on one worker although its floor is two");
    assert.deepEqual([job.sizing.alone, job.sizing.floor, job.sizing.room], [true, 2, GB]);
    assert.match(grantLine(job), /; started alone below its kind's 2-worker floor: 1\.0 GB above the reserve, 2 workers take ~2\.0 GB; with nothing running it starts anyway\)$/);
    // An e2e run's floor is one worker: alone on one, it is not below the floor and the line says nothing extra.
    const e2eDir = tmpDir();
    const e = submit({ cmd: ["npx playwright test"], kind: "e2e", mode: "attached", dir: e2eDir, deps, tree: tree() });
    const e2e = look(e.ticket, { dir: e2eDir, deps }).job;
    assert.equal(e2e.jobs, 1);
    assert.doesNotMatch(grantLine(e2e), /started alone/);
});

// --- booking: a grant no wider than the files and worker ceiling the command names ---

const bookDeps = (available = 20 * GB) => ({ ...laptop(available), resident: () => 0, joinBench: () => {} });

test("booking: a one-file unit job is granted 1 worker alone and beside another run (floor 1); a two-file job beside it still needs 2", () => {
    const alone = { ...laptop(20 * GB), resident: () => 0 }, dir0 = tmpDir();
    const t1 = submit({ cmd: testMjs("--files", "tests/a.test.mjs"), mode: "attached", dir: dir0, deps: alone, tree: tree() });
    const j1 = look(t1.ticket, { dir: dir0, deps: alone }).job;
    assert.deepEqual([j1.files, j1.workerCap, j1.jobs], [1, 1, 1], "alone, a one-file job is booked for its one file, not the kind's 8");
    assert.match(grantLine(j1), /^test-slot: 1 worker \(~1\.0 GB for the run: 1\.0 GB a worker/);
    assert.equal(ledger().find((e) => e.ticket === t1.ticket)?.planned, priceAt(priceOfSizing(j1.sizing), 1), "the ledger's planned figure is the granted 1 worker's");
    assert.equal(ledger().find((e) => e.ticket === t1.ticket)?.planned, GB);
    finish(t1.ticket, 0, { dir: dir0, deps: alone });

    // 11 GB free, 6 reserved: 5 GB of room. The holder takes 4, leaving 1 GB: enough for a one-file job's floor of 1,
    // not for a two-file job's floor of 2.
    const dir = tmpDir(), deps = bookDeps(11 * GB);
    const holderJob = submit({ kind: "batch", workers: 4, cmd: ["four"], mode: "attached", dir, deps, tree: tree() });
    assert.equal(look(holderJob.ticket, { dir, deps }).job.jobs, 4, "the holder runs on 4 workers");
    const one = submit({ cmd: testMjs("--files", "tests/a.test.mjs"), mode: "attached", dir, deps, tree: tree() });
    const oneJob = look(one.ticket, { dir, deps }).job;
    assert.deepEqual([oneJob.state, oneJob.jobs], ["running", 1], "1 GB of room starts a one-file job beside another run");
    assert.doesNotMatch(grantLine(oneJob), /started alone/);
    const two = submit({ cmd: testMjs("--files", "tests/a.test.mjs", "tests/b.test.mjs"), mode: "attached", dir, deps, tree: tree() });
    const twoJob = look(two.ticket, { dir, deps }).job;
    assert.deepEqual([twoJob.state, twoJob.jobs, twoJob.workerCap], ["queued", undefined, 2], "a two-file job waits for its 2-worker floor");
});

test("booking: a one-worker unit booking is never below what a node:test tree measures (the shape floor)", () => {
    // The shape's flat history at 7-8 workers: slope clamps to SLOPE_MIN (0.1 GB) and base is 0, which priced a
    // one-worker booking at 102 MB against a 408 MB tree.
    const dir = tmpDir(), shape = "node scripts/test.mjs --files tests/test-slot.test.mjs";
    const line = (jobs) => JSON.stringify({ at: "2026-12-19T10:00:00Z", kind: "unit", jobs, peakRss: 428048384, durationMs: 25_000, exit: 0, shape, class: "suite:tests/test-slot.test.mjs", ticket: "t", runs: 1 });
    fs.writeFileSync(path.join(dir, "footprints.jsonl"), Array.from({ length: 10 }, (_, i) => line(i % 2 ? 7 : 8)).join("\n") + "\n");
    const deps = { memory: () => ({ available: 20 * GB, coming: 0, total: 24 * GB, cores: 15 }), maxRuns: MAX_RUNS, resident: () => 0, startTime: () => startTime(process.pid) };
    const t = submit({ cmd: testMjs("--files", "tests/test-slot.test.mjs"), mode: "attached", dir, deps, tree: { clone: ROOT, head: "h", dirty: null } }).ticket;
    const job = look(t, { dir, deps }).job;
    assert.deepEqual([job.sizing.from, job.sizing.slope, job.jobs], ["shape", SLOPE_MIN, 1], "the flat sample's slope is clamped to SLOPE_MIN and the job books 1 worker");
    assert.equal(job.sizing.base, UNIT_ONE_WORKER_MIN - SLOPE_MIN, "base is raised so base + slope reaches the tree floor");
    assert.equal(priceAt(priceOfSizing(job.sizing), job.jobs), UNIT_ONE_WORKER_MIN, "the one-worker booking is the floor, not 0.1 GB");
    assert.ok(priceAt(priceOfSizing(job.sizing), job.jobs) >= 0.5 * GB, "never below 0.5 GB, the measured node:test tree floor");
    assert.match(grantLine(job), /~512 MB for the run: 410 MB \+ 102 MB a worker/);
    assert.equal(ledger().find((e) => e.ticket === t)?.planned, UNIT_ONE_WORKER_MIN, "the ledger's planned figure is the floored booking");
    finish(t, 0, { dir, deps });
});

test("booking: a three-file job is granted 3 workers, not the kind's 8; its grant line and the ledger's planned figure use the 3", () => {
    const dir = tmpDir(), deps = { ...laptop(20 * GB), resident: () => 0 };
    const t = submit({ cmd: testMjs("--files", "tests/a.test.mjs", "tests/b.test.mjs", "tests/c.test.mjs"), mode: "attached", dir, deps, tree: tree() });
    const job = look(t.ticket, { dir, deps }).job;
    assert.deepEqual([job.files, job.workerCap, job.jobs], [3, 3, 3]);
    assert.match(grantLine(job), /^test-slot: 3 workers \(~3\.0 GB for the run: 1\.0 GB a worker/);
    assert.equal(ledger().find((e) => e.ticket === t.ticket)?.planned, priceAt(priceOfSizing(job.sizing), 3));
    assert.equal(ledger().find((e) => e.ticket === t.ticket)?.planned, 3 * GB);
    finish(t.ticket, 0, { dir, deps });
});

test("booking: genre runs, no argument, node --test and npm test -- --files are each booked for their file count (or kind cap)", () => {
    const coverage = ["node", "--import", "tsx", "--import", "./tests/no-cdn-fetch.mjs", "--test", "--enable-source-maps", "--experimental-test-coverage", "--test-reporter=lcov", "--test-reporter-destination=coverage/lcov.info", "--test-reporter=spec", "--test-reporter-destination=stdout", "--test-concurrency=1", "tests/a.test.js", "tests/b.test.mjs"];
    const cases = [
        [testMjs("runner"), [6, 6, 6]],
        [testMjs("live"), [1, 1, 1]],
        [testMjs(), [ALL.length, 8, 8]],
        [["node", "--import", "tsx", "--test", "tests/a.test.mjs"], [1, 1, 1]],
        [["node", "--import", "tsx", "--test", "tests/a.test.mjs", "tests/b.test.mjs", "tests/c.test.mjs"], [3, 3, 3]],
        [coverage, [2, 1, 1]],
        [["npm", "test", "--", "--files", "tests/a.test.mjs", "tests/b.test.mjs"], [2, 2, 2]],
        [["npm", "test"], [ALL.length, 8, 8]],
    ];
    for (const [cmd, want] of cases) {
        const dir = tmpDir(), deps = bookDeps();
        const job = look(submit({ cmd, mode: "attached", dir, deps, tree: tree() }).ticket, { dir, deps }).job;
        assert.deepEqual([job.files, job.workerCap, job.jobs], want, cmd.join(" "));
    }
    // A detached job is booked the same at submit: the record itself carries the files and effective cap.
    const dir = tmpDir();
    submit({ cmd: testMjs("--files", "tests/a.test.mjs"), mode: "detached", dir, deps: bookDeps(), tree: tree(), env: {} });
    const rec = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs[0];
    assert.deepEqual([rec.mode, rec.files, rec.workerCap], ["detached", 1, 1]);
});

test("booking: --jobs and --test-concurrency are ceilings below the file count, above it and above the kind's cap", () => {
    const cases = [
        [testMjs("--jobs", "1", "--files", "tests/a.test.mjs", "tests/b.test.mjs"), [2, 1, 1]],
        [testMjs("--jobs=2", "--files", "tests/a.test.mjs"), [1, 1, 1]],
        [testMjs("--jobs=4", "--files", "tests/a.test.mjs", "tests/b.test.mjs", "tests/c.test.mjs"), [3, 3, 3]],
        [testMjs("--jobs=1", "core"), [GENRES.core.files.length, 1, 1]],
        [testMjs("--jobs=12", "core"), [GENRES.core.files.length, 8, 8]],
        [["node", "--test", "--test-concurrency=2", "tests/a.test.mjs", "tests/b.test.mjs", "tests/c.test.mjs"], [3, 2, 2]],
        [["node", "--test", "--test-concurrency", "6", "tests/a.test.mjs", "tests/b.test.mjs"], [2, 2, 2]],
    ];
    for (const [cmd, want] of cases) {
        const dir = tmpDir(), deps = bookDeps();
        const job = look(submit({ cmd, mode: "attached", dir, deps, tree: tree() }).ticket, { dir, deps }).job;
        assert.deepEqual([job.files, job.workerCap, job.jobs], want, cmd.join(" "));
    }
    // The kind's cap from the READING still holds below the command's own ceiling: --jobs=5 on 4 cores (cap 2).
    const dir = tmpDir(), four = { memory: () => ({ available: 40 * GB, coming: 0, total: 48 * GB, cores: 4 }), maxRuns: MAX_RUNS, resident: () => 0, joinBench: () => {}, startTime: () => startTime(process.pid) };
    const job = look(submit({ cmd: testMjs("--jobs=5", "core"), mode: "attached", dir, deps: four, tree: tree() }).ticket, { dir, deps: four }).job;
    assert.deepEqual([job.workerCap, job.jobs], [2, 2], "booked 2 by the 4-core reading, below its --jobs=5 ceiling");
});

test("booking: an unknown shape records neither files nor workerCap and keeps today's cap and floor; admit takes a floor", () => {
    const cases = [
        [["node", "--test"], "unit", 8],
        [["node", "build.mjs"], "unit", 8],
        [["scripts/test.mjs"], "unit", 8],
        [["node", "--test", "tests/*.test.mjs"], "unit", 8],
        [["x"], "batch", 1],
        [["npx", "playwright", "test"], "e2e", 7],
    ];
    for (const [cmd, kind, want] of cases) {
        const dir = tmpDir(), deps = bookDeps();
        const t = submit({ cmd, kind, ...(kind === "batch" ? { workers: 1 } : {}), mode: "attached", dir, deps, tree: tree() });
        const job = look(t.ticket, { dir, deps }).job;
        assert.equal("files" in job, false, `${kind} ${cmd.join(" ")} has no files`);
        assert.equal("workerCap" in job, false, `${kind} ${cmd.join(" ")} has no workerCap`);
        assert.equal(job.jobs, want, `${kind} ${cmd.join(" ")} keeps the kind's cap`);
    }
    const args = { kind: "unit", running: 1, workers: 4, room: GB, price: { base: 0, slope: GB }, cap: 1, maxWorkers: 13 };
    assert.equal(admit({ ...args, floor: 1 }).jobs, 1, "floor 1 starts beside another run on 1 GB");
    assert.equal(admit(args).jobs, 0, "with no floor the kind's minimum of 2 still applies");
});

test("upgrade: a version-1 record with no files or workerCap, running or queued, is read by version 2 as it was booked", () => {
    const deps = bookDeps(13 * GB); // 13 GB free, 6 reserved: 7 GB above the reserve
    const dir = tmpDir(), started = startTime(process.pid);
    const by = { pid: process.pid, started, startedKey: startKey(started), startedUtcKey: startKey(started) };
    const cmd = testMjs("--files", "tests/a.test.mjs");
    // A running record written by version 1: perWorker only, no files or workerCap, jobs 4.
    const running = { ...holder(process.pid, started, { ticket: "20261219T000000-v10000", jobs: 4, sizing: { available: 20 * GB, coming: 0, total: 24 * GB, perWorker: GB, runs: 1, workers: 4 } }), sv: 1 };
    delete running.workerCap; delete running.files;
    // A queued record written by version 1 whose command version 2 would parse as a ONE-file run.
    const queued = { ticket: "20261219T000000-v10001", mode: "attached", kind: "unit", cmd, shape: shapeOf(cmd, "/c"), class: "files", cwd: ROOT, key: "k1", clone: "/c", head: "h", dirty: null, by, state: "queued", sv: 1, submittedAt: "2026-12-19T00:00:00.000Z" };
    assert.equal("workerCap" in queued, false, "the v1 record carries no file count or effective cap");
    writeQueue(dir, [running, queued]);
    const q = look(queued.ticket, { dir, deps });
    assert.equal(q.job.jobs, 3, "7 GB above the reserve, less the running v1 record's 4 GB plan: 3 workers by the kind's cap and floor, not the 1 file its command names (version 2 does not re-read old records)");
    assert.equal("workerCap" in q.job, false, "reading the v1 record writes no workerCap into it");
    assert.equal(q.job.sizing.from ?? null, null, "its price came from the kind's default, not a shape");
    const kept = q.state.jobs.find((j) => j.ticket === running.ticket);
    assert.deepEqual([kept.state, kept.jobs, "workerCap" in kept], ["running", 4, false], "the running v1 record is untouched and still counted");
});

// --- admission: a few runs at once under the budget ---

/** This laptop's shape: 24 GB, 15 cores (13 workers between runs), `available` free; a fixed per-worker figure. */
const laptop = (available, { perWorker = GB, price = null, cap = 8, e2e = {} } = {}) => ({
    memory: () => ({ available, coming: 0, total: 24 * GB, cores: 15 }),
    kind: (k) => (k === "e2e" ? { perWorker, price, cap: 7, ...e2e } : k === "batch" ? { perWorker, price, cap: 1 } : { perWorker, price, cap }),
    maxRuns: MAX_RUNS, resident: () => 0, startTime: () => startTime(process.pid),
});
const states = (dir, tickets, deps) => tickets.map((t) => look(t, { dir, deps }).job.state);

test("admit: the rule written out, enumerated over runs, workers, room and kind", () => {
    const maxWorkers = 13;
    for (const kind of ["unit", "e2e"]) {
        for (const running of [0, 1, 2, 3, 4]) {
            for (const workers of [0, 5, 11, 12, 13]) {
                for (const room of [-2 * GB, 0, 0.9 * GB, 1.5 * GB, 2 * GB, 6.5 * GB, 30 * GB]) {
                    const price = { base: 0, slope: GB }, cap = 8, min = kind === "e2e" ? 1 : 2, left = maxWorkers - workers, fit = Math.floor(room / GB);
                    const want = running === 0 ? Math.max(1, Math.min(cap, left, fit))
                        : running >= 3 || left < min || fit < min ? 0 : Math.min(cap, left, fit);
                    const got = admit({ kind, running, workers, room, price, cap, maxWorkers });
                    assert.equal(got.jobs, want, `${kind}, ${running} running with ${workers} workers, ${room / GB} GB room`);
                    assert.equal(!!got.why, want === 0);
                }
            }
        }
    }
    assert.deepEqual([minWorkersFor("unit"), minWorkersFor("e2e"), maxWorkersFor(15), maxWorkersFor(2), MAX_RUNS], [2, 1, 13, 1, 3]);
    assert.equal(admit({ kind: "unit", running: 0, workers: 0, room: -5 * GB, price: { base: 0, slope: GB }, cap: 8, maxWorkers: 13 }).jobs, 1, "alone, a run always starts");
    // A declared count (`want`, a batch job's workers): all of it or none, and alone too it must fit both caps.
    for (const running of [0, 1, 2]) for (const workers of [0, 7, 8, 13]) for (const room of [-GB, 5 * GB, 6 * GB, 20 * GB]) {
        const got = admit({ kind: "batch", running, workers, room, price: { base: 0, slope: GB }, cap: 1, maxWorkers: 13, want: 6 }).jobs;
        assert.equal(got, 13 - workers >= 6 && room >= 6 * GB ? 6 : 0, `want 6: ${running} running with ${workers} workers, ${room / GB} GB`);
    }
    assert.equal(admit({ kind: "batch", running: 0, workers: 0, room: 20 * GB, price: { base: 0, slope: GB }, cap: 1, maxWorkers: 2, want: 6 }).jobs, 0, "alone on a 4-core machine: 6 of 2 workers is refused");
    assert.equal(admit({ kind: "unit", running: 1, workers: 0, room: 4 * GB, price: { base: 0, slope: GB }, cap: 8, maxWorkers: 13, want: 3 }).jobs, 3, "`want` replaces the kind's minimum and cap");
});

// --- admission at base + slope × workers ---

test("admit: the most workers is the largest w with base + slope × w within the room; the base alone buys none", () => {
    const price = { base: 1.5 * GB, slope: 0.5 * GB }, args = { kind: "unit", running: 1, workers: 2, price, cap: 8, maxWorkers: 13 };
    // 4 GB of room: 1.5 + 0.5 w <= 4 gives w = 5. Written out over a range of rooms.
    for (const room of [0, GB, 1.5 * GB, 2.4 * GB, 2.5 * GB, 3 * GB, 3.9 * GB, 4 * GB, 4.4 * GB, 5.5 * GB, 30 * GB]) {
        const fit = room < 1.5 * GB ? 0 : Math.floor((room - 1.5 * GB) / (0.5 * GB));
        const got = admit({ ...args, room });
        assert.equal(got.jobs, fit < 2 ? 0 : Math.min(8, 11, fit), `${room / GB} GB of room`);
        if (fit < 2) assert.equal(got.why, `memory: ${room >= GB ? (room / GB).toFixed(1) + " GB" : Math.round(room / 1024 ** 2) + " MB"} above the reserve, 2 workers take ~2.5 GB`);
    }
    assert.equal(fitIn(price, 4 * GB), 5, "fits exactly at the boundary");
    assert.equal(fitIn(price, 4 * GB - 1), 4, "one byte short loses a worker");
    assert.equal(fitIn(price, GB), 0);
    // Alone, the head always starts, on one worker if that is all.
    assert.equal(admit({ ...args, running: 0, workers: 0, room: GB }).jobs, 1);
    assert.equal(admit({ ...args, running: 0, workers: 0, room: 30 * GB, cap: 4 }).jobs, 4, "the cap holds");
    // `want` is all or nothing at the price: 6 workers take 4.5 GB.
    const w = (room) => admit({ ...args, kind: "batch", want: 6, cap: 1, room }).jobs;
    assert.deepEqual([w(4.4 * GB), w(4.5 * GB), w(20 * GB)], [0, 6, 6]);
    // A bigger base moves the whole line: the same slope, 2 GB more base, 4 fewer workers at the same room.
    assert.equal(admit({ ...args, room: 5 * GB }).jobs - admit({ ...args, price: { base: 3.5 * GB, slope: 0.5 * GB }, room: 5 * GB }).jobs, 4);
});

test("three runs start together under the budget; a fourth waits on the cap and starts when one ends", () => {
    const dir = tmpDir(), deps = laptop(20 * GB, { cap: 4 });
    const t = ["a", "b", "c", "d"].map((c) => submit({ cmd: [c], mode: "attached", dir, deps, tree: tree() }).ticket);
    assert.deepEqual(states(dir, t, deps), ["running", "running", "running", "queued"]);
    const q = look(t[3], { dir, deps });
    assert.deepEqual(q.running.map((j) => j.jobs), [4, 4, 4], "20 GB less the 6 GB reserve is room for 14 workers; each takes its cap");
    assert.equal(q.why, "3 runs at once already (at most 3)");
    assert.match(waitingLine(q), /^test-slot: waiting for pid \d+ .* and pid \d+ .* and pid \d+ .*\(3 runs at once already \(at most 3\)\); 0 ahead of you$/);
    assert.deepEqual(q.running.map((j) => [j.sizing.runs, j.sizing.workers]), [[1, 4], [2, 8], [3, 12]]);
    finish(t[0], 0, { dir, deps });
    assert.deepEqual(states(dir, t, deps), ["done", "running", "running", "running"]);
    assert.equal(look(t[3], { dir, deps }).job.jobs, 4, "14 GB of room less the two running runs' 8 GB: 6 workers, 5 of 13 left, a cap of 4");
});

test("the worker cap: runs together never have more than cores − 2 workers", () => {
    const dir = tmpDir(), deps = laptop(23 * GB, { perWorker: 0.1 * GB });
    const t = ["a", "b", "c"].map((c) => submit({ cmd: [c], mode: "attached", dir, deps, tree: tree() }).ticket);
    const q = look(t[2], { dir, deps });
    assert.deepEqual([...q.running.map((j) => j.jobs), q.job.state], [8, 5, "queued"]);
    assert.equal(q.why, "the running runs have 13 of 13 workers");
});

test("one pass counts the workers it has just granted: three queued jobs, one look, 8 and 5 of 13", () => {
    const dir = tmpDir(), one = { ...laptop(40 * GB), maxRuns: 1 };
    const t = ["a", "b", "c", "d"].map((c) => submit({ cmd: [c], mode: "attached", dir, deps: one, tree: tree() }).ticket);
    assert.deepEqual(states(dir, t, one), ["running", "queued", "queued", "queued"]);
    const deps = laptop(40 * GB);
    finish(t[0], 0, { dir, deps });
    const q = look(t[3], { dir, deps });
    assert.deepEqual([...q.running.map((j) => j.jobs), q.job.state], [8, 5, "queued"], "the second start sees the first one's 8 workers");
    assert.equal(q.why, "the running runs have 13 of 13 workers");
});

test("the budget full: a second run waits for memory; alone, a run starts on what there is", () => {
    const dir = tmpDir(), deps = laptop(9 * GB);
    const [a, b] = ["a", "b"].map((c) => submit({ cmd: [c], mode: "attached", dir, deps, tree: tree() }).ticket);
    assert.deepEqual(states(dir, [a, b], deps), ["running", "queued"]);
    assert.equal(look(a, { dir, deps }).job.jobs, 3, "9 GB less the 6 GB reserve: 3 workers");
    assert.match(look(b, { dir, deps }).why, /^memory: 0 MB above the reserve, 2 workers take ~2\.0 GB$/);
    const tight = laptop(2 * GB);
    finish(a, 0, { dir, deps: tight });
    assert.deepEqual([look(b, { dir, deps: tight }).job.state, look(b, { dir, deps: tight }).job.jobs], ["running", 1], "below the reserve, the head still starts on one worker");
});

test("what a running run planned counts until its workers hold it, and no further", () => {
    const run = (jobs, perWorker, pid) => ({ jobs, sizing: { base: 0, slope: perWorker }, pid });
    assert.equal(promisedBy([run(4, GB, 1), run(2, GB, 2)], (j) => (j.pid === 1 ? 3 * GB : 5 * GB)), GB, "1 GB still to come; the second run holds more than it planned");
    // The plan is the price at the run's workers: base + slope × workers.
    assert.equal(promisedBy([{ jobs: 4, sizing: { base: 1.5 * GB, slope: 0.5 * GB }, pid: 1 }], () => GB), 2.5 * GB, "3.5 GB planned, 1 GB held");
    // A run that planned 6 GB and holds none of it yet leaves 8 GB of room; holding all of it, it leaves 8 GB too,
    // since free memory has then dropped by what it holds.
    const dir = tmpDir(), deps = { ...laptop(20 * GB), resident: () => 0 };
    writeQueue(dir, [holder(process.pid, startTime(process.pid), { jobs: 6, sizing: { base: 0, slope: GB } })]);
    const b = submit({ cmd: ["b"], mode: "attached", dir, deps, tree: tree() });
    assert.equal(look(b.ticket, { dir, deps }).job.jobs, 7, "13 − 6 workers left; 8 GB of room");
    assert.equal(look(b.ticket, { dir, deps }).job.sizing.coming, 6 * GB);
});

test("FIFO among the admissible: a small e2e probe passes a waiting suite only while the suite cannot start", () => {
    const dir = tmpDir(), deps = laptop(13 * GB);
    const a = submit({ cmd: ["a"], mode: "attached", dir, deps, tree: tree() }).ticket;
    assert.equal(look(a, { dir, deps }).job.jobs, 7, "13 GB less the reserve: 7 workers, and nothing else fits a suite's 2");
    const suite = submit({ cmd: ["suite"], mode: "attached", dir, deps, tree: tree() }).ticket;
    const later = submit({ cmd: ["later"], mode: "attached", dir, deps, tree: tree() }).ticket;
    assert.deepEqual(states(dir, [suite, later], deps), ["queued", "queued"], "a unit run behind a waiting one does not pass it");
    // Room for one worker opens: the suite still cannot start, so the probe behind it may.
    const roomy = laptop(14.5 * GB);
    const probe = submit({ kind: "e2e", cmd: ["probe"], mode: "attached", dir, deps: roomy, tree: tree() }).ticket;
    assert.deepEqual(states(dir, [suite, later, probe], roomy), ["queued", "queued", "running"]);
    assert.equal(look(probe, { dir, deps: roomy }).job.jobs, 1);
    // When the suite fits, it goes first, and a probe queued behind it waits its turn.
    finish(probe, 0, { dir, deps: roomy });
    const probe2 = submit({ kind: "e2e", cmd: ["probe2"], mode: "attached", dir, deps: laptop(16 * GB), tree: tree() }).ticket;
    assert.deepEqual(states(dir, [suite, later, probe2], laptop(16 * GB)), ["running", "queued", "queued"]);
    assert.equal(look(suite, { dir, deps: laptop(16 * GB) }).job.jobs, 3);
});

test("a footprint records how many runs shared the machine with it", () => {
    const dir = tmpDir(), deps = laptop(20 * GB, { cap: 2 });
    const [a, b] = ["a", "b"].map((c) => submit({ cmd: [c], mode: "attached", dir, deps, tree: tree() }).ticket);
    const backdate = (t) => { const s = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")); s.jobs.find((j) => j.ticket === t).grantedAt = new Date(Date.now() - 60_000).toISOString(); fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify(s)); };
    backdate(a);
    finish(a, 0, { dir, deps, peak: 2 * GB });
    finish(b, 0, { dir, deps, peak: 2 * GB });
    const lines = fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((f) => [f.ticket, f.runs, f.perWorker]), [[a, 2, GB]], "b ran under 10 s: not measured");
    const c = submit({ cmd: ["c"], mode: "attached", dir, deps, tree: tree() }).ticket;
    backdate(c);
    finish(c, 0, { dir, deps, peak: GB });
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim().split("\n")[1]).runs, 1);
});

test("a footprint logs how late in the run the peak arrived (peakAtMs); a line without it still prices", () => {
    const dir = tmpDir(), deps = laptop(20 * GB, { cap: 2 });
    const backdate = (t) => { const s = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")); s.jobs.find((j) => j.ticket === t).grantedAt = new Date(Date.now() - 60_000).toISOString(); fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify(s)); };
    const a = submit({ cmd: ["a"], mode: "attached", dir, deps, tree: tree() }).ticket;
    backdate(a);
    finish(a, 0, { dir, deps, peak: 2 * GB, peakAtMs: 12_000 });
    assert.equal(look(a, { dir, deps }).job.peakAtMs, 12_000, "the record keeps the offset");
    const lineA = JSON.parse(fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim());
    assert.equal(lineA.peakAtMs, 12_000, "the footprint carries the offset in ms from grantedAt");
    const b = submit({ cmd: ["b"], mode: "attached", dir, deps, tree: tree() }).ticket;
    backdate(b);
    finish(b, 0, { dir, deps, peak: 2 * GB });
    const lineB = JSON.parse(fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim().split("\n")[1]);
    assert.equal("peakAtMs" in lineB, false, "no offset passed: no field written");
    assert.equal("peakAtMs" in look(b, { dir, deps }).job, false);
    // An old footprint line with no peakAtMs is still a footprint for pricing.
    const old = tmpDir();
    fs.writeFileSync(path.join(old, "footprints.jsonl"), [...Array(3)].map((_, i) => JSON.stringify({ at: "2026-12-01T00:00:00Z", kind: "unit", jobs: 2, peakRss: 2 * GB, perWorker: GB, shape: "node scripts/test.mjs", runs: 1, durationMs: 60_000, exit: 0, ticket: "old" + i })).join("\n") + "\n");
    const p = priceIn("unit", "node scripts/test.mjs", old, null);
    assert.deepEqual([p.measured, p.from, p.slope], [3, "shape", SLOPE_DEFAULT], "old lines without peakAtMs price the shape as before");
    assert.equal(p.base, 2 * GB - SLOPE_DEFAULT * 2, "base is the p90 of peak less slope times workers");
});

test("finish records memoryReadFailures on the ticket record when given, and leaves the field out otherwise", () => {
    const dir = tmpDir(), deps = laptop(20 * GB, { cap: 2 });
    const backdate = (t) => { const s = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")); s.jobs.find((j) => j.ticket === t).grantedAt = new Date(Date.now() - 60_000).toISOString(); fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify(s)); };
    const a = submit({ cmd: ["a"], mode: "attached", dir, deps, tree: tree() }).ticket;
    backdate(a);
    finish(a, 0, { dir, deps, memoryReadFailures: 3 });
    assert.equal(look(a, { dir, deps }).job.memoryReadFailures, 3, "the ticket record counts failed readings");
    const b = submit({ cmd: ["b"], mode: "attached", dir, deps, tree: tree() }).ticket;
    backdate(b);
    finish(b, 0, { dir, deps });
    assert.equal("memoryReadFailures" in look(b, { dir, deps }).job, false, "no count passed: no field");
});

// --- batch jobs: not tests, after tests ---

const putBatch = (dir, deps, cmd, workers = 1) => submit({ kind: "batch", workers, cmd: [cmd], mode: "attached", dir, deps, tree: tree() }).ticket;
const putTest = (dir, deps, cmd, kind = "unit") => submit({ kind, cmd: [cmd], mode: "attached", dir, deps, tree: tree() }).ticket;
/** Rewrite the queue's record of a ticket. */
const edit = (dir, ticket, f) => { const s = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")); f(s.jobs.find((j) => j.ticket === ticket)); fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify(s)); };
/** A queue where something holds 2 workers already, so no job gets the alone-starts exemption. */
const held = (dir) => writeQueue(dir, [holder(process.pid, startTime(process.pid), { jobs: 2, sizing: { base: 0, slope: GB } })]);

test("batch: submitted before a test job, it is judged after it; both start when the budget fits both", () => {
    for (const batchFirst of [true, false]) {
        const dir = tmpDir(), deps = laptop(20 * GB, { cap: 3 }), none = laptop(0);
        held(dir);
        const batch = batchFirst ? putBatch(dir, none, "probe") : null;
        const test = putTest(dir, none, "suite");
        const b = batch ?? putBatch(dir, none, "probe");
        assert.deepEqual(states(dir, [b, test], none), ["queued", "queued"], "no room for either");
        const qt = look(test, { dir, deps }), qb = look(b, { dir, deps });
        assert.deepEqual([qt.job.state, qt.job.jobs, qb.job.state, qb.job.jobs], ["running", 3, "running", 1], `batch first: ${batchFirst}`);
        assert.ok(qt.job.grantedAt <= qb.job.grantedAt && qt.job.sizing.runs === 2 && qb.job.sizing.runs === 3, "the test was granted first");
    }
});

test("batch: when the budget fits only one of them, the test gets it, whatever the submit order", () => {
    // 10 GB less the 6 GB reserve and the holder's 2 planned: room for exactly a suite's 2 workers, or a batch's 1.
    for (const batchFirst of [true, false]) {
        const dir = tmpDir(), deps = laptop(10 * GB, { cap: 8 });
        held(dir);
        let b, t;
        if (batchFirst) { b = putBatch(dir, laptop(0), "probe"); t = putTest(dir, laptop(0), "suite"); } else { t = putTest(dir, laptop(0), "suite"); b = putBatch(dir, laptop(0), "probe"); }
        assert.deepEqual([look(t, { dir, deps }).job.state, look(t, { dir, deps }).job.jobs, look(b, { dir, deps }).job.state], ["running", 2, "queued"], `batch first: ${batchFirst}`);
        assert.match(look(b, { dir, deps }).why, /^memory: /);
    }
});

test("batch: at most one batch job runs at a time, even with room; the next starts when it ends", () => {
    const dir = tmpDir(), deps = laptop(23 * GB, { perWorker: 0.1 * GB });
    const [a, b] = [putBatch(dir, deps, "a"), putBatch(dir, deps, "b")];
    assert.deepEqual(states(dir, [a, b], deps), ["running", "queued"]);
    assert.equal(look(b, { dir, deps }).why, "a batch job runs already (at most one)");
    assert.equal(look(a, { dir, deps }).job.jobs, 1, "a batch job has one worker unless it declares more");
    assert.equal(look(putTest(dir, deps, "suite"), { dir, deps }).job.state, "running", "a test job is not held by it");
    finish(a, 0, { dir, deps });
    assert.equal(look(b, { dir, deps }).job.state, "running");
});

test("batch: alone, a submit whose workers do not fit the memory room is refused with the figures; one that fits starts", () => {
    // 24 GB total: the reserve is 6 GB, so 10 GB free is 4 GB of room, 4 workers at 1 GB.
    const dir = tmpDir(), deps = laptop(10 * GB);
    const no = submit({ kind: "batch", workers: 5, cmd: ["five"], mode: "attached", dir, deps, tree: tree() });
    assert.deepEqual([no.ticket, no.refused], [undefined, "5 workers take 5.0 GB and, with nothing else running, the memory room is 4.0 GB above the reserve; ask for at most 4"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs, [], "nothing queued");
    // The count defaulted (no --workers): the text names no flag and counts one worker in the singular.
    assert.equal(submit({ kind: "batch", cmd: ["one"], mode: "attached", dir: tmpDir(), deps: laptop(1 * GB), tree: tree() }).refused,
        "1 worker takes 1.0 GB and, with nothing else running, the memory room is 0 MB above the reserve; not even one fits now: try later");
    const a = putBatch(dir, deps, "four", 4);
    assert.deepEqual([look(a, { dir, deps }).job.state, look(a, { dir, deps }).job.jobs], ["running", 4]);
});

test("batch: more workers than the machine's cap is refused at submit, whatever runs", () => {
    const four = { ...laptop(23 * GB), memory: () => ({ available: 23 * GB, coming: 0, total: 24 * GB, cores: 4 }) };
    for (const queue of [[], [holder(process.pid, startTime(process.pid))]]) {
        const dir = tmpDir();
        writeQueue(dir, queue);
        assert.equal(batchRefusal({ jobs: queue }, 3, dir, four), "3 workers is more than this machine's worker cap of 2 (its cores less two)");
        assert.equal(submit({ kind: "batch", workers: 3, cmd: ["three"], mode: "attached", dir, deps: four, tree: tree() }).refused, "3 workers is more than this machine's worker cap of 2 (its cores less two)");
        assert.equal(batchRefusal({ jobs: queue }, 2, dir, four), null);
    }
    // With something running, a short room is not a refusal: the job queues and waits.
    const dir = tmpDir();
    held(dir);
    assert.equal(look(putBatch(dir, laptop(0), "six", 6), { dir, deps: laptop(0) }).job.state, "queued");
});

test("batch: the dedupe key carries the declared count, and a batch job never shares a test job's run", () => {
    const dir = tmpDir(), deps = { ...laptop(0), spawnJob: () => assert.fail("nothing has room to start") };
    held(dir);
    const put = (kind, workers) => submit({ kind, workers, cmd: ["probe"], mode: "detached", dir, deps, tree: tree(), env: {} });
    const one = put("batch", 1), six = put("batch", 6), sixAgain = put("batch", 6), unit = put("unit", 1);
    assert.deepEqual([one.shared, six.shared, sixAgain.shared, unit.shared], [false, false, true, false]);
    assert.notEqual(one.ticket, six.ticket);
    assert.equal(sixAgain.ticket, six.ticket);
    assert.equal(look(six.ticket, { dir, deps }).job.want, 6);
});

test("batch: it counts toward the 3-run cap and the 13-worker cap", () => {
    const dir = tmpDir(), deps = laptop(23 * GB, { perWorker: 0.1 * GB, cap: 2 });
    const [t1, b, t2, t3] = [putTest(dir, deps, "t1"), putBatch(dir, deps, "b"), putTest(dir, deps, "t2"), putTest(dir, deps, "t3")];
    assert.deepEqual(states(dir, [t1, b, t2, t3], deps), ["running", "running", "running", "queued"], "two tests and a batch fill the 3 runs");
    assert.equal(look(t3, { dir, deps }).why, "3 runs at once already (at most 3)");
    finish(b, 0, { dir, deps });
    assert.equal(look(t3, { dir, deps }).job.state, "running", "its slot goes to the next in line");
    // 13 − 8 workers left is 5, so a 6-worker batch waits.
    const d2 = tmpDir(), big = laptop(23 * GB, { perWorker: 0.1 * GB, cap: 8 });
    const a = putTest(d2, big, "a"), six = putBatch(d2, big, "six", 6);
    assert.deepEqual([look(a, { dir: d2, deps: big }).job.jobs, look(six, { dir: d2, deps: big }).job.state], [8, "queued"]);
    assert.equal(look(six, { dir: d2, deps: big }).why, "the running runs have 8 of 13 workers");
});

test("batch: a declared worker count is all or nothing; alone it must fit too", () => {
    let dir = tmpDir(), deps = laptop(23 * GB, { perWorker: 0.1 * GB, cap: 8 });
    const a = putTest(dir, deps, "a"), b = putBatch(dir, deps, "six", 6);
    assert.deepEqual([look(b, { dir, deps }).job.state, look(b, { dir, deps }).job.want], ["queued", 6], "5 workers left of 13: held back");
    finish(a, 0, { dir, deps });
    assert.deepEqual([look(b, { dir, deps }).job.state, look(b, { dir, deps }).job.jobs], ["running", 6], "starts with exactly 6 once there is room");
    // The holder planned 2 GB of the room above the 6 GB reserve: free 13 GB leaves 5, 14 GB leaves 6.
    dir = tmpDir();
    held(dir);
    const c = putBatch(dir, laptop(0), "six", 6);
    for (const [free, state] of [[11, "queued"], [12, "queued"], [13, "queued"], [14, "running"]]) {
        const got = look(c, { dir, deps: laptop(free * GB) }).job;
        assert.deepEqual([free, got.state], [free, state]);
        if (state === "running") assert.equal(got.jobs, 6);
    }
    // Alone with a tight reading it is refused at submit, not granted (the always-starts rule is not for a declared count).
    const d = submit({ kind: "batch", workers: 6, cmd: ["six"], mode: "attached", dir: tmpDir(), deps: laptop(1 * GB), tree: tree() });
    assert.deepEqual([d.ticket, /^6 workers take 6\.0 GB/.test(d.refused)], [undefined, true]);
    assert.equal(BATCH_MAX_WORKERS, 6);
});

test("batch: its footprints do not size a test run; with none of its own it takes the unit price", () => {
    const dir = tmpDir(), write = (...ls) => fs.writeFileSync(path.join(dir, "footprints.jsonl"), `${ls.map((l) => JSON.stringify(l)).join("\n")}\n`);
    const fp = (kind, peakRss, jobs = 2) => ({ kind, jobs, peakRss });
    assert.deepEqual(priceIn("batch", null, dir), { base: GB, slope: 0.4 * GB, measured: 0, from: "default" }, "nothing measured at all: the defaults");
    write(fp("unit", 3 * GB));
    assert.deepEqual(priceIn("batch", null, dir), { ...priceIn("unit", null, dir), measured: 0 }, "no batch lines: the unit price");
    assert.equal(priceIn("batch", null, dir).base, 3 * GB - 0.8 * GB);
    write(fp("unit", 3 * GB), ...[...Array(10)].map((_, i) => fp("batch", (i + 1) * GB, 1)));
    // Batch lines at one worker count: the default slope; the base is the p90 of their peaks less one slope.
    assert.deepEqual(priceIn("batch", null, dir), { base: 9 * GB - 0.4 * GB, slope: 0.4 * GB, measured: 10, from: "kind" }, "batch lines: their own, whatever the unit lines say");
    assert.equal(priceIn("unit", null, dir).measured, 1, "a batch line never sizes a unit run");
    assert.deepEqual(priceIn("e2e", null, dir), { base: GB, slope: 0.4 * GB, measured: 0, from: "default" });
});

test("batch: a footprint line has durationMs, and a batch run past the overrun mark is marked `overran`", () => {
    const dir = tmpDir(), deps = laptop(20 * GB);
    const lines = () => fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const ran = (kind, ms, workers = 1) => {
        const t = submit({ kind, workers, cmd: [kind + ms], mode: "attached", dir, deps, tree: tree() }).ticket;
        edit(dir, t, (j) => { j.grantedAt = new Date(Date.now() - ms).toISOString(); });
        finish(t, 0, { dir, deps, peak: 2 * GB });
        return t;
    };
    const t = [ran("batch", BATCH_OVERRUN_MS + 60_000, 2), ran("batch", BATCH_OVERRUN_MS - 60_000), ran("unit", BATCH_OVERRUN_MS + 60_000), ran("batch", 1000)];
    const got = lines();
    assert.deepEqual(got.map((f) => [f.ticket, f.kind, !!f.overran]), [[t[0], "batch", true], [t[1], "batch", false], [t[2], "unit", false]], "unit never overruns; the 1 s run is not measured");
    assert.ok(got.every((f) => f.durationMs >= 10_000 && f.durationMs < BATCH_OVERRUN_MS + 70_000));
    assert.equal(got[0].perWorker, GB, "peak over the declared 2 workers");
    assert.equal(got[1].overran, undefined);
});

test("batch: the CLI takes --kind batch --workers N and refuses a bad count with exit 2", () => {
    const dir = tmpDir(), env = { ...process.env, TEST_SLOT_DIR: dir };
    delete env.TEST_SLOT_TICKET;
    // Something runs (this process), so the memory room is not judged at submit; the cores are fixed by a preload.
    writeQueue(dir, [holder(process.pid, startTime(process.pid))]);
    const cores = (n) => `data:text/javascript,import os from "node:os"; os.cpus = () => Array(${n}).fill({});`;
    const run = (n, ...a) => spawnSync(process.execPath, ["--import", cores(n), SLOT, "submit", ...a, "--", process.execPath, "-e", "0"], { cwd: ROOT, env, encoding: "utf8" });
    for (const bad of [["--kind", "batch", "--workers", "0"], ["--kind", "batch", "--workers", "7"], ["--kind", "batch", "--workers", "2.5"], ["--kind", "batch", "--workers", "x"], ["--kind", "batch", "--workers"], ["--kind", "unit", "--workers", "2"], ["--workers", "2"]]) {
        const r = run(15, ...bad);
        assert.equal(r.status, 2, bad.join(" "));
        assert.match(r.stderr, /--workers is for --kind batch only/);
    }
    const capped = run(4, "--kind", "batch", "--workers", "3");
    assert.deepEqual([capped.status, capped.stderr.trim()], [2, "test-slot.mjs: refused: 3 workers is more than this machine's worker cap of 2 (its cores less two)"]);
    for (const ok of [["--kind", "batch"], ["--kind", "batch", "--workers", "6"]]) assert.equal(run(15, ...ok).status, 0, ok.join(" "));
});

test("batch: a job asking for longer than BATCH_TIME_CAP_MS is refused at submit; the cap is 20 min, above the 15 min overrun mark", () => {
    assert.deepEqual([BATCH_OVERRUN_MS, BATCH_TIME_CAP_MS, BATCH_CAP_VERSION, SCRIPT_VERSION], [15 * 60_000, 20 * 60_000, 3, 15]);
    const refusal = "a batch job may run at most 20 minutes; split the work into chunks and submit each chunk as its own batch job";
    assert.equal(batchTimeRefusal(BATCH_TIME_CAP_MS), null);
    assert.equal(batchTimeRefusal(BATCH_TIME_CAP_MS + 1), refusal);
    const dir = tmpDir(), deps = laptop(20 * GB);
    for (const [kind, ms] of [["batch", BATCH_TIME_CAP_MS + 1], ["batch", 90 * 60_000]]) {
        const r = submit({ cmd: ["long"], kind, maxTimeMs: ms, mode: "attached", dir, deps, tree: tree() });
        assert.deepEqual([r.ticket, r.refused], [undefined, refusal], `${kind} ${ms}`);
    }
    assert.equal(fs.existsSync(path.join(dir, "queue.json")), false, "nothing queued");
    assert.equal(submit({ cmd: ["long"], maxTimeMs: 90 * 60_000, mode: "attached", dir, deps, tree: tree() }).refused, undefined, "only batch is capped");
    assert.ok(submit({ cmd: ["cap"], kind: "batch", maxTimeMs: BATCH_TIME_CAP_MS, mode: "attached", dir, deps, tree: tree() }).ticket, "exactly the cap is accepted");
});

test("batch: a grant caps a ticket submitted under this version at BATCH_TIME_CAP_MS by default; an older queued ticket keeps its cap", () => {
    const dir = tmpDir(), low = laptop(0), high = { ...laptop(20 * GB, { cap: 3 }), timeCap: () => 35 * 60_000 };
    held(dir);
    const put = (cmd, maxTimeMs = null) => submit({ cmd: [cmd], kind: "batch", ...(maxTimeMs ? { maxTimeMs } : {}), mode: "attached", dir, deps: low, tree: tree() }).ticket;
    const def = put("default");
    assert.equal(look(def, { dir, deps: high }).job.capMs, BATCH_TIME_CAP_MS, "default capped at 20 min");
    finish(def, 0, { dir, deps: high });
    const asked = put("asked", 15 * 60_000);
    assert.equal(look(asked, { dir, deps: high }).job.capMs, 15 * 60_000, "an ask under the cap is kept");
    finish(asked, 0, { dir, deps: high });
    // Upgrade fixture: a ticket queued under SCRIPT_VERSION 2 keeps the default and the longer ask it was queued under.
    const oldDefault = put("old-default"), oldLong = put("old-long");
    edit(dir, oldDefault, (j) => { j.sv = 2; });
    edit(dir, oldLong, (j) => { j.sv = 2; j.maxTimeMs = 35 * 60_000; });
    assert.deepEqual(look(oldDefault, { dir, deps: high }).job.capMs, 35 * 60_000, "an old default keeps timeCapFor's 35 min");
    finish(oldDefault, 0, { dir, deps: high });
    assert.deepEqual(look(oldLong, { dir, deps: high }).job.capMs, 35 * 60_000, "an old ask for 35 min is not shortened");
    finish(oldLong, 0, { dir, deps: high });
});

test("batch: two chunked owners interleave FIFO, each chunk its own ticket", () => {
    // Owner A submits A1, B submits B1, A submits A2: when A1 ends B1 runs before A2.
    const dir = tmpDir(), deps = laptop(23 * GB, { perWorker: 0.1 * GB });
    const a1 = putBatch(dir, deps, "A1"), b1 = putBatch(dir, deps, "B1"), a2 = putBatch(dir, deps, "A2");
    assert.deepEqual([look(a1, { dir, deps }).job.state, look(b1, { dir, deps }).job.state, look(a2, { dir, deps }).job.state], ["running", "queued", "queued"]);
    finish(a1, 0, { dir, deps });
    assert.deepEqual([look(b1, { dir, deps }).job.state, look(a2, { dir, deps }).job.state], ["running", "queued"], "B1 is ahead of A2 in FIFO order");
    finish(b1, 0, { dir, deps });
    assert.equal(look(a2, { dir, deps }).job.state, "running");
    finish(a2, 0, { dir, deps });
});

// --- aged batch jobs: judged in submit order with the tests after 30 minutes ---

const BATCH_NOW = Date.parse("2026-12-24T12:00:00.000Z");
/** The laptop's reading at an injected clock (never the wall clock), for the batch-age tests. */
const agedDeps = (available, opts = {}) => ({ ...laptop(available, opts), now: () => BATCH_NOW });
/** Set a queued ticket's submit time, under the injected clock. */
const setSubmitted = (dir, ticket, atMs) => edit(dir, ticket, (j) => { j.submittedAt = new Date(atMs).toISOString(); });

test("batch age: new unit runs keep arriving, and a batch job that has waited 30 minutes starts next", () => {
    assert.equal(BATCH_AGE_MS, 30 * 60_000, "a batch job ages after 30 minutes");
    const dir = tmpDir(), low = agedDeps(0), deps = { ...agedDeps(23 * GB, { perWorker: 0.1 * GB }), maxRuns: 2 };
    held(dir);
    const b = putBatch(dir, low, "aged");
    setSubmitted(dir, b, BATCH_NOW - BATCH_AGE_MS);
    const t1 = putTest(dir, low, "t1"), t2 = putTest(dir, low, "t2");
    assert.deepEqual(states(dir, [b, t1, t2], low), ["queued", "queued", "queued"], "the holder and the empty room keep all three waiting");
    edit(dir, "held", (j) => { j.state = "done"; j.exit = 0; j.endedAt = new Date(BATCH_NOW).toISOString(); });
    const q = look(b, { dir, deps });
    assert.deepEqual(q.started.map((j) => j.ticket), [b, t1], "the aged batch is granted before the newer tests");
    assert.deepEqual(q.started.map((j) => j.sizing.runs), [1, 2], "the batch was granted first");
    assert.deepEqual(states(dir, [b, t1, t2], deps), ["running", "running", "queued"], "maxRuns 2 leaves the next test waiting");
});

test("batch age: a batch job that has waited under 30 minutes still yields to tests; at exactly 30 minutes it does not", () => {
    const dir = tmpDir(), low = agedDeps(0), tight = agedDeps(10 * GB, { cap: 8 });
    held(dir);
    const b = putBatch(dir, low, "probe");
    setSubmitted(dir, b, BATCH_NOW - (BATCH_AGE_MS - 1));
    const t = putTest(dir, low, "suite");
    const qt = look(t, { dir, deps: tight }), qb = look(b, { dir, deps: tight });
    assert.deepEqual([qt.job.state, qt.job.jobs, qb.job.state], ["running", 2, "queued"], "one millisecond short: the test gets the room");
    assert.match(qb.why, /^memory: /);
    // Exactly 30 minutes: the older batch is judged in submit order, so it takes the room and the newer test waits.
    const dir2 = tmpDir();
    held(dir2);
    const b2 = putBatch(dir2, low, "probe");
    setSubmitted(dir2, b2, BATCH_NOW - BATCH_AGE_MS);
    const t2 = putTest(dir2, low, "suite");
    const q = look(b2, { dir: dir2, deps: tight });
    assert.deepEqual([q.job.state, q.job.jobs, look(t2, { dir: dir2, deps: tight }).job.state], ["running", 1, "queued"]);
});

test("batch age: two aged batch jobs start in submit order, one at a time", () => {
    const dir = tmpDir(), low = agedDeps(0), deps = agedDeps(23 * GB, { perWorker: 0.1 * GB });
    held(dir);
    const a = putBatch(dir, low, "a"), b = putBatch(dir, low, "b");
    setSubmitted(dir, a, BATCH_NOW - BATCH_AGE_MS - 60_000);
    setSubmitted(dir, b, BATCH_NOW - BATCH_AGE_MS);
    assert.deepEqual(states(dir, [a, b], deps), ["running", "queued"], "a is ahead of b in submit order, and only one batch runs");
    assert.equal(look(b, { dir, deps }).why, "a batch job runs already (at most one)");
    finish(a, 0, { dir, deps });
    assert.equal(look(b, { dir, deps }).job.state, "running", "b starts once a ends");
});

test("batch age: an aged batch job that does not fit is skipped so the test behind it starts, and is retried next pass", () => {
    const dir = tmpDir(), low = agedDeps(0), tight = agedDeps(10 * GB, { cap: 8 });
    held(dir);
    const b = putBatch(dir, low, "six", 6);
    setSubmitted(dir, b, BATCH_NOW - BATCH_AGE_MS - 60_000);
    const t = putTest(dir, low, "suite");
    assert.deepEqual(states(dir, [b, t], low), ["queued", "queued"]);
    const q = look(t, { dir, deps: tight });
    assert.deepEqual(q.started.map((j) => j.ticket), [t], "the test behind the aged batch is judged and starts in the same pass");
    assert.equal(q.job.state, "running");
    const qb = look(b, { dir, deps: tight });
    assert.equal(qb.job.state, "queued", "the aged batch stays queued");
    assert.match(qb.why, /^memory: /);
    const roomy = agedDeps(23 * GB, { perWorker: 0.1 * GB });
    const q2 = look(b, { dir, deps: roomy });
    assert.deepEqual([q2.job.state, q2.job.jobs], ["running", 6], "next pass with room, the batch is retried and starts");
});

test("batch age: a test submitted before an aged batch job starts first when both fit alone but not together", () => {
    const dir = tmpDir(), low = agedDeps(0), tight = agedDeps(10 * GB, { cap: 8 });
    held(dir);
    const t = putTest(dir, low, "suite"), b = putBatch(dir, low, "probe");
    setSubmitted(dir, b, BATCH_NOW - BATCH_AGE_MS - 60_000);
    assert.deepEqual(states(dir, [t, b], low), ["queued", "queued"]);
    const q = look(t, { dir, deps: tight });
    assert.deepEqual(q.started.map((j) => j.ticket), [t], "the earlier test starts ahead of the aged batch in submit order");
    assert.deepEqual([q.job.state, q.job.jobs], ["running", 2]);
    const qb = look(b, { dir, deps: tight });
    assert.equal(qb.job.state, "queued", "the aged batch waits for room");
    assert.match(qb.why, /^memory: /);
});

test("batch age: a young batch job beside an aged one is not aged, so the test submitted last starts", () => {
    const dir = tmpDir(), low = agedDeps(0), tight = agedDeps(10 * GB, { cap: 8 });
    held(dir);
    const old = putBatch(dir, low, "six", 6), young = putBatch(dir, low, "one", 1);
    setSubmitted(dir, old, BATCH_NOW - BATCH_AGE_MS - 60_000);
    const t = putTest(dir, low, "suite");
    assert.deepEqual(states(dir, [old, young, t], low), ["queued", "queued", "queued"]);
    const q = look(t, { dir, deps: tight });
    assert.deepEqual(q.started.map((j) => j.ticket), [t], "the young batch is not judged with the tests, so the test behind the aged batch starts");
    assert.deepEqual(states(dir, [old, young, t], tight), ["queued", "queued", "running"]);
});

// --- short builds and type checks: exact commands on their own fast class ---

/** A reading with no memory room, so a submit only queues. */
const noRoom = () => laptop(0);
const queueRecs = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs;
const queueRec = (dir, ticket) => queueRecs(dir).find((j) => j.ticket === ticket);

test("short: only the five exact command arrays are short, whatever kind the submitter names", () => {
    assert.deepEqual(SHORT_COMMANDS.map((a) => [...a]), [["npm", "run", "build:all"], ["npx", "tsc", "--noEmit", "-p", "."], ["npm", "run", "-s", "build:all"], ["npm", "run", "build"], ["npm", "run", "-s", "build"]]);
    assert.deepEqual([SHORT_MEMORY_BYTES, SHORT_CAP_MS, SCRIPT_VERSION], [2 * GB, 2 * 60_000, 15]);
    for (const cmd of SHORT_COMMANDS) assert.equal(shortCommandFor([...cmd]), "short");
    for (const cmd of [["npm", "test"], ["npm", "run", "build", "-s"], ["npm", "-s", "run", "build"], ["npm", "run", "-s", "build", "--", "--watch"], ["npm", "run", "-s", "test"], ["npm", "run", "build:all", "--silent"], ["npm", "run", " build:all"], ["sh", "-c", "npm run build:all"], ["npx", "tsc", "--noEmit"], ["npx", "tsc", "--noEmit", "-p", "./"], ["./node_modules/.bin/tsc", "--noEmit", "-p", "."], ["node", "scripts/test.mjs"], ["npm", "run", "build:all", 1], [], "npm run build:all", null, undefined]) assert.equal(shortCommandFor(cmd), null, JSON.stringify(cmd));
    const deps = noRoom(), t1 = tree();
    for (const [cmd, kind] of [[SHORT_COMMANDS[0], "e2e"], ...SHORT_COMMANDS.map((c) => [c, "batch"])]) {
        const dir = tmpDir();
        const t = submit({ cmd: [...cmd], kind, mode: "attached", dir, deps, tree: t1 }).ticket;
        assert.equal(queueRec(dir, t).kind, "short", `${cmd.join(" ")} named ${kind}`);
        assert.equal("want" in queueRec(dir, t), false, "the submitter's batch label does not make it a batch job");
    }
    // A shell chain that contains a short command is the kind it was submitted as.
    for (const chain of ["npm run -s build:all && npx tsc --noEmit -p .", "npm run -s build", "npx tsc --noEmit -p . && npm test"]) {
        const dir = tmpDir();
        const t = submit({ cmd: ["sh", "-c", chain], kind: "batch", mode: "attached", dir, deps: laptop(23 * GB), tree: t1 }).ticket;
        assert.equal(queueRec(dir, t).kind, "batch", chain);
    }
    const dir = tmpDir();
    const no = (o) => submit({ mode: "attached", dir, deps, tree: t1, ...o });
    assert.deepEqual([no({ cmd: ["npm", "test"], kind: "short" }).refused, no({ cmd: ["npm", "test"], kind: "short" }).ticket], ["a short job is classified by its exact command, not by --kind", undefined]);
    assert.equal(no({ cmd: [...SHORT_COMMANDS[0]], workers: 2 }).refused, "a short build or type check runs one worker");
    assert.equal(no({ cmd: [...SHORT_COMMANDS[1]], maxTimeMs: SHORT_CAP_MS + 1 }).refused, "a short build or type check may run at most 2 minutes; it is stopped over its cap and not requeued");
    assert.ok(no({ cmd: [...SHORT_COMMANDS[0]], workers: 1 }).ticket);
    assert.equal(queueRecs(dir).length, 1, "only the accepted submit was queued");
});

test("short: one worker at the fixed 2 GiB estimate, no alone-starts exemption, its own 2 min cap", () => {
    assert.deepEqual([minWorkersFor("short"), capFor("short", 15), timeCapFor("short", tmpDir())], [1, 1, SHORT_CAP_MS]);
    // A 24 GB machine reserves 6 GB; the 2 GiB fixed estimate starts at exactly 8 GB free, alone or not.
    for (const [free, state] of [[6, "queued"], [7, "queued"], [7.99, "queued"], [8, "running"], [20, "running"]]) {
        const dir = tmpDir(), l = noRoom(), deps = laptop(free * GB);
        const t = submit({ cmd: [...SHORT_COMMANDS[0]], mode: "attached", dir, deps: l, tree: tree() }).ticket;
        const q = look(t, { dir, deps });
        assert.deepEqual([free, q.job.state], [free, state], `${free} GB free`);
        if (state === "running") {
            assert.deepEqual([q.job.jobs, q.job.capMs, q.job.sizing.base, q.job.sizing.slope, q.job.sizing.from, q.job.sizing.measured], [1, SHORT_CAP_MS, SHORT_MEMORY_BYTES, 0, "fixed", 0]);
            assert.deepEqual([q.job.memoryCap, memoryCapFor({ base: SHORT_MEMORY_BYTES, slope: 0 }, 1, 16 * GB)], [Math.min(memoryCeiling(), 8 * GB), 8 * GB], "the common memory cap at the fixed price");
            assert.match(grantLine(q.job), /^test-slot: 1 worker \(~2\.0 GB for the run, fixed estimate for short build and type-check commands; /);
            if (free === 8) assert.equal(grantLine(q.job), "test-slot: 1 worker (~2.0 GB for the run, fixed estimate for short build and type-check commands; 8.0 GB available, 6.0 GB reserved)");
        } else assert.match(q.why, /^memory: .* above the reserve, a short build or type check takes ~2\.0 GB$/);
    }
    // The cap is at most 2 min at grant: an injected longer default or a longer ask on a queued record does not lengthen it.
    for (const [ask, want] of [[undefined, SHORT_CAP_MS], [60_000, 60_000], [SHORT_CAP_MS, SHORT_CAP_MS]]) {
        const d = tmpDir(), l = noRoom();
        const t = submit({ cmd: [...SHORT_COMMANDS[1]], ...(ask ? { maxTimeMs: ask } : {}), mode: "attached", dir: d, deps: l, tree: tree() }).ticket;
        assert.equal(look(t, { dir: d, deps: { ...laptop(20 * GB), timeCap: () => 50 * 60_000 } }).job.capMs, want, `asked ${ask}`);
    }
    const d = tmpDir(), l = noRoom();
    const old = submit({ cmd: [...SHORT_COMMANDS[0]], mode: "attached", dir: d, deps: l, tree: tree() }).ticket;
    edit(d, old, (j) => { j.sv = 2; j.maxTimeMs = 35 * 60_000; });
    assert.equal(look(old, { dir: d, deps: laptop(20 * GB) }).job.capMs, SHORT_CAP_MS, "a longer ask on an older queued record is still capped at 2 min");
});

test("short: starts ahead of waiting longer jobs when its estimate fits, and one at a time", () => {
    // 11.5 GB free: 5.5 GB above the reserve, less the holder's 2 GB planned leaves 3.5 GB. A unit run's 2 workers at
    // 1.5 GB each need 3 GB and fit alone; beside the short build's 2 GB only 1.5 GB is left, so the unit waits.
    const dir = tmpDir(), l = noRoom(), deps = laptop(11.5 * GB, { perWorker: 1.5 * GB });
    held(dir);
    const u = putTest(dir, l, "suite"), s = submit({ cmd: [...SHORT_COMMANDS[0]], mode: "attached", dir, deps: l, tree: tree() }).ticket;
    const q = look(u, { dir, deps });
    assert.deepEqual(q.started.map((j) => j.ticket), [s], "the short build goes ahead of the unit run submitted first");
    assert.deepEqual([look(s, { dir, deps }).job.state, look(s, { dir, deps }).job.jobs, look(u, { dir, deps }).job.state], ["running", 1, "queued"]);
    assert.equal(look(u, { dir, deps }).why, "memory: 1.5 GB above the reserve, 2 workers take ~3.0 GB");
    finish(s, 0, { dir, deps });
    assert.equal(look(u, { dir, deps }).job.state, "running", "the unit run starts once the short build ends");
    // At most one short job at a time even with room to spare; the next starts when it ends.
    const d2 = tmpDir(), roomy = laptop(23 * GB, { perWorker: 0.1 * GB });
    const a = submit({ cmd: [...SHORT_COMMANDS[0]], mode: "attached", dir: d2, deps: l, tree: tree() }).ticket;
    const b = submit({ cmd: [...SHORT_COMMANDS[1]], mode: "attached", dir: d2, deps: l, tree: tree() }).ticket;
    assert.deepEqual(states(d2, [a, b], roomy), ["running", "queued"]);
    assert.equal(look(b, { dir: d2, deps: roomy }).why, "a short build or type check runs already (at most one)");
    finish(a, 0, { dir: d2, deps: roomy });
    assert.equal(look(b, { dir: d2, deps: roomy }).job.state, "running");
});

test("short: runs beside a test or batch job, goes ahead of a batch that does not fit with it, counts toward the run cap", () => {
    // 10 GB free: 4 GB above the reserve, less the holder's 2 GB planned leaves 2 GB. The short build takes exactly its
    // 2 GB; the 1 GB batch submitted first is then left with no room.
    const dir = tmpDir(), l = noRoom(), deps = laptop(10 * GB);
    held(dir);
    const b = putBatch(dir, l, "probe"), s = submit({ cmd: [...SHORT_COMMANDS[1]], mode: "attached", dir, deps: l, tree: tree() }).ticket;
    const q = look(b, { dir, deps });
    assert.deepEqual(q.started.map((j) => j.ticket), [s], "the short build is judged before the batch job");
    assert.deepEqual([look(s, { dir, deps }).job.state, look(b, { dir, deps }).job.state], ["running", "queued"]);
    assert.equal(look(b, { dir, deps }).why, "memory: 0 MB above the reserve, 1 workers take ~1.0 GB");
    // With room for both, a short build starts beside a running batch job and a running test run.
    const d2 = tmpDir(), roomy = laptop(23 * GB, { perWorker: GB });
    const b2 = putBatch(d2, roomy, "probe"), s2 = submit({ cmd: [...SHORT_COMMANDS[0]], mode: "attached", dir: d2, deps: roomy, tree: tree() }).ticket;
    assert.deepEqual(states(d2, [b2, s2], roomy), ["running", "running"]);
    assert.deepEqual([look(b2, { dir: d2, deps: roomy }).job.jobs, look(s2, { dir: d2, deps: roomy }).job.jobs], [1, 1]);
    const d3 = tmpDir(), roomy3 = laptop(23 * GB, { perWorker: GB });
    const u = putTest(d3, roomy3, "suite"), s3 = submit({ cmd: [...SHORT_COMMANDS[1]], mode: "attached", dir: d3, deps: roomy3, tree: tree() }).ticket;
    assert.deepEqual(states(d3, [u, s3], roomy3), ["running", "running"]);
    assert.deepEqual([look(u, { dir: d3, deps: roomy3 }).job.jobs, look(s3, { dir: d3, deps: roomy3 }).job.jobs], [8, 1]);
    // It counts toward the 3-run cap.
    const d4 = tmpDir(), one = { ...laptop(23 * GB, { perWorker: 0.1 * GB }), maxRuns: 1 };
    const a4 = submit({ cmd: [...SHORT_COMMANDS[0]], mode: "attached", dir: d4, deps: one, tree: tree() }).ticket;
    const t4 = putTest(d4, one, "suite");
    assert.deepEqual(states(d4, [a4, t4], one), ["running", "queued"]);
    assert.equal(look(t4, { dir: d4, deps: one }).why, "1 run at once already (at most 1)");
    // The other way round, with memory to spare: three running runs hold a short build back, and so do runs holding every worker.
    const d5 = tmpDir(), few = laptop(23 * GB, { perWorker: 0.1 * GB, cap: 2 });
    const three = ["t1", "t2", "t3"].map((n) => putTest(d5, few, n)), s5 = submit({ cmd: [...SHORT_COMMANDS[0]], mode: "attached", dir: d5, deps: few, tree: tree() }).ticket;
    assert.deepEqual(states(d5, [...three, s5], few), ["running", "running", "running", "queued"]);
    assert.equal(look(s5, { dir: d5, deps: few }).why, "3 runs at once already (at most 3)");
    const d6 = tmpDir(), wide = laptop(23 * GB, { perWorker: 0.1 * GB, cap: 8 });
    const two = ["t1", "t2"].map((n) => putTest(d6, wide, n)), s6 = submit({ cmd: [...SHORT_COMMANDS[1]], mode: "attached", dir: d6, deps: wide, tree: tree() }).ticket;
    assert.deepEqual(states(d6, [...two, s6], wide), ["running", "running", "queued"]);
    assert.deepEqual(two.map((t) => look(t, { dir: d6, deps: wide }).job.jobs), [8, 5], "every one of the 13 workers is taken");
    assert.equal(look(s6, { dir: d6, deps: wide }).why, "the running runs have 13 of 13 workers");
});

test("short: past its 2 min cap it ends timedout, is not requeued, and logs its wait and run time without a footprint", () => {
    assert.equal(capStopReason({ kind: "short" }), "a short build or type check is stopped over its 2 min cap and is not requeued");
    const at = Date.parse("2026-12-25T12:00:00Z"), log = path.join(tmpDir(), "s.log");
    enforceCap({ ticket: "t", state: "running", mode: "attached", pid: 1, kind: "short", grantedAt: new Date(at - 3 * 60_000).toISOString(), capMs: SHORT_CAP_MS, log }, { now: at, kill: () => {} });
    assert.equal(fs.readFileSync(log, "utf8"), "\ntest-slot: stopped after 3 min, past its cap of 2 min; a short build or type check is stopped over its 2 min cap and is not requeued\n");
    const dir = tmpDir(), l = noRoom(), deps = laptop(23 * GB, { perWorker: 0.1 * GB });
    const a = submit({ cmd: [...SHORT_COMMANDS[0]], mode: "attached", dir, deps: l, tree: tree() }).ticket;
    const b = submit({ cmd: [...SHORT_COMMANDS[1]], mode: "attached", dir, deps: l, tree: tree() }).ticket;
    assert.deepEqual(states(dir, [a, b], deps), ["running", "queued"]);
    edit(dir, a, (j) => { const g = Date.now() - 3 * 60_000; j.grantedAt = new Date(g).toISOString(); j.submittedAt = new Date(g - 30_000).toISOString(); j.termAt = new Date(g + SHORT_CAP_MS).toISOString(); });
    finish(a, null, { dir, deps, peak: 2 * GB });
    assert.deepEqual(states(dir, [a, b], deps), ["timedout", "running"], "the stopped short job is not requeued; the next short job starts");
    assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false, "the capped short run writes no footprint");
    edit(dir, b, (j) => { j.grantedAt = new Date(Date.now() - 20_000).toISOString(); });
    finish(b, 0, { dir, deps, peak: 2 * GB });
    const lines = fs.readFileSync(path.join(dir, "short-runs.jsonl"), "utf8").trim().split("\n").map((x) => JSON.parse(x));
    assert.deepEqual(lines.map((x) => [x.ticket, x.state, x.exit, x.capMs, x.shape]), [[a, "timedout", null, SHORT_CAP_MS, "npm run build:all"], [b, "done", 0, SHORT_CAP_MS, "npx tsc --noEmit -p ."]]);
    assert.ok(lines[0].waitMs >= 29_000 && lines[0].waitMs < 40_000, `waitMs ${lines[0].waitMs}`);
    assert.ok(lines[0].durationMs >= 180_000 && lines[0].durationMs < 190_000, `durationMs ${lines[0].durationMs}`);
    assert.ok(lines[1].durationMs >= 20_000 && lines[1].durationMs < 30_000, `durationMs ${lines[1].durationMs}`);
    assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false, "a completed short run writes no footprint either, even past the 10 s measure floor");
});

test("short: the CLI refuses --kind short and a --workers 2 short command with exit 2", () => {
    const dir = tmpDir(), env = { ...process.env, TEST_SLOT_DIR: dir };
    delete env.TEST_SLOT_TICKET;
    writeQueue(dir, [holder(process.pid, startTime(process.pid))]);
    const cores = (n) => `data:text/javascript,import os from "node:os"; os.cpus = () => Array(${n}).fill({});`;
    const k = spawnSync(process.execPath, ["--import", cores(15), SLOT, "submit", "--kind", "short", "--", process.execPath, "-e", "0"], { cwd: ROOT, env, encoding: "utf8" });
    assert.deepEqual([k.status, k.stderr.trim()], [2, "test-slot.mjs: --kind must be unit, e2e or batch"]);
    const w = spawnSync(process.execPath, ["--import", cores(15), SLOT, "submit", "--kind", "batch", "--workers", "2", "--", "npm", "run", "build:all"], { cwd: ROOT, env, encoding: "utf8" });
    assert.deepEqual([w.status, w.stderr.trim()], [2, "test-slot.mjs: refused: a short build or type check runs one worker"]);
});

test("short: submit prints the 2 min cap, and wait says a stopped short job ran past it and is not requeued", () => {
    const dir = tmpDir(), env = { ...process.env, TEST_SLOT_DIR: dir };
    for (const k of ["TEST_SLOT_TICKET", "TEST_SLOT_MAX_TIME"]) delete env[k];
    // The held run fills this file's one-run limit, so the submitted build stays queued and never starts.
    writeQueue(dir, [holder(process.pid, startTime(process.pid))]);
    const s = spawnSync(process.execPath, [SLOT, "submit", "--", ...SHORT_COMMANDS[0]], { cwd: ROOT, env, encoding: "utf8" });
    assert.equal(s.status, 0, s.stderr);
    assert.equal(s.stdout.trim().split("\n").at(-1), "cap:  2 min (a short build or type check is stopped over its 2 min cap; not requeued)");
    const ended = tmpDir(), at = new Date().toISOString();
    writeQueue(ended, [holder(process.pid, startTime(process.pid), { ticket: "20261225T120000-5h0001", kind: "short", cmd: [...SHORT_COMMANDS[0]], state: "timedout", capMs: SHORT_CAP_MS, submittedAt: at, endedAt: at })]);
    const w = spawnSync(process.execPath, [SLOT, "wait", "20261225T120000-5h0001"], { cwd: ROOT, env: { ...env, TEST_SLOT_DIR: ended }, encoding: "utf8", timeout: 10_000 });
    assert.equal(w.status, 124, w.stderr);
    assert.match(w.stderr, /^test-slot: stopped over its cap: this short build or type check ran past its 2 min cap and is not requeued$/m);
});

test("short: an attached run past its cap says so on stderr, not the longer-time hint, and exits 143", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), bin = tmpDir(), started = path.join(dir, "started");
    // A stand-in `npm` first on PATH, so the exact short command runs and never builds. The memory reading is fixed, since
    // a short job has no alone-starts exemption and a loaded machine would keep it waiting.
    fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh\n: > "${started}"\nexec sleep 30\n`, { mode: 0o755 });
    const room = { memory: () => ({ available: 23 * GB, coming: 0, total: 24 * GB, cores: 15 }) };
    const runner = `import { acquire } from ${JSON.stringify(SLOT)}; const r = await acquire({ cmd: ${JSON.stringify(SHORT_COMMANDS[0])}, maxTimeMs: 1200, deps: { memory: () => (${JSON.stringify(room.memory())}) } }); process.exit(r.code);`;
    const env = { ...process.env, TEST_SLOT_DIR: dir, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
    for (const k of ["TEST_SLOT_TICKET", "TEST_SLOT", "CI", "GITHUB_ACTIONS"]) delete env[k]; // each would skip the queue
    const child = spawn(process.execPath, ["--input-type=module", "-e", runner], { cwd: ROOT, env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "", code = null;
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (c) => { code = c; });
    await until(() => fs.existsSync(started), 5000, "the short run to be granted");
    const { ticket } = look(null, { dir, deps: room }).running[0];
    await until(() => (look(null, { dir, deps: room }), code !== null), 8000, "the run to be stopped at its cap");
    assert.equal(code, 143, stderr);
    assert.match(stderr, /^test-slot: stopped over its cap: this short build or type check ran past its 0 min cap and is not requeued$/m);
    assert.doesNotMatch(stderr, /TEST_SLOT_MAX_TIME/);
    assert.deepEqual([look(ticket, { dir, deps: room }).job.kind, look(ticket, { dir, deps: room }).job.state], ["short", "timedout"]);
});

// --- exit: no background compile that process.exit could wait on for good ---

test("stopBackgroundCompile: hot functions made after it are never compiled on a V8 worker, and without it they are", () => {
    const hot = (stop) => {
        const src = `import { stopBackgroundCompile } from ${JSON.stringify(pathToFileURL(SLOT).href)}; ${stop ? "stopBackgroundCompile();" : ""} console.log("== hot");
            let s = 0;
            for (let k = 0; k < 20; k++) {
                const f = new Function("a", "let t = " + k + "; for (let i = 0; i < 20000; i++) t = (t * 31 + a + i) | 0; return t;");
                for (let j = 0; j < 60; j++) s ^= f(j);
                await new Promise((r) => setImmediate(r));
            }
            console.log("== end", s);`;
        const r = spawnSync(process.execPath, ["--trace-opt", "--trace-osr", "--input-type=module", "-e", src], { cwd: ROOT, encoding: "utf8" });
        assert.equal(r.status, 0, r.stderr);
        const ran = r.stdout.split("== hot\n")[1];
        assert.match(ran, /== end/);
        return ran.split("\n").filter((l) => l.includes("kConcurrent")).length;
    };
    assert.ok(hot(false) > 0, "control: V8 compiles hot functions in the background, and the trace says so");
    assert.equal(hot(true), 0);
});

test("the queue script and the test runner stop background compiles when run, and an import of the queue script does not", () => {
    // Which flags each entry point sets; what they do is the row above. Sparkplug's background compiles have no trace line.
    const log = `data:text/javascript,import v8 from "node:v8"; const set = v8.setFlagsFromString; v8.setFlagsFromString = (f) => { console.error("v8 flag " + f); set(f); };`;
    const flags = (...a) => {
        const r = spawnSync(process.execPath, ["--import", log, ...a], { cwd: ROOT, env: { ...process.env, TEST_SLOT_DIR: tmpDir() }, encoding: "utf8" });
        assert.equal(r.status, 0, r.stderr);
        return r.stderr.split("\n").filter((l) => l.startsWith("v8 flag ")).map((l) => l.slice("v8 flag ".length));
    };
    const all = ["--no-concurrent-sparkplug", "--no-maglev", "--no-turbofan"];
    assert.deepEqual(flags(SLOT, "status"), all);
    assert.deepEqual(flags(path.join(ROOT, "scripts", "test.mjs"), "--list"), all);
    assert.deepEqual(flags("--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(SLOT).href)})`), []);
});

// --- the wall-clock cap: a job past it is stopped ---

const MIN = 60_000;
/** Footprint lines of `kind` with these durations. */
const footprints = (dir, kind, durations) => { fs.mkdirSync(dir, { recursive: true }); if (durations.length) fs.appendFileSync(path.join(dir, "footprints.jsonl"), durations.map((d) => JSON.stringify({ kind, jobs: 2, peakRss: 2 * GB, perWorker: GB, durationMs: d })).join("\n") + "\n"); };
/** A recorder standing in for the signalling, so no test signals a process it did not start. */
const kills = () => { const sent = []; return { sent, kill: (j, sig) => sent.push([j.ticket, sig]) }; };

test("timeCapFor: the longer of 50 min (test.mjs's 45 min watchdog, then 5) and 5× the kind's p90 duration; usualMsFor is that p90, null with none", () => {
    assert.deepEqual([TIME_CAP_MIN_MS, TIME_CAP_FACTOR], [50 * MIN, 5]);
    // Enumerated over the kind's durations, against the rule written out; another kind's lines never count.
    for (const durations of [[], [MIN], [4 * MIN, 5 * MIN, 6 * MIN], [9 * MIN], [10 * MIN, 2 * MIN], [3 * 60 * MIN]]) {
        const dir = tmpDir();
        footprints(dir, "unit", durations);
        footprints(dir, "e2e", [100 * MIN]);
        const want = durations.length ? [...durations].sort((a, b) => a - b)[Math.ceil(0.9 * durations.length) - 1] : null;
        assert.equal(usualMsFor("unit", dir), want, durations.join(","));
        assert.equal(timeCapFor("unit", dir), Math.max(50 * MIN, 5 * (want ?? 0)), durations.join(","));
    }
    const dir = tmpDir();
    footprints(dir, "unit", [9 * MIN]);
    assert.equal(timeCapFor("batch", dir), 50 * MIN, "a kind with no footprints gets the floor, not another kind's figure");
    assert.equal(timeCapFor("unit", tmpDir()), 50 * MIN, "no footprints file at all: the floor");
});

test("enforceCap: SIGTERM once at the cap, noted in the log; SIGKILL once after the grace; nothing before, nothing uncapped", () => {
    const at = Date.parse("2026-11-12T12:00:00Z"), cap = 30 * MIN, g = KILL_GRACE_MS;
    const job = (ranMs, extra = {}) => ({ ticket: "t", state: "running", mode: "detached", pid: 1, grantedAt: new Date(at - ranMs).toISOString(), capMs: cap, ...extra });
    // Enumerated over how long it ran × whether SIGTERM was sent and how long ago × whether SIGKILL was.
    for (const ran of [0, cap - 1, cap, cap + 1, 20 * cap]) {
        for (const termAgo of [null, 0, g - 1, g, 10 * g]) {
            for (const killed of [false, true]) {
                if (termAgo == null && killed) continue;
                const j = job(ran, termAgo == null ? {} : { termAt: new Date(at - termAgo).toISOString(), ...(killed ? { killAt: "x" } : {}) });
                const { sent, kill } = kills();
                enforceCap(j, { now: at, kill });
                const want = termAgo == null ? (ran >= cap ? ["SIGTERM"] : []) : !killed && termAgo >= g ? ["SIGKILL"] : [];
                assert.deepEqual(sent.map((x) => x[1]), want, `ran ${ran}, SIGTERM ${termAgo} ago, killed ${killed}`);
                if (want[0] === "SIGTERM") assert.equal(j.termAt, new Date(at).toISOString());
                if (want[0] === "SIGKILL") assert.equal(j.killAt, new Date(at).toISOString());
            }
        }
    }
    const log = path.join(tmpDir(), "j.log");
    enforceCap(job(31 * MIN, { log }), { now: at, kill: () => {} });
    assert.equal(fs.readFileSync(log, "utf8"), "\ntest-slot: stopped after 31 min, past its cap of 30 min; submit with --max-time <minutes> if it needs longer\n");
    const batchLog = path.join(tmpDir(), "b.log");
    enforceCap(job(31 * MIN, { kind: "batch", log: batchLog }), { now: at, kill: () => {} });
    assert.equal(fs.readFileSync(batchLog, "utf8"), "\ntest-slot: stopped after 31 min, past its cap of 30 min; split the work into chunk jobs\n", "a batch job cannot ask for --max-time longer; it is told to split");
    for (const [extra, opts, what] of [[{ capMs: null }, {}, "granted with no cap and none given"], [{ state: "done" }, {}, "not running"], [{ capMs: null }, { cap: 40 * MIN }, "a default longer than it ran"]]) {
        const { sent, kill } = kills();
        enforceCap(job(35 * MIN, extra), { now: at, kill, ...opts });
        assert.deepEqual(sent, [], what);
    }
    const { sent, kill } = kills(), old = job(35 * MIN, { capMs: undefined });
    enforceCap(old, { now: at, kill, cap });
    assert.deepEqual([sent, old.capMs], [[["t", "SIGTERM"]], cap], "a record with no cap takes the default it is given, and keeps it");
});

test("a grant records its cap: what was asked for, else the kind's default; a shared submit keeps the longer ask", () => {
    const dir = tmpDir(), deps = { ...laptop(20 * GB, { cap: 3, e2e: { cap: 3 } }), timeCap: (kind) => (kind === "e2e" ? 77 * MIN : 33 * MIN) };
    const a = submit({ cmd: ["a"], mode: "attached", dir, deps, tree: tree() }).ticket;
    const b = submit({ cmd: ["b"], kind: "e2e", mode: "attached", dir, deps, tree: tree() }).ticket;
    const c = submit({ cmd: ["c"], maxTimeMs: 90 * MIN, mode: "attached", dir, deps, tree: tree() }).ticket;
    assert.deepEqual([a, b, c].map((t) => look(t, { dir, deps }).job.capMs), [33 * MIN, 77 * MIN, 90 * MIN]);
    const d2 = tmpDir(), dd = { memory, spawnJob: () => ({ pid: process.pid, started: startTime(process.pid) }), timeCap: () => 33 * MIN };
    writeQueue(d2, [holder(process.pid, startTime(process.pid), { capMs: 60 * MIN })]);
    const one = submit({ cmd: ["npm", "test"], maxTimeMs: 50 * MIN, dir: d2, deps: dd, tree: tree() }).ticket;
    for (const [ask, want] of [[40 * MIN, 50 * MIN], [null, 50 * MIN], [120 * MIN, 120 * MIN], [60 * MIN, 120 * MIN]]) {
        assert.equal(submit({ cmd: ["npm", "test"], maxTimeMs: ask, dir: d2, deps: dd, tree: tree() }).ticket, one);
        assert.equal(look(one, { dir: d2, deps: dd }).job.maxTimeMs, want, `a sharer asking ${ask}`);
    }
    finish("held", 0, { dir: d2, deps: dd });
    assert.equal(look(one, { dir: d2, deps: dd }).job.capMs, 120 * MIN);
});

test("a run stopped at its cap ends `timedout` with no footprint, and the next starts", () => {
    const dir = tmpDir(), deps = { ...laptop(20 * GB), maxRuns: 1 };
    const a = submit({ cmd: ["a"], mode: "attached", dir, deps, tree: tree() }).ticket;
    const b = submit({ cmd: ["b"], mode: "attached", dir, deps, tree: tree() }).ticket;
    // Its runner was sent SIGTERM at the cap and releases the slot on the way out, as acquire's handler does.
    edit(dir, a, (j) => { j.grantedAt = new Date(Date.now() - 2 * 60 * MIN).toISOString(); j.capMs = 60 * MIN; j.termAt = new Date().toISOString(); });
    finish(a, null, { dir, deps, peak: 4 * GB });
    assert.deepEqual(states(dir, [a, b], deps), ["timedout", "running"]);
    assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false, "a 2-hour run stopped at its cap writes no footprint, so it never raises the next cap");
});

test("the upgrade: a running record from before the cap (no capMs) gets its kind's default on the next read and is stopped past it", () => {
    const dir = tmpDir(), probe = { alive: () => true, startTime: () => "then", groupAlive: () => true };
    // What the code before the cap wrote: a detached job granted 20 hours ago with no capMs, beside a fresh one.
    const rec = (ticket, pid, ago, extra = {}) => ({ ticket, mode: "detached", kind: "unit", cmd: ["x"], cwd: "/", key: ticket, clone: "/c", by: { pid: 1, started: "then" }, state: "running", pid, started: "then", grantedAt: new Date(Date.now() - ago).toISOString(), jobs: 2, ...extra });
    writeQueue(dir, [rec("old", 424242, 20 * 60 * MIN, { jobs: 3, sizing: { perWorker: 1.8 * GB } }), rec("fresh", 424243, 0)]);
    const { sent, kill } = kills();
    const { state } = look("old", { dir, deps: { ...laptop(20 * GB), probe, kill } });
    assert.deepEqual(sent, [["old", "SIGTERM"]], "only the one past the default");
    assert.deepEqual(state.jobs.map((j) => [j.ticket, j.state, j.capMs, !!j.termAt]), [["old", "running", 50 * MIN, true], ["fresh", "running", 50 * MIN, false]]);
    const gone = look("old", { dir, deps: { ...laptop(20 * GB), probe: { alive: (pid) => pid !== 424242, startTime: () => "then", groupAlive: (g) => g === 424243 }, kill } });
    assert.deepEqual([gone.job.state, gone.job.exit], ["timedout", null], "once it is gone it is `timedout`, not `lost`");
});

test("a detached job past its cap: its process group is stopped, the next job starts, the log says why, and wait exits 124", async () => {
    const dir = tmpDir(), never = path.join(dir, "never");
    const a = submit({ cmd: waitsFor(never), cwd: ROOT, dir, maxTimeMs: 300 });
    const b = submit({ cmd: quick(0), cwd: ROOT, dir });
    await until(() => look(a.ticket, { dir }).job.pid, 5000, "a to start");
    const pid = look(a.ticket, { dir }).job.pid;
    const jb = await waitFor(b.ticket, { dir, log: () => {} });
    assert.deepEqual([jb.state, jb.exit], ["done", 0]);
    const ja = look(a.ticket, { dir }).job;
    assert.equal(ja.state, "timedout");
    assert.throws(() => process.kill(-pid, 0), "the job's whole process group is gone");
    assert.match(fs.readFileSync(ja.log, "utf8"), /test-slot: stopped after 0 min, past its cap of 0 min; submit with --max-time <minutes>/);
    const env = { ...process.env, TEST_SLOT_DIR: dir };
    delete env.TEST_SLOT_TICKET;
    const w = spawnSync(process.execPath, [SLOT, "wait", a.ticket], { cwd: ROOT, env, encoding: "utf8" });
    assert.equal(w.status, 124, w.stderr);
    assert.match(w.stderr, /timedout/);
});

test("a job that ignores SIGTERM: what is left of its process group gets SIGKILL after the grace", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), started = path.join(dir, "started");
    // The child ignores SIGTERM, and the queue's `__job` process stays with it until the group is gone.
    const stubborn = [process.execPath, "-e", `process.on("SIGTERM",()=>{});require("fs").writeFileSync(${JSON.stringify(started)},"");setInterval(()=>{},1000)`];
    const a = submit({ cmd: stubborn, cwd: ROOT, dir, maxTimeMs: 1500 });
    const b = submit({ cmd: quick(0), cwd: ROOT, dir });
    await until(() => fs.existsSync(started), 5000, "the stubborn child to start");
    const pid = look(a.ticket, { dir }).job.pid;
    const deps = { killGraceMs: 500 };
    await until(() => look(a.ticket, { dir, deps }).job.termAt, 5000, "SIGTERM at the cap");
    assert.doesNotThrow(() => process.kill(-pid, 0), "the child is still there after SIGTERM");
    assert.equal(look(a.ticket, { dir, deps }).job.state, "running", "and the slot stays held while it is");
    const jb = await waitFor(b.ticket, { dir, deps, log: () => {} });
    assert.equal(jb.state, "done");
    const ja = look(a.ticket, { dir }).job;
    assert.ok(ja.killAt, "SIGKILL was sent");
    assert.equal(ja.state, "timedout");
    assert.throws(() => process.kill(-pid, 0));
});

test("an attached run past its cap: its stderr says it was stopped at the cap, the record ends timedout, and it exits 143", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), started = path.join(dir, "started");
    // The supervisor runs the command in the ticket's group; this test's polling reaches the cap and stops that group.
    const command = `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(started)}, ""); setInterval(() => {}, 1000);`;
    const holder = `import { acquire } from ${JSON.stringify(SLOT)}; const r = await acquire({ cmd: [process.execPath, "--input-type=module", "-e", ${JSON.stringify(command)}], maxTimeMs: 1200 }); process.exit(r.code);`;
    const env = { ...process.env, TEST_SLOT_DIR: dir };
    for (const k of ["TEST_SLOT_TICKET", "TEST_SLOT", "CI", "GITHUB_ACTIONS"]) delete env[k]; // each would skip the queue
    const child = spawn(process.execPath, ["--input-type=module", "-e", holder], { cwd: ROOT, env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => { stderr += d; });
    const exited = new Promise((r) => child.on("exit", (code) => r(code)));
    await until(() => fs.existsSync(started), 5000, "the attached run to be granted");
    const { ticket } = look(null, { dir }).running[0];
    let code = null;
    exited.then((c) => { code = c; });
    await until(() => (look(null, { dir }), code !== null), 8000, "the run to be stopped at its cap");
    assert.equal(code, 143, stderr);
    assert.match(stderr, /test-slot: stopped: this run passed its cap of 0 min; TEST_SLOT_MAX_TIME=<minutes> gives it longer/);
    assert.doesNotMatch(stderr, /test-slot: cancelled:/, "a cap stop is not reported as a cancel");
    assert.equal(look(ticket, { dir }).job.state, "timedout");
});

test("--max-time: a whole number of minutes from 1 to a day; anything else exits 2", () => {
    for (const [v, want] of [["1", MIN], ["45", 45 * MIN], [String(MAX_TIME_MAX_MIN), MAX_TIME_MAX_MIN * MIN], ["0", NaN], [String(MAX_TIME_MAX_MIN + 1), NaN], ["2.5", NaN], ["-3", NaN], ["x", NaN], ["", NaN]]) {
        assert.deepEqual(parseMaxTime(v), want, `"${v}"`);
    }
    const dir = tmpDir(), env = { ...process.env, TEST_SLOT_DIR: dir };
    delete env.TEST_SLOT_TICKET;
    delete env.TEST_SLOT_MAX_TIME;
    writeQueue(dir, [holder(process.pid, startTime(process.pid))]);
    const run = (...a) => spawnSync(process.execPath, [SLOT, "submit", ...a, "--", process.execPath, "-e", "0"], { cwd: ROOT, env, encoding: "utf8" });
    for (const bad of [["--max-time", "0"], ["--max-time", "x"], ["--max-time"], ["--kind", "batch", "--max-time", "1441"]]) {
        const r = run(...bad);
        assert.equal(r.status, 2, bad.join(" "));
        assert.match(r.stderr, /--max-time is a whole number of minutes from 1 to 1440/);
    }
    const tooLong = run("--kind", "batch", "--max-time", "21");
    assert.deepEqual([tooLong.status, tooLong.stderr.trim()], [2, "test-slot.mjs: refused: a batch job may run at most 20 minutes; split the work into chunks and submit each chunk as its own batch job"]);
    const ok = run("--kind", "batch", "--max-time", "20");
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^cap:  20 min \(a batch job is stopped at its cap; split longer work into chunk jobs\)$/m);
    const ticket = ok.stdout.split("\n")[0].trim();
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs.find((j) => j.ticket === ticket).maxTimeMs, 20 * MIN);
    const defaulted = run("--kind", "batch");
    assert.equal(defaulted.status, 0, defaulted.stderr);
    assert.match(defaulted.stdout, /^cap:  20 min /m, "submit names the 20-minute cap up front");
});

// --- who skips the queue ---

test("skipReason: CI, GITHUB_ACTIONS, TEST_SLOT=off and a run inside a job skip; nothing else does", () => {
    assert.equal(skipReason({ CI: "true" }), "ci");
    assert.equal(skipReason({ GITHUB_ACTIONS: "true" }), "ci");
    assert.equal(skipReason({ TEST_SLOT: "off" }), "off");
    assert.equal(skipReason({ TEST_SLOT_TICKET: "t" }), "nested");
    assert.equal(skipReason({}), null);
    assert.equal(skipReason({ TEST_SLOT: "on" }), null);
});

test("acquire: a skipped run writes no queue, and a nested one takes its job's workers", async () => {
    const dir = tmpDir(), said = [];
    for (const env of [{ CI: "true" }, { TEST_SLOT: "off" }, { TEST_SLOT_TICKET: "t", TEST_SLOT_JOBS: "3" }]) {
        const r = await acquire({ cmd: ["x"], env: { ...env, TEST_SLOT_DIR: dir }, log: (s) => said.push(s) });
        assert.equal(r.ticket, undefined);
        assert.equal(r.jobs, env.TEST_SLOT_JOBS ? 3 : null);
    }
    assert.equal(fs.existsSync(path.join(dir, "queue.json")), false);
    assert.equal(said.length, 1, "only TEST_SLOT=off says it skipped");
    assert.match(said[0], /TEST_SLOT=off/);
});

test("jobEnv: a detached job gets the named variables and none named like a secret", () => {
    const env = jobEnv({ PATH: "/bin", HOME: "/h", E2E_MODEL: "m", E2E_KEY: "k", BENCH_X: "1", OPENAI_API_KEY: "k", GH_TOKEN: "t", RANDOM: "r", TEST_SLOT_TICKET: "t" });
    assert.deepEqual(env, { PATH: "/bin", HOME: "/h", E2E_MODEL: "m", BENCH_X: "1" });
});

// --- reclaiming a dead holder ---

test("a holder whose process has died is reclaimed and the next run is granted at once", { timeout: 10_000 }, async (t) => {
    const dir = tmpDir(), dead = deadPid(), said = [], gate = path.join(dir, "go");
    assert.equal(procLive(dead, null), false);
    writeQueue(dir, [holder(dead, "Sat Nov  7 00:00:00 2026")]);
    const env = { ...process.env, TEST_SLOT_DIR: dir };
    for (const k of ["TEST_SLOT_TICKET", "TEST_SLOT", "CI", "GITHUB_ACTIONS"]) delete env[k];
    const command = `setInterval(() => { if (require("fs").existsSync(${JSON.stringify(gate)})) process.exit(0); }, 25)`;
    const running = acquire({ cmd: [process.execPath, "-e", command], env, log: (s) => said.push(s), signal: t.signal });
    let ticket = null;
    try {
        await until(() => { const q = look(null, { dir }); ticket = q.running[0]?.ticket ?? null; return ticket; }, 5000, "the supervised run to be granted");
        assert.ok(said.some((s) => s.includes(`reclaimed the slot from pid ${dead}`)), said.join("\n"));
        const q = look(ticket, { dir });
        assert.equal(q.job.state, "running");
        assert.equal(q.job.pid, q.job.pgid, "the supervisor leads the recorded group");
        assert.notEqual(q.job.pid, process.pid);
        assert.equal(q.state.jobs.find((j) => j.ticket === "held").state, "lost");
        fs.writeFileSync(gate, "");
        const r = await running;
        assert.deepEqual([r.ticket, r.supervised, r.code], [ticket, true, 0]);
        assert.equal(look(ticket, { dir }).job.state, "done");
    } finally {
        try { fs.writeFileSync(gate, ""); } catch { /* dir gone */ }
        await running.catch(() => {});
    }
});

test("a holder's pid reused by another process is reclaimed: the start time does not match", () => {
    const dir = tmpDir();
    writeQueue(dir, [holder(process.pid, "Mon Jan  1 00:00:00 2001")]);
    const q = look("held", { dir, deps: { memory } });
    assert.equal(q.job.state, "lost");
    assert.equal(q.reaped.length, 1);
    writeQueue(dir, [holder(process.pid, startTime(process.pid))]);
    assert.equal(look("held", { dir, deps: { memory } }).job.state, "running", "the real holder is kept");
});

// A `ps` THAT DID NOT ANSWER is not a process that is gone. On 2026-11-19 about 20:02-20:03 the queue dropped tickets
// machine-wide under load average 21: `ps -o lstart=` failed, `startTime` returned null for processes that were running,
// and every read counted them dead — running jobs `lost`, live queued tickets `abandoned` (a waiter died with "ticket
// … was abandoned before it ran"). Unknown must keep the ticket; only a process that is provably gone loses it.
test("a start time the machine cannot read is UNKNOWN, not dead: a running job is kept", () => {
    const dir = tmpDir();
    writeQueue(dir, [holder(process.pid, "Sat Nov  7 00:00:00 2026")]);
    const q = look("held", { dir, deps: { memory, probe: { alive: () => true, startTime: () => null } } });
    assert.equal(q.job.state, "running", "the holder is kept when its start time cannot be read");
    assert.equal(q.reaped.length, 0);
});

test("a start time the machine cannot read is UNKNOWN, not dead: a queued ticket is not abandoned", () => {
    const dir = tmpDir();
    const queued = { ticket: "me", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "k1", clone: "/c", by: { pid: process.pid, started: "Sat Nov  7 00:00:00 2026" }, state: "queued", jobs: 2 };
    writeQueue(dir, [holder(process.pid, startTime(process.pid)), queued]);
    const q = look("me", { dir, deps: { memory, probe: { alive: () => true, startTime: () => null } } });
    assert.equal(q.job.state, "queued", "a live waiter whose runner's start time cannot be read still waits");
    assert.equal(q.reaped.length, 0);
});

// THE FIELD ORDER OF `lstart` FOLLOWS THE SESSION'S LOCALE. macOS `ps` prints "Sun 22 Nov …" under an en_GB locale
// and "Sun Nov 22 …" under C/en_US, and sessions on one machine carry both. On 2026-11-22 every session's reap read
// the other sessions' tickets as a REUSED pid: queued tickets went `abandoned`, running jobs `lost`, and slots were
// freed under live suites. One reading is pinned to one locale, and the comparison no longer depends on the order.
test("startTime answers one form whatever the session's locale is", () => {
    const before = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, LC_TIME: process.env.LC_TIME };
    try {
        process.env.LANG = "en_GB.UTF-8"; delete process.env.LC_ALL; delete process.env.LC_TIME;
        const gb = startTime(process.pid);
        process.env.LANG = "en_US.UTF-8";
        const us = startTime(process.pid);
        assert.ok(gb && us, "both reads answer");
        assert.equal(gb, us, `one process read under two locales: ${JSON.stringify([gb, us])}`);
    } finally {
        for (const [k, v] of Object.entries(before)) { if (v == null) delete process.env[k]; else process.env[k] = v; }
    }
});

// THE CLOCK `lstart` PRINTS IS THE SESSION'S TZ AS WELL AS ITS LOCALE. `ps -o lstart=` prints LOCAL time; startTime
// pins LANG/LC_ALL/LC_TIME but not TZ, so one process reads `21:18:14` under TZ=UTC and `06:18:14` the NEXT DAY under
// TZ=Asia/Tokyo. Sessions carry both, and a record written under one zone is a REUSED pid to a read under the other:
// the same loss as the locale made on 2026-11-22 (queued tickets `abandoned`, running jobs `lost`, a slot freed under
// a live suite), from the same kind of inherited session state.
test("startTime answers one instant whatever the session's time zone is", () => {
    const before = process.env.TZ;
    try {
        process.env.TZ = "UTC";
        const utc = startTime(process.pid);
        process.env.TZ = "Asia/Tokyo";
        const tokyo = startTime(process.pid);
        assert.ok(utc && tokyo, "both reads answer");
        assert.equal(utc, tokyo, `one process read under two zones: ${JSON.stringify([utc, tokyo])}`);
    } finally {
        if (before == null) delete process.env.TZ; else process.env.TZ = before;
    }
});

test("a start time in the other session's field order is the same instant", () => {
    assert.equal(sameStart("Sun 22 Nov 13:45:20 2026", "Sun Nov 22 13:45:20 2026"), true);
    assert.equal(sameStart("Sat  7 Nov 00:00:00 2026", "Sat Nov  7 00:00:00 2026"), true, "a one-digit day, padded either way");
    assert.equal(sameStart("Sun 22 Nov 13:45:20 2026", "Sun 22 Nov 13:45:21 2026"), false, "a second later is another process");
    assert.equal(sameStart("Sun 22 Nov 13:45:20 2026", "Sun 22 Dec 13:45:20 2026"), false, "another month is another process");
    assert.equal(sameStart("garbage", "garbage"), true, "a shape it cannot parse is compared as it was");
    assert.equal(sameStart("garbage", "Sun Nov 22 13:45:20 2026"), false);
});

test("a queued ticket recorded under another session's locale is not abandoned", () => {
    const dir = tmpDir();
    const said = startTime(process.pid);
    const [dow, a, b, ...rest] = said.split(/\s+/);
    const other = [dow, b, a, ...rest].join(" ");   // the same instant in the other field order
    assert.notEqual(other, said, "the two orders are tellable apart before the fix");
    const queued = { ticket: "me", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "k1", clone: "/c", by: { pid: process.pid, started: other }, state: "queued", jobs: 2 };
    writeQueue(dir, [holder(process.pid, said), queued]);
    const q = look("me", { dir, deps: { memory, probe: { alive: () => true, startTime: () => said } } });
    assert.equal(q.job.state, "queued", "the same instant in the other field order is the same process");
    assert.equal(q.reaped.length, 0);
});

// A COPY FROM BEFORE 2026-11-22 compares start times as raw text. Under a locale other than the one it wrote under it
// reads every live job as a reused pid: on 2026-11-29 at 14:07:28Z one such read marked two running suites `lost` and
// three waiting tickets `abandoned`, and granted a run at .536 while both suites still held the machine. This copy
// cannot change that read; it records the parsed start time with each one it writes, and names the stale writer once.
test("staleStart: the shape a current copy writes is not a mark, the other locale's order is, and neither is a fixture", () => {
    assert.equal(staleStart("Sat Nov 29 14:07:28 2026"), false, "the canonical month-day form");
    assert.equal(staleStart("Sat Nov  7 00:00:00 2026"), false, "a one-digit day, space-padded by lstart");
    assert.equal(staleStart("Sat 29 Nov 14:07:28 2026"), true, "the day-month form en_GB's ps prints");
    assert.equal(staleStart("Sat  7 Nov 00:00:00 2026"), true, "the same, one-digit day");
    assert.equal(staleStart(null), false, "absent is not a mark");
    assert.equal(staleStart(""), false);
    assert.equal(staleStart("then"), false, "a test fixture is not a locale");
    assert.equal(staleStart("Sun Nov 29 2026"), false, "no time is no lstart at all");
});

test("staleWriter names the first record carrying a mark, in `started` or in a waiter's `by.started`", () => {
    assert.equal(staleWriter({ jobs: [holder(process.pid, "Sat Nov 29 14:07:28 2026")] }), null, "a clean queue has no mark");
    assert.deepEqual(staleWriter({ jobs: [holder(process.pid, "Sat 29 Nov 14:07:28 2026")] }), { ticket: "held", started: "Sat 29 Nov 14:07:28 2026" });
    const queued = { ticket: "me", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "k1", clone: "/c", by: { pid: 1, started: "Sat 29 Nov 14:07:28 2026" }, state: "queued", jobs: 2 };
    assert.deepEqual(staleWriter({ jobs: [holder(process.pid, startTime(process.pid)), queued] }), { ticket: "me", started: "Sat 29 Nov 14:07:28 2026" });
    assert.equal(staleWriter({}), null);
});

test("procLive with a startedKey compares the parsed forms: another locale's text keeps its process", () => {
    const key = startKey("Sat Nov 29 14:07:28 2026");
    const probe = (seen) => ({ alive: () => true, startTime: () => seen });
    assert.equal(procLive(1, "Sat 29 Nov 14:07:28 2026", probe("Sat Nov 29 14:07:28 2026"), key), true, "the same instant, told apart as text");
    assert.equal(procLive(1, null, probe("Sat Nov 29 14:07:28 2026"), key), true, "a record with only its key is still checked, not assumed dead");
    assert.equal(procLive(1, "Sat Nov 29 14:07:28 2026", probe("Sat Nov 29 14:07:29 2026"), key), false, "a second later is a reused pid");
    assert.equal(procLive(1, "Sat Nov 29 14:07:28 2026", probe(null), key), true, "an unreadable start time is unknown, not dead");
});

// #2207 ADDED `startedKey` WHILE `startTime` STILL PINNED ONLY THE LOCALE, so every key those copies wrote is the
// writer's LOCAL read, and under any other zone the pinned read alone makes a live job a REUSED pid. This copy keeps
// writing that key, so a copy from before it still reads what it always read, and writes `startedUtcKey` beside it:
// the same instant under the pin. A record with that key is compared under the pin ONLY — the inherited-zone read
// could match a pid reused at the recorded clock reading in another zone, which is exactly what the pin exists to
// refuse.
test("procLive reads a local key under the inherited zone, and a pinned key never from a second read", () => {
    // One instant, two zones: the pinned read and the zone the session inherited (here Tokyo).
    const utc = "Tue Dec  1 20:25:13 2026", local = "Wed Dec  2 05:25:13 2026";
    const probe = (u = utc, l = local) => ({ alive: () => true, startTime: () => u, startTimeLocal: () => l });
    assert.equal(procLive(1, local, probe(), startKey(local)), true, "a #2207 record's key is its local text: the inherited read matches");
    assert.equal(procLive(1, local, probe(), startKey(local), startKey(local)), false, "a record with the pin's key is compared under the pin: a matching local read must not rescue it");
    assert.equal(procLive(1, utc, probe(), startKey(local), startKey(utc)), true, "the pin's key that matches the pinned read is the process");
    assert.equal(procLive(1, "then", probe("Mon Jan  1 00:00:00 2001", "Mon Jan  1 09:00:00 2001"), startKey("Sat Nov 29 14:07:28 2026")), false, "neither read matches: a reused pid");
    assert.equal(procLive(1, local, { alive: () => true, startTime: () => utc }, startKey(local)), false, "no inherited read to take: the pinned mismatch stands");
});

test("a submit records the local read as `started` and both reads parsed, and the grant copies all three", () => {
    const utc = "Tue Dec  1 20:25:13 2026", local = "Wed Dec  2 05:25:13 2026", dir = tmpDir();
    // The probe answers the pinned instant: submit's own reap consults it before the grant, so a fake pid time alone
    // would abandon the ticket on the way in.
    const deps = { memory, startTime: () => utc, startTimeLocal: () => local, probe: { alive: () => true, startTime: () => utc } };
    const { ticket } = submit({ cmd: ["x"], mode: "attached", dir, deps, tree: tree() });
    const q = look(ticket, { dir, deps });
    assert.equal(q.job.state, "running");
    assert.deepEqual([q.job.by.started, q.job.by.startedKey, q.job.by.startedUtcKey], [local, startKey(local), startKey(utc)], "`started` and the local key are what a copy without the pin reads; the pinned key rides beside them");
    assert.deepEqual([q.job.started, q.job.startedKey, q.job.startedUtcKey], [local, startKey(local), startKey(utc)], "the grant copies all three onto the running job");
});

// THE UPGRADE IS TWO-WAY. A queue is shared by clones on both copies at once, so a record this copy writes must still
// read live to one that has not pulled: that copy compares its own INHERITED-zone read with `startedKey` and never looks
// at `startedUtcKey`. This row is main's `procLive` verbatim over a record this copy wrote.
test("a record this copy writes still reads live to a copy from before it", () => {
    const utc = "Tue Dec  1 20:25:13 2026", local = "Wed Dec  2 05:25:13 2026", dir = tmpDir();
    const deps = { memory, startTime: () => utc, startTimeLocal: () => local, probe: { alive: () => true, startTime: () => utc } };
    const { ticket } = submit({ cmd: ["x"], mode: "attached", dir, deps, tree: tree() });
    const j = look(ticket, { dir, deps }).job;
    const mainLive = (seen) => (j.startedKey != null && startKey(seen) != null ? startKey(seen) === j.startedKey : sameStart(seen, j.started));
    assert.equal(mainLive(local), true, "the inherited zone's read agrees with the key main compares");
    assert.equal(mainLive(utc), false, "and the pin's key does not stand in for it: those copies read local");
    // The copy from before #2207 has no key at all: the 11-22 one compares `started` through sameStart, the 11-18 one
    // compares it as text against its own unpinned `ps` read. Both need the record's `started` in the writer's zone.
    const before2207 = (seen) => j.started == null || sameStart(seen, j.started);
    assert.equal(before2207(local), true, "a pre-#2207 copy's unpinned read is the record's `started`");
    assert.equal(before2207(utc), false, "the pin's text is hours off from it, and would reap a live ticket");
    assert.equal(j.started, local, "the 11-18 copy compares the text exactly: an unpinned read of this pid is the same string");
});

// THE OTHER DIRECTION OF THE SAME REPAIR, OVER RECORDS THE REPAIRED WRITER ITSELF WROTE. It records `started` and its
// key in the zone it inherited, and `startedUtcKey` under the pin; a current copy reading in ANOTHER zone compares the
// pinned key, so neither the writer's offset nor the reader's can free a live slot. Real submits under a real zone
// change, so a writer that fills `startedUtcKey` from the local read fails here (the fixture version of this row could
// not: it hand-wrote the field).
test("a record the repaired writer wrote under one zone stays live when a copy in another zone reads it", () => {
    const before = process.env.TZ, dir = tmpDir();
    try {
        process.env.TZ = "Asia/Tokyo";
        // An attached submit: its granted record holds the one slot, so the second waits with its own `by` record.
        const first = submit({ cmd: ["x"], mode: "attached", dir, deps: { memory } }).ticket;
        const second = submit({ cmd: ["x"], mode: "attached", dir, deps: { memory } }).ticket;
        const tokyo = look(first, { dir, deps: { memory } }).job;
        assert.equal(tokyo.state, "running", "the first submit is granted");
        assert.equal(tokyo.started, startTimeLocal(process.pid), "it was written in the writer's zone");
        process.env.TZ = "America/New_York";
        assert.notEqual(startTimeLocal(process.pid), tokyo.started, "the reader is in another zone: its own read differs");
        assert.equal(look(first, { dir, deps: { memory } }).job.state, "running", "the pinned key names the live process from the reader's zone");
        assert.equal(look(second, { dir, deps: { memory } }).job.state, "queued", "and a waiting ticket keeps its place");
    } finally {
        if (before == null) delete process.env.TZ; else process.env.TZ = before;
    }
});

test("a reap names itself in the record it ends: the reaper's pid and script copy", () => {
    const dir = tmpDir(), dead = deadPid();
    const waiting = { ticket: "wait", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "k-wait", clone: "/c", by: { pid: dead, started: "Sat 29 Nov 14:07:28 2026" }, state: "queued", jobs: 2 };
    writeQueue(dir, [holder(dead, "Sat 29 Nov 14:07:28 2026"), waiting]);
    for (const j of [look("held", { dir }).job, look("wait", { dir }).job]) {
        assert.equal(j.reapedBy.pid, process.pid, "the record names the process whose reap ended it");
        assert.equal(j.reapedBy.script, SLOT, "and the copy it ran, so a stale clone's verdict can be traced to it");
        assert.ok(!Number.isNaN(Date.parse(j.reapedBy.at)), `with when: ${JSON.stringify(j.reapedBy)}`);
    }
});

test("the queue names a stale writer once per folder, and reaps the folder as ever", () => {
    const dir = tmpDir(), said = [];
    // The record holds the day-month form; the same instant read back in the canonical one is the same process.
    writeQueue(dir, [holder(process.pid, "Sat 29 Nov 14:07:28 2026")]);
    const deps = { memory, warn: (s) => said.push(s), probe: { alive: () => true, startTime: () => "Sat Nov 29 14:07:28 2026" } };
    const q = look("held", { dir, deps });
    assert.equal(q.job.state, "running", "the live holder is kept: the field order does not make it a reused pid");
    assert.equal(q.reaped.length, 0);
    look("held", { dir, deps });
    assert.equal(said.length, 1, `one line for one folder: ${JSON.stringify(said)}`);
    assert.match(said[0], /held's start time "Sat 29 Nov 14:07:28 2026" was written by a copy from before 2026-11-22/);
    assert.match(said[0], /A copy older than #2294 also keeps only the newest 20 finished records, by submission order, so it deletes records and logs this copy keeps/);
    assert.match(said[0], /an old copy prints 0 for grep -c sameStart scripts\/test-slot\.mjs, and 0 for grep -c PRUNE_AGE_MS scripts\/test-slot\.mjs/);
    // A clean folder says nothing.
    const clean = tmpDir(), quiet = [];
    writeQueue(clean, [holder(process.pid, "Sat Nov 29 14:07:28 2026")]);
    look("held", { dir: clean, deps: { ...deps, warn: (s) => quiet.push(s) } });
    assert.deepEqual(quiet, []);
});

// A RECORD THAT VANISHES INSIDE THE HOUR IS A FOREIGN PRUNE, AND THE QUEUE CAN NAME IT. This copy archives what it
// prunes (pruned.jsonl); a ticket whose footprint says it ended inside the hour and that is in neither the records
// nor the archive was removed by a copy older than #2294, whose prune keeps 20 by submission order and knows no hour
// (2026-12-08: a record eight minutes old was gone with its log before its waiter read it). Named once per folder,
// and the exit code is untouched.
test("the queue names a finished record it should still hold but does not: once per folder, never for its own prune", () => {
    const dir = tmpDir(), said = [], ended = new Date(Date.now() - 5 * 60_000).toISOString();
    writeQueue(dir, []);
    fs.writeFileSync(path.join(dir, "footprints.jsonl"), `${JSON.stringify({ at: ended, ticket: "gone", durationMs: 1000, exit: 0 })}\n`);
    const warn = (s) => said.push(s);
    look("gone", { dir, deps: { memory, warn } });
    look("gone", { dir, deps: { memory, warn } });
    assert.equal(said.length, 1, `one line for one folder: ${JSON.stringify(said)}`);
    assert.match(said[0], /the record of ticket gone, which ended 5m\d\ds ago, is gone from the queue/);
    assert.match(said[0], /older than #2294 deleted it: that copy keeps only the newest 20 finished records, by submission order, so a record that ended minutes ago can be deleted/);
    assert.match(said[0], /An old copy prints 0 for: grep -c PRUNE_AGE_MS scripts\/test-slot\.mjs/);
    // Archived by this copy: its own prune, not a loss.
    const kept = tmpDir(), quiet = [];
    writeQueue(kept, []);
    fs.writeFileSync(path.join(kept, "footprints.jsonl"), `${JSON.stringify({ at: ended, ticket: "gone" })}\n`);
    fs.writeFileSync(path.join(kept, "pruned.jsonl"), `${JSON.stringify({ ticket: "gone", endedAt: ended })}\n`);
    look("gone", { dir: kept, deps: { memory, warn: (s) => quiet.push(s) } });
    assert.deepEqual(quiet, []);
    // Ended outside the hour: any copy may prune it, so its absence says nothing about a stale one.
    const aged = tmpDir(), old = [];
    writeQueue(aged, []);
    fs.writeFileSync(path.join(aged, "footprints.jsonl"), `${JSON.stringify({ at: new Date(Date.now() - 2 * 60 * 60_000).toISOString(), ticket: "gone" })}\n`);
    look("gone", { dir: aged, deps: { memory, warn: (s) => old.push(s) } });
    assert.deepEqual(old, []);
});

// THE LOST-RECORD WARNING READS THE RECENT FOOTPRINTS, NOT ONLY THE NEWEST: a burst of short runs ends more than one
// between two reads, so a kept ticket's footprint above the lost one must not hide it.
test("the lost-record warning names a lost ticket whose footprint is not the newest", () => {
    const dir = tmpDir(), said = [], ended = new Date(Date.now() - 5 * 60_000).toISOString();
    writeQueue(dir, [finishedRec("kept", Date.now())]);
    fs.writeFileSync(path.join(dir, "footprints.jsonl"), `${JSON.stringify({ at: ended, ticket: "gone", durationMs: 1000, exit: 0 })}\n${JSON.stringify({ at: ended, ticket: "kept", durationMs: 1000, exit: 0 })}\n`);
    look("gone", { dir, deps: { memory, warn: (s) => said.push(s) } });
    assert.equal(said.length, 1, `the older lost footprint is named: ${JSON.stringify(said)}`);
    assert.match(said[0], /the record of ticket gone/);
});

// AND A FOOTPRINT WHOSE TICKET THE QUEUE STILL HOLDS IS NOT A LOSS: the record is where it should be.
test("a footprint whose ticket the queue still holds is not named as lost", () => {
    const dir = tmpDir(), said = [], ended = new Date(Date.now() - 5 * 60_000).toISOString();
    writeQueue(dir, [finishedRec("held", Date.now())]);
    fs.writeFileSync(path.join(dir, "footprints.jsonl"), `${JSON.stringify({ at: ended, ticket: "held", durationMs: 1000, exit: 0 })}\n`);
    look("held", { dir, deps: { memory, warn: (s) => said.push(s) } });
    assert.deepEqual(said, []);
});

// A VERDICT OF `lost` IS NOT A DEATH CERTIFICATE, AND A CURRENT COPY CAN SEE THE ERROR. The record keeps the pid and
// the start, so a read that finds the process ALIVE at that start has found a foreign reader's mistake — the
// 2026-11-29 14:07:28Z shape, where a copy from before 2026-11-22 compared raw text and marked two live suites lost.
// Left `lost`, the memory is counted as free and the queue admits runs underneath the live suite; the record is
// reap-written (no `durationMs`), and that is the one a read may put back. A `finish`-written `lost` says the runner
// itself reported the end, and is never restored.
test("a job marked lost whose process is provably the same one still running is put back", () => {
    const dir = tmpDir(), started = startTime(process.pid);
    writeQueue(dir, [holder(process.pid, started, { state: "lost", endedAt: new Date().toISOString(), exit: null })]);
    const q = look("held", { dir });
    assert.equal(q.job.state, "running", "the process is alive at its recorded start: a foreign reader's `lost`, not a death");
});
// THE OTHER TWO KINDS OF `lost` ARE NOT OURS TO UNDO. A `finish`-written lost is the runner's own report of the end, and
// carries `durationMs`; and a record whose pid is alive at a DIFFERENT start names a reused pid, not this process.
test("a lost the runner's finish wrote is its report, and is not restored", () => {
    const dir = tmpDir();
    writeQueue(dir, [holder(process.pid, startTime(process.pid), { state: "lost", endedAt: new Date().toISOString(), exit: null, durationMs: 5_000 })]);
    assert.equal(look("held", { dir }).job.state, "lost");
});

test("a lost whose pid is alive at another start is a reused pid, and is not restored", () => {
    const dir = tmpDir();
    writeQueue(dir, [holder(process.pid, "Mon Jan  1 00:00:00 2001", { state: "lost", endedAt: new Date().toISOString(), exit: null })]);
    assert.equal(look("held", { dir }).job.state, "lost");
});

// THE UPGRADE: A QUEUE WRITTEN BY THE OLD CODE UNDER A NON-UTC ZONE. Every record from before the zone pin holds the
// writer's local time and no `startedKey`, so the new code's pinned read is hours off. It reads once more under the zone
// it inherited, which in the session that upgrades is the writer's own zone: a live job stays running, and a dead one
// is still reaped (the second read must not resurrect it).
test("a queue written under a non-UTC zone, read after the upgrade: live stays running, dead is reaped", () => {
    const before = process.env.TZ, dir = tmpDir(), dead = deadPid();
    try {
        process.env.TZ = "Asia/Tokyo";
        const started = startTimeLocal(process.pid);   // what the old code recorded: local time, no startedKey
        assert.ok(started, "the old code's read answers");
        assert.notEqual(started, startTime(process.pid), "the fixture is from another zone: the pinned read differs");
        writeQueue(dir, [holder(process.pid, started), holder(dead, started, { ticket: "gone" })]);
        assert.equal(look("held", { dir }).job.state, "running", "the writer's zone is the reader's inherited zone");
        assert.equal(look("gone", { dir }).job.state, "lost", "a dead pid stays dead under the second read");
    } finally {
        if (before == null) delete process.env.TZ; else process.env.TZ = before;
    }
});

// THE UPGRADE ACROSS THE OTHER COPY IN THE FIELD: main since #2207 writes `startedKey`, parsed from its LOCAL read, and
// none beside it. Under this copy's pin every such key is the writer's offset away from the read, so a first puller on
// a CET machine frees every slot a main clone still holds unless a key without a pinned twin is compared against the
// inherited zone. A dead pid stays dead under that second read; and a record carrying the pin's key is compared under
// the pin only, never rescued by a local read that happens to match.
test("a running record whose startedKey is a main copy's local read is live; a dead pid stays lost", () => {
    const before = process.env.TZ, dir = tmpDir(), dead = deadPid();
    try {
        process.env.TZ = "Asia/Tokyo";
        const started = startTimeLocal(process.pid);   // what main's copy records: local time, parsed, no pinned twin
        assert.notEqual(startTime(process.pid), started, "the fixture is from another zone: the pinned read differs");
        const key = startKey(started);
        assert.ok(key, "main's record parses");
        writeQueue(dir, [
            holder(process.pid, started, { startedKey: key }),
            holder(dead, started, { startedKey: key, ticket: "gone" }),
            holder(process.pid, started, { startedKey: key, startedUtcKey: key, ticket: "pinned" }),   // names another instant under the pin
        ]);
        assert.equal(look("held", { dir }).job.state, "running", "the key alone is the writer's local read, and this read inherits its zone");
        assert.equal(look("gone", { dir }).job.state, "lost", "a dead pid stays dead under the second read");
        assert.equal(look("pinned", { dir }).job.state, "lost", "a pinned key is compared under the pin only: the matching local text is not consulted");
    } finally {
        if (before == null) delete process.env.TZ; else process.env.TZ = before;
    }
});

// THE RESTORE IS FOR A REAP-WRITTEN `lost` AND NOTHING ELSE. Its condition reads `j.state === "lost"` beside "no
// `durationMs`"; drop the state half and every finished record with a pid still alive at its start — `done`, the common
// one — is put back running on the next read, holding a slot forever. This row goes red if the state check widens.
test("the restore touches only a lost: a done record with a live pid and no duration is left alone", () => {
    const dir = tmpDir();
    writeQueue(dir, [holder(process.pid, startTime(process.pid), { state: "done", exit: 0, endedAt: new Date().toISOString() })]);
    assert.equal(look("held", { dir }).job.state, "done");
});

// --- pruning: a finished record and its log survive by AGE and by END order, not submission order ---

/** A record of a job that ended at `at`, in the shape `finish` keeps, so a pass's prune can be watched. */
const finishedRec = (ticket, at, extra = {}) => ({ ticket, mode: "detached", kind: "unit", cmd: ["x"], cwd: "/", key: `k-${ticket}`, clone: "/c", state: "done", exit: 0, endedAt: new Date(at).toISOString(), durationMs: 60_000, jobs: 1, ...extra });
/** Give `rec` a log file on disk, so a surviving record can be seen to keep it. */
const logOf = (dir, rec) => { rec.log = path.join(dir, `${rec.ticket}.log`); fs.writeFileSync(rec.log, "x"); return rec; };

// On 2026-12-07 the queue dropped seven to nine finished tickets from `wait`: `reap` pruned every non-live record beyond
// the newest KEEP_DONE (20) in SUBMISSION order, and a long suite submitted before a batch of short ones is the OLDEST
// in that order while being the NEWEST end. Its own finish runs the pass that deletes it, so `wait` found no record at
// all. End order decides which 20, and an hour on the clock decides whether any may go.
test("a job submitted before twenty short ones that finishes LAST keeps its record and its log", () => {
    const dir = tmpDir(), now = Date.now();
    // The shorts ended 2h..1h41m ago (past the hour, so the oldest of them may go); the long job just now.
    const shorts = Array.from({ length: 20 }, (_, i) => finishedRec(`s${String(i + 1).padStart(2, "0")}`, now - 120 * 60_000 + i * 60_000));
    const long = finishedRec("long", now - 30_000);
    for (const r of [long, ...shorts]) logOf(dir, r);
    writeQueue(dir, [long, ...shorts]);
    assert.equal(look("long", { dir }).job?.state, "done", "the long job's record survives the pass that ends it");
    assert.ok(fs.existsSync(long.log), "and so does its log");
    assert.equal(look("s01", { dir }).job, null, "the earliest ENDED record is the one beyond the newest 20");
    assert.equal(fs.existsSync(shorts[0].log), false, "its log goes with it");
    assert.equal(look("s20", { dir }).job?.state, "done", "the newest stays");
    // The records the count KEEPS keep their logs too: a prune that deletes the log of every record past the hour,
    // whatever the count says, empties these while their records survive, and no row above would notice.
    for (const r of shorts.slice(1)) assert.ok(fs.existsSync(r.log), `${r.ticket} is kept, so its log is kept`);
});

test("a finished record younger than an hour is never pruned, however many finished after it", () => {
    const dir = tmpDir(), now = Date.now();
    // 25 records, all ended between 59 and 35 minutes ago: five beyond the count, none old enough to go.
    const recs = Array.from({ length: 25 }, (_, i) => finishedRec(`t${String(i).padStart(2, "0")}`, now - 59 * 60_000 + i * 60_000));
    for (const r of recs) logOf(dir, r);
    writeQueue(dir, recs);
    for (const r of recs) {
        assert.equal(look(r.ticket, { dir }).job?.ticket, r.ticket, `${r.ticket} ended ${Math.round((now - Date.parse(r.endedAt)) / 60_000)} min ago: kept`);
        assert.ok(fs.existsSync(r.log), `and its log, ${r.ticket}`);
    }
});

test("a record past the hour AND beyond the newest twenty is pruned; inside either bound, kept", () => {
    const dir = tmpDir(), now = Date.now();
    const old = logOf(dir, finishedRec("old", now - 2 * 60 * 60_000));
    const fresh = Array.from({ length: 20 }, (_, i) => logOf(dir, finishedRec(`f${String(i).padStart(2, "0")}`, now - 30 * 60_000 + i * 60_000)));
    writeQueue(dir, [old, ...fresh]);
    assert.equal(look("old", { dir }).job, null, "two hours old and beyond the count: pruned");
    assert.equal(fs.existsSync(old.log), false, "its log too");
    // Not deleted, ARCHIVED: a waiter that arrives after the prune can still read what the run said, and the index
    // line is what tells this copy's own prune from a record a foreign copy removed (warnLost).
    assert.equal(fs.readFileSync(path.join(dir, "pruned", "old.log"), "utf8"), "x", "the log is in the archive");
    const index = fs.readFileSync(path.join(dir, "pruned.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(index.length, 1, "one index line per pruned record");
    assert.equal(index[0].ticket, "old");
    assert.equal(index[0].endedAt, old.endedAt, "naming when it ended");
    assert.equal(index[0].prunedBy.pid, process.pid, "and which copy pruned it");
    for (const r of fresh) assert.equal(look(r.ticket, { dir }).job?.ticket, r.ticket, `${r.ticket} is within the count and the hour`);
    // Age alone never prunes: twenty records all older than an hour are the newest twenty, and stay.
    const dir2 = tmpDir(), olds = Array.from({ length: 20 }, (_, i) => logOf(dir2, finishedRec(`o${i}`, now - 3 * 60 * 60_000 + i * 1000)));
    writeQueue(dir2, olds);
    assert.equal(look("o0", { dir: dir2 }).job?.ticket, "o0", "the oldest of the newest 20 is kept whatever its age");
    // Kept by the count past the hour is still kept: a prune that deletes every kept record's log once it is an hour
    // old leaves these records without their logs, and the row above only ever looked at the record.
    for (const r of olds) assert.ok(fs.existsSync(r.log), `${r.ticket} is inside the newest 20, so its log is kept`);
});

// THE ARCHIVE IS BOUNDED, OR THE PRUNE BECOMES A SECOND QUEUE. Every pruned log is kept for a waiter that arrives
// late, and a machine's day of runs must not pile up in `pruned/` forever: past ARCHIVE_KEEP the oldest logs and index
// lines go as a set, on the same reap that prunes. Ticket names lead with the timestamp, so name order is age order.
test("the prune archive is bounded: past ARCHIVE_KEEP the oldest logs and index lines go, the newest kept", () => {
    assert.ok(Number.isFinite(ARCHIVE_KEEP), `ARCHIVE_KEEP must be a finite count, or the fill loop below never ends: ${ARCHIVE_KEEP}`);
    const dir = tmpDir(), adir = path.join(dir, "pruned"), n = ARCHIVE_KEEP + 5;
    const name = (i) => `20261201T${String(i).padStart(6, "0")}-t${i}.log`;
    fs.mkdirSync(adir, { recursive: true });
    for (let i = 0; i < n; i += 1) fs.writeFileSync(path.join(adir, name(i)), "x");
    fs.writeFileSync(path.join(dir, "pruned.jsonl"), Array.from({ length: n }, (_, i) => `${JSON.stringify({ ticket: `t${i}` })}\n`).join(""));
    writeQueue(dir, []);
    look("anything", { dir });
    const logs = fs.readdirSync(adir).filter((f) => f.endsWith(".log")).sort();
    assert.equal(logs.length, ARCHIVE_KEEP, "the archive holds at most ARCHIVE_KEEP logs");
    assert.equal(logs[0], name(5), "the oldest five are gone, in name order");
    assert.equal(logs[logs.length - 1], name(n - 1), "the newest is kept");
    const index = fs.readFileSync(path.join(dir, "pruned.jsonl"), "utf8").trim().split("\n");
    assert.equal(index.length, ARCHIVE_KEEP, "the index is bounded with it, so readPruned cannot grow without end");
    assert.equal(JSON.parse(index[0]).ticket, "t5", "the oldest five lines went");
    assert.equal(JSON.parse(index[index.length - 1]).ticket, `t${n - 1}`);
});

// AN ARCHIVE THAT CANNOT BE WRITTEN KEEPS THE LOG: the prune's catch must not delete it, or the one thing the archive
// exists for — a late waiter's log — is gone precisely when the archive failed.
test("a prune whose archive cannot be written still removes the record and keeps the log on disk", () => {
    const dir = tmpDir(), now = Date.now();
    const old = logOf(dir, finishedRec("old", now - 2 * 60 * 60_000));
    const fresh = Array.from({ length: 20 }, (_, i) => logOf(dir, finishedRec(`f${String(i).padStart(2, "0")}`, now - 30 * 60_000 + i * 60_000)));
    fs.writeFileSync(path.join(dir, "pruned"), "a file where the archive directory should be");
    writeQueue(dir, [old, ...fresh]);
    assert.equal(look("old", { dir }).job, null, "the record is pruned as ever");
    assert.ok(fs.existsSync(old.log), "and the log the archive could not take stays where it was");
});

test("a record with no endedAt counts as old: beyond the newest twenty it is pruned, whatever the other records' age", () => {
    const dir = tmpDir(), now = Date.now();
    const undated = logOf(dir, finishedRec("undated", now));
    delete undated.endedAt;
    const fresh = Array.from({ length: 20 }, (_, i) => logOf(dir, finishedRec(`f${String(i).padStart(2, "0")}`, now - 20 * 60_000 + i * 60_000)));
    writeQueue(dir, [undated, ...fresh]);
    assert.equal(look("undated", { dir }).job, null, "no endedAt sorts before every endedAt, and is old enough to go");
    assert.equal(fs.existsSync(undated.log), false, "its log too");
    for (const r of fresh) assert.equal(look(r.ticket, { dir }).job?.ticket, r.ticket, `${r.ticket} is within the hour and the count`);
});

// The pass that MARKS an ending is the pass that used to prune it: a running job whose process is gone is reaped to
// `lost` with `endedAt` now, and while it was beyond the count in submission order the same `reap` deleted it before
// anyone could read the verdict. At this head the END-ORDER SORT is what keeps the record (it just ended, so it is
// among the newest twenty); the hour is what holds it when twenty other records carry a LATER `endedAt` — a writer's
// clock ahead of this one puts the fresh reap outside the newest twenty. Either way the record outlives the pass, which
// the wrong-`lost` restore path on a later read needs.
test("a run a reap marks lost this pass is not pruned by the same pass", () => {
    const dir = tmpDir(), now = Date.now(), dead = deadPid();
    const shorts = Array.from({ length: 20 }, (_, i) => finishedRec(`f${String(i).padStart(2, "0")}`, now - 20 * 60_000 + i * 60_000));
    writeQueue(dir, [holder(dead, "Sat Nov  7 00:00:00 2026"), ...shorts]);
    const q = look("held", { dir });
    assert.equal(q.reaped.length, 1, "the dead holder is reaped");
    assert.equal(q.job?.state, "lost", "and its record survives the pass that marked it");
    assert.equal(q.job.reapedBy.pid, process.pid, "so the verdict can be read at all");
});

test("wait names the ending of a ticket whose record was pruned, from its footprint", async () => {
    const dir = tmpDir(), at = new Date(Date.now() - 150 * 60_000).toISOString();
    fs.mkdirSync(dir, { recursive: true });
    const line = (ticket, extra) => JSON.stringify({ at, kind: "unit", jobs: 2, peakRss: 2 * GB, perWorker: GB, runs: 1, durationMs: 45 * 60_000, ticket, ...extra });
    fs.writeFileSync(path.join(dir, "footprints.jsonl"), `${line("pruned", { exit: 1 })}\n${line("silent", {})}\n${line("archived", { exit: 0 })}\n`);
    fs.writeFileSync(path.join(dir, "pruned.jsonl"), `${JSON.stringify({ ticket: "archived", endedAt: at })}\n${JSON.stringify({ ticket: "archived-nofoot", endedAt: at })}\n`);
    await assert.rejects(waitFor("pruned", { dir }), /no ticket pruned: it finished 150m\d+s ago after 45 min with exit 1, and the queue pruned its record \(finished records are kept an hour, and the newest 20 finished\)$/);
    await assert.rejects(waitFor("silent", { dir }), /no ticket silent: it finished 150m\d+s ago after 45 min \(its footprint records no exit\), and the queue pruned its record/, "a footprint from before the exit was recorded says so, rather than guessing");
    await assert.rejects(waitFor("archived", { dir }), /no ticket archived: it finished 150m\d+s ago after 45 min with exit 0, and the queue pruned its record \(finished records are kept an hour, and the newest 20 finished\); its log is archived at pruned\/archived\.log$/, "a record in the archive says where its log went");
    await assert.rejects(waitFor("archived-nofoot", { dir }), /no ticket archived-nofoot \(finished jobs are kept for the last 20\); its log is archived at pruned\/archived-nofoot\.log$/, "an archived ticket with no footprint line still says where its log went");
    await assert.rejects(waitFor("never", { dir }), /no ticket never \(finished jobs are kept for the last 20\)$/);
});

// --- after a run dies by a signal: one run, not a wave ---

/** A reading with room for three 2-worker runs (4 GB each) above the reserve, and a price that takes 4 GB a run. */
const waveDeps = (extra = {}) => ({ memory: () => ({ available: 24 * GB, total: 32 * GB, perWorker: 2 * GB, cap: 2, cores: 15 }), resident: () => 0, startTime: () => startTime(process.pid), maxRuns: 3, ...extra });
/** A record of a run that ended a moment ago, in the shape the queue writes for each ending. */
const endedRec = (state, exit) => ({ ticket: "gone", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "kg", clone: "/c", by: { pid: 424242, started: "then" }, state, exit, jobs: 4, grantedAt: new Date(Date.now() - 60_000).toISOString(), endedAt: new Date().toISOString(), sizing: { base: 0, slope: GB } });
/** Three queued attached runs, none of which is granted while `held` holds the room. */
const threeQueued = (dir, deps, held) => {
    writeQueue(dir, [held]);
    return ["a", "b", "c"].map((c) => submit({ cmd: [c], mode: "attached", dir, deps, tree: tree() }).ticket);
};
const runningOf = (dir, deps, tickets) => tickets.filter((t) => look(t, { dir, deps }).job.state === "running").length;

// On 2026-11-28 at 09:44:20Z a malformed `pkill` (a subagent's `-f 0` matched every command line with a zero in it)
// SIGTERMed the machine's processes; the runs it killed ended with no exit code, and the queue, reading each death as
// freed room, granted four runs and 25 workers in nine seconds. A run that dies by a signal is not room.
test("a run that ended by a signal: the next pass starts ONE run, not a wave", () => {
    const held = () => holder(process.pid, startTime(process.pid), { sizing: { base: 14 * GB, slope: 0 } });
    // Killed: its runner reports no exit code, as `npm test` does when its workers are signalled.
    const dir = tmpDir(), deps = waveDeps(), tickets = threeQueued(dir, deps, held());
    assert.equal(runningOf(dir, deps, tickets), 0, "the holder takes the room, so the three wait");
    finish("held", null, { dir, deps });
    assert.equal(runningOf(dir, deps, tickets), 1, "one run starts, not three");
    assert.match(look(tickets[1], { dir, deps }).why ?? "", /ended by a signal/, "the waiting line says why");
    // Its own exit, room again: all three start, so the rule is keyed on the signal and not on a run having ended.
    const dir2 = tmpDir(), deps2 = waveDeps(), two = threeQueued(dir2, deps2, held());
    finish("held", 0, { dir: dir2, deps: deps2 });
    assert.equal(runningOf(dir2, deps2, two), 3, "a run that ended with its own exit cooling nothing");
});

test("only a signal death cools admission: an exit code, a cancel and a cap stop do not", () => {
    for (const [state, exit, want] of [["done", 0, 3], ["done", null, 1], ["lost", null, 1], ["cancelled", null, 3], ["timedout", null, 3], ["abandoned", null, 3]]) {
        const dir = tmpDir(), deps = waveDeps(), tickets = threeQueued(dir, deps, endedRec(state, exit));
        assert.equal(runningOf(dir, deps, tickets), want, `${state} with exit ${exit}`);
    }
});

test("a run dead inside its first second with no exit code is `lost`, not `done`, and writes no footprint", () => {
    const dir = tmpDir(), deps = waveDeps();
    const a = submit({ cmd: ["a"], mode: "attached", dir, deps, tree: tree() }).ticket;
    finish(a, null, { dir, deps, peak: 4 * GB });
    assert.equal(look(a, { dir, deps }).job.state, "lost", "a signal inside the first second is not a result");
    assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false);
    // A fast FAILURE is a result: exit 1 in under a second is `done`.
    const b = submit({ cmd: ["b"], mode: "attached", dir, deps, tree: tree() }).ticket;
    finish(b, 1, { dir, deps });
    assert.equal(look(b, { dir, deps }).job.state, "done");
});

test("exitOf: a spawned command's end is its code, or null when a signal ended it — never the wrapper's 128", () => {
    assert.equal(exitOf(0, null), 0);
    assert.equal(exitOf(2, null), 2);
    assert.equal(exitOf(null, "SIGTERM"), null, "a signalled child is not exit 128 to the record");
    assert.equal(exitOf(null, null), 1, "a child that ends with neither is a failure");
});

test("a run past its first second that a signal ended writes no footprint, while its own exit still measures", () => {
    const dir = tmpDir(), deps = waveDeps();
    const backdate = (t) => edit(dir, t, (j) => { j.grantedAt = new Date(Date.now() - 11_000).toISOString(); });
    const a = submit({ cmd: ["a"], mode: "attached", dir, deps, tree: tree() }).ticket;
    backdate(a);
    finish(a, null, { dir, deps, peak: 4 * GB });
    assert.deepEqual([look(a, { dir, deps }).job.state, look(a, { dir, deps }).job.exit], ["done", null], "a signal after its first second is still not a result");
    assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false, "a killed run measured what it held when it died, not what it costs");
    const b = submit({ cmd: ["b"], mode: "attached", dir, deps, tree: tree() }).ticket;
    backdate(b);
    finish(b, 3, { dir, deps, peak: 4 * GB });
    const foot = JSON.parse(fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim());
    assert.deepEqual([foot.ticket, foot.exit], [b, 3], "its own exit code still measures, and the footprint keeps it for a waiter whose record was pruned");
    const c = submit({ cmd: ["c"], mode: "attached", dir, deps, tree: tree() }).ticket;
    backdate(c);
    finish(c, 0, { dir, deps, peak: 4 * GB, overCap: true });
    assert.deepEqual([look(c, { dir, deps }).job.state, look(c, { dir, deps }).job.exit], ["done", 0]);
    assert.equal(fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim().split("\n").length, 1, "the same end with the memory cap hit in its grace is not measured");
});

// --- the queue's order ---

test("attached runs are granted in FIFO order, one at a time; the waiting line names the holder", () => {
    const dir = tmpDir(), deps = { memory, startTime: () => startTime(process.pid) };
    writeQueue(dir, [holder(process.pid, startTime(process.pid))]);
    const a = submit({ cmd: ["a"], mode: "attached", dir, deps, tree: tree() });
    const b = submit({ cmd: ["b"], mode: "attached", dir, deps, tree: tree() });
    let qa = look(a.ticket, { dir, deps }), qb = look(b.ticket, { dir, deps });
    assert.deepEqual([qa.job.state, qa.ahead, qb.job.state, qb.ahead], ["queued", 0, "queued", 1]);
    assert.match(waitingLine(qb), /^test-slot: waiting for pid \d+ \(\/other, x, 2 workers, held \d+s\) \(1 run at once already \(at most 1\)\); 1 ahead of you$/);
    finish("held", 0, { dir, deps });
    qa = look(a.ticket, { dir, deps }); qb = look(b.ticket, { dir, deps });
    assert.deepEqual([qa.job.state, qa.job.jobs, qb.job.state, qb.ahead], ["running", 4, "queued", 0]);
    finish(a.ticket, 0, { dir, deps });
    assert.equal(look(b.ticket, { dir, deps }).job.state, "running");
});

test("a queued attached run whose runner died is dropped, not granted", () => {
    const dir = tmpDir(), dead = deadPid();
    writeQueue(dir, [holder(process.pid, startTime(process.pid)), { ...holder(dead, "x"), ticket: "gone", state: "queued", pid: undefined }]);
    finish("held", 0, { dir, deps: { memory } });
    assert.equal(look("gone", { dir }).job.state, "abandoned");
});

test("a detached job is shared only while queued, and only for the same clone, command, head and tree", () => {
    const dir = tmpDir(), started = startTime(process.pid), deps = { memory, spawnJob: () => ({ pid: process.pid, started }), probe: { alive: (pid) => pid === process.pid, startTime: () => started, groupAlive: () => true } };
    writeQueue(dir, [holder(process.pid, startTime(process.pid))]);
    const one = submit({ cmd: ["npm", "test"], dir, deps, tree: tree() });
    assert.deepEqual(submit({ cmd: ["npm", "test"], dir, deps, tree: tree() }), { ticket: one.ticket, shared: true, reaped: [] });
    assert.equal(submit({ cmd: ["npm", "test"], dir, deps, tree: tree("d1") }).shared, false, "an edited tree is a new run");
    assert.equal(submit({ cmd: ["npm", "test"], dir, deps, tree: { ...tree(), head: "def" } }).shared, false, "another head is a new run");
    assert.equal(submit({ cmd: ["npm", "test"], dir, deps, tree: { ...tree(), clone: "/d" } }).shared, false, "another clone is a new run");
    assert.equal(submit({ cmd: ["npm", "test", "core"], dir, deps, tree: tree() }).shared, false);
    finish("held", 0, { dir, deps });
    assert.equal(look(one.ticket, { dir, deps }).job.state, "running");
    assert.equal(submit({ cmd: ["npm", "test"], dir, deps, tree: tree() }).shared, false, "once it runs, a new submit queues again");
});

// TWO SUBMITS THAT DIFFER ONLY IN AN E2E_* VARIABLE RUN DIFFERENT THINGS. The key carried clone, command, head and tree
// but not the environment, so a submit with E2E_MODEL=B joined a queued run of E2E_MODEL=A and answered B's question
// with A's result; the join line only said "the same tree and command". The environment a detached job is recorded with
// (`jobEnv`: the names and prefixes it is GIVEN) is part of what the run is.
test("a submit differing only in an environment variable a run reads is not shared", () => {
    const dir = tmpDir(), started = startTime(process.pid), deps = { memory, spawnJob: () => ({ pid: process.pid, started }), probe: { alive: (pid) => pid === process.pid, startTime: () => started, groupAlive: () => true } };
    writeQueue(dir, [holder(process.pid, startTime(process.pid))]);
    const a = submit({ cmd: ["npm", "test"], dir, deps, tree: tree(), env: { ...process.env, E2E_MODEL: "a" } });
    const b = submit({ cmd: ["npm", "test"], dir, deps, tree: tree(), env: { ...process.env, E2E_MODEL: "b" } });
    const c = submit({ cmd: ["npm", "test"], dir, deps, tree: tree(), env: { ...process.env, E2E_MODEL: "a" } });
    assert.notEqual(b.ticket, a.ticket, "a different model is a different run");
    assert.equal(c.ticket, a.ticket, "the same environment still shares");
    // The key is built from the RECORDED subset, not all of `env`: a variable the job is never given cannot change what it
    // runs. Hashing the whole environment would split every submit by whatever the caller's shell happens to hold.
    const d = submit({ cmd: ["npm", "test"], dir, deps, tree: tree(), env: { ...process.env, E2E_MODEL: "a", SOMETHING_UNRECORDED: "x" } });
    assert.equal(Object.hasOwn(jobEnv({ ...process.env, SOMETHING_UNRECORDED: "x" }), "SOMETHING_UNRECORDED"), false, "the fixture's variable is not one the job is given");
    assert.equal(d.ticket, a.ticket, "a variable the job is not given does not separate two otherwise same submits");
});

// --- detached jobs, with real processes ---

/** A command that waits for `file` to exist, then exits with `code`. */
const waitsFor = (file, code = 0) => [process.execPath, "-e", `const f=${JSON.stringify(file)};const t=setInterval(()=>{if(require("fs").existsSync(f)){clearInterval(t);process.exit(${code})}},20)`];
const quick = (code) => [process.execPath, "-e", `console.log("job says ${code}");process.exit(${code})`];

test("submit returns before the job runs; jobs run one at a time in order and record their exit codes", async () => {
    const dir = tmpDir(), gate = path.join(dir, "go");
    const a = submit({ cmd: waitsFor(gate), cwd: ROOT, dir });
    const b = submit({ cmd: quick(3), cwd: ROOT, dir });
    const c = submit({ cmd: quick(0), cwd: ROOT, dir });
    await until(() => look(a.ticket, { dir }).job.pid, 5000, "a to start");
    assert.equal(look(a.ticket, { dir }).job.state, "running", "a waits on its gate, so submit did not wait for it");
    assert.deepEqual([look(b.ticket, { dir }).job.state, look(c.ticket, { dir }).job.state], ["queued", "queued"]);
    fs.writeFileSync(gate, "");
    const jc = await waitFor(c.ticket, { dir, log: () => {} });
    const jb = look(b.ticket, { dir }).job, ja = look(a.ticket, { dir }).job;
    assert.deepEqual([ja.exit, jb.exit, jc.exit], [0, 3, 0]);
    assert.ok(ja.endedAt <= jb.grantedAt && jb.endedAt <= jc.grantedAt, "one at a time, in order");
    assert.match(fs.readFileSync(jb.log, "utf8"), /job says 3[\s\S]*test-slot: exit 3/);
    assert.equal(jb.head.length, 40, "the record names the head it ran at");
});

// A DETACHED JOB'S RECORD IS WRITTEN BY `spawnJob`, NOT BY `submit`, AND IT MUST CARRY THE SAME CLOCKS. Every row that
// reaches a grant stubs `spawnJob`, so a `started` or `startedKey` taken from the UTC read there passes all of them —
// and an unpulled clone in another zone would then compare its local read with a UTC text and reap every detached job
// this copy starts. A real child under a zone other than UTC, because with the local read the keys can differ.
test("a detached job records the local read, as its started and its key, and the pinned key beside them", async () => {
    const before = process.env.TZ, dir = tmpDir(), never = path.join(dir, "never");
    let ticket = null;
    try {
        process.env.TZ = "Asia/Tokyo";
        ticket = submit({ cmd: waitsFor(never), cwd: ROOT, dir }).ticket;
        await until(() => look(ticket, { dir }).job.pid, 5000, "the detached job to start");
        const j = look(ticket, { dir }).job;
        assert.notEqual(startTime(j.pid), startTimeLocal(j.pid), "the two zones disagree for this pid, so the keys can");
        assert.equal(j.started, startTimeLocal(j.pid), "`started` is the owner's own `ps` text, which a copy without a key compares as it stands");
        assert.deepEqual([j.startedKey, j.startedUtcKey], [startKey(startTimeLocal(j.pid)), startKey(startTime(j.pid))], "the key an unpulled copy compares is the local read; the pin's rides beside it");
    } finally {
        if (ticket) cancel(ticket, { dir });
        if (before == null) delete process.env.TZ; else process.env.TZ = before;
    }
});

test("a detached job outlives the process that submitted it", async () => {
    const dir = tmpDir(), env = { ...process.env, TEST_SLOT_DIR: dir };
    delete env.TEST_SLOT_TICKET;
    const r = spawnSync(process.execPath, [SLOT, "submit", "--", ...quick(5)], { cwd: ROOT, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const ticket = r.stdout.split("\n")[0].trim();
    const job = await waitFor(ticket, { dir, log: () => {} });
    assert.deepEqual([job.state, job.exit], ["done", 5]);
});

test("cancel: a queued job is taken out, a running one's process group is stopped and the next starts", async () => {
    const dir = tmpDir(), never = path.join(dir, "never");
    const a = submit({ cmd: waitsFor(never), cwd: ROOT, dir });
    const b = submit({ cmd: waitsFor(never), cwd: ROOT, dir });
    const c = submit({ cmd: quick(0), cwd: ROOT, dir });
    await until(() => look(a.ticket, { dir }).job.pid, 5000, "a to start");
    assert.equal(cancel(b.ticket, { dir }), "queued");
    const pid = look(a.ticket, { dir }).job.pid;
    assert.equal(cancel(a.ticket, { dir }), "running");
    await until(() => { try { process.kill(-pid, 0); return false; } catch { return true; } }, 5000, "a's process group to end");
    assert.equal(look(b.ticket, { dir }).job.state, "cancelled");
    assert.deepEqual([(await waitFor(c.ticket, { dir, log: () => {} })).exit], [0]);
});

// THE ROW WAITS ON THE QUEUE'S VISIBLE STATE, WITH ROOM FOR THREE DETACHED SPAWNS ON A STARVED RUNNER: it hit its
// old 10 s guard at 10 180 ms in CI (main run 48453135589). The file pins the poll interval at 50 ms; the row has
// no pin of its own (reviews-2: it passes 3 of 3 at the 2 s default too).
test("a running job killed from outside: a waiter's poll reclaims the slot and starts the next job", { timeout: 20_000 }, async (t) => {
    const dir = tmpDir(), never = path.join(dir, "never");
    const a = submit({ cmd: waitsFor(never), cwd: ROOT, dir });
    const b = submit({ cmd: quick(0), cwd: ROOT, dir });
    await until(() => look(a.ticket, { dir }).job.pid, 10_000, "a to start");
    const waiting = waitFor(b.ticket, { dir, log: () => {}, signal: t.signal });
    process.kill(-look(a.ticket, { dir }).job.pid, "SIGKILL");
    const jb = await waiting;
    assert.deepEqual([jb.state, jb.exit], ["done", 0]);
    assert.equal(look(a.ticket, { dir }).job.state, "lost");
});

test("a `run`-path child a signal ended is recorded with no exit code, and cools the next start", { timeout: 10_000 }, async () => {
    const dir = tmpDir(), env = { ...process.env, TEST_SLOT_DIR: dir };
    for (const k of ["TEST_SLOT_TICKET", "TEST_SLOT", "CI", "GITHUB_ACTIONS"]) delete env[k]; // each would skip the queue
    const r = spawnSync(process.execPath, [SLOT, "run", "--", process.execPath, "-e", "setTimeout(() => process.kill(process.pid, 'SIGTERM'), 1500)"], { cwd: ROOT, env, encoding: "utf8" });
    assert.equal(r.status, 128, "the wrapper still exits 128 for a signalled child");
    const [job] = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs;
    assert.deepEqual([job.mode, job.state, job.exit], ["attached", "done", null], "the RECORD is null; the cool-off keys on it");
    const gate = path.join(dir, "go");
    const a = submit({ cmd: waitsFor(gate), cwd: ROOT, dir });
    const b = submit({ cmd: quick(0), cwd: ROOT, dir });
    await until(() => look(a.ticket, { dir }).job.pid, 5000, "a to start");
    assert.equal(look(b.ticket, { dir }).job.state, "queued", "a signal just left: one run at a time");
    assert.match(look(b.ticket, { dir }).why ?? "", /ended by a signal/);
    fs.writeFileSync(gate, "");
    assert.equal((await waitFor(b.ticket, { dir, log: () => {} })).exit, 0);
});

test("a detached job a signal ended is recorded with no exit code, and its log says so", async () => {
    const dir = tmpDir();
    const killed = submit({ cmd: [process.execPath, "-e", "setTimeout(() => process.kill(process.pid, 'SIGTERM'), 1500)"], cwd: ROOT, dir });
    const job = await waitFor(killed.ticket, { dir, log: () => {} });
    assert.deepEqual([job.state, job.exit], ["done", null], "a signal is not a result");
    assert.match(fs.readFileSync(job.log, "utf8"), /test-slot: killed by SIGTERM: not a result/);
    assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false, "a killed run writes no footprint");
});

test("a detached job stopped by a SIGTERM from outside is not a pass, though its command catches it and exits 0: no exit code, no footprint, and it cools admission", async () => {
    const dir = tmpDir(), ready = path.join(dir, "ready");
    const catches = `process.on("SIGTERM",()=>process.exit(0));require("node:fs").writeFileSync(${JSON.stringify(ready)},"");setInterval(()=>{},1000)`;
    const { ticket } = submit({ cmd: [process.execPath, "-e", catches], cwd: ROOT, dir });
    await until(() => fs.existsSync(ready) && look(ticket, { dir }).job.pid, 5000, "the job to start");
    // Past MEASURE_MIN_MS, so only the missing exit code keeps it out of the footprints.
    edit(dir, ticket, (j) => { j.grantedAt = new Date(Date.now() - 11_000).toISOString(); });
    process.kill(look(ticket, { dir }).job.pid, "SIGTERM");
    const job = await waitFor(ticket, { dir, log: () => {} });
    assert.deepEqual([job.state, job.exit, job.stopState, job.termAt], ["done", null, undefined, undefined], "nothing recorded a stop, and exit 0 is not kept");
    assert.ok(job.durationMs >= 10_000 && job.peakRss > 0, "long enough and measured");
    assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false);
    assert.match(fs.readFileSync(job.log, "utf8"), /test-slot: stopped by SIGTERM: not a result\n/);
    const one = submit({ cmd: waitsFor(path.join(dir, "never")), cwd: ROOT, dir }), two = submit({ cmd: quick(0), cwd: ROOT, dir });
    try {
        await until(() => look(one.ticket, { dir }).job.pid, 5000, "the next job to start");
        const q = look(two.ticket, { dir });
        assert.equal(q.job.state, "queued", "a signal death cools admission to one run at a time");
        assert.match(q.why, /a run ended by a signal/);
    } finally { cancel(two.ticket, { dir }); cancel(one.ticket, { dir }); }
});

test("test.mjs inside a granted run is not queued behind it", async () => {
    const dir = tmpDir(), env = { ...process.env, TEST_SLOT_DIR: dir };
    delete env.TEST_SLOT_TICKET; delete env.TEST_SLOT_JOBS; delete env.CI; delete env.GITHUB_ACTIONS;
    // The outer run holds the slot; the inner test.mjs would wait for it forever if it queued.
    const outer = [SLOT, "run", "--", process.execPath, path.join(ROOT, "scripts", "test.mjs"), "--files", "no-such.test.mjs"];
    const r = await new Promise((res) => { const p = spawn(process.execPath, outer, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] }); let err = ""; p.stderr.on("data", (d) => (err += d)); const t = setTimeout(() => p.kill("SIGKILL"), 20_000); p.on("exit", (code) => { clearTimeout(t); res({ code, err }); }); });
    assert.equal(r.code, 1, r.err);
    assert.match(r.err, /no such test file\(s\): no-such\.test\.mjs/);
    assert.equal(r.err.match(/test-slot: \d+ workers?/g)?.length, 1, "one grant, the outer run's");
});

// --- process groups: a job's children end with it, and only its recorded group is signalled ---

const killIfSafe = (pid) => { if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } } };
const killGroupIfSafe = (pgid) => { if (safePgid(pgid)) { try { process.kill(-pgid, "SIGKILL"); } catch { /* gone */ } } };
const pgidOf = (pid) => Number(spawnSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
const cleanEnv = (dir) => { const env = { ...process.env, TEST_SLOT_DIR: dir }; for (const k of ["TEST_SLOT_TICKET", "TEST_SLOT", "CI", "GITHUB_ACTIONS", "TEST_SLOT_MAX_TIME"]) delete env[k]; return env; };
/** Start `test-slot.mjs run` in a child this test owns; resolves with its code and collected output. */
const runWrapper = (dir, cmd) => {
    const child = spawn(process.execPath, [SLOT, "run", "--", ...cmd], { cwd: ROOT, env: cleanEnv(dir), stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const exited = new Promise((resolve) => child.on("close", (code, signal) => resolve({ code, signal, out, err })));
    return { child, exited };
};

test("test.mjs exits after its supervised run instead of running the suite a second time outside the slot", { timeout: 20_000 }, async () => {
    const dir = tmpDir(), marker = path.join(dir, "ran"), once = `slot-once-${process.pid}-${Date.now()}.test.mjs`;
    const file = path.join(ROOT, "tests", once);
    fs.writeFileSync(file, `import { test } from "node:test";\nimport fs from "node:fs";\ntest("once", () => { fs.appendFileSync(process.env.SLOT_ONCE_MARKER, "ran\\n"); });\n`);
    try {
        const env = { ...cleanEnv(dir), SLOT_ONCE_MARKER: marker, TMPDIR: dir, BENCH_LEDGER_FILE: path.join(dir, "inner-ledger.json") };
        delete env.NODE_TEST_CONTEXT;
        const r = spawnSync(process.execPath, [path.join(ROOT, "scripts", "test.mjs"), "--files", once], { cwd: ROOT, env, encoding: "utf8", timeout: 15_000 });
        assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
        assert.ok(fs.existsSync(marker), `the one-test file ran (status ${r.status}):\n${r.stdout}\n${r.stderr}`);
        assert.equal(fs.readFileSync(marker, "utf8"), "ran\n", "the one-test file ran exactly once");
    } finally {
        try { fs.rmSync(file, { force: true }); } catch { /* gone */ }
    }
});

test("a detached job that exits leaving a child in its group does not end its ticket until the group is gone", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), childFile = path.join(dir, "child.pid");
    const runner = `const {spawn}=require("node:child_process");const fs=require("node:fs");const c=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});fs.writeFileSync(${JSON.stringify(childFile)},String(c.pid));process.exit(0);`;
    let pgid = null, child = null;
    try {
        const { ticket } = submit({ cmd: [process.execPath, "-e", runner], cwd: ROOT, dir });
        let job = null;
        await until(() => { job = look(ticket, { dir }).job; return job?.pid; }, 5000, "the job to start");
        pgid = job.pgid;
        assert.ok(Number.isInteger(pgid) && pgid === job.pid, "the detached leader records its own group");
        const done = await waitFor(ticket, { dir, log: () => {} });
        assert.deepEqual([done.state, done.exit], ["done", 0]);
        assert.ok(fs.existsSync(childFile), "the runner spawned its child");
        child = Number(fs.readFileSync(childFile, "utf8"));
        assert.throws(() => process.kill(child, 0), "the ticket ends only after the child is gone");
        await until(() => !groupAlive(pgid), 5000, "the group to be gone");
        assert.equal(groupAlive(pgid), false, "the group is gone");
    } finally {
        killGroupIfSafe(pgid); killIfSafe(child);
    }
});

test("cancel ends a detached job's whole group, including a child the runner spawned", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), childFile = path.join(dir, "child.pid"), ready = path.join(dir, "ready");
    const runner = `const {spawn}=require("node:child_process");const fs=require("node:fs");const c=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});fs.writeFileSync(${JSON.stringify(childFile)},String(c.pid));fs.writeFileSync(${JSON.stringify(ready)},"");setInterval(()=>{},1000);`;
    let pgid = null, child = null;
    try {
        const { ticket } = submit({ cmd: [process.execPath, "-e", runner], cwd: ROOT, dir });
        await until(() => fs.existsSync(ready), 5000, "the runner's child");
        child = Number(fs.readFileSync(childFile, "utf8"));
        const job = look(ticket, { dir }).job;
        pgid = job.pgid;
        assert.equal(pgid, job.pid, "detached leader records its group");
        assert.equal(cancel(ticket, { dir }), "running");
        await until(() => { const j = look(ticket, { dir }).job; let live = true; try { process.kill(child, 0); } catch { live = false; } return !live && j.state === "cancelled"; }, 5000, "cancel to end the child and the ticket");
        // The supervisor leads the group and exits just after it writes the ticket's end.
        await until(() => !groupAlive(pgid), 5000, "the supervisor to exit and leave the group empty");
        assert.equal(groupAlive(pgid), false);
    } finally {
        killGroupIfSafe(pgid); killIfSafe(child);
    }
});

test("cancel: a dead leader with a child still in its group keeps the ticket running until the child is gone", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), childFile = path.join(dir, "child.pid"), ready = path.join(dir, "ready"), childReady = path.join(dir, "child-ready");
    const childCode = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(childReady)},'');setInterval(()=>{},1000)`;
    const command = `const {spawn}=require("node:child_process");const fs=require("node:fs");const c=spawn(process.execPath,["-e",${JSON.stringify(childCode)}],{stdio:"ignore"});fs.writeFileSync(${JSON.stringify(childFile)},String(c.pid));fs.writeFileSync(${JSON.stringify(ready)},"");setInterval(()=>{},1000);`;
    let pgid = null, child = null;
    try {
        const { ticket } = submit({ cmd: [process.execPath, "-e", command], cwd: ROOT, dir });
        await until(() => fs.existsSync(ready), 5000, "the job's child");
        await until(() => fs.existsSync(childReady), 5000, "the child to install its SIGTERM handler");
        const job = look(ticket, { dir }).job;
        pgid = job.pgid; child = Number(fs.readFileSync(childFile, "utf8"));
        process.kill(job.pid, "SIGKILL");
        await until(() => { try { process.kill(job.pid, 0); return false; } catch { return true; } }, 5000, "the leader to die");
        assert.doesNotThrow(() => process.kill(child, 0), "the child lives while the leader is dead");
        assert.equal(cancel(ticket, { dir }), "running");
        assert.equal(look(ticket, { dir }).job.state, "running", "the ticket stays running while the child is alive");
        assert.doesNotThrow(() => process.kill(child, 0), "the child ignores SIGTERM and is still in its grace");
        killIfSafe(child); killGroupIfSafe(pgid);
        await until(() => look(ticket, { dir }).job.state === "cancelled", 5000, "the ticket to end once the group is gone");
    } finally {
        killGroupIfSafe(pgid); killIfSafe(child);
    }
});

test("cancel: an attached run's record ends cancelled, and its stderr says cancelled rather than stopped at its cap", { timeout: 15_000 }, async () => {
    const dir = tmpDir();
    let P = null, ticket = null, pgid = null;
    try {
        P = runWrapper(dir, [process.execPath, "-e", "setInterval(()=>{},1000)"]);
        await until(() => { const r = look(null, { dir }).running[0]; if (!r) return false; ticket = r.ticket; pgid = r.pgid; return true; }, 5000, "the attached run to be granted");
        assert.equal(cancel(ticket, { dir }), "running");
        await until(() => { const j = look(ticket, { dir }).job; return j && !["running", "queued"].includes(j.state); }, 5000, "the record to end");
        assert.equal(look(ticket, { dir }).job.state, "cancelled");
        const end = await P.exited;
        assert.match(end.err, /test-slot: cancelled: this run was cancelled/, end.err);
        assert.doesNotMatch(end.err, /passed its cap/, "a cancel is not reported as a cap stop");
    } finally {
        killGroupIfSafe(pgid);
        if (P) try { P.child.kill("SIGKILL"); } catch { /* gone */ }
    }
});

/** Start an attached supervisor with a --require hook that records every spawn() call, signal receipt, the 25 ms
 *  post-signal timer firing, and disconnect-handler installation; submit its attached ticket and return it granted. */
async function startAttachedSupervisor(dir, cmd, { deps = {} } = {}) {
    const hook = path.join(dir, "sup-hook.cjs"), ready = path.join(dir, "ready"), seenBase = path.join(dir, "seen-"), fired = path.join(dir, "sig-timer-fired"), spawnLog = path.join(dir, "spawns");
    fs.writeFileSync(hook, `const fs=require("node:fs");const cp=require("node:child_process"),sp=cp.ChildProcess.prototype.spawn;cp.ChildProcess.prototype.spawn=function(...a){try{fs.appendFileSync(${JSON.stringify(spawnLog)},"spawn\\n");}catch{}return sp.apply(this,a);};const on=process.on.bind(process);const st=globalThis.setTimeout;globalThis.setTimeout=function(fn,ms,...a){if(ms===25)return st(()=>{const r=fn();try{fs.writeFileSync(${JSON.stringify(fired)},"");}catch{}return r;},ms,...a);return st(fn,ms,...a);};for(const s of ["SIGINT","SIGTERM","SIGHUP"])on(s,()=>{try{fs.writeFileSync(${JSON.stringify(seenBase)}+s,"");}catch{}});process.on=function(ev,fn){const r=on(ev,fn);if(ev==="disconnect"){try{fs.writeFileSync(${JSON.stringify(ready)},"");}catch{}}return r;};`);
    const child = spawn(process.execPath, ["--require", hook, SLOT, "__supervise"], { cwd: ROOT, env: cleanEnv(dir), detached: true, stdio: ["ignore", "ignore", "pipe", "ipc"] });
    const pgid = child.pid;
    const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    await until(() => fs.existsSync(ready), 5000, "the supervisor to install its handlers");
    const started = startTimeLocal(child.pid);
    const identity = { pid: child.pid, pgid: child.pid, started, startedKey: startKey(started), startedUtcKey: startKey(startTime(child.pid)) };
    const ticket = submit({ cmd, cwd: ROOT, mode: "attached", env: cleanEnv(dir), dir, runner: identity, deps }).ticket;
    const granted = look(ticket, { dir }).job;
    return { child, pgid, exited, err: () => err, ticket, granted, ready, seenBase, fired, spawnLog };
}

test("a signal before go is remembered: go spawns nothing and the record ends cancelled", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), hook = path.join(dir, "sup-hook.cjs"), ready = path.join(dir, "ready"), seenBase = path.join(dir, "seen-"), fired = path.join(dir, "sig-timer-fired");
    const startedFile = path.join(dir, "command-started"), spawnLog = path.join(dir, "spawns");
    const cmd = [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(startedFile)},String(process.pid));setInterval(()=>{},1000);`];
    fs.writeFileSync(hook, `const fs=require("node:fs");const cp=require("node:child_process"),sp=cp.ChildProcess.prototype.spawn;cp.ChildProcess.prototype.spawn=function(...a){try{fs.appendFileSync(${JSON.stringify(spawnLog)},"spawn\\n");}catch{}return sp.apply(this,a);};const on=process.on.bind(process);const st=globalThis.setTimeout;globalThis.setTimeout=function(fn,ms,...a){if(ms===25)return st(()=>{const r=fn();try{fs.writeFileSync(${JSON.stringify(fired)},"");}catch{}return r;},ms,...a);return st(fn,ms,...a);};for(const s of ["SIGINT","SIGTERM","SIGHUP"])on(s,()=>{try{fs.writeFileSync(${JSON.stringify(seenBase)}+s,"");}catch{}});process.on=function(ev,fn){const r=on(ev,fn);if(ev==="disconnect"){try{fs.writeFileSync(${JSON.stringify(ready)},"");}catch{}}return r;};`);
    let child = null, pgid = null, ticket = null;
    try {
        child = spawn(process.execPath, ["--require", hook, SLOT, "__supervise"], { cwd: ROOT, env: cleanEnv(dir), detached: true, stdio: ["ignore", "ignore", "pipe", "ipc"] });
        pgid = child.pid;
        const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
        let err = "";
        child.stderr.on("data", (d) => (err += d));
        await until(() => fs.existsSync(ready), 5000, "the supervisor to install its handlers");
        const started = startTimeLocal(child.pid);
        const identity = { pid: child.pid, pgid: child.pid, started, startedKey: startKey(started), startedUtcKey: startKey(startTime(child.pid)) };
        ticket = submit({ cmd, cwd: ROOT, mode: "attached", env: cleanEnv(dir), dir, runner: identity }).ticket;
        const granted = look(ticket, { dir }).job;
        assert.equal(granted?.state, "running", "the attached ticket is granted to the supervisor");
        assert.equal(cancel(ticket, { dir }), "running");
        await until(() => fs.existsSync(seenBase + "SIGTERM"), 5000, "the supervisor to handle SIGTERM before go");
        await until(() => fs.existsSync(fired), 5000, "the supervisor's post-signal timer to fire before go");
        child.send({ type: "go", ticket, dir, cmd, cwd: ROOT, jobs: granted.jobs });
        await until(() => fs.existsSync(startedFile) || !["running", "queued"].includes(look(ticket, { dir }).job?.state ?? "queued"), 5000, "the ticket to end, or a command to start");
        const spawns = fs.existsSync(spawnLog) ? fs.readFileSync(spawnLog, "utf8").split("\n").filter(Boolean).length : 0;
        assert.equal(spawns, 0, "the supervisor called spawn() no times");
        assert.equal(fs.existsSync(startedFile), false, "no command process ever existed");
        assert.equal(look(ticket, { dir }).job.state, "cancelled");
        const end = await exited;
        assert.equal(end.code, 143, `${JSON.stringify(end)} ${err}`);
    } finally {
        killGroupIfSafe(pgid);
        if (child?.pid) try { process.kill(child.pid, "SIGKILL"); } catch { /* gone */ }
    }
});

for (const [sig, want] of [["SIGTERM", 143], ["SIGINT", 130], ["SIGHUP", 129]]) {
    test(`a ${sig} straight to the supervisor before go: go spawns nothing, the record ends cancelled and it exits ${want}`, { timeout: 15_000 }, async () => {
        const dir = tmpDir(), startedFile = path.join(dir, "command-started");
        const cmd = [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(startedFile)},String(process.pid));setInterval(()=>{},1000);`];
        let sup = null;
        try {
            sup = await startAttachedSupervisor(dir, cmd);
            assert.equal(sup.granted?.state, "running", "the attached ticket is granted to the supervisor");
            process.kill(sup.child.pid, sig);
            await until(() => fs.existsSync(sup.seenBase + sig), 5000, `the supervisor's hook to see ${sig} before go`);
            await until(() => fs.existsSync(sup.fired), 5000, "the supervisor's post-signal timer to fire before go");
            sup.child.send({ type: "go", ticket: sup.ticket, dir, cmd, cwd: ROOT, jobs: sup.granted.jobs });
            await until(() => fs.existsSync(sup.spawnLog) || fs.existsSync(startedFile) || !["running", "queued"].includes(look(sup.ticket, { dir }).job?.state ?? "queued"), 5000, "the ticket to end, or a command to start");
            const spawns = fs.existsSync(sup.spawnLog) ? fs.readFileSync(sup.spawnLog, "utf8").split("\n").filter(Boolean).length : 0;
            assert.equal(spawns, 0, "the supervisor called spawn() no times");
            assert.equal(fs.existsSync(startedFile), false, "no command process ever existed");
            const end = await sup.exited;
            assert.deepEqual([look(sup.ticket, { dir }).job.state, end.code], ["cancelled", want], `${JSON.stringify(end)} ${sup.err()}`);
        } finally {
            killGroupIfSafe(sup?.pgid);
            if (sup?.child?.pid) try { process.kill(sup.child.pid, "SIGKILL"); } catch { /* gone */ }
        }
    });
}

test("two signals straight to the supervisor before go: exit follows the last signal", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), startedFile = path.join(dir, "command-started");
    const cmd = [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(startedFile)},String(process.pid));setInterval(()=>{},1000);`];
    let sup = null;
    try {
        sup = await startAttachedSupervisor(dir, cmd);
        assert.equal(sup.granted?.state, "running", "the attached ticket is granted to the supervisor");
        process.kill(sup.child.pid, "SIGINT");
        await until(() => fs.existsSync(sup.seenBase + "SIGINT"), 5000, "the supervisor's hook to see SIGINT before go");
        await until(() => fs.existsSync(sup.fired), 5000, "the supervisor's post-signal timer to fire after SIGINT");
        fs.rmSync(sup.fired, { force: true });
        process.kill(sup.child.pid, "SIGTERM");
        await until(() => fs.existsSync(sup.seenBase + "SIGTERM"), 5000, "the supervisor's hook to see SIGTERM before go");
        await until(() => fs.existsSync(sup.fired), 5000, "the supervisor's post-signal timer to fire after SIGTERM");
        sup.child.send({ type: "go", ticket: sup.ticket, dir, cmd, cwd: ROOT, jobs: sup.granted.jobs });
        await until(() => fs.existsSync(sup.spawnLog) || fs.existsSync(startedFile) || !["running", "queued"].includes(look(sup.ticket, { dir }).job?.state ?? "queued"), 5000, "the ticket to end, or a command to start");
        const spawns = fs.existsSync(sup.spawnLog) ? fs.readFileSync(sup.spawnLog, "utf8").split("\n").filter(Boolean).length : 0;
        assert.equal(spawns, 0, "the supervisor called spawn() no times");
        assert.equal(fs.existsSync(startedFile), false, "no command process ever existed");
        const end = await sup.exited;
        assert.deepEqual([look(sup.ticket, { dir }).job.state, end.code], ["cancelled", 143], `${JSON.stringify(end)} ${sup.err()}`);
    } finally {
        killGroupIfSafe(sup?.pgid);
        if (sup?.child?.pid) try { process.kill(sup.child.pid, "SIGKILL"); } catch { /* gone */ }
    }
});

test("a queued attached acquire aborted through its signal cancels the ticket and its supervisor exits 0", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), never = path.join(dir, "never"), marker = path.join(dir, "command-ran"), exitFile = path.join(dir, "sup-exit"), hook = path.join(dir, "exit-hook.cjs");
    fs.writeFileSync(hook, `process.on("exit",(code)=>{try{require("node:fs").writeFileSync(${JSON.stringify(exitFile)},String(code));}catch{}});`);
    const a = submit({ cmd: waitsFor(never), cwd: ROOT, dir });
    const controller = new AbortController();
    let supPid = null, pgid = null;
    try {
        await until(() => { const j = look(a.ticket, { dir }).job; pgid = j?.pgid; return j?.pid; }, 5000, "the occupant to run");
        const acquiring = acquire({ cmd: [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(marker)},"ran")`], env: { ...cleanEnv(dir), NODE_OPTIONS: `--require ${hook}` }, log: () => {}, signal: controller.signal }).then(() => ({ ok: true }), (err) => ({ err }));
        let ticket = null;
        await until(() => { const q = look(null, { dir }).queued.find((j) => j.mode === "attached"); if (!q) return false; ticket = q.ticket; supPid = q.by?.pid; return true; }, 5000, "the attached acquire to queue behind the occupant");
        assert.equal(look(ticket, { dir }).job.state, "queued");
        const reason = new Error("stop waiting");
        controller.abort(reason);
        const got = await acquiring;
        assert.equal(got.err, reason, "acquire throws the abort reason");
        await until(() => { try { process.kill(supPid, 0); return false; } catch { return true; } }, 5000, "the supervisor to exit 0 after disconnect");
        const rec = look(ticket, { dir }).job;
        assert.deepEqual([rec.state, rec.exit], ["cancelled", null], "the queued ticket is cancelled with no exit");
        assert.equal(fs.readFileSync(exitFile, "utf8"), "0", "the supervisor exits 0 on disconnect before go");
        assert.equal(fs.existsSync(marker), false, "the queued command never ran");
    } finally {
        cancel(a.ticket, { dir });
        await until(() => !["running", "queued"].includes(look(a.ticket, { dir }).job?.state ?? "done"), 5000, "the occupant to stop").catch(() => {});
        killGroupIfSafe(pgid);
        if (supPid) killIfSafe(supPid);
    }
});

test("a leader killed with SIGKILL and its child still alive: the next reap ends the child", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), childFile = path.join(dir, "cmd.pid");
    const command = `require("fs").writeFileSync(${JSON.stringify(childFile)},String(process.pid));setInterval(()=>{},1000);`;
    let pgid = null, child = null;
    try {
        const { ticket } = submit({ cmd: [process.execPath, "-e", command], cwd: ROOT, dir });
        let job = null;
        await until(() => { job = look(ticket, { dir }).job; return job?.pid && fs.existsSync(childFile); }, 5000, "the job and its command");
        pgid = job.pgid;
        child = Number(fs.readFileSync(childFile, "utf8"));
        assert.ok(Number.isInteger(pgid) && pgid === job.pid, "new record carries pgid");
        process.kill(job.pid, "SIGKILL");
        assert.doesNotThrow(() => process.kill(child, 0), "the child lives while the leader is dead");
        await until(() => { const q = look(ticket, { dir }); let live = true; try { process.kill(child, 0); } catch { live = false; } return !live && q.job.state === "lost"; }, 5000, "the next reap to end the child");
        assert.equal(groupAlive(pgid), false, "group gone");
    } finally {
        killGroupIfSafe(pgid); killIfSafe(child);
    }
});

test("reap stops a running record's group when no process has pid == pgid: the living members are the original ones", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), childFile = path.join(dir, "child.pid");
    const leaderScript = `const {spawn}=require("node:child_process");const fs=require("node:fs");const c=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});fs.writeFileSync(${JSON.stringify(childFile)},String(c.pid));process.exit(0);`;
    let leaderPid = null, child = null;
    try {
        const leader = spawn(process.execPath, ["-e", leaderScript], { detached: true, stdio: "ignore" });
        leaderPid = leader.pid;
        await new Promise((r) => leader.once("exit", r));
        await until(() => written(childFile), 5000, "the surviving child");
        child = Number(fs.readFileSync(childFile, "utf8"));
        assert.doesNotThrow(() => process.kill(-leaderPid, 0), "the group still has the child");
        assert.throws(() => process.kill(leaderPid, 0), "no process has pid == pgid");
        writeQueue(dir, [{ ticket: "old-running", mode: "detached", kind: "unit", cmd: ["x"], cwd: ROOT, key: "k", clone: "/c", by: { pid: 1, started: "then" }, state: "running", pid: leaderPid, pgid: leaderPid, started: "then", grantedAt: new Date().toISOString(), jobs: 1 }]);
        look("old-running", { dir });
        await until(() => { try { process.kill(child, 0); return false; } catch { return true; } }, 5000, "the lost record's child to be stopped");
        assert.equal(groupAlive(leaderPid), false, "group gone");
    } finally {
        killGroupIfSafe(leaderPid); killIfSafe(child);
    }
});

test("a process whose pid equals the recorded pgid but started at another time is a reused id: not signalled", () => {
    const sent = [];
    const signal = (t, s) => sent.push([t, s]);
    const started = "Mon Jan  1 00:00:00 2001";
    const rec = { ticket: "t", pid: 777, pgid: 777, started, startedKey: startKey(started), startedUtcKey: startKey(started) };
    const probe = { alive: (pid) => pid === 777, startTime: () => "Tue Jan  2 00:00:00 2001", groupAlive: () => true };
    assert.equal(signalJob(rec, "SIGTERM", { signal, probe, selfPgid: 999 }), false);
    assert.deepEqual(sent, [], "reused pgid is not signalled");
    // With no process at pid == pgid and the group non-empty, the members are the original ones.
    const deadLeader = { ...rec, pid: 778, pgid: 778 };
    const noLeader = { alive: () => false, startTime: () => null, groupAlive: () => true };
    assert.equal(signalJob(deadLeader, "SIGTERM", { signal, probe: noLeader, selfPgid: 999 }), true);
    assert.deepEqual(sent, [[-778, "SIGTERM"]]);
});

test("only a safe recorded pgid is signalled: a pattern, pid 0, pid 1 and the caller's own group are refused", () => {
    const self = ownPgid();
    assert.ok(Number.isInteger(self) && self > 1, "ps reads this process's group");
    const sent = [];
    const signal = (t, s) => sent.push([t, s]);
    const probe = { alive: () => true, startTime: () => "then", groupAlive: () => true };
    for (const bad of ["*", "node", "pgid", -5, 0, 1, self]) {
        const rec = { ticket: "t", pid: typeof bad === "number" ? bad : 4242, pgid: bad, started: "then" };
        assert.equal(safePgid(bad, self), false, `safePgid refuses ${JSON.stringify(bad)}`);
        assert.equal(signalJob(rec, "SIGTERM", { signal, probe, selfPgid: self }), false, `signalJob refuses ${JSON.stringify(bad)}`);
    }
    assert.deepEqual(sent, [], "nothing was signalled");
    assert.equal(safePgid(424242, self), true);
    assert.equal(signalJob({ ticket: "t", pid: 424242, pgid: 424242, started: "then" }, "SIGTERM", { signal, probe, selfPgid: self }), true);
    assert.deepEqual(sent, [[-424242, "SIGTERM"]], "only the recorded pgid is the target");
});

test("an ended record with a pgid is never signalled again: a foreign group later holding the id gets nothing", () => {
    // The reviews-3 probe: a done record ended 6 h ago whose id now leads a foreign group with a dead leader.
    const dir = tmpDir(), old = new Date(Date.now() - 6 * 3600_000).toISOString();
    writeQueue(dir, [{ ticket: "done-6h", mode: "detached", kind: "unit", cmd: ["x"], cwd: "/", key: "k", clone: "/c", by: { pid: 1, started: "then" }, state: "done", exit: 0, pid: 55555, pgid: 55555, started: "Mon Jan  1 00:00:00 2001", grantedAt: old, endedAt: old, jobs: 1 }]);
    const sent = [];
    const probe = { alive: () => false, startTime: () => null, startTimeLocal: () => null, groupAlive: (g) => g === 55555 };
    look("done-6h", { dir, deps: { probe, kill: (j, s) => { sent.push([j.ticket, s]); return true; }, selfPgid: 999 } });
    assert.deepEqual(sent, [], "a finished record's recorded pgid is never signalled");
});

test("a read that finds an ended record's group empty marks groupGoneAt, and a later read never signals a reused id", () => {
    const dir = tmpDir(), old = new Date(Date.now() - 6 * 3600_000).toISOString();
    writeQueue(dir, [{ ticket: "done-6h", mode: "detached", kind: "unit", cmd: ["x"], cwd: "/", key: "k", clone: "/c", by: { pid: 1, started: "then" }, state: "done", exit: 0, pid: 55555, pgid: 55555, started: "Mon Jan  1 00:00:00 2001", grantedAt: old, endedAt: old, jobs: 1 }]);
    const sent = [];
    const kill = (j, s) => { sent.push([j.ticket, s]); return true; };
    look("done-6h", { dir, deps: { probe: { alive: () => false, startTime: () => null, groupAlive: () => false }, kill, selfPgid: 999 } });
    const rec = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs[0];
    assert.ok(rec.groupGoneAt, "the empty read records groupGoneAt");
    assert.deepEqual(sent, []);
    look("done-6h", { dir, deps: { probe: { alive: () => false, startTime: () => null, groupAlive: (g) => g === 55555 }, kill, selfPgid: 999 } });
    assert.deepEqual(sent, [], "no signal once groupGoneAt is set");
});

test("finish records the group as gone after stopOwnGroup, so its record is never signalled later", async () => {
    const dir = tmpDir();
    const { ticket } = submit({ cmd: quick(0), cwd: ROOT, dir });
    const job = await waitFor(ticket, { dir, log: () => {} });
    assert.equal(job.state, "done");
    assert.ok(job.groupGoneAt, "finish sets groupGoneAt");
    assert.equal(job.groupGoneAt, job.endedAt, "finish records the group gone at the record's own end");
});

test("a misread lost put back running clears groupGoneAt, so the record is signalled and cancelled again", () => {
    const dir = tmpDir(), started = "Mon Jan  1 00:00:00 2001";
    const rec = { ticket: "held", mode: "detached", kind: "unit", cmd: ["x"], cwd: "/", key: "k", clone: "/c", by: { pid: 1, started: "then" }, state: "running", pid: 55555, pgid: 55555, started, startedKey: startKey(started), startedUtcKey: startKey(started), grantedAt: new Date().toISOString(), jobs: 1 };
    writeQueue(dir, [rec]);
    const wrong = { alive: (pid) => pid === 55555, startTime: () => "Tue Jan  2 00:00:00 2001", startTimeLocal: () => "Tue Jan  2 00:00:00 2001", groupAlive: () => true };
    const right = { alive: (pid) => pid === 55555, startTime: () => started, startTimeLocal: () => started, groupAlive: () => true };
    const q1 = look("held", { dir, deps: { probe: wrong, selfPgid: 999, kill: () => true } });
    assert.equal(q1.job.state, "lost");
    assert.ok(q1.job.groupGoneAt, "the mismatch read marks the group gone");
    const q2 = look("held", { dir, deps: { probe: right, selfPgid: 999, kill: () => true } });
    assert.equal(q2.job.state, "running", "a matching read restores it");
    const sent = [];
    const signal = (t, s) => sent.push([t, s]);
    assert.equal(signalJob(q2.job, "SIGTERM", { signal, probe: right, selfPgid: 999 }), true, "a restored record is signalled again");
    assert.deepEqual(sent, [[-55555, "SIGTERM"]]);
    const sig2 = (t, s) => sent.push([t, s]);
    assert.equal(cancel("held", { dir, deps: { probe: right, selfPgid: 999, kill: (j, sig) => signalJob(j, sig, { signal: sig2, probe: right, selfPgid: 999 }) } }), "running", "cancel signals the restored record");
    assert.deepEqual(sent, [[-55555, "SIGTERM"], [-55555, "SIGTERM"]]);
});

test("upgrade: an old detached record with no pgid is read as pgid = pid while live, under the pgid guards", () => {
    const dir = tmpDir(), started = "Mon Jan  1 00:00:00 2001";
    const rec = { ticket: "old-det", mode: "detached", kind: "unit", cmd: ["x"], cwd: "/", key: "k", clone: "/c", by: { pid: 1, started: "then" }, state: "running", pid: 424242, started, startedKey: startKey(started), startedUtcKey: startKey(started), grantedAt: new Date().toISOString(), jobs: 1 };
    const probe = { alive: (pid) => pid === 424242, startTime: () => started, groupAlive: (g) => g === 424242 };
    const targets = [];
    assert.equal(signalJob(rec, "SIGTERM", { signal: (t, s) => targets.push([t, s]), probe, selfPgid: 999 }), true);
    assert.deepEqual(targets, [[-424242, "SIGTERM"]], "an old detached record reads its pid as its pgid, -pid");
    for (const bad of [0, 1, 999]) {
        const baddie = { ...rec, pid: bad };
        assert.equal(signalJob(baddie, "SIGTERM", { signal: (t, s) => targets.push([t, s]), probe: { alive: () => true, startTime: () => started, groupAlive: () => true }, selfPgid: 999 }), false, `old detached pid ${bad} refused as a pgid`);
    }
    assert.equal(signalJob(rec, "SIGTERM", { signal: (t, s) => targets.push([t, s]), probe: { alive: () => true, startTime: () => "Tue Jan  2 00:00:00 2001", groupAlive: () => true }, selfPgid: 999 }), false, "a reused pid is skipped by start identity");
    assert.deepEqual(targets, [[-424242, "SIGTERM"]], "only the valid call signalled");
    writeQueue(dir, [rec]);
    const sent = [];
    assert.equal(cancel("old-det", { dir, deps: { probe, selfPgid: 999, kill: (j, sig) => signalJob(j, sig, { signal: (t, s) => sent.push([t, s]), probe, selfPgid: 999 }) } }), "running");
    assert.deepEqual(sent, [[-424242, "SIGTERM"]], "cancel signals the old detached record's group");
});

test("upgrade: an ended record with no pgid is never signalled", () => {
    const dir = tmpDir(), old = new Date(Date.now() - 6 * 3600_000).toISOString(), started = "Mon Jan  1 00:00:00 2001";
    const rec = { ticket: "old-done", mode: "detached", kind: "unit", cmd: ["x"], cwd: "/", key: "k", clone: "/c", by: { pid: 1, started: "then" }, state: "done", exit: 0, pid: 424243, started, startedKey: startKey(started), startedUtcKey: startKey(started), grantedAt: old, endedAt: old, jobs: 1 };
    const sent = [];
    const probe = { alive: () => true, startTime: () => started, groupAlive: () => true };
    assert.equal(signalJob(rec, "SIGTERM", { signal: (t, s) => sent.push([t, s]), probe, selfPgid: 999 }), false, "an ended detached no-pgid record");
    assert.equal(signalJob({ ...rec, ticket: "old-att-done", mode: "attached" }, "SIGTERM", { signal: (t, s) => sent.push([t, s]), probe, selfPgid: 999 }), false, "an ended attached no-pgid record");
    writeQueue(dir, [rec]);
    look("old-done", { dir, deps: { probe: { alive: () => false, startTime: () => null, groupAlive: () => true }, kill: (j, s) => sent.push([j.ticket, s]), selfPgid: 999 } });
    assert.deepEqual(sent, [], "no signal for an ended no-pgid record");
});

test("upgrade: an old attached record with no pgid keeps the pid alone", () => {
    const started = "Mon Jan  1 00:00:00 2001";
    const rec = { ticket: "old-att", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "k", clone: "/c", by: { pid: 1, started: "then" }, state: "running", pid: 424244, started, startedKey: startKey(started), startedUtcKey: startKey(started), grantedAt: new Date().toISOString(), jobs: 1 };
    const sent = [];
    assert.equal(signalJob(rec, "SIGTERM", { signal: (t, s) => sent.push([t, s]), probe: { alive: () => true, startTime: () => started, groupAlive: () => true }, selfPgid: 999 }), true);
    assert.deepEqual(sent, [[424244, "SIGTERM"]], "an old attached record is signalled by its pid, never -pid");
});

for (const [sig, wrapperCode] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    test(`attached: ${sig} from the terminal parent is forwarded to the supervisor's group, which ends`, { timeout: 15_000 }, async () => {
        const dir = tmpDir(), ready = path.join(dir, "ready"), got = path.join(dir, "got");
        const command = `const fs=require("fs");for(const s of ["SIGINT","SIGTERM","SIGHUP"])process.on(s,()=>{fs.writeFileSync(${JSON.stringify(got)},s);process.exit(7);});fs.writeFileSync(${JSON.stringify(ready)},"");setInterval(()=>{},1000);`;
        let P = null, pgid = null;
        try {
            P = runWrapper(dir, [process.execPath, "-e", command]);
            await until(() => fs.existsSync(ready), 5000, "the command to start");
            const running = look(null, { dir }).running[0];
            pgid = running.pgid;
            P.child.kill(sig);
            const r = await P.exited;
            assert.equal(r.code, wrapperCode, r.err);
            assert.equal(fs.readFileSync(got, "utf8"), sig, "the command received the forwarded signal");
            assert.equal(groupAlive(pgid), false, "the group ended");
            const done = look(running.ticket, { dir }).job;
            assert.equal(done.state, "done");
            assert.equal(done.exit, 7);
        } finally {
            killGroupIfSafe(pgid);
            if (P) try { P.child.kill("SIGKILL"); } catch { /* gone */ }
        }
    });
}

test("attached: killing the parent with SIGKILL ends the supervisor's group", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), pidFile = path.join(dir, "cmd.pid");
    const command = `require("fs").writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},1000);`;
    let P = null, pgid = null, child = null;
    try {
        P = runWrapper(dir, [process.execPath, "-e", command]);
        await until(() => written(pidFile), 5000, "the command to start");
        child = Number(fs.readFileSync(pidFile, "utf8"));
        const running = look(null, { dir }).running[0];
        pgid = running.pgid;
        P.child.kill("SIGKILL");
        await P.exited;
        await until(() => { let live = true; try { process.kill(child, 0); } catch { live = false; } return !live && !groupAlive(pgid); }, 5000, "the command's group to end");
        await until(() => !["running", "queued"].includes(look(running.ticket, { dir }).job.state), 5000, "the record to end");
        const done = look(running.ticket, { dir }).job;
        assert.ok(["lost", "done"].includes(done.state), `ended as ${done.state}`);
    } finally {
        killGroupIfSafe(pgid); killIfSafe(child);
        if (P) try { P.child.kill("SIGKILL"); } catch { /* gone */ }
    }
});

test("attached: the command runs in the supervisor's recorded group, not the caller's terminal group", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), info = path.join(dir, "info"), gate = path.join(dir, "go");
    const command = `const fs=require("fs");fs.writeFileSync(${JSON.stringify(info)},JSON.stringify({pid:process.pid,ppid:process.ppid}));const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(gate)})){clearInterval(t);process.exit(0);}},25);`;
    let P = null, pgid = null, child = null;
    try {
        P = runWrapper(dir, [process.execPath, "-e", command]);
        await until(() => written(info), 5000, "the command to start");
        const got = JSON.parse(fs.readFileSync(info, "utf8"));
        child = got.pid;
        const running = look(null, { dir }).running[0];
        pgid = running.pgid;
        assert.equal(running.mode, "attached");
        assert.equal(running.pid, running.pgid, "the record carries the supervisor's group");
        assert.notEqual(running.pgid, ownPgid(), "the supervisor is not in the caller's terminal group");
        assert.equal(got.ppid, running.pid, "the supervisor is the command's parent");
        assert.equal(pgidOf(got.pid), running.pgid, "the command runs in the recorded group");
        assert.notEqual(P.child.pid, running.pgid, "the waiting parent is outside the group");
        fs.writeFileSync(gate, "");
        const r = await P.exited;
        assert.equal(r.code, 0, r.err);
        assert.equal(look(running.ticket, { dir }).job.state, "done");
    } finally {
        try { fs.writeFileSync(gate, ""); } catch { /* dir gone */ }
        killGroupIfSafe(pgid); killIfSafe(child);
        if (P) try { P.child.kill("SIGKILL"); } catch { /* gone */ }
    }
});

test("attached: a command that exits leaves no child running in the recorded group", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), childFile = path.join(dir, "child.pid");
    const command = `const {spawn}=require("node:child_process");const fs=require("node:fs");const c=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});fs.writeFileSync(${JSON.stringify(childFile)},String(c.pid));setTimeout(()=>process.exit(0),50);`;
    let P = null, pgid = null, child = null;
    try {
        P = runWrapper(dir, [process.execPath, "-e", command]);
        const r = await P.exited;
        assert.equal(r.code, 0, r.err);
        assert.ok(fs.existsSync(childFile), "the spawned child pid was written");
        child = Number(fs.readFileSync(childFile, "utf8"));
        const [job] = look(null, { dir }).state.jobs;
        pgid = job.pgid;
        assert.ok(Number.isInteger(pgid) && pgid === job.pid, "attached record carries the supervisor's pgid");
        assert.throws(() => process.kill(child, 0), "the child is gone when the command returns");
        assert.equal(groupAlive(pgid), false, "group gone");
    } finally {
        killGroupIfSafe(pgid); killIfSafe(child);
        if (P) try { P.child.kill("SIGKILL"); } catch { /* gone */ }
    }
});

test("upgrade: an old attached record with no pgid keeps the pid alone: its cap stops its recorded pid only", { timeout: 10_000 }, async () => {
    const dir = tmpDir(), dummy = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    try {
        await until(() => startTime(dummy.pid), 5000, "the dummy's start time");
        const local = startTimeLocal(dummy.pid), utc = startTime(dummy.pid);
        const old = { ticket: "old", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "k", clone: "/c", by: { pid: 1, started: "then" }, state: "running", pid: dummy.pid, started: local, startedKey: startKey(local), startedUtcKey: startKey(utc), grantedAt: new Date(Date.now() - 60_000).toISOString(), jobs: 1 };
        assert.equal("pgid" in old, false, "today's format before this change has no pgid");
        writeQueue(dir, [old]);
        const { sent, kill } = kills();
        const q = look("old", { dir, deps: { kill, timeCap: () => 1 } });
        assert.deepEqual(sent, [["old", "SIGTERM"]], "cap stops through the recorded pid");
        assert.equal(q.job.pgid, undefined, "no pgid invented");
        assert.equal(q.job.state, "running", "its process is still alive");
        const targets = [];
        assert.equal(signalJob(q.job, "SIGKILL", { signal: (t, s) => targets.push([t, s]), selfPgid: ownPgid() }), true);
        assert.deepEqual(targets, [[dummy.pid, "SIGKILL"]], "no recorded pgid: the positive leader pid, never -pid");
    } finally {
        killIfSafe(dummy.pid);
    }
});

// --- sharing memory with the bench ---

test("a grant subtracts the browsers a sweep just admitted, joins the bench's ledger as `tests`, and leaves it when done", { timeout: 10_000 }, async (t) => {
    const dir = tmpDir(), said = [], gate = path.join(dir, "go");
    // A sweep (another live process) that admitted 3 GB of browsers its tree does not hold yet.
    const sweep = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    const env = { ...process.env, TEST_SLOT_DIR: dir };
    for (const k of ["TEST_SLOT_TICKET", "TEST_SLOT", "CI", "GITHUB_ACTIONS"]) delete env[k];
    let running = null;
    try {
        register({ kind: "runner", pid: sweep.pid, pending: [{ bytes: 3 * GB, until: Date.now() + 60_000 }, { bytes: 9 * GB, until: Date.now() - 1 }] });
        const command = `setInterval(() => { if (require("fs").existsSync(${JSON.stringify(gate)})) process.exit(0); }, 25)`;
        running = acquire({ cmd: [process.execPath, "-e", command], env, log: (s) => said.push(s), signal: t.signal });
        let ticket = null;
        await until(() => { ticket = look(null, { dir }).running[0]?.ticket ?? null; return ticket; }, 5000, "the grant");
        const job = look(ticket, { dir }).job;
        assert.equal(job.sizing.coming, 3 * GB, "the expired admission is not counted");
        assert.equal(job.jobs, jobsFor({ ...job.sizing, available: job.sizing.available - 3 * GB, cap: capFor("unit") }));
        assert.ok(said.some((l) => l.includes("3.0 GB of it promised to bench browsers and other test runs starting up")), said.join("\n"));
        const mine = ledger().find((e) => e.kind === "tests");
        assert.deepEqual([mine.pid, mine.ticket, mine.planned], [job.pid, ticket, priceAt(job.sizing, job.jobs)]);
        fs.writeFileSync(gate, "");
        const r = await running;
        assert.equal(r.code, 0);
        assert.equal(ledger().some((e) => e.kind === "tests"), false, "a finished run leaves the ledger");
    } finally {
        try { fs.writeFileSync(gate, ""); } catch { /* dir gone */ }
        if (running) await running.catch(() => {});
        unregister(sweep.pid); sweep.kill();
    }
});

test("a cancelled running job leaves the bench's ledger", () => {
    const dir = tmpDir(), deps = { memory, startTime: () => startTime(process.pid) };
    const a = submit({ cmd: ["a"], mode: "attached", dir, deps, tree: tree() });
    assert.equal(ledger().find((e) => e.kind === "tests")?.ticket, a.ticket);
    assert.equal(cancel(a.ticket, { dir, deps: { ...deps, probe: { alive: () => false, startTime } } }), "running");
    assert.equal(ledger().some((e) => e.kind === "tests"), false);
});

// --- the script-version floor ---

const floorFile = (dir) => path.join(dir, "script-version");
const quiet = () => {};
const slotEnv = (dir) => { const env = { ...process.env, TEST_SLOT_DIR: dir }; for (const k of ["TEST_SLOT_TICKET", "TEST_SLOT", "CI", "GITHUB_ACTIONS"]) delete env[k]; return env; };
const attachedDeps = (available = 20 * GB) => ({ ...laptop(available), joinBench: () => {}, spawnJob: () => assert.fail("attached job only") });

test("submit carries this copy's version as sv and never writes the floor file, at any version", () => {
    assert.ok(Number.isInteger(SCRIPT_VERSION) && SCRIPT_VERSION >= 1);
    const fresh = (dir) => submit({ cmd: ["a"], mode: "attached", dir, deps: attachedDeps(), tree: tree() });
    // Absent floor: submitted, sv present, floor still absent.
    {
        const dir = tmpDir();
        const r = fresh(dir);
        assert.equal(r.refused, undefined);
        assert.equal(look(r.ticket, { dir }).job.sv, SCRIPT_VERSION);
        assert.equal(fs.existsSync(floorFile(dir)), false, "submit never creates the floor file");
    }
    // "0", own version and above: accepted jobs keep the file byte for byte; a refusal leaves it untouched too.
    for (const [floor, accepted] of [["0\n", true], [`${SCRIPT_VERSION}\n`, true], [`${SCRIPT_VERSION + 5}\n`, false]]) {
        const dir = tmpDir();
        fs.writeFileSync(floorFile(dir), floor);
        const r = fresh(dir);
        assert.equal(r.refused == null, accepted, JSON.stringify(floor));
        assert.equal(fs.readFileSync(floorFile(dir), "utf8"), floor, `submit left the floor alone at ${JSON.stringify(floor)}`);
        if (accepted) assert.equal(look(r.ticket, { dir }).job.sv, SCRIPT_VERSION);
    }
});

test("a copy below the floor is refused: names its version, the floor, the merge command and retry; nothing queued; exit 2", async () => {
    const dir = tmpDir(), above = SCRIPT_VERSION + 7;
    fs.writeFileSync(floorFile(dir), `${above}\n`);
    const r = submit({ cmd: ["x"], mode: "attached", dir, deps: { ...attachedDeps(), warn: quiet }, tree: tree() });
    assert.equal(r.refused, versionRefusal(above));
    for (const want of [`version ${SCRIPT_VERSION}`, `floor of ${above}`, `at least version ${above}`, "git fetch origin && git merge origin/main", "do not re-clone", "retry"]) assert.ok(r.refused.includes(want), want);
    assert.ok(!/coordinator/i.test(r.refused), "no clause about telling the coordinator");
    assert.equal(fs.existsSync(path.join(dir, "queue.json")), false, "nothing was queued or written");
    assert.equal(fs.readFileSync(floorFile(dir), "utf8"), `${above}\n`);

    // The CLI's submit and run exit 2 with the refusal on stderr and nothing on stdout.
    for (const op of ["submit", "run"]) {
        const c = spawnSync(process.execPath, [SLOT, op, "--", process.execPath, "-e", "0"], { cwd: ROOT, env: slotEnv(dir), encoding: "utf8", timeout: 10_000 });
        assert.equal(c.status, 2, `${op}: ${c.stderr}`);
        assert.equal(c.stdout, "", op);
        assert.match(c.stderr, new RegExp(`^test-slot\\.mjs: refused: .*version ${SCRIPT_VERSION}.*floor of ${above}.*git fetch origin && git merge origin/main`));
    }
    // acquire throws TEST_SLOT_REFUSED for scripts/test.mjs and Playwright.
    await assert.rejects(acquire({ cmd: ["x"], env: slotEnv(dir), log: quiet }), (e) => e.code === "TEST_SLOT_REFUSED" && e.message.includes("git fetch origin && git merge origin/main"));
});

test("readFloor: missing is 0 and silent; well-formed counts; unreadable or malformed warns once and never blocks", () => {
    {
        const dir = tmpDir(), said = [];
        assert.equal(readFloor(dir, (s) => said.push(s)), 0, "missing floor");
        assert.deepEqual(said, [], "missing is silent");
        fs.writeFileSync(floorFile(dir), "12\n");
        assert.equal(readFloor(dir, (s) => said.push(s)), 12);
        assert.deepEqual(said, []);
        fs.writeFileSync(floorFile(dir), "0");
        assert.equal(readFloor(dir, (s) => said.push(s)), 0);
    }
    for (const bad of ["", "x", "-1", "1.5", "2 3", "12x", "99999999999999999999999999999999999"]) {
        const dir = tmpDir(), said = [];
        fs.writeFileSync(floorFile(dir), bad);
        assert.equal(readFloor(dir, (s) => said.push(s)), 0, JSON.stringify(bad));
        assert.equal(readFloor(dir, (s) => said.push(s)), 0);
        assert.equal(said.length, 1, `one warning for ${JSON.stringify(bad)}`);
        assert.match(said[0], /script-version floor.*not a non-negative integer.*treating the floor as 0/);
        // A malformed floor never blocks a run, even when the text would parse as a number above this copy.
        const r = submit({ cmd: ["x"], mode: "attached", dir, deps: { ...attachedDeps(), warn: (s) => said.push(s) }, tree: tree() });
        assert.equal(r.refused, undefined, JSON.stringify(bad));
    }
    {
        const dir = tmpDir(), said = [];
        fs.mkdirSync(floorFile(dir), { recursive: true });
        assert.equal(readFloor(dir, (s) => said.push(s)), 0, "unreadable (a directory)");
        assert.equal(readFloor(dir, (s) => said.push(s)), 0);
        assert.equal(said.length, 1);
        assert.match(said[0], /cannot be read.*treating the floor as 0/);
        const r = submit({ cmd: ["x"], mode: "attached", dir, deps: { ...attachedDeps(), warn: (s) => said.push(s) }, tree: tree() });
        assert.equal(r.refused, undefined);
    }
});

test("raise-floor: writes this copy's version above the floor, never lowers, prints old and new; at or below writes nothing", () => {
    const dir = tmpDir(), run = () => {}, said = [];
    assert.deepEqual(raiseFloor({ dir, version: 2, run, warn: (s) => said.push(s) }), { old: 0, now: 2, written: true });
    assert.equal(fs.readFileSync(floorFile(dir), "utf8"), "2\n");
    assert.deepEqual(raiseFloor({ dir, version: 2, run, warn: (s) => said.push(s) }), { old: 2, now: 2, written: false }, "same version writes nothing");
    const before = fs.statSync(floorFile(dir)).mtimeMs;
    assert.deepEqual(raiseFloor({ dir, version: 1, run, warn: (s) => said.push(s) }), { old: 2, now: 2, written: false }, "never lowers");
    assert.equal(fs.readFileSync(floorFile(dir), "utf8"), "2\n");
    assert.equal(fs.statSync(floorFile(dir)).mtimeMs, before, "a no-op does not rewrite the file");
    const up = raiseFloor({ dir, version: 3, run, warn: (s) => said.push(s) });
    assert.deepEqual(up, { old: 2, now: 3, written: true });
    assert.equal(raiseFloorLine(up), "test-slot: script-version floor 2 -> 3", "prints old and new floor");
    assert.equal(fs.readFileSync(floorFile(dir), "utf8"), "3\n");
    assert.equal(raiseFloorLine({ old: 3, now: 3, written: false }, 2), "test-slot: script-version floor stays 3 (this copy is version 2): nothing written", "says it wrote nothing");
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith("script-version.")), [], "no temp file left behind");
    assert.deepEqual(said, [], "a well-formed floor is read silently");
});

test("raise-floor refuses when this copy differs from origin/main's or the check cannot run, says why, and writes nothing", () => {
    const dir = tmpDir(), said = [];
    const diff = () => { throw Object.assign(new Error("Command failed"), { status: 1, stderr: Buffer.from("") }); };
    const r1 = raiseFloor({ dir, version: 9, run: diff, warn: (s) => said.push(s) });
    assert.match(r1.refused, /differs from origin\/main's.*merge main/);
    assert.equal(fs.existsSync(floorFile(dir)), false, "nothing written on a diff refusal");
    assert.equal(fs.existsSync(path.join(dir, "queue.json")), false);
    const noMain = () => { throw Object.assign(new Error("Command failed"), { status: 128, stderr: Buffer.from("fatal: ambiguous argument 'origin/main': unknown revision\n") }); };
    const r2 = raiseFloor({ dir, version: 9, run: noMain, warn: (s) => said.push(s) });
    assert.match(r2.refused, /could not check scripts\/test-slot\.mjs against origin\/main.*ambiguous argument 'origin\/main'/);
    assert.equal(fs.existsSync(floorFile(dir)), false);
    const noGit = () => { throw Object.assign(new Error("spawnSync git ENOENT"), { code: "ENOENT", status: null }); };
    const r3 = raiseFloor({ dir, version: 9, run: noGit, warn: (s) => said.push(s) });
    assert.match(r3.refused, /could not check.*ENOENT/);
    assert.equal(fs.existsSync(floorFile(dir)), false);

    // The real git command: equal to origin/main is null; a working-tree change refuses; no origin/main refuses.
    const repo = tmpDir(), g = (...a) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
    if (g("init", "-q").status !== 0) return;
    fs.mkdirSync(path.join(repo, "scripts"), { recursive: true });
    const copy = path.join(repo, "scripts", "test-slot.mjs");
    fs.writeFileSync(copy, "// v1\n");
    g("add", "scripts/test-slot.mjs");
    g("-c", "user.email=t@example.invalid", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "one");
    g("update-ref", "refs/remotes/origin/main", "HEAD");
    assert.equal(copyAtMain(repo), null, "working tree equals origin/main");
    fs.writeFileSync(copy, "// v2, uncommitted\n");
    assert.match(copyAtMain(repo), /differs from origin\/main's/);
    g("update-ref", "-d", "refs/remotes/origin/main");
    assert.match(copyAtMain(repo), /could not check scripts\/test-slot\.mjs against origin\/main.*origin\/main/);
});

const cliAtMain = copyAtMain(ROOT);

test(`raise-floor CLI: at main it raises and exits 0; not at main it refuses with exit 2 and writes nothing (this checkout: ${cliAtMain === null ? "equals origin/main, raising branch" : "differs from origin/main, refusal branch"})`, () => {
    const dir = tmpDir();
    const c = spawnSync(process.execPath, [SLOT, "raise-floor"], { cwd: ROOT, env: slotEnv(dir), encoding: "utf8", timeout: 10_000 });
    if (cliAtMain === null) {
        assert.equal(c.status, 0, c.stderr);
        assert.equal(c.stdout, `test-slot: script-version floor 0 -> ${SCRIPT_VERSION}\n`);
        assert.equal(fs.readFileSync(floorFile(dir), "utf8"), `${SCRIPT_VERSION}\n`);
    } else {
        assert.equal(c.status, 2, `a copy that differs from origin/main must refuse: ${c.stdout}${c.stderr}`);
        assert.match(c.stderr, /^test-slot\.mjs: raise-floor refused: /);
        assert.equal(c.stdout, "");
        assert.equal(fs.existsSync(floorFile(dir)), false, "nothing written on a refusal");
    }
});

test("two versions racing on the floor file: raise-floor holds the queue lock, the higher wins, no temp file is left", async () => {
    // The lock is taken before the floor is read: a holder that writes 7 then releases is read as old 7, not old 0.
    {
        const dir = tmpDir(), marker = path.join(dir, "held"), lock = path.join(dir, "queue.lock");
        const budget = path.join(ROOT, "tests", "e2e", "bench", "memory-budget.mjs");
        const holderCode = `import fs from "node:fs"; import path from "node:path"; import { withFileLock } from ${JSON.stringify(budget)};
            const [dir, marker, lock] = process.argv.slice(1);
            withFileLock(lock, () => { fs.writeFileSync(marker, ""); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400); fs.writeFileSync(path.join(dir, "script-version"), "7\\n"); });`;
        const child = spawn(process.execPath, ["--input-type=module", "-e", holderCode, dir, marker, lock], { stdio: "ignore" });
        await until(() => fs.existsSync(marker), 5000, "the lock holder");
        const r = raiseFloor({ dir, version: 7, run: () => {} });
        assert.equal(await new Promise((res) => child.on("exit", res)), 0);
        assert.deepEqual(r, { old: 7, now: 7, written: false }, "read the floor after the lock was released");
        assert.equal(fs.readFileSync(floorFile(dir), "utf8"), "7\n");
    }
    // Four processes raise different versions at once on one folder: the final floor is the highest, never lower.
    const dir = tmpDir();
    const raise = (v) => new Promise((res, rej) => {
        const code = `import { raiseFloor } from ${JSON.stringify(SLOT)}; const r = raiseFloor({ dir: process.argv[1], version: Number(process.argv[2]), run: () => {} }); process.stdout.write(JSON.stringify({ ...r, v: Number(process.argv[2]) }));`;
        const p = spawn(process.execPath, ["--input-type=module", "-e", code, dir, String(v)], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
        let out = "", err = "";
        p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
        p.on("exit", (c) => (c === 0 ? res(JSON.parse(out)) : rej(new Error(`version ${v} exited ${c}: ${err}`))));
    });
    const results = await Promise.all([2, 3, 4, 5].map(raise));
    assert.equal(readFloor(dir, quiet), 5, "the highest version won");
    assert.equal(fs.readFileSync(floorFile(dir), "utf8"), "5\n");
    for (const r of results) {
        assert.equal(r.refused, undefined);
        assert.equal(r.now, Math.max(r.old, r.v), "never lowered, always its own version when higher");
        if (r.old >= r.v) assert.equal(r.written, false);
        assert.ok(Number.isInteger(r.old) && Number.isInteger(r.now), "no torn read");
    }
    assert.equal(results.find((r) => r.v === 5).written, true);
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith("script-version.")), [], "no temp file left behind");
});

test("an old-copy queue.json (jobs without sv) is read by this copy: status tags them, one warning names the live ticket, nothing is refused, cancelled or signalled", () => {
    const dir = tmpDir(), said = [];
    const oldLive = holder(process.pid, startTime(process.pid), { ticket: "20261218T000000-old001", clone: "/old/clone", jobs: 2, sizing: { base: 0, slope: GB } });
    const oldDone = { ...holder(deadPid(), startTime(process.pid), { ticket: "20261218T000000-old002", clone: "/old/clone" }), state: "done", exit: 0, endedAt: new Date().toISOString(), groupGoneAt: new Date().toISOString() };
    delete oldLive.sv; delete oldDone.sv;
    const fresh = { ...oldLive, ticket: "20261219T000000-new001", clone: "/new/clone", sv: SCRIPT_VERSION };
    writeQueue(dir, [oldLive, oldDone, fresh]);
    const deps = { warn: (s) => said.push(s), kill: () => assert.fail("nothing may be signalled") };
    for (let i = 0; i < 2; i++) {
        const q = look(oldLive.ticket, { dir, deps });
        assert.equal(q.job.sv, undefined, "the old record is left as it was");
        assert.equal(q.job.state, "running", "nothing cancelled or reaped it");
        assert.equal(q.job.exit, undefined);
    }
    assert.equal(said.length, 1, "one warning, once");
    assert.match(said[0], /ticket 20261218T000000-old001 \(running\) was written by an unversioned copy.*Nothing is refused, cancelled or signalled/);
    assert.ok(!said[0].includes("old002") && !said[0].includes("new001"), "only the live old ticket is named");
    // status (another process, so its own one-time warning) prints, tags the old rows and not the new one.
    const st = spawnSync(process.execPath, [SLOT, "status"], { cwd: ROOT, env: slotEnv(dir), encoding: "utf8" });
    assert.equal(st.status, 0, st.stderr);
    const rowOf = (t) => st.stdout.split("\n").find((l) => l.includes(t)) ?? "";
    assert.match(rowOf("old001"), /old001 .*unversioned copy/);
    assert.match(rowOf("old002"), /old002 .*unversioned copy/);
    assert.ok(!rowOf("new001").includes("unversioned copy"), rowOf("new001"));
    assert.equal(st.stderr.split("20261218T000000-old001").length - 1, 1, "named once");
    assert.match(st.stderr, /written by an unversioned copy/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs.find((j) => j.ticket === oldLive.ticket).state, "running", "status changed nothing");
});

test("wait, cancel and status never check the floor: a copy below the floor cancels, waits on a finished job and prints status", async () => {
    const dir = tmpDir(), above = SCRIPT_VERSION + 50;
    fs.writeFileSync(floorFile(dir), `${above}\n`);
    const queued = { ticket: "20261219T000000-q00001", mode: "attached", kind: "unit", cmd: ["x"], cwd: "/", key: "k1", clone: "/c", by: { pid: process.pid, started: startTime(process.pid) }, state: "queued", sv: SCRIPT_VERSION, submittedAt: new Date().toISOString() };
    const done = { ticket: "20261219T000000-d00001", mode: "attached", kind: "unit", cmd: ["y"], cwd: "/", key: "k2", clone: "/c", by: { pid: process.pid, started: startTime(process.pid) }, state: "done", sv: SCRIPT_VERSION, submittedAt: new Date(Date.now() - 5000).toISOString(), exit: 0, endedAt: new Date().toISOString(), durationMs: 100, groupGoneAt: new Date().toISOString() };
    const running = holder(process.pid, startTime(process.pid), { ticket: "20261219T000000-r00001", sizing: { base: 0, slope: GB } });
    writeQueue(dir, [running, queued, done]);
    const deps = { warn: quiet, kill: () => assert.fail("nothing may be signalled") };
    const job = await waitFor(done.ticket, { dir, log: quiet, deps });
    assert.equal(job.state, "done");
    assert.equal(cancel(queued.ticket, { dir, deps }), "queued");
    assert.equal(look(queued.ticket, { dir, deps }).job.state, "cancelled");
    const env = slotEnv(dir);
    const st = spawnSync(process.execPath, [SLOT, "status"], { cwd: ROOT, env, encoding: "utf8" });
    assert.equal(st.status, 0, st.stderr);
    assert.match(st.stdout, /20261219T000000-d00001/);
    const c = spawnSync(process.execPath, [SLOT, "cancel", "20261219T000000-d00001"], { cwd: ROOT, env, encoding: "utf8" });
    assert.equal(c.status, 0, c.stderr);
    assert.match(c.stdout, /no queued or running job 20261219T000000-d00001/);
    // And this copy's own submit is still refused at that floor.
    assert.ok(submit({ cmd: ["x"], mode: "attached", dir, deps: { ...attachedDeps(), warn: quiet }, tree: tree() }).refused.includes(`floor of ${above}`));
});


// --- memory cap: a job that outgrows the cap its grant bought is stopped by its own tree, and never a foreign process ---

const MB = 1024 ** 2;
const pidLive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; } };
/** A job command that spawns a child in its group, which spawns a grandchild in a group of its own, and records that
 *  grandchild's pid in `gFile`; the grandchild runs `grandCode` (after writing its pid). */
const treeOutliving = (dir, grandTail = "setInterval(()=>{},1000)") => {
    const gFile = path.join(dir, "detached-grandchild.pid");
    const grandCode = `require("fs").writeFileSync(${JSON.stringify(gFile)},String(process.pid));${grandTail}`;
    const childCode = `const {spawn}=require("node:child_process");spawn(process.execPath,["-e",${JSON.stringify(grandCode)}],{detached:true,stdio:"ignore"});setInterval(()=>{},1000)`;
    const runner = `const {spawn}=require("node:child_process");spawn(process.execPath,["-e",${JSON.stringify(childCode)}],{stdio:"ignore"});setInterval(()=>{},1000)`;
    return { cmd: [process.execPath, "-e", runner], gFile };
};
const allocator = (mb = 64) => `const hold=[];setInterval(()=>{const b=new Uint8Array(${mb}*1024*1024);b.fill(1);hold.push(b)},40)`;

/** A descendant that ignores SIGTERM, writes its pid to a file, then starts allocating after `delayMs`. */
const growerDescendant = (dir, { mb = 64, delayMs = 4500 } = {}) => {
    const dFile = path.join(dir, "grower-descendant.pid");
    const desc = `const fs=require("node:fs");process.on("SIGTERM",()=>{});fs.writeFileSync(${JSON.stringify(dFile)},String(process.pid));setTimeout(()=>{const hold=[];setInterval(()=>{const b=new Uint8Array(${mb}*1024*1024);b.fill(1);hold.push(b)},40)},${delayMs});setInterval(()=>{},1000)`;
    return { dFile, desc };
};
/** A runner that spawns the grower descendant and exits 0 after `runnerMs`, leaving the descendant in the job's group.
 *  The run lasts past the queue's 10 s MEASURE_MIN_MS, below which no run writes a footprint. */
const graceGrower = (dir, { runnerMs = 9500, delayMs = 11_000, mb = 64 } = {}) => {
    const { dFile, desc } = growerDescendant(dir, { mb, delayMs });
    const runner = `const {spawn}=require("node:child_process");spawn(process.execPath,["-e",${JSON.stringify(desc)}],{stdio:"ignore"});setTimeout(()=>process.exit(0),${runnerMs})`;
    return { cmd: [process.execPath, "-e", runner], dFile };
};
/** A runner that ignores SIGTERM, spawns the grower descendant, and stays alive for a cancel to stop it. */
const cancelGrower = (dir, { delayMs = 1500, mb = 64 } = {}) => {
    const { dFile, desc } = growerDescendant(dir, { mb, delayMs });
    const runner = `process.on("SIGTERM",()=>{});const {spawn}=require("node:child_process");spawn(process.execPath,["-e",${JSON.stringify(desc)}],{stdio:"ignore"});setInterval(()=>{},1000)`;
    return { cmd: [process.execPath, "-e", runner], dFile };
};

test("detached job: a direct child exits 0 leaving a SIGTERM-ignoring descendant that grows during the stop grace; the memory cap kills it well before 30 s and the ticket keeps exit 0", { timeout: 40_000 }, async () => {
    const dir = tmpDir(), CAP = 512 * MB;
    const { cmd, dFile } = graceGrower(dir);
    let ticket = null, pgid = null, dpid = null;
    try {
        const t = submit({ cmd, cwd: ROOT, dir, deps: { ...bookDeps(20 * GB), memoryCap: CAP } });
        ticket = t.ticket;
        await until(() => written(dFile) && look(ticket, { dir }).job.pid, 8000, "the job and its descendant");
        pgid = look(ticket, { dir }).job.pgid;
        dpid = Number(fs.readFileSync(dFile, "utf8"));
        const job = await waitFor(ticket, { dir, log: () => {} });
        assert.deepEqual([job.state, job.exit], ["done", 0], "the direct child's exit stays the ticket's result");
        assert.ok(job.peakRss >= CAP, `recorded peak ${job.peakRss} is at or over the cap ${CAP}`);
        assert.ok(job.durationMs >= 10_000, `ran ${job.durationMs} ms, long enough to be measured`);
        assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false, "an over-cap peak prices no later run");
        assert.ok(job.durationMs < 25_000, `killed at cap in ${job.durationMs} ms, not at the 30 s grace`);
        const log = fs.readFileSync(job.log, "utf8");
        const lines = log.split("\n").filter((l) => l.startsWith("test-slot: stopped: used "));
        assert.equal(lines.length, 1, log);
        assert.match(lines[0], new RegExp(`^test-slot: stopped: used [0-9.]+ (?:B|KB|MB|GB), cap ${fmtBytes(CAP).replace(/[.]/g, "\\.")} \\(${ticket}, memory cap\\)$`));
        assert.match(log, /test-slot: exit 0\n/);
        await until(() => !pidLive(dpid) && !groupAlive(pgid), 5000, "the descendant and job group to be gone");
    } finally {
        if (ticket) cancel(ticket, { dir });
        killGroupIfSafe(pgid); killIfSafe(dpid);
    }
});

test("attached job: a direct child exits 0 leaving a SIGTERM-ignoring descendant that grows during the stop grace; the memory cap kills it well before 30 s and the ticket keeps exit 0", { timeout: 40_000 }, async () => {
    const dir = tmpDir(), CAP = 512 * MB;
    const { cmd, dFile } = graceGrower(dir);
    let sup = null, dpid = null;
    try {
        sup = await startAttachedSupervisor(dir, cmd, { deps: { ...bookDeps(20 * GB), memoryCap: CAP } });
        const t0 = Date.now();
        sup.child.send({ type: "go", ticket: sup.ticket, dir, cmd, cwd: ROOT, jobs: sup.granted.jobs });
        await until(() => written(dFile), 8000, "the descendant to start");
        dpid = Number(fs.readFileSync(dFile, "utf8"));
        const end = await sup.exited;
        assert.equal(end.code, 0, sup.err());
        const job = look(sup.ticket, { dir }).job;
        assert.deepEqual([job.state, job.exit], ["done", 0], "the direct child's exit stays the ticket's result");
        assert.ok(job.peakRss >= CAP, `recorded peak ${job.peakRss} is at or over the cap ${CAP}`);
        assert.ok(job.durationMs >= 10_000, `ran ${job.durationMs} ms, long enough to be measured`);
        assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false, "an over-cap peak prices no later run");
        assert.ok(Date.now() - t0 < 25_000, `killed at cap in ${Date.now() - t0} ms, not at the 30 s grace`);
        const lines = sup.err().split("\n").filter((l) => l.startsWith("test-slot: stopped: used "));
        assert.equal(lines.length, 1, sup.err());
        assert.ok(lines[0].endsWith(`cap ${fmtBytes(CAP)} (${sup.ticket}, memory cap)`), lines[0]);
        await until(() => !pidLive(dpid) && !groupAlive(sup.pgid), 5000, "the descendant and supervisor group to be gone");
    } finally {
        killGroupIfSafe(sup?.pgid);
        if (sup?.child?.pid) try { process.kill(sup.child.pid, "SIGKILL"); } catch { /* gone */ }
        killIfSafe(dpid);
    }
});

test("cancel during the stop grace: a SIGTERM-ignoring tree that grows is killed at the memory cap, and the ticket stays cancelled with the memory line", { timeout: 20_000 }, async () => {
    const dir = tmpDir(), CAP = 512 * MB;
    const { cmd, dFile } = cancelGrower(dir);
    let sup = null, dpid = null;
    try {
        sup = await startAttachedSupervisor(dir, cmd, { deps: { ...bookDeps(20 * GB), memoryCap: CAP } });
        const t0 = Date.now();
        sup.child.send({ type: "go", ticket: sup.ticket, dir, cmd, cwd: ROOT, jobs: sup.granted.jobs });
        await until(() => written(dFile), 5000, "the descendant to start");
        dpid = Number(fs.readFileSync(dFile, "utf8"));
        assert.equal(cancel(sup.ticket, { dir }), "running");
        await sup.exited;
        assert.ok(Date.now() - t0 < 12_000, `killed at cap in ${Date.now() - t0} ms, not at the 30 s grace`);
        const job = look(sup.ticket, { dir }).job;
        assert.equal(job.state, "cancelled", "the first cause stays cancelled");
        assert.ok(job.peakRss >= CAP, `recorded peak ${job.peakRss} is at or over the cap ${CAP}`);
        const lines = sup.err().split("\n").filter((l) => l.startsWith("test-slot: stopped: used "));
        assert.equal(lines.length, 1, sup.err());
        assert.ok(lines[0].endsWith(`cap ${fmtBytes(CAP)} (${sup.ticket}, memory cap)`), lines[0]);
        await until(() => !pidLive(dpid) && !groupAlive(sup.pgid), 5000, "the descendant and supervisor group to be gone");
    } finally {
        if (sup) { try { cancel(sup.ticket, { dir }); } catch { /* ended */ } }
        killGroupIfSafe(sup?.pgid);
        if (sup?.child?.pid) try { process.kill(sup.child.pid, "SIGKILL"); } catch { /* gone */ }
        killIfSafe(dpid);
    }
});

for (const [how, state, maxTimeMs, delayMs] of [["a cancel", "cancelled", null, 4000], ["the time cap", "timedout", 2500, 6000]]) {
    test(`detached job: after ${how}, the job's own process keeps the memory cap over a SIGTERM-ignoring tree that grows, and the ticket stays ${state} with the memory line`, { timeout: 25_000 }, async () => {
        const dir = tmpDir(), CAP = 512 * MB;
        const { cmd, dFile } = cancelGrower(dir, { delayMs });
        let ticket = null, pgid = null, dpid = null;
        try {
            ({ ticket } = submit({ cmd, cwd: ROOT, dir, maxTimeMs, deps: { ...bookDeps(20 * GB), memoryCap: CAP } }));
            await until(() => written(dFile) && look(ticket, { dir }).job.pid, 8000, "the job and its descendant");
            pgid = look(ticket, { dir }).job.pgid;
            dpid = Number(fs.readFileSync(dFile, "utf8"));
            if (maxTimeMs) await until(() => look(ticket, { dir }).job.termAt, 8000, "SIGTERM at the time cap");
            else assert.equal(cancel(ticket, { dir }), "running");
            const job = await waitFor(ticket, { dir, log: () => {} });
            assert.deepEqual([job.state, job.exit], [state, null], "the first cause stays the end state, with no exit code");
            assert.ok(!job.killAt, "the job stopped its own tree; no queue read had to");
            assert.ok(job.peakRss >= CAP, `recorded peak ${job.peakRss} is at or over the cap ${CAP}`);
            assert.ok(job.durationMs < 18_000, `killed at cap in ${job.durationMs} ms, not at the 30 s grace`);
            const log = fs.readFileSync(job.log, "utf8");
            const lines = log.split("\n").filter((l) => l.startsWith("test-slot: stopped: used "));
            assert.equal(lines.length, 1, log);
            assert.ok(lines[0].endsWith(`cap ${fmtBytes(CAP)} (${ticket}, memory cap)`), lines[0]);
            assert.match(log, /test-slot: stopped by SIGTERM: not a result\n/);
            assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false);
            await until(() => !pidLive(dpid) && !groupAlive(pgid), 5000, "the descendant and job group to be gone");
        } finally {
            if (ticket) cancel(ticket, { dir });
            killGroupIfSafe(pgid); killIfSafe(dpid);
        }
    });
}

test("memoryCapFor: 2 x the admitted price plus 4 GiB headroom under min(16 GiB, two thirds of physical memory); memoryCapOf reads the record's grant", () => {
    assert.deepEqual([MEMORY_CAP_FACTOR, MEMORY_CAP_HEADROOM / GB, MEMORY_CEILING_MAX / GB, MEMORY_CEILING_FRACTION, MEMORY_SAMPLE_FAR_MS, MEMORY_SAMPLE_NEAR_MS, MEMORY_GROWTH_NEAR / GB], [2, 4, 16, 2 / 3, 2000, 500, 1]);
    assert.equal(memoryCeiling(24 * GB), 16 * GB, "on 24 GB physical the ceiling is still 16 GB");
    assert.equal(memoryCeiling(12 * GB), 8 * GB, "a smaller machine lowers the ceiling to two thirds of physical memory");
    assert.equal(memoryCeiling(30 * GB), 16 * GB, "the hard ceiling is 16 GB whatever the machine");
    // A fixed 24 GB machine: the real one's ceiling would decide these on a small CI runner.
    const top = memoryCeiling(24 * GB);
    const p = (base, slope) => ({ base: base * GB, slope: slope * GB });
    assert.equal(memoryCapFor(p(1, 0.5), 1, top), 2 * 1.5 * GB + 4 * GB);
    assert.equal(memoryCapFor(p(1, 0.5), 8, top), 2 * 5 * GB + 4 * GB, "8 workers at 1 + 0.5 each: 2 x 5 + 4 GB");
    assert.equal(memoryCapFor(p(0, 7 / 8), 8, top), 16 * GB, "a full suite admitted at 7 GB would be 18 GB: the ceiling holds it at 16 GB");
    assert.equal(memoryCapFor(p(10, 2), 8, top), 16 * GB, "the fixed ceiling no job passes");
    assert.equal(memoryCapFor(p(1, 0.5), 8, memoryCeiling(12 * GB)), 8 * GB, "a faked 12 GB machine caps the same 14 GB job at 8 GB");
    assert.equal(memoryCapFor(p(0, 0), 0, top), 4 * GB, "workers count at least 1");
    const sizing = { base: 1 * GB, slope: 0.5 * GB };
    assert.equal(memoryCapOf({ jobs: 2, sizing }, top), 8 * GB, "from the recorded sizing and workers");
    assert.equal(memoryCapOf({ jobs: 2, sizing: { perWorker: GB } }, top), 8 * GB, "an upgrade record with perWorker only");
    assert.equal(memoryCapOf({}, top), memoryCapFor({ base: BASE_DEFAULT, slope: SLOPE_DEFAULT }, 1, top), "no price: the defaults at one worker");
    assert.equal(memoryCapOf({ memoryCap: 123456, jobs: 8, sizing }, top), 123456, "a recorded cap wins");
});

test("memorySampleMs: one interval switches on the half-cap side and on the growth side; samplePeak follows it with a fake clock and records the queue sum at its peak", () => {
    const cap = 10 * GB;
    const rows = [
        [null, 2 * GB, cap, MEMORY_SAMPLE_FAR_MS, "first sample, under half"],
        [2 * GB, 2.5 * GB, cap, MEMORY_SAMPLE_FAR_MS, "under half, grew 0.5 GB"],
        [2 * GB, 3 * GB, cap, MEMORY_SAMPLE_NEAR_MS, "under half, grew 1 GB: near"],
        [4.5 * GB, 4.9 * GB, cap, MEMORY_SAMPLE_FAR_MS, "under half, slow again"],
        [4.9 * GB, 5 * GB, cap, MEMORY_SAMPLE_NEAR_MS, "at half the cap: near"],
        [5 * GB, 5 * GB, cap, MEMORY_SAMPLE_NEAR_MS, "over half, even with no growth"],
        [4 * GB, 4 * GB, cap, MEMORY_SAMPLE_FAR_MS, "far and flat"],
        [1 * GB, 1 * GB, null, MEMORY_SAMPLE_FAR_MS, "no cap: far"],
    ];
    for (const [previous, current, c, want, what] of rows) assert.equal(memorySampleMs(previous, current, c), want, what);

    let clock = 0, reads = 0;
    let fig = { own: 2 * GB, queue: 9 * GB };
    const timers = [];
    let cleared = 0, hits = [];
    const done = samplePeak(123, 0, {
        cap, now: () => clock, read: () => { reads++; return fig.own; }, readQueue: () => fig.queue,
        setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
        clearTimer: () => { cleared++; },
        onCap: (h) => hits.push(h),
    });
    const step = (own, queue, by = 500) => { clock += by; fig = { own, queue }; timers.at(-1).fn(); return timers.at(-1).ms; };
    assert.equal(timers.at(-1).ms, MEMORY_SAMPLE_FAR_MS, "initial sample under half its cap schedules far");
    assert.equal(step(2.5 * GB, 8.8 * GB), MEMORY_SAMPLE_FAR_MS, "slow growth stays far");
    assert.equal(step(3.5 * GB, 8 * GB), MEMORY_SAMPLE_NEAR_MS, "grew 1 GB since the last sample: near");
    assert.equal(step(5.5 * GB, 7 * GB), MEMORY_SAMPLE_NEAR_MS, "at half its cap: near");
    assert.equal(step(4 * GB, 6 * GB), MEMORY_SAMPLE_FAR_MS, "back under half and slow: far");
    assert.equal(step(10 * GB, 20 * GB), MEMORY_SAMPLE_NEAR_MS, "at its cap: near, and onCap fires");
    assert.equal(hits.length, 1, "onCap once");
    const peakAt = clock;
    assert.deepEqual([hits[0].peak, hits[0].cap, hits[0].atMs, hits[0].queuePeakRss], [10 * GB, cap, peakAt, 20 * GB]);
    step(10 * GB, 25 * GB);
    assert.equal(hits.length, 1, "still one onCap after a second over-cap sample");
    const result = done();
    assert.equal(cleared, 1, "done clears the timer");
    assert.deepEqual([result.peakRss, result.peakAtMs, result.queuePeakRss], [10 * GB, peakAt, 20 * GB], "peak and queue sum at the sample that set it");
    const before = reads;
    timers.at(-1).fn();
    assert.equal(reads, before, "a stale timer callback after done does not sample");
});

test("samplePeak: a failed reading goes to 500 ms and stays there until a success, keeps the last good figure for growth, and counts failed readings", () => {
    // Above half the cap, then two failed readings: the 500 ms interval stays until a good reading returns.
    let clock = 0;
    const timers = [];
    let fig = { own: 55 * GB, fail: false };
    const done = samplePeak(process.pid, 0, {
        cap: 100 * GB, now: () => clock,
        read: () => (fig.fail ? null : fig.own),
        setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: () => {},
    });
    const step = (own, fail = false, by = 500) => { clock += by; fig = { own, fail }; timers.at(-1).fn(); return timers.at(-1).ms; };
    assert.equal(timers.at(-1).ms, MEMORY_SAMPLE_NEAR_MS, "initial reading above half its cap schedules 500 ms");
    assert.equal(step(0, true), MEMORY_SAMPLE_NEAR_MS, "a failed reading keeps 500 ms");
    assert.equal(step(0, true), MEMORY_SAMPLE_NEAR_MS, "still 500 ms while readings fail");
    assert.equal(step(56 * GB, false), MEMORY_SAMPLE_NEAR_MS, "after a successful reading the interval follows the reading again");
    const after = done();
    assert.equal(after.memoryReadFailures, 2, "both failed readings counted");
    assert.equal(after.peakRss, 56 * GB, "the failed zero reading never became the peak");

    // A failed reading is not stored as lastOwn: the next success compares growth with the last good figure.
    let clock2 = 0;
    const timers2 = [];
    let fig2 = { own: 6 * GB, fail: false };
    const done2 = samplePeak(process.pid, 0, {
        cap: 40 * GB, now: () => clock2,
        read: () => (fig2.fail ? null : fig2.own),
        setTimer: (fn, ms) => { const t = { fn, ms }; timers2.push(t); return t; }, clearTimer: () => {},
    });
    const step2 = (own, fail = false, by = 500) => { clock2 += by; fig2 = { own, fail }; timers2.at(-1).fn(); return timers2.at(-1).ms; };
    assert.equal(timers2.at(-1).ms, MEMORY_SAMPLE_FAR_MS, "initial 6 GB under half of 40 GB is far");
    assert.equal(step2(0, true), MEMORY_SAMPLE_NEAR_MS, "failed reading goes near");
    assert.equal(step2(6.5 * GB, false), MEMORY_SAMPLE_FAR_MS, "next good reading compared with the kept last good 6 GB: grew 0.5 GB, under half, far");
    assert.equal(done2().memoryReadFailures, 1, "one failed reading counted");
});

test("samplePeak: an RSS fallback where a footprint reader is expected is a failed reading; an RSS-only platform is not failed", () => {
    assert.equal(footprintReaderExpected("darwin"), true);
    assert.equal(footprintReaderExpected("linux"), true);
    assert.equal(footprintReaderExpected("win32"), false);
    const table = () => new Map([[process.pid, { ppid: 1, rss: 6 * GB }]]);
    const run = (platform) => {
        let clock = 0;
        const timers = [];
        const done = samplePeak(process.pid, 0, {
            cap: 40 * GB, platform, readTable: table, readFootprint: () => null, now: () => clock,
            setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: () => {},
        });
        return { done, timers };
    };
    const mac = run("darwin");
    assert.equal(mac.timers.at(-1).ms, MEMORY_SAMPLE_NEAR_MS, "RSS fallback under half the cap still goes near");
    const macDone = mac.done();
    assert.equal(macDone.memoryReadFailures, 2, "the initial sample and done() sample both counted as failed");
    assert.equal(macDone.peakRss, 6 * GB, "the RSS fallback is used for the peak");
    const win = run("win32");
    assert.equal(win.timers.at(-1).ms, MEMORY_SAMPLE_FAR_MS, "RSS-only platform reading 6 GB under half stays far");
    assert.equal(win.done().memoryReadFailures, 0, "RSS-only platform reading is not failed");
});

test("trackTree snapshots only the job's descendants with their start identities; treeLive ignores a pid reused at another start", () => {
    const old = "Mon Jan  1 00:00:00 2001", now = "Tue Jan  2 00:00:00 2001";
    const table = processTable(" 10 1 1000\n 11 10 2000\n 12 11 3000\n 20 1 4000\n");
    const starts = new Map([[11, now], [12, now], [20, now]]);
    const j = { ticket: "t", mode: "detached", state: "running", pid: 10, started: now };
    trackTree(j, { processTable: () => table, startTime: (pid) => starts.get(pid), alive: () => true });
    assert.deepEqual(j.tree.map((e) => e.pid).sort((a, b) => a - b), [11, 12], "the tree's pids, never the leader or a foreign tree");
    assert.equal(j.tree.find((e) => e.pid === 11).startedKey, startKey(now));
    assert.equal(treeLive(j, { alive: (pid) => starts.has(pid), startTime: (pid) => now }), true);
    assert.equal(treeLive(j, { alive: (pid) => starts.has(pid), startTime: (pid) => old }), false, "another start at the same pid is not the tracked process");
    const ended = { ...j, state: "done", tree: undefined };
    trackTree(ended, { processTable: () => table, startTime: () => now, alive: () => true });
    assert.equal(ended.tree, undefined, "an ended job is never tracked again");
});

test("an endless allocator is stopped at its small memory cap within a few samples: failed, exit 137, one line naming ticket, peak and cap", { timeout: 30_000 }, async () => {
    const dir = tmpDir(), CAP = 192 * MB;
    let ticket = null, pgid = null;
    try {
        const t = submit({ cmd: [process.execPath, "-e", allocator()], cwd: ROOT, dir, deps: { ...bookDeps(20 * GB), memoryCap: CAP } });
        ticket = t.ticket;
        await until(() => look(ticket, { dir }).job.pid, 5000, "the allocator job to start");
        pgid = look(ticket, { dir }).job.pgid;
        const job = await waitFor(ticket, { dir, log: () => {} });
        assert.deepEqual([job.state, job.exit], ["failed", 137], "a memory stop is failed, never done");
        assert.equal(job.termAt, undefined, "not a time cap stop");
        assert.ok(job.peakRss >= CAP, `recorded peak ${job.peakRss} is at or over the cap ${CAP}`);
        assert.ok(Number.isFinite(job.queuePeakRss) && job.queuePeakRss >= job.peakRss, `queue peak ${job.queuePeakRss} recorded at the job's peak ${job.peakRss}`);
        assert.ok(Number.isInteger(job.memoryReadFailures) && job.memoryReadFailures >= 0, `the ticket record counts failed readings: ${job.memoryReadFailures}`);
        assert.ok(job.durationMs <= 6 * MEMORY_SAMPLE_FAR_MS + 5000, `stopped in ${job.durationMs} ms, a few samples`);
        const log = fs.readFileSync(job.log, "utf8");
        const stopped = log.split("\n").filter((l) => l.startsWith("test-slot: stopped: used "));
        assert.equal(stopped.length, 1, log);
        assert.match(stopped[0], new RegExp(`^test-slot: stopped: used [0-9.]+ (?:B|KB|MB|GB), cap ${fmtBytes(CAP).replace(/[.]/g, "\\.")} \\(${ticket}, memory cap\\)$`));
        assert.equal(fs.existsSync(path.join(dir, "footprints.jsonl")), false, "a failed stop writes no footprint");
        await until(() => !groupAlive(pgid) && !pidLive(job.pid), 5000, "the stopped job's tree to be gone");
    } finally {
        if (ticket) cancel(ticket, { dir });
        killGroupIfSafe(pgid);
    }
});

test("an attached job whose first sample is over its cap never spawns its command and ends failed at 137 with the one memory-stop line", { timeout: 15_000 }, async () => {
    const dir = tmpDir(), marker = path.join(dir, "command-started");
    const cmd = [process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(marker)},"");setInterval(()=>{},1000)`];
    let sup = null;
    try {
        sup = await startAttachedSupervisor(dir, cmd, { deps: { ...bookDeps(20 * GB), memoryCap: 1 } });
        assert.equal(sup.granted.memoryCap, 1, "the granted record carries the small cap");
        sup.child.send({ type: "go", ticket: sup.ticket, dir, cmd, cwd: ROOT, jobs: sup.granted.jobs });
        const end = await sup.exited;
        assert.equal(end.code, 137, sup.err());
        assert.equal(fs.existsSync(sup.spawnLog), false, "the command was never spawned");
        assert.equal(fs.existsSync(marker), false, "no command process ever existed");
        const job = look(sup.ticket, { dir }).job;
        assert.deepEqual([job.state, job.exit], ["failed", 137]);
        const lines = sup.err().split("\n").filter((l) => l.startsWith("test-slot: stopped: used "));
        assert.equal(lines.length, 1, sup.err());
        assert.ok(lines[0].endsWith(`cap ${fmtBytes(1)} (${sup.ticket}, memory cap)`), lines[0]);
        assert.ok(job.peakRss >= 1);
        await until(() => !groupAlive(sup.pgid), 5000, "the supervisor's group to be gone");
    } finally {
        killGroupIfSafe(sup?.pgid);
        if (sup?.child?.pid) killIfSafe(sup.child.pid);
    }
});

test("a grandchild counts toward the job's footprint and is stopped by pid even in a process group of its own", { timeout: 30_000 }, async () => {
    const dir = tmpDir(), CAP = 192 * MB;
    const { cmd, gFile } = treeOutliving(dir, allocator());
    let ticket = null, pgid = null, gpid = null;
    try {
        const t = submit({ cmd, cwd: ROOT, dir, deps: { ...bookDeps(20 * GB), memoryCap: CAP } });
        ticket = t.ticket;
        await until(() => written(gFile) && look(ticket, { dir }).job.pid, 8000, "the job and its grandchild");
        pgid = look(ticket, { dir }).job.pgid;
        gpid = Number(fs.readFileSync(gFile, "utf8"));
        assert.ok(pidLive(gpid), "the grandchild is alive");
        assert.notEqual(pgidOf(gpid), pgid, "the grandchild is in its own process group, outside the job's group");
        const job = await waitFor(ticket, { dir, log: () => {} });
        assert.deepEqual([job.state, job.exit], ["failed", 137]);
        assert.ok(job.peakRss >= CAP, `the grandchild's memory counted: peak ${job.peakRss} of cap ${CAP}`);
        assert.match(fs.readFileSync(job.log, "utf8"), new RegExp(`test-slot: stopped: used [0-9.]+ (?:B|KB|MB|GB), cap ${fmtBytes(CAP).replace(/[.]/g, "\\.")} \\(${ticket}, memory cap\\)`));
        await until(() => !pidLive(gpid) && !groupAlive(pgid), 5000, "the grandchild and the job's group to be gone");
    } finally {
        if (ticket) cancel(ticket, { dir });
        killGroupIfSafe(pgid); killIfSafe(gpid);
    }
});

test("a process the queue did not start is never touched by a memory stop; a tracked pid with another start is not signalled", { timeout: 20_000 }, async () => {
    const dir = tmpDir();
    const foreign = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { detached: true, stdio: "ignore" });
    let ticket = null, pgid = null;
    try {
        await until(() => pidLive(foreign.pid), 5000, "the foreign process");
        const t = submit({ cmd: [process.execPath, "-e", allocator()], cwd: ROOT, dir, deps: { ...bookDeps(20 * GB), memoryCap: 1 } });
        ticket = t.ticket;
        await until(() => look(ticket, { dir }).job.pid, 5000, "the job to start");
        pgid = look(ticket, { dir }).job.pgid;
        const job = await waitFor(ticket, { dir, log: () => {} });
        assert.deepEqual([job.state, job.exit], ["failed", 137]);
        assert.ok(pidLive(foreign.pid), "the queue did not start it, so the memory stop did not stop it");
        assert.equal(groupAlive(foreign.pid), true, "nor its group");
        const old = "Mon Jan  1 00:00:00 2001";
        const rec = { ticket: "t", mode: "attached", state: "running", pid: 1, started: old, startedKey: startKey(old), startedUtcKey: startKey(old),
            tree: [{ pid: foreign.pid, started: old, startedKey: startKey(old), startedUtcKey: startKey(old) }] };
        const sent = [];
        assert.equal(signalJob(rec, "SIGTERM", { signal: (target, sig) => sent.push([target, sig]), selfPgid: ownPgid() }), false, "the pid at another start is refused");
        assert.deepEqual(sent, []);
        assert.equal(treeLive(rec), false, "treeLive refuses the reused pid too");
        assert.ok(pidLive(foreign.pid), "still alive");
    } finally {
        if (ticket) cancel(ticket, { dir });
        killGroupIfSafe(pgid);
        killIfSafe(foreign.pid);
    }
});

test("timeout: a descendant that left the job's process group is tracked and stopped by pid", { timeout: 20_000 }, async () => {
    const dir = tmpDir(), { cmd, gFile } = treeOutliving(dir);
    let ticket = null, pgid = null, gpid = null;
    try {
        const t = submit({ cmd, cwd: ROOT, dir, maxTimeMs: 400, deps: { ...bookDeps(20 * GB), memoryCap: 1 * GB } });
        ticket = t.ticket;
        await until(() => written(gFile) && look(ticket, { dir }).job.pid, 8000, "the job and its detached grandchild");
        pgid = look(ticket, { dir }).job.pgid;
        gpid = Number(fs.readFileSync(gFile, "utf8"));
        assert.notEqual(pgidOf(gpid), pgid, "the grandchild is in its own process group");
        const done = await waitFor(ticket, { dir, deps: { killGraceMs: 500 }, log: () => {} });
        assert.equal(done.state, "timedout");
        await until(() => !pidLive(gpid) && !groupAlive(pgid), 5000, "the detached grandchild and the job group to be gone");
    } finally {
        if (ticket) cancel(ticket, { dir });
        killGroupIfSafe(pgid); killIfSafe(gpid);
    }
});

test("cancel: a descendant in its own process group is tracked by pid and stopped before the ticket ends", { timeout: 20_000 }, async () => {
    const dir = tmpDir(), { cmd, gFile } = treeOutliving(dir);
    let ticket = null, pgid = null, gpid = null;
    try {
        const t = submit({ cmd, cwd: ROOT, dir, deps: { ...bookDeps(20 * GB), memoryCap: 1 * GB } });
        ticket = t.ticket;
        await until(() => written(gFile) && look(ticket, { dir }).job.pid, 8000, "the job and its detached grandchild");
        pgid = look(ticket, { dir }).job.pgid;
        gpid = Number(fs.readFileSync(gFile, "utf8"));
        assert.notEqual(pgidOf(gpid), pgid, "the grandchild is in its own process group");
        assert.equal(cancel(ticket, { dir }), "running");
        assert.ok(look(ticket, { dir }).job.tree?.some((e) => e.pid === gpid), "the record tracks the grandchild by pid");
        await until(() => !pidLive(gpid) && look(ticket, { dir }).job.state === "cancelled", 8000, "cancel to stop the detached grandchild and end the ticket");
        // The supervisor leads the group and exits just after it writes the ticket's end.
        await until(() => !groupAlive(pgid), 5000, "the supervisor to exit and leave the group empty");
        assert.equal(groupAlive(pgid), false);
    } finally {
        if (ticket) cancel(ticket, { dir });
        killGroupIfSafe(pgid); killIfSafe(gpid);
    }
});
