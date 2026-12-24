// The opt-in test-slot box client: local validation, the closed failure reasons, counted polling, stopping only its
// own enqueued run, raw-log handling and the opt-in CLI flag. The fake server is a local http server; no test reads
// ~/.config/test-jobs or calls a real box.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
    BOX_JOBS, BOX_REASONS, BOX_STATES, boxLabel, boxStatus, boxState, boxFailureLine, boxRefusal,
    attemptBoxJob, formatBoxSummary, isWindowMlRemote, parseUnitCounts, readBoxConfig,
} from "../scripts/test-slot-box.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SLOT = path.join(ROOT, "scripts", "test-slot.mjs");
const TMP = () => fs.mkdtempSync(path.join(os.tmpdir(), "test-slot-box-"));
const KEY = "fake-laptop-key-not-real";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const HEAD = "fedcba9876543210fedcba9876543210fedcba98";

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
            else res.end(JSON.stringify({ dagRunId: "run-1" }));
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

/** A box attempt that passes local validation without touching git or the user's config. */
function attempt(box, extra = {}) {
    const dir = configFor(box.base);
    const logDir = TMP();
    return attemptBoxJob({
        job: "unit", sha: SHA, cwd: "/fake/repo",
        configDir: dir, logDir, pollMs: 0, maxPolls: 3, requestTimeoutMs: 100,
        cleanTree: () => true,
        remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
        remoteHeads: () => [SHA],
        isAncestor: () => false,
        ...extra,
    });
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
    assert.deepEqual(boxRefusal({ ...base, sha: HEAD.toUpperCase(), isAncestor: () => false }), { ok: true, sha: HEAD });
    const seen = [];
    assert.deepEqual(boxRefusal({ ...base, sha: SHA, isAncestor: (_cwd, sha, head) => { seen.push([sha, head]); return true; } }), { ok: true, sha: SHA });
    assert.deepEqual(seen, [[SHA, HEAD]]);
    assert.ok(boxRefusal({ ...base, sha: SHA, isAncestor: () => false }).refused, "a local-only commit is refused even when it is a local head");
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
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-timeout" }));
        else if (r.path.endsWith("/stop")) res.end("{}");
        // status intentionally never answers
    }), { requestTimeoutMs: 40, maxPolls: 2 }, "timeout"],
    ["timeout: enqueue hangs", () => fakeBox(() => { /* never answers */ }), { requestTimeoutMs: 40 }, "timeout"],
    ["unauthorized: 401 with a body carrying the address and key", () => fakeBox((r, res) => {
        res.statusCode = 401;
        res.end(`denied ${r.headers.authorization} at http://${r.headers.host}/`);
    }), {}, "unauthorized"],
    ["frozen: queued/running past the poll limit", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-frozen" }));
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "running" } }));
    }), { maxPolls: 2, pollMs: 0 }, "frozen"],
    ["bad reply: non-200 enqueue", () => fakeBox((r, res) => {
        res.statusCode = 500;
        res.end(`${KEY} at http://${r.headers.host}/`);
    }), {}, "bad reply"],
    ["bad reply: malformed enqueue JSON", () => fakeBox((r, res) => res.end(`not json ${KEY}`)), {}, "bad reply"],
    ["bad reply: enqueue without a run id", () => fakeBox((r, res) => res.end(JSON.stringify({ ok: true }))), {}, "bad reply"],
    ["bad reply: non-200 status after enqueue", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-bad-status" }));
        else if (r.path.endsWith("/stop")) res.end("{}");
        else { res.statusCode = 502; res.end(`${KEY} http://${r.headers.host}/`); }
    }), {}, "bad reply"],
    ["bad reply: non-200 log download", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-bad-log" }));
        else if (r.path.endsWith("/log/download")) { res.statusCode = 500; res.end(KEY); }
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    }), {}, "bad reply"],
    ["unknown state: missing statusLabel", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-unknown" }));
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { startedAt: "x" } }));
    }), {}, "unknown state"],
    ["unknown state: odd statusLabel", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-odd" }));
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "paused" } }));
    }), {}, "unknown state"],
    ["unknown state: top-level-only status", () => fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-toplevel" }));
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

test("stop sends only the id this process enqueued, after the last counted poll, with the key on every configured request", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-own" }));
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "queued" } }));
    });
    try {
        const sleeps = [];
        const r = await attempt(box, { maxPolls: 2, pollMs: 7, sleep: async (ms) => { sleeps.push(ms); } });
        assert.equal(r.reason, "frozen");
        assert.deepEqual(sleeps, [7], "one sleep between two counted polls, no wall-clock bound");
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), [
            "POST /dags/unit/enqueue",
            "GET /dag-runs/unit/run-own",
            "GET /dag-runs/unit/run-own",
            "POST /dag-runs/unit/run-own/stop",
        ]);
        for (const req of box.requests) assert.equal(req.headers.authorization, `Bearer ${KEY}`);
        assert.equal(box.requests.filter((x) => x.path.endsWith("/stop")).length, 1);
        assert.ok(!box.requests.some((x) => x.path.includes("run-other")), "never another run's id");
    } finally { await box.close(); }
});

test("a status timeout stops the run this process enqueued before falling back", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-hung" }));
        else if (r.path.endsWith("/stop")) res.end("{}");
    });
    try {
        const r = await attempt(box, { requestTimeoutMs: 40, maxPolls: 2 });
        assert.equal(r.reason, "timeout");
        assert.equal(r.fallback, true);
        assert.deepEqual(box.requests.filter((x) => x.path.endsWith("/stop")).map((x) => `${x.method} ${x.path}`), ["POST /dag-runs/unit/run-hung/stop"]);
    } finally { await box.close(); }
});

test("counted wait ends at maxPolls with no wall-clock bound and reports frozen", async () => {
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-counted" }));
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "running" } }));
    });
    try {
        const sleeps = [];
        const started = Date.now();
        const r = await attempt(box, { maxPolls: 4, pollMs: 11, sleep: async (ms) => { sleeps.push(ms); } });
        assert.equal(r.reason, "frozen");
        assert.equal(box.requests.filter((x) => x.method === "GET" && x.path.includes("/dag-runs/")).length, 4);
        assert.deepEqual(sleeps, [11, 11, 11]);
        assert.ok(Date.now() - started < 1000, "counted polls did not wait wall-clock time");
    } finally { await box.close(); }
});

test("a queued then running job that succeeds writes the raw log to the laptop folder and returns only the summary line", async () => {
    const log = `noise ${KEY} at http://127.0.0.1:9/\nℹ tests 7\nℹ pass 6\nℹ fail 0\nℹ skipped 1\nℹ duration_ms 5\n`;
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-ok" }));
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
        assert.equal(fs.readFileSync(r.rawLogPath, "utf8"), log, "raw log is kept verbatim on the laptop only");
    } finally { await box.close(); }
});

test("failed and aborted terminal states are reported as box results with nonzero exit, not fallback", async () => {
    for (const state of ["failed", "aborted"]) {
        const box = await fakeBox((r, res) => {
            if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ run_id: "run-terminal" }));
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
        assert.equal(origin.requests.length, 1);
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
                cleanTree: () => true, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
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
            cleanTree: () => true, remoteUrl: () => "https://github.com/wanderdev0/window-ml.git",
            remoteHeads: () => [SHA], isAncestor: () => false, pollMs: 0,
        });
        assert.equal(r.reason, "unreachable");
        assert.ok(!JSON.stringify(r).includes(dir));
        assert.equal(box.requests.length, 0);
        assert.deepEqual(readBoxConfig(TMP()), { ok: false, reason: "unreachable" });
    } finally { await box.close(); }
});

// --- the CLI opt-in flag ---

function runCli(args, env = {}) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [SLOT, ...args], {
            cwd: ROOT,
            env: { ...process.env, TEST_SLOT_MAX_RUNS: "1", ...env },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "", stderr = "";
        child.stdout.on("data", (d) => { stdout += d; });
        child.stderr.on("data", (d) => { stderr += d; });
        child.on("exit", (code) => resolve({ code, stdout, stderr }));
    });
}

test("the CLI refuses box flags it cannot validate before reading config or making a request", async () => {
    const box = await fakeBox();
    const dir = configFor(box.base);
    try {
        const cases = [
            [["run", "--box", "bogus", "--commit", SHA, "--", process.execPath, "-e", ""], /unknown job/],
            [["run", "--box", "unit", "--commit", "abc1234", "--", process.execPath, "-e", ""], /full 40-character sha/],
            [["run", "--box", "unit", "--", process.execPath, "-e", ""], /given together/],
            [["run", "--commit", SHA, "--", process.execPath, "-e", ""], /given together/],
            [["submit", "--box", "unit", "--commit", SHA, "--", process.execPath, "-e", ""], /for run only/],
        ];
        for (const [args, why] of cases) {
            const r = await runCli(args, { TEST_SLOT_BOX_DIR: dir, TEST_SLOT_DIR: TMP() });
            assert.equal(r.code, 2, args.join(" "));
            assert.match(r.stderr, why, args.join(" "));
            assert.ok(r.stderr.startsWith("test-slot.mjs: refused:") || r.stderr.startsWith("test-slot.mjs:"), args.join(" "));
            assertNoLeak(r.stdout + r.stderr, box.base, KEY);
        }
        assert.equal(box.requests.length, 0, "no refused CLI call reached the fake box");
    } finally { await box.close(); }
});
