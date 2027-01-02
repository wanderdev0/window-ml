#!/usr/bin/env node
// mutate-box.mjs — run mutation patches on the test box: sends `git diff --full-index` patches against a pushed commit
// to the box's `mutate` job and prints one line per mutant (killed, survived or no result) and a totals line.
//
//   node scripts/mutate-box.mjs --commit <full sha> --tests "<test files>" --patch <file> [--patch <file> …] [--seconds <10..600>]
//
// Never falls back to the laptop. Exit 0: every mutant was killed or survived; 1: at least one has no result; 2: refused
// here before any request; 77: the commit is not on a pushed branch. The rules and outcomes: docs/dev/mutation.md.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { EXCLUDED_FILE, PATCH_MAX_BYTES, SECONDS, TEST_FILES_MAX, allNoResult, buildParams, mutantId, mutantLine, normalizeTestFiles, parseExcluded, patchHash, readLog, readPatch, totalsLine } from "./mutate-rules.mjs";
import { boxConfigDir, boxLogDir, boxQueueSlot, boxRefusal, boxReplyExitCode, readBoxConfig, runBoxJob, writeRawLog } from "./test-slot-box.mjs";
import { floorRefusal } from "./test-slot.mjs";
import { NEVER_SENT, boxMark } from "./test-slot-part.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const USAGE = "usage: mutate-box.mjs --commit <full sha> --tests \"<test files>\" --patch <file> [--patch <file> …] [--seconds <10..600>]";
/** The box job's name, which is also its queue's. */
export const MUTATE_JOB = "mutate";
/** The job ends itself at 40 minutes; the client polls every 15 s for a little longer than that. */
const POLL_MS = 15_000, MAX_POLLS = 180;

/** A local refusal, before any request: its exit code and the one line that says why. */
class Refusal extends Error {
    constructor(message, code = 2) { super(message); this.code = code; }
}

/** The command line as `{ commit, tests, patches, seconds }`; throws a {@link Refusal} for anything else. */
export function parseArgs(argv) {
    const got = { patches: [] };
    for (let i = 0; i < argv.length; i += 2) {
        const [flag, value] = [argv[i], argv[i + 1]];
        if (value === undefined || !["--commit", "--tests", "--patch", "--seconds"].includes(flag)) throw new Refusal(USAGE);
        if (flag === "--patch") got.patches.push(value);
        else if (Object.hasOwn(got, flag.slice(2))) throw new Refusal(USAGE);
        else got[flag.slice(2)] = value;
    }
    const tests = (got.tests ?? "").split(/\s+/).filter(Boolean);
    if (!got.commit || !tests.length || !got.patches.length) throw new Refusal(USAGE);
    if (!/^[0-9a-f]{40}$/.test(got.commit)) throw new Refusal("--commit must be a full 40-character lowercase sha");
    const seconds = got.seconds === undefined ? SECONDS.default : /^\d{1,4}$/.test(got.seconds) ? Number(got.seconds) : NaN;
    if (!(seconds >= SECONDS.min && seconds <= SECONDS.max)) throw new Refusal(`--seconds must be a whole number from ${SECONDS.min} to ${SECONDS.max}`);
    return { commit: got.commit, tests, patches: got.patches, seconds };
}

/** Read-only git in the checkout; null when the command fails. */
const gitText = (cwd, args) => {
    try { return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 * 1024 ** 2 }); } catch { return null; }
};

/** The blob ids of regular files at the commit, by path; a symlink or a path git does not track is absent. */
function blobsAt(cwd, commit, paths) {
    const blobs = new Map();
    for (const line of (gitText(cwd, ["ls-tree", "-z", "--full-tree", commit, "--", ...paths]) ?? "").split("\0")) {
        const m = /^100(?:644|755) blob ([0-9a-f]{40})\t([\s\S]+)$/.exec(line);
        if (m) blobs.set(m[2], m[1]);
    }
    return blobs;
}

/** Read one patch file, never more than one byte past the limit. */
function readPatchFile(file) {
    let fd;
    try {
        fd = fs.openSync(file, "r");
        const buf = Buffer.alloc(PATCH_MAX_BYTES + 1);
        let n = 0;
        for (let got; n < buf.length && (got = fs.readSync(fd, buf, n, buf.length - n, null)) > 0;) n += got;
        return buf.subarray(0, n);
    } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** Everything that is checked here before a request; returns the job's params, the list's hash and the mutants. */
export async function prepare({ argv, cwd = REPO, from = process.cwd(), ...git }) {
    const { commit, tests, patches, seconds } = parseArgs(argv);
    // `cwd` is the checkout this file is in; the run may be started from another, and a patch may lie in a third.
    const allowed = (dir) => { if (boxMark(dir) === "never") throw new Refusal(NEVER_SENT); };
    allowed(cwd); allowed(from);
    const tooOld = floorRefusal();
    if (tooOld) throw new Refusal(tooOld);
    const check = boxRefusal({ job: "unit", sha: commit, cwd, ...git });
    if (check.refused) throw new Refusal(check.refused, check.unpushed ? 77 : 2);
    // The table lists file names without their folder; a file in a subfolder of tests/ is not in it.
    const { ALL } = await import(pathToFileURL(path.join(cwd, "scripts", "test-genres.mjs")).href);
    const files = normalizeTestFiles(tests);
    if (files.length > TEST_FILES_MAX) throw new Refusal(`at most ${TEST_FILES_MAX} test files per run`);
    for (const f of files) {
        if (f === "tests/live.test.js") throw new Refusal("tests/live.test.js needs a real backend and never runs in a mutation job");
        if (!ALL.includes(f.slice("tests/".length))) throw new Refusal(`not a test file of scripts/test-genres.mjs: ${f}`);
    }
    const listText = gitText(cwd, ["show", `${commit}:${EXCLUDED_FILE}`]);
    const excluded = listText === null ? null : parseExcluded(listText);
    if (!excluded) throw new Refusal(`${EXCLUDED_FILE} is missing or malformed at the commit`);
    const mutants = [], bytes = [];
    for (const file of patches) {
        const patch = readPatchFile(file), name = path.basename(file);
        if (!patch) throw new Refusal(`cannot read the patch ${name}`);
        allowed(path.dirname(fs.realpathSync(file)));
        const read = readPatch(patch, excluded);
        if (read.refused) throw new Refusal(`${name}: the patch is refused (${read.refused})`);
        const blobs = blobsAt(cwd, commit, read.files.map((f) => f.path));
        for (const f of read.files) {
            if (!blobs.has(f.path)) throw new Refusal(`${name}: the patch is refused (path): not a regular file at the commit`);
            if (blobs.get(f.path) !== f.oldBlob) throw new Refusal(`${name}: the patch is refused (blob): it was made from another version of ${f.path}`);
        }
        const id = mutantId(commit, files, patch);
        const twin = mutants.findIndex((m) => m.id === id);
        if (twin >= 0) throw new Refusal(`patch ${mutants.length + 1} (${name}) is the same as patch ${twin + 1} (${path.basename(patches[twin])})`);
        mutants.push({ id, patch: patchHash(patch) });
        bytes.push(patch);
    }
    const built = buildParams({ commit, files, patches: bytes, seconds });
    if (built.refused) throw new Refusal(built.refused);
    return { commit, mutants, params: built.params, listHash: createHash("sha256").update(listText).digest("hex") };
}

/** The first failing test's title in the output printed before a mutant's line, for the local record only. */
export function firstFailingTitle(logText, id) {
    const lines = logText.split("\n"), end = lines.findIndex((l) => l.startsWith(`MUTANT ${id} `));
    let start = end;
    while (start > 0 && !/^(?:MUTANT|CONTROL) /.test(lines[start - 1])) start--;
    for (const l of lines.slice(Math.max(0, start), Math.max(0, end))) {
        const m = /^\| \s*✖ (.+?)(?: \([\d.]+ms\))?\s*$/.exec(l);
        if (m && m[1] !== "failing tests:") return m[1];
    }
    return null;
}

/**
 * Send one job and read its result: `{ results, partial, recordPath }`. A full or stuck queue is `box-busy`, no answer is
 * `box-unavailable`, a request the box refuses is `precheck-refused`, an interrupted run is `stopped`; none is retried.
 */
export async function runMutants(prepared, {
    configDir = boxConfigDir(), logDir = boxLogDir(), fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    signal = null, pollMs = POLL_MS, maxPolls = MAX_POLLS, requestTimeoutMs = 15_000, queueRecheckMs = 2_500,
} = {}) {
    const { commit, mutants, params, listHash } = prepared;
    const none = (reason) => ({ results: allNoResult(mutants, reason), partial: false, recordPath: null });
    const cfg = readBoxConfig(configDir);
    if (!cfg.ok) return none("box-unavailable");
    const slot = await boxQueueSlot({ queue: MUTATE_JOB, base: cfg.base, origin: cfg.origin, key: cfg.key, requestTimeoutMs, fetchImpl, sleep, signal, recheckMs: queueRecheckMs });
    if (slot.cancelled || signal?.aborted) return none("stopped");
    if (!slot.ok) return none("box-unavailable");
    if (!slot.free) return none("box-busy");
    const run = await runBoxJob({ cfg, job: MUTATE_JOB, params, pollMs, maxPolls, requestTimeoutMs, fetchImpl, sleep, signal });
    if (run.cancelled) return none("stopped");
    if (!run.ok) return none(run.enqueueStatus === 400 ? "precheck-refused" : "box-unavailable");
    let results, recordPath = null;
    try {
        const rawLogPath = writeRawLog(logDir, MUTATE_JOB, commit, run.logText);
        results = readLog(run.logText, { commit, listHash, mutants });
        recordPath = rawLogPath.replace(/\.log$/, ".json");
        const record = { commit, files: params.files, rawLogPath, results: results.map((r) => ({ ...r, firstFailing: r.outcome === "killed" ? firstFailingTitle(run.logText, r.id) : null })) };
        fs.writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    } catch { return none("box-error"); }
    const partial = boxReplyExitCode(run.reply) === 4 || results.some((r) => r.reason === "not-run" || r.reason === "missing-done");
    return { results, partial, recordPath };
}

/** The whole command: checks, one job, its lines through `out` and `err`. Returns the exit code. */
export async function main(argv, { out = console.log, err = console.error, prepareDeps = {}, runDeps = {} } = {}) {
    let prepared;
    try { prepared = await prepare({ argv, ...prepareDeps }); } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        err(`mutate-box: refused: ${e.message}`);
        return e.code;
    }
    const { results, partial, recordPath } = await runMutants(prepared, runDeps);
    for (const r of results) out(mutantLine(r));
    out(totalsLine(results, prepared.commit, partial));
    if (recordPath) err(`local record (never post it): ${recordPath}`);
    return results.every((r) => r.outcome !== "no-result") ? 0 : 1;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const ac = new AbortController();
    for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(s, () => ac.abort());
    process.exitCode = await main(process.argv.slice(2), { runDeps: { signal: ac.signal } });
}
