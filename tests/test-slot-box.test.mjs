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
import {
    BOX_JOBS, BOX_REASONS, BOX_STATES, boxLabel, boxStatus, boxState, boxFailureLine, boxRefusal,
    attemptBoxJob, defaultCleanTree, defaultHeadSha, defaultIsAncestor, defaultRemoteHeads, defaultRemoteUrl,
    formatBoxSummary, isWindowMlRemote, parseUnitCounts, readBoxConfig, validRunId,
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
        headSha: () => SHA,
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
            headSha: () => SHA,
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
    assert.deepEqual(boxRefusal({ ...base, sha: SHA, headSha: () => SHA, isAncestor: (_cwd, sha, head) => { seen.push([sha, head]); return true; } }), { ok: true, sha: SHA });
    assert.deepEqual(seen, [[SHA, HEAD]]);
    assert.match(boxRefusal({ ...base, sha: SHA, headSha: () => HEAD, isAncestor: () => true }).refused, /must equal the checked-out HEAD/);
    assert.match(boxRefusal({ ...base, sha: SHA, headSha: () => SHA, isAncestor: () => false }).refused, /not reachable from a pushed branch/);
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

test("a server run id must be one safe path segment; dot, traversal and address-shaped ids are bad reply before more requests", async () => {
    for (const id of ["ok", "run-1", "run_1.a"]) assert.equal(validRunId(id), true, id);
    for (const id of ["", ".", "..", "../run", "a/b", "http://127.0.0.1:9/x", "a b", "a:b", "x".repeat(129)]) assert.equal(validRunId(id), false, id);
    for (const id of [".", "..", "http://127.0.0.1:9/x", "../run", "a/b"]) {
        const box = await fakeBox((r, res) => res.end(JSON.stringify({ dagRunId: id })));
        try {
            const r = await attempt(box);
            assert.equal(r.ok, false, id);
            assert.equal(r.fallback, true, id);
            assert.equal(r.reason, "bad reply", id);
            assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), ["POST /dags/unit/enqueue"], `${id} made no status or stop request`);
            assertNoLeak(JSON.stringify(r), box.base, KEY);
        } finally { await box.close(); }
    }
});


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
        assert.ok(!path.basename(r.rawLogPath).includes("run-ok"), "the server run id is not part of the raw log file name");
        assert.equal(fs.statSync(r.rawLogPath).mode & 0o777, 0o600, "raw log is readable only by the owner");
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
                cleanTree: () => true, headSha: () => SHA,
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
            cleanTree: () => true, headSha: () => SHA,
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
            const r = await runCli(args, withPreload({ HOME: home, TEST_SLOT_BOX_DIR: dir, TEST_SLOT_DIR: TMP(), TEST_SLOT_BOX_TRACE: preload.trace }, preload));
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
                if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-cli" }));
                else if (r.path.endsWith("/log/download")) res.end("ℹ tests 7\nℹ pass 6\nℹ fail 0\nℹ skipped 1\n");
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
                assert.match(r.stdout, new RegExp(`^box unit ${repo.head}: ${state}; tests 7, pass 6, fail 0, skipped 1`));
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
                assert.match(r.stdout, new RegExp(`^box unit ${repo.head}: succeeded; tests 3, pass 3, fail 0, skipped 0`));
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
        assert.equal(box.requests.length, 1);
        const trace = fs.readFileSync(preload.trace, "utf8");
        assert.ok(trace.includes(path.join(dir, "url")));
        assert.ok(!trace.includes(path.join(home, ".config", "test-jobs")), "the default HOME config was not read");
    } finally { await box.close(); repo.cleanup(); }
});

test("a signal while the enqueue reply is held still learns the id, stops it once and returns cancelled", async () => {
    let heldResolve;
    const enqueueHeld = new Promise((resolve) => { heldResolve = resolve; });
    const box = await fakeBox((r, res) => {
        if (r.path.endsWith("/enqueue")) heldResolve(res);
        else if (r.path.endsWith("/stop")) res.end("{}");
        else res.end(JSON.stringify({ dagRunDetails: { statusLabel: "succeeded" } }));
    });
    try {
        const ac = new AbortController();
        const pending = attempt(box, { signal: ac.signal, requestTimeoutMs: 1_000 });
        const held = await enqueueHeld;
        ac.abort();
        held.end(JSON.stringify({ dagRunId: "run-held" }));
        assert.deepEqual(await pending, { cancelled: true });
        assert.deepEqual(box.requests.map((x) => `${x.method} ${x.path}`), [
            "POST /dags/unit/enqueue",
            "POST /dag-runs/unit/run-held/stop",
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
                if (r.path.endsWith("/enqueue")) res.end(JSON.stringify({ dagRunId: "run-signal" }));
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
                    assert.equal(r.code, code, sig);
                    assert.ok(!r.stdout.includes("LAPTOP-RAN"), `${sig}: no fallback command ran`);
                    assert.deepEqual(box.requests.filter((x) => x.path.endsWith("/stop")).map((x) => `${x.method} ${x.path}`), ["POST /dag-runs/unit/run-signal/stop"]);
                    assert.ok(!box.requests.some((x) => x.path.endsWith("/log/download")), `${sig}: no log fetch after cancel`);
                    assertNoLeak(r.stdout + r.stderr, box.base, KEY);
                } finally { clearTimeout(killer); }
            } finally { await box.close(); }
        }
    } finally { repo.cleanup(); }
});
