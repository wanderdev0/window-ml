// The queue holds `node --test` to the workers it granted, and prices Python test files by the worker (test-slot.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LIMIT_VERSION, PYTHON_CLASS, PYTHON_FIRST_PRICE, SCRIPT_VERSION, acquire, atGrant, finish, grantLine, look, priceFor, startNext, submit, waitFor } from "../scripts/test-slot.mjs";
import { GENRES } from "../scripts/test-genres.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GB = 1024 ** 3;
const SLOT = path.join(ROOT, "scripts", "test-slot.mjs");
const tmpDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "slot-limit-")));
const [PY, PY2] = GENRES.python.files.map((f) => `tests/${f}`);
const A = "tests/a.test.mjs", B = "tests/b.test.mjs";

// --- the command as it is started ---

test("atGrant: node --test gets the grant as its limit; a lower one of its own stays, a higher one comes down, in both spellings", () => {
    const rows = [
        [["node", "--test", A, B], ["node", "--test", "--test-concurrency=2", A, B], 2],
        [["node", "--import", "tsx", "--test", "--test-timeout=5", A], ["node", "--import", "tsx", "--test", "--test-concurrency=2", "--test-timeout=5", A], 2],
        [["node", "--test", "--", A], ["node", "--test", "--test-concurrency=2", "--", A], 2],
        [["node", "--test", "--test-concurrency=1", A, B], ["node", "--test", "--test-concurrency=1", A, B], 1],
        [["node", "--test", "--test-concurrency", "1", A, B], ["node", "--test", "--test-concurrency", "1", A, B], 1],
        [["node", "--test", "--test-concurrency=8", A, B], ["node", "--test", "--test-concurrency=2", A, B], 2],
        [["node", "--test-concurrency", "8", "--test", A, B], ["node", "--test-concurrency", "2", "--test", A, B], 2],
        [[process.execPath, "--test", "--test-concurrency=2", A], [process.execPath, "--test", "--test-concurrency=2", A], 2],
        // The value of another option is never read as the flag.
        [["node", "--test", "--test-name-pattern", "--test-concurrency=8", A], ["node", "--test", "--test-concurrency=2", "--test-name-pattern", "--test-concurrency=8", A], 2],
    ];
    for (const [cmd, run, limit] of rows) {
        const before = JSON.stringify(cmd);
        assert.deepEqual(atGrant(cmd, 2), { cmd: run, limit }, before);
        assert.equal(JSON.stringify(cmd), before, "the submitted command is not changed");
    }
});

test("atGrant: a command the parser does not read is started as it was submitted", () => {
    const rows = [
        ["sh", "-c", `node --test ${A} ${B}`], ["bash", "loop.sh"], ["python3", "mutants.py", A], ["npm", "test"], ["npx", "tsx", "--test", A],
        ["node", "scripts/test.mjs", "core"], ["node", "--test"], ["node", "--test", "tests/*.test.mjs"], ["node", "--test", "--unknown", A], ["node", "--test", A, "--test-concurrency=8"],
        ["node", "--test", "--test-concurrency=0", A], ["node", "build.mjs"], ["timeout", "60", "node", "--test", A], ["deno", "--test", A],
    ];
    for (const cmd of rows) {
        const r = atGrant(cmd, 2);
        assert.equal(r.cmd, cmd, JSON.stringify(cmd));
        assert.equal(r.limit, null);
    }
    for (const jobs of [null, undefined, 0]) assert.equal(atGrant(["node", "--test", A], jobs).limit, null, "no grant, no limit");
});

// --- the record and the grant line ---

/** The job of a command granted `jobs` workers, as startNext leaves it. */
function granted(cmd, jobs) {
    const job = { ticket: "t", mode: "attached", kind: "unit", cmd, cwd: "/", key: "k", clone: "/c", by: { pid: process.pid, started: "s" }, state: "queued", sv: SCRIPT_VERSION, submittedAt: new Date().toISOString() };
    startNext({ jobs: [job] }, tmpDir(), { memory: () => ({ available: 99 * GB, coming: 0, total: 0, cores: 10 }), kind: () => ({ perWorker: GB, cap: jobs }), resident: () => 0, joinBench: () => {} });
    assert.equal(job.jobs, jobs);
    return job;
}

test("a grant keeps the submitted command and the limit in the record, and prints the command as it is run", () => {
    const cmd = ["node", "--test", "--test-concurrency=8", A, B], job = granted(cmd, 3);
    assert.deepEqual([job.cmd, job.limit], [cmd, 3]);
    assert.ok(grantLine(job).endsWith(`\ntest-slot: runs as: node --test --test-concurrency=3 ${A} ${B}`), grantLine(job));
    const other = granted(["npm", "test"], 3);
    assert.equal(Object.hasOwn(other, "limit"), false);
    assert.doesNotMatch(grantLine(other), /runs as/);
});

/** Six test files that each sleep and mark their start and end in `log`; `most(log)` is how many were alive at once. */
const sleepers = (dir, log) => Array.from({ length: 6 }, (_, i) => {
    const f = path.join(dir, `s${i}.test.mjs`);
    fs.writeFileSync(f, `import { test } from "node:test"; import fs from "node:fs";
test("sleep", async () => { fs.appendFileSync(${JSON.stringify(log)}, "+"); await new Promise((r) => setTimeout(r, 700)); fs.appendFileSync(${JSON.stringify(log)}, "-"); });\n`);
    return f;
});
const most = (log) => { let alive = 0, top = 0; for (const c of fs.readFileSync(log, "utf8")) { alive += c === "+" ? 1 : -1; top = Math.max(top, alive); } return top; };

test("six test files on a grant of two: never more than two alive at once and all six run, attached and detached", { timeout: 90_000 }, async () => {
    const queue = { memory: () => ({ available: 99 * GB, coming: 0, total: 0, cores: 10 }), kind: () => ({ perWorker: GB, cap: 2 }), joinBench: () => {} };
    for (const mode of ["attached", "detached"]) {
        const dir = tmpDir(), log = path.join(dir, "log"), files = sleepers(dir, log);
        const slots = path.join(dir, "queue"), env = { PATH: process.env.PATH, HOME: dir, TEST_SLOT_DIR: slots, TEST_SLOT_POLL_MS: "20" };
        const cmd = [process.execPath, "--test", "--test-reporter=dot", ...files];
        if (mode === "attached") {
            const r = await acquire({ cmd, cwd: dir, env, log: () => {}, deps: { autoRouteEnabled: () => false, queue } });
            assert.deepEqual([r.jobs, r.code], [2, 0], mode);
        } else {
            const { ticket } = submit({ cmd, cwd: dir, env, dir: slots, deps: queue, tree: { clone: dir, head: "h", dirty: "d" } });
            const job = await waitFor(ticket, { dir: slots, deps: queue, log: () => {} });
            assert.deepEqual([job.jobs, job.exit, job.limit], [2, 0, 2], mode);
        }
        assert.deepEqual([fs.readFileSync(log, "utf8").length, most(log)], [12, 2], mode);
    }
});

test("`run` inside a job, which starts the command itself, holds it to that job's grant", { timeout: 60_000 }, () => {
    const dir = tmpDir(), log = path.join(dir, "log"), files = sleepers(dir, log);
    const env = { PATH: process.env.PATH, HOME: dir, TEST_SLOT_DIR: path.join(dir, "queue"), TEST_SLOT_TICKET: "outer", TEST_SLOT_JOBS: "2" };
    const r = spawnSync(process.execPath, [SLOT, "run", "--", process.execPath, "--test", "--test-reporter=dot", ...files], { cwd: dir, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual([fs.readFileSync(log, "utf8").length, most(log)], [12, 2]);
    assert.ok(!fs.existsSync(path.join(dir, "queue", "queue.json")), "it did not queue again");
});

// --- the price of Python test files ---

test("submit: named files with one from the python genre are a class of their own", () => {
    const cls = (cmd, kind = "unit") => {
        const dir = tmpDir();
        const { ticket } = submit({ cmd, cwd: ROOT, kind, ...(kind === "batch" ? { workers: 1 } : {}), mode: "attached", env: {}, dir, deps: { memory: () => ({ available: 99 * GB, total: 99 * GB, cores: 10 }), joinBench: () => {} }, tree: { clone: ROOT, head: "h", dirty: "d" } });
        return JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")).jobs.find((j) => j.ticket === ticket).class;
    };
    assert.equal(cls(["node", "--test", A, PY]), PYTHON_CLASS);
    assert.equal(cls(["node", "--test", A, PY], "batch"), PYTHON_CLASS);
    assert.equal(cls(["node", "scripts/test.mjs", "--files", PY]), PYTHON_CLASS);
    assert.equal(cls(["node", "--test", A, B]), "files");
    assert.equal(cls(["python3", "mutants.py", PY], "batch"), undefined, "a script that is only told the file's name");
    assert.equal(cls(["node", "scripts/test.mjs", "python"]), "suite:python", "the runner's genre keeps its own history");
});

test("priceFor: Python files cost the first price until eight runs of version 9 are recorded, then their p90 a worker", () => {
    const rec = (gbPerWorker, jobs, extra = {}) => ({ kind: "unit", jobs, peakRss: gbPerWorker * jobs * GB, class: PYTHON_CLASS, shape: `node --test ${PY}`, sv: LIMIT_VERSION, ...extra });
    const price = (records, kind = "unit") => priceFor(records, { kind, shape: `node --test ${PY}`, cls: PYTHON_CLASS });
    const first = { base: 0, slope: PYTHON_FIRST_PRICE, measured: 0, from: "first" };
    assert.equal(PYTHON_FIRST_PRICE, 1.5 * GB);
    const seven = Array.from({ length: 7 }, (_, i) => rec(1, 1 + (i % 3)));
    assert.deepEqual(price([]), first);
    assert.deepEqual(price(seven), first);
    assert.deepEqual(price([...seven, rec(1, 2, { sv: undefined }), rec(1, 2, { sv: LIMIT_VERSION - 1 }), rec(1, 2, { class: "files" })]), first, "an older record names a wrong number of workers");
    const eight = [...seven, rec(3, 2, { kind: "batch" })];
    assert.deepEqual(price(eight), { base: 0, slope: 3 * GB, measured: 8, from: "class" }, "unit and batch runs count together");
    assert.deepEqual(price(eight, "batch"), price(eight));
    assert.notEqual(priceFor(eight, { kind: "unit", shape: `node --test ${A} ${PY2}`, cls: "files" }).slope, 3 * GB, "other files are priced as before");
    assert.match(grantLine({ cmd: ["x"], jobs: 2, sizing: { ...first, available: 9 * GB, total: 0 } }), /~3\.0 GB for the run: 1\.5 GB a worker, a first price for Python test files until 8 runs are measured;/);
});

test("eight finished runs of Python files are recorded with the script's version, and the ninth is priced from them", () => {
    const dir = tmpDir(), deps = { memory: () => ({ available: 99 * GB, coming: 0, total: 0, cores: 10 }), resident: () => 0, joinBench: () => {}, leaveBench: () => {} };
    const file = path.join(dir, "queue.json"), froms = [];
    for (let i = 0; i < 9; i++) {
        const { ticket } = submit({ cmd: ["node", "--test", PY, PY2], cwd: ROOT, mode: "attached", env: {}, dir, deps, tree: { clone: ROOT, head: `h${i}`, dirty: null } });
        const { job } = look(ticket, { dir, deps });
        assert.deepEqual([job.state, job.jobs], ["running", 2]);
        froms.push([job.sizing.from, job.sizing.slope]);
        // It ran long enough to be measured: the grant is moved a minute back.
        const q = JSON.parse(fs.readFileSync(file, "utf8"));
        q.jobs.find((j) => j.ticket === ticket).grantedAt = new Date(Date.now() - 60_000).toISOString();
        fs.writeFileSync(file, JSON.stringify(q));
        finish(ticket, 0, { dir, deps, peak: 5 * GB });
    }
    const lines = fs.readFileSync(path.join(dir, "footprints.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => [l.class, l.sv]), Array(9).fill([PYTHON_CLASS, SCRIPT_VERSION]));
    assert.deepEqual(froms, [...Array(8).fill(["first", PYTHON_FIRST_PRICE]), ["class", 2.5 * GB]]);
});
