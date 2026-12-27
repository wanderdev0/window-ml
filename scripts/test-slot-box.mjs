// test-slot-box.mjs — the opt-in client that tries a named job on the test box and reports its summary line,
// falling back to the laptop queue on any box failure. Imported only by test-slot.mjs.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The named jobs the box accepts; any other name is refused locally. */
export const BOX_JOBS = ["build", "unit", "e2e", "part"];

/** The browser suite's shards as `--shard` and the box take them; the box reads each shard's files from the commit. */
export const BOX_SHARDS = ["1", "2", "3", "4"];

/** A box job's name in every printed line: the job, and for the browser suite its shard. */
export const boxJobName = (job, shard = null) => (shard == null ? job : `${job} ${shard}/${BOX_SHARDS.length}`);

/** The most spec files, title-pattern characters and repeats one run of named browser specs may ask for; the box has the same limits. */
export const SPECS_MAX = 40, GREP_MAX = 500, REPEAT_MAX = 10;

/** The named browser specs of a run as the box takes them, or why they are refused: files under tests/e2e/ that are in this checkout,
 *  each with an optional `:line`, a title pattern (`grep`) and a repeat count. A bare file name is looked for in tests/e2e/. */
export function browserSpecs(names, { grep = null, repeat = null, cwd = process.cwd(), exists = (f) => fs.existsSync(path.join(cwd, f)) } = {}) {
    if (!names.length) return { refused: "name one or more specs after --" };
    if (names.length > SPECS_MAX) return { refused: `at most ${SPECS_MAX} specs per run` };
    const specs = [];
    for (const name of names) {
        const full = name.startsWith("tests/e2e/") ? name : `tests/e2e/${name}`;
        const m = /^(tests\/e2e\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_][A-Za-z0-9._-]*\.spec\.mjs)(?::[1-9]\d{0,5})?$/.exec(full);
        if (!m) return { refused: `not a spec file under tests/e2e/: ${JSON.stringify(name)}` };
        if (!exists(m[1])) return { refused: `no such spec in this checkout: ${m[1]}` };
        specs.push(full);
    }
    if (grep != null && (!grep || grep.length > GREP_MAX || /[\p{Cc}\u2028\u2029]/u.test(grep))) return { refused: `-g takes one line of 1 to ${GREP_MAX} characters` };
    if (repeat != null && !(/^[1-9]\d?$/.test(repeat) && Number(repeat) <= REPEAT_MAX)) return { refused: `--repeat-each takes a whole number from 1 to ${REPEAT_MAX}` };
    return { specs: { files: specs.join(" "), ...(grep == null ? {} : { grep: Buffer.from(grep, "utf8").toString("base64") }), ...(repeat == null ? {} : { repeat }) } };
}

/** The reason of a run that was still going when this script's own wait ended. */
const STILL_RUNNING = "still running at this script's limit";
/** The closed list of box failure reasons; output names one of these and never raw error text. */
export const BOX_REASONS = ["unreachable", "timeout", "unauthorized", "frozen", "bad reply", "unknown state", STILL_RUNNING];

/** Why a job that never falls back to the laptop (a browser shard, a part of the unit suite) gave no result, beside BOX_REASONS. */
export const NO_RESULT_REASONS = ["busy", "refused by the box", "stopped on the box", "no test counts", "the change was refused by the box", "the box did not say it applied the change",
    "the commit needs another Playwright", "the box did not say it ran only the named specs", "no test matched", "every test was skipped there"];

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

/** The fixed folder automatic routing reads: the switch, address and key; no environment variable moves it. */
export const autoRouteConfigDir = () => path.join(os.homedir(), ".config", "test-jobs");

/** The one switch that turns automatic box routing on: a file in the fixed config folder set by a person. */
export const AUTO_ROUTE_SWITCH = "auto_route";

/** The second switch, beside the first: with both set, a waiting run of named test files or genres may go too. */
export const AUTO_PARTS_SWITCH = "auto_route_parts";

/** True only when the fixed config folder holds the switch file; disabled by default. */
export function autoRouteEnabled(dir = autoRouteConfigDir()) {
    try { return fs.statSync(path.join(dir, AUTO_ROUTE_SWITCH)).isFile(); } catch { return false; }
}
/** True only when both switches are set. */
export function autoPartsEnabled(dir = autoRouteConfigDir()) {
    try { return autoRouteEnabled(dir) && fs.statSync(path.join(dir, AUTO_PARTS_SWITCH)).isFile(); } catch { return false; }
}

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SELF_PATH = fileURLToPath(import.meta.url);

/** The committed expected box unit skip list: box-only titles plus titles shared with the laptop. */
export const DEFAULT_EXPECTED_SKIPS_FILE = path.join(path.dirname(SELF_PATH), "test-slot-box-skips.json");

/** Load the committed expected skip list as one flat title list; a missing or malformed file is `{ ok: false }`. */
export function loadExpectedSkipTitles(file = DEFAULT_EXPECTED_SKIPS_FILE) {
    try {
        const raw = JSON.parse(fs.readFileSync(file, "utf8"));
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false };
        if (!Array.isArray(raw.boxOnly) || !Array.isArray(raw.shared)) return { ok: false };
        const all = [...raw.boxOnly, ...raw.shared];
        if (!all.every((t) => typeof t === "string" && t.trim())) return { ok: false };
        return { ok: true, titles: all.map((t) => t.trim()) };
    } catch {
        return { ok: false };
    }
}

/** The node:test skipped test titles from a raw log, timing and reason stripped, in order. */
export function parseSkippedTitles(logText) {
    const titles = [];
    for (const line of String(logText ?? "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)) {
        const m = /^\s*﹣\s+(.+?)\s*$/.exec(line);
        if (!m) continue;
        titles.push(m[1].replace(/\s+\(\d+(?:\.\d+)?ms\)(?:\s+#.*)?$/, "").trim());
    }
    return titles;
}

/** Whether two title lists are the same multiset. */
export function sameSkipTitles(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const count = (list) => {
        const m = new Map();
        for (const t of list) m.set(t, (m.get(t) ?? 0) + 1);
        return m;
    };
    const ca = count(a), cb = count(b);
    if (ca.size !== cb.size) return false;
    for (const [t, n] of ca) if (cb.get(t) !== n) return false;
    return true;
}

/** The box runner's Chromium availability line after `npm ci`: available, missing, absent when neither was logged, or ambiguous when the line appears more than once. */
export function boxChromiumStatus(logText) {
    let status = "absent";
    for (const line of String(logText ?? "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)) {
        const t = line.trim();
        const seen = /^chromium: available(?:\s|,|$)/.test(t) ? "available"
            : /^chromium: MISSING(?:\s|,|$)/.test(t) ? "missing" : null;
        if (!seen) continue;
        if (status !== "absent") return "ambiguous";
        status = seen;
    }
    return status;
}

/** Whether a unit log satisfies the full box contract: four counts, skipped lines equal the count and expected multiset, Chromium available, and fail count matching the state. */
export function unitContractOk(logText, { state, expectedTitles }) {
    if (state !== "succeeded" && state !== "failed") return false;
    const counts = parseUnitCounts(logText);
    if (!["tests", "pass", "fail", "skipped"].every((k) => Number.isInteger(counts[k]))) return false;
    const skipped = parseSkippedTitles(logText);
    if (skipped.length !== counts.skipped) return false;
    if (!sameSkipTitles(skipped, expectedTitles)) return false;
    if (boxChromiumStatus(logText) !== "available") return false;
    if (state === "succeeded" && counts.fail !== 0) return false;
    if (state === "failed" && !(counts.fail > 0)) return false;
    return true;
}

/** Only the full CI unit command may auto-route to a box job; a build stays on the laptop (a box build leaves no
 *  built dist/ here) and only an explicit `--box build` may ask the box for it. Anything else stays on the laptop. */
export function boxJobFor({ cmd, cwd = REPO, kind = "unit" } = {}) {
    if (!Array.isArray(cmd) || !cmd.length || typeof cmd[0] !== "string") return null;
    if (kind !== "unit") return null;
    const bin = cmd[0];
    const args = cmd.slice(1).map(String);
    const isNpm = /(^|[\\/])npm(\.cmd)?$/.test(bin);
    const isNode = bin === process.execPath || /(^|[\\/])node(js)?(\.exe)?$/.test(bin);
    const fullArgs = (a) => {
        for (let i = 0; i < a.length; i++) {
            const x = a[i];
            if (x === "--") continue;
            if (x === "--jobs") {
                if (!/^[1-9]\d*$/.test(a[++i] ?? "")) return false;
                continue;
            }
            if (/^--jobs=[1-9]\d*$/.test(x)) continue;
            return false;
        }
        return true;
    };
    const atRepo = path.resolve(cwd) === REPO;
    if (isNpm && atRepo) {
        let rest = null;
        if (args[0] === "test") rest = args.slice(1);
        else if (args[0] === "run" && args[1] === "test") rest = args.slice(2);
        if (rest) {
            if (!rest.length || rest[0] === "--") return fullArgs(rest[0] === "--" ? rest.slice(1) : []) ? "unit" : null;
            return null;
        }
    }
    if (isNode && atRepo && args.length) {
        const first = path.resolve(cwd, args[0]);
        if (first === path.join(REPO, "scripts", "test.mjs")) return fullArgs(args.slice(1)) ? "unit" : null;
    }
    return null;
}

/** Where downloaded raw logs stay on this laptop; `TEST_SLOT_BOX_LOG_DIR` or the queue folder overrides it. */
export const boxLogDir = (env = process.env) => env.TEST_SLOT_BOX_LOG_DIR || path.join(env.TEST_SLOT_DIR || path.join(os.homedir(), ".cache", "window-ml", "test-queue"), "box-logs");

/**
 * What a `part` job runs: test files or genres of scripts/test-genres.mjs, by name, never both and never a flag. Returns
 * `{ only }`, the names as the box takes them, or `{ refused }`.
 * @param {string[]} names what follows `--`
 * @param {{ ALL: string[], GENRES: object }} table the file list and the genres
 */
export function partOnly(names, { ALL, GENRES }) {
    if (!Array.isArray(names) || !names.length) return { refused: "part needs test files or genres after --" };
    const files = [], genres = [];
    for (const name of new Set(names.map(String))) {
        const file = name.replace(/^tests\//, "");
        if (file === "live.test.js" || name === "live") return { refused: "the live tests need a real backend and never run on the box" };
        if (Object.hasOwn(GENRES, name)) genres.push(name);
        else if (ALL.includes(file)) files.push(`tests/${file}`);
        else return { refused: `not a test file or genre of scripts/test-genres.mjs: ${JSON.stringify(name.slice(0, 120))}` };
    }
    if (files.length && genres.length) return { refused: "part takes test files or genres, not both" };
    return { only: [...new Set([...files, ...genres])].join(" ") };
}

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
 * Why an explicit box request is refused locally, or `{ ok: true, sha }`: the job is named, `e2e` and no other job
 * names a shard or specs, the sha is full, the tree
 * is clean, the checkout's HEAD is that commit, the origin is window-ml's GitHub remote and the commit is reachable
 * from one of that remote's pushed branch heads (`unpushed` marks a refusal for that last reason). With `change` (a part or named specs and the uncommitted change) the tree may be dirty
 * and the commit may be an ancestor of HEAD, since everything after it goes as the diff. Every dependency is injectable so tests never touch the network or
 * the user's config.
 */
export function boxRefusal({
    job, sha, shard = null, specs = false, change = false, cwd = process.cwd(),
    cleanTree = defaultCleanTree,
    headSha = defaultHeadSha,
    remoteUrl = defaultRemoteUrl,
    remoteHeads = defaultRemoteHeads,
    isAncestor = defaultIsAncestor,
} = {}) {
    if (!BOX_JOBS.includes(job)) return { refused: `unknown job; use one of: ${BOX_JOBS.join(", ")}` };
    if (specs && (job !== "e2e" || shard != null)) return { refused: "named specs are for --box e2e, without --shard" };
    if (job === "e2e" && !specs && !BOX_SHARDS.includes(shard)) return { refused: `e2e needs --shard, one of: ${BOX_SHARDS.join(", ")}` };
    if (job !== "e2e" && shard != null) return { refused: "--shard is for --box e2e only" };
    const full = fullSha(sha);
    if (!full) return { refused: "commit must be a full 40-character sha" };
    if (change && job !== "part" && !specs) return { refused: "--with-changes is for --box part and for named specs only" };
    if (!change && !cleanTree(cwd)) return { refused: "working tree is dirty or not a git checkout" };
    const head = fullSha(headSha(cwd));
    if (!change && head !== full) return { refused: "commit must equal the checked-out HEAD" };
    if (change && (!head || (head !== full && isAncestor(cwd, full, head) !== true))) return { refused: "commit must be the checked-out HEAD or an ancestor of it" };
    if (!isWindowMlRemote(remoteUrl(cwd))) return { refused: "only window-ml's GitHub remote is supported" };
    const heads = remoteHeads(cwd);
    if (!Array.isArray(heads) || !heads.length) return { refused: "cannot read pushed branch heads from the GitHub remote", unpushed: true };
    const valid = [...new Set(heads.filter((h) => typeof h === "string" && /^[0-9a-f]{40}$/i.test(h)).map((h) => h.toLowerCase()))];
    if (!valid.length) return { refused: "cannot read pushed branch heads from the GitHub remote", unpushed: true };
    const reachable = valid.some((head) => head === full || isAncestor(cwd, full, head) === true);
    if (!reachable) return { refused: "commit is not reachable from a pushed branch of window-ml on GitHub", unpushed: true };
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
async function boxRequest({ base, origin, key, method, pathName, body = null, requestTimeoutMs, fetchImpl, signal = null, binary = false }) {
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
        text = binary ? Buffer.from(await res.arrayBuffer()) : await res.text();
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

/** The one queue whose slot governs an automatic full unit run. */
const UNIT_QUEUE = "tests";
/** The box queues of the browser shards and of the parts of the unit suite. */
const SHARD_QUEUES = ["browser1", "browser2", "browser3", "browser4"], PART_QUEUE = "part";

/** A queue reply's slot counts when all three fields are non-negative integers, else null. */
function parseQueueCounts(reply) {
    if (!reply || typeof reply !== "object" || Array.isArray(reply)) return null;
    const { queuedCount, runningCount, maxConcurrency } = reply;
    if (![queuedCount, runningCount, maxConcurrency].every((v) => Number.isInteger(v) && v >= 0)) return null;
    return { queuedCount, runningCount, maxConcurrency };
}

/** Whether a slot count snapshot means a run can start at once: no waiting runs and a free slot. */
const queueSlotFree = ({ queuedCount, runningCount, maxConcurrency }) =>
    queuedCount === 0 && runningCount < maxConcurrency;

/**
 * Read a box queue (`tests` unless named) before sending a run that must not wait there. A snapshot with both a free running slot and queued
 * runs may be a newly enqueued run still counted as queued for about a second, so it is read once more after
 * `recheckMs`; anything else is decided by the first snapshot. The whole check is bounded by `requestTimeoutMs`;
 * failures return a fixed reason from BOX_REASONS and never carry server text.
 */
export async function boxQueueSlot({ queue = UNIT_QUEUE, base, origin, key, requestTimeoutMs, fetchImpl, sleep, signal, recheckMs = 2_500, now = Date.now }) {
    const budget = Math.max(1, Number.isFinite(requestTimeoutMs) ? requestTimeoutMs : 15_000);
    const deadline = now() + budget;
    const read = async () => {
        const left = deadline - now();
        if (left <= 0) return { ok: false, reason: "timeout" };
        const res = await boxRequest({
            base, origin, key, method: "GET", pathName: `/queues/${encodeURIComponent(queue)}`, requestTimeoutMs: left, fetchImpl, signal,
        });
        if (!res.ok) return res;
        const counts = parseQueueCounts(parseJsonObject(res.text));
        if (!counts) return { ok: false, reason: "bad reply" };
        return { ok: true, free: queueSlotFree(counts), pending: counts.queuedCount > 0 && counts.runningCount < counts.maxConcurrency };
    };
    const first = await read();
    if (!first.ok || first.cancelled) return first;
    if (!first.pending) return { ok: true, free: first.free };
    const left = deadline - now();
    if (left <= 0) return { ok: false, reason: "timeout" };
    await waitForPoll(sleep, Math.min(recheckMs, left), signal);
    if (signal?.aborted) return { cancelled: true };
    if (now() >= deadline) return { ok: false, reason: "timeout" };
    const second = await read();
    if (!second.ok || second.cancelled) return second;
    return { ok: true, free: second.free };
}

/** The box's queue as a waiting run reads it: `{ free, running, queued, slots }`, or null when the box is not set up, does
 *  not answer in time or answers something else. One read, nothing enqueued, no reason or server text returned. */
export async function readBoxQueue({ queue = UNIT_QUEUE, configDir = boxConfigDir(), requestTimeoutMs = 15_000, fetchImpl = globalThis.fetch, signal = null } = {}) {
    const cfg = readBoxConfig(configDir);
    if (!cfg.ok) return null;
    const res = await boxRequest({ base: cfg.base, origin: cfg.origin, key: cfg.key, method: "GET", pathName: `/queues/${encodeURIComponent(queue)}`, requestTimeoutMs, fetchImpl, signal });
    const counts = res.ok ? parseQueueCounts(parseJsonObject(res.text)) : null;
    return counts && { free: queueSlotFree(counts), running: counts.runningCount, queued: counts.queuedCount, slots: counts.maxConcurrency };
}

/** Whether a returned run id is a safe single path segment for the run URL. */
export function validRunId(id) {
    return typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id);
}

/** Save a raw box log readable by its owner only, and return its path. */
export function writeRawLog(dir, job, sha, text) {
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
        const m = /^\s*(?:ℹ|#)\s*(tests|pass|fail|cancelled|skipped)\s+(\d+)\s*$/.exec(line);
        if (m) counts[m[1]] = Number(m[2]);
    }
    return counts;
}

/** The titles of the failed tests in a node:test log, for the person who waits: at most 20, each cut to 200 characters,
 *  with nothing a terminal would act on. */
export function failedTitles(logText) {
    const titles = [];
    for (const line of String(logText ?? "").split(/\r?\n/)) {
        const m = /^\s*✖ (.+?)(?: \([\d.]+ms\))?\s*$/.exec(line);
        if (m && m[1] !== "failing tests:") titles.push(m[1].replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 200));
    }
    return [...new Set(titles)].slice(0, 20);
}

/** The four node:test summary counts when the log has them all, else null. Readable counts mean the test run
 *  finished and printed its result, so marker-like text in the log is a test message, not a stop. */
function readableUnitCounts(logText) {
    const c = parseUnitCounts(logText);
    return ["tests", "pass", "fail", "skipped"].every((k) => Number.isInteger(c[k])) ? c : null;
}

/** Whether a failed job's raw log carries the box's time-stop line; the cap figure in it may change. */
export function boxTimeStopped(logText) {
    return String(logText ?? "").includes("stopped: out of time");
}

/** Whether a failed job's raw log carries time-stop evidence: the box's stop line, or the pair `exit status 124`
 *  with `out of time`. Bare `out of time` (a test message saying it ran out of time) or bare `exit status 124` is
 *  not a stop; the run stays a normal failed result with its counts. */
export function capTimedOut(logText) {
    const text = String(logText ?? "");
    return boxTimeStopped(text) || (text.includes("exit status 124") && text.includes("out of time"));
}

/** Whether a failed job's raw log carries the box's memory-stop line; the cap figure in it may change. */
export function boxMemoryStopped(logText) {
    return String(logText ?? "").includes("stopped: out of memory");
}

/** The job's exit code from a status reply: the number that starts the step's error text (`exit status 80`), else null.
 *  The box has no field for it. The rest of that text is the end of the job's stderr, so only its start is read. */
export function boxReplyExitCode(reply) {
    const m = /^exit status (\d+)(?=\s|$)/.exec(boxStatus(reply).error ?? "");
    return m ? Number(m[1]) : null;
}

/** The box's exit code from a status reply when it carries one, else from the raw log's `exit status N` /
 *  `exit code N` marker, else null. */
export function boxExitCode(reply, logText = null) {
    const structured = boxReplyExitCode(reply);
    if (structured != null) return structured;
    let last = null;
    for (const m of String(logText ?? "").matchAll(/\bexit(?:ed with)?\s+(?:status|code)\s+(\d+)\b/gi)) last = Number(m[1]);
    return last;
}

/** The one fixed line for a job the box stopped for memory: named a memory stop and not a test result. */
export const boxMemoryStopLine = (job, sha) => `${boxLabel(job, sha)}: failed; stopped: out of memory on the box, not a test result`;

/** The one fixed line for a job the box stopped out of time: named a time stop and not a test result. */
export const boxTimeStopLine = (job, sha) => `${boxLabel(job, sha)}: failed; stopped: out of time on the box, not a test result`;
/** The clause added after counts a box job printed before the box stopped it for memory. */
export const boxMemoryStopClause = "stopped: out of memory on the box after the counts";
/** The clause added after counts a box job printed before the box stopped it out of time. */
export const boxTimeStopClause = "stopped: out of time on the box after the counts";

/** Counts from the end of a Playwright list report; null when it holds none. Only digits leave this function. */
export function parseBrowserCounts(logText) {
    const counts = { passed: 0, failed: 0, flaky: 0, skipped: 0, "did not run": 0 };
    let seen = false;
    for (const line of String(logText ?? "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)) {
        const m = /^\s*(\d+) (passed|failed|flaky|skipped|did not run)(?: \([\d.]+(?:ms|s|m|h)\))?\s*$/.exec(line);
        if (m) { counts[m[2]] = Number(m[1]); seen = true; }
    }
    return seen ? counts : null;
}

/** The failed tests of a Playwright list report, as its numbered headings name them: at most 20, each cut to 200 characters. */
export function failedBrowserTitles(logText) {
    const titles = [];
    for (const line of String(logText ?? "").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)) {
        const m = /^\s*\d+\) (.*›.*?)[\s─]*$/.exec(line);
        if (m) titles.push(m[1].replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 200));
    }
    return [...new Set(titles)].slice(0, 20);
}

/** How many pictures the box says it kept of a browser run, 0 when it says nothing. */
export function keptPictures(logText) {
    const m = /^kept pictures\.tgz \((\d+) pictures?, \d+ bytes\)\s*$/m.exec(String(logText ?? ""));
    return m ? Number(m[1]) : 0;
}

/** Whether a browser shard fits: the box runs one at a time, so not while any shard queue has a run in it. Named specs have a queue of
 *  their own and are not asked. A queue that does not answer is not a no; the job itself reports that. */
export async function browserShardFits({ configDir = boxConfigDir(), read = readBoxQueue } = {}) {
    const queues = await Promise.all(SHARD_QUEUES.map((queue) => read({ queue, configDir })));
    return queues.every((q) => !q || q.running + q.queued === 0);
}

/** The one safe output line for a box result: job, sha, state and, for unit, part and e2e, the summary counts. */
export function formatBoxSummary({ job, sha, state, logText = null, shard = null }) {
    const label = boxLabel(boxJobName(job, shard), sha);
    if (job === "e2e") {
        const c = parseBrowserCounts(logText);
        return `${label}: ${state}; ${c ? Object.entries(c).map(([k, n]) => `${k} ${n}`).join(", ") : "test counts not found in log"}`;
    }
    if (job === "unit" || job === "part") {
        const c = parseUnitCounts(logText);
        if (["tests", "pass", "fail", "skipped"].every((k) => Number.isInteger(c[k]))) {
            return `${label}: ${state}; tests ${c.tests}, pass ${c.pass}, fail ${c.fail},${c.cancelled ? ` cancelled ${c.cancelled},` : ""} skipped ${c.skipped}`;
        }
        return `${label}: ${state}; test counts not found in log`;
    }
    return `${label}: ${state}`;
}

/** The notice when a browser shard or a part got no result from the box; the laptop never runs it instead. */
export const boxNoResultLine = (reason) => `test-slot: box job unavailable (${[...BOX_REASONS, ...NO_RESULT_REASONS].includes(reason) ? reason : "bad reply"}); no result, and nothing runs on the laptop instead`;

/** Whether a named box job that gave no result ends there, with no run on the laptop: a browser run and a part always, any job that was still running at the limit. */
export const endsWithoutLaptop = (job, boxed) => job === "e2e" || job === "part" || boxed.fallback === false;

/** The fallback notice; the reason is always one from {@link BOX_REASONS}, never server or transport text. */
export const boxFailureLine = (reason) => `test-slot: box job unavailable (${BOX_REASONS.includes(reason) ? reason : "bad reply"}); falling back to the laptop queue`;

/**
 * Run one named box job to its end: enqueue it under an id chosen here, poll that run, and download its log. Returns
 * `{ ok: true, state, reply, logText, abandon }`, `{ cancelled: true }`, or `{ ok: false, fallback, reason }` with
 * a fixed reason, `fallback` false only for a run still going at the poll limit (`enqueueStatus` too when the enqueue itself was answered with an error). Only this run's own id is
 * ever stopped. The log text is the caller's to save; it is never printed here.
 */
export async function runBoxJob({
    cfg, job, params, pollMs = 15_000, maxPolls = 120, maxQueuedPolls = 4, maxTransportFailures = 3, requestTimeoutMs = 15_000,
    fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), signal = null, makeRunId = boxRunId,
}) {
    const limit = Math.max(1, Number.isFinite(maxPolls) ? Math.floor(maxPolls) : 1);
    const queuedLimit = Math.max(1, Math.min(limit, Number.isFinite(maxQueuedPolls) ? Math.floor(maxQueuedPolls) : 1));
    const failureLimit = Math.max(1, Math.min(limit, Number.isFinite(maxTransportFailures) ? Math.floor(maxTransportFailures) : 1));
    const req = (method, pathName, body = null, opts = {}) => boxRequest({
        base: cfg.base, origin: cfg.origin, key: cfg.key, method, pathName, body, requestTimeoutMs, fetchImpl,
        signal: opts.signal ?? null,
    });
    const encJob = encodeURIComponent(job);
    const ownId = makeRunId();
    const encOwn = encodeURIComponent(ownId);
    const ownPath = `/dag-runs/${encJob}/${encOwn}`;
    const enq = await req("POST", `/dags/${encJob}/enqueue`, { dagRunId: ownId, params: JSON.stringify(params) });
    const stopOwn = async () => { await req("POST", `${ownPath}/stop`); };
    const cancelled = async () => {
        try { await stopOwn(); } catch { /* best effort; the caller only needs a nonzero exit */ }
        return { cancelled: true };
    };
    const resolvedFailedReply = async (reason) => {
        if (signal?.aborted) return cancelled();
        const st = await req("GET", ownPath, null, { signal });
        if (st.cancelled || signal?.aborted) return cancelled();
        if (st.ok) {
            try { await stopOwn(); } catch { /* best effort; the fixed reason is what the caller sees */ }
        }
        return { ok: false, fallback: true, reason };
    };
    if (!enq.ok) {
        if (signal?.aborted) return cancelled();
        const failed = await resolvedFailedReply(enq.reason);
        return failed.cancelled ? failed : { ...failed, enqueueStatus: enq.status ?? null };
    }
    const enqJson = parseJsonObject(enq.text);
    if (!enqJson) {
        if (signal?.aborted) return cancelled();
        return resolvedFailedReply("bad reply");
    }
    const rawId = [enqJson.dagRunId, enqJson.run_id, enqJson.dag_run_id, enqJson.id]
        .find((v) => (typeof v === "string" && v.trim()) || (typeof v === "number" && Number.isFinite(v)));
    if (rawId === undefined) {
        if (signal?.aborted) return cancelled();
        return resolvedFailedReply("bad reply");
    }
    const returnedId = String(rawId).trim();
    if (!validRunId(returnedId) || returnedId !== ownId) {
        return resolvedFailedReply("bad reply");
    }
    const runPath = ownPath;
    const abandon = async (reason) => {
        try { await stopOwn(); } catch { /* best effort; the fixed reason is what the caller sees */ }
        return { ok: false, fallback: reason !== STILL_RUNNING, reason };
    };
    if (signal?.aborted) return cancelled();
    let state = "unknown", lastReply = null;
    let transportFailures = 0, queuedPolls = 0;
    for (let polls = 1; ; polls++) {
        if (signal?.aborted) return cancelled();
        const st = await req("GET", runPath, null, { signal });
        if (st.cancelled || signal?.aborted) return cancelled();
        if (!st.ok) {
            if (st.reason === "timeout" || st.reason === "unreachable") {
                transportFailures++;
                if (transportFailures >= failureLimit || polls >= limit) return abandon(st.reason);
                await waitForPoll(sleep, pollMs, signal);
                if (signal?.aborted) return cancelled();
                continue;
            }
            return abandon(st.reason);
        }
        transportFailures = 0;
        const json = parseJsonObject(st.text);
        if (!json) return abandon("bad reply");
        lastReply = json;
        state = boxStatus(json).state;
        if (state === "unknown") return abandon("unknown state");
        if (state === "succeeded" || state === "failed" || state === "aborted") break;
        if (state === "queued") {
            queuedPolls++;
            if (queuedPolls >= queuedLimit) return abandon("frozen");
        }
        if (polls >= limit) return abandon(state === "queued" ? "frozen" : STILL_RUNNING);
        await waitForPoll(sleep, pollMs, signal);
        if (signal?.aborted) return cancelled();
    }
    if (signal?.aborted) return cancelled();
    const logRes = await req("GET", `${runPath}/steps/${encJob}/log/download`, null, { signal });
    if (logRes.cancelled || signal?.aborted) return cancelled();
    if (!logRes.ok) return { ok: false, fallback: true, reason: logRes.reason };
    return { ok: true, state, reply: lastReply, logText: logRes.text, abandon, runId: ownId };
}

/** Fetch the pictures a browser run kept and save the archive, unopened, beside its raw log: `{ pictures }` its path, or `{ picturesLost: true }`. */
async function savePictures({ cfg, runId, count, rawLogPath, requestTimeoutMs, fetchImpl, signal }) {
    if (!count) return {};
    const res = await boxRequest({ base: cfg.base, origin: cfg.origin, key: cfg.key, method: "GET", pathName: `/dag-runs/e2e/${encodeURIComponent(runId)}/artifacts/download?path=pictures.tgz`, requestTimeoutMs: Math.max(requestTimeoutMs, 60_000), fetchImpl, signal, binary: true });
    // A gzip file starts with these two bytes; anything else is not the archive.
    if (!res.ok || res.text[0] !== 0x1f || res.text[1] !== 0x8b) return { picturesLost: true };
    const file = rawLogPath.replace(/\.log$/, "-pictures.tgz");
    try { fs.writeFileSync(file, res.text, { mode: 0o600 }); } catch { return { picturesLost: true }; }
    return { pictures: file };
}

/** The parameters of one box job: the commit, and for a part its names and its compressed change. */
const boxParams = ({ job, sha, shard = null, specs = null, only = null, change = null }) => ({ commit: sha, ...(shard == null ? {} : { shard }), ...(specs ? { specs: specs.files, ...(specs.grep ? { grep: specs.grep } : {}), ...(specs.repeat ? { repeat: specs.repeat } : {}) } : {}), ...(job === "part" ? { only } : {}), ...(change ? { patchBr: change.packed, patchSha256: change.sha256 } : {}) });

/** All of a job's parameters reach it as one value; past about 128 KiB the box cannot start the job, and says nothing. */
export const BOX_PARAMS_MAX_BYTES = 120_000;

/** Why these parameters are too long to send, or null. */
export const boxParamsRefusal = (o) => (Buffer.byteLength(JSON.stringify(boxParams(o))) >= BOX_PARAMS_MAX_BYTES ? "the change and the names of the tests are together over the box's limit" : null);

/**
 * Try a named box job for a full, clean, pushed window-ml commit at the checked-out HEAD. Returns `{ ok: true, state,
 * exit, summary, rawLogPath }`, or `{ refused }` (a local input refusal, before any request), or `{ cancelled: true }`
 * (the caller's abort signal fired while a run was known and was stopped, or before one existed), or `{ ok: false,
 * fallback: true, reason }` (the box could not deliver a result; the caller runs the laptop queue exactly as today).
 * `e2e` also takes a `shard`, or `specs` ({@link browserSpecs}), and sends it beside the commit; named specs wait for their place, take a `change` as a part does, and bring their pictures back; `part` takes `only`, checked names from {@link partOnly}, and
 * is sent only when its queue has a free slot, with the uncommitted `change` of box-patch.mjs when one is given. `shardRoom` ({@link browserShardFits}) is asked before a shard is sent, and no shard is routed automatically. For both, a `reason` is no result.
 * With `requireFreeSlot` (automatic routing), it first reads the box `tests` queue and returns `{ ok: false, fallback: false, busy: true }`
 * without enqueueing when no slot is free; that check and every failure keep the existing fallback rules. The raw log
 * is written only to `logDir`; only the safe summary line is returned. Waits are counted polls, not a wall-clock
 * deadline; a job left queued/running at the poll limit is stopped by its own id. One that was still running gives no
 * result with `fallback: false`: the caller starts no second run by itself.
 */
export async function attemptBoxJob({
    job, sha, shard = null, specs = null, only = null, change = null, cwd = process.cwd(), configDir = boxConfigDir(), logDir = boxLogDir(),
    // 50 min for unit and 35 for e2e: past the box's own 44 and 30, so a run over its limit comes back as the box's time stop.
    // A part: usually 30 to 45 s, ended by the box at 10 min, so it is asked every 5 s for at most 15 min, 1 min of it queued.
    // Named specs often end in seconds, and wait up to 10 min for their place before the box's own 30 min start.
    pollMs = job === "part" || specs ? 5_000 : 15_000, maxPolls = specs ? 500 : job === "part" ? 180 : job === "unit" ? 200 : job === "e2e" ? 140 : 120, maxQueuedPolls = specs ? 120 : job === "part" ? 12 : 4,
    maxTransportFailures = 3, requestTimeoutMs = 15_000,
    fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), signal = null,
    cleanTree, headSha, remoteUrl, remoteHeads, isAncestor, makeRunId = boxRunId,
    expectedSkipTitles = undefined, requireFreeSlot = false, shardRoom = null, queueRecheckMs = 2_500,
} = {}) {
    const check = boxRefusal({ job, sha, shard, specs: specs != null, change: change != null, cwd, cleanTree, headSha, remoteUrl, remoteHeads, isAncestor });
    if (check.refused) return { refused: check.refused };
    if ((job === "part") !== (typeof only === "string" && only !== "")) return { refused: "test files or genres are for --box part, which needs them" };
    if (signal?.aborted) return { cancelled: true };
    const full = check.sha, tooLong = boxParamsRefusal({ job, sha: full, shard, specs, only, change });
    if (tooLong) return { refused: tooLong };
    const cfg = readBoxConfig(configDir);
    if (!cfg.ok) return { ok: false, fallback: true, reason: cfg.reason };
    if (signal?.aborted) return { cancelled: true };
    let expected = null;
    if (job === "unit" && expectedSkipTitles !== null) {
        if (Array.isArray(expectedSkipTitles)) expected = expectedSkipTitles;
        else {
            const loaded = loadExpectedSkipTitles();
            if (!loaded.ok) return { ok: false, fallback: true, reason: "bad reply" };
            expected = loaded.titles;
        }
    }
    if (job === "e2e" && !specs && shardRoom && !await shardRoom({ configDir })) return { ok: false, fallback: false, busy: true, reason: "busy" };
    if (requireFreeSlot || job === "part") {
        const slot = await boxQueueSlot({
            queue: job === "part" ? PART_QUEUE : UNIT_QUEUE, base: cfg.base, origin: cfg.origin, key: cfg.key, requestTimeoutMs, fetchImpl, sleep, signal, recheckMs: queueRecheckMs,
        });
        if (slot.cancelled || signal?.aborted) return { cancelled: true };
        if (!slot.ok) return { ok: false, fallback: true, reason: slot.reason };
        if (!slot.free) return { ok: false, fallback: false, busy: true, reason: "busy" };
    }
    const run = await runBoxJob({
        cfg, job, params: boxParams({ job, sha: full, shard, specs, only, change }), pollMs, maxPolls, maxQueuedPolls, maxTransportFailures, requestTimeoutMs, fetchImpl, sleep, signal, makeRunId,
    });
    if (run.cancelled) return { cancelled: true };
    if (!run.ok && specs) return { ok: false, fallback: false, ...(run.reason === "frozen" ? { busy: true, reason: "busy" } : { reason: run.enqueueStatus === 400 ? "refused by the box" : run.reason }) };
    if (!run.ok) return { ok: false, fallback: run.fallback, reason: job === "part" && run.enqueueStatus === 400 ? "refused by the box" : run.reason };
    const { state, reply: lastReply, logText, abandon } = run;
    // A result with a change says nothing about the commit alone, so its name carries the change's hash.
    const plain = specs ? "e2e specs" : boxJobName(job, shard), name = change ? `${plain} with uncommitted change ${change.sha256.slice(0, 12)} on` : plain;
    let rawLogPath;
    try {
        rawLogPath = writeRawLog(logDir, job, full, logText);
    } catch {
        return { ok: false, fallback: true, reason: "bad reply" };
    }
    if (state === "failed") {
        const replyCode = boxReplyExitCode(lastReply);
        const counts = job === "unit" || job === "part" ? readableUnitCounts(logText) : job === "e2e" ? parseBrowserCounts(logText) : null;
        const stop = replyCode === 80 ? "memory" : replyCode === 124 ? "time" : null;
        if (stop) {
            const flag = stop === "memory" ? { memoryStopped: true } : { timedOut: true };
            if (counts) {
                const clause = stop === "memory" ? boxMemoryStopClause : boxTimeStopClause;
                const summary = `${formatBoxSummary({ job, shard, sha: full, state, logText: logText }).replace(boxLabel(boxJobName(job, shard), full), boxLabel(name, full))}; ${clause}`;
                return { ok: true, state, exit: 1, summary, rawLogPath, label: boxLabel(name, full), ...flag };
            }
            const summary = stop === "memory" ? boxMemoryStopLine(name, full) : boxTimeStopLine(name, full);
            return { ok: true, state, exit: 1, summary, rawLogPath, label: boxLabel(name, full), ...flag };
        }
        // Counts readable with no stop code in the reply: the run printed a real result, so marker-like text in the log
        // is a test message, not a stop. Without readable counts, markers are judged only when the reply has no
        // exit code at all.
        if (!counts && replyCode == null) {
            if (boxMemoryStopped(logText)) {
                return { ok: true, state, exit: 1, summary: boxMemoryStopLine(name, full), rawLogPath, label: boxLabel(name, full), memoryStopped: true };
            }
            if (capTimedOut(logText)) {
                return { ok: true, state, exit: 1, summary: boxTimeStopLine(name, full), rawLogPath, label: boxLabel(name, full), timedOut: true };
            }
        }
    }
    if (job === "unit" && state === "failed" && !expected) {
        const counts = parseUnitCounts(logText);
        if (!["tests", "pass", "fail", "skipped"].every((k) => Number.isInteger(counts[k]))) {
            return { ok: false, fallback: true, reason: "bad reply" };
        }
    }
    if (job === "unit" && expected) {
        if (!unitContractOk(logText, { state, expectedTitles: expected })) return abandon("bad reply");
    }
    if (job === "part") {
        // Exit 1 is a failed test and also a file name the commit lacks: only a log whose counts fit the state is a result.
        const c = readableUnitCounts(logText), code = boxReplyExitCode(lastReply);
        const none = (reason) => ({ ok: false, fallback: false, reason, rawLogPath });
        if (state === "aborted") return none("stopped on the box");
        if (state === "failed" && !c && [2, 77].includes(code)) return none("refused by the box");
        if (state === "failed" && !c && code === 81) return none("the change was refused by the box");
        if (change && !logText.split(/\r?\n/).includes(`PATCH ${change.sha256} applied`)) return none("the box did not say it applied the change");
        // Node counts a test over its own time limit as cancelled, not failed.
        if (!c || !c.tests || (state === "succeeded") !== (c.fail + (c.cancelled ?? 0) === 0)) return none("no test counts");
    }
    if (specs) {
        // Exit 1 is a failed test, a pattern that matched nothing and a broken set-up: only a log whose counts fit the state is a result.
        const c = parseBrowserCounts(logText), code = boxReplyExitCode(lastReply), lines = logText.split(/\r?\n/);
        const none = (reason) => ({ ok: false, fallback: false, reason, rawLogPath });
        if (state === "aborted") return none("stopped on the box");
        if (state === "failed" && !c) {
            if ([2, 77].includes(code)) return none("refused by the box");
            if (code === 81) return none("the change was refused by the box");
            if (code === 79) return none("the commit needs another Playwright");
        }
        if (change && !lines.includes(`PATCH ${change.sha256} applied`)) return none("the box did not say it applied the change");
        if (!lines.some((l) => l.startsWith("NAMED SPECS ONLY: "))) return none("the box did not say it ran only the named specs");
        if (!c) return none(/^Error: No tests found/m.test(logText.replace(/\x1b\[[0-9;]*m/g, "")) ? "no test matched" : "no test counts");
        const bad = c.failed + c.flaky + c["did not run"] > 0;
        if (!bad && !c.passed) return none("every test was skipped there");
        if ((state === "succeeded") === bad) return none("no test counts");
        const { pictures, picturesLost } = await savePictures({ cfg, runId: run.runId, count: keptPictures(logText), rawLogPath, requestTimeoutMs, fetchImpl, signal });
        const summary = formatBoxSummary({ job, sha: full, state, logText }).replace(boxLabel(job, full), boxLabel(name, full));
        return { ok: true, state, exit: bad ? 1 : 0, summary, rawLogPath, label: boxLabel(name, full), failing: failedBrowserTitles(logText), ...(pictures ? { pictures } : {}), ...(picturesLost ? { picturesLost } : {}) };
    }
    if (job === "e2e" && state === "succeeded") {
        // A shard that ran and passed says so itself; the job's own state is not enough for exit 0.
        const c = parseBrowserCounts(logText);
        if (!c || !c.passed || c.failed || c["did not run"]) return { ok: false, fallback: true, reason: "bad reply" };
    }
    const summary = change ? formatBoxSummary({ job, sha: full, state, logText }).replace(boxLabel(job, full), boxLabel(name, full)) : formatBoxSummary({ job, shard, sha: full, state, logText: logText });
    return { ok: true, state, exit: state === "succeeded" ? 0 : 1, summary, rawLogPath, label: boxLabel(name, full), ...(job === "part" && state === "failed" ? { failing: failedTitles(logText) } : {}) };
}
