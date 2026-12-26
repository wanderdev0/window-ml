#!/usr/bin/env node
// RUN A GENRE OF TESTS, not all of them. The suite is minutes in parallel and its floor is its slowest FILE
// — which is the right cost in CI, where everything runs anyway, and the wrong one in a loop where you just
// changed one pure module.
//
//   node scripts/test.mjs                # everything (what `npm test` does)
//   node scripts/test.mjs core           # the fast majority: pure logic, no jsdom, no node:vm world
//   node scripts/test.mjs panel ext      # more than one genre
//   npm run test:chat                    # the chat page: this runner's `chat` genre, then its two Playwright specs
//   node scripts/test.mjs --list         # what the genres hold
//   node scripts/test.mjs --timings      # per-file durations, slowest first
//   node scripts/test.mjs --timings-baseline  # rewrite tests/test-times-baseline.json from this machine's history
//   node scripts/test.mjs --jobs 1       # one file at a time, for when a failure might be interference
//   node scripts/test.mjs --shard=1/3    # one CI unit shard: the time-balanced slice of the whole suite (or a genre)
//   node scripts/test.mjs --times-out=<path>  # also write this run's per-test timings ({file,name,ms}) to <path>
//
// GENRES ARE EXPLICIT, and `core` is DERIVED — everything no other genre claims. That direction matters:
// a new test file lands in `core` and runs by default rather than falling out of every bucket and being
// silently skipped, which is the failure mode a hand-kept list of ALL the genres would have. The cost is
// that a new SLOW file lands in `core` and makes it less fast, which `--timings` is for.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stalenessReport } from "./check-dist-fresh.mjs";
import { askedFrom, shouldArm } from "./test-live-arm.mjs";
import { ALL, GENRES } from "./test-genres.mjs";
import { loadWeights, parseShard, partition, slimTimings } from "./test-shards.mjs";
import { acquire, stopBackgroundCompile } from "./test-slot.mjs";
import { watchRunner } from "./watch-runner.mjs";
import { baselineCount, baselineRefusal, buildBaseline, finishRun, parseRun, readBaseline, readHistory } from "./test-times.mjs";
import { flakeHintFromReport } from "./ci-flaky.mjs";

stopBackgroundCompile();   // every path below ends with process.exit
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// THE NODE THE REPO PINS (.nvmrc, `engines`): CI runs the exact patch .nvmrc names (every CI job installs it), and a
// suite that passes on another major is not the one CI runs. Refused up front with the fix, rather than failing later
// in a way that looks like a test's fault.
const PINNED = readFileSync(path.join(ROOT, ".nvmrc"), "utf8").trim();
const PINNED_MAJOR = Number(PINNED.split(".")[0]);
if (Number(process.versions.node.split(".")[0]) < PINNED_MAJOR) {
    console.error(`test.mjs: Node ${process.versions.node} is older than the pinned ${PINNED} (.nvmrc). On macOS: \`brew install node\`, and drop any PATH entry for an older keg (\`/opt/homebrew/opt/node@22/bin\`, often in ~/.zshrc); with nvm: \`nvm use\`.`);
    process.exit(1);
}

// A genre naming a file that no longer exists is a silent hole — it stops running and nothing says so.
const claimed = new Set(Object.entries(GENRES).filter(([n]) => n !== "core").flatMap(([, g]) => g.files));
const missing = [...claimed].filter((f) => !ALL.includes(f));
if (missing.length) {
    console.error(`scripts/test.mjs: genre lists name ${missing.length} file(s) that do not exist: ${missing.join(", ")}`);
    console.error("Rename them in the GENRES table or delete the entries — as it stands they run in no genre at all.");
    process.exit(1);
}

const args = process.argv.slice(2);
// `--shard=i/n` picks the i-th shard of the run's file list (ALL, or the genres named), partitioned by time in
// scripts/test-shards.mjs. `--times-out=<path>` writes the run's leaf tests as `{file,name,ms}` lines (repo-relative
// path) for the weights refresh; nothing else goes in the file.
let SHARD = null;
if (args.includes("--shard") || args.some((a) => a.startsWith("--shard="))) {
    const raw = args.find((a) => a.startsWith("--shard="));
    if (!raw) { console.error("scripts/test.mjs: --shard needs a value, as --shard=i/n (for example --shard=1/3)."); process.exit(1); }
    try { SHARD = parseShard(raw.slice("--shard=".length)); } catch (e) { console.error(`scripts/test.mjs: ${e.message}`); process.exit(1); }
    if (args.includes("--files")) { console.error("scripts/test.mjs: --shard cannot be combined with --files (the shards split the whole suite or a genre)."); process.exit(1); }
}
if (args.includes("--times-out") || args.some((a) => a.startsWith("--times-out=") && !a.slice("--times-out=".length))) {
    console.error("scripts/test.mjs: --times-out needs a path, as --times-out=<path>."); process.exit(1);
}
const TIMES_OUT = (() => {
    const raw = args.find((a) => a.startsWith("--times-out="));
    return raw ? path.resolve(process.cwd(), raw.slice("--times-out=".length)) : null;
})();
if (args.includes("--list")) {
    for (const [name, g] of Object.entries(GENRES)) {
        console.log(`\n${name} — ${g.about}  (${g.files.length} files)`);
        console.log("  " + g.files.join(" "));
    }
    process.exit(0);
}

// The live rows are armed by ASKING for them, and by nothing else; what counts as asking is test-live-arm.mjs's.
armLive(args);
// TEST_LIVE_ARM_REPORT=1 prints that decision and exits, because an UNARMED decision has no other observable effect:
// the child rows in tests/live-rows.test.mjs read it. The flag is the PROCESS ENVIRONMENT's alone — test.mjs never
// loads .env, and a value a file could set would turn a plain run into an exit-0 no-op. Synchronous, because the
// checks below block the event loop: a write callback would fire only after the stale-bundle check had exited 1.
if (process.env.TEST_LIVE_ARM_REPORT === "1") {
    writeSync(1, `test.mjs: ${process.env.LIVE === "1" ? "ARMED" : "not armed"} for ${JSON.stringify(args)}\n`);
    process.exit(0);
}

// HOW MANY FILES AT ONCE. `node --test` already gives each file its own process, so the only thing that was
// stopping them overlapping was this being pinned to 1 — and the suite is dominated by its slowest files,
// so overlapping them takes the wall clock down to roughly the slowest one. That is also why a 400-test file
// is worth splitting: it is the floor, and while it is resident it contends for memory with every file beside
// it (see the trap in AGENTS.md).
//
// NOT unbounded, and not `cores` LOCALLY: about ten files here drive real timers (a debounce, an easing,
// "stays quiet for the first half second"), and those are exactly the assertions that go wrong when every core
// is busy. Leaving headroom is the difference between a suite that is fast and one that is fast and flaky.
// `--jobs 1` puts it back to serial, which is what you want when a failure might be interference.
//
// ON CI there is no "leave a core for the desktop": the runner is a 4-core VM whose only job is this suite,
// and `cores - 2` threw half of it away (JOBS=2 on ubuntu-24.04). `CI` / `GITHUB_ACTIONS` (GitHub sets both)
// buys the full core count back. If a timer assertion starts flaking on CI only, this is the knob that got
// turned — pull it to `CORES - 1` before touching the assertion.
const CORES = (() => { try { return require("node:os").cpus().length; } catch { return 4; } })();
const ON_CI = !!(process.env.CI || process.env.GITHUB_ACTIONS);
// ONE RUN ON THE MACHINE AT A TIME, LOCALLY: every run that spawns tests waits its turn in the machine-wide queue
// (test-slot.mjs), and is given its workers from the memory free when its turn comes. CI, `TEST_SLOT=off` and a run
// inside a queued job skip the wait; `--jobs` still decides the workers.
const SLOT = args.includes("--check-genres") || args.includes("--timings-baseline") ? null : await acquire({ cmd: [process.execPath, ...process.argv.slice(1)], cwd: ROOT, kind: "unit" });
if (SLOT?.supervised) process.exit(SLOT.code);
const jobsArg = process.argv.find((a) => a.startsWith("--jobs"));
const JOBS = Math.max(1, Number(jobsArg?.split("=")[1] ?? process.argv[process.argv.indexOf("--jobs") + 1])
    || SLOT?.jobs || Math.min(8, ON_CI ? CORES : Math.max(1, CORES - 2)));
// The CDN guard (tests/no-cdn-fetch.mjs) by absolute URL: a test's child process may run from another directory.
const NO_CDN = pathToFileURL(path.join(ROOT, "tests", "no-cdn-fetch.mjs")).href;
const NODE_ARGS = ["--import", "tsx", "--import", NO_CDN, "--test", `--test-concurrency=${JOBS}`];

// SLOWEST FIRST. `node --test --test-concurrency=N` starts the files in the order they are listed, and a
// long file that starts last is the one that decides the wall clock while every other slot has gone idle.
// Alphabetical order does the opposite of what we want: `run-start` and `redteam-agent-level` were queued
// behind dozens of 200ms files. This list is a hand-kept head of the slow files (the jsdom / node:vm /
// real-CPython ones), refreshed with `--timings` when one moves — it is an ordering heuristic, not a
// measurement, so being a place or two out costs nothing. Files not listed keep alphabetical order after
// the listed ones, so a new slow file is not dropped — it just does not jump the queue until someone runs
// `--timings` again.
const SLOWEST_FIRST = [
    "session-store.test.mjs",
    "redteam.test.js",
    "worker-page-read.test.mjs",
    "python-dialect-inside.test.mjs",
    "python.test.mjs",
    "background.test.js",
    "cdp-stream.test.mjs",
    "agent.test.js",
    "worker-vision.test.mjs",
    "readonly-soundness.test.mjs",
    "python-matplotlib.test.mjs",
    "redteam-python-sandbox.test.mjs",
    "redteam-agent-level-2.test.mjs",
    "worker-vision-host.test.mjs",
    "run-start.test.mjs",
    "redteam-agent-level.test.mjs",
];
const slowRank = new Map(SLOWEST_FIRST.map((f, i) => [f, i]));
/** Listed files first (slowest first), everything else alphabetical after them. */
function orderSlowestFirst(files) {
    return [...files].sort((a, b) => {
        const ra = slowRank.has(a) ? slowRank.get(a) : SLOWEST_FIRST.length;
        const rb = slowRank.has(b) ? slowRank.get(b) : SLOWEST_FIRST.length;
        return ra !== rb ? ra - rb : a < b ? -1 : a > b ? 1 : 0;
    });
}

// `--timings-baseline` rewrites tests/test-times-baseline.json from this machine's history (scripts/test-times.mjs): the
// p90 of every test at or above half a second, which a fresh clone or machine compares against until it has its own.
if (args.includes("--timings-baseline")) {
    const { tests, count } = buildBaseline(readHistory());
    const out = path.join(ROOT, "tests", "test-times-baseline.json");
    const refused = baselineRefusal(count, baselineCount(readBaseline(out)), args.includes("--force"));
    if (refused) { console.error(`test-times: not written: ${refused}`); process.exit(1); }
    writeFileSync(out, JSON.stringify({ about: "p90 in ms of each test at or above 500 ms, from one machine's test history; refresh: node scripts/test.mjs --timings-baseline", tests }, null, 2) + "\n");
    console.log(`test-times: ${count} test(s) written to ${path.relative(ROOT, out)}`);
    process.exit(0);
}

if (args.includes("--timings")) {
    // One process per file, so the numbers are per file. Costs a node start each (~0.3s), which is why this
    // is a deliberate command and not how the suite normally runs.
    const rows = [];
    for (const f of ALL) {
        const t = Date.now();
        const r = spawnSync(process.execPath, [...NODE_ARGS, `tests/${f}`], { cwd: ROOT, stdio: "ignore" });
        rows.push({ f, ms: Date.now() - t, ok: r.status === 0 });
    }
    rows.sort((a, b) => b.ms - a.ms);
    const total = rows.reduce((s, r) => s + r.ms, 0);
    for (const r of rows) console.log(`${String(r.ms).padStart(6)}ms ${r.ok ? " " : "✖"} ${r.f}`);
    console.log(`\n${(total / 1000).toFixed(1)}s total across ${rows.length} files (minus ~0.3s of node start each).`);
    process.exit(0);
}

// A SUBSYSTEM QUIETLY ACCUMULATING IN `core`. Genres are explicit and `core` is derived — everything unclaimed —
// which is the right direction (a new file runs by default rather than falling out of every bucket) and has one
// failure: a subsystem grows file by file, each one reasonably unclaimed, until "run the hub tests" means running a
// hundred and twenty-three. That is not hypothetical; it is how thirteen `hub-*` files and nine `session-*` ones
// came to live there. The rule is mechanical so it cannot be argued with: several files sharing a name prefix are a
// subject, and a subject gets a genre.
if (args.includes("--check-genres")) {
    const MIN = 4;
    const claimed = new Set(Object.entries(GENRES).filter(([n]) => n !== "core").flatMap(([, g]) => g.files));
    const clusters = new Map();
    for (const f of GENRES.core.files) {
        const prefix = f.split("-")[0];
        if (!f.includes("-") || prefix.length < 3) continue;
        (clusters.get(prefix) ?? clusters.set(prefix, []).get(prefix)).push(f);
    }
    const found = [...clusters].filter(([, fs]) => fs.length >= MIN).sort((a, b) => b[1].length - a[1].length);
    for (const [prefix, fs] of found) console.log(`${prefix}\t${fs.length} files in core\t${fs.join(" ")}`);
    if (found.length) {
        console.error(`\ntest.mjs: ${found.length} subsystem(s) with ${MIN}+ test files sitting in \`core\`, so there is no way to run`);
        console.error("          just that subsystem — and `core` stops being the fast majority it is named for.");
        console.error("          Give each a genre in the GENRES table, with a sentence saying what it covers.");
        process.exit(1);
    }
    // A `redteam-*python*` row is judged with real CPython or not at all: `python` (the gate) or `python-host`
    // (the host side that owns its subject) must name it, or in `redteam` alone it runs without the interpreter.
    const strays = ALL.filter((f) => /^redteam-.*python.*\.test\.mjs$/.test(f)
        && !GENRES.python.files.includes(f) && !GENRES["python-host"].files.includes(f));
    if (strays.length) {
        console.error(`test.mjs: ${strays.length} redteam-*python* file(s) named by no python genre: ${strays.join(", ")}`);
        console.error("          Name each in `python` (real CPython) or `python-host` — in `redteam` alone the row");
        console.error("          runs without the interpreter it exists to probe.");
        process.exit(1);
    }
    console.log(`test.mjs: no unnamed subsystem in core (${claimed.size} files across ${Object.keys(GENRES).length - 1} genres); every redteam-*python* row is named by python or python-host.`);
    process.exit(0);
}

/**
 * Run exactly these test files, refusing first if any of them would boot a STALE bundle.
 *
 * Most of this suite loads the real sources into a `node:vm` and needs no build at all — but `loadSidebarWorld`
 * boots `dist/sidebar-app.js` and `loadBackground` boots `dist/background.js`, so those files test whatever was built
 * last (a stale background made a fixed `grep -A` read as the old quadratic loop, #1007). That is the same silent failure the
 * Playwright suite guards (`check-dist-fresh.mjs`), one layer down, and it cost a session the day the Playwright
 * guard was written. Scoped to the files in THIS run, and to `dist/` alone, so a run of pure-module tests is never
 * stopped over a bundle nothing is about to open.
 */
/** Whether a test file, or a test helper it imports by a relative path (`./ml-wire-harness.mjs`), boots a bundle. */
function bootsBundle(file, seen = new Set()) {
    if (seen.has(file)) return false;
    seen.add(file);
    let text;
    try { text = readFileSync(file, "utf8"); } catch { return false; }
    if (/loadSidebarWorld|loadBackground/.test(text)) return true;
    const local = [...text.matchAll(/(?:from\s+|require\(\s*|import\(\s*)["'](\.\/[^"']+)["']/g)].map((m) => path.join(path.dirname(file), m[1]));
    return local.some((f) => bootsBundle(f, seen));
}

/** Asking for `live` (or naming live.test.js in `--files`) is the flag: the rows gate on LIVE=1 and a full run
 *  never asks, so a .env on the machine cannot turn `npm test` into network calls. What counts as asking is
 *  shouldArm's (test-live-arm.mjs), which tests/live-rows.test.mjs enumerates. */
function armLive(argv) { if (shouldArm(askedFrom(argv))) process.env.LIVE = "1"; }

function runFiles(list) {
    // Slowest first: a long file that starts last decides the wall clock while every other slot has gone idle.
    const ordered = orderSlowestFirst(list);
    const needsBundle = ordered.filter((f) => bootsBundle(path.join(ROOT, "tests", f)));
    if (needsBundle.length) {
        const report = stalenessReport(["dist"]);
        if (report) {
            console.error(`${report}\n\n  ${needsBundle.length} file(s) in this run boot a bundle from dist/.`);
            process.exit(1);
        }
    }
    // The timing reporter runs beside the spec one (the console output is the same as without it) and its lines are read
    // once the child has exited, for the warning block (scripts/test-times.mjs). Advice only: it cannot change the exit code.
    const tdir = (() => { try { return mkdtempSync(path.join(os.tmpdir(), "wml-times-")); } catch { return null; } })();
    const rfile = tdir && path.join(tdir, "times.jsonl");
    const reporterArgs = rfile ? ["--test-reporter=spec", "--test-reporter-destination=stdout",
        `--test-reporter=${path.join(ROOT, "scripts", "test-times-reporter.mjs")}`, `--test-reporter-destination=${rfile}`] : [];
    const genreOf = (f) => Object.entries(GENRES).find(([n, g]) => n !== "core" && g.files.includes(path.basename(f)))?.[0] ?? "core";
    // After a failing run, the command that asks CI's history whether each failure is a known flake. Printed, never run: no network,
    // no effect on the exit code (scripts/ci-flaky.mjs).
    const flakeHint = (reporterText) => {
        try {
            const lines = flakeHintFromReport(reporterText, { parseRun, root: ROOT, genreOf });
            if (lines.length) console.log("\n" + lines.join("\n"));
        } catch { /* advice only */ }
    };
    const timings = () => {
        if (!rfile) return;
        try {
            const text = readFileSync(rfile, "utf8");
            // The `--times-out` file (CI uploads it for the shard weights): one line per leaf test, `{file, name, ms}`
            // with the file repo-relative — no environment, header, machine name or reporter flags.
            if (TIMES_OUT) {
                try { writeFileSync(TIMES_OUT, slimTimings(text, ROOT)); } catch { /* the timing file is an artifact, never a reason to fail the run */ }
            }
            let head = "";
            try { head = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).stdout.trim(); } catch { /* no git */ }
            finishRun({ reporterText: text, root: ROOT, genreOf, head });
            flakeHint(text);
        } catch { /* advice only */ }
        try { rmSync(tdir, { recursive: true, force: true }); } catch { /* left in tmp */ }
    };
    // `watchRunner`, not a bare `on("exit")`: a runner that vanished without its exit firing used to hold this
    // process — and the machine-wide slot with it — forever (20261109T094442-4a6b50). A hang now fails loudly.
    const child = spawn(process.execPath, [...NODE_ARGS, ...reporterArgs, ...ordered.map((f) => `tests/${f}`)],
        { cwd: ROOT, stdio: "inherit" });
    watchRunner(child).then(
        (c) => { timings(); process.exit(c); },
        (e) => { console.error(String(e?.message ?? e)); timings(); process.exit(1); },
    );
}

// `--files a.test.mjs tests/b.test.mjs` runs exactly those, whatever genre they fall in. It exists because
// `scripts/test-cover.mjs` can name the handful of files a change can reach, and the honest command for that set is
// the set — not the genre that happens to contain them, which for anything in `core` is a hundred and twenty-three.
const fileArg = args.indexOf("--files");
if (fileArg >= 0) {
    const wanted = args.slice(fileArg + 1).filter((a) => !a.startsWith("-")).map((f) => f.replace(/^tests\//, ""));
    const missing = wanted.filter((f) => !ALL.includes(f));
    if (!wanted.length) { console.error("scripts/test.mjs: --files needs at least one test file."); process.exit(1); }
    if (missing.length) { console.error(`scripts/test.mjs: no such test file(s): ${missing.join(", ")}`); process.exit(1); }
    console.log(`${wanted.length} file(s), ${JOBS} at a time\n`);
    runFiles(wanted);
} else {

const names = args.filter((a) => !a.startsWith("-") && !/^\d+$/.test(a));   // a bare number is --jobs' value
for (const n of names) {
    if (!GENRES[n]) {
        console.error(`scripts/test.mjs: no genre "${n}". Known: ${Object.keys(GENRES).join(", ")} (or no argument for all).`);
        process.exit(1);
    }
}
let files = names.length
    ? [...new Set(names.flatMap((n) => GENRES[n].files))].sort()
    : ALL;
let label = names.length ? names.join(" + ") : "all";
if (SHARD) {
    files = partition(files, SHARD.total, loadWeights())[SHARD.index - 1];
    label += ` shard ${SHARD.index}/${SHARD.total}`;
}
console.log(`${label} — ${files.length} file(s), ${JOBS} at a time\n`);
runFiles(files);
}
