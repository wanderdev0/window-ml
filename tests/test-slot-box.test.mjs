// The opt-in test-slot box client: local validation, the closed failure reasons, counted polling, stopping only its
// own enqueued run, raw-log handling and the opt-in CLI flag. The fake server is a local http server; no test reads
// ~/.config/test-jobs or calls a real box.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";
import { CHANGE_MAX_PACKED } from "../scripts/box-patch.mjs";
import {
    BOX_PARAMS_MAX_BYTES, BOX_JOBS, BOX_REASONS, BOX_STATES, boxLabel, boxRunId, boxStatus, boxState, boxFailureLine, boxRefusal,
    attemptBoxJob, capTimedOut, boxExitCode, boxReplyExitCode, boxTimeStopped, boxMemoryStopped, boxMemoryStopLine, boxTimeStopLine, boxMemoryStopClause, boxTimeStopClause, defaultCleanTree, defaultHeadSha, defaultIsAncestor, defaultRemoteHeads, defaultRemoteUrl,
    formatBoxSummary, isWindowMlRemote, parseUnitCounts, readBoxConfig, validRunId,
    boxChromiumStatus, boxJobFor, loadExpectedSkipTitles, parseSkippedTitles, sameSkipTitles, unitContractOk,
    autoRouteEnabled, DEFAULT_EXPECTED_SKIPS_FILE, readBoxQueue, endsWithoutLaptop, browserShardFits, browserSpecs, failedBrowserTitles, keptPictures, partOnly,
} from "../scripts/test-slot-box.mjs";
import { acquire, autoRouteCandidate, autoRouteEnvRefusal, routeToBox, startTime, MAX_RUNS, SCRIPT_VERSION, versionRefusal } from "../scripts/test-slot.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SLOT = path.join(ROOT, "scripts", "test-slot.mjs");
const TMP = () => fs.mkdtempSync(path.join(os.tmpdir(), "test-slot-box-"));
const KEY = "fake-laptop-key-not-real";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const HEAD = "fedcba9876543210fedcba9876543210fedcba98";

/** The client-chosen run id sent in an enqueue body. */
const sentRunId = (r) => JSON.parse(r.body).dagRunId;
/** Reply with the run id the client chose, as the box does. */
const replyRunId = (r, res) => res.end(JSON.stringify({ dagRunId: sentRunId(r) }));
/** Reply to the box queue read with the counts automatic routing checks. */
const queueReply = (res, { queuedCount = 0, runningCount = 0, maxConcurrency = 2 } = {}) =>
    res.end(JSON.stringify({ name: "tests", type: "global", maxConcurrency, runningCount, queuedCount, running: [] }));

/** A local fake box: records every request (method, path, headers, body), then calls `handler`. */
async function fakeBox(handler = null) {
    const requests = [];
    const server = http.createServer((req, res) => {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
            const r = { method: req.method, path: req.url, headers: req.headers, body };
            requests.push(r);
            if (handler) handler(r, res);
            else replyRunId(r, res);
        });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    return {
        base, requests,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
    };
}

/** Write the two injectable config files in a fresh folder. */
function configFor(base, key = KEY) {
    const dir = TMP();
    fs.writeFileSync(path.join(dir, "url"), `${base}\n`);
    fs.writeFileSync(path.join(dir, "laptop_key"), `${key}\n`);
    return dir;
}

/** A temp HOME whose fixed auto-route config folder holds the fake box config and the auto_route switch. */
function tempHomeAutoBox(base) {
    const home = TMP();
    const dir = path.join(home, ".config", "test-jobs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "url"), `${base}\n`);
    fs.writeFileSync(path.join(dir, "laptop_key"), `${KEY}\n`);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    return home;
}

/** A queue folder holding one live running job so a new unit job would wait at TEST_SLOT_MAX_RUNS=1. */
function heldQueue() {
    const dir = TMP();
    const started = startTime(process.pid);
    const held = {
        ticket: "held", mode: "attached", kind: "unit", cmd: ["x"], cwd: ROOT, key: "k", clone: ROOT,
        by: { pid: process.pid, started }, state: "running", sv: SCRIPT_VERSION, pid: process.pid,
        started, grantedAt: new Date().toISOString(), jobs: 2,
    };
    fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify({ jobs: [held] }));
    return dir;
}

/** Env for spawning the CLI with ROOT as cwd while its git checks see a throwaway clean, pushed checkout. */
function rootGitEnv(g) {
    return { GIT_DIR: path.join(g.repo, ".git"), GIT_WORK_TREE: g.repo };
}

/** Env for a spawned CLI that must exercise auto-routing regardless of the test runner's CI and job variables. */
function autoRouteChildEnv(overrides = {}) {
    const env = { ...process.env, ...overrides };
    for (const name of ["CI", "GITHUB_ACTIONS", "TEST_SLOT_TICKET", "TEST_SLOT_JOBS", "LIVE", "NODE_OPTIONS"]) {
        if (!(name in overrides)) env[name] = "";
    }
    for (const name of Object.keys(env)) {
        if (!(name in overrides) && /^(E2E_|WML_|BENCH_|REVIEW_LOAD_|OPENWEBUI_)/.test(name)) env[name] = "";
    }
    return env;
}

/** A box attempt that passes local validation without touching git or the user's config. */
function attempt(box, extra = {}) {
    const dir = configFor(box.base);
    const logDir = TMP();
    return attemptBoxJob({
        job: "unit", sha: SHA, cwd: "/fake/repo",
        configDir: dir, logDir, pollMs: 0, maxPolls: 3, requestTimeoutMs: 100,
        cleanTree: () => true,
        boxMark: () => "commits", headSha: () => SHA,
        remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
        remoteHeads: () => [SHA],
        isAncestor: () => false,
        expectedSkipTitles: null,
        ...extra,
    });
}

const EXPECTED_SKIPS = loadExpectedSkipTitles();

/** A unit log that satisfies the committed contract unless an option breaks one part of it. */
function unitContractLog({ state = "succeeded", titles = EXPECTED_SKIPS.titles, chromium = true, summarySkipped = null, fail = null } = {}) {
    const lines = [];
    if (chromium === true) lines.push("chromium: available (Playwright 1.62.1)");
    else if (chromium === "missing") lines.push("chromium: MISSING, tests that need it are skipped (this commit has Playwright 1.62.0, the image 1.62.1)");
    else if (chromium === "double") {
        lines.push("chromium: available (Playwright 1.62.1)");
        lines.push("chromium: MISSING, tests that need it are skipped (this commit has Playwright 1.62.0, the image 1.62.1)");
    }
    for (const t of titles) lines.push(`﹣ ${t} (0.1ms) # reason`);
    const skipped = summarySkipped ?? titles.length;
    const fails = fail ?? (state === "failed" ? 1 : 0);
    const pass = 100 - skipped - fails;
    lines.push(`ℹ tests 100`, `ℹ pass ${pass}`, `ℹ fail ${fails}`, `ℹ skipped ${skipped}`);
    return `${lines.join("\n")}\n`;
}

function assertNoLeak(value, base, key = KEY) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    assert.ok(!text.includes(base), `output carried the fake address: ${text}`);
    assert.ok(!text.includes(key), `output carried the fake key: ${text}`);
}

const isOutput = (text) => /^box (unit|build) [0-9a-f]{40}: /.test(text);

// --- choosing a box job: refusals before any request ---

test("boxRefusal refuses an unknown job, short sha, dirty tree, other remote and local-only sha before any box request", async () => {
    const box = await fakeBox();
    try {
        const common = {
            cwd: "/fake/repo", configDir: configFor(box.base), logDir: TMP(),
            cleanTree: () => true,
            boxMark: () => "commits", headSha: () => SHA,
            remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
            remoteHeads: () => [HEAD],
            isAncestor: () => false,
            pollMs: 0,
        };
        const cases = [
            ["unknown job", { job: "lint", sha: SHA }, /unknown job/],
            ["short sha", { job: "unit", sha: SHA.slice(0, 12) }, /full 40-character sha/],
            ["arbitrary ref", { job: "unit", sha: "origin/main" }, /full 40-character sha/],
            ["dirty tree", { job: "unit", sha: SHA, cleanTree: () => false }, /dirty/],
            ["commit differs from HEAD", { job: "unit", sha: SHA, headSha: () => HEAD }, /must equal the checked-out HEAD/],
            ["other remote", { job: "unit", sha: SHA, remoteUrl: () => "https://github.com/other/repo.git" }, /window-ml's GitHub remote/],
            ["no remote refs", { job: "unit", sha: SHA, remoteHeads: () => null }, /cannot read pushed branch heads/],
            ["local-only sha", { job: "unit", sha: SHA, isAncestor: () => false }, /not reachable from a pushed branch/],
        ];
        for (const [name, extra, why] of cases) {
            const r = await attemptBoxJob({ ...common, ...extra });
            assert.ok(r.refused, `${name} was not refused`);
            assert.match(r.refused, why, name);
            assert.equal(r.fallback, undefined, `${name} must not be a fallback`);
        }
        assert.equal(box.requests.length, 0, "a local refusal made no box request");
    } finally { await box.close(); }
});

test("boxRefusal accepts a commit equal to a pushed head or an ancestor of one, not merely a local object", () => {
    const base = {
        job: "unit", cwd: "/c", cleanTree: () => true,
        remoteUrl: () => "git@github.com:wanderdev0/window-ml.git",
        remoteHeads: () => [HEAD],
    };
    assert.deepEqual(boxRefusal({ ...base, sha: HEAD.toUpperCase(), headSha: () => HEAD, isAncestor: () => false }), { ok: true, sha: HEAD });
    const seen = [];
    assert.deepEqual(boxRefusal({ ...base, sha: SHA, boxMark: () => "commits", headSha: () => SHA, isAncestor: (_cwd, sha, head) => { seen.push([sha, head]); return true; } }), { ok: true, sha: SHA });
    assert.deepEqual(seen, [[SHA, HEAD]]);
    assert.match(boxRefusal({ ...base, sha: SHA, headSha: () => HEAD, isAncestor: () => true }).refused, /must equal the checked-out HEAD/);
    assert.match(boxRefusal({ ...base, sha: SHA, boxMark: () => "commits", headSha: () => SHA, isAncestor: () => false }).refused, /not reachable from a pushed branch/);
});

test("isWindowMlRemote accepts window-ml's GitHub remote shapes and rejects every other repository or URL", () => {
    for (const url of [
        "https://github.com/wanderdev0/window-ml.git",
        "https://github.com/wanderdev0/window-ml",
        "git@github.com:wanderdev0/window-ml.git",
        "ssh://git@github.com/wanderdev0/window-ml.git",
    ]) assert.equal(isWindowMlRemote(url), true, url);
    for (const url of [
        null, "", "https://github.com/wanderdev0/window-ml-hub.git", "https://github.com/other/window-ml.git",
        "http://github.com/wanderdev0/window-ml.git", "/local/window-ml", "file:///tmp/window-ml",
    ]) assert.equal(isWindowMlRemote(url), false, String(url));
});

// --- one status reply and one summary line, kept safe ---

test("boxStatus enumerates the five labels and reads missing, odd, top-level-only or non-object replies as unknown", () => {
    for (const state of BOX_STATES) {
        assert.equal(boxStatus({ dagRunDetails: { statusLabel: state, startedAt: "s", finishedAt: "f", nodes: [{ error: "e" }] } }).state, state);
    }
    for (const reply of [
        null, undefined, {}, [], "succeeded", { status: "succeeded" }, { dagRunDetails: null }, { dagRunDetails: [] },
        { dagRunDetails: {} }, { dagRunDetails: { statusLabel: null } }, { dagRunDetails: { statusLabel: "SUCCEEDED" } },
        { dagRunDetails: { statusLabel: "done" } }, { dagRunDetails: { statusLabel: 1 } },
    ]) assert.equal(boxState(reply), "unknown", JSON.stringify(reply));
    const s = boxStatus({ dagRunDetails: { statusLabel: "failed", startedAt: "a", finishedAt: 3, nodes: [{ error: "boom" }, { error: "second" }] } });
    assert.deepEqual(s, { state: "failed", startedAt: "a", finishedAt: null, error: "boom" });
});

test("formatBoxSummary reports unit tests/pass/fail/skipped and build state, using digits only and no raw text", () => {
    const log = `noise ${KEY} at http://127.0.0.1:9/\nℹ tests 42\nℹ pass 40\nℹ fail 1\nℹ skipped 2\nℹ duration_ms 9.5\n`;
    assert.deepEqual(parseUnitCounts(log), { tests: 42, pass: 40, fail: 1, skipped: 2 });
    const unit = formatBoxSummary({ job: "unit", sha: SHA, state: "succeeded", logText: log });
    assert.ok(isOutput(unit));
    assert.equal(unit, `${boxLabel("unit", SHA)}: succeeded; tests 42, pass 40, fail 1, skipped 2`);
    assertNoLeak(unit, "http://127.0.0.1:9/", KEY);
    assert.ok(formatBoxSummary({ job: "unit", sha: SHA, state: "failed", logText: "no counts" }).endsWith("test counts not found in log"));
    assert.equal(formatBoxSummary({ job: "build", sha: SHA, state: "succeeded", logText: log }), `${boxLabel("build", SHA)}: succeeded`);
});

test("boxFailureLine prints one closed reason and rejects any other string", () => {
    for (const reason of BOX_REASONS) {
        const line = boxFailureLine(reason);
        assert.match(line, /falling back to the laptop queue/);
        assert.ok(line.includes(`(${reason})`));
    }
    assert.ok(boxFailureLine(`leak ${KEY} http://127.0.0.1:9/`).includes("(bad reply)"));
    assertNoLeak(boxFailureLine(`leak ${KEY} http://127.0.0.1:9/`), "http://127.0.0.1:9/", KEY);
});

test("the leak check would catch an output carrying the fake address or key (control)", () => {
    assert.throws(() => assertNoLeak(`saw ${KEY}`, "http://127.0.0.1:9/", KEY), /fake key/);
    assert.throws(() => assertNoLeak("saw http://127.0.0.1:9/", "http://127.0.0.1:9/", KEY), /fake address/);
});

// --- failure modes fall back and never leak ---

const failCases = [
    ["unreachable: closed port", async () => {
        const box = await fakeBox();
        const base = box.base;
        await box.close();
        return { base, requests: [], close: async () => {} };
    }, {}, "unreachable"],
    ["timeout: status hangs after enqueue", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        // status intentionally never answers
    }), { requestTimeoutMs: 40, maxPolls: 2 }, "timeout"],
    ["timeout: enqueue hangs", () => fakeBox(() => { /* never answers */ }), { requestTimeoutMs: 40 }, "timeout"],
    ["unauthorized: 401 with a body carrying the address and key", () => fakeBox((r, res) => {
        res.statusCode = 401;
        res.end(`denied ${r.headers.authorization} at http://${r.headers.host}/`);
    }), {}, "unauthorized"],
    ["frozen: queued past the poll limit", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "queued" } }));
    }), { maxPolls: 2, pollMs: 0 }, "frozen"],
    ["bad reply: non-200 enqueue", () => fakeBox((r, res) => {
        res.statusCode = 500;
        res.end(`${KEY} at http://${r.headers.host}/`);
    }), {}, "bad reply"],
    ["bad reply: malformed enqueue JSON", () => fakeBox((r, res) => res.end(`not json ${KEY}`)), {}, "bad reply"],
    ["bad reply: enqueue without a run id", () => fakeBox((r, res) => res.end(JSON.stringify({ ok: true }))), {}, "bad reply"],
    ["bad reply: non-200 status after enqueue", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else { res.statusCode = 502; res.end(`${KEY} http://${r.headers.host}/`); }
    }), {}, "bad reply"],
    ["bad reply: non-200 log download", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) { res.statusCode = 500; res.end(KEY); }
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    }), {}, "bad reply"],
    ["unknown state: missing statusLabel", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { startedAt: "x" } }));
    }), {}, "unknown state"],
    ["unknown state: odd statusLabel", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "paused" } }));
    }), {}, "unknown state"],
    ["unknown state: top-level-only status", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ status: "succeeded" }));
    }), {}, "unknown state"],
];

for (const [name, makeBox, extra, reason] of failCases) {
    test(`falls back without leaking: ${name}`, async () => {
        const box = await makeBox();
        try {
            const r = await attempt(box, extra);
            assert.equal(r.ok, false, name);
            assert.equal(r.fallback, true, name);
            assert.equal(r.reason, reason, name);
            assert.ok(BOX_REASONS.includes(r.reason), name);
            assertNoLeak(JSON.stringify(r), box.base, KEY);
            assertNoLeak(boxFailureLine(r.reason), box.base, KEY);
        } finally { await box.close(); }
    });
}

// --- stopping, counted waits and terminal results ---

test("a returned run id that is not the client's own safe id is bad reply and is never addressed", async () => {
    for (const id of ["ok", "run-1", "run_1.a"]) assert.equal(validRunId(id), true, id);
    for (const id of ["", ".", "..", "../run", "a/b", "http://127.0.0.1:9/x", "a b", "a:b", "x".repeat(129)]) assert.equal(validRunId(id), false, id);
    for (const id of [".", "..", "http://127.0.0.1:9/x", "../run", "a/b", "run-other"]) {
        const box = await fakeBox((r, res) => res.end(JSON.stringify({ dagRunId: id })));
        try {
            const r = await attempt(box);
            const own = sentRunId(box.requests[0]);
            assert.equal(r.ok, false, id);
            assert.equal(r.fallback, true, id);
            assert.equal(r.reason, "bad reply", id);
            assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), [
                "POST /dags/unit/enqueue",
                `GET /dag-runs/unit/${own}`,
                `POST /dag-runs/unit/${own}/stop`,
            ], `${id} queried and stopped only the client's own id`);
            assert.ok(box.requests.every((x) => !x.path.includes(id)), `${id} was never addressed`);
            assertNoLeak(JSON.stringify(r), box.base, KEY);
        } finally { await box.close(); }
    }
});


test("stop sends only the id this process enqueued, after the last counted poll, with the key on every configured request", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "queued" } }));
    });
    try {
        const sleeps = [];
        const r = await attempt(box, { maxPolls: 2, pollMs: 7, sleep: async (ms) => { sleeps.push(ms); } });
        const own = sentRunId(box.requests[0]);
        assert.equal(r.reason, "frozen");
        assert.deepEqual(sleeps, [7], "one sleep between two counted polls, no wall-clock bound");
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), [
            "POST /dags/unit/enqueue",
            `GET /dag-runs/unit/${own}`,
            `GET /dag-runs/unit/${own}`,
            `POST /dag-runs/unit/${own}/stop`,
        ]);
        for (const req of box.requests) assert.equal(req.headers.authorization, `Bearer ${KEY}`);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 1);
        assert.ok(!box.requests.some((x) => x.path.includes("run-other")), "never another run's id");
    } finally { await box.close(); }
});

test("a status timeout stops the run this process enqueued before falling back", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
    });
    try {
        const r = await attempt(box, { requestTimeoutMs: 40, maxPolls: 2 });
        const own = sentRunId(box.requests[0]);
        assert.equal(r.reason, "timeout");
        assert.equal(r.fallback, true);
        assert.deepEqual(box.requests.filter((x) => x.path.endsWith("/stop")).map((x) => `${x.method} ${x.path}`), [`POST /dag-runs/unit/${own}/stop`]);
    } finally { await box.close(); }
});

test("the wait for a running job is longer than the box's own limit: 50 minutes for a suite, 35 for a browser shard, 15 for a part", async () => {
    for (const [o, minutes] of [[{ job: "unit" }, 50], [{ job: "e2e", shard: "1" }, 35], [{ job: "build" }, 30], [{ job: "part", only: "core" }, 15]]) {
        const box = await fakeBox((r, res) => {
            if (r.path.startsWith("/queues/")) queueReply(res);
            else if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/stop")) res.end("{}");
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "running" } }));
        });
        try {
            let slept = 0;
            const r = await attempt(box, { ...o, pollMs: undefined, maxPolls: undefined, requestTimeoutMs: 5_000, sleep: async (ms) => { slept += ms; } });
            assert.equal(r.reason, "still running at this script's limit", o.job);
            assert.equal(slept + (o.job === "part" ? 5_000 : 15_000), minutes * 60_000, o.job);
        } finally { await box.close(); }
    }
});

test("a routed suite that was still running at the limit ends there: one line, exit 4, no laptop run", async () => {
    const said = [], slot = TMP(), npm = path.join(TMP(), "npm");
    fs.writeFileSync(npm, "#!/bin/sh\nexit 0\n", { mode: 0o755 });   // a stub, so that a red row starts no suite
    const r = await acquire({ cmd: [npm, "test"], cwd: ROOT, env: { TEST_SLOT_DIR: slot }, log: (x) => said.push(x), out: (x) => said.push(x), deps: {
        autoRouteConfigDir: TMP(), autoRouteEnabled: () => true, boxMark: () => "commits", headSha: () => SHA,
        attemptBoxJob: async () => ({ ok: false, fallback: false, reason: "still running at this script's limit" }),
    } });
    assert.deepEqual([r.supervised, r.code, r.box], [true, 4, true]);
    assert.deepEqual(said, ["test-slot: box job unavailable (still running at this script's limit); no result, and nothing runs on the laptop instead"]);
    assert.ok(!fs.existsSync(path.join(slot, "queue.json")) || JSON.parse(fs.readFileSync(path.join(slot, "queue.json"), "utf8")).jobs.length === 0, "no ticket here");
});

test("endsWithoutLaptop: a shard and a part always, any job still running at the limit, and no other failure", () => {
    const at = (job, fallback) => endsWithoutLaptop(job, { ok: false, fallback });
    assert.deepEqual([at("unit", false), at("build", false), at("e2e", false), at("e2e", true), at("part", true)], [true, true, true, true, true]);
    assert.deepEqual([at("unit", true), at("build", true)], [false, false]);
});

test("counted wait ends at maxPolls with no wall-clock bound; a run still going then has its own reason and no second run", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "running" } }));
    });
    try {
        const sleeps = [];
        const started = Date.now();
        const r = await attempt(box, { maxPolls: 4, pollMs: 11, sleep: async (ms) => { sleeps.push(ms); } });
        assert.deepEqual([r.ok, r.fallback, r.reason], [false, false, "still running at this script's limit"]);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 1);
        assert.equal(box.requests.filter((x) => x.method === "GET" && x.path.includes("/dag-runs/")).length, 4);
        assert.deepEqual(sleeps, [11, 11, 11]);
        assert.ok(Date.now() - started < 1000, "counted polls did not wait wall-clock time");
    } finally { await box.close(); }
});

test("a queued then running job that succeeds writes the raw log to the laptop folder and returns only the summary line", async () => {
    const log = `noise ${KEY} at http://127.0.0.1:9/\nℹ tests 7\nℹ pass 6\nℹ fail 0\nℹ skipped 1\nℹ duration_ms 5\n`;
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(log);
        else if (r.path.includes("/dag-runs/")) {
            const n = box.requests.filter((x) => x.method === "GET" && x.path.includes("/dag-runs/")).length;
            res.end(JSON.stringify({ dagRunDetails: { statusLabel: n === 1 ? "queued" : n === 2 ? "running" : "succeeded", startedAt: "a", finishedAt: "b" } }));
        } else res.end("{}");
    });
    try {
        const logDir = TMP();
        const r = await attempt(box, { logDir, pollMs: 0, maxPolls: 5 });
        assert.equal(r.ok, true);
        assert.equal(r.state, "succeeded");
        assert.equal(r.exit, 0);
        assert.equal(r.summary, `${boxLabel("unit", SHA)}: succeeded; tests 7, pass 6, fail 0, skipped 1`);
        assertNoLeak(r.summary, box.base, KEY);
        assertNoLeak(JSON.stringify(r), box.base, KEY);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 0, "a terminal job is not stopped");
        assert.ok(r.rawLogPath.startsWith(logDir) && fs.existsSync(r.rawLogPath), "raw log saved under the laptop log folder");
        const own = sentRunId(box.requests[0]);
        assert.ok(!path.basename(r.rawLogPath).includes(own), "the run id is not part of the raw log file name");
        assert.equal(fs.statSync(r.rawLogPath).mode & 0o777, 0o600, "raw log is readable only by the owner");
        assert.equal(fs.readFileSync(r.rawLogPath, "utf8"), log, "raw log is kept verbatim on the laptop only");
    } finally { await box.close(); }
});

test("failed and aborted terminal states are reported as box results with nonzero exit, not fallback", async () => {
    for (const state of ["failed", "aborted"]) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/log/download")) res.end("no counts here");
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: state } }));
        });
        try {
            const logDir = TMP();
            const r = await attempt(box, { job: "build", logDir, pollMs: 0, maxPolls: 2 });
            assert.equal(r.ok, true, state);
            assert.equal(r.state, state);
            assert.equal(r.exit, 1);
            assert.ok(isOutput(r.summary));
            assert.ok(r.summary.endsWith(state));
            assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 0);
        } finally { await box.close(); }
    }
});

// --- client-chosen run ids, lost or failed replies, cap-ended runs ---

test("the client chooses a 128-bit run id and sends it beside params in the enqueue body", async () => {
    const a = boxRunId(), b = boxRunId();
    assert.match(a, /^[A-Za-z0-9][A-Za-z0-9_-]*$/);
    assert.match(a, /^[0-9a-f]{32}$/);
    assert.equal(a.length, 32, "16 random bytes as 32 hex characters is 128 bits");
    assert.notEqual(a, b, "two calls choose distinct ids");
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end("ℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ skipped 0\n");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    });
    try {
        const r = await attempt(box);
        assert.equal(r.ok, true);
        const body = JSON.parse(box.requests.find((x) => x.method === "POST" && x.path.endsWith("/enqueue")).body);
        assert.deepEqual(Object.keys(body).sort(), ["dagRunId", "params"]);
        assert.match(body.dagRunId, /^[0-9a-f]{32}$/);
        assert.deepEqual(JSON.parse(body.params), { commit: SHA });
        assert.equal(box.requests[1].path, `/dag-runs/unit/${body.dagRunId}`);
    } finally { await box.close(); }
});

test("a lost enqueue reply whose own id is found queued stops that id once then falls back timeout", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) return;
        if (r.path.endsWith("/stop")) return res.end("{}");
        res.end(JSON.stringify({ dagRunDetails: { statusLabel: "queued" } }));
    });
    try {
        const r = await attempt(box, { requestTimeoutMs: 2000, maxPolls: 1 });
        const own = sentRunId(box.requests[0]);
        assert.deepEqual(r, { ok: false, fallback: true, reason: "timeout" });
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), [
            "POST /dags/unit/enqueue",
            `GET /dag-runs/unit/${own}`,
            `POST /dag-runs/unit/${own}/stop`,
        ]);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 1);
        assertNoLeak(JSON.stringify(r), box.base, KEY);
    } finally { await box.close(); }
});

test("a lost enqueue reply whose own id is not found falls back timeout without a stop or resubmit", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) return;
        res.statusCode = 404;
        res.end();
    });
    try {
        const r = await attempt(box, { requestTimeoutMs: 2000, maxPolls: 1 });
        const own = sentRunId(box.requests[0]);
        assert.deepEqual(r, { ok: false, fallback: true, reason: "timeout" });
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), [
            "POST /dags/unit/enqueue",
            `GET /dag-runs/unit/${own}`,
        ]);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 1);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 0);
        assertNoLeak(JSON.stringify(r), box.base, KEY);
    } finally { await box.close(); }
});

test("a failed enqueue reply (HTTP 500 or malformed JSON) queries its own id, stops it if found, and never resubmits", async () => {
    for (const mode of ["500", "malformed"]) {
        for (const state of ["found", "notfound"]) {
            const box = await fakeBox((r, res) => {
                if (r.path.endsWith("/enqueue")) {
                    if (mode === "500") { res.statusCode = 500; res.end(KEY); }
                    else res.end(`not json ${KEY}`);
                } else if (r.path.endsWith("/stop")) res.end("{}");
                else if (state === "found") res.end(JSON.stringify({ dagRunDetails: { statusLabel: "running" } }));
                else { res.statusCode = 404; res.end(); }
            });
            try {
                const r = await attempt(box, { requestTimeoutMs: 2000, maxPolls: 1 });
                const own = sentRunId(box.requests.find((x) => x.path.endsWith("/enqueue")));
                assert.deepEqual(r, { ok: false, fallback: true, reason: "bad reply" }, `${mode}/${state}`);
                const expected = ["POST /dags/unit/enqueue", `GET /dag-runs/unit/${own}`];
                if (state === "found") expected.push(`POST /dag-runs/unit/${own}/stop`);
                assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), expected, `${mode}/${state}`);
                assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 1, `${mode}/${state}: one enqueue`);
                assert.ok(box.requests.every((x) => !x.path.includes("run-other")), `${mode}/${state}: no other id`);
                assertNoLeak(JSON.stringify(r), box.base, KEY);
            } finally { await box.close(); }
        }
    }
});

test("a 200 enqueue reply carrying another safe id queries and stops the client's own id and never addresses the replied id", async () => {
    for (const state of ["found", "notfound"]) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) return res.end(JSON.stringify({ dagRunId: "otherrun123" }));
            if (r.path.endsWith("/stop")) return res.end("{}");
            if (state === "found") return res.end(JSON.stringify({ dagRunDetails: { statusLabel: "queued" } }));
            res.statusCode = 404;
            res.end();
        });
        try {
            const r = await attempt(box, { requestTimeoutMs: 2000, maxPolls: 1 });
            const own = sentRunId(box.requests[0]);
            assert.deepEqual(r, { ok: false, fallback: true, reason: "bad reply" }, state);
            const expected = ["POST /dags/unit/enqueue", `GET /dag-runs/unit/${own}`];
            if (state === "found") expected.push(`POST /dag-runs/unit/${own}/stop`);
            assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), expected, state);
            assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 1, state);
            assert.ok(box.requests.every((x) => !x.path.includes("otherrun123")), `${state}: replied id never addressed`);
            assertNoLeak(JSON.stringify(r), box.base, KEY);
        } finally { await box.close(); }
    }
});

test("a 200 enqueue reply with no id queries and stops the client's own id and never resubmits", async () => {
    for (const state of ["found", "notfound"]) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) return res.end(JSON.stringify({ ok: true, note: "no run id" }));
            if (r.path.endsWith("/stop")) return res.end("{}");
            if (state === "found") return res.end(JSON.stringify({ dagRunDetails: { statusLabel: "running" } }));
            res.statusCode = 404;
            res.end();
        });
        try {
            const r = await attempt(box, { requestTimeoutMs: 2000, maxPolls: 1 });
            const own = sentRunId(box.requests[0]);
            assert.deepEqual(r, { ok: false, fallback: true, reason: "bad reply" }, state);
            const expected = ["POST /dags/unit/enqueue", `GET /dag-runs/unit/${own}`];
            if (state === "found") expected.push(`POST /dag-runs/unit/${own}/stop`);
            assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), expected, state);
            assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 1, state);
            assertNoLeak(JSON.stringify(r), box.base, KEY);
        } finally { await box.close(); }
    }
});

test("a lost enqueue reply whose own-id state query times out or cannot reach the API falls back timeout once", async () => {
    for (const mode of ["timeout", "unreachable"]) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) return;
            if (mode === "timeout") return;
            res.destroy();
        });
        try {
            const r = await attempt(box, { requestTimeoutMs: 2000, maxPolls: 1 });
            const own = sentRunId(box.requests[0]);
            assert.deepEqual(r, { ok: false, fallback: true, reason: "timeout" }, mode);
            assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), [
                "POST /dags/unit/enqueue",
                `GET /dag-runs/unit/${own}`,
            ], mode);
            assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 1, mode);
            assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 0, mode);
            assertNoLeak(JSON.stringify(r), box.base, KEY);
        } finally { await box.close(); }
    }
});

/** The status fields of a failed run as the box sends them: the exit code starts the step's error text, its stderr tail follows. */
const failedStep = (code, tail = "...") => ({ nodes: [{ statusLabel: "failed", error: `exit status ${code}\nrecent stderr (tail):\n${tail}` }] });

test("a failed run the box stopped for memory with structured exit 80 keeps readable counts and adds the clause, or prints the fixed line without counts", async () => {
    const counts = "\nℹ tests 7\nℹ pass 7\nℹ fail 0\nℹ skipped 0\n";
    const stop = "test-slot: stopped: out of memory, cap 12 GB. Not a test result\n";
    const rows = [
        ["step code 80 with all-pass counts", counts, failedStep(80), "unit", true],
        ["step code 80 with a failure count and the stop line", `exit status 80\n${stop}ℹ tests 7\nℹ pass 6\nℹ fail 1\nℹ skipped 0\n`, failedStep(80), "unit", true],
        ["step code 80 whose stderr tail names other codes, with counts", counts, failedStep(80, "exit status 1\nexit status 124\nout of time"), "unit", true],
        ["step code 80 without counts or stop line", "nothing else\n", failedStep(80), "unit", false],
        ["step code 80 with no stderr tail, without counts", "exit status 80\n", { nodes: [{ error: "exit status 80" }] }, "unit", false],
        ["a build job with structured exit 80", counts, failedStep(80), "build", false],
    ];
    for (const [what, log, detail, job, hasCounts] of rows) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/log/download")) res.end(log);
            else if (r.path.endsWith("/stop")) res.end("{}");
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed", ...detail } }));
        });
        try {
            const logDir = TMP();
            const r = await attempt(box, { job, logDir });
            assert.equal(r.ok, true, what);
            assert.equal(r.state, "failed", what);
            assert.equal(r.exit, 1, what);
            assert.equal(r.fallback, undefined, `${what}: no laptop fallback`);
            assert.equal(r.resubmit, undefined, `${what}: no resubmit`);
            assert.equal(r.memoryStopped, true, what);
            assert.equal(r.timedOut, undefined, what);
            const want = hasCounts
                ? `${formatBoxSummary({ job, sha: SHA, state: "failed", logText: log })}; ${boxMemoryStopClause}`
                : boxMemoryStopLine(job, SHA);
            assert.equal(r.summary, want, what);
            if (hasCounts) {
                assert.ok(r.summary.includes("tests "), `${what}: counts kept`);
                assert.ok(r.summary.endsWith(`; ${boxMemoryStopClause}`), `${what}: clause added`);
                assert.equal(r.summary, `${boxLabel(job, SHA)}: failed; tests 7, pass ${what.includes("failure") ? 6 : 7}, fail ${what.includes("failure") ? 1 : 0}, skipped 0; ${boxMemoryStopClause}`, what);
            } else {
                assert.equal(r.summary, `${boxLabel(job, SHA)}: failed; stopped: out of memory on the box, not a test result`, what);
                assert.equal(r.summary.includes("tests "), false, `${what}: no counts in a stopped line`);
            }
            const files = fs.readdirSync(logDir);
            assert.equal(files.length, 1, `${what}: raw log still saved on the laptop`);
            const file = path.join(logDir, files[0]);
            assert.equal(fs.statSync(file).mode & 0o777, 0o600, what);
            assert.equal(fs.readFileSync(file, "utf8"), log, what);
            assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 1, `${what}: one enqueue`);
            assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 0, `${what}: no stop`);
            assertNoLeak(JSON.stringify(r), box.base, KEY);
        } finally { await box.close(); }
    }
});

test("a failed run the box stopped out of time with structured exit 124 keeps readable counts, all-pass included, or prints the fixed line", async () => {
    const counts = "\nℹ tests 7\nℹ pass 6\nℹ fail 1\nℹ skipped 0\n";
    const allPass = "\nℹ tests 7\nℹ pass 7\nℹ fail 0\nℹ skipped 0\n";
    const stop = "test-slot: stopped: out of time, cap 100 min. Not a test result\n";
    const rows = [
        ["step code 124 with failing counts", counts, failedStep(124), "unit", true],
        ["step code 124 with all-pass counts", allPass, failedStep(124), "unit", true],
        ["step code 124 whose stderr tail names other codes, with counts", allPass, failedStep(124, "exit status 1\nexit status 80\nstopped: out of memory"), "unit", true],
        ["step code 124 with counts and the stop line", `exit status 124\n${stop}${allPass}`, failedStep(124), "unit", true],
        ["step code 124 without counts", "nothing else\n", failedStep(124), "unit", false],
        ["step code 124 with no stderr tail, without counts", "exit status 124\n", { nodes: [{ error: "exit status 124" }] }, "unit", false],
        ["a build job with structured exit 124", allPass, failedStep(124), "build", false],
    ];
    for (const [what, log, detail, job, hasCounts] of rows) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/log/download")) res.end(log);
            else if (r.path.endsWith("/stop")) res.end("{}");
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed", ...detail } }));
        });
        try {
            const logDir = TMP();
            const r = await attempt(box, { job, logDir });
            assert.equal(r.ok, true, what);
            assert.equal(r.state, "failed", what);
            assert.equal(r.exit, 1, what);
            assert.equal(r.fallback, undefined, `${what}: no laptop fallback`);
            assert.equal(r.resubmit, undefined, `${what}: no resubmit`);
            assert.equal(r.timedOut, true, what);
            assert.equal(r.memoryStopped, undefined, what);
            const want = hasCounts
                ? `${formatBoxSummary({ job, sha: SHA, state: "failed", logText: log })}; ${boxTimeStopClause}`
                : boxTimeStopLine(job, SHA);
            assert.equal(r.summary, want, what);
            if (hasCounts) {
                assert.ok(r.summary.includes("tests "), `${what}: counts kept`);
                assert.ok(r.summary.endsWith(`; ${boxTimeStopClause}`), `${what}: clause added`);
            } else {
                assert.equal(r.summary, `${boxLabel(job, SHA)}: failed; stopped: out of time on the box, not a test result`, what);
                assert.equal(r.summary.includes("tests "), false, `${what}: no counts in a stopped line`);
            }
            const files = fs.readdirSync(logDir);
            assert.equal(files.length, 1, `${what}: raw log still saved on the laptop`);
            const file = path.join(logDir, files[0]);
            assert.equal(fs.statSync(file).mode & 0o777, 0o600, what);
            assert.equal(fs.readFileSync(file, "utf8"), log, what);
            assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 1, `${what}: one enqueue`);
            assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 0, `${what}: no stop`);
            assertNoLeak(JSON.stringify(r), box.base, KEY);
        } finally { await box.close(); }
    }
});

test("the failed-run cells a to d for memory and time follow structured code first, then readable counts, then markers", async () => {
    const counts = "\nℹ tests 7\nℹ pass 6\nℹ fail 1\nℹ skipped 0\n";
    const allPass = "\nℹ tests 7\nℹ pass 7\nℹ fail 0\nℹ skipped 0\n";
    const memLine = "test-slot: stopped: out of memory, cap 12 GB. Not a test result\n";
    const timeLine = "test-slot: stopped: out of time, cap 100 min. Not a test result\n";
    const rows = [
        // cell a: structured 80 or 124
        ["memory a structured 80 no counts", "nothing\n", failedStep(80), "memory-line"],
        ["memory a structured 80 with counts", allPass, failedStep(80), "memory-counts"],
        ["time a structured 124 no counts", "nothing\n", failedStep(124), "time-line"],
        ["time a structured 124 with all-pass counts", allPass, failedStep(124), "time-counts"],
        // cell b: no structured stop code, counts readable; markers are test text
        ["memory b counts with box line", memLine + counts, null, "counts"],
        ["memory b counts with worker phrase", "worker stopped: out of memory" + counts, null, "counts"],
        ["time b counts with box line", timeLine + counts, null, "counts"],
        ["time b counts with pair", "exit status 124\nout of time" + counts, null, "counts"],
        // cell c: no structured code, no counts, marker
        ["memory c no counts with box line", memLine, null, "memory-line"],
        ["memory c no counts with worker phrase", "worker stopped: out of memory\n", null, "memory-line"],
        ["time c no counts with box line", timeLine, null, "time-line"],
        ["time c no counts with pair", "exit status 124\nout of time\n", null, "time-line"],
        // cell d: no structured code, no counts, no marker: as before PR
        ["memory d no counts no marker", "nothing parseable here\n", null, "bad-reply"],
        ["time d no counts no marker", "ran out of time\n", null, "bad-reply"],
    ];
    for (const [what, log, detail, want] of rows) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/log/download")) res.end(log);
            else if (r.path.endsWith("/stop")) res.end("{}");
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed", ...(detail ?? {}) } }));
        });
        try {
            const r = await attempt(box, { requestTimeoutMs: 2000 });
            if (want === "bad-reply") {
                assert.deepEqual(r, { ok: false, fallback: true, reason: "bad reply" }, what);
                continue;
            }
            assert.equal(r.ok, true, what);
            assert.equal(r.state, "failed", what);
            assert.equal(r.exit, 1, what);
            assert.equal(r.fallback, undefined, what);
            if (want === "memory-line" || want === "memory-counts") assert.equal(r.memoryStopped, true, what);
            else assert.equal(r.memoryStopped, undefined, what);
            if (want === "time-line" || want === "time-counts") assert.equal(r.timedOut, true, what);
            else assert.equal(r.timedOut, undefined, what);
            if (want === "memory-line") {
                assert.equal(r.summary, boxMemoryStopLine("unit", SHA), what);
                assert.equal(r.summary.includes("tests "), false, what);
            } else if (want === "time-line") {
                assert.equal(r.summary, boxTimeStopLine("unit", SHA), what);
                assert.equal(r.summary.includes("tests "), false, what);
            } else if (want === "memory-counts") {
                assert.equal(r.summary, `${boxLabel("unit", SHA)}: failed; tests 7, pass 7, fail 0, skipped 0; ${boxMemoryStopClause}`, what);
            } else if (want === "time-counts") {
                assert.equal(r.summary, `${boxLabel("unit", SHA)}: failed; tests 7, pass 7, fail 0, skipped 0; ${boxTimeStopClause}`, what);
            } else {
                assert.equal(r.summary, `${boxLabel("unit", SHA)}: failed; tests 7, pass 6, fail 1, skipped 0`, `${what}: counts kept with no stop clause`);
                assert.equal(r.summary.includes("on the box"), false, what);
                assert.equal(r.summary.includes("not a test result"), false, what);
            }
        } finally { await box.close(); }
    }
});

test("a failed run with readable counts keeps them and adds no clause whatever stop-like phrase its log holds, with no structured reply code", async () => {
    const counts = "\nℹ tests 7\nℹ pass 6\nℹ fail 1\nℹ skipped 0\n";
    const allPass = "\nℹ tests 7\nℹ pass 7\nℹ fail 0\nℹ skipped 0\n";
    const phrases = [
        "test-slot: stopped: out of memory, cap 12 GB. Not a test result",
        "worker stopped: out of memory",
        "stopped: out of memory",
        "test-slot: stopped: out of time, cap 100 min. Not a test result",
        "worker stopped: out of time",
        "✖ a test titled stopped: out of time (1ms)",
        "stopped: out of time",
        "exit status 124\nout of time",
        "exit status 80",
        "exit status 137\nstopped: out of memory, cap 8 GB. Not a test result\nstopped: out of time, cap 8 min. Not a test result",
    ];
    for (const phrase of phrases) {
        for (const pass of [false, true]) {
            const log = phrase + (pass ? allPass : counts);
            const box = await fakeBox((r, res) => {
                if (r.path.endsWith("/enqueue")) replyRunId(r, res);
                else if (r.path.endsWith("/log/download")) res.end(log);
                else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed" } }));
            });
            try {
                const r = await attempt(box, { requestTimeoutMs: 2000 });
                const what = `${JSON.stringify(phrase)} ${pass ? "all-pass" : "failing"}`;
                assert.equal(r.ok, true, what);
                assert.equal(r.state, "failed", what);
                assert.equal(r.exit, 1, what);
                assert.equal(r.memoryStopped, undefined, what);
                assert.equal(r.timedOut, undefined, what);
                assert.equal(r.summary, `${boxLabel("unit", SHA)}: failed; tests 7, pass ${pass ? 7 : 6}, fail ${pass ? 0 : 1}, skipped 0`, what);
            } finally { await box.close(); }
        }
    }
});

test("a structured non-stop reply code makes no marker a stop: counts are normal, and unit without counts stays bad reply", async () => {
    const counts = "\nℹ tests 7\nℹ pass 6\nℹ fail 1\nℹ skipped 0\n";
    const rows = [
        ["structured exit 1 with counts and both stop lines", "stopped: out of memory\nstopped: out of time\nexit status 124\nout of time\n" + counts, failedStep(1), "counts"],
        ["structured exit 1 without counts and a memory stop line", "stopped: out of memory\n", failedStep(1), "bad-reply"],
        ["structured exit 124 is a time stop even with another stop-like line", "stopped: out of memory\n", failedStep(124), "time-line"],
    ];
    for (const [what, log, detail, want] of rows) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/log/download")) res.end(log);
            else if (r.path.endsWith("/stop")) res.end("{}");
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed", ...detail } }));
        });
        try {
            const r = await attempt(box, { requestTimeoutMs: 2000 });
            if (want === "bad-reply") assert.deepEqual(r, { ok: false, fallback: true, reason: "bad reply" }, what);
            else if (want === "counts") {
                assert.equal(r.ok, true, what);
                assert.equal(r.summary, `${boxLabel("unit", SHA)}: failed; tests 7, pass 6, fail 1, skipped 0`, what);
                assert.equal(r.memoryStopped, undefined, what);
                assert.equal(r.timedOut, undefined, what);
            } else {
                assert.equal(r.ok, true, what);
                assert.equal(r.timedOut, true, what);
                assert.equal(r.summary, boxTimeStopLine("unit", SHA), what);
            }
        } finally { await box.close(); }
    }
});

test("the stop markers are read as the box writes them, and boxExitCode prefers the code in a reply's step error to the log's marker", () => {
    assert.equal(capTimedOut("the job ran out of time\n"), false, "bare words in a test message are not a stop");
    assert.equal(capTimedOut("out of time\n"), false, "bare out of time is not a stop");
    assert.equal(capTimedOut("exit status 124\n"), false, "a code alone is not a time stop");
    assert.equal(capTimedOut("exit status 124\nout of time\n"), true, "the pair names a time stop");
    assert.equal(capTimedOut("test-slot: stopped: out of time, cap 100 min. Not a test result\n"), true, "the box stop line is a time stop");
    assert.equal(boxTimeStopped("test-slot: stopped: out of time, cap 8 min. Not a test result\n"), true);
    assert.equal(boxTimeStopped("ran out of time\n"), false);
    assert.equal(boxMemoryStopped("stopped: out of memory, cap 12 GB. Not a test result\n"), true);
    assert.equal(boxMemoryStopped("stopped: out of memory, cap 8 GB. Not a test result\n"), true, "the cap figure may change");
    assert.equal(boxMemoryStopped("out of memory\n"), false, "the whole phrase names a stop, not an OOM message from a test");
    const reply = (error) => ({ dagRunDetails: { statusLabel: "failed", nodes: [{ statusLabel: "failed", error }] } });
    for (const [error, code] of [["exit status 124", 124], ["exit status 80\nrecent stderr (tail):\nexit status 1\n", 80], ["exit status 1\nrecent stderr (tail):\nexit status 124\nout of time\n", 1]]) {
        assert.equal(boxReplyExitCode(reply(error)), code, `${error}: only the number that starts the text`);
    }
    for (const error of ["context canceled", "recent stderr (tail):\nexit status 80\n", "the test said exit status 124", "\nexit status 80", "exit status 80x", "exit status ", "", null, 80]) {
        assert.equal(boxReplyExitCode(reply(error)), null, `${JSON.stringify(error)}: no code known`);
    }
    for (const none of [null, [], {}, { dagRunDetails: { statusLabel: "failed" } }, { dagRunDetails: { nodes: [] } }, { dagRunDetails: { exitCode: 80 } }, { exit_code: 124 }]) {
        assert.equal(boxReplyExitCode(none), null, `${JSON.stringify(none)}: the box sends no field for the code`);
    }
    assert.equal(boxExitCode(reply("exit status 80\n"), "exit status 124\n"), 80);
    assert.equal(boxExitCode({ dagRunDetails: { statusLabel: "failed" } }, "exit status 1\nexit status 124\n"), 124, "the last marker is the run's exit");
    assert.equal(boxExitCode({ dagRunDetails: { statusLabel: "failed" } }, "nothing\n"), null);
});

test("counts plus a time-stop line and no structured code stay a normal failed result with counts", async () => {
    const capLog = "exit status 124\nout of time\nℹ tests 7\nℹ pass 7\nℹ fail 0\nℹ skipped 0\n";
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(capLog);
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed" } }));
    });
    try {
        const logDir = TMP();
        const r = await attempt(box, { logDir });
        assert.equal(r.ok, true);
        assert.equal(r.state, "failed");
        assert.equal(r.exit, 1);
        assert.equal(r.timedOut, undefined);
        assert.equal(r.fallback, undefined);
        assert.equal(r.summary, `${boxLabel("unit", SHA)}: failed; tests 7, pass 7, fail 0, skipped 0`);
        assert.equal(r.summary.includes("on the box"), false);
        assert.equal(fs.readdirSync(logDir).length, 1, "raw log saved");
        assertNoLeak(JSON.stringify(r), box.base, KEY);
    } finally { await box.close(); }
});

test("a failed unit run with no cap text and no parseable counts is bad reply fallback, never a test failure or pass", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end("nothing parseable here");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed" } }));
    });
    try {
        const r = await attempt(box, { logDir: TMP() });
        assert.deepEqual(r, { ok: false, fallback: true, reason: "bad reply" });
        assert.equal("summary" in r, false);
        assert.equal("exit" in r, false);
        assertNoLeak(JSON.stringify(r), box.base, KEY);
    } finally { await box.close(); }
});

test("an unanswering poll followed by a failed time-stop state with no counts reports a time stop end result", async () => {
    let statusCalls = 0;
    const capLog = "exit status 124\nout of time\n";
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(capLog);
        else if (++statusCalls === 1) return;
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed" } }));
    });
    try {
        const logDir = TMP();
        const r = await attempt(box, { requestTimeoutMs: 2000, maxPolls: 5, pollMs: 0, logDir });
        assert.equal(r.ok, true);
        assert.equal(r.state, "failed");
        assert.equal(r.exit, 1);
        assert.equal(r.timedOut, true);
        assert.equal(r.fallback, undefined);
        assert.equal(r.summary, boxTimeStopLine("unit", SHA));
        assert.equal(statusCalls, 2, "one unanswered poll then the failed state");
        assert.ok(!JSON.stringify(r).includes("tests 7"));
        assert.equal(fs.readdirSync(logDir).length, 1, "raw log saved");
        assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 0);
        assertNoLeak(JSON.stringify(r), box.base, KEY);
    } finally { await box.close(); }
});

test("control: a genuine failing unit run with counts and no cap text reports its counts and exits 1", async () => {
    const log = "ℹ tests 7\nℹ pass 6\nℹ fail 1\nℹ skipped 0\n";
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(log);
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed" } }));
    });
    try {
        const r = await attempt(box, { logDir: TMP() });
        assert.equal(r.ok, true);
        assert.equal(r.state, "failed");
        assert.equal(r.exit, 1);
        assert.equal(r.fallback, undefined);
        assert.equal(r.summary, `${boxLabel("unit", SHA)}: failed; tests 7, pass 6, fail 1, skipped 0`);
        assertNoLeak(JSON.stringify(r), box.base, KEY);
    } finally { await box.close(); }
});

// --- key, redirects and config ---

test("a redirect is not followed and the key never reaches the redirect target", async () => {
    const target = await fakeBox();
    const origin = await fakeBox((r, res) => {
        res.statusCode = 302;
        res.setHeader("Location", `${target.base}/dags/unit/enqueue`);
        res.end();
    });
    try {
        const r = await attempt(origin);
        assert.equal(r.reason, "bad reply");
        assert.equal(target.requests.length, 0, "the redirect target received nothing");
        assert.equal(origin.requests.length, 2, "enqueue and the own-id state query, both refused");
        assertNoLeak(JSON.stringify(r), target.base, KEY);
        assertNoLeak(JSON.stringify(r), origin.base, KEY);
    } finally { await origin.close(); await target.close(); }
});

test("a config URL with credentials, a query or another scheme is refused as unreachable before any request", async () => {
    const box = await fakeBox();
    try {
        for (const bad of [
            box.base.replace("http://", "http://user:pass@"),
            `${box.base}/?next=${KEY}`,
            box.base.replace("http://", "file://"),
            "",
        ]) {
            const dir = TMP();
            if (bad) { fs.writeFileSync(path.join(dir, "url"), bad); fs.writeFileSync(path.join(dir, "laptop_key"), KEY); }
            const r = await attemptBoxJob({
                job: "unit", sha: SHA, cwd: "/c", configDir: dir, logDir: TMP(),
                cleanTree: () => true, boxMark: () => "commits", headSha: () => SHA,
                remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
                remoteHeads: () => [SHA], isAncestor: () => false, pollMs: 0,
            });
            assert.equal(r.reason, "unreachable", bad);
            assertNoLeak(JSON.stringify(r), box.base, KEY);
        }
        assert.equal(box.requests.length, 0);
    } finally { await box.close(); }
});

test("missing config or missing key files fall back unreachable without a request and without a path in the result", async () => {
    const box = await fakeBox();
    try {
        const dir = TMP();
        fs.writeFileSync(path.join(dir, "url"), box.base);
        const r = await attemptBoxJob({
            job: "unit", sha: SHA, cwd: "/c", configDir: dir, logDir: TMP(),
            cleanTree: () => true, boxMark: () => "commits", headSha: () => SHA,
            remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
            remoteHeads: () => [SHA], isAncestor: () => false, pollMs: 0,
        });
        assert.equal(r.reason, "unreachable");
        assert.ok(!JSON.stringify(r).includes(dir));
        assert.equal(box.requests.length, 0);
        assert.deepEqual(readBoxConfig(TMP()), { ok: false, reason: "unreachable" });
    } finally { await box.close(); }
});

// --- the default git checks, in a throwaway checkout with a local bare remote ---

/** Run git in a throwaway repo with no global config; throws on failure. */
function gitIn(cwd, args) {
    return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    }).trim();
}

/**
 * A throwaway checkout with a local bare remote and `insteadOf` mapping window-ml's GitHub URL to it. The rewrite is
 * configured before any remote operation, so no git command in these tests can reach GitHub.
 */
function makeGitRepo() {
    const root = TMP();
    const remote = path.join(root, "remote.git");
    const repo = path.join(root, "repo");
    execFileSync("git", ["init", "--bare", "-q", "-b", "main", remote], { stdio: "ignore" });
    execFileSync("git", ["init", "-q", "-b", "main", repo], { stdio: "ignore" });
    gitIn(repo, ["config", "user.email", "test@example.invalid"]);
    gitIn(repo, ["config", "user.name", "Test"]);
    gitIn(repo, ["config", `url.${remote}.insteadOf`, "https://github.com/wanderdev0/window-ml.git"]);
    gitIn(repo, ["remote", "add", "origin", "https://github.com/wanderdev0/window-ml.git"]);
    fs.writeFileSync(path.join(repo, "file.txt"), "one\n");
    gitIn(repo, ["add", "file.txt"]);
    gitIn(repo, ["commit", "-q", "-m", "initial"]);
    gitIn(repo, ["push", "-q", "origin", "main"]);
    const head = gitIn(repo, ["rev-parse", "HEAD"]).toLowerCase();
    return { root, remote, repo, head, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("the default git checks read HEAD, dirty state, raw origin URL, pushed heads and ancestry in a throwaway repo", () => {
    const g = makeGitRepo();
    try {
        assert.equal(defaultHeadSha(g.repo), g.head);
        assert.equal(defaultRemoteUrl(g.repo), "https://github.com/wanderdev0/window-ml.git");
        assert.deepEqual(defaultRemoteHeads(g.repo), [g.head]);
        assert.equal(defaultCleanTree(g.repo), true);
        assert.deepEqual(boxRefusal({ job: "unit", sha: g.head, cwd: g.repo }), { ok: true, sha: g.head });
        gitIn(g.repo, ["checkout", "-q", "-b", "other"]);
        fs.writeFileSync(path.join(g.repo, "file.txt"), "two\n");
        gitIn(g.repo, ["commit", "-q", "-am", "second"]);
        gitIn(g.repo, ["push", "-q", "origin", "other"]);
        const head2 = gitIn(g.repo, ["rev-parse", "HEAD"]).toLowerCase();
        assert.equal(defaultHeadSha(g.repo), head2, "reads the checked-out branch's tip, not main");
        assert.deepEqual(defaultRemoteHeads(g.repo).sort(), [g.head, head2].sort());
        assert.equal(defaultIsAncestor(g.repo, g.head, head2), true, "the first commit is an ancestor of the second");
        assert.equal(defaultIsAncestor(g.repo, head2, g.head), false, "the second commit is not an ancestor of its parent");
        assert.equal(defaultIsAncestor(g.repo, "0".repeat(40), head2), false, "an unknown commit is not an ancestor");
        assert.equal(defaultCleanTree(g.repo), true);
        fs.writeFileSync(path.join(g.repo, "file.txt"), "unpushed\n");
        gitIn(g.repo, ["commit", "-q", "-am", "not pushed"]);
        const unpushed = gitIn(g.repo, ["rev-parse", "HEAD"]).toLowerCase();
        assert.deepEqual(defaultRemoteHeads(g.repo).sort(), [g.head, head2].sort(), "local branches do not replace the pushed heads");
        assert.match(boxRefusal({ job: "unit", sha: unpushed, cwd: g.repo }).refused, /not reachable/, "an unpushed commit is refused");
        fs.writeFileSync(path.join(g.repo, "file.txt"), "dirty\n");
        assert.equal(defaultCleanTree(g.repo), false, "a modified tracked file is dirty");
        gitIn(g.repo, ["checkout", "--", "file.txt"]);
        assert.equal(defaultCleanTree(g.repo), true);
        fs.writeFileSync(path.join(g.repo, "new.txt"), "new\n");
        assert.equal(defaultCleanTree(g.repo), false, "an untracked file is dirty");
        fs.rmSync(path.join(g.repo, "new.txt"));
        gitIn(g.repo, ["remote", "set-url", "origin", "https://github.com/other/window-ml-fork.git"]);
        assert.equal(defaultRemoteUrl(g.repo), "https://github.com/other/window-ml-fork.git", "reads the configured origin URL itself");
        const notRepo = TMP();
        try {
            assert.equal(defaultHeadSha(notRepo), null);
            assert.equal(defaultRemoteUrl(notRepo), null);
            assert.equal(defaultRemoteHeads(notRepo), null);
        } finally { fs.rmSync(notRepo, { recursive: true, force: true }); }
    } finally { g.cleanup(); }
});

// --- the CLI opt-in flag ---

/** A temp HOME with a decoy box config that must never be read when TEST_SLOT_BOX_DIR is set. */
function tempHomeDecoy() {
    const home = TMP();
    const dir = path.join(home, ".config", "test-jobs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "url"), "http://127.0.0.1:9/\n");
    fs.writeFileSync(path.join(dir, "laptop_key"), "DECOY-KEY\n");
    return home;
}

/** A --require preload that logs every fs.readFileSync path to TEST_SLOT_BOX_TRACE. */
function readTracePreload() {
    const dir = TMP();
    const file = path.join(dir, "trace-reads.cjs");
    fs.writeFileSync(file, [
        'const fs = require("node:fs");',
        "const orig = fs.readFileSync;",
        "fs.readFileSync = function (p, ...args) {",
        '  try { if (process.env.TEST_SLOT_BOX_TRACE) fs.appendFileSync(process.env.TEST_SLOT_BOX_TRACE, String(p) + "\\n"); } catch {}',
        "  return orig.call(this, p, ...args);",
        "};",
    ].join("\n"));
    return { file, trace: path.join(dir, "trace.log") };
}

function withPreload(env, preload) {
    const existing = env.NODE_OPTIONS ?? process.env.NODE_OPTIONS ?? "";
    return { ...env, NODE_OPTIONS: `${existing ? `${existing} ` : ""}--require ${preload.file}` };
}

function spawnCli(args, env = {}, cwd = ROOT) {
    const child = spawn(process.execPath, [SLOT, ...args], {
        cwd,
        env: { ...process.env, TEST_SLOT_MAX_RUNS: "1", ...env },
        stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const done = new Promise((resolve) => {
        child.on("exit", (code, signal) => resolve({ code, signal, stdout, stderr }));
    });
    return { child, done };
}

function runCli(args, env = {}, cwd = ROOT) {
    return spawnCli(args, env, cwd).done;
}

/** A folder outside every checkout, so a `testslot.box` set on this one does not answer for the row. */
const UNMARKED = TMP();

test("the CLI refuses box flags it cannot validate before reading config or making a request", async () => {
    const box = await fakeBox();
    const dir = configFor(box.base);
    const preload = readTracePreload();
    const homes = [];
    try {
        const cases = [
            [["run", "--box", "bogus", "--commit", SHA, "--", process.execPath, "-e", ""], /unknown job/],
            [["run", "--box", "unit", "--commit", "abc1234", "--", process.execPath, "-e", ""], /full 40-character sha/],
            [["run", "--box", "unit", "--", process.execPath, "-e", ""], /given together/],
            [["run", "--commit", SHA, "--", process.execPath, "-e", ""], /given together/],
            [["submit", "--box", "unit", "--commit", SHA, "--", process.execPath, "-e", ""], /for run only/],
        ];
        for (const [args, why] of cases) {
            const home = tempHomeDecoy();
            homes.push(home);
            const r = await runCli(args, withPreload({ HOME: home, TEST_SLOT_BOX_DIR: dir, TEST_SLOT_DIR: TMP(), TEST_SLOT_BOX_TRACE: preload.trace }, preload), UNMARKED);
            assert.equal(r.code, 2, args.join(" "));
            assert.match(r.stderr, why, args.join(" "));
            assert.ok(r.stderr.startsWith("test-slot.mjs: refused:") || r.stderr.startsWith("test-slot.mjs:"), args.join(" "));
            assertNoLeak(r.stdout + r.stderr, box.base, KEY);
        }
        const trace = fs.readFileSync(preload.trace, "utf8");
        assert.ok(!trace.includes(dir), "a local refusal read no file from TEST_SLOT_BOX_DIR");
        for (const home of homes) assert.ok(!trace.includes(path.join(home, ".config", "test-jobs")), "a local refusal read no default config");
        assert.equal(box.requests.length, 0, "no refused CLI call reached the fake box");
    } finally { await box.close(); }
});

test("the CLI prints the box summary and exits by state for succeeded and failed, without running the fallback", async () => {
    const repo = makeGitRepo();
    try {
        for (const [state, code] of [["succeeded", 0], ["failed", 1]]) {
            const box = await fakeBox((r, res) => {
                if (r.path.endsWith("/enqueue")) replyRunId(r, res);
                else if (r.path.endsWith("/log/download")) res.end(unitContractLog({ state }));
                else res.end(JSON.stringify({ dagRunDetails: { statusLabel: state } }));
            });
            const dir = configFor(box.base);
            const home = tempHomeDecoy();
            const preload = readTracePreload();
            try {
                const r = await runCli(
                    ["run", "--box", "unit", "--commit", repo.head, "--", process.execPath, "-e", "process.stdout.write('LAPTOP-RAN')"],
                    withPreload({ HOME: home, TEST_SLOT_BOX_DIR: dir, TEST_SLOT_DIR: TMP(), TEST_SLOT: "off", TEST_SLOT_BOX_TRACE: preload.trace }, preload),
                    repo.repo,
                );
                assert.equal(r.code, code, state);
                assert.match(r.stdout, new RegExp(`^box unit ${repo.head}: ${state}; tests 100, pass ${state === "failed" ? 91 : 92}, fail ${state === "failed" ? 1 : 0}, skipped 8`));
                assert.ok(!r.stdout.includes("LAPTOP-RAN"), `${state}: no fallback command ran`);
                assert.match(r.stderr, /raw log: /);
                assertNoLeak(r.stdout + r.stderr, box.base, KEY);
                assert.equal(box.requests.length, 3, `${state}: enqueue, status and log only`);
                const trace = fs.readFileSync(preload.trace, "utf8");
                assert.ok(trace.includes(path.join(dir, "url")) && trace.includes(path.join(dir, "laptop_key")), "config read from TEST_SLOT_BOX_DIR");
                assert.ok(!trace.includes(path.join(home, ".config", "test-jobs")), "the default HOME config was not read");
                assert.ok(!trace.includes("DECOY-KEY"));
            } finally { await box.close(); }
        }
    } finally { repo.cleanup(); }
});

test("the CLI keeps a host-shaped or key-equal server run id out of stdout and stderr", async () => {
    const repo = makeGitRepo();
    try {
        for (const which of ["host", "key"]) {
            const box = await fakeBox((r, res) => {
                if (r.path.endsWith("/enqueue")) {
                    const id = which === "host" ? new URL(box.base).hostname : KEY;
                    res.end(JSON.stringify({ dagRunId: id }));
                } else if (r.path.endsWith("/log/download")) {
                    res.end("ℹ tests 3\nℹ pass 3\nℹ fail 0\nℹ skipped 0\n");
                } else if (r.path.endsWith("/stop")) res.end("{}");
                else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
            });
            const host = new URL(box.base).hostname;
            const dir = configFor(box.base);
            const home = tempHomeDecoy();
            try {
                const r = await runCli(
                    ["run", "--box", "unit", "--commit", repo.head, "--", process.execPath, "-e", "process.stdout.write('LAPTOP-RAN')"],
                    { HOME: home, TEST_SLOT_BOX_DIR: dir, TEST_SLOT_DIR: TMP(), TEST_SLOT: "off" },
                    repo.repo,
                );
                assert.equal(r.code, 0, which);
                assert.equal(r.stdout, "LAPTOP-RAN", `${which}: a mismatched reply id falls back`);
                assert.match(r.stderr, /test-slot: box job unavailable \(bad reply\); falling back to the laptop queue/);
                const own = sentRunId(box.requests[0]);
                assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), [
                    "POST /dags/unit/enqueue",
                    `GET /dag-runs/unit/${own}`,
                    `POST /dag-runs/unit/${own}/stop`,
                ], `${which}: the mismatch rule queries and stops the client's own id`);
                assert.ok(box.requests.every((x) => !x.path.includes(which === "host" ? host : KEY)), `${which}: replied id never addressed`);
                const output = r.stdout + r.stderr;
                assert.ok(!output.includes(host), `${which}: output carries the box host`);
                assertNoLeak(output, box.base, KEY);
                assert.ok(!output.includes(KEY), `${which}: output carries the fake key`);
            } finally { await box.close(); }
        }
    } finally { repo.cleanup(); }
});

test("the CLI falls back to the laptop queue and runs the fallback command when the box fails", async () => {
    const repo = makeGitRepo();
    const box = await fakeBox((r, res) => { res.statusCode = 500; res.end(KEY); });
    const dir = configFor(box.base);
    const home = tempHomeDecoy();
    const preload = readTracePreload();
    try {
        const r = await runCli(
            ["run", "--box", "unit", "--commit", repo.head, "--", process.execPath, "-e", "process.stdout.write('LAPTOP-RAN')"],
            withPreload({ HOME: home, TEST_SLOT_BOX_DIR: dir, TEST_SLOT_DIR: TMP(), TEST_SLOT: "off", TEST_SLOT_BOX_TRACE: preload.trace }, preload),
            repo.repo,
        );
        assert.equal(r.code, 0, "the fallback command's exit");
        assert.match(r.stderr, /test-slot: box job unavailable \(bad reply\); falling back to the laptop queue/);
        assert.equal(r.stdout, "LAPTOP-RAN");
        assertNoLeak(r.stdout + r.stderr, box.base, KEY);
        assert.equal(box.requests.length, 2, "enqueue plus the own-id state query, no resubmit");
        const trace = fs.readFileSync(preload.trace, "utf8");
        assert.ok(trace.includes(path.join(dir, "url")));
        assert.ok(!trace.includes(path.join(home, ".config", "test-jobs")), "the default HOME config was not read");
    } finally { await box.close(); repo.cleanup(); }
});

test("a signal while the enqueue reply is held still learns the id, stops it once and returns cancelled", async () => {
    let heldResolve;
    let heldId;
    const enqueueHeld = new Promise((resolve) => { heldResolve = resolve; });
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) { heldId = sentRunId(r); heldResolve(res); }
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    });
    try {
        const ac = new AbortController();
        const pending = attempt(box, { signal: ac.signal, requestTimeoutMs: 1_000 });
        const held = await enqueueHeld;
        ac.abort();
        held.end(JSON.stringify({ dagRunId: heldId }));
        assert.deepEqual(await pending, { cancelled: true });
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), [
            "POST /dags/unit/enqueue",
            `POST /dag-runs/unit/${heldId}/stop`,
        ]);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 1);
    } finally { await box.close(); }
});

test("SIGINT and SIGTERM while polling stop the run this process enqueued and exit nonzero without fallback", { timeout: 20_000 }, async () => {
    const repo = makeGitRepo();
    try {
        for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
            let statusSeen;
            const firstStatus = new Promise((resolve) => { statusSeen = resolve; });
            const box = await fakeBox((r, res) => {
                if (r.path.endsWith("/enqueue")) replyRunId(r, res);
                else if (r.path.endsWith("/stop")) res.end("{}");
                else { res.end(JSON.stringify({ dagRunDetails: { statusLabel: "running" } })); statusSeen(); }
            });
            const dir = configFor(box.base);
            const home = tempHomeDecoy();
            try {
                const { child, done } = spawnCli(
                    ["run", "--box", "unit", "--commit", repo.head, "--", process.execPath, "-e", "process.stdout.write('LAPTOP-RAN')"],
                    { HOME: home, TEST_SLOT_BOX_DIR: dir, TEST_SLOT_DIR: TMP(), TEST_SLOT: "off" },
                    repo.repo,
                );
                const killer = setTimeout(() => { child.kill("SIGKILL"); }, 8_000);
                try {
                    await Promise.race([firstStatus, done]);
                    child.kill(sig);
                    const r = await done;
                    const own = sentRunId(box.requests[0]);
                    assert.equal(r.code, code, sig);
                    assert.ok(!r.stdout.includes("LAPTOP-RAN"), `${sig}: no fallback command ran`);
                    assert.deepEqual(box.requests.filter((x) => x.path.endsWith("/stop")).map((x) => `${x.method} ${x.path}`), [`POST /dag-runs/unit/${own}/stop`]);
                    assert.ok(!box.requests.some((x) => x.path.endsWith("/log/download")), `${sig}: no log fetch after cancel`);
                    assertNoLeak(r.stdout + r.stderr, box.base, KEY);
                } finally { clearTimeout(killer); }
            } finally { await box.close(); }
        }
    } finally { repo.cleanup(); }
});

test("a signal while the enqueue reply is lost or failed, or during the own-id state query, stops the client's own id once and returns cancelled", async () => {
    for (const mode of ["lost", "500", "malformed", "no id", "other id", "query"]) {
        const ac = new AbortController();
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/stop")) return res.end("{}");
            if (r.path.endsWith("/enqueue")) {
                if (mode !== "query") ac.abort();
                if (mode === "lost") return;
                if (mode === "500" || mode === "query") { res.statusCode = 500; return res.end(); }
                return res.end(mode === "malformed" ? "not json" : JSON.stringify(mode === "no id" ? { ok: true } : { dagRunId: "otherrun123" }));
            }
            ac.abort();
        });
        try {
            const r = await attempt(box, { signal: ac.signal, requestTimeoutMs: 2000 });
            const own = sentRunId(box.requests[0]);
            assert.deepEqual(r, { cancelled: true }, mode);
            assert.deepEqual(box.requests.filter((x) => x.method === "POST").map((x) => x.path), ["/dags/unit/enqueue", `/dag-runs/unit/${own}/stop`], mode);
        } finally { await box.close(); }
    }
});

test("after a failed enqueue reply, an own-id query that answers 200 in any shape stops that id once", async () => {
    for (const [status, body] of [[200, JSON.stringify({ dagRunDetails: { statusLabel: "not_started" } })], [200, "not json"]]) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/stop")) return res.end("{}");
            if (r.path.endsWith("/enqueue")) { res.statusCode = 500; return res.end(); }
            res.statusCode = status; res.end(body);
        });
        try {
            const r = await attempt(box, { requestTimeoutMs: 2000 });
            const own = sentRunId(box.requests[0]);
            assert.deepEqual(r, { ok: false, fallback: true, reason: "bad reply" });
            assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), ["POST /dags/unit/enqueue", `GET /dag-runs/unit/${own}`, `POST /dag-runs/unit/${own}/stop`], `${status} ${body}`);
        } finally { await box.close(); }
    }
});

test("a failed run with counts and stop-like text but no structured code stays a normal failed result, and a succeeded run keeps its counts", async () => {
    const counts = "\nℹ tests 7\nℹ pass 6\nℹ fail 1\nℹ skipped 0\n";
    const rows = [
        ["failed", "a test message ran out of time"],
        ["failed", "exit status 124"],
        ["failed", "out of time"],
        ["failed", "exit status 124\nout of time"],
        ["failed", "test-slot: stopped: out of time, cap 100 min. Not a test result"],
        ["failed", "worker stopped: out of memory"],
        ["failed", "stopped: out of memory\nstopped: out of time"],
        ["succeeded", "exit status 124\nout of time"],
        ["succeeded", "test-slot: stopped: out of memory, cap 12 GB. Not a test result"],
    ];
    for (const [state, text] of rows) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/log/download")) res.end(text + counts);
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: state } }));
        });
        try {
            const r = await attempt(box, { requestTimeoutMs: 2000 });
            assert.equal(r.ok, true, text);
            assert.equal(r.summary, `${boxLabel("unit", SHA)}: ${state}; tests 7, pass 6, fail 1, skipped 0`, `${text}: counts kept`);
            assert.equal(r.exit, state === "succeeded" ? 0 : 1, text);
            assert.equal(r.timedOut, undefined, text);
            assert.equal(r.memoryStopped, undefined, text);
        } finally { await box.close(); }
    }
});

test("a box result that passed and whose log carries either stop marker stays passed, with its summary and exit 0", async () => {
    const counts = "\nℹ tests 7\nℹ pass 7\nℹ fail 0\nℹ skipped 0\n";
    const markers = [
        "test-slot: stopped: out of memory, cap 12 GB. Not a test result\n",
        "test-slot: stopped: out of time, cap 100 min. Not a test result\n",
        "exit status 80\n" + "test-slot: stopped: out of memory, cap 12 GB. Not a test result\n",
        "exit status 124\n" + "test-slot: stopped: out of time, cap 100 min. Not a test result\n",
        "worker stopped: out of memory\n",
        "worker stopped: out of time\n",
        "✖ a test titled stopped: out of time (1ms)\n",
    ];
    for (const job of ["unit", "build"]) {
        for (const marker of markers) {
            const box = await fakeBox((r, res) => {
                if (r.path.endsWith("/enqueue")) replyRunId(r, res);
                else if (r.path.endsWith("/log/download")) res.end(marker + (job === "unit" ? counts : ""));
                else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
            });
            try {
                const r = await attempt(box, { job, requestTimeoutMs: 2000 });
                const what = `${job}: ${JSON.stringify(marker)}`;
                assert.equal(r.ok, true, what);
                assert.equal(r.state, "succeeded", what);
                assert.equal(r.exit, 0, what);
                assert.equal(r.memoryStopped, undefined, what);
                assert.equal(r.timedOut, undefined, what);
                const want = job === "unit" ? `${boxLabel("unit", SHA)}: succeeded; tests 7, pass 7, fail 0, skipped 0` : `${boxLabel("build", SHA)}: succeeded`;
                assert.equal(r.summary, want, what);
            } finally { await box.close(); }
        }
    }
});

test("a failed unit run with only some counts is bad reply; an aborted one with none stays a box result", async () => {
    for (const [state, log, want] of [["failed", "ℹ tests 7\nℹ pass 7\n", "bad reply"], ["aborted", "nothing", undefined]]) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/log/download")) res.end(log);
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: state } }));
        });
        try {
            const r = await attempt(box, { requestTimeoutMs: 2000 });
            assert.equal(r.reason, want, state);
            assert.equal(r.ok, want === undefined, state);
        } finally { await box.close(); }
    }
});

test("a dropped poll waits and polls again; a 502 poll ends the wait at once", async () => {
    for (const mode of ["dropped", "502"]) {
        let polls = 0;
        const sleeps = [];
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) return replyRunId(r, res);
            if (r.path.endsWith("/stop")) return res.end("{}");
            if (r.path.endsWith("/log/download")) return res.end("ℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ skipped 0\n");
            if (++polls === 1) { if (mode === "dropped") return res.destroy(); res.statusCode = 502; return res.end(); }
            res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
        });
        try {
            const r = await attempt(box, { requestTimeoutMs: 2000, pollMs: 7, sleep: async (ms) => { sleeps.push(ms); } });
            assert.equal(r.ok, mode === "dropped", mode);
            assert.deepEqual([polls, sleeps], mode === "dropped" ? [2, [7]] : [1, []], mode);
        } finally { await box.close(); }
    }
});

// --- the committed skip contract, Chromium line and counted bounds ---

test("the committed expected skip list loads as 8 titles and the unit contract checks multiset, Chromium line and counts", () => {
    assert.equal(EXPECTED_SKIPS.ok, true);
    assert.equal(EXPECTED_SKIPS.titles.length, 8);
    assert.equal(new Set(EXPECTED_SKIPS.titles).size, 8);
    assert.ok(fs.existsSync(DEFAULT_EXPECTED_SKIPS_FILE));
    const good = unitContractLog();
    assert.equal(parseSkippedTitles(good).length, 8);
    assert.equal(sameSkipTitles(parseSkippedTitles(good), EXPECTED_SKIPS.titles), true);
    assert.equal(boxChromiumStatus(good), "available");
    assert.equal(unitContractOk(good, { state: "succeeded", expectedTitles: EXPECTED_SKIPS.titles }), true);
    assert.equal(unitContractOk(unitContractLog({ state: "failed" }), { state: "failed", expectedTitles: EXPECTED_SKIPS.titles }), true);
    const missing = unitContractLog({ chromium: "missing" });
    assert.equal(boxChromiumStatus(missing), "missing");
    assert.equal(unitContractOk(missing, { state: "succeeded", expectedTitles: EXPECTED_SKIPS.titles }), false);
    const absent = unitContractLog({ chromium: false });
    assert.equal(boxChromiumStatus(absent), "absent");
    assert.equal(unitContractOk(absent, { state: "succeeded", expectedTitles: EXPECTED_SKIPS.titles }), false);
    const twice = unitContractLog({ chromium: "double" });
    assert.equal(boxChromiumStatus(twice), "ambiguous");
    assert.equal(unitContractOk(twice, { state: "succeeded", expectedTitles: EXPECTED_SKIPS.titles }), false);
    const extra = unitContractLog({ titles: [...EXPECTED_SKIPS.titles, "a new box-only skip"] });
    assert.equal(unitContractOk(extra, { state: "succeeded", expectedTitles: EXPECTED_SKIPS.titles }), false);
    assert.equal(unitContractOk(unitContractLog({ summarySkipped: 9 }), { state: "succeeded", expectedTitles: EXPECTED_SKIPS.titles }), false);
    assert.equal(unitContractOk(unitContractLog({ state: "failed", fail: 0 }), { state: "failed", expectedTitles: EXPECTED_SKIPS.titles }), false);
    assert.equal(unitContractOk(unitContractLog({ state: "succeeded", fail: 1 }), { state: "succeeded", expectedTitles: EXPECTED_SKIPS.titles }), false);
    assert.equal(unitContractOk(good, { state: "aborted", expectedTitles: EXPECTED_SKIPS.titles }), false);
});

test("sameSkipTitles compares title multiplicities, not just title presence", () => {
    assert.equal(sameSkipTitles(["a", "a", "b"], ["a", "b", "b"]), false);
    assert.equal(sameSkipTitles(["a", "b", "a"], ["a", "a", "b"]), true);
});

test("unitContractOk refuses a log missing any of the four summary counts", () => {
    for (const count of ["tests", "pass"]) {
        const log = unitContractLog().split("\n").filter((line) => !line.startsWith(`ℹ ${count} `)).join("\n");
        assert.equal(unitContractOk(log, { state: "succeeded", expectedTitles: EXPECTED_SKIPS.titles }), false, count);
    }
});

test("loadExpectedSkipTitles refuses a file missing boxOnly or shared", () => {
    const dir = TMP();
    try {
        for (const [name, raw] of [["shared-only.json", { shared: ["a"] }], ["box-only.json", { boxOnly: ["a"] }]]) {
            const file = path.join(dir, name);
            fs.writeFileSync(file, JSON.stringify(raw));
            assert.deepEqual(loadExpectedSkipTitles(file), { ok: false }, name);
        }
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a new box-only skip fails the unit contract, stops the own id and falls back bad reply; a real failure with the expected set is not retried", async () => {
    const extraTitle = "a new box-only skip";
    const bad = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(unitContractLog({ titles: [...EXPECTED_SKIPS.titles, extraTitle] }));
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    });
    try {
        const r = await attempt(bad, { expectedSkipTitles: undefined });
        const own = sentRunId(bad.requests[0]);
        assert.deepEqual(r, { ok: false, fallback: true, reason: "bad reply" });
        assert.deepEqual(bad.requests.filter((x) => x.path.endsWith("/stop")).map((x) => x.path), [`/dag-runs/unit/${own}/stop`]);
        assertNoLeak(JSON.stringify(r), bad.base, KEY);
    } finally { await bad.close(); }
    const failed = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(unitContractLog({ state: "failed" }));
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "failed" } }));
    });
    try {
        const r = await attempt(failed, { expectedSkipTitles: undefined });
        assert.equal(r.ok, true);
        assert.equal(r.state, "failed");
        assert.equal(r.exit, 1);
        assert.equal(r.fallback, undefined);
        assert.equal(r.summary, `${boxLabel("unit", SHA)}: failed; tests 100, pass 91, fail 1, skipped 8`);
        assert.equal(failed.requests.filter((x) => x.path.endsWith("/stop")).length, 0);
    } finally { await failed.close(); }
});

test("a unit log whose Chromium line is MISSING, absent or appears twice fails the contract and falls back bad reply", async () => {
    for (const chromium of ["missing", "double", false]) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/log/download")) res.end(unitContractLog({ chromium }));
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
        });
        try {
            const r = await attempt(box, { expectedSkipTitles: undefined });
            const own = sentRunId(box.requests[0]);
            assert.deepEqual(r, { ok: false, fallback: true, reason: "bad reply" }, String(chromium));
            assert.deepEqual(box.requests.filter((x) => x.path.endsWith("/stop")).map((x) => x.path), [`/dag-runs/unit/${own}/stop`], String(chromium));
        } finally { await box.close(); }
    }
});

test("counted bounds: four queued polls, three consecutive transport failures, and a successful poll resets the failure streak", async () => {
    const queued = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "queued" } }));
    });
    try {
        const sleeps = [];
        const r = await attempt(queued, { maxPolls: 100, pollMs: 5, sleep: async (ms) => { sleeps.push(ms); } });
        assert.equal(r.reason, "frozen");
        assert.equal(r.fallback, true);
        assert.equal(queued.requests.filter((x) => x.method === "GET" && x.path.includes("/dag-runs/")).length, 4);
        assert.deepEqual(sleeps, [5, 5, 5]);
        assert.equal(queued.requests.filter((x) => x.path.endsWith("/stop")).length, 1);
    } finally { await queued.close(); }
    for (const mode of ["destroy", "reset"]) {
        let statusCalls = 0;
        const flaky = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/stop")) res.end("{}");
            else if (r.path.endsWith("/log/download")) res.end(unitContractLog());
            else if (++statusCalls <= (mode === "destroy" ? 3 : 2)) res.destroy();
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
        });
        try {
            const sleeps = [];
            const r = await attempt(flaky, { maxPolls: 100, maxTransportFailures: 3, pollMs: 5, sleep: async (ms) => { sleeps.push(ms); } });
            if (mode === "destroy") {
                assert.equal(r.reason, "unreachable");
                assert.equal(r.fallback, true);
                assert.equal(statusCalls, 3);
                assert.equal(flaky.requests.filter((x) => x.path.endsWith("/stop")).length, 1);
            } else {
                assert.equal(r.ok, true, "two failures then a success reset the streak");
                assert.equal(statusCalls, 3);
                assert.equal(r.reason, undefined);
            }
        } finally { await flaky.close(); }
    }
});

test("a successful poll resets the transport failure streak", async () => {
    let statusCalls = 0;
    const flaky = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else if (r.path.endsWith("/log/download")) res.end(unitContractLog());
        else {
            statusCalls++;
            if (statusCalls <= 2 || statusCalls === 4) res.destroy();
            else if (statusCalls === 3) res.end(JSON.stringify({ dagRunDetails: { statusLabel: "running" } }));
            else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
        }
    });
    try {
        const r = await attempt(flaky, { maxPolls: 100, maxTransportFailures: 3, pollMs: 5, sleep: async () => {} });
        assert.equal(r.ok, true);
        assert.equal(statusCalls, 5);
        assert.equal(flaky.requests.filter((x) => x.path.endsWith("/stop")).length, 0, "no stop after a reset streak");
    } finally { await flaky.close(); }
});

// --- which commands may route, the fixed switch and box-first queue check ---

test("boxJobFor allows only the exact full unit suite, never build shapes, genres, files, patterns or arbitrary commands", () => {
    const unit = [process.execPath, path.join(ROOT, "scripts", "test.mjs")];
    for (const cmd of [
        unit, [...unit, "--jobs", "4"], [...unit, "--jobs=4"], [...unit, "--"],
        ["npm", "test"], ["npm", "run", "test"], ["npm", "test", "--", "--jobs", "2"],
    ]) assert.equal(boxJobFor({ cmd, cwd: ROOT, kind: "unit" }), "unit", JSON.stringify(cmd));
    for (const cmd of [
        [...unit, "core"], [...unit, "--files", "tests/a.test.mjs"], [...unit, "tests/a.test.mjs"],
        [...unit, "--shard=1/3"], [...unit, "--test-name-pattern=x"], [...unit, "--jobs", "0"],
        ["npm", "run", "test:core"], ["npm", "test", "--", "--files", "a.test.mjs"],
        [process.execPath, "--test", "tests/a.test.mjs"], [process.execPath, "-e", "0"],
        ["bash", "-c", "node scripts/test.mjs"], [process.execPath, path.join(ROOT, "scripts", "other.mjs")],
    ]) assert.equal(boxJobFor({ cmd, cwd: ROOT, kind: "unit" }), null, JSON.stringify(cmd));
    for (const cmd of [["npm", "run", "build"], [process.execPath, "build.mjs"], [process.execPath, path.join(ROOT, "build.mjs")]]) {
        assert.equal(boxJobFor({ cmd, cwd: ROOT, kind: "batch" }), null, JSON.stringify(cmd));
        assert.equal(autoRouteCandidate({ cmd, cwd: ROOT, kind: "batch", env: {}, deps: { autoRouteEnabled: () => true, autoRouteConfigDir: TMP() } }), false, JSON.stringify(cmd));
    }
    for (const cmd of [["npm", "run", "build:all"], ["npm", "run", "build:web"], [process.execPath, "build.mjs", "extra"], ["npm", "install"]]) {
        assert.equal(boxJobFor({ cmd, cwd: ROOT, kind: "batch" }), null, JSON.stringify(cmd));
    }
    assert.equal(boxJobFor({ cmd: unit, cwd: TMP(), kind: "unit" }), null, "another checkout is not this repo's full suite");
    assert.equal(boxJobFor({ cmd: ["npm", "test"], cwd: TMP(), kind: "unit" }), null);
    assert.equal(boxJobFor({ cmd: unit, cwd: ROOT, kind: "e2e" }), null);
    assert.equal(boxJobFor({ cmd: [process.execPath, "playwright", "test"], cwd: ROOT, kind: "e2e" }), null);
});

test("short build and type-check commands are never routed to the box", async () => {
    const box = await fakeBox();
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    try {
        for (const cmd of [["npm", "run", "build:all"], ["npm", "run", "-s", "build:all"], ["npm", "run", "build"], ["npm", "run", "-s", "build"], ["npx", "tsc", "--noEmit", "-p", "."]]) {
            for (const kind of ["unit", "e2e", "batch"]) {
                assert.equal(boxJobFor({ cmd, cwd: ROOT, kind }), null, `${kind} ${cmd.join(" ")}`);
                assert.equal(autoRouteCandidate({ cmd, cwd: ROOT, kind, env: {}, deps: autoBoxDeps(dir) }), false, `${kind} ${cmd.join(" ")}`);
                const r = await routeToBox({ cmd, cwd: ROOT, kind, env: { TEST_SLOT_DIR: TMP() }, log: () => {}, out: () => {}, deps: autoBoxDeps(dir) });
                assert.equal(r, null, `${kind} ${cmd.join(" ")}`);
            }
        }
        assert.equal(box.requests.length, 0, "a build there leaves no dist/ on the laptop, so it is never sent");
    } finally { await box.close(); }
});

test("auto routing is off without the fixed switch file, even when TEST_SLOT_BOX_DIR names a folder that has one", async () => {
    const box = await fakeBox();
    const withSwitch = configFor(box.base);
    fs.writeFileSync(path.join(withSwitch, "auto_route"), "");
    const empty = TMP();
    try {
        const env = { TEST_SLOT_DIR: TMP(), TEST_SLOT_BOX_DIR: withSwitch };
        const said = [];
        const r = await routeToBox({
            cmd: [process.execPath, path.join(ROOT, "scripts", "test.mjs")], cwd: ROOT, kind: "unit",
            env, log: (s) => said.push(s), out: (s) => said.push(s),
            deps: { autoRouteConfigDir: empty, boxMark: () => "commits", headSha: () => SHA },
        });
        assert.equal(r, null);
        assert.equal(box.requests.length, 0, "no box request when the fixed switch is absent");
        assert.deepEqual(said, []);
        assert.equal(autoRouteEnabled(empty), false);
        assert.equal(autoRouteEnabled(withSwitch), true);
    } finally { await box.close(); }
});

// --- automatic routing is box-first, after the box queue reports a free slot ---

const unitCmd = [process.execPath, path.join(ROOT, "scripts", "test.mjs")];
const autoBoxDeps = (dir, extra = {}) => ({
    autoRouteConfigDir: dir, boxMark: () => "commits", headSha: () => SHA,
    boxAttemptOptions: {
        cleanTree: () => true, boxMark: () => "commits", headSha: () => SHA, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
        remoteHeads: () => [SHA], isAncestor: () => false, pollMs: 0, maxPolls: 3,
        ...extra,
    },
});

test("box-first: a free box slot sends an eligible full suite to the box even when the laptop is free", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") queueReply(res, { queuedCount: 0, runningCount: 0, maxConcurrency: 2 });
        else if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(unitContractLog());
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    const env = { TEST_SLOT_DIR: TMP() };
    const said = [];
    try {
        const r = await routeToBox({ cmd: unitCmd, cwd: ROOT, kind: "unit", env, log: (x) => said.push(x), out: (x) => said.push(x), deps: autoBoxDeps(dir) });
        assert.equal(r.box, true);
        assert.equal(r.code, 0);
        assert.equal(r.ticket, `box unit ${SHA}`);
        assert.deepEqual(box.requests.slice(0, 2).map((x) => `${x.method} ${x.path}`), ["GET /queues/tests", "POST /dags/unit/enqueue"], "the queue is read before the run is sent");
        assert.ok(!said.some((x) => x.includes("falling back")), "no fallback line on a box result");
        assert.equal(fs.existsSync(path.join(env.TEST_SLOT_DIR, "queue.json")), false, "no laptop ticket when the box took it");
    } finally { await box.close(); }
});

test("readBoxQueue: the counts by name, and null for a bad reply, a failed one and a missing config", async () => {
    let reply = (res) => queueReply(res, { queuedCount: 1, runningCount: 2, maxConcurrency: 3 });
    const box = await fakeBox((r, res) => reply(res));
    const configDir = configFor(box.base);
    try {
        assert.deepEqual(await readBoxQueue({ configDir }), { free: false, running: 2, queued: 1, slots: 3 });
        reply = (res) => queueReply(res, { runningCount: 1 });
        assert.deepEqual(await readBoxQueue({ configDir }), { free: true, running: 1, queued: 0, slots: 2 });
        for (const bad of [(res) => res.end("not json"), (res) => res.end("{}"), (res) => { res.statusCode = 500; res.end("{}"); }]) {
            reply = bad;
            assert.equal(await readBoxQueue({ configDir }), null);
        }
        assert.deepEqual([...new Set(box.requests.map((x) => `${x.method} ${x.path}`))], ["GET /queues/tests"]);
        const asked = box.requests.length;
        assert.equal(await readBoxQueue({ configDir: TMP() }), null);
        assert.equal(box.requests.length, asked);
    } finally { await box.close(); }
});

test("box-first: a full box takes the laptop at once, with one queue read and no enqueue", async () => {
    const sleeps = [];
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") queueReply(res, { queuedCount: 0, runningCount: 2, maxConcurrency: 2 });
        else replyRunId(r, res);
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    const said = [];
    try {
        const r = await routeToBox({
            cmd: unitCmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: TMP() },
            log: (x) => said.push(x), out: (x) => said.push(x),
            deps: autoBoxDeps(dir, { sleep: async (ms) => { sleeps.push(ms); } }),
        });
        assert.equal(r, null);
        assert.deepEqual(said, [], "no failure line for a full box");
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), ["GET /queues/tests"], "no enqueue and no probe beyond the queue read");
        assert.deepEqual(sleeps, [], "a full box is decided from the first snapshot");
    } finally { await box.close(); }
});

test("box-first: a queued run still counted inside a free slot is re-read after the pause, then the run goes to the box", async () => {
    let reads = 0;
    const sleeps = [];
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") {
            reads++;
            queueReply(res, reads === 1 ? { queuedCount: 1, runningCount: 0, maxConcurrency: 2 } : { queuedCount: 0, runningCount: 0, maxConcurrency: 2 });
        } else if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(unitContractLog());
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    try {
        const r = await routeToBox({
            cmd: unitCmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: TMP() }, log: () => {}, out: () => {},
            deps: autoBoxDeps(dir, { sleep: async (ms) => { sleeps.push(ms); } }),
        });
        assert.equal(r.box, true);
        assert.equal(reads, 2, "the ambiguous queued snapshot was read again");
        assert.deepEqual(sleeps, [2500], "the recheck waits about 2.5s");
        assert.equal(box.requests.filter((x) => x.method === "POST" && x.path.endsWith("/enqueue")).length, 1);
    } finally { await box.close(); }
});

test("box-first: a queue that still has a waiting run after the recheck sends nothing and takes the laptop", async () => {
    let reads = 0;
    const sleeps = [];
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") {
            reads++;
            queueReply(res, { queuedCount: 1, runningCount: 1, maxConcurrency: 2 });
        } else replyRunId(r, res);
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    const said = [];
    try {
        const r = await routeToBox({
            cmd: unitCmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: TMP() },
            log: (x) => said.push(x), out: (x) => said.push(x),
            deps: autoBoxDeps(dir, { sleep: async (ms) => { sleeps.push(ms); } }),
        });
        assert.equal(r, null);
        assert.deepEqual(said, [], "a busy queue takes the laptop silently");
        assert.equal(reads, 2);
        assert.deepEqual(sleeps, [2500]);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 0, "never waits in the box queue");
    } finally { await box.close(); }
});

test("box-first: a run that took the laptop queue after a full box never asks the box again while waiting or after it starts", { timeout: 20_000 }, async () => {
    let reads = 0, full = true;
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") {
            reads++;
            queueReply(res, full ? { queuedCount: 0, runningCount: 2, maxConcurrency: 2 } : { queuedCount: 0, runningCount: 0, maxConcurrency: 2 });
        } else replyRunId(r, res);
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    // A stand-in npm named npm in a temp folder, so the command passes boxJobFor as a full unit suite without running it.
    const bin = TMP();
    const fakeNpm = path.join(bin, "npm");
    const marker = path.join(bin, "ran");
    fs.writeFileSync(fakeNpm, `#!/bin/sh\nprintf ran > "$MUTANT_RAN_MARKER"\n`);
    fs.chmodSync(fakeNpm, 0o755);
    const holder = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" });
    const queueDir = TMP();
    const queueFile = path.join(queueDir, "queue.json");
    const started = startTime(holder.pid);
    fs.writeFileSync(queueFile, JSON.stringify({
        jobs: Array.from({ length: MAX_RUNS }, (_, i) => ({
            ticket: `held-${i}`, mode: "attached", kind: "unit", cmd: ["x"], cwd: ROOT, key: `k${i}`, clone: ROOT,
            by: { pid: holder.pid, started }, state: "running", sv: SCRIPT_VERSION, pid: holder.pid,
            started, grantedAt: new Date().toISOString(), jobs: 1,
        })),
    }));
    const env = autoRouteChildEnv({ TEST_SLOT_DIR: queueDir, MUTANT_RAN_MARKER: marker });
    const readState = () => { try { return JSON.parse(fs.readFileSync(queueFile, "utf8")); } catch { return null; } };
    try {
        const acquiring = acquire({
            cmd: [fakeNpm, "test"], cwd: ROOT, kind: "unit", env, log: () => {}, out: () => {},
            deps: autoBoxDeps(dir),
        });
        let ticket = null;
        for (let i = 0; i < 400; i++) {
            ticket = readState()?.jobs?.find((j) => !String(j.ticket).startsWith("held-"));
            if (ticket) break;
            await new Promise((r) => setTimeout(r, 10));
        }
        assert.ok(ticket, "the full box sent the run to the laptop queue");
        assert.equal(ticket.state, "queued", "the run waits behind the held jobs");
        full = false; // the box queue is now free
        await new Promise((r) => setTimeout(r, 150));
        assert.equal(reads, 1, "the waiting ticket does not read the box queue again");
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), ["GET /queues/tests"], "no send and one read while waiting");
        holder.kill("SIGKILL");
        const r = await acquiring;
        assert.equal(r.code, 0);
        assert.equal(r.box, undefined, "the result came from the laptop run");
        assert.equal(fs.readFileSync(marker, "utf8"), "ran", "the laptop ticket started and ran its command");
        assert.equal(reads, 1, "the started ticket does not read the box queue again");
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), ["GET /queues/tests"], "no send and one read after it starts");
    } finally {
        try { holder.kill("SIGKILL"); } catch { /* gone */ }
        await box.close();
    }
});

test("box-first: a box that does not answer the queue read falls back to the laptop with the fixed line", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") return; // never answer
        res.end("{}");
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    const said = [];
    try {
        const r = await routeToBox({
            cmd: unitCmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: TMP() },
            log: (x) => said.push(x), out: (x) => said.push(x),
            deps: autoBoxDeps(dir, { requestTimeoutMs: 50 }),
        });
        assert.equal(r, null);
        assert.deepEqual(said, [boxFailureLine("timeout")], "one fixed fallback line, no raw error text");
        assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 0);
        assertNoLeak(said.join("\n"), box.base, KEY);
    } finally { await box.close(); }
});

test("box-first: a malformed queue reply falls back as bad reply and sends nothing", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") res.end(JSON.stringify({ queuedCount: 0, runningCount: 0 }));
        else replyRunId(r, res);
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    const said = [];
    try {
        const r = await routeToBox({
            cmd: unitCmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: TMP() },
            log: (x) => said.push(x), out: (x) => said.push(x),
            deps: autoBoxDeps(dir),
        });
        assert.equal(r, null);
        assert.deepEqual(said, [boxFailureLine("bad reply")]);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 0);
    } finally { await box.close(); }
});

test("box-first: a run that does not qualify never reads the box queue", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") queueReply(res);
        else replyRunId(r, res);
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    try {
        for (const bad of [
            { cleanTree: () => false },
            { remoteHeads: () => [] },
            { remoteHeads: () => [HEAD], isAncestor: () => false },
        ]) {
            const said = [];
            const r = await routeToBox({
                cmd: unitCmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: TMP() },
                log: (x) => said.push(x), out: (x) => said.push(x),
                deps: autoBoxDeps(dir, bad),
            });
            assert.equal(r, null, JSON.stringify(Object.keys(bad)));
            assert.deepEqual(said, [], "an unqualified run falls back silently");
        }
        assert.equal(box.requests.length, 0, "a dirty, untracked or unpushed run asked the box nothing");
    } finally { await box.close(); }
});

test("routeToBox sends only the named job and commit sha, writes the raw log locally, and returns the box label", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") queueReply(res);
        else if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(unitContractLog());
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    const logDir = TMP(), env = { TEST_SLOT_DIR: TMP(), TEST_SLOT_BOX_LOG_DIR: logDir };
    const said = [];
    try {
        const r = await routeToBox({
            cmd: [process.execPath, path.join(ROOT, "scripts", "test.mjs"), "--jobs=4"], cwd: ROOT, kind: "unit",
            env, log: (s) => said.push(s), out: (s) => said.push(s),
            deps: {
                autoRouteConfigDir: dir, boxMark: () => "commits", headSha: () => SHA,
                boxAttemptOptions: {
                    cleanTree: () => true, boxMark: () => "commits", headSha: () => SHA, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
                    remoteHeads: () => [SHA], isAncestor: () => false, pollMs: 0, maxPolls: 3,
                },
            },
        });
        assert.equal(r.box, true);
        assert.equal(r.supervised, true);
        assert.equal(r.code, 0);
        assert.equal(r.ticket, `box unit ${SHA}`);
        assert.equal(r.summary, `box unit ${SHA}: succeeded; tests 100, pass 92, fail 0, skipped 8`);
        assert.ok(said.includes(r.summary), "summary is printed");
        assert.ok(said.some((s) => s.startsWith("raw log: ")));
        assert.ok(r.rawLogPath.startsWith(logDir) && fs.existsSync(r.rawLogPath));
        assert.equal(fs.statSync(r.rawLogPath).mode & 0o777, 0o600);
        const body = JSON.parse(box.requests.find((x) => x.method === "POST" && x.path.endsWith("/enqueue")).body);
        assert.deepEqual(Object.keys(body).sort(), ["dagRunId", "params"]);
        assert.deepEqual(JSON.parse(body.params), { commit: SHA });
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`).filter((p) => !p.includes("/dag-runs/unit/") && !p.includes("/dags/unit/")), ["GET /queues/tests"]);
        assert.ok(box.requests.every((x) => x.path === "/queues/tests" || x.path.startsWith("/dags/unit/") || x.path.startsWith("/dag-runs/unit/")), "the queue read and job name, never command text");
        const raw = box.requests.map((x) => x.path + x.body).join("\n");
        assert.ok(!raw.includes("test.mjs") && !raw.includes("--jobs"), "no command text left the client");
        assertNoLeak(said.join("\n") + JSON.stringify(r), box.base, KEY);
        assert.equal(fs.existsSync(path.join(env.TEST_SLOT_DIR, "queue.json")), false, "no laptop ticket for a box result");
    } finally { await box.close(); }
});

test("a box failure in automatic routing prints the fixed line once and returns null for the laptop queue; no config makes zero requests", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") queueReply(res);
        else { res.statusCode = 500; res.end(KEY); }
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    const said = [];
    try {
        const r = await routeToBox({
            cmd: [process.execPath, path.join(ROOT, "scripts", "test.mjs")], cwd: ROOT, kind: "unit",
            env: { TEST_SLOT_DIR: TMP() }, log: (s) => said.push(s), out: (s) => said.push(s),
            deps: {
                autoRouteConfigDir: dir, boxMark: () => "commits", headSha: () => SHA,
                boxAttemptOptions: {
                    cleanTree: () => true, boxMark: () => "commits", headSha: () => SHA, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
                    remoteHeads: () => [SHA], isAncestor: () => false, pollMs: 0, maxPolls: 3,
                },
            },
        });
        assert.equal(r, null);
        assert.deepEqual(said, [boxFailureLine("bad reply")]);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/enqueue")).length, 1, "one box attempt, then laptop");
        assert.equal(box.requests.filter((x) => x.path === "/queues/tests").length, 1, "the queue was read once before sending");
        assertNoLeak(said.join("\n"), box.base, KEY);
    } finally { await box.close(); }
    let fetches = 0;
    const noConfig = TMP();
    fs.writeFileSync(path.join(noConfig, "auto_route"), "");
    const said2 = [];
    try {
        const r = await routeToBox({
            cmd: [process.execPath, path.join(ROOT, "scripts", "test.mjs")], cwd: ROOT, kind: "unit",
            env: { TEST_SLOT_DIR: TMP() }, log: (s) => said2.push(s), out: (s) => said2.push(s),
            deps: {
                autoRouteConfigDir: noConfig, boxMark: () => "commits", headSha: () => SHA,
                boxAttemptOptions: {
                    cleanTree: () => true, boxMark: () => "commits", headSha: () => SHA, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
                    remoteHeads: () => [SHA], isAncestor: () => false,
                    fetchImpl: async () => { fetches++; throw new Error("must not fetch"); },
                },
            },
        });
        assert.equal(r, null);
        assert.equal(fetches, 0, "missing config makes zero requests");
        assert.deepEqual(said2, [boxFailureLine("unreachable")]);
    } finally { /* no server */ }
});

test("acquire returns a box result before spawning a supervisor, with the box label as ticket", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path === "/queues/tests") queueReply(res);
        else if (r.path.endsWith("/enqueue")) replyRunId(r, res);
        else if (r.path.endsWith("/log/download")) res.end(unitContractLog());
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    });
    const dir = configFor(box.base);
    fs.writeFileSync(path.join(dir, "auto_route"), "");
    const said = [];
    try {
        const r = await acquire({
            cmd: [process.execPath, path.join(ROOT, "scripts", "test.mjs")], cwd: ROOT, kind: "unit",
            env: { TEST_SLOT_DIR: TMP() }, log: (s) => said.push(s), out: (s) => said.push(s),
            deps: {
                autoRouteConfigDir: dir, boxMark: () => "commits", headSha: () => SHA,
                boxAttemptOptions: {
                    cleanTree: () => true, boxMark: () => "commits", headSha: () => SHA, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
                    remoteHeads: () => [SHA], isAncestor: () => false, pollMs: 0, maxPolls: 3,
                },
            },
        });
        assert.equal(r.supervised, true);
        assert.equal(r.box, true);
        assert.equal(r.code, 0);
        assert.equal(r.ticket, `box unit ${SHA}`);
        assert.ok(said.includes(r.summary));
    } finally { await box.close(); }
});

test("auto routing leaves build shapes, env-selected runs and below-floor copies on the laptop with zero requests", async () => {
    const box = await fakeBox();
    const configDir = configFor(box.base);
    fs.writeFileSync(path.join(configDir, "auto_route"), "");
    const unit = [process.execPath, path.join(ROOT, "scripts", "test.mjs")];
    const deps = {
        autoRouteConfigDir: configDir, boxMark: () => "commits", headSha: () => SHA,
        boxAttemptOptions: {
            cleanTree: () => true, boxMark: () => "commits", headSha: () => SHA, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
            remoteHeads: () => [SHA], isAncestor: () => false, pollMs: 0, maxPolls: 3,
        },
    };
    try {
        for (const [cmd, kind] of [
            [["npm", "run", "build"], "batch"], [[process.execPath, "build.mjs"], "batch"],
            [[process.execPath, path.join(ROOT, "build.mjs")], "batch"],
        ]) {
            const said = [];
            const r = await routeToBox({ cmd, cwd: ROOT, kind, env: { TEST_SLOT_DIR: TMP() }, log: (s) => said.push(s), out: (s) => said.push(s), deps });
            assert.equal(r, null, JSON.stringify(cmd));
            assert.deepEqual(said, [], JSON.stringify(cmd));
        }
        assert.deepEqual(autoRouteEnvRefusal({ LIVE: "1", NODE_OPTIONS: "--require x", E2E_MODEL: "m", WML_X: "1", BENCH_A: "1", REVIEW_LOAD_JS: "1", OPENWEBUI_URL: "x", SAFE: "1" }),
            ["BENCH_A", "E2E_MODEL", "LIVE", "NODE_OPTIONS", "OPENWEBUI_URL", "REVIEW_LOAD_JS", "WML_X"]);
        for (const env of [{ LIVE: "1" }, { NODE_OPTIONS: "--require x" }, { E2E_MODEL: "m" }, { WML_FOO: "1" }, { BENCH_X: "1" }, { REVIEW_LOAD_JS: "1" }, { OPENWEBUI_URL: "x" }]) {
            assert.equal(autoRouteCandidate({ cmd: unit, cwd: ROOT, kind: "unit", env, deps: { autoRouteEnabled: () => true, autoRouteConfigDir: configDir } }), false, JSON.stringify(env));
            const said = [];
            const r = await routeToBox({ cmd: unit, cwd: ROOT, kind: "unit", env: { ...env, TEST_SLOT_DIR: TMP() }, log: (s) => said.push(s), out: (s) => said.push(s), deps });
            assert.equal(r, null, JSON.stringify(env));
            assert.deepEqual(said, [], JSON.stringify(env));
        }
        assert.equal(box.requests.length, 0, "no build or env-selected job reached the fake box");
        const floor = SCRIPT_VERSION + 1;
        const queueDir = TMP();
        fs.writeFileSync(path.join(queueDir, "script-version"), `${floor}\n`);
        await assert.rejects(routeToBox({ cmd: unit, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: queueDir }, deps: { ...deps, attemptBoxJob: () => { throw new Error("box must not run below the floor"); } } }),
            (e) => e.code === "TEST_SLOT_REFUSED" && e.message.includes(versionRefusal(floor)));
        assert.equal(fs.existsSync(path.join(queueDir, "queue.json")), false, "the queue was not opened or rewritten below the floor");
        assert.equal(box.requests.length, 0, "a below-floor copy reached no box endpoint");
    } finally { await box.close(); }
});

test("a spawned auto-routed run stops its own box job once on SIGINT, SIGTERM or SIGHUP and exits 130, 143 or 129", { timeout: 30_000 }, async () => {
    for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
        const repo = makeGitRepo();
        let statusSeen;
        const firstStatus = new Promise((resolve) => { statusSeen = resolve; });
        const box = await fakeBox((r, res) => {
            if (r.path === "/queues/tests") queueReply(res);
            else if (r.path.endsWith("/enqueue")) replyRunId(r, res);
            else if (r.path.endsWith("/stop")) res.end("{}");
            else { res.end(JSON.stringify({ dagRunDetails: { statusLabel: "running" } })); statusSeen(); }
        });
        const home = tempHomeAutoBox(box.base);
        const queueDir = heldQueue();
        try {
            const { child, done } = spawnCli(
                ["run", "--", process.execPath, path.join(ROOT, "scripts", "test.mjs")],
                autoRouteChildEnv({ HOME: home, TEST_SLOT_DIR: queueDir, ...rootGitEnv(repo) }),
                ROOT,
            );
            const killer = setTimeout(() => { child.kill("SIGKILL"); }, 8_000);
            try {
                await Promise.race([firstStatus, done]);
                child.kill(sig);
                const r = await done;
                const own = sentRunId(box.requests.find((x) => x.method === "POST" && x.path.endsWith("/enqueue")));
                assert.equal(r.code, code, `${sig} exits like the explicit --box path`);
                assert.ok(!r.stdout.includes("box "), "no box summary is printed");
                assert.deepEqual(box.requests.filter((x) => x.path.endsWith("/stop")).map((x) => `${x.method} ${x.path}`), [`POST /dag-runs/unit/${own}/stop`]);
                assert.ok(!box.requests.some((x) => x.path.endsWith("/log/download")), "no log fetch after cancel");
                assertNoLeak(r.stdout + r.stderr, box.base, KEY);
            } finally { clearTimeout(killer); }
        } finally { await box.close(); repo.cleanup(); }
    }
});

test("autoRouteEnvRefusal treats empty values as unset", () => {
    assert.deepEqual(autoRouteEnvRefusal({ LIVE: "", E2E_MODEL: "" }), []);
});

test("LIVE=1 with a clean pushed head makes zero box requests and takes the laptop queue", { timeout: 20_000 }, async () => {
    const repo = makeGitRepo();
    const box = await fakeBox();
    const home = tempHomeAutoBox(box.base);
    const queueDir = heldQueue();
    const queueFile = path.join(queueDir, "queue.json");
    try {
        const { child, done } = spawnCli(
            ["run", "--", process.execPath, path.join(ROOT, "scripts", "test.mjs")],
            autoRouteChildEnv({ HOME: home, TEST_SLOT_DIR: queueDir, LIVE: "1", ...rootGitEnv(repo) }),
            ROOT,
        );
        const killer = setTimeout(() => { child.kill("SIGKILL"); }, 8_000);
        try {
            let tickets = 0;
            for (let i = 0; i < 200; i++) {
                try { tickets = JSON.parse(fs.readFileSync(queueFile, "utf8")).jobs?.length ?? 0; } catch { tickets = 0; }
                if (tickets > 1) break;
                await new Promise((r) => setTimeout(r, 25));
            }
            assert.ok(tickets > 1, "the laptop queue took the job");
            child.kill("SIGTERM");
            const r = await done;
            assert.ok(!r.stdout.includes("box "), "no box summary from a laptop-queued run");
            assert.equal(box.requests.length, 0, "LIVE=1 never reached the fake box");
            assertNoLeak(r.stdout + r.stderr, box.base, KEY);
        } finally { clearTimeout(killer); }
    } finally { await box.close(); repo.cleanup(); }
});

test("a below-floor copy with the switch on exits 2 with the version refusal, zero requests and the queue untouched", { timeout: 20_000 }, async () => {
    const repo = makeGitRepo();
    const box = await fakeBox();
    const home = tempHomeAutoBox(box.base);
    const queueDir = heldQueue();
    const floor = SCRIPT_VERSION + 1;
    fs.writeFileSync(path.join(queueDir, "script-version"), `${floor}\n`);
    const queueFile = path.join(queueDir, "queue.json");
    const before = fs.readFileSync(queueFile, "utf8");
    try {
        const r = await runCli(
            ["run", "--", process.execPath, path.join(ROOT, "scripts", "test.mjs")],
            autoRouteChildEnv({ HOME: home, TEST_SLOT_DIR: queueDir, ...rootGitEnv(repo) }),
            ROOT,
        );
        assert.equal(r.code, 2);
        assert.ok(r.stderr.startsWith("test-slot.mjs: refused:"), r.stderr);
        assert.ok(r.stderr.includes(versionRefusal(floor)), r.stderr);
        assert.equal(box.requests.length, 0, "below-floor copy reached no box endpoint");
        assert.equal(fs.readFileSync(queueFile, "utf8"), before, "the queue file was not rewritten");
        assertNoLeak(r.stdout + r.stderr, box.base, KEY);
    } finally { await box.close(); repo.cleanup(); }
});

test("acquire leaves no signal handlers behind after a box result or a rejected attempt", async () => {
    const cmd = [process.execPath, path.join(ROOT, "scripts", "test.mjs")];
    const names = ["SIGINT", "SIGTERM", "SIGHUP"];
    const counts = () => Object.fromEntries(names.map((s) => [s, process.listenerCount(s)]));
    const before = counts();
    const baseDeps = { autoRouteConfigDir: TMP(), autoRouteEnabled: () => true, boxMark: () => "commits", headSha: () => SHA };
    const r = await acquire({
        cmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: TMP() }, log: () => {}, out: () => {},
        deps: {
            ...baseDeps,
            attemptBoxJob: async () => ({ ok: true, summary: "box unit " + SHA, label: "box unit " + SHA, exit: 0, rawLogPath: null }),
        },
    });
    assert.equal(r.box, true);
    assert.deepEqual(counts(), before, "a box result leaves no signal handlers behind");
    await assert.rejects(acquire({
        cmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: TMP() }, log: () => {}, out: () => {},
        deps: { ...baseDeps, attemptBoxJob: async () => { throw new Error("attempt rejected"); } },
    }), /attempt rejected/);
    assert.deepEqual(counts(), before, "a rejected attempt leaves no signal handlers behind");
});

test("acquire passes the caller's own signal to the box attempt and installs no process handlers", async () => {
    const cmd = [process.execPath, path.join(ROOT, "scripts", "test.mjs")];
    const names = ["SIGINT", "SIGTERM", "SIGHUP"];
    const counts = () => Object.fromEntries(names.map((s) => [s, process.listenerCount(s)]));
    const before = counts();
    const ac = new AbortController();
    let seenSignal = null;
    let during = null;
    const r = await acquire({
        cmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: TMP() }, log: () => {}, out: () => {}, signal: ac.signal,
        deps: {
            autoRouteConfigDir: TMP(), autoRouteEnabled: () => true, boxMark: () => "commits", headSha: () => SHA,
            attemptBoxJob: async ({ signal }) => {
                seenSignal = signal;
                during = counts();
                return { ok: true, summary: "box unit " + SHA, label: "box unit " + SHA, exit: 0, rawLogPath: null };
            },
        },
    });
    assert.equal(seenSignal, ac.signal, "the box attempt received the caller's signal");
    assert.deepEqual(during, before, "the caller's signal needs no process handlers");
    assert.equal(r.box, true);
    assert.deepEqual(counts(), before);
});

test("a signal during a box attempt that then falls back returns cancelled with its code and queues nothing", async () => {
    const cmd = [process.execPath, path.join(ROOT, "scripts", "test.mjs")];
    const queueDir = TMP();
    const beforeSIGINT = new Set(process.listeners("SIGINT"));
    const r = await acquire({
        cmd, cwd: ROOT, kind: "unit", env: { TEST_SLOT_DIR: queueDir }, log: () => {}, out: () => {},
        deps: {
            autoRouteConfigDir: TMP(), autoRouteEnabled: () => true, boxMark: () => "commits", headSha: () => SHA,
            attemptBoxJob: async () => {
                const added = process.listeners("SIGINT").filter((fn) => !beforeSIGINT.has(fn));
                assert.equal(added.length, 1, "acquire installed one SIGINT handler");
                added[0]();
                return { ok: false, fallback: true, reason: "unreachable" };
            },
        },
    });
    assert.equal(r.cancelled, true);
    assert.equal(r.code, 130);
    assert.equal(r.box, true);
    assert.equal(r.jobs, null);
    assert.equal(fs.existsSync(path.join(queueDir, "queue.json")), false, "no laptop queue ticket is written");
    assert.equal(process.listenerCount("SIGINT"), beforeSIGINT.size);
});

// --- one browser shard (`--box e2e --shard k`): what is sent, what is printed, and no laptop fallback ---

const BROWSER_LOG = "  ✓    1 tests/e2e/a.spec.mjs:3:1 › SECRET-TITLE (1.0s)\n\n  1 failed\n  2 flaky\n  3 skipped\n  \x1b[32m225 passed\x1b[39m (6.2m)\n";
const GREEN_BROWSER_LOG = BROWSER_LOG.replace("  1 failed\n", "");
/** A box that answers one run with `state` and `log`, and records what it was sent. */
const oneRunBox = (state, log = state === "succeeded" ? GREEN_BROWSER_LOG : BROWSER_LOG, reply = {}) => fakeBox((r, res) => {
    if (r.path.endsWith("/enqueue")) replyRunId(r, res);
    else if (r.path.endsWith("/log/download")) res.end(log);
    else res.end(JSON.stringify({ dagRunDetails: { statusLabel: state, ...reply } }));
});

test("a browser shard sends the commit and the shard and nothing else, under the job's own name", async () => {
    const box = await oneRunBox("succeeded");
    try {
        const r = await attempt(box, { job: "e2e", shard: "2" });
        assert.equal(r.exit, 0);
        assert.equal(r.summary, `box e2e 2/4 ${SHA}: succeeded; passed 225, failed 0, flaky 2, skipped 3, did not run 0`);
        const [enq] = box.requests;
        assert.equal(enq.path, "/dags/e2e/enqueue");
        const body = JSON.parse(enq.body);
        assert.deepEqual(Object.keys(body).sort(), ["dagRunId", "params"]);
        assert.deepEqual(JSON.parse(body.params), { commit: SHA, shard: "2" });
        assert.ok(box.requests.at(-1).path.endsWith("/steps/e2e/log/download"));
        assert.ok(!r.summary.includes("SECRET-TITLE"), "no log text in the printed line");
    } finally { await box.close(); }
});

test("the unit and build jobs still send the commit alone", async () => {
    for (const job of ["unit", "build"]) {
        const box = await oneRunBox("succeeded", "ℹ tests 1\nℹ pass 1\nℹ fail 0\nℹ skipped 0\n");
        try {
            await attempt(box, { job });
            assert.deepEqual(JSON.parse(JSON.parse(box.requests[0].body).params), { commit: SHA }, job);
        } finally { await box.close(); }
    }
});

test("a browser shard is refused without a shard from 1 to 4, and another job is refused with one, before any request", async () => {
    const box = await fakeBox();
    try {
        for (const shard of [null, undefined, "", "0", "5", "1/4", " 1", "1 ", "01", "1;ls", 1, ["1"]]) {
            const r = await attempt(box, { job: "e2e", shard });
            assert.match(r.refused ?? "", /^e2e needs --shard, one of: 1, 2, 3, 4$/, JSON.stringify(shard));
        }
        for (const job of ["unit", "build"]) {
            assert.match((await attempt(box, { job, shard: "1" })).refused ?? "", /--shard is for --box e2e only/, job);
        }
        assert.equal(box.requests.length, 0);
    } finally { await box.close(); }
});

test("a failed browser shard keeps its counts, a stopped one is named a stop, and a log without counts says so", async () => {
    const step = (code) => ({ nodes: [{ statusLabel: "failed", error: `exit status ${code}` }] });
    const cases = [
        [BROWSER_LOG, step(1), "failed; passed 225, failed 1, flaky 2, skipped 3, did not run 0"],
        ["npm error\n", step(1), "failed; test counts not found in log"],
        [`${BROWSER_LOG}  ✘  9 tests/e2e/a.spec.mjs:9:1 › a run is stopped: out of memory\n`, {}, "failed; passed 225, failed 1, flaky 2, skipped 3, did not run 0"],
        [BROWSER_LOG, step(124), "failed; passed 225, failed 1, flaky 2, skipped 3, did not run 0; stopped: out of time on the box after the counts"],
        [BROWSER_LOG, step(80), "failed; passed 225, failed 1, flaky 2, skipped 3, did not run 0; stopped: out of memory on the box after the counts"],
        ["", step(124), "failed; stopped: out of time on the box, not a test result"],
        ["", step(80), "failed; stopped: out of memory on the box, not a test result"],
    ];
    for (const [log, reply, want] of cases) {
        const box = await oneRunBox("failed", log, reply);
        try {
            const r = await attempt(box, { job: "e2e", shard: "4" });
            assert.equal(r.exit, 1, want);
            assert.equal(r.summary, `box e2e 4/4 ${SHA}: ${want}`);
        } finally { await box.close(); }
    }
});

test("a succeeded browser shard whose log does not show a pass is a bad reply, not a result", async () => {
    for (const log of ["", "npm error\n", BROWSER_LOG, "  3 skipped\n", "  2 did not run\n  9 passed (1.0m)\n"]) {
        const box = await oneRunBox("succeeded", log);
        try {
            const r = await attempt(box, { job: "e2e", shard: "1" });
            assert.deepEqual([r.ok, r.reason, r.summary], [false, "bad reply", undefined], JSON.stringify(log));
        } finally { await box.close(); }
    }
});

test("no browser command is ever routed to the box by itself", () => {
    for (const cmd of [["npm", "run", "test:e2e"], ["npx", "playwright", "test"], ["node", "scripts/e2e-shards.mjs", "list", "1/4"]]) {
        for (const kind of ["unit", "e2e", "batch"]) assert.equal(boxJobFor({ cmd, kind }), null, `${kind}: ${cmd.join(" ")}`);
    }
});

test("the CLI refuses a browser shard it cannot validate, or one with a command, before any request", async () => {
    const box = await fakeBox();
    const dir = configFor(box.base);
    try {
        const cases = [
            [["run", "--box", "e2e", "--commit", SHA], /e2e needs --shard/],
            [["run", "--box", "e2e", "--shard", "9", "--commit", SHA], /e2e needs --shard/],
            [["run", "--box", "e2e", "--shard", "1"], /given together/],
            [["run", "--box", "e2e", "--shard", "1", "--commit", SHA, "--", "npm", "run", "test:e2e"], /takes no command/],
            [["run", "--box", "e2e", "--shard", "1", "--commit", SHA, "--"], /takes no command/],
            [["run", "--box", "unit", "--shard", "1", "--commit", SHA, "--", process.execPath, "-e", ""], /for --box e2e only/],
            [["run", "--shard", "1", "--", process.execPath, "-e", ""], /given together/],
            [["submit", "--shard", "1", "--", process.execPath, "-e", ""], /for run only/],
        ];
        for (const [args, why] of cases) {
            const r = await runCli(args, { HOME: tempHomeDecoy(), TEST_SLOT_BOX_DIR: dir, TEST_SLOT_DIR: TMP() }, UNMARKED);
            assert.equal(r.code, 2, args.join(" "));
            assert.match(r.stderr, why, args.join(" "));
        }
        assert.equal(box.requests.length, 0);
    } finally { await box.close(); }
});

test("the CLI prints a browser shard's line, and without a result exits 4 and queues nothing on the laptop", async () => {
    const repo = makeGitRepo();
    try {
        // Each box starts in its own turn: one left open by a failed assertion keeps the file from ending.
        for (const [start, code, out, err] of [
            [() => oneRunBox("succeeded"), 0, new RegExp(`^box e2e 3/4 ${repo.head}: succeeded; passed 225, `), /raw log: /],
            [() => oneRunBox("succeeded", BROWSER_LOG), 4, /^$/, /box job unavailable \(bad reply\); no result, and nothing runs/],
            [() => fakeBox((r, res) => { res.statusCode = 401; res.end("no"); }), 4, /^$/, /box job unavailable \(unauthorized\); no result, and nothing runs on the laptop instead/],
        ]) {
            const slot = TMP(), box = await start();
            try {
                const r = await runCli(["run", "--box", "e2e", "--shard", "3", "--commit", repo.head], { HOME: tempHomeDecoy(), TEST_SLOT_BOX_DIR: configFor(box.base), TEST_SLOT_DIR: slot }, repo.repo);
                assert.equal(r.code, code, r.stderr);
                assert.match(r.stdout, out);
                assert.match(r.stderr, err);
                assertNoLeak(r.stdout + r.stderr, box.base, KEY);
                assert.deepEqual(fs.readdirSync(slot).filter((f) => /^\d{8}T/.test(f)), [], "no laptop ticket");
            } finally { await box.close(); }
        }
    } finally { repo.cleanup(); }
});

// --- named browser specs (`--box e2e -- <specs>`): what is sent, what counts as a result, the pictures, and no laptop fallback ---

const NAMED = "NAMED SPECS ONLY: tests/e2e/a.spec.mjs\nSET-UP DONE\n";
const RED_SPECS = `${NAMED}  1) tests/e2e/a.spec.mjs:3:1 › the card opens ─────────\n\n    Error: x\n\n  1 failed\n    tests/e2e/a.spec.mjs:3:1 › the card opens ─────\n  2 passed (6.2s)\n`;
const GREEN_SPECS = `${NAMED}  3 passed (6.2s)\n`;
const TGZ = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xfe, 0x00, 0x80]);
const specsBox = (state, log, reply = {}, pictures = TGZ) => fakeBox((r, res) => {
    if (r.path.endsWith("/enqueue")) replyRunId(r, res);
    else if (r.path.endsWith("/log/download")) res.end(log);
    else if (r.path.includes("/artifacts/")) { if (!pictures) res.statusCode = 404; res.end(pictures ?? "none"); }
    else res.end(JSON.stringify({ dagRunDetails: { statusLabel: state, ...reply } }));
});
const SPECS = { files: "tests/e2e/a.spec.mjs" };

test("browserSpecs takes spec files of this checkout under tests/e2e/, a line, a pattern and a repeat count, and nothing else", () => {
    const has = (f) => ["tests/e2e/a.spec.mjs", "tests/e2e/sub/b.spec.mjs"].includes(f);
    const of = (names, o = {}) => browserSpecs(names, { exists: has, ...o });
    assert.deepEqual(of(["a.spec.mjs", "tests/e2e/sub/b.spec.mjs:12"]), { specs: { files: "tests/e2e/a.spec.mjs tests/e2e/sub/b.spec.mjs:12" } });
    const pattern = "a $(id) `x` \"é\"";
    assert.deepEqual(of(["a.spec.mjs"], { grep: pattern, repeat: "10" }).specs, { files: "tests/e2e/a.spec.mjs", grep: Buffer.from(pattern).toString("base64"), repeat: "10" });
    for (const name of ["", "--headed", "npm", "a.test.mjs", "../a.spec.mjs", "tests/e2e/../a.spec.mjs", "/tests/e2e/a.spec.mjs", "a.spec.mjs b.spec.mjs", "a.spec.mjs;ls", "a.spec.mjs:0", "a.spec.mjs:3:1", "a.spec.mjs\n", "$(id).spec.mjs"]) {
        assert.match(of([name]).refused ?? "", /not a spec file under tests\/e2e\//, JSON.stringify(name));
    }
    assert.match(of([]).refused, /name one or more specs/);
    assert.match(of(["missing.spec.mjs"]).refused, /no such spec in this checkout: tests\/e2e\/missing\.spec\.mjs/);
    assert.equal(of(Array(40).fill("a.spec.mjs")).refused, undefined);
    assert.match(of(Array(41).fill("a.spec.mjs")).refused, /at most 40/);
    assert.equal(of(["a.spec.mjs"], { grep: "x".repeat(500) }).refused, undefined);
    for (const grep of ["", "x".repeat(501), "a\nb", "a\u2028b", "a\0"]) assert.match(of(["a.spec.mjs"], { grep }).refused ?? "", /-g takes one line/, JSON.stringify(grep));
    for (const repeat of ["", "0", "11", "1.5", "-1", "01", " 2"]) assert.match(of(["a.spec.mjs"], { repeat }).refused ?? "", /--repeat-each takes/, JSON.stringify(repeat));
});

test("named specs send the commit, the files, the pattern and the count, and no shard", async () => {
    const box = await specsBox("succeeded", GREEN_SPECS);
    try {
        const r = await attempt(box, { job: "e2e", specs: { files: "tests/e2e/a.spec.mjs:3", grep: "eA==", repeat: "2" } });
        assert.deepEqual([r.exit, r.summary, r.failing, r.pictures], [0, `box e2e specs ${SHA}: succeeded; passed 3, failed 0, flaky 0, skipped 0, did not run 0`, [], undefined]);
        assert.equal(box.requests[0].path, "/dags/e2e/enqueue");
        assert.deepEqual(JSON.parse(JSON.parse(box.requests[0].body).params), { commit: SHA, specs: "tests/e2e/a.spec.mjs:3", grep: "eA==", repeat: "2" });
        assert.ok(!box.requests.some((x) => x.path.includes("/artifacts/")), "no pictures were named, so none are asked for");
        const n = box.requests.length;
        for (const over of [{ job: "unit" }, { job: "e2e", shard: "1" }]) assert.match((await attempt(box, { ...over, specs: SPECS })).refused, /named specs are for --box e2e, without --shard/);
        assert.equal(box.requests.length, n, "a refusal sends nothing");
    } finally { await box.close(); }
});

test("only a log that ran the named specs, with counts that fit the state, is a result of them", async () => {
    for (const [state, log, reply, want] of [
        ["failed", RED_SPECS, stepExit(1), 1],
        ["failed", `${NAMED}  1 did not run\n  2 passed (1s)\n`, stepExit(1), 1],
        ["failed", `${NAMED}  1 flaky\n  2 passed (1s)\n`, stepExit(1), 1],
        ["succeeded", RED_SPECS, {}, "no test counts"],
        ["failed", GREEN_SPECS, stepExit(1), "no test counts"],
        ["failed", NAMED, stepExit(1), "no test counts"],
        ["failed", `${NAMED}\x1b[31mError: No tests found\x1b[39m\n`, stepExit(1), "no test matched"],
        ["succeeded", `${NAMED}  3 skipped\n`, {}, "every test was skipped there"],
        ["succeeded", GREEN_SPECS.replace("NAMED SPECS ONLY", "SHARD"), {}, "the box did not say it ran only the named specs"],
        ["failed", "refused: no such spec\n", stepExit(2), "refused by the box"],
        ["failed", "", stepExit(77), "refused by the box"],
        ["failed", "PATCH REFUSED reason=base (x)\n", stepExit(81), "the change was refused by the box"],
        ["failed", "", stepExit(79), "the commit needs another Playwright"],
        ["aborted", GREEN_SPECS, {}, "stopped on the box"],
    ]) {
        const box = await specsBox(state, log, reply);
        try {
            const r = await attempt(box, { job: "e2e", specs: SPECS });
            assert.equal(r.ok ? r.exit : r.reason, want, JSON.stringify([state, log]));
            if (!r.ok) assert.deepEqual([r.fallback, endsWithoutLaptop("e2e", r)], [false, true]);
        } finally { await box.close(); }
    }
    for (const [code, clause] of [[80, "out of memory"], [124, "out of time"]]) {
        const box = await specsBox("failed", RED_SPECS, stepExit(code));
        try {
            const r = await attempt(box, { job: "e2e", specs: SPECS });
            assert.match(r.summary, new RegExp(`^box e2e specs ${SHA}: failed; passed 2, failed 1, .*; stopped: ${clause} on the box after the counts$`));
        } finally { await box.close(); }
    }
});

test("named specs with an uncommitted change send it, are named after it, and need the box to say it applied it", async () => {
    const dirty = { job: "e2e", specs: SPECS, change: CHANGE, cleanTree: () => false, headSha: () => HEAD, isAncestor: () => true };
    for (const [log, want] of [[`PATCH ${CHANGE.sha256} applied\n${GREEN_SPECS}`, 0], [GREEN_SPECS, "the box did not say it applied the change"]]) {
        const box = await specsBox("succeeded", log);
        try {
            const r = await attempt(box, dirty);
            assert.equal(r.ok ? r.exit : r.reason, want);
            if (r.ok) assert.match(r.summary, new RegExp(`^box e2e specs with uncommitted change abababababab on ${SHA}: succeeded; passed 3, `));
            assert.deepEqual(JSON.parse(JSON.parse(box.requests[0].body).params), { commit: SHA, specs: SPECS.files, patchBr: CHANGE.packed, patchSha256: CHANGE.sha256 });
        } finally { await box.close(); }
    }
    const box = await specsBox("succeeded", GREEN_SPECS);
    try {
        assert.match((await attempt(box, { ...dirty, specs: null, shard: "1" })).refused, /for --box part and for named specs only/);
        assert.equal(box.requests.length, 0);
    } finally { await box.close(); }
});

test("the pictures a run kept are saved byte for byte beside its log, private, after a pass and after a failure", async () => {
    const kept = "kept pictures.tgz (2 pictures, 8 bytes)\n";
    for (const [state, log, reply, pictures] of [["succeeded", GREEN_SPECS + kept, {}, TGZ], ["failed", RED_SPECS + kept, stepExit(1), TGZ], ["succeeded", GREEN_SPECS + kept, {}, null], ["succeeded", GREEN_SPECS + kept, {}, Buffer.from("<html>")]]) {
        const box = await specsBox(state, log, reply, pictures);
        try {
            const r = await attempt(box, { job: "e2e", specs: SPECS });
            assert.equal(r.exit, state === "succeeded" ? 0 : 1, "the pictures do not change the result");
            assert.equal(box.requests.at(-1).path, `/dag-runs/e2e/${sentRunId(box.requests[0])}/artifacts/download?path=pictures.tgz`);
            if (pictures !== TGZ) { assert.deepEqual([r.pictures, r.picturesLost], [undefined, true]); continue; }
            assert.equal(path.dirname(r.pictures), path.dirname(r.rawLogPath));
            assert.deepEqual(fs.readFileSync(r.pictures), TGZ);
            assert.equal(fs.statSync(r.pictures).mode & 0o777, 0o600);
        } finally { await box.close(); }
    }
    assert.equal(keptPictures("x kept pictures.tgz (2 pictures, 8 bytes)\npictures NOT kept: over 200 files\n"), 0);
});

test("failedBrowserTitles names each failed test once, without colour codes, at most 20", () => {
    assert.deepEqual(failedBrowserTitles(RED_SPECS), ["tests/e2e/a.spec.mjs:3:1 › the card opens"]);
    assert.deepEqual(failedBrowserTitles("\x1b[31m  1) tests/e2e/a.spec.mjs:3:1 › one ────\x1b[39m\n  2) not a heading\n"), ["tests/e2e/a.spec.mjs:3:1 › one"]);
    assert.deepEqual(failedBrowserTitles("  1) a.spec.mjs:3:1 › one ──\n  2) a.spec.mjs:9:1 › two ──\n  3) a.spec.mjs:3:1 › one ──\n"), ["a.spec.mjs:3:1 › one", "a.spec.mjs:9:1 › two"]);
    assert.equal(failedBrowserTitles(Array.from({ length: 30 }, (_, i) => `  ${i + 1}) a.spec.mjs:${i}:1 › t${i} ──`).join("\n")).length, 20);
});

test("named specs wait up to 10 minutes for their place, and then end as busy with their own run stopped", async () => {
    const waits = [];
    const box = await specsBox("queued", "");
    try {
        const r = await attempt(box, { job: "e2e", specs: SPECS, pollMs: undefined, maxPolls: undefined, sleep: async (ms) => { waits.push(ms); } });
        assert.deepEqual([r.reason, r.fallback], ["busy", false]);
        const waited = waits.reduce((a, b) => a + b, 0);
        assert.ok(waited >= 9.5 * 60_000 && waited <= 10.5 * 60_000, `${waited} ms`);
        assert.ok(box.requests.some((x) => x.path.endsWith(`/${sentRunId(box.requests[0])}/stop`)), "its own run was stopped");
    } finally { await box.close(); }
});

test("the CLI runs named specs, prints the failed titles and where the pictures are, and queues nothing on the laptop", async () => {
    const g = makeGitRepo();
    try {
        fs.mkdirSync(path.join(g.repo, "tests", "e2e"), { recursive: true });
        fs.writeFileSync(path.join(g.repo, "tests", "e2e", "a.spec.mjs"), "");
        const cases = [
            [["--", "a.spec.mjs"], 2, /^$/, /dirty/],
            [["--with-changes", "--with-untracked", "--", "a.spec.mjs"], 4, /^$/, /did not say it applied the change/],
            [["--"], 2, /^$/, /name one or more specs/], [["--", "b.spec.mjs"], 2, /^$/, /no such spec/],
            [["-g", "", "--", "a.spec.mjs"], 2, /^$/, /-g takes one line/], [["--repeat-each", "11", "--", "a.spec.mjs"], 2, /^$/, /--repeat-each takes/],
            [["--shard", "1", "-g", "x"], 2, /^$/, /-g and --repeat-each before -- are for/],
        ];
        for (const [args, code, out, err] of cases) await one(args, code, out, err);
        gitIn(g.repo, ["add", "tests"]);
        gitIn(g.repo, ["commit", "-q", "-m", "spec"]);
        gitIn(g.repo, ["push", "-q", "origin", "main"]);
        g.head = gitIn(g.repo, ["rev-parse", "HEAD"]).toLowerCase();
        await one(["-g", "opens", "--repeat-each", "2", "--", "a.spec.mjs"], 1, /^box e2e specs [0-9a-f]{40}: failed; passed 2, failed 1, [^\n]*\n {2}✖ tests\/e2e\/a\.spec\.mjs:3:1 › the card opens\n$/, /raw log: [^\n]+\npictures: [^\n]+-pictures\.tgz\n/);
        async function one(args, code, out, err) {
            const slot = TMP(), box = await specsBox("failed", `${RED_SPECS}kept pictures.tgz (1 pictures, 8 bytes)\n`, stepExit(1));
            try {
                const r = await runCli(["run", "--box", "e2e", "--commit", g.head, ...args], { HOME: tempHomeDecoy(), TEST_SLOT_BOX_DIR: configFor(box.base), TEST_SLOT_DIR: slot }, g.repo);
                assert.equal(r.code, code, `${args.join(" ")}: ${r.stderr}`);
                assert.match(r.stdout, out); assert.match(r.stderr, err);
                if (code === 2) assert.equal(box.requests.length, 0);
                assertNoLeak(r.stdout + r.stderr, box.base, KEY);
                assert.deepEqual(fs.readdirSync(slot).filter((f) => /^\d{8}T/.test(f)), [], "no laptop ticket");
            } finally { await box.close(); }
        }
    } finally { g.cleanup(); }
});

// --- a part of the unit suite (`--box part`): what is sent, what counts as a result, and no laptop fallback ---

const TABLE = { ALL: ["a.test.mjs", "b.test.js", "live.test.js"], GENRES: { core: {}, panel: {}, live: {} } };
const PART_LOG = "PART OF THE SUITE ONLY: tests/a.test.mjs\n✔ SECRET-TITLE (1ms)\nℹ tests 3\nℹ pass 3\nℹ fail 0\nℹ skipped 0\n";
const RED_PART_LOG = PART_LOG.replace("pass 3", "pass 2").replace("fail 0", "fail 1");
/** A box whose `part` queue has a free slot and that ends the one run with `state`, `log` and `reply`. */
const partBox = (state, log = PART_LOG, reply = {}, slots = {}) => fakeBox((r, res) => {
    if (r.path.startsWith("/queues/")) queueReply(res, slots);
    else if (r.path.endsWith("/enqueue")) replyRunId(r, res);
    else if (r.path.endsWith("/log/download")) res.end(log);
    else res.end(JSON.stringify({ dagRunDetails: { statusLabel: state, ...reply } }));
});
const stepExit = (code) => ({ nodes: [{ statusLabel: "failed", error: `exit status ${code}` }] });

test("partOnly takes listed test files or genres by name, and nothing else", () => {
    assert.deepEqual(partOnly(["tests/a.test.mjs", "b.test.js", "a.test.mjs"], TABLE), { only: "tests/a.test.mjs tests/b.test.js" });
    assert.deepEqual(partOnly(["core", "panel", "core"], TABLE), { only: "core panel" });
    for (const [names, why] of [
        [[], /needs test files or genres/],
        [["core", "a.test.mjs"], /not both/],
        [["live.test.js"], /live tests/], [["tests/live.test.js"], /live tests/], [["live"], /live tests/],
        ...["--test-name-pattern=x", "npm", "node", "2", "", "core panel", "a.test.mjs;ls", "../a.test.mjs", "tests/tests/a.test.mjs", "/tests/a.test.mjs", "tests/e2e/a.spec.mjs", "constructor", "missing.test.mjs"].map((n) => [[n], /not a test file or genre/]),
    ]) assert.match(partOnly(names, TABLE).refused ?? "", why, JSON.stringify(names));
});

test("a part sends the commit and the names and nothing else, after its own queue shows a free slot", async () => {
    const box = await partBox("succeeded");
    try {
        const r = await attempt(box, { job: "part", only: "tests/a.test.mjs" });
        assert.deepEqual([r.exit, r.summary], [0, `box part ${SHA}: succeeded; tests 3, pass 3, fail 0, skipped 0`]);
        assert.deepEqual(box.requests.slice(0, 2).map((x) => x.path), ["/queues/part", "/dags/part/enqueue"]);
        assert.deepEqual(JSON.parse(JSON.parse(box.requests[1].body).params), { commit: SHA, only: "tests/a.test.mjs" });
        assert.ok(box.requests.at(-1).path.endsWith("/steps/part/log/download"));
    } finally { await box.close(); }
});

test("a part without names, and names for another job, are refused before any request", async () => {
    const box = await fakeBox();
    try {
        for (const o of [{ job: "part" }, { job: "part", only: "" }, { job: "part", only: ["core"] }, { job: "unit", only: "core" }, { job: "e2e", shard: "1", only: "core" }]) {
            assert.match((await attempt(box, o)).refused ?? "", /for --box part/, JSON.stringify(o));
        }
        assert.equal(box.requests.length, 0);
    } finally { await box.close(); }
});

test("a full part queue answers busy and sends nothing", async () => {
    const box = await partBox("succeeded", PART_LOG, {}, { runningCount: 2 });
    try {
        const r = await attempt(box, { job: "part", only: "core" });
        assert.deepEqual([r.ok, r.reason], [false, "busy"]);
        assert.ok(!box.requests.some((x) => x.method === "POST"));
    } finally { await box.close(); }
});

test("a part is a result only when its counts fit its state; a stop is named; everything else is no result", async () => {
    const line = (rest) => `box part ${SHA}: failed; ${rest}`;
    for (const [state, log, reply, want] of [
        ["failed", RED_PART_LOG, stepExit(1), line("tests 3, pass 2, fail 1, skipped 0")],
        ["failed", PART_LOG.replace("pass 3", "pass 2").replace("skipped 0", "cancelled 1\nℹ skipped 0"), stepExit(1), line("tests 3, pass 2, fail 0, cancelled 1, skipped 0")],
        ["succeeded", PART_LOG.replace("skipped 0", "cancelled 1\nℹ skipped 0"), {}, "no test counts"],
        ["failed", "", stepExit(80), line("stopped: out of memory on the box, not a test result")],
        ["failed", "", stepExit(124), line("stopped: out of time on the box, not a test result")],
        ["failed", "no such file\n", stepExit(1), "no test counts"],
        ["failed", PART_LOG, stepExit(1), "no test counts"],
        ["failed", "", stepExit(78), "no test counts"],
        ["failed", "", stepExit(2), "refused by the box"],
        ["failed", "", stepExit(77), "refused by the box"],
        ["aborted", PART_LOG, {}, "stopped on the box"],
        ["succeeded", "", {}, "no test counts"],
        ["succeeded", RED_PART_LOG, {}, "no test counts"],
        ["succeeded", PART_LOG.replace("tests 3", "tests 0"), {}, "no test counts"],
    ]) {
        const box = await partBox(state, log, reply);
        try {
            const r = await attempt(box, { job: "part", only: "core" });
            assert.deepEqual(r.ok ? [r.exit, r.summary] : [r.reason], r.ok ? [1, want] : [want], JSON.stringify([state, log, reply]));
        } finally { await box.close(); }
    }
});

test("no part of the unit suite is ever routed to the box by itself", () => {
    for (const cmd of [["npm", "run", "test:core"], ["npm", "test", "--", "core"], ["node", "scripts/test.mjs", "--files", "tests/a.test.mjs"], ["node", "--test", "tests/a.test.mjs"]]) assert.equal(boxJobFor({ cmd, kind: "unit" }), null, cmd.join(" "));
});

test("the CLI refuses names it cannot send, and without a result exits 4 and queues nothing on the laptop", async () => {
    const g = makeGitRepo();
    try {
        for (const [start, names, code, out, err] of [
            [() => partBox("succeeded"), ["tests/relay.test.js"], 0, /^box part [0-9a-f]{40}: succeeded; tests 3, /, /raw log: /],
            [() => partBox("succeeded"), ["--jobs", "2"], 2, /^$/, /not a test file or genre/],
            [() => partBox("succeeded"), [], 2, /^$/, /usage/],
            [() => partBox("succeeded", PART_LOG, {}, { runningCount: 2 }), ["core"], 4, /^$/, /box job unavailable \(busy\); no result, and nothing runs/],
            [() => partBox("failed", "", stepExit(1)), ["core"], 4, /^$/, /\(no test counts\); no result[^\n]*\nraw log: /],
            [() => fakeBox((r, res) => { if (r.path.startsWith("/queues/")) return queueReply(res); res.statusCode = 400; res.end("no"); }), ["core"], 4, /^$/, /\(refused by the box\); no result/],
        ]) {
            const slot = TMP(), box = await start();
            try {
                const r = await runCli(["run", "--box", "part", "--commit", g.head, "--", ...names], { HOME: tempHomeDecoy(), TEST_SLOT_BOX_DIR: configFor(box.base), TEST_SLOT_DIR: slot }, g.repo);
                assert.equal(r.code, code, r.stderr);
                assert.match(r.stdout, out);
                assert.match(r.stderr, err);
                if (code === 2) assert.equal(box.requests.length, 0);
                assertNoLeak(r.stdout + r.stderr, box.base, KEY);
                assert.deepEqual(fs.readdirSync(slot).filter((f) => /^\d{8}T/.test(f)), [], "no laptop ticket");
            } finally { await box.close(); }
        }
    } finally { g.cleanup(); }
});

test("the params a run's reply repeats, its diff included, are never printed, saved or returned, whatever the outcome", async () => {
    // The box answers a run's own state with the params it was started with, so every reply here carries the diff.
    const diff = Buffer.from("PRIVATE-LINE of the change").toString("base64"), params = JSON.stringify({ commit: SHA, patchBr: diff });
    const said = { params, dagRunDetails: { statusLabel: "running", params } };
    const partial = (state, reply = {}) => ({ params, dagRunDetails: { statusLabel: state, params, ...reply } });
    const outcomes = {
        passed: [JSON.stringify(partial("succeeded")), PART_LOG], failed: [JSON.stringify(partial("failed", stepExit(1))), RED_PART_LOG],
        "no counts": [JSON.stringify(partial("failed", stepExit(1))), ""], refused: [JSON.stringify(partial("failed", stepExit(81))), "PATCH REFUSED reason=base (x)\n"],
        "out of time": [JSON.stringify(partial("failed", stepExit(124))), ""], "out of memory": [JSON.stringify(partial("failed", stepExit(80))), ""],
        "stopped there": [JSON.stringify(partial("aborted")), PART_LOG], "unknown state": [JSON.stringify(partial(params)), PART_LOG],
        "not JSON": [`<p>${params}`, PART_LOG], "an error page": [JSON.stringify(said), PART_LOG, 500], "a refused start": [JSON.stringify(said), PART_LOG, 200, 400],
    };
    const g = makeGitRepo(), saved = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => fs.readFileSync(path.join(f.parentPath, f.name), "utf8")).join("\n");
    try {
        for (const [what, [reply, log, status = 200, start = 200]] of Object.entries(outcomes)) {
            const box = await fakeBox((r, res) => {
                if (r.path.startsWith("/queues/")) return queueReply(res);
                if (r.path.endsWith("/enqueue")) { if (start === 200) return replyRunId(r, res); res.statusCode = start; return res.end(reply); }
                if (r.path.endsWith("/log/download")) return res.end(log);
                res.statusCode = status; res.end(reply);
            });
            const home = tempHomeDecoy(), slot = TMP(), logDir = TMP();
            try {
                const returned = JSON.stringify(await attempt(box, { job: "part", only: "core", logDir }));
                const cli = await runCli(["run", "--box", "part", "--commit", g.head, "--", "core"], { HOME: home, TEST_SLOT_BOX_DIR: configFor(box.base), TEST_SLOT_DIR: slot }, g.repo);
                assert.ok(box.requests.some((x) => x.path.endsWith("/enqueue")), `${what}: a run was started`);
                assert.ok(cli.stdout + cli.stderr, `${what}: something was said`);
                for (const [where, text] of Object.entries({ returned, stdout: cli.stdout, stderr: cli.stderr, logs: saved(logDir), queue: saved(slot), home: saved(home) })) {
                    for (const part of [diff, "PRIVATE-LINE", '"patchBr"', '\\"patchBr']) assert.ok(!text.includes(part), `${what}: ${where} carries ${part}`);
                }
            } finally { await box.close(); }
        }
    } finally { g.cleanup(); }
});

const CHANGE = { patch: Buffer.from("diff --git a/x b/x\n"), packed: "cGFja2Vk", sha256: "ab".repeat(32), files: ["x"], deleted: [] };

test("a part with an uncommitted change sends the diff and its hash, may start from an ancestor, and is named after the change", async () => {
    const said = `PATCH ${CHANGE.sha256} applied\n`;
    const dirty = { job: "part", only: "core", change: CHANGE, cleanTree: () => false, headSha: () => HEAD, isAncestor: () => true };
    const box = await partBox("succeeded", said + PART_LOG);
    try {
        const r = await attempt(box, dirty);
        assert.deepEqual([r.exit, r.summary], [0, `box part with uncommitted change abababababab on ${SHA}: succeeded; tests 3, pass 3, fail 0, skipped 0`]);
        assert.deepEqual(JSON.parse(JSON.parse(box.requests[1].body).params), { commit: SHA, only: "core", patchBr: CHANGE.packed, patchSha256: CHANGE.sha256 });
        const n = box.requests.length;
        assert.match((await attempt(box, { ...dirty, isAncestor: () => false })).refused, /HEAD or an ancestor/);
        assert.match((await attempt(box, { ...dirty, remoteHeads: () => [HEAD], isAncestor: (_c, _a, b) => b === HEAD && false })).refused, /HEAD or an ancestor/);
        for (const job of ["unit", "build"]) assert.match((await attempt(box, { ...dirty, job, only: null })).refused, /for --box part and for named specs only/, job);
        assert.match((await attempt(box, { ...dirty, change: null })).refused, /dirty/, "without a change the tree is clean as before");
        assert.equal(box.requests.length, n, "a refusal sends nothing");
    } finally { await box.close(); }
    for (const [state, log, reply, want] of [
        ["failed", said + RED_PART_LOG, stepExit(1), "1"],
        ["failed", `PATCH REFUSED reason=base (x)\n`, stepExit(81), "the change was refused by the box"],
        ["succeeded", PART_LOG, {}, "the box did not say it applied the change"],
        ["failed", RED_PART_LOG, stepExit(1), "the box did not say it applied the change"],
        ["succeeded", `x ${said}${PART_LOG}`, {}, "the box did not say it applied the change"],
    ]) {
        const b = await partBox(state, log, reply);
        try {
            const r = await attempt(b, dirty);
            assert.equal(r.ok ? String(r.exit) : r.reason, want, JSON.stringify([state, log]));
        } finally { await b.close(); }
    }
});

test("parameters too long for the box to start the job are refused before any request, the names of the tests counted", async () => {
    const box = await partBox("succeeded", `PATCH ${CHANGE.sha256} applied\n${PART_LOG}`);
    const send = (packed, only = "core") => attempt(box, { job: "part", only, change: { ...CHANGE, packed }, cleanTree: () => false });
    const rest = JSON.stringify({ commit: SHA, only: "core", patchBr: "", patchSha256: CHANGE.sha256 }).length, fits = "x".repeat(BOX_PARAMS_MAX_BYTES - 1 - rest);
    try {
        assert.match((await send(`${fits}x`)).refused, /over the box's limit/);
        assert.match((await send(fits, "core panel")).refused, /over the box's limit/);
        assert.equal(box.requests.length, 0);
        assert.equal((await send(fits)).exit, 0);
        assert.equal(JSON.parse(box.requests[1].body).params.length, BOX_PARAMS_MAX_BYTES - 1);
    } finally { await box.close(); }
    assert.ok(BOX_PARAMS_MAX_BYTES - CHANGE_MAX_PACKED >= 9_000, "the largest change leaves room for names");
});

test("the CLI lists the files of a change before it sends it, and refuses the flags anywhere else", async () => {
    const g = makeGitRepo(), box = await partBox("succeeded"), slot = TMP();
    const cli = (...args) => runCli(["run", ...args], { HOME: tempHomeDecoy(), TEST_SLOT_BOX_DIR: configFor(box.base), TEST_SLOT_DIR: slot }, g.repo);
    const part = (...flags) => cli("--box", "part", "--commit", g.head, ...flags, "--", "core");
    try {
        fs.writeFileSync(path.join(g.repo, "file.txt"), "two\n");
        fs.writeFileSync(path.join(g.repo, "new.txt"), "new\n");
        for (const [run, why] of [
            [part(), /dirty/],
            [part("--with-untracked"), /goes with --with-changes/],
            [part("--with-changes"), /1 new file\(s\) in no commit are not sent without --with-untracked: "new\.txt"/],
            [cli("--box", "unit", "--commit", g.head, "--with-changes", "--", "npm", "test"), /for --box part only, or --box e2e with named specs/],
            [cli("--box", "e2e", "--shard", "1", "--commit", g.head, "--with-changes"), /for --box part only, or --box e2e with named specs/],
            [cli("--with-changes", "--", process.execPath, "-e", ""), /for --box part only/],
        ]) { const r = await run; assert.equal(r.code, 2, r.stderr); assert.match(r.stderr, why); }
        assert.equal(box.requests.length, 0);
        const r = await part("--with-changes", "--with-untracked");
        assert.match(r.stderr, /sending the change of 2 file\(s\), \d+ bytes; nothing private may be in it:\n {2}file\.txt\n {2}new\.txt\n/);
        assert.equal(r.code, 4, "this box never says it applied the change");
        assert.doesNotMatch(r.stdout + r.stderr, /^[+-](one|two|new)$|@@|diff --git/m, "no line of the change is printed");
        const sent = JSON.parse(JSON.parse(box.requests.find((x) => x.method === "POST").body).params);
        assert.deepEqual(Object.keys(sent).sort(), ["commit", "only", "patchBr", "patchSha256"]);
        assert.match(brotliDecompressSync(Buffer.from(sent.patchBr, "base64")).toString(), /\+two[^]*\+new/);
    } finally { await box.close(); g.cleanup(); }
});

test("the CLI refuses every --box run where testslot.box is never, before it reads anything, and nothing is asked of the box", async () => {
    // guards: scripts/test-slot.mjs --box (boxMark)
    const g = makeGitRepo(), box = await partBox("succeeded"), slot = TMP();
    const cli = (...args) => runCli(["run", "--commit", g.head, "--box", ...args], { HOME: tempHomeDecoy(), TEST_SLOT_BOX_DIR: configFor(box.base), TEST_SLOT_DIR: slot }, g.repo);
    const jobs = [["unit", "--", "npm", "test"], ["build", "--", "npm", "run", "build"], ["e2e", "--shard", "1"], ["part", "--", "core"], ["part", "--with-changes", "--", "core"], ["part", "--with-changes", "--with-untracked", "--", "core"]];
    try {
        // The clean, pushed commit is refused as well as a change.
        for (const dirty of [false, true]) {
            if (dirty) for (const f of ["file.txt", "held.txt"]) fs.writeFileSync(path.join(g.repo, f), "two\n");
            for (const value of ["never", "nevr"]) {
                gitIn(g.repo, ["config", "testslot.box", value]);
                for (const job of jobs) {
                    const r = await cli(...job);
                    assert.deepEqual([r.code, r.stderr.trim()], [2, "test-slot.mjs: refused: testslot.box is never in this worktree, so nothing is sent from it to the box"], job.join(" "));
                }
            }
        }
        assert.equal(box.requests.length, 0);
        assert.equal(fs.existsSync(path.join(slot, "queue")), false, "and nothing runs on the laptop instead");
        gitIn(g.repo, ["config", "--unset-all", "testslot.box"]);
        assert.match((await cli("part", "--with-changes", "--with-untracked", "--", "core")).stderr, /sending the change of 2 file\(s\)/, "the same tree without the mark");
    } finally { await box.close(); g.cleanup(); }
});

test("the CLI refuses every --box run of a copy below the queue's version floor, and nothing is asked of the box", async () => {
    // guards: scripts/test-slot.mjs --box (floorRefusal)
    const g = makeGitRepo(), box = await partBox("succeeded"), slot = TMP(), floor = SCRIPT_VERSION + 1;
    const cli = (...args) => runCli(["run", "--commit", g.head, "--box", ...args], { HOME: tempHomeDecoy(), TEST_SLOT_BOX_DIR: configFor(box.base), TEST_SLOT_DIR: slot }, g.repo);
    try {
        fs.writeFileSync(path.join(slot, "script-version"), `${floor}\n`);
        for (const job of [["unit", "--", "npm", "test"], ["build", "--", "npm", "run", "build"], ["e2e", "--shard", "1"], ["part", "--", "core"], ["part", "--with-changes", "--", "core"]]) {
            const r = await cli(...job);
            assert.deepEqual([r.code, r.stderr.trim()], [2, `test-slot.mjs: refused: ${versionRefusal(floor)}`], job.join(" "));
        }
        assert.equal(box.requests.length, 0);
        fs.writeFileSync(path.join(slot, "script-version"), `${SCRIPT_VERSION}\n`);
        await cli("part", "--", "core");
        assert.ok(box.requests.length > 0, "at the floor it is sent");
    } finally { await box.close(); g.cleanup(); }
});

test("the CLI checks a part's names against the table of the checkout it runs in", async () => {
    const g = makeGitRepo(), box = await partBox("succeeded");
    try {
        fs.mkdirSync(path.join(g.repo, "scripts"));
        fs.writeFileSync(path.join(g.repo, "scripts", "test-genres.mjs"), 'export const ALL = ["only-there.test.mjs"];\nexport const GENRES = { core: { files: ALL } };\n');
        gitIn(g.repo, ["add", "scripts/test-genres.mjs"]);
        gitIn(g.repo, ["commit", "-q", "-m", "a table"]);
        gitIn(g.repo, ["push", "-q", "origin", "main"]);
        const run = (name) => runCli(["run", "--box", "part", "--commit", gitIn(g.repo, ["rev-parse", "HEAD"]), "--", name], { HOME: tempHomeDecoy(), TEST_SLOT_BOX_DIR: configFor(box.base), TEST_SLOT_DIR: TMP() }, g.repo);
        const r = await run("only-there.test.mjs");
        assert.equal(r.code, 0, r.stderr);
        assert.match(JSON.stringify(box.requests.find((q) => q.path.endsWith("/enqueue")).body), /tests\/only-there\.test\.mjs/);
        assert.equal((await run("relay.test.js")).code, 2, "a file only this repository has");
    } finally { await box.close(); g.cleanup(); }
});

test("the CLI sends no second browser shard while one runs", async () => {
    const g = makeGitRepo(), box = await fakeBox((r, res) => queueReply(res, { runningCount: r.path.endsWith("/browser3") ? 1 : 0, maxConcurrency: 1 }));
    try {
        const slot = TMP(), r = await runCli(["run", "--box", "e2e", "--shard", "1", "--commit", g.head], { HOME: tempHomeDecoy(), TEST_SLOT_BOX_DIR: configFor(box.base), TEST_SLOT_DIR: slot }, g.repo);
        assert.equal(r.code, 4, r.stderr);
        assert.match(r.stderr, /\(busy\); no result/);
        assert.deepEqual(box.requests.filter((q) => q.path.endsWith("/enqueue")), []);
        assert.deepEqual(new Set(box.requests.map((q) => q.path)).size, 4, "the four shard queues were read");
    } finally { await box.close(); g.cleanup(); }
});

test("a browser shard is not sent while any shard queue on the box has a run in it", async () => {
    const asked = [];
    const at = (queues) => browserShardFits({ configDir: "/none", read: async ({ queue }) => (asked.push(queue), queues[queue] ?? null) });
    const q = (running, queued = 0) => ({ running, queued, slots: 1 });
    const idle = { browser1: q(0), browser2: q(0), browser3: q(0), browser4: q(0) };
    assert.equal(await at(idle), true);
    assert.deepEqual(asked.sort(), ["browser1", "browser2", "browser3", "browser4"]);
    for (const name of Object.keys(idle)) {
        assert.equal(await at({ ...idle, [name]: q(1) }), false, `${name} running`);
        assert.equal(await at({ ...idle, [name]: q(0, 1) }), false, `${name} queued`);
        assert.equal(await at({ ...idle, [name]: null }), true, `${name} gives no answer`);
    }
    assert.equal(await at({ ...idle, browser: q(1), tests: q(1) }), true, "named specs and a whole suite do not hold a shard");
    const box = await oneRunBox("succeeded");
    try {
        const r = await attempt(box, { job: "e2e", shard: "1", shardRoom: async () => false });
        assert.deepEqual([r.ok, r.reason, box.requests.length], [false, "busy", 0]);
    } finally { await box.close(); }
    const named = await specsBox("succeeded", GREEN_SPECS);
    try {
        const r = await attempt(named, { job: "e2e", specs: SPECS, shardRoom: async () => assert.fail("named specs asked for a shard's place") });
        assert.equal(r.exit, 0);
    } finally { await named.close(); }
});
