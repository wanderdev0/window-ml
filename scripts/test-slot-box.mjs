// test-slot-box.mjs — the opt-in client that tries a named job on the test box and reports its summary line,
// falling back to the laptop queue on any box failure. Imported only by test-slot.mjs.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The named jobs the box accepts; any other name is refused locally. */
export const BOX_JOBS = ["build", "unit"];

/** The closed list of box failure reasons; output names one of these and never raw error text. */
export const BOX_REASONS = ["unreachable", "timeout", "unauthorized", "frozen", "bad reply", "unknown state"];

/** The status labels the box may return; any other shape or value reads as "unknown". */
export const BOX_STATES = ["queued", "running", "succeeded", "failed", "aborted"];

/** The result label that marks a box result as distinct from the laptop queue or GitHub CI. */
export const boxLabel = (job, sha) => `box ${job} ${sha}`;

/** A client-chosen run id: 16 crypto-random bytes as 32 lowercase hex characters, one safe path segment. */
export function boxRunId() {
    return randomBytes(16).toString("hex");
}

/** The folder holding the box address and key files; `TEST_SLOT_BOX_DIR` overrides it for tests. */
export const boxConfigDir = (env = process.env) => env.TEST_SLOT_BOX_DIR || path.join(os.homedir(), ".config", "test-jobs");

/** Where downloaded raw logs stay on this laptop; `TEST_SLOT_BOX_LOG_DIR` or the queue folder overrides it. */
export const boxLogDir = (env = process.env) => env.TEST_SLOT_BOX_LOG_DIR || path.join(env.TEST_SLOT_DIR || path.join(os.homedir(), ".cache", "window-ml", "test-queue"), "box-logs");

/** True when `url` is window-ml's GitHub remote, https or ssh; any other repository is refused. */
export function isWindowMlRemote(url) {
    if (typeof url !== "string") return false;
    return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)wanderdev0\/window-ml(?:\.git)?$/i.test(url.trim());
}

/** The normalized full 40-character sha, or null for a short, non-hex or arbitrary ref. */
export function fullSha(sha) {
    if (typeof sha !== "string") return null;
    const s = sha.trim();
    return /^[0-9a-f]{40}$/i.test(s) ? s.toLowerCase() : null;
}

/** Read the box status reply's nested state label, started/finished times and node error; odd shapes read unknown. */
export function boxStatus(reply) {
    const details = reply && typeof reply === "object" && !Array.isArray(reply) ? reply.dagRunDetails : null;
    const label = details && typeof details === "object" && !Array.isArray(details) ? details.statusLabel : undefined;
    const state = typeof label === "string" && BOX_STATES.includes(label) ? label : "unknown";
    const startedAt = typeof details?.startedAt === "string" ? details.startedAt : null;
    const finishedAt = typeof details?.finishedAt === "string" ? details.finishedAt : null;
    const error = typeof details?.nodes?.[0]?.error === "string" ? details.nodes[0].error : null;
    return { state, startedAt, finishedAt, error };
}

/** The state label alone, with any missing, unrecognized or top-level-only state read as "unknown". */
export const boxState = (reply) => boxStatus(reply).state;

function gitOut(cwd, args, encoding = "utf8", timeout = undefined) {
    try {
        return { ok: true, out: execFileSync("git", args, { cwd, encoding, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 * 1024 ** 2, ...(timeout ? { timeout } : {}) }) };
    } catch {
        return { ok: false, out: null };
    }
}

/** True when `cwd` is a git checkout with a clean tracked and untracked tree. */
export function defaultCleanTree(cwd) {
    const diff = gitOut(cwd, ["diff", "HEAD", "--binary"], "buffer");
    if (!diff.ok) return false;
    const untracked = gitOut(cwd, ["ls-files", "-o", "--exclude-standard", "-z"]);
    if (!untracked.ok) return false;
    return diff.out.length === 0 && !untracked.out.split("\0").some(Boolean);
}

/** The checked-out HEAD commit, or null when `cwd` is not a git checkout with a commit. */
export function defaultHeadSha(cwd) {
    const r = gitOut(cwd, ["rev-parse", "HEAD"]);
    return r.ok ? fullSha(r.out) : null;
}

/** The configured `origin` URL, or null; never a local branch list. */
export function defaultRemoteUrl(cwd) {
    const r = gitOut(cwd, ["config", "--get", "remote.origin.url"]);
    return r.ok ? r.out.trim() || null : null;
}

/** The pushed branch heads on the GitHub remote from `git ls-remote`, or null when it cannot be read. */
export function defaultRemoteHeads(cwd) {
    const r = gitOut(cwd, ["ls-remote", "origin", "refs/heads/*"], "utf8", 30_000);
    if (!r.ok) return null;
    const heads = [];
    for (const line of String(r.out).split(/\r?\n/)) {
        const m = /^([0-9a-f]{40})\s+refs\/heads\/\S+$/.exec(line.trim());
        if (m) heads.push(m[1].toLowerCase());
    }
    return heads.length ? heads : null;
}

/** True when git says `sha` is an ancestor of the far-end remote head `headSha`. */
export function defaultIsAncestor(cwd, sha, headSha) {
    return gitOut(cwd, ["merge-base", "--is-ancestor", sha, headSha]).ok;
}

/**
 * Why an explicit box request is refused locally, or `{ ok: true, sha }`: the job is named, the sha is full, the tree
 * is clean, the checkout's HEAD is that commit, the origin is window-ml's GitHub remote and the commit is reachable
 * from one of that remote's pushed branch heads. Every dependency is injectable so tests never touch the network or
 * the user's config.
 */
export function boxRefusal({
    job, sha, cwd = process.cwd(),
    cleanTree = defaultCleanTree,
    headSha = defaultHeadSha,
    remoteUrl = defaultRemoteUrl,
    remoteHeads = defaultRemoteHeads,
    isAncestor = defaultIsAncestor,
} = {}) {
    if (!BOX_JOBS.includes(job)) return { refused: `unknown job; use one of: ${BOX_JOBS.join(", ")}` };
    const full = fullSha(sha);
    if (!full) return { refused: "commit must be a full 40-character sha" };
    if (!cleanTree(cwd)) return { refused: "working tree is dirty or not a git checkout" };
    if (fullSha(headSha(cwd)) !== full) return { refused: "commit must equal the checked-out HEAD" };
    if (!isWindowMlRemote(remoteUrl(cwd))) return { refused: "only window-ml's GitHub remote is supported" };
    const heads = remoteHeads(cwd);
    if (!Array.isArray(heads) || !heads.length) return { refused: "cannot read pushed branch heads from the GitHub remote" };
    const valid = [...new Set(heads.filter((h) => typeof h === "string" && /^[0-9a-f]{40}$/i.test(h)).map((h) => h.toLowerCase()))];
    if (!valid.length) return { refused: "cannot read pushed branch heads from the GitHub remote" };
    const reachable = valid.some((head) => head === full || isAncestor(cwd, full, head) === true);
    if (!reachable) return { refused: "commit is not reachable from a pushed branch of window-ml on GitHub" };
    return { ok: true, sha: full };
}

/** The configured box base URL and key, or a fixed `unreachable` reason; never includes a path, address or key in errors. */
export function readBoxConfig(dir) {
    try {
        const rawUrl = fs.readFileSync(path.join(dir, "url"), "utf8").trim();
        const key = fs.readFileSync(path.join(dir, "laptop_key"), "utf8").trim();
        if (!rawUrl || !key) return { ok: false, reason: "unreachable" };
        const u = new URL(rawUrl);
        if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "unreachable" };
        if (u.username || u.password || u.search || u.hash) return { ok: false, reason: "unreachable" };
        const base = u.href.replace(/\/+$/, "");
        return { ok: true, base, origin: u.origin, key };
    } catch {
        return { ok: false, reason: "unreachable" };
    }
}

function parseJsonObject(text) {
    try {
        const value = JSON.parse(text);
        return value && typeof value === "object" && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}

/** One box API request with a timeout and manual redirects; failures collapse to a fixed reason and never carry error text. */
async function boxRequest({ base, origin, key, method, pathName, body = null, requestTimeoutMs, fetchImpl, signal = null }) {
    let url;
    try {
        url = new URL(`${base}${pathName}`);
    } catch {
        return { ok: false, reason: "bad reply" };
    }
    if (url.origin !== origin) return { ok: false, reason: "bad reply" };
    if (signal?.aborted) return { ok: false, cancelled: true };
    const headers = { Authorization: `Bearer ${key}` };
    if (body !== null) headers["Content-Type"] = "application/json";
    const ctrl = new AbortController();
    let timedOut = false;
    let externalAbort = false;
    const onAbort = () => { externalAbort = true; ctrl.abort(); };
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, requestTimeoutMs);
    let res, text;
    try {
        res = await fetchImpl(url.href, {
            method,
            headers,
            body: body === null ? undefined : JSON.stringify(body),
            redirect: "manual",
            signal: ctrl.signal,
        });
        text = await res.text();
    } catch {
        if (externalAbort || signal?.aborted) return { ok: false, cancelled: true };
        return { ok: false, reason: timedOut || ctrl.signal.aborted ? "timeout" : "unreachable" };
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
    }
    if (res.status === 401) return { ok: false, reason: "unauthorized", status: 401 };
    if (res.status !== 200) return { ok: false, reason: "bad reply", status: res.status };
    return { ok: true, text };
}

/** Wait up to `ms`, returning early when `signal` aborts; `sleep` stays injectable for counted-wait tests. */
function waitForPoll(sleep, ms, signal) {
    if (!signal) return sleep(ms);
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", finish);
            resolve();
        };
        signal.addEventListener("abort", finish, { once: true });
        Promise.resolve().then(() => sleep(ms)).then(finish, finish);
    });
}

/** Whether a returned run id is a safe single path segment for the run URL. */
export function validRunId(id) {
    return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id);
}

function writeRawLog(dir, job, sha, text) {
    fs.mkdirSync(dir, { recursive: true });
    const part = `${Date.now()}-${randomBytes(4).toString("hex")}`;
    const file = path.join(dir, `${job}-${sha.slice(0, 12)}-${part}.log`);
    fs.writeFileSync(file, text, { mode: 0o600 });
    return file;
}

/** Counts from a node:test log's summary lines; only digits leave this function, never raw log text. */
export function parseUnitCounts(logText) {
    const counts = {};
    for (const line of String(logText ?? "").split(/\r?\n/)) {
        const m = /^\s*(?:ℹ|#)\s*(tests|pass|fail|skipped)\s+(\d+)\s*$/.exec(line);
        if (m) counts[m[1]] = Number(m[2]);
    }
    return counts;
}

/** Whether a failed job's raw log carries the box runner's time-cap markers; no structured cap field is known. */
export function capTimedOut(logText) {
    const text = String(logText ?? "");
    return text.includes("exit status 124") && text.includes("out of time");
}

/** The one safe output line for a box result: job, sha, state and, for unit, the four summary counts. */
export function formatBoxSummary({ job, sha, state, logText = null }) {
    const label = boxLabel(job, sha);
    if (job === "unit") {
        const c = parseUnitCounts(logText);
        if (["tests", "pass", "fail", "skipped"].every((k) => Number.isInteger(c[k]))) {
            return `${label}: ${state}; tests ${c.tests}, pass ${c.pass}, fail ${c.fail}, skipped ${c.skipped}`;
        }
        return `${label}: ${state}; test counts not found in log`;
    }
    return `${label}: ${state}`;
}

/** The fallback notice; the reason is always one from {@link BOX_REASONS}, never server or transport text. */
export const boxFailureLine = (reason) => `test-slot: box job unavailable (${BOX_REASONS.includes(reason) ? reason : "bad reply"}); falling back to the laptop queue`;

/**
 * Try a named box job for a full, clean, pushed window-ml commit at the checked-out HEAD. Returns `{ ok: true, state,
 * exit, summary, rawLogPath }`, or `{ refused }` (a local input refusal, before any request), or `{ cancelled: true }`
 * (the caller's abort signal fired while a run was known and was stopped, or before one existed), or `{ ok: false,
 * fallback: true, reason }` (the box could not deliver a result; the caller runs the laptop queue exactly as today).
 * The raw log is written only to `logDir`; only the safe summary line is returned. Waits are counted polls, not a
 * wall-clock deadline; a job left queued/running at the poll limit is stopped by its own id before falling back.
 */
export async function attemptBoxJob({
    job, sha, cwd = process.cwd(), configDir = boxConfigDir(), logDir = boxLogDir(),
    pollMs = 15_000, maxPolls = 120, requestTimeoutMs = 15_000,
    fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), signal = null,
    cleanTree, headSha, remoteUrl, remoteHeads, isAncestor, makeRunId = boxRunId,
} = {}) {
    const check = boxRefusal({ job, sha, cwd, cleanTree, headSha, remoteUrl, remoteHeads, isAncestor });
    if (check.refused) return { refused: check.refused };
    if (signal?.aborted) return { cancelled: true };
    const full = check.sha;
    const cfg = readBoxConfig(configDir);
    if (!cfg.ok) return { ok: false, fallback: true, reason: cfg.reason };
    if (signal?.aborted) return { cancelled: true };
    const limit = Math.max(1, Number.isFinite(maxPolls) ? Math.floor(maxPolls) : 1);
    const req = (method, pathName, body = null, opts = {}) => boxRequest({
        base: cfg.base, origin: cfg.origin, key: cfg.key, method, pathName, body, requestTimeoutMs, fetchImpl,
        signal: opts.signal ?? null,
    });
    const encJob = encodeURIComponent(job);
    const ownId = makeRunId();
    const encOwn = encodeURIComponent(ownId);
    const ownPath = `/dag-runs/${encJob}/${encOwn}`;
    const enq = await req("POST", `/dags/${encJob}/enqueue`, { dagRunId: ownId, params: JSON.stringify({ commit: full }) });
    const stopOwn = async () => { await req("POST", `${ownPath}/stop`); };
    const resolvedFailedReply = async (reason) => {
        if (signal?.aborted) return { cancelled: true };
        const st = await req("GET", ownPath, null, { signal });
        if (st.cancelled || signal?.aborted) return { cancelled: true };
        if (st.ok) {
            const json = parseJsonObject(st.text);
            if (json && boxStatus(json).state !== "unknown") {
                try { await stopOwn(); } catch { /* best effort; the fixed reason is what the caller sees */ }
            }
            return { ok: false, fallback: true, reason };
        }
        if (st.status === 404) return { ok: false, fallback: true, reason };
        return { ok: false, fallback: true, reason };
    };
    if (!enq.ok) {
        if (signal?.aborted) return { cancelled: true };
        return resolvedFailedReply(enq.reason);
    }
    const enqJson = parseJsonObject(enq.text);
    if (!enqJson) {
        if (signal?.aborted) return { cancelled: true };
        return resolvedFailedReply("bad reply");
    }
    const rawId = [enqJson.dagRunId, enqJson.run_id, enqJson.dag_run_id, enqJson.id]
        .find((v) => (typeof v === "string" && v.trim()) || (typeof v === "number" && Number.isFinite(v)));
    if (rawId === undefined) {
        if (signal?.aborted) return { cancelled: true };
        return resolvedFailedReply("bad reply");
    }
    const returnedId = String(rawId).trim();
    if (!validRunId(returnedId) || returnedId !== ownId) {
        return signal?.aborted ? { cancelled: true } : { ok: false, fallback: true, reason: "bad reply" };
    }
    const runPath = ownPath;
    const abandon = async (reason) => {
        try { await stopOwn(); } catch { /* best effort; the fixed reason is what the caller sees */ }
        return { ok: false, fallback: true, reason };
    };
    const cancelled = async () => {
        try { await stopOwn(); } catch { /* best effort; the caller only needs a nonzero exit */ }
        return { cancelled: true };
    };
    if (signal?.aborted) return cancelled();
    let state = "unknown";
    for (let polls = 1; ; polls++) {
        if (signal?.aborted) return cancelled();
        const st = await req("GET", runPath, null, { signal });
        if (st.cancelled || signal?.aborted) return cancelled();
        if (!st.ok) {
            if (st.reason === "timeout" || st.reason === "unreachable") {
                if (polls >= limit) return abandon(st.reason);
                await waitForPoll(sleep, pollMs, signal);
                if (signal?.aborted) return cancelled();
                continue;
            }
            return abandon(st.reason);
        }
        const json = parseJsonObject(st.text);
        if (!json) return abandon("bad reply");
        state = boxStatus(json).state;
        if (state === "unknown") return abandon("unknown state");
        if (state === "succeeded" || state === "failed" || state === "aborted") break;
        if (polls >= limit) return abandon("frozen");
        await waitForPoll(sleep, pollMs, signal);
        if (signal?.aborted) return cancelled();
    }
    if (signal?.aborted) return cancelled();
    const logRes = await req("GET", `${runPath}/steps/${encJob}/log/download`, null, { signal });
    if (logRes.cancelled || signal?.aborted) return cancelled();
    if (!logRes.ok) return { ok: false, fallback: true, reason: logRes.reason };
    let rawLogPath;
    try {
        rawLogPath = writeRawLog(logDir, job, full, logRes.text);
    } catch {
        return { ok: false, fallback: true, reason: "bad reply" };
    }
    if (state === "failed" && capTimedOut(logRes.text)) {
        return { ok: false, fallback: true, reason: "timeout" };
    }
    if (job === "unit" && state === "failed") {
        const counts = parseUnitCounts(logRes.text);
        if (!["tests", "pass", "fail", "skipped"].every((k) => Number.isInteger(counts[k]))) {
            return { ok: false, fallback: true, reason: "bad reply" };
        }
    }
    const summary = formatBoxSummary({ job, sha: full, state, logText: logRes.text });
    return { ok: true, state, exit: state === "succeeded" ? 0 : 1, summary, rawLogPath, label: boxLabel(job, full) };
}
