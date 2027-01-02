#!/usr/bin/env node
// ci-flaky.mjs — says whether a failing test is a known flake, from the CI logs of recent runs on main.
//
//   node scripts/ci-flaky.mjs '<title regex>' [--runs N] [--json]   the history of every test whose title matches
//   node scripts/ci-flaky.mjs --pr <number> [--runs N] [--json]     each test that failed in the PR's CI, against main
//   add --cache <dir> to keep the downloaded logs (a scratchpad folder) for the next call
//
// Reads the `tests` workflow's push runs on main: each e2e shard job (`e2e (N/4)`, Playwright's list reporter) and the
// unit jobs (`unit (N/4)`; `unit (isolated bundle)` in runs before 2026-12-23, when it folded into shard 1; `test (node 26)`
// before the unit suite was sharded), node:test's spec reporter. Read-only against GitHub. It writes nothing unless given a cache folder (`--cache <dir>` or
// CI_FLAKY_CACHE), where finished job logs are kept by job id, since they never change. Needs the `gh` CLI, logged in. A test that no log in the window
// lists is reported as unknown: main never ran it (a test added on a branch), which is not the same as "not flaky".

import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const REPO = "wanderdev0/window-ml";
const WORKFLOW = "tests";
const E2E_JOB = /^e2e \(\d+\/\d+\)$/;
// The isolated-bundle and unsharded `test` names are historical: old runs' logs still carry them.
const UNIT_JOB = /^(unit \(\d+\/\d+\)|unit \(isolated bundle\)|test \(node \d+\))$/;

// --- parsing one job's log: text in, records out ---

/**
 * Strip what GitHub and the terminal wrap around a log line: ANSI escapes, the byte-order mark, the `<job>\t<step>\t`
 * prefix `gh run view --log` adds, and the `2026-12-19T17:10:04.6Z ` timestamp both forms carry.
 *
 * @param {string} text a raw job log
 * @returns {string[]} the lines, cleaned
 */
export function cleanLog(text) {
    return String(text).replace(/\r/g, "").split("\n").map((raw) => {
        let l = raw.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/^\uFEFF/, "");
        l = l.replace(/^[^\t\n]*\t[^\t\n]*\t/, "");
        l = l.replace(/^\uFEFF/, "").replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "");
        return l;
    });
}

/** A Playwright list-reporter title with its location, its trailing `(16.3s)` / `(retry #1)` notes and the `─` padding of the
 *  summary's lists removed. */
function playwrightKey(rest) {
    let t = rest.replace(/[\s─]+$/, "").trim();
    let retry = null;
    for (;;) {
        const m = /\s+\((?:retry #(\d+)|\d+(?:\.\d+)?(?:ms|s|m))\)$/.exec(t);
        if (!m) break;
        if (m[1] !== undefined) retry = Number(m[1]);
        t = t.slice(0, m.index);
    }
    return { key: t, retry };
}

/**
 * Read one Playwright list-reporter log into one record per test: `{key, file, status, attempts}`, where `key` is
 * `file › describe › title` without line and column (those move when a spec is edited), and `status` is `passed`,
 * `flaky` (failed, then passed on a retry) or `failed` (failed every attempt). The summary's `flaky` and `failed` lists
 * decide where they exist; the marks (✓ passed, ✘ failed) decide otherwise. A test with a ✘ that a complete summary lists
 * nowhere failed as it is declared to (`test.fail()`), so it is `passed`.
 *
 * @param {string} text a raw job log
 * @returns {{tests: {key: string, file: string, status: "passed"|"flaky"|"failed", attempts: number}[], summary: {failed: number, flaky: number, passed: number, skipped: number}}}
 */
export function parsePlaywrightLog(text) {
    const byKey = new Map();
    const summary = { failed: 0, flaky: 0, passed: 0, skipped: 0 };
    const listed = { failed: new Set(), flaky: new Set() };
    let section = null, ended = false, interrupted = false;
    const rec = (key, file) => { if (!byKey.has(key)) byKey.set(key, { key, file, ok: 0, bad: 0 }); return byKey.get(key); };
    const loc = /^(\S+?):\d+:\d+ › (.*)$/;
    for (const line of cleanLog(text)) {
        const mark = /^\s*([✘✓])\s+\d+\s+(\S+?):\d+:\d+ › (.*)$/.exec(line);
        if (mark) {
            section = null;
            ended = false;
            const { key } = playwrightKey(`${mark[2]} › ${mark[3]}`);
            const r = rec(key, mark[2]);
            if (mark[1] === "✓") r.ok++; else r.bad++;
            continue;
        }
        if (/^\s*\d+ interrupted\b/.test(line)) { interrupted = true; section = null; continue; }
        const sum = /^\s*(\d+) (failed|flaky|passed|skipped)\b/.exec(line);
        if (sum) { summary[sum[2]] = Number(sum[1]); section = sum[2] === "failed" || sum[2] === "flaky" ? sum[2] : null; if (sum[2] === "passed") ended = true; continue; }
        const member = section && /^\s{2,}(\S+?:\d+:\d+ › .*)$/.exec(line);
        if (member) {
            const m = loc.exec(member[1]);
            if (m) listed[section].add(playwrightKey(`${m[1]} › ${m[2]}`).key);
            continue;
        }
        if (section && line.trim()) section = null;
    }
    for (const k of [...listed.failed, ...listed.flaky]) rec(k, k.split(" › ")[0]);
    const tests = [...byKey.values()].map((r) => {
        let status = r.bad && r.ok ? "flaky" : r.bad ? "failed" : "passed";
        if (listed.flaky.has(r.key)) status = "flaky";
        else if (listed.failed.has(r.key)) status = "failed";
        else if (ended && !interrupted) status = "passed";
        return { key: r.key, file: r.file, status, attempts: r.ok + r.bad };
    });
    return { tests, summary };
}

/**
 * Read one node:test spec-reporter log into `{tests, summary}`: a record per test line (`✔` passed, `✖` failed, by title;
 * the `failing tests:` block repeats the failures and adds no record) and the `ℹ pass/fail` counters. node:test does
 * not retry, so a test is `passed` or `failed`.
 *
 * @param {string} text a raw job log
 * @returns {{tests: {key: string, file: string, status: "passed"|"failed", attempts: number}[], summary: {failed: number, passed: number}}}
 */
export function parseNodeTestLog(text) {
    const byKey = new Map();
    const summary = { failed: 0, passed: 0 };
    for (const line of cleanLog(text)) {
        const c = /^ℹ (pass|fail) (\d+)\s*$/.exec(line);
        if (c) { summary[c[1] === "fail" ? "failed" : "passed"] = Number(c[2]); continue; }
        const m = /^\s*([✔✖])\s+(.*?)\s+\(\d+(?:\.\d+)?ms\)(?:\s+#.*)?$/.exec(line);
        if (!m) continue;
        const key = m[2];
        if (!byKey.has(key)) byKey.set(key, { key, file: "", ok: 0, bad: 0 });
        const r = byKey.get(key);
        if (m[1] === "✔") r.ok++; else r.bad++;
    }
    const tests = [...byKey.values()].map((r) => ({ key: r.key, file: "", status: r.bad ? "failed" : "passed", attempts: r.ok + r.bad }));
    return { tests, summary };
}

/**
 * Parse a job's log by the kind of job it is.
 *
 * @param {"e2e"|"unit"} kind
 * @param {string} text a raw job log
 */
export function parseJobLog(kind, text) {
    return kind === "e2e" ? parsePlaywrightLog(text) : parseNodeTestLog(text);
}

// --- history over runs: records in, a tally out ---

/**
 * Tally what the parsed logs of several runs say about the tests `match` accepts: per `kind` and `key`, in how many runs it
 * was listed, and in which it failed every attempt or was flaky. A run counts once per test, its worst status.
 *
 * @param {{id: number, url: string, jobs: {kind: "e2e"|"unit", tests: {key: string, status: string}[]}[]}[]} runs
 * @param {(key: string, kind: "e2e"|"unit") => boolean} match
 * @returns {{kind: string, key: string, seen: number, failed: {id: number, url: string}[], flaky: {id: number, url: string}[]}[]}
 */
export function tally(runs, match) {
    const out = new Map();
    const rank = { passed: 0, flaky: 1, failed: 2 };
    for (const run of runs) {
        const worst = new Map();
        for (const job of run.jobs) for (const t of job.tests) {
            if (!match(t.key, job.kind)) continue;
            const id = `${job.kind}\u0000${t.key}`;
            if (!worst.has(id) || rank[t.status] > rank[worst.get(id).status]) worst.set(id, { kind: job.kind, key: t.key, status: t.status });
        }
        for (const [id, w] of worst) {
            if (!out.has(id)) out.set(id, { kind: w.kind, key: w.key, seen: 0, failed: [], flaky: [] });
            const e = out.get(id);
            e.seen++;
            if (w.status === "failed") e.failed.push({ id: run.id, url: run.url });
            else if (w.status === "flaky") e.flaky.push({ id: run.id, url: run.url });
        }
    }
    return [...out.values()].sort((a, b) => (b.failed.length + b.flaky.length) - (a.failed.length + a.flaky.length) || a.key.localeCompare(b.key));
}

/**
 * The one-line verdict on a test's history on main over `total` runs: a known flake, failed on main too, passing there
 * (so the failure is probably the branch's), or unknown because no log lists it.
 *
 * @param {{seen: number, failed: unknown[], flaky: unknown[]}|undefined} entry its tally entry, if any
 * @param {number} total the runs scanned
 * @returns {string}
 */
export function verdict(entry, total) {
    if (!entry || !entry.seen) return `no record on main: likely this branch (no log of ${total} runs lists it)`;
    const k = entry.failed.length + entry.flaky.length;
    if (entry.failed.length) return `failed on main too (${k} of ${total})`;
    if (entry.flaky.length) return `known flake on main (${k} of ${total} runs)`;
    return `no failure or flake recorded on main (listed in ${entry.seen} of ${total} runs; passes there): likely this branch`;
}

// --- the hint the local test runner prints ---

/** A string as a literal in a shell single-quoted regex: regex metacharacters escaped, then `'` closed and reopened. */
export function shellRegexLiteral(s) {
    return `'${String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "'\\''")}'`;
}

/**
 * The lines a local test run prints under its failures, one `node scripts/ci-flaky.mjs '<title>'` per failing test, capped
 * (`+N more`). It only formats the command: nothing here runs it or touches the network. Titles are cut to 80
 * characters first, so the regex stays a substring of the title.
 *
 * @param {string[]} titles the failing tests' titles
 * @param {{cap?: number}} [o]
 * @returns {string[]} the lines, or none when nothing failed
 */
export function flakeHintLines(titles, { cap = 5 } = {}) {
    const uniq = [...new Set(titles.map((t) => String(t).trim()).filter(Boolean))];
    if (!uniq.length) return [];
    const lines = ["failed tests — is it a known flake on main? (reads CI logs; advice only, not run for you)"];
    for (const t of uniq.slice(0, cap)) lines.push(`  node scripts/ci-flaky.mjs ${shellRegexLiteral(t.slice(0, 80))}`);
    if (uniq.length > cap) lines.push(`  +${uniq.length - cap} more`);
    return lines;
}

/**
 * The hint lines for a finished local test run, from its reporter text: the failing tests' titles read with the runner's own
 * `parseRun`, passed in, then formatted by `flakeHintLines`. Advice only: it never throws, and returns no lines when
 * nothing failed or the reporter text cannot be read.
 *
 * @param {string} reporterText the spec reporter's output
 * @param {{parseRun: (text: string, root: string, genreOf: (f: string) => string) => Map<string, {tests: {ok: boolean, name: string}[]}>, root: string, genreOf: (f: string) => string}} o
 * @returns {string[]}
 */
export function flakeHintFromReport(reporterText, { parseRun, root, genreOf }) {
    try {
        const titles = [...parseRun(reporterText, root, genreOf).values()].flatMap((f) => f.tests.filter((t) => !t.ok).map((t) => t.name));
        return flakeHintLines(titles);
    } catch { return []; }
}

// --- rendering ---

/**
 * Render a tally as text for a person.
 *
 * @param {ReturnType<typeof tally>} entries
 * @param {number} total the runs scanned
 * @param {string} pattern what was asked for
 * @returns {string}
 */
export function renderHistory(entries, total, pattern) {
    if (!entries.length) return `/${pattern}/: no test with that title is listed in any of the ${total} runs scanned. Unknown, not "not flaky": main never ran it in this window (a test new on a branch, or a title typo).`;
    const out = [];
    for (const e of entries) {
        const k = e.failed.length + e.flaky.length;
        out.push(`${e.key}  [${e.kind}]`);
        out.push(`  listed in ${e.seen} of ${total} runs; failed every attempt in ${e.failed.length}, flaky in ${e.flaky.length}`);
        if (!k) out.push(`  no failure or flake recorded in ${e.seen} runs that ran it`);
        for (const r of e.failed) out.push(`  failed  ${r.url}`);
        for (const r of e.flaky) out.push(`  flaky   ${r.url}`);
    }
    return out.join("\n");
}

// --- gh and the cache ---

/** Run `gh` and return stdout; throws with its stderr on failure. */
function gh(args) {
    const r = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${(r.stderr || "").trim().slice(0, 300)}`);
    return r.stdout;
}

/** `gh` without blocking, for the calls made side by side. */
const ghAsync = (args) => new Promise((resolve, reject) => execFile("gh", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    (e, out, err) => (e ? reject(new Error(`gh ${args.slice(0, 3).join(" ")} failed: ${String(err || e.message).trim().slice(0, 300)}`)) : resolve(out))));

/** How many GitHub reads run side by side: enough to shorten a scan of 150 logs, few enough for the API's rate rules. */
const AT_ONCE = 6;

/**
 * `fn` over `items`, at most `atOnce` at a time; the results in the items' order. The first failure rejects, and no
 * further item is started.
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} atOnce
 * @param {(item: T) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
export async function mapSome(items, atOnce, fn) {
    const out = new Array(items.length);
    let next = 0, failed = false;
    const worker = async () => {
        while (!failed && next < items.length) {
            const i = next++;
            try { out[i] = await fn(items[i]); } catch (e) { failed = true; throw e; }
        }
    };
    await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));
    return out;
}

/** The folder finished job logs are kept in, or null: nothing is written unless one is named. */
let CACHE = process.env.CI_FLAKY_CACHE || null;

/** A finished job's log, from the cache by job id when there is one, else from GitHub (and then cached, gzipped). */
async function jobLog(jobId) {
    const f = CACHE && path.join(CACHE, `${jobId}.log.gz`);
    if (f && existsSync(f)) return zlib.gunzipSync(readFileSync(f)).toString("utf8");
    const text = await ghAsync(["api", "--allow-escape-sequences", `repos/${REPO}/actions/jobs/${jobId}/logs`]);
    if (f) {
        mkdirSync(CACHE, { recursive: true });
        writeFileSync(f, zlib.gzipSync(text));
    }
    return text;
}

/**
 * The kind of a job by its name (`e2e`, or `unit` for a unit job), or null when it holds no test list.
 *
 * @param {string} name a CI job's name
 * @returns {"e2e"|"unit"|null}
 */
export function kindOf(name) { return E2E_JOB.test(name) ? "e2e" : UNIT_JOB.test(name) ? "unit" : null; }

/** The jobs of a run that finished and hold a test list: `{id, name, kind, conclusion}`. */
async function testJobs(runId) {
    const j = JSON.parse(await ghAsync(["api", `repos/${REPO}/actions/runs/${runId}/jobs?per_page=100`]));
    return j.jobs.filter((x) => kindOf(x.name) && (x.conclusion === "success" || x.conclusion === "failure"))
        .map((x) => ({ id: x.id, name: x.name, kind: kindOf(x.name), conclusion: x.conclusion }));
}

/**
 * The last `n` push runs of the workflow on main that ended by themselves, newest first: `{id, url}`. Passed and failed
 * runs are asked for apart: most runs on main are cancelled for a newer one, and would fill a list of all finished runs.
 *
 * @param {number} n
 * @param {(conclusion: "success"|"failure", limit: number) => {databaseId: number, url: string}[]} [list] reads one conclusion's runs, newest first
 * @returns {{id: number, url: string}[]}
 */
export function mainRuns(n, list = (conclusion, limit) => JSON.parse(gh(["run", "list", "--repo", REPO, "--workflow", WORKFLOW, "--branch", "main",
    "--event", "push", "--status", conclusion, "--limit", String(limit), "--json", "databaseId,url"]))) {
    return [...list("success", n), ...list("failure", n)].sort((a, b) => b.databaseId - a.databaseId).slice(0, n).map((r) => ({ id: r.databaseId, url: r.url }));
}

/** Parse every test job of the last `n` main runs; progress goes to stderr. */
async function loadMain(n) {
    const runs = mainRuns(n);
    const jobs = (await mapSome(runs, AT_ONCE, (r) => testJobs(r.id))).flatMap((list, i) => list.map((j) => ({ ...j, run: i })));
    let read = 0;
    const parsed = await mapSome(jobs, AT_ONCE, async (j) => {
        const { tests } = parseJobLog(j.kind, await jobLog(j.id));
        process.stderr.write(`\rread ${++read} of ${jobs.length} logs of ${runs.length} runs`);
        return { kind: j.kind, tests };
    });
    return runs.map((r, i) => ({ ...r, jobs: parsed.filter((_, k) => jobs[k].run === i) }));
}

/** The tests that failed in a PR's latest CI run, from its failed e2e and unit jobs: `{kind, key}`. */
async function prFailures(pr) {
    const checks = JSON.parse(gh(["pr", "checks", String(pr), "--repo", REPO, "--json", "name,bucket,link"]));
    const out = [];
    for (const c of checks) {
        const kind = kindOf(c.name);
        const id = /\/job\/(\d+)/.exec(c.link || "")?.[1];
        if (!kind || c.bucket !== "fail" || !id) continue;
        for (const t of parseJobLog(kind, await jobLog(id)).tests) if (t.status === "failed") out.push({ kind, key: t.key, job: c.name });
    }
    return out;
}

// --- the command line ---

/** The command: parse the arguments, read the logs, print. */
async function main(argv) {
    const args = argv.slice();
    const take = (flag) => { const i = args.indexOf(flag); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v; };
    const json = args.includes("--json");
    if (json) args.splice(args.indexOf("--json"), 1);
    const runsN = Number(take("--runs") ?? 30);
    const pr = take("--pr");
    const cache = take("--cache");
    if (cache) CACHE = path.resolve(cache);
    if (!pr && !args.length) { console.error("usage: node scripts/ci-flaky.mjs '<title regex>' | --pr <number> [--runs N] [--cache <dir>] [--json]"); process.exit(2); }
    const main_ = await loadMain(runsN);
    process.stderr.write("\n");
    if (pr) {
        const fails = await prFailures(pr);
        const rows = fails.map((f) => {
            const e = tally(main_, (k, kind) => kind === f.kind && k === f.key)[0];
            return { ...f, seen: e?.seen ?? 0, failed: e?.failed.length ?? 0, flaky: e?.flaky.length ?? 0, verdict: verdict(e, main_.length) };
        });
        if (json) { console.log(JSON.stringify({ pr: Number(pr), runs: main_.length, tests: rows }, null, 2)); return; }
        if (!rows.length) { console.log(`PR #${pr}: no failed e2e or unit test found in its checks.`); return; }
        for (const r of rows) console.log(`${r.key}  [${r.job}]\n  ${r.verdict}`);
        return;
    }
    const re = new RegExp(args[0], "i");
    const entries = tally(main_, (k) => re.test(k));
    if (json) { console.log(JSON.stringify({ pattern: args[0], runs: main_.length, tests: entries }, null, 2)); return; }
    console.log(`${main_.length} runs of ${WORKFLOW} on main\n`);
    console.log(renderHistory(entries, main_.length, args[0]));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main(process.argv.slice(2)).catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
}
