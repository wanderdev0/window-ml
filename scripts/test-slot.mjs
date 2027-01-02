#!/usr/bin/env node
// test-slot.mjs — a few test runs on this machine at a time, under a memory budget: a QUEUE that every local test
// runner goes through (every scripts/test.mjs spawn, Playwright, `npm run coverage`), shared by every clone and every
// session, which admits a run when the memory free above the reserve leaves room for its minimum workers, and sizes
// its workers from that room.
//
//   node scripts/test-slot.mjs submit [--kind unit|e2e|batch [--workers N]] [--max-time MIN] -- <command…>   queue a DETACHED job; prints its ticket, returns at once
//   node scripts/test-slot.mjs wait <ticket>                            block until it ends; its log's tail, its exit code
//   node scripts/test-slot.mjs status                                   what runs, what waits, the last finished jobs
//   node scripts/test-slot.mjs cancel <ticket>                          take a job out of the queue, or stop it
//   node scripts/test-slot.mjs box never|changes|unset                   whether this worktree, and no other, may send its runs to the box
//   node scripts/test-slot.mjs raise-floor                              write this copy's SCRIPT_VERSION as the queue's floor (never lowers; only from a copy equal to origin/main)
//   node scripts/test-slot.mjs run [--kind unit|e2e|batch [--workers N]] [--max-time MIN] [--box build|unit --commit SHA] -- <command…>   wait for the slot in the FOREGROUND, then run it here
//   node scripts/test-slot.mjs run --box e2e --shard 1..4 --commit SHA   one browser shard of a pushed commit on the box, never on the laptop
//   node scripts/test-slot.mjs run --box e2e --commit SHA [-g <title pattern>] [--repeat-each N] [--with-changes [--with-untracked]] -- <specs>   named browser specs there
//   node scripts/test-slot.mjs run --box part --commit SHA [--with-changes [--with-untracked]] -- <test files or genres>   a part of the unit suite on the box, never on the laptop
//
// Why: on 2026-11-08 nine `node --import tsx --test` runners from different sessions ran at once, 34 workers between
// them, and the laptop swapped 27 GB; a suite that takes 40 s alone ran for ten minutes. A rule each lane had to
// remember did not hold, so the runners themselves queue.
//
// Admission (the rule of 2026-11-09): at most MAX_RUNS runs at once and MAX_WORKERS workers between them (cores − 2).
// A queued job starts when free memory, less the reserve, less what every running run planned and does not hold yet
// (and what a bench sweep admitted), leaves room for its kind's minimum workers at the run's PRICE; it gets as many
// as that room gives. The queue is FIFO among the admissible: a job is passed only by one that fits while it
// does not. With nothing running the head always starts, on one worker if that is all there is, so a busy machine
// slows the queue and never stops it.
//
// The price (the rule of 2026-11-18): a run costs `base + slope × workers`, not `workers × perWorker`. A unit run's peak
// barely depends on its worker count (536 footprints: the median peak was 1.5-1.8 GB with 2 workers or 8), so dividing
// the peak by the workers made a run granted few workers record a high per-worker figure, the next run was priced higher
// and granted fewer, and the daily median went 0.20 → 1.46 GB in nine days and the grants from 8 workers to 2. Now every
// footprint also carries the `shape` of its command (the clone's path made relative), and `priceFor` fits the price
// from the footprints of the same shape (at least 3), else of the same class (suite, suite:<genre>, files), else the kind's last 40
// (a run naming test files gets the defaults instead: the kind's history is dominated by suites), else the defaults: the slope is the
// least-squares slope of peak on workers (clamped, a default with too few points or one worker count), the base the p90
// of what the slope leaves over. `perWorker` is still written, for comparison with the history.
//
// Batch jobs (the rule of 2026-11-09): `--kind batch` is for any job that is NOT a test run but wants the memory lock
// (probes, scans, notebook data runs). It declares the workers it really uses, `--workers N` (1 to BATCH_MAX_WORKERS,
// default 1), and the queue grants all N or none: min and cap are both N, and both caps hold even alone (the
// always-starts rule is for a run sized from free memory, not a declared count). A submit is refused (exit 2) when N
// exceeds the machine's worker cap, or when nothing runs and N workers' memory exceeds the room: waiting would never
// end on a small box, and granting fewer breaks all-or-nothing. It counts toward
// the run and worker caps like any run, and at most ONE runs at a time. Every queued test job is judged before a batch
// job, whatever the submit order, until that batch job has waited BATCH_AGE_MS (30 minutes): from then on it is judged
// in submit order with the tests. A batch job passed over because it does not fit the memory budget stays queued and
// the jobs behind it are still judged; it is retried on the next pass. Its footprints are its own (`priceFor` with
// kind batch, the unit price until it has any), so it never sizes a test run. Submitters chunk it to about five
// minutes or less (guidance). A batch job submitted under BATCH_CAP_VERSION is capped at BATCH_TIME_CAP_MS (20 minutes)
// by default, and a submit asking for more is refused (exit 2): split longer work into chunks, each its own batch job,
// so other batch tickets interleave. Tickets queued before that version keep the cap they were queued under, so
// nothing waiting is shortened. A batch run past BATCH_OVERRUN_MS (15 minutes) is marked `overran` in its footprint so
// the chunk can be tuned.
//
// Short builds and type checks (the rule of 2026-12-25): five exact commands, `npm run build`,
// `npm run build:all`, each also as `npm run -s …`, and `npx tsc --noEmit -p .`, are classified `short` by their full argv, never by a submitter's `--kind` (a test run can
// never enter the class, and `--kind short` is refused). A short job is one worker at a fixed 2 GiB estimate
// (`SHORT_MEMORY_BYTES`; the queue history's sampled peaks were 0.95 GB for the build and 1.45 GB for the type check,
// lower bounds because the 2 s sampler misses the shortest runs), runs at most one at a time, is judged ahead of
// every other waiting job, batch jobs included, may run beside them when its estimate fits, gets no
// alone-starts exemption, and is capped at 2 minutes (`SHORT_CAP_MS`; a longer `--max-time` is refused). Its memory cap
// is the common one, 8 GB at that price. Over its time cap
// the queue stops it by its recorded group and it ends `timedout`; it is never requeued. It is never routed to the box
// (a box build leaves no dist/ here). Its wait and run time go to `short-runs.jsonl`, not `footprints.jsonl`, so the
// class's gain is readable after a day and it never prices a test run.
//
// A wall-clock cap (the rule of 2026-11-12): every job is stopped once it has run longer than its cap, the longer of
// TIME_CAP_MIN_MS and TIME_CAP_FACTOR × its kind's p90 duration, or what `--max-time <minutes>` (`TEST_SLOT_MAX_TIME`)
// asked for. Every job owns a RECORDED process group: a detached job's `__job` leads its own group, and an attached
// job runs its command in a detached supervisor that leads the group (`pgid == supervisor pid`), with stdio and exit
// status forwarded to the waiting runner. The group gets SIGTERM once, and SIGKILL KILL_GRACE_MS later if anything is
// left; the record ends `timedout` and writes no footprint. The check runs on every read of the queue, like the
// reaping. Why: on 2026-11-11 a detached loop of direct `node --import tsx --test` runs with `--test-timeout=0` spun in
// its first file's `before()` (the python-worker import or SES lockdown, 99% CPU at 7 MB) and held three workers and a
// 5.4 GB plan for 19.6 hours; every queued suite waited behind it and every bench sweep found no room. test.mjs's
// watchdog (#1575) covers only runs through test.mjs, and the timeout flag turned off the hook's own; a job's command
// can be anything. `status` marks a job past SLOW_FACTOR × the usual as slow.
//
// Who may be signalled: only a record's RECORDED `pgid` (target `-pgid`), never a pattern and never pid 0, 1 or the
// caller's own group (`safePgid`, `signalJob`). A record whose leader pid is alive at a start time that does not match
// its recorded identity is a reused pid and is not signalled. When no process has pid == pgid but the group still has
// members, those members are the original ones (a pid is not reused while a process group with that id is non-empty),
// so a SIGKILLed leader's children are stopped by the next reap. An ended record is never signalled again; the first
// read that finds its group empty records `groupGoneAt`, and `finish` sets it once the group is stopped. A record with
// no `pgid` (written before this field existed) is read as `pgid = pid` for a detached job while live (the base code
// spawned `__job` detached), under the same guards as any `pgid`; an old attached record with no `pgid` is signalled
// by its recorded leader pid alone. A descendant that starts its own process
// group or session is tracked by pid and start identity from the job's tree when a stop begins and at each memory
// sample, so it counts toward the job's footprint and is stopped too. A running ticket stays running while its
// recorded group has members: a leader alive at its recorded start keeps it, and a dead leader with living members
// does not free the slot until they are stopped.
//
// A memory cap (the rule of 2026-12-25): each job's grant records min(ceiling, 2 x its admitted price + 4 GB), the
// ceiling min(16 GB, two thirds of physical memory read at start), sampled from the real footprint (`footprint -f
// bytes`, compressed and swapped pages included) with one call for the job's whole tree every 2 s while it is under
// half its cap and grew less than 1 GB since the last sample, else every 500 ms. Over it, the job's own tracked tree
// gets SIGKILL at once; the ticket ends failed at exit 137, is never requeued, writes no footprint, and prints one
// `stopped: used <peak>, cap <cap> (<ticket>, memory cap)` line. Its record carries `queuePeakRss`: the sum of all
// queue trees at its peak.
//
// Two kinds of job share the slots. An ATTACHED job is a runner waiting in its own process (`npm test`, a genre,
// Playwright's main process): it keeps its terminal and exit code, and holds the slot until its supervised command's
// group has ended. It forwards SIGINT, SIGTERM and SIGHUP to the group and ends it when the attached parent dies
// (SIGKILL included): the supervisor watches the IPC channel to its parent. A DETACHED job (`submit`) runs in a
// process of its own, in the ticket's cwd with the ticket's recorded environment, so it outlives the session that
// asked for it; its output goes to `<ticket>.log`. There is no daemon: every read of the queue starts whatever is
// admissible (a job ending, a submit, a `wait` or `status` poll, a waiting runner's poll), and a holder whose process
// has died is reclaimed on every read, so a queue never sits idle while anything waits on it.
//
// CI skips it (`CI` or `GITHUB_ACTIONS`: the runner is a VM whose only job is the suite), so does `TEST_SLOT=off`, and a
// runner started INSIDE a job (`TEST_SLOT_TICKET` set) runs at once. It only covers clones that have pulled it.

import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import v8 from "node:v8";
import { CAP_MS as RUNNER_CAP_MS } from "./watch-runner.mjs";
import { uncommittedChange } from "./box-patch.mjs";
import { NEVER_LEAVES, NEVER_SENT, PART_COST, PART_MARGIN_MS, boxMark, lastPlace, partNames, partOnBox, partPlan, setBoxMark, sharedNever, trackedClean } from "./test-slot-part.mjs";
import { autoPartsEnabled, autoRouteConfigDir, autoRouteEnabled, attemptBoxJob, boxFailureLine, boxNoResultLine, endsWithoutLaptop, browserShardFits, partOnly, boxJobFor, boxLogDir, boxRefusal, browserSpecs, defaultHeadSha, defaultRemoteHeads, readBoxQueue } from "./test-slot-box.mjs";
import { HANDLERS, MOVE_MARGIN_MS, choose, durationOn, finishOn, remaining, slotWait } from "./test-slot-place.mjs";
import { alive, availableMemory, fmtBytes, footprintTable, ledger, notYetResident, p90, processTable, register, RESERVE_FRAC, treeFootprint, treePids, treeRss, unregister, withFileLock } from "../tests/e2e/bench/memory-budget.mjs";

const SELF = fileURLToPath(import.meta.url);
const REPO = path.resolve(path.dirname(SELF), "..");
const GB = 1024 ** 3;
/** A run's fixed memory before any run was measured: the runner, the loader and what every worker shares. */
export const BASE_DEFAULT = GB;
/** The fixed memory estimate for a short build or type-check job: 2 GiB, one worker. The queue history (tickets
 *  20261225T0849-0950Z) showed peaks of 0.95 GB for `npm run build:all` and 1.45 GB for `npx tsc --noEmit -p .`, but
 *  the 2 s memory sampler misses the shortest 2-4 s runs, so those peaks are lower bounds; 2 GiB keeps about a third
 *  above the highest measured peak until the short-runs log has better samples. */
export const SHORT_MEMORY_BYTES = 2 * GB;
/** The wall-clock cap of a short build or type-check job, fixed and never extended by `--max-time`. */
export const SHORT_CAP_MS = 2 * 60_000;
/** The exact commands the queue classifies as short, matched by argv, never by a submitter's `--kind` label. A test
 *  run can never enter the class, nor can a shell chain that contains one: only these full argv arrays qualify. */
export const SHORT_COMMANDS = [
    Object.freeze(["npm", "run", "build:all"]),
    Object.freeze(["npx", "tsc", "--noEmit", "-p", "."]),
    Object.freeze(["npm", "run", "-s", "build:all"]),
    Object.freeze(["npm", "run", "build"]),
    Object.freeze(["npm", "run", "-s", "build"]),
];
/** The internal kind for a short build or type-check command, or null when `cmd` is not exactly one of
 *  {@link SHORT_COMMANDS}. */
export const shortCommandFor = (cmd) => (Array.isArray(cmd) && SHORT_COMMANDS.some((a) => a.length === cmd.length && a.every((x, i) => typeof cmd[i] === "string" && cmd[i] === x)) ? "short" : null);
/** What one more worker is assumed to add before it was measured (and when the sample cannot fit a slope): a node:test file process or a Chromium. */
export const SLOPE_DEFAULT = 0.4 * GB;
/** The slope is never fitted below this: a flat sample says "workers are cheap", not "free". */
export const SLOPE_MIN = 0.1 * GB;
/** The slope is never fitted above this: one noisy sample must not price a worker like a whole run. */
export const SLOPE_MAX = 1.5 * GB;
/** The least a unit booking is at one worker: a single-file node:test tree measures p25 451 MB (`--files`, 269 footprints) and p25 343 MB (`node --test`, 195), p50 504-633 MB; `tests/test-slot.test.mjs` alone peaked 408 MB while its shape history priced it at 152-178 MB (slope clamped to 0.1 GB, base ~50 MB or 0). The floor raises the base so base + slope is at least this for a unit price from history. */
export const UNIT_ONE_WORKER_MIN = 0.5 * GB;
/** The class of a run of named test files with at least one from the `python` genre: each such file loads a CPython. */
export const PYTHON_CLASS = "files:python";
/** The FIRST price of a worker in that class, about the p90 of 159 recorded runs of ONE such file (median 0.72 GB, p90
 *  1.53, max 3.50; 2026-12-26). The class's own records replace it (`priceFor`). */
export const PYTHON_FIRST_PRICE = 1.5 * GB;
/** The first script version whose `node --test` runs are held to their grant (`atGrant`). An older record of one may
 *  name fewer workers than ran, so it does not count for a price by the worker. */
export const LIMIT_VERSION = 9;
/** A slope is fitted only from at least this many footprints, spanning at least two distinct worker counts. */
export const SLOPE_MIN_POINTS = 8;
/** The footprints of one shape (or, failing that, one class) are used for the price from this many on. */
export const SHAPE_MIN = 3;
/** The most runs at once (the 2026-11-08 incident was nine; a few is fine). `TEST_SLOT_MAX_RUNS` overrides it. */
export const MAX_RUNS = 3;
/** The most workers all running runs may have between them: the cores less two. */
export const maxWorkersFor = (cores = os.cpus().length) => Math.max(1, cores - 2);
/** The fewest workers a run of a kind is started with, unless nothing else runs: a suite on one worker takes twice as long. */
export const minWorkersFor = (kind) => (kind === "e2e" || kind === "batch" || kind === "short" ? 1 : 2);
/** The most workers a batch job may declare (`--workers`). */
export const BATCH_MAX_WORKERS = 6;
/** A batch run longer than this is marked `overran` in its footprint, so the chunk size can be tuned. */
export const BATCH_OVERRUN_MS = 15 * 60_000;
/** The most a batch job may be asked for, and the default cap for a batch job submitted under BATCH_CAP_VERSION:
 *  longer work is split into chunks, each its own batch job, so other batch tickets interleave. */
export const BATCH_TIME_CAP_MS = 20 * 60_000;
/** How long a batch job waits before it is judged in submit order with the tests instead of after every test job. */
export const BATCH_AGE_MS = 30 * 60_000;
/** The fewest workers a full unit suite starts with on this machine (fewer only when its command or the cores allow
 *  fewer). With two, a run reached the runner's own 45 minute limit with about 20 files not run. */
export const FULL_MIN_WORKERS = 3;
/** A full suite that has waited this long is not held for the box any more, and no later test or batch job passes it. */
export const FULL_AGE_MS = 30 * 60_000;
/** How long a hold for the box lasts unless the waiting process renews it. */
export const HOLD_MS = 3 * 60_000;
/** How often a waiting full suite reads the box's queue again. */
export const BOX_READ_MS = 60_000;
/** The shortest box run that counts as a measured full suite; a shorter one failed before it got to the tests. */
export const BOX_SUITE_MIN_MS = 2 * 60_000;
/** The exit of `wait` on a ticket whose run moved to the box: neither a pass nor a failure. */
export const MOVED_EXIT = 3;
/** `run --box e2e` ends with this when the box gave no result, so it never reads as a failed or passed shard. */
export const BOX_NO_RESULT_EXIT = 4;
/** The shortest cap any job gets: a run past its cap is stopped (the rule of 2026-11-12). Five minutes past
 *  test.mjs's own watchdog (`watch-runner.mjs`), so a stuck suite fails there first, with that diagnostic. */
export const TIME_CAP_MIN_MS = RUNNER_CAP_MS + 5 * 60_000;
/** A job's cap is this many times its kind's p90 duration, when that is longer than TIME_CAP_MIN_MS. */
export const TIME_CAP_FACTOR = 5;
/** `status` marks a running job past this many times its kind's p90 duration as slow. */
export const SLOW_FACTOR = 3;
/** How long a job sent SIGTERM at its cap has to end before what is left of it gets SIGKILL. */
export const KILL_GRACE_MS = 30_000;
/** A job's memory cap is this many times the price it was granted with (base + slope x workers). */
export const MEMORY_CAP_FACTOR = 2;
/** Added to a job's priced memory to give its cap: room for a run that peaks above its usual figure. */
export const MEMORY_CAP_HEADROOM = 4 * GB;
/** The hard ceiling no job's memory cap may pass; a smaller machine lowers it to two thirds of physical memory. */
export const MEMORY_CEILING_MAX = 16 * GB;
/** A job's cap may not exceed this fraction of the machine's physical memory. */
export const MEMORY_CEILING_FRACTION = 2 / 3;
/** The machine's physical memory read once at start, so every cap uses the same ceiling. */
const PHYSICAL_MEMORY_AT_START = os.totalmem();
/** The machine ceiling for a memory cap: min(16 GB, two thirds of physical memory), read at start. */
export const memoryCeiling = (total = PHYSICAL_MEMORY_AT_START) => Math.min(MEMORY_CEILING_MAX, Math.floor(total * MEMORY_CEILING_FRACTION));
/** How often a job's whole tree is measured while it is under half its cap and grew less than MEMORY_GROWTH_NEAR. */
export const MEMORY_SAMPLE_FAR_MS = 2_000;
/** How often a job's whole tree is measured when it is at or over half its cap, or grew at least MEMORY_GROWTH_NEAR. */
export const MEMORY_SAMPLE_NEAR_MS = 500;
/** Growth since the last sample that switches sampling from MEMORY_SAMPLE_FAR_MS to MEMORY_SAMPLE_NEAR_MS. */
export const MEMORY_GROWTH_NEAR = 1 * GB;
/** After a run dies by a signal (no exit code, `lost` or `done`), how long admission starts one run at a time: a wave of
 *  kills must not become a wave of starts. A `cancelled` or `timedout` run was stopped by us and does not count. */
export const SIGNAL_COOLOFF_MS = 30_000;
/** A run that ends with no exit code inside this many milliseconds never ran: it was signalled, not answered. */
export const SHORT_RUN_MS = 1_000;
/** The longest `--max-time` (minutes): a day. */
export const MAX_TIME_MAX_MIN = 24 * 60;
/** How many finished jobs the queue keeps (their logs go with them), by when they ENDED — never by submit order: a
 *  long suite submitted first finishes last, and is the newest record. */
const KEEP_DONE = 20;
/** A finished record and its log are kept at least this long whatever the count, so the pass that ends a job cannot
 *  prune it before its waiter reads it (2026-12-07: nine `wait`s found "no ticket" that way). */
const PRUNE_AGE_MS = 60 * 60_000;
/** Pruned records' logs are MOVED here, not deleted, so a ticket pruned just before its waiter arrives can still be
 *  read, and `wait`'s "no ticket" can name `pruned/<ticket>.log` for an archived ticket. Bounded by count: the archive
 *  must not become the next disk finding. */
const ARCHIVE_DIR = "pruned";
/** How many archive entries and logs the queue keeps (oldest go first; ticket names lead with the timestamp). */
export const ARCHIVE_KEEP = 200;
/** How many of the newest footprints the lost-record check reads: wider than KEEP_DONE, since a burst of short runs can
 *  end more than 20 between two reads. */
const LOST_FOOTPRINTS = 200;
/** Footprints of the last this-many runs of a kind (or of a shape) decide the price. */
const FOOTPRINTS_USED = 40;
/** A run shorter than this is not measured: it never filled its workers. */
const MEASURE_MIN_MS = 10_000;
/** Stop V8 compiling in the background, for a command-line script that ends with `process.exit`. Node before 26.15.1 can
 *  hang there for good: it waits for a V8 worker thread, and a worker short of heap waits for the main thread to collect
 *  garbage (nodejs/node issue 64274). `NODE_OPTIONS` refuses these flags, so the script sets them itself, first thing.
 *  Maglev and TurboFan go off altogether: `--no-concurrent-recompilation` has no effect once Node is running. */
export function stopBackgroundCompile() {
    for (const flag of ["--no-concurrent-sparkplug", "--no-maglev", "--no-turbofan"]) v8.setFlagsFromString(flag);
}
/** The environment a detached job is given: these names, and those matching `ENV_PREFIXES`, never a secret's. */
const ENV_NAMES = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TERM", "TMPDIR", "FORCE_COLOR", "NO_COLOR", "NODE_OPTIONS", "DISPLAY"];
const ENV_PREFIXES = ["E2E_", "BENCH_", "PW_", "PLAYWRIGHT_", "USE_ENV", "DEBUG"];
const SECRET = /KEY|TOKEN|SECRET|PASS|CRED|AUTH/i;
/** This copy's version of the queue script. A copy whose version is below the queue folder's `script-version` floor
 *  refuses to submit a job (exit 2) and names the command that updates it; `raise-floor` raises the floor from a copy
 *  equal to origin/main. Bump it in the same commit as a change every clone's copy must have. */
export const SCRIPT_VERSION = 15;
/** The script version that introduced BATCH_TIME_CAP_MS: a batch ticket submitted under it or later is capped,
 *  while one queued before it keeps the cap it was queued under. */
export const BATCH_CAP_VERSION = 3;

/** The queue's folder: `TEST_SLOT_DIR`, else `~/.cache/window-ml/test-queue`. */
export const slotDir = (env = process.env) => env.TEST_SLOT_DIR || path.join(os.homedir(), ".cache", "window-ml", "test-queue");
const pollMs = (env = process.env) => Number(env.TEST_SLOT_POLL_MS) || 2000;

/** Why this process does not queue (`"ci"`, `"off"`, `"nested"`), or null when it does. */
export function skipReason(env = process.env) {
    if (env.CI || env.GITHUB_ACTIONS) return "ci";
    if (env.TEST_SLOT === "off") return "off";
    if (env.TEST_SLOT_TICKET) return "nested";
    return null;
}

/** The `ps` read under a pinned locale (and, for {@link startTime}, a pinned zone): what a record is written with. */
function psStart(pid, tz) {
    const env = { ...process.env, LANG: "C", LC_ALL: "C", LC_TIME: "C", ...(tz ? { TZ: tz } : {}) };
    try { return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env }).trim() || null; }
    catch { return null; }
}

/** A process's start time as `ps` prints it, or null when it is gone: with the pid, what tells a holder from a reuse.
 *
 * ONE LOCALE, because the field order of `lstart` follows the session's: macOS `ps` prints `Sun 22 Nov 13:45:20 2026`
 * under an en_GB locale and `Sun Nov 22 13:45:20 2026` under C/en_US, and two sessions on one machine carry different
 * LANGs. On 2026-11-22 that made every ticket one session recorded read as a REUSED pid by the next session's reap:
 * queued tickets were `abandoned` and running jobs went `lost`, freeing slots under live suites.
 *
 * ONE ZONE, for the same reason: `lstart` prints LOCAL time, and sessions carry their own TZ as well as their locale —
 * one process reads `Tue Dec  1 20:25:13 2026` under TZ=UTC and `Wed Dec  2 05:25:13 2026` under TZ=Asia/Tokyo. A
 * record written under one zone is a reused pid to a read under the other, so every read here is pinned to UTC. */
export function startTime(pid) { return psStart(pid, "UTC"); }

/** {@link startTime} under the zone this process inherited, only for reading a record written before the pin (see
 *  {@link procLive}): those hold the writer's local time, and the pin would make every one of them hours off. */
export function startTimeLocal(pid) { return psStart(pid, null); }

/** A start time keyed so its FIELD ORDER does not matter — the day and the month name swapped is the same instant.
 *  Null when the string is not a `lstart` shape, or when both tokens are numeric (no month to order). */
export function startKey(s) {
    const m = /^(\S+)\s+(\S+)\s+(\S+)\s+(\d\d:\d\d:\d\d)\s+(\d{4})$/.exec(String(s ?? "").trim());
    if (!m) return null;
    const [, , a, b, time, year] = m;
    const aDay = /^\d+$/.test(a), bDay = /^\d+$/.test(b);
    if (aDay === bDay) return null;
    const day = aDay ? a : b, mon = aDay ? b : a;
    return `${year} ${mon.toLowerCase()} ${Number(day)} ${time}`;
}

/** The same START TIME whatever the field order the `ps` that printed it used; a string of another shape is
 *  compared exactly, which is what it was before there were two shapes to tell apart. */
export const sameStart = (a, b) => {
    const ka = startKey(a), kb = startKey(b);
    return ka != null && kb != null ? ka === kb : a === b;
};

/** The one shape a CURRENT copy records: `ps -o lstart=` under the LANG=C {@link startTime} forces — weekday, month,
 *  day (space-padded, so one or two spaces before it), time, year. Any other shape is a stale writer's mark (below). */
const CANONICAL_START = /^[A-Za-z]{3} [A-Za-z]{3} {1,2}\d{1,2} \d\d:\d\d:\d\d \d{4}$/;

/** Whether a recorded start time was written by a copy of this script from before 2026-11-22, which read `ps` under
 *  the session's locale (day-month under en_GB): a `lstart` this script can parse, in any order but the one a current
 *  copy writes. Null, an absent field and a string of no `lstart` shape are not a mark — a test fixture of "then" is
 *  a fixture, not a locale. */
export const staleStart = (s) => typeof s === "string" && startKey(s) != null && !CANONICAL_START.test(s.trim());

/** The first stale writer's mark in a queue state — a `started` or `by.started` in another locale's shape — as
 *  `{ ticket, started }`, or null. One is enough: the queue is shared, so a mark means SOME read was made by a copy
 *  that compares start times as raw strings, and its verdicts freed live slots under a live machine (2026-11-29
 *  14:07:28Z: two running suites `lost`, three waiting tickets `abandoned`, one job granted at .536). */
export function staleWriter(state) {
    for (const j of state?.jobs ?? []) {
        if (staleStart(j.started)) return { ticket: j.ticket, started: j.started };
        if (staleStart(j.by?.started)) return { ticket: j.ticket, started: j.by.started };
    }
    return null;
}

/**
 * Whether the process a record names is the one still running: alive, and started when it was recorded.
 *
 * A start time the machine cannot READ is UNKNOWN, not dead. `ps -o lstart=` fails when the machine is loaded — the
 * exact moment the queue matters — and reading that failure as death freed live slots on 2026-11-19 at about 20:02:
 * every running job went `lost` and live tickets `abandoned`, so more runs were admitted, load rose, and more reads
 * failed. `probe.alive` (a `kill(pid, 0)`) answers first and needs no `ps`: only a process that is PROVABLY gone, or
 * one whose start time differs (a reused pid), loses its ticket; an unreadable one keeps it.
 *
 * A start time that differs only in FIELD ORDER is the same process: records written under the other locale (see
 * {@link startTime}) must keep their tickets, which is why the comparison goes through {@link sameStart}. A record
 * with `startedKey` (a copy's parsed start time) compares the PARSED forms, so no locale text is interpreted at all.
 *
 * A record written before the ZONE pin holds the writer's local time, so the pinned read is hours off and would call a
 * live process a reuse — the 2026-11-29 shape, from the same inherited session state the locale came from. Two
 * generations of those: one with no `startedKey` (before #2207), whose `started` text is compared as it stands; and one
 * with `startedKey` (from #2207 on), which every copy before this one writes as its LOCAL read and this one keeps
 * writing that way, for those copies' sake. Both are compared once more against a read under this process's INHERITED
 * zone. This copy adds `startedUtcKey`, the same instant parsed under the pin: a record that has it is compared under
 * the pin only, since the local read could match a pid reused at the recorded clock reading in another zone.
 */
export const procLive = (pid, started, probe = { alive, startTime, startTimeLocal }, startedKey = null, startedUtcKey = null) => {
    if (!pid || !probe.alive(pid)) return false;
    if (!started && !startedKey) return true;
    const seen = probe.startTime(pid);
    if (seen == null) return true;
    const kSeen = startKey(seen);
    if (kSeen != null && startedUtcKey != null) return kSeen === startedUtcKey;
    if (startedKey != null && kSeen != null) {
        if (kSeen === startedKey) return true;
        const local = probe.startTimeLocal?.(pid);
        return local != null && startKey(local) === startedKey;
    }
    if (sameStart(seen, started)) return true;
    if (startedKey != null) return false;
    const local = probe.startTimeLocal?.(pid);
    return local != null && sameStart(local, started);
};

/** The price of a run of `w` workers: its base plus the slope for each. */
export const priceAt = ({ base, slope }, w) => base + slope * w;

/** The price a job was granted with, read off its `sizing`: `{ base, slope }`. A record from before the base-and-slope
 *  price has only `perWorker` (a base of 0 and that figure a worker); one with neither gets the defaults. */
export function priceOfSizing(sizing) {
    if (Number.isFinite(sizing?.slope)) return { base: Number.isFinite(sizing.base) ? sizing.base : 0, slope: sizing.slope };
    if (Number.isFinite(sizing?.perWorker)) return { base: 0, slope: sizing.perWorker };
    return { base: BASE_DEFAULT, slope: SLOPE_DEFAULT };
}

/** A job's memory cap from the price and workers it was admitted with: FACTOR x (base + slope x workers) + HEADROOM,
 *  under the machine ceiling (min of 16 GB and two thirds of physical memory, read at start). */
export const memoryCapFor = (price, workers, ceiling = memoryCeiling()) => Math.min(ceiling, MEMORY_CAP_FACTOR * priceAt(price, Math.max(1, workers)) + MEMORY_CAP_HEADROOM);

/** A job's recorded memory cap, else the cap its grant's sizing and workers give it under the machine ceiling. */
export function memoryCapOf(job, ceiling = memoryCeiling()) {
    if (Number.isFinite(job?.memoryCap) && job.memoryCap > 0) return job.memoryCap;
    const workers = Number.isInteger(job?.jobs) && job.jobs > 0 ? job.jobs : 1;
    return memoryCapFor(priceOfSizing(job?.sizing), workers, ceiling);
}

/** The most workers a price leaves room for: the largest w with `base + slope × w ≤ room`, 0 when not even the base fits. */
export const fitIn = (price, room) => (room < price.base ? 0 : Math.floor((room - price.base) / Math.max(price.slope, 1)));

/** How many workers a run gets: what free memory leaves above the reserve at the price, between 1 and `cap`. */
export function jobsFor({ available, total, base = BASE_DEFAULT, slope = SLOPE_DEFAULT, cap }) {
    const room = available - RESERVE_FRAC * total;
    return Math.max(1, Math.min(cap, fitIn({ base, slope }, room)));
}

/** The most workers a kind may have here: test.mjs's cores − 2 (at most 8), Playwright's half the cores, a batch job's
 *  declared `want` (1 here, the default). */
export const capFor = (kind, cores = os.cpus().length) => (kind === "batch" || kind === "short" ? 1 : kind === "e2e" ? Math.max(1, Math.floor(cores / 2)) : Math.min(8, Math.max(1, cores - 2)));

/** The longest shape kept, in characters. */
export const SHAPE_MAX = 200;
/** The shape of a job's command, the key its footprints are kept under: the arguments joined, the clone's path made
 *  relative (`scripts/test.mjs core` in any clone) and this node written `node`. Past `max` it keeps WHOLE arguments
 *  and ends `…+<n> #<hash>` for what it dropped, so two long commands that differ only at the end stay two shapes. */
export function shapeOf(cmd, clone, max = SHAPE_MAX) {
    const rel = (a) => { let t = String(a); if (clone && t === clone) t = "."; else if (clone && t.startsWith(`${clone}/`)) t = t.slice(clone.length + 1); return t === process.execPath ? "node" : t; };
    const args = cmd.map(rel).map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)), whole = args.join(" ");
    if (whole.length <= max) return whole;
    const kept = [];
    for (let len = 0; kept.length < args.length && len + args[kept.length].length + 1 <= max - 16; len += args[kept.length].length + 1) kept.push(args[kept.length]);
    const dropped = args.slice(kept.length);
    return `${kept.join(" ")} …+${dropped.length} #${createHash("sha256").update(dropped.join(" ")).digest("hex").slice(0, 8)}`;
}

/** The class of a command shape: `suite` or `suite:<genre>` for the runner (`scripts/test.mjs [genre]`, `npm test [-- genre]`, `npm run test:<genre>`),
 *  `files` when it runs named test files (the runner's `--files`, or `--test` and `tests/…` paths), else null. Commands of a class cost alike though no two are the same shape. */
export function classOf(shape) {
    if (!shape) return null;
    const t = String(shape).split(/\s+/), at = t.findIndex((a) => /(^|\/)scripts\/test\.mjs$/.test(a));
    const npm = t[0] === "npm" && (t[1] === "test" ? 2 : t[1] === "run" && t[2] === "test" ? 3 : 0);
    if (at >= 0 || npm) { const rest = t.slice(at >= 0 ? at + 1 : npm); if (rest.includes("--files")) return "files"; const g = rest.find((a, i) => !a.startsWith("-") && !/^--jobs$/.test(rest[i - 1] ?? "") && !/^\d+$/.test(a)); return g ? `suite:${g}` : "suite"; }
    if (t[0] === "npm" && t[1] === "run" && /^test:./.test(t[2] ?? "")) return `suite:${t[2].slice(5)}`;
    return t.includes("--test") && /(^|\s)"?tests\/[^"]*?\.(test|spec)\.[mc]?[jt]sx?(?=["\s]|$)/.test(String(shape)) ? "files" : null;
}

/** The class of a footprint line. A copy from before runs were priced by file count recorded a run of the runner's `--files` as a suite named after its first file, and every
 *  `npm test -- …` as the whole suite: those are read from their shape again. */
const classOfFootprint = (f) => (f.class == null || (/^suite/.test(f.class) && /\s--files(\s|$)|^npm (run )?test --\s/.test(f.shape ?? "")) ? classOf(f.shape) : f.class);

/** How many test files a shape names, those a long shape dropped (`…+<n>`) included, or null when it names none. */
export function filesIn(shape) {
    const named = new Set(String(shape ?? "").match(/[\w./-]+\.test\.[cm]?[jt]s\b/g) ?? []).size;
    return named ? named + Number(/…\+(\d+) #/.exec(shape)?.[1] ?? 0) : null;
}
/** Runs of named files that cost alike, by how many they name: 1, 2 to 3, 4 to 6, or more. */
const filesBucket = (n) => (n == null ? null : n <= 1 ? 1 : n <= 3 ? 3 : n <= 6 ? 6 : Infinity);

/** This repo's test runner and the test-file argument shapes a unit job may name. A file is an allowlist of
 *  characters, so a glob or extglob (`@(a|b).test.mjs`) is refused and the shape falls back to unknown. */
const TEST_MJS = path.join(REPO, "scripts", "test.mjs");
const TEST_FILE_ARG = /^(?:tests\/)?[\w.-]+\.test\.(?:js|mjs)$/;
/** Whether a command's first word is Node. */
const isNodeBin = (bin) => typeof bin === "string" && (bin === process.execPath || /(^|[\\/])node(js)?(\.exe)?$/.test(bin));
const NODE_TEST_FILE = /\.test\.(?:[cm]?[jt]s)$/;
const NODE_TEST_BOOL = new Set(["--test", "--enable-source-maps", "--experimental-test-coverage", "--test-only", "--test-force-exit"]);
const NODE_TEST_VALUE = new Set(["--import", "--require", "--test-name-pattern", "--test-skip-pattern", "--test-reporter", "--test-reporter-destination", "--test-timeout"]);

const requireHere = createRequire(import.meta.url);
/** The GENRES table and ALL, loaded on first use: `status` and `cancel` never need the runner's table, and a broken
 *  table must not take them down; a table that fails to load answers null, so the shape is unknown. */
function genreTable(file = "./test-genres.mjs") {
    try { return requireHere(file); } catch { return null; }
}

/** `scripts/test.mjs` arguments: the distinct files it runs and its `--jobs` ceiling, or null when any argument is not accounted for. */
function parseTestMjsArgs(args) {
    let jobs = null, sawFiles = false;
    const files = new Set(), genres = new Set();
    const setJobs = (v) => { if (!/^[1-9]\d*$/.test(String(v))) return false; jobs ??= Number(v); return true; };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--files") { sawFiles = true; continue; }
        if (a === "--") continue;
        if (a === "--jobs" || a === "--test-name-pattern" || a === "--test-skip-pattern") {
            const v = args[i + 1];
            if (a === "--jobs") { if (v === undefined || !setJobs(v)) return null; i++; continue; }
            if (v !== undefined) i++;   // the option's value, not a file or genre; test.mjs forwards neither
            continue;
        }
        if (a.startsWith("--jobs=")) { if (!setJobs(a.slice(7))) return null; continue; }
        if (/^--(?:test-name-pattern|test-skip-pattern)=/.test(a)) continue;
        if (a.startsWith("-")) return null;
        if (/^\d+$/.test(a)) return null;             // a bare number is --jobs' value; anything else is not a shape this parser vouches for
        if (sawFiles) {
            if (!TEST_FILE_ARG.test(a)) return null;
            files.add(a.replace(/^tests\//, ""));
        } else {
            const table = genreTable();
            if (!table || !Object.hasOwn(table.GENRES, a)) return null;
            for (const f of table.GENRES[a].files) genres.add(f);
        }
    }
    if (sawFiles) return files.size ? { files: files.size, jobs } : null;
    const table = genreTable();
    if (!table) return null;
    return { files: genres.size || table.ALL.length, jobs };
}

/** `npm test [-- args…]` / `npm run test [-- args…]` in this repo's root: the runner's arguments, or null. */
function parseNpmTest(rest, cwd) {
    if (path.resolve(cwd) !== REPO) return null;
    const at = rest[0] === "test" ? 1 : rest[0] === "run" && rest[1] === "test" ? 2 : -1;
    if (at < 0) return null;
    const after = rest.slice(at);
    if (!after.length) return parseTestMjsArgs([]);
    if (after[0] !== "--") return null;
    return parseTestMjsArgs(after.slice(1));
}

/** `node … --test <test files…>`: the distinct test files and its `--test-concurrency` ceiling, or null on anything else (no files, a glob, a bare directory, an option it does not know). */
function parseNodeTestArgs(args) {
    let sawTest = false, jobs = null, filesOnly = false;
    const files = new Set();
    const setJobs = (v) => { if (!/^[1-9]\d*$/.test(String(v))) return false; jobs ??= Number(v); return true; };
    const addFile = (a) => { if (typeof a !== "string" || !/^[\w./-]+$/.test(a) || !NODE_TEST_FILE.test(a)) return false; files.add(a); return true; };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (filesOnly) { if (!addFile(a)) return null; continue; }
        if (a === "--") { filesOnly = true; continue; }
        if (!a.startsWith("-")) { if (!addFile(a)) return null; continue; }
        if (files.size) return null;                    // an option after a file: not an order this parser vouches for
        if (NODE_TEST_BOOL.has(a)) { if (a === "--test") sawTest = true; continue; }
        if (a === "--test-concurrency") { const v = args[++i]; if (v === undefined || !setJobs(v)) return null; continue; }
        const eq = a.indexOf("=");
        if (eq >= 0) {
            const name = a.slice(0, eq), v = a.slice(eq + 1);
            if (name === "--test-concurrency") { if (!setJobs(v)) return null; continue; }
            if (NODE_TEST_VALUE.has(name) && v.length) continue;
            return null;
        }
        if (NODE_TEST_VALUE.has(a)) { if (args[++i] === undefined) return null; continue; }
        return null;
    }
    if (!sawTest || !files.size) return null;
    return { files: files.size, jobs };
}

/** `cmd` as it is started with `jobs` workers: `{ cmd, limit }`. `node --test` does not read the grant and starts as many
 *  files at once as Node likes (six on a grant of one), so a command {@link parseNodeTestArgs} reads gets
 *  `--test-concurrency=<jobs>`; a limit of its own stays when it is lower and comes down to the grant when it is higher.
 *  Any other command is returned as it is, with `limit` null. */
export function atGrant(cmd, jobs) {
    const args = Array.isArray(cmd) ? cmd.slice(1) : [];
    if (!Number.isInteger(jobs) || jobs < 1 || !isNodeBin(cmd?.[0]) || !parseNodeTestArgs(args)) return { cmd, limit: null };
    const flag = "--test-concurrency", out = [];
    let testAt = -1, limit = null;
    const lower = (v) => { limit = Math.min(Number(v), jobs); return limit; };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--" || !a.startsWith("-")) { out.push(...args.slice(i)); break; }   // the files: no option follows them
        if (a === flag) out.push(a, String(lower(args[++i])));
        else if (a.startsWith(`${flag}=`)) out.push(`${flag}=${lower(a.slice(flag.length + 1))}`);
        else if (NODE_TEST_VALUE.has(a)) out.push(a, args[++i]);
        else { out.push(a); if (a === "--test" && testAt < 0) testAt = out.length; }
    }
    if (limit == null) { limit = jobs; out.splice(testAt, 0, `${flag}=${jobs}`); }
    return { cmd: [cmd[0], ...out], limit };
}

/** The price class of a submitted command: `classOf`'s, or PYTHON_CLASS when it names test files (`node --test`, or
 *  `scripts/test.mjs --files`) and one of them is in the `python` genre. */
function priceClass(cmd, cls) {
    if (cls !== "files" && !cmd.includes("--files")) return cls;
    const python = genreTable()?.GENRES.python?.files;
    return python && cmd.some((a) => python.includes(path.basename(String(a)))) ? PYTHON_CLASS : cls;
}

/** What a unit job's command names, for booking it for no more workers than it can use: `{ files, jobs }`, each a
 *  number or null. `files` is the number of distinct test files it runs; `jobs` an explicit worker ceiling (`--jobs N`
 *  on `scripts/test.mjs`, `--test-concurrency=N` on `node --test`). Recognized: `node scripts/test.mjs --files a.test.mjs
 *  b.test.mjs`, `node scripts/test.mjs [genre …]` (none = all), `npm test [-- …]`, and `node … --test <test files…>` (the
 *  coverage shape too). Anything else — a glob, a script test-slot cannot read, `node --test` with no files, another
 *  kind — or any argument it cannot place answers `{ files: null, jobs: null }` (unknown), and the job is booked as
 *  before. Never throws. */
export function runShape(cmd, { cwd = process.cwd(), kind = "unit" } = {}) {
    const unknown = { files: null, jobs: null };
    try {
        if (kind !== "unit" || !Array.isArray(cmd) || !cmd.length || typeof cmd[0] !== "string") return unknown;
        const bin = cmd[0];
        if (/(^|[\\/])npm(\.cmd)?$/.test(bin)) return parseNpmTest(cmd.slice(1), cwd) ?? unknown;
        if (!isNodeBin(bin)) return unknown;
        const args = cmd.slice(1);
        if (!args.length) return unknown;
        if (!args[0].startsWith("-")) return path.resolve(cwd, args[0]) === TEST_MJS ? parseTestMjsArgs(args.slice(1)) ?? unknown : unknown;
        return parseNodeTestArgs(args) ?? unknown;
    } catch { return unknown; }
}

/** The least-squares slope of peak on workers over `points` (`{ jobs, peakRss }`), or null with too few points or one worker count. */
function fitSlope(points) {
    if (points.length < SLOPE_MIN_POINTS || new Set(points.map((p) => p.jobs)).size < 2) return null;
    const n = points.length, mx = points.reduce((a, p) => a + p.jobs, 0) / n, my = points.reduce((a, p) => a + p.peakRss, 0) / n;
    const sxx = points.reduce((a, p) => a + (p.jobs - mx) ** 2, 0);
    return sxx ? points.reduce((a, p) => a + (p.jobs - mx) * (p.peakRss - my), 0) / sxx : null;
}

/**
 * The price of a run of `kind` and `shape` from the footprint lines `footprints` (every kind, oldest first):
 * `{ base, slope, measured, from }`. The sample is the shape's last FOOTPRINTS_USED footprints when there are at least
 * SHAPE_MIN (`from: "shape"`), else, for a run that names test files, those of the runs that name about as many
 * ({@link filesBucket}) when there are at least SLOPE_MIN_POINTS (`"files"`, always with SLOPE_DEFAULT), else those of the same CLASS (`classOf`: `suite:core`, `suite`, `files`) when there are at least
 * SHAPE_MIN (`"class"`), else, for a run that names test files, the defaults (the kind's history is dominated by suites), else the
 * kind's last FOOTPRINTS_USED (`"kind"`; a footprint from before shapes counts only
 * here), else the defaults (`"default"`); a batch kind with none of its own takes the unit sample, `measured: 0`. The
 * slope is the least-squares slope of peak on workers when the sample has at least SLOPE_MIN_POINTS points spanning two
 * worker counts, clamped to [SLOPE_MIN, SLOPE_MAX], else SLOPE_DEFAULT; the base is the p90 of what the slope leaves of
 * each peak, `max(0, peakRss − slope × jobs)`. The peak barely moves with the workers, so a run granted few of them does
 * not raise the price of the next.
 *
 * PYTHON_CLASS is priced by the worker, with no base: PYTHON_FIRST_PRICE until SLOPE_MIN_POINTS runs of the class, unit
 * or batch, were recorded from LIMIT_VERSION on (`"first"`), then the p90 of their peak per worker (`"class"`).
 */
export function priceFor(footprints, { kind, shape = null, cls: given, files = null } = {}) {
    const usable = (f) => f && Number.isFinite(f.peakRss) && f.peakRss > 0 && Number.isFinite(f.jobs) && f.jobs > 0;
    const of = (k, keep = () => true) => footprints.filter((f) => f?.kind === k && usable(f) && keep(f)).slice(-FOOTPRINTS_USED);
    // The class read from the whole command at submit, when known: a long shape may have lost the paths classOf reads.
    const cls = given !== undefined ? given : classOf(shape);
    if (cls === PYTHON_CLASS) {
        const runs = footprints.filter((f) => usable(f) && f.class === PYTHON_CLASS && f.sv >= LIMIT_VERSION).slice(-FOOTPRINTS_USED);
        if (runs.length < SLOPE_MIN_POINTS) return { base: 0, slope: PYTHON_FIRST_PRICE, measured: 0, from: "first" };
        return { base: 0, slope: p90(runs.map((f) => f.peakRss / f.jobs)), measured: runs.length, from: "class" };
    }
    let sample = [], from = "default";
    const mine = shape ? of(kind, (f) => f.shape === shape) : [];
    const sameClass = cls ? of(kind, (f) => classOfFootprint(f) === cls) : [];
    const bucket = cls === "files" ? filesBucket(files ?? filesIn(shape)) : null;
    const alike = bucket == null ? [] : of(kind, (f) => classOfFootprint(f) === cls && filesBucket(f.files ?? filesIn(f.shape)) === bucket);
    if (mine.length >= SHAPE_MIN) { sample = mine; from = "shape"; }
    else if (alike.length >= SLOPE_MIN_POINTS) { sample = alike; from = "files"; }
    else if (sameClass.length >= SHAPE_MIN) { sample = sameClass; from = "class"; }
    else if (cls === "files") from = "default";
    else if (of(kind).length) { sample = of(kind); from = "kind"; }
    else if (kind === "batch") return { ...priceFor(footprints, { kind: "unit" }), measured: 0 };
    if (!sample.length) return { base: BASE_DEFAULT, slope: SLOPE_DEFAULT, measured: 0, from };
    const fitted = from === "files" ? null : fitSlope(sample), slope = fitted == null ? SLOPE_DEFAULT : Math.min(SLOPE_MAX, Math.max(SLOPE_MIN, fitted));
    return { base: p90(sample.map((f) => Math.max(0, f.peakRss - slope * f.jobs))), slope, measured: sample.length, from };
}

/** The price of a run of a kind and shape from this queue's footprints file (see `priceFor`). */
export const priceIn = (kind, shape, dir = slotDir(), cls = undefined, files = null) => priceFor(readFootprints(dir), { kind, shape, cls, files });

/** The footprints read so far, per file: what was parsed, up to which byte, and the bytes just before it. */
// state: cache
const footprintCache = new Map();
/** How much of the footprints file is read at once, so a long history never sits in memory as one text. */
const FOOTPRINT_CHUNK = 64 * 1024;
const parseLine = (l) => { try { return JSON.parse(l) || null; } catch { return null; } };

/** Every parsable line of the footprints file, oldest first. A waiting run asks for it once per queued job on every
 *  poll, so what was parsed is kept and only lines added since are read; a file that was replaced, cut or rewritten is
 *  read again from its start. The caller must not change what it is given. */
export function readFootprints(dir) {
    const file = path.join(dir, "footprints.jsonl");
    let fd;
    try { fd = fs.openSync(file, "r"); } catch { footprintCache.delete(file); return []; }
    try {
        const st = fs.fstatSync(fd), old = footprintCache.get(file);
        if (old && old.ino === st.ino && old.size === st.size && old.mtimeMs === st.mtimeMs) return old.all;
        const bytes = (from, to) => { const b = Buffer.alloc(to - from); return b.subarray(0, fs.readSync(fd, b, 0, b.length, from)); };
        const added = old && old.ino === st.ino && st.size > old.size && bytes(old.at - old.before.length, old.at).equals(old.before);
        const lines = added ? old.lines : [];
        let at = added ? old.at : 0, rest = Buffer.alloc(0);
        for (let pos = at; pos < st.size;) {
            const got = bytes(pos, Math.min(st.size, pos + FOOTPRINT_CHUNK));
            if (!got.length) break;
            pos += got.length;
            rest = Buffer.concat([rest, got]);
            const end = rest.lastIndexOf(10) + 1;
            for (const l of rest.toString("utf8", 0, end).split("\n")) { const f = l && parseLine(l); if (f) lines.push(f); }
            at += end;
            rest = Buffer.from(rest.subarray(end));
        }
        // A last line with no newline yet is given out but not kept: the next read takes it whole.
        const last = rest.length ? parseLine(rest.toString("utf8")) : null;
        const all = last ? [...lines, last] : lines;
        footprintCache.set(file, { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, at, before: bytes(Math.max(0, at - 64), at), lines, all });
        return all;
    } catch { return []; }
    finally { fs.closeSync(fd); }
}

/** The last FOOTPRINTS_USED footprints of a kind. */
const footprintsOf = (kind, dir) => readFootprints(dir).filter((f) => f.kind === kind).slice(-FOOTPRINTS_USED);

/** How long a run of a kind usually takes: the p90 of its measured runs' durations, or null with none. */
export const usualMsFor = (kind, dir = slotDir()) => p90(footprintsOf(kind, dir).map((f) => f.durationMs));

/** A job's wall-clock cap when it asked for none: the longer of TIME_CAP_MIN_MS and TIME_CAP_FACTOR × its kind's usual. */
export const timeCapFor = (kind, dir = slotDir()) => kind === "short" ? SHORT_CAP_MS : Math.max(TIME_CAP_MIN_MS, TIME_CAP_FACTOR * (usualMsFor(kind, dir) ?? 0));

/** What the bench's ledger says is on its way but not yet in free memory: browsers a sweep just admitted. Test runs'
 *  own entries are left out: the queue counts them itself, from what each holds now (`promisedBy`). Never throws. */
function benchComing() {
    try { return notYetResident(ledger().filter((e) => e.kind !== "tests")); } catch { return 0; }
}

/** What running jobs planned and do not hold yet: each one's price at its workers (the price it was granted with), less its process tree's memory now. */
export function promisedBy(running, resident = residentOf()) {
    return running.reduce((a, j) => a + Math.max(0, (j.jobs ? priceAt(priceOfSizing(j.sizing), j.jobs) : 0) - resident(j)), 0);
}
/** Whether `j` ended by a signal the queue did not send — `lost`, or `done` with no exit code — inside the last
 *  SIGNAL_COOLOFF_MS. Those ended because something outside killed them, and what killed them may kill the next. */
const diedBySignal = (j, now = Date.now()) => (j.state === "lost" || (j.state === "done" && j.exit == null)) && j.endedAt != null && now - Date.parse(j.endedAt) < SIGNAL_COOLOFF_MS;

/** A job's process tree's real footprint (compressed and swapped pages included), from one process table per pass. */
function residentOf() {
    let table = null;
    return (j) => { try { table ??= processTable(); return j.pid ? treeFootprint(table, j.pid) : 0; } catch { return 0; } };
}

/** The memory reading admission is made from (injected in tests, which may also fix `price` or `perWorker` and `cap` for every
 *  kind): free memory, what the bench admitted and has not started, the machine's total and cores. One reading per pass; each start in the pass is counted against it. */
const readMemory = () => ({ available: availableMemory(), coming: benchComing(), total: os.totalmem(), cores: os.cpus().length });
/** A job's worker cap: its kind's cap under the reading, no more than its command allows (`workerCap`, recorded at
 *  submit from the files and `--jobs`/`--test-concurrency` ceiling runShape read). A record from before that field
 *  keeps its kind's cap. */
const workerCapOf = (job, cap) => Math.max(1, Math.min(cap, job.workerCap ?? Infinity));
/** The fewest workers a job of `kind` with this effective `cap` needs to start beside another run: its kind's minimum,
 *  clamped to the cap and never below 1, so a one-file run with a floor of 1 starts beside another run. */
const floorOf = (kind, cap, full = false) => Math.max(1, Math.min(full ? FULL_MIN_WORKERS : minWorkersFor(kind), cap));
/** Whether the laptop leaves a queued full suite waiting for the box: its hold is in force and it is not yet
 *  FULL_AGE_MS old. A hold nobody renewed is over, so a dead waiter cannot keep one. */
const isHeld = (job, now) => job.hold != null && Date.parse(job.hold.until) > now && now - Date.parse(job.submittedAt) < FULL_AGE_MS;
/** A unit price is floored so its one-worker booking is never below what a node:test tree measures (`UNIT_ONE_WORKER_MIN`); base carries whatever the slope leaves. */
const floorUnit = (price) => ({ ...price, base: Math.max(price.base, Math.max(0, UNIT_ONE_WORKER_MIN - price.slope)) });
/** A job's price (`{ base, slope, measured, from }`) and worker cap, measured from the footprints. */
const readKind = (job, m, dir) => { const p = priceIn(job.kind, job.shape, dir, job.class, job.files); return { ...(job.kind === "unit" ? floorUnit(p) : p), cap: capFor(job.kind, m.cores ?? os.cpus().length) }; };
/** A test's injected figure as a price: `price`, or `perWorker` (a base of 0 and that a worker). */
const injected = (k) => ({ ...(k.price ?? { base: 0, slope: k.perWorker }), cap: k.cap });
/** A job's price and cap under a reading: injected by `deps.kind` or the reading itself in tests, else measured; the
 *  cap is no more than the job's command allows (`workerCapOf`). */
const sizingFor = (job, m, dir, deps) => {
    if (job.kind === "short") return { base: SHORT_MEMORY_BYTES, slope: 0, measured: 0, from: "fixed", cap: 1 };
    const k = deps.kind ? deps.kind(job.kind) : m.price || m.perWorker ? m : null;
    const sizing = k ? injected(k) : readKind(job, m, dir);
    return { ...sizing, cap: workerCapOf(job, sizing.cap) };
};

/**
 * Whether a job of `kind` may start now, and with how many workers. `room` is free memory less the reserve, less what
 * the bench admitted and what running runs planned and do not hold yet; `workers` is what the running runs have.
 * With nothing running a job without `want` always starts (at least one worker); else it needs its minimum in memory
 * and in the worker cap (`floor` when given: the job's kind minimum clamped to its command's effective cap, else the
 * kind's minimum). A job that declares `want` workers (batch) needs exactly that many in both, even alone, gets
 * exactly that many, and waits while `batches` batch jobs run (at most one). A `short` job gets exactly one worker
 * when its single-worker price fits the room, with no alone-starts exemption, and waits while `shorts` short jobs
 * run (at most one). A `full` unit suite never starts under its floor, alone or not. `price` is `{ base, slope }`: the most workers is the largest w with base + slope × w within `room`. Returns `{ jobs }` or `{ jobs: 0, why }`.
 */
export function admit({ kind, running, workers, room, price, cap, floor = 0, maxRuns = MAX_RUNS, maxWorkers, want = 0, batches = 0, shorts = 0, full = false }) {
    const left = Math.max(0, maxWorkers - workers), fit = fitIn(price, room);
    if (kind === "short") {
        if (shorts) return { jobs: 0, why: "a short build or type check runs already (at most one)" };
        if (running >= maxRuns) return { jobs: 0, why: `${running} run${running === 1 ? "" : "s"} at once already (at most ${maxRuns})` };
        if (left < 1) return { jobs: 0, why: `the running runs have ${workers} of ${maxWorkers} workers` };
        if (priceAt(price, 1) > room) return { jobs: 0, why: `memory: ${fmtBytes(Math.max(0, room))} above the reserve, a short build or type check takes ~${fmtBytes(priceAt(price, 1))}` };
        return { jobs: 1 };
    }
    if (!running && !want && !(full && fit < floor)) return { jobs: Math.max(1, Math.min(cap, left, fit)) };
    if (kind === "batch" && batches) return { jobs: 0, why: "a batch job runs already (at most one)" };
    if (running >= maxRuns) return { jobs: 0, why: `${running} run${running === 1 ? "" : "s"} at once already (at most ${maxRuns})` };
    const min = want || floor || minWorkersFor(kind);
    const needs = full && min === FULL_MIN_WORKERS ? "a full suite needs three workers; " : "";
    if (left < min) return { jobs: 0, why: `${needs}the running runs have ${workers} of ${maxWorkers} workers` };
    if (fit < min) return { jobs: 0, why: `${needs}memory: ${fmtBytes(Math.max(0, room))} above the reserve, ${min} workers take ~${fmtBytes(priceAt(price, min))}` };
    return { jobs: want || Math.min(cap, left, fit) };
}

/** Put a granted job in the bench's ledger as kind `tests`, with the memory its workers will take, so a sweep counts
 *  it before its workers are up (memory-budget.mjs's notYetResident). Dropped once its process is gone. Never throws. */
function joinBench(job) {
    try { register({ kind: "tests", pid: job.pid, ticket: job.ticket, repo: job.clone, cmd: cmdText(job.cmd), planned: priceAt(priceOfSizing(job.sizing), job.jobs) }); } catch { /* the bench sees it through free memory */ }
}
const leaveBench = (job) => { try { if (job.pid) unregister(job.pid); } catch { /* dropped when the pid dies */ } };

/** The clone, head and working-tree hash a job runs at; `dirty` is null for a clean tree. Never throws. */
export function treeState(cwd) {
    const git = (args, enc = "utf8") => { try { return execFileSync("git", args, { cwd, encoding: enc, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 ** 2 }); } catch { return null; } };
    const clone = git(["rev-parse", "--show-toplevel"])?.trim() ?? cwd;
    const head = git(["rev-parse", "HEAD"])?.trim() ?? null;
    const diff = git(["diff", "HEAD", "--binary"], "buffer");
    const untracked = (git(["ls-files", "-o", "--exclude-standard", "-z"]) ?? "").split("\0").filter(Boolean);
    if (!diff?.length && !untracked.length) return { clone, head, dirty: null };
    const h = createHash("sha256").update(diff ?? "");
    for (const f of untracked.sort()) {
        h.update(`\0${f}\0`);
        try { const p = path.join(clone, f), st = fs.statSync(p); h.update(st.size > 8 * 1024 ** 2 ? `${st.size}:${st.mtimeMs}` : fs.readFileSync(p)); } catch { /* gone */ }
    }
    return { clone, head, dirty: h.digest("hex").slice(0, 16) };
}

/** The part of `env` a detached job is given: the names above, without anything named like a secret. */
export function jobEnv(env = process.env) {
    return Object.fromEntries(Object.entries(env).filter(([k]) => !SECRET.test(k) && (ENV_NAMES.includes(k) || ENV_PREFIXES.some((p) => k.startsWith(p)))));
}

const readState = (dir) => { try { const s = JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")); return Array.isArray(s?.jobs) ? s : { jobs: [] }; } catch { return { jobs: [] }; } };
function writeState(dir, state) {
    const file = path.join(dir, "queue.json"), tmp = `${file}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file);
}

/** The queue folder's script-version floor: a plain non-negative integer, separate from queue.json because an old copy
 *  rewrites queue.json without reading it. */
const FLOOR_FILE = "script-version";

// Queue folders whose unreadable or malformed floor has been named, once per process and folder.
const floorWarned = new Set();

/** The floor stored in `dir`: 0 when the file is missing (silently), unreadable or not a usable non-negative integer
 *  (one warning per folder per process). A missing, unreadable or malformed floor never blocks a run. */
export function readFloor(dir, warn = console.error) {
    const file = path.join(dir, FLOOR_FILE);
    const warnOnce = (why) => { if (floorWarned.has(dir)) return; floorWarned.add(dir); warn(`test-slot: ${why}; treating the floor as 0`); };
    let text;
    try { text = fs.readFileSync(file, "utf8"); }
    catch (e) {
        if (e?.code === "ENOENT") return 0;
        warnOnce(`the queue's script-version floor at ${file} cannot be read (${e?.message ?? e})`);
        return 0;
    }
    const t = text.trim(), n = /^\d+$/.test(t) ? Number(t) : NaN;
    if (!Number.isSafeInteger(n)) {
        warnOnce(`the queue's script-version floor at ${file} is not a non-negative integer (${JSON.stringify(text.slice(0, 40))})`);
        return 0;
    }
    return n;
}

/** The line a copy below the queue's floor prints instead of queueing: this copy's version, the floor, and the one
 *  command that updates the copy (merge main, not a re-clone). */
export const versionRefusal = (floor, own = SCRIPT_VERSION) =>
    `this copy of scripts/test-slot.mjs is version ${own}, below the queue's script-version floor of ${floor}: at least version ${floor} is required. Update it with \`git fetch origin && git merge origin/main\` (merge main into this clone, do not re-clone), then retry.`;

/** Why this copy may not send or queue anything: its version is below the queue's floor. Null when it is not. */
export const floorRefusal = (dir = slotDir(), warn = console.error) => {
    const floor = readFloor(dir, warn);
    return floor > SCRIPT_VERSION ? versionRefusal(floor) : null;
};

/** Whether the working tree's `scripts/test-slot.mjs` equals origin/main's: null when it does, else why not. */
export function copyAtMain(repo = REPO, run = execFileSync) {
    try {
        run("git", ["-C", repo, "diff", "--quiet", "origin/main", "--", "scripts/test-slot.mjs"], { stdio: ["ignore", "ignore", "pipe"] });
        return null;
    } catch (e) {
        if (e?.status === 1) return `scripts/test-slot.mjs in ${repo} differs from origin/main's; merge main first and run raise-floor from a copy at main`;
        const why = e?.stderr != null && String(e.stderr).trim() ? String(e.stderr).trim() : e?.message ?? String(e);
        return `could not check scripts/test-slot.mjs against origin/main (git diff --quiet origin/main -- scripts/test-slot.mjs): ${why}`;
    }
}

/** The line `raise-floor` prints: the old and new floor, or that the floor stays and nothing was written. */
export const raiseFloorLine = (r, version = SCRIPT_VERSION) =>
    r.written ? `test-slot: script-version floor ${r.old} -> ${r.now}` : `test-slot: script-version floor stays ${r.old} (this copy is version ${version}): nothing written`;

/** Raise the queue's script-version floor to `version` (this copy's SCRIPT_VERSION), never lowering it, under the
 *  queue's lock and by tmp+rename. Runs only from a copy equal to origin/main's: a branch's bump must merge before it
 *  may refuse other lanes. Returns `{ old, now, written }`; when the check fails, `{ refused }` and nothing is written. */
export function raiseFloor({ dir = slotDir(), version = SCRIPT_VERSION, repo = REPO, run = execFileSync, warn = console.error } = {}) {
    const refused = copyAtMain(repo, run);
    if (refused) return { refused };
    fs.mkdirSync(dir, { recursive: true });
    return withFileLock(path.join(dir, "queue.lock"), () => {
        const old = readFloor(dir, warn);
        if (version <= old) return { old, now: old, written: false };
        const file = path.join(dir, FLOOR_FILE), tmp = `${file}.${process.pid}`;
        fs.writeFileSync(tmp, `${version}\n`);
        fs.renameSync(tmp, file);
        return { old, now: version, written: true };
    });
}

/** Every parsable line of the queue's prune archive, oldest first: one per pruned record. */
function readPruned(dir) {
    let lines = [];
    try { lines = fs.readFileSync(path.join(dir, "pruned.jsonl"), "utf8").split("\n").filter(Boolean); } catch { /* none yet */ }
    return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

/** Keep only the newest ARCHIVE_KEEP archive entries and logs: the archive is the last hour of prunes, not a second
 *  queue. Ticket names lead with the timestamp, so name order is age order for the logs. */
function boundArchive(dir) {
    const index = path.join(dir, "pruned.jsonl");
    try {
        const lines = fs.readFileSync(index, "utf8").split("\n").filter(Boolean);
        if (lines.length > ARCHIVE_KEEP) fs.writeFileSync(index, `${lines.slice(-ARCHIVE_KEEP).join("\n")}\n`);
    } catch { /* none yet */ }
    try {
        const adir = path.join(dir, ARCHIVE_DIR);
        const logs = fs.readdirSync(adir).filter((n) => n.endsWith(".log")).sort();
        for (const n of logs.slice(0, Math.max(0, logs.length - ARCHIVE_KEEP))) fs.rmSync(path.join(adir, n), { force: true });
    } catch { /* none yet */ }
}

// Queue folders already warned about, so one process names a stale writer once rather than on every read.
const staleWarned = new Set();

/** Name the stale writer behind a mark {@link staleStart} found, once per queue folder: its owner reaps this queue
 *  and, under a locale other than the one it wrote under, reads live jobs as gone — freeing slots a live suite holds
 *  while starving the tickets it abandons. Reaping is NOT skipped; the line only names the copy that must merge main. */
function warnStale(state, dir, warn = console.error) {
    if (staleWarned.has(dir)) return;
    const mark = staleWriter(state);
    if (!mark) return;
    staleWarned.add(dir);
    warn(`test-slot: ${mark.ticket}'s start time "${mark.started}" was written by a copy from before 2026-11-22, which compares start times as text: under a locale other than the one it wrote under it reaps live jobs and frees their slots. A copy older than #2294 also keeps only the newest ${KEEP_DONE} finished records, by submission order, so it deletes records and logs this copy keeps. Merge main in that clone (an old copy prints 0 for grep -c sameStart scripts/test-slot.mjs, and 0 for grep -c PRUNE_AGE_MS scripts/test-slot.mjs).`);
}

/** Queue folders whose lost-record line has been said, so one process names a loss once rather than on every read. */
const lostWarned = new Set();

/** Name a finished ticket the queue no longer holds, ONCE per folder: its footprint says it ended inside the hour and
 *  neither the records nor the archive account for it, so a copy that is not this one removed it. Only a copy older
 *  than #2294 prunes by submission order with no hour (2026-12-07: nine `wait`s found "no ticket"; 2026-12-08: a
 *  record eight minutes old was gone with its log). The exit code is untouched; the queue is reaped as ever. */
function warnLost(state, dir, warn = console.error) {
    if (lostWarned.has(dir)) return;
    const kept = new Set(state.jobs.map((j) => j.ticket));
    const archived = new Set(readPruned(dir).map((p) => p?.ticket));
    const now = Date.now();
    const lost = readFootprints(dir).slice(-LOST_FOOTPRINTS).find((f) => f?.ticket && f.at && !kept.has(f.ticket) && !archived.has(f.ticket) && now - Date.parse(f.at) < PRUNE_AGE_MS);
    if (!lost) return;
    lostWarned.add(dir);
    warn(`test-slot: the record of ticket ${lost.ticket}, which ended ${age(lost.at)} ago, is gone from the queue. A clone whose test-slot.mjs is older than #2294 deleted it: that copy keeps only the newest ${KEEP_DONE} finished records, by submission order, so a record that ended minutes ago can be deleted. Merge main in that clone. An old copy prints 0 for: grep -c PRUNE_AGE_MS scripts/test-slot.mjs`);
}

/** Tickets already named as written by an unversioned copy, so each is named once per process. */
const unversionedWarned = new Set();

/** Name each LIVE ticket written by a copy with no integer `sv` (one that predates the version check), once per
 *  process: that copy cannot refuse itself, so this one says so, naming the ticket and its clone. Nothing is refused,
 *  cancelled or signalled; the queue is reaped as ever. */
function warnUnversioned(state, dir, warn = console.error) {
    for (const j of state.jobs) {
        if (!["queued", "running"].includes(j.state) || Number.isInteger(j.sv) || unversionedWarned.has(j.ticket)) continue;
        unversionedWarned.add(j.ticket);
        warn(`test-slot: ticket ${j.ticket} (${j.state}) was written by an unversioned copy of scripts/test-slot.mjs, which predates the version check and will not notice the floor. Nothing is refused, cancelled or signalled. Merge main in ${j.clone ? home(j.clone) : "that clone"}.`);
    }
}

/** Run `fn(state)` with the queue locked, reaping dead holders and starting the head job on the way out. A queue
 *  holding a stale writer's mark is reaped as ever, after {@link warnStale} names it once. */
function withQueue(dir, fn, deps = {}) {
    fs.mkdirSync(dir, { recursive: true });
    return withFileLock(path.join(dir, "queue.lock"), () => {
        const state = readState(dir);
        warnStale(state, dir, deps.warn);
        warnLost(state, dir, deps.warn);
        warnUnversioned(state, dir, deps.warn);
        const out = fn(state);
        const reaped = reap(state, deps.probe, deps, dir);
        const started = startNext(state, dir, deps);
        writeState(dir, state);
        return { state, out, reaped, started };
    });
}

const defaultProbe = { alive, startTime, startTimeLocal };

/** This process's own process-group id, or null when `ps` cannot say; cached. */
let ownPgidCache;
export function ownPgid() {
    if (ownPgidCache !== undefined) return ownPgidCache;
    try {
        const out = execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LANG: "C", LC_ALL: "C" } }).trim();
        ownPgidCache = /^\d+$/.test(out) ? Number(out) : null;
    } catch { ownPgidCache = null; }
    return ownPgidCache;
}

/** Whether `pgid` may be signalled by this process: a positive integer group id, never 0, 1 or this process's own group. */
export function safePgid(pgid, selfPgid = ownPgid()) {
    return Number.isInteger(pgid) && pgid > 1 && pgid !== selfPgid;
}

/** Whether the process group `pgid` has any member. */
export function groupAlive(pgid) {
    if (!Number.isInteger(pgid) || pgid <= 1) return false;
    try { process.kill(-pgid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}
const groupAliveIn = (pgid, probe) => (typeof probe?.groupAlive === "function" ? !!probe.groupAlive(pgid) : groupAlive(pgid));

/** The member pids of process group `pgid`, excluding this process; `ps` first, `/proc` on Linux as a fallback. */
function groupMembers(pgid, self = process.pid) {
    if (!Number.isInteger(pgid) || pgid <= 1) return [];
    try {
        const out = execFileSync("ps", ["-A", "-o", "pid=,pgid=,comm="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, LANG: "C", LC_ALL: "C" } });
        const rows = out.split("\n").map((line) => { const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line); return m ? { pid: Number(m[1]), pgid: Number(m[2]), comm: m[3].trim() } : null; })
            .filter((r) => r && r.pgid === pgid && r.pid !== self && !/(^|\/)ps$/.test(r.comm))
            .map((r) => r.pid);
        if (rows.length) return rows;
    } catch { /* try /proc */ }
    if (process.platform === "linux") {
        try {
            const rows = [];
            for (const name of fs.readdirSync("/proc")) {
                if (!/^\d+$/.test(name) || Number(name) === self) continue;
                try {
                    const stat = fs.readFileSync(`/proc/${name}/stat`, "utf8");
                    const rest = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
                    if (Number(rest[2]) === pgid) rows.push(Number(name));
                } catch { /* exited */ }
            }
            return rows;
        } catch { /* no /proc */ }
    }
    return [];
}

/** All processes this process started and still knows of: same-group members, live descendants walked from `root`,
 *  and `known` pids still alive at the start identity recorded when first seen. Excludes `root` itself. */
function ownTreeMembers({ root = process.pid, pgid = process.pid, known = null, probe = defaultProbe } = {}) {
    const out = new Set(groupMembers(pgid, root));
    try {
        // The `ps` whose output built the table is itself a child of `root` and is already gone; only live pids count.
        for (const pid of treePids(processTable(), root)) if (pid !== root && alive(pid)) out.add(pid);
    } catch { /* the group list still names what it can */ }
    if (known) {
        for (const [pid, id] of known) {
            if (pid <= 1 || pid === root || !id) continue;
            if (procLive(pid, id.started, probe, id.startedKey, id.startedUtcKey)) out.add(pid);
        }
    }
    out.delete(root);
    return [...out];
}

/** Pin the live descendants of `root` into `known` with their start identities, so one that detaches after its
 *  parent dies is still found by pid when the stop rechecks the tree. */
function rememberTree(root = process.pid, known = null, deps = {}) {
    if (!known) return;
    let table;
    try { table = (deps.processTable ?? processTable)(); } catch { return; }
    for (const pid of treePids(table, root)) {
        if (pid === root || pid <= 1 || known.has(pid) || !alive(pid)) continue;
        let st = null;
        try { st = (deps.startTime ?? startTime)(pid); } catch { st = null; }
        if (st) known.set(pid, { started: st, startedKey: startKey(st), startedUtcKey: startKey(st) });
    }
}

/** End the processes this job started (its group, the tree from this pid, and `known` descendants): SIGTERM, then
 *  SIGKILL after `graceMs`, or SIGKILL at once when `sig` is "SIGKILL" (a memory stop, where a leaking tree must not
 *  get a grace second to grow further). The group's own leader must not signal `-pgid` (the same guard stopGroup uses
 *  refuses own-group targets), so it names the member pids instead. Returns whether any member was still there to stop. */
async function stopOwnGroup({ graceMs = KILL_GRACE_MS, pgid = process.pid, waitMs = 2_000, root = process.pid, known = null, probe = defaultProbe, sig = "SIGTERM" } = {}) {
    rememberTree(root, known);
    const list = () => ownTreeMembers({ root, pgid, known, probe });
    let members = list();
    if (!members.length) return false;
    for (const pid of members) { try { process.kill(pid, sig); } catch { /* gone */ } }
    if (sig === "SIGKILL") {
        const end = Date.now() + waitMs;
        while (Date.now() < end) {
            await sleep(25);
            members = list();
            if (!members.length) return true;
            for (const pid of members) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
        }
        return true;
    }
    const until = Date.now() + graceMs;
    while (Date.now() < until) {
        await sleep(25);
        members = list();
        if (!members.length) return true;
    }
    for (const pid of members) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
    const end = Date.now() + waitMs;
    while (Date.now() < end) {
        await sleep(25);
        if (!list().length) break;
    }
    return true;
}

/** Whether a record has ended (any state but queued/running, or an `endedAt` already written). */
const isEnded = (j) => j?.endedAt != null || (typeof j?.state === "string" && j.state !== "queued" && j.state !== "running");

/** The process-group id to signal for a record: its recorded `pgid`; an old detached record with no `pgid` is read as
 *  `pgid = pid` while LIVE (base spawned `__job` detached, so its pid was its group); an ended record is never
 *  signalled, and an old attached record with no `pgid` keeps its pid alone. */
function jobPgid(j) {
    if (j.pgid !== undefined && j.pgid !== null) return j.pgid;
    if (j.mode === "detached" && !isEnded(j)) return j.pid ?? null;
    return null;
}

/** Whether the recorded group is still the job's: if a process has pid == pgid, its start identity must match the
 *  record (a mismatch is a reused pid, skip); if none has pid == pgid and the group has members, a pid is not handed
 *  out again while a process group with that id is non-empty, so the members are the original ones. */
function recordGroupOk(j, probe = defaultProbe, pgid = j.pgid) {
    if (!Number.isInteger(pgid) || pgid <= 1) return false;
    if (probe.alive(pgid)) return procLive(pgid, j.started, probe, j.startedKey, j.startedUtcKey);
    return groupAliveIn(pgid, probe);
}

/** Snapshot the descendants of a live job's leader pid into the record's `tree`, each with its start identity, so a
 *  tree that outlives its job (timeout, cancel, cap stop) is still known by pid after its parent dies or it changes
 *  process group. Never touches a pid this record did not start. `deps.alive` stands in for the liveness probe. */
export function trackTree(j, deps = {}) {
    if (isEnded(j) || !Number.isInteger(j.pid) || j.pid <= 1 || j.pid === process.pid) return j.tree ?? [];
    let table;
    try { table = (deps.processTable ?? processTable)(); } catch { return j.tree ?? []; }
    const live = deps.alive ?? alive;
    const pids = treePids(table, j.pid).filter((p) => p !== j.pid && p > 1 && p !== process.pid && live(p));
    const known = new Map((j.tree ?? []).map((e) => [e.pid, e]));
    for (const pid of pids) {
        if (known.has(pid)) continue;
        let st = null;
        try { st = (deps.startTime ?? startTime)(pid); } catch { st = null; }
        if (st) known.set(pid, { pid, started: st, startedKey: startKey(st), startedUtcKey: startKey(st) });
    }
    if (known.size) j.tree = [...known.values()];
    return j.tree ?? [];
}

/** Whether any pid in a record's tracked `tree` is still alive at the start identity recorded for it. */
export function treeLive(j, probe = defaultProbe) {
    return (j.tree ?? []).some((e) => Number.isInteger(e?.pid) && e.pid > 1 && e.pid !== process.pid && e.pid !== j.pid
        && (e.started || e.startedKey) && procLive(e.pid, e.started, probe, e.startedKey, e.startedUtcKey));
}

/** Send `sig` to each live pid in a record's tracked `tree`, verifying its start identity. */
function signalTrackedTree(j, sig, deps = {}) {
    const signal = deps.signal ?? ((target, s) => process.kill(target, s));
    const probe = deps.probe ?? defaultProbe;
    let sent = false;
    for (const e of j.tree ?? []) {
        if (!Number.isInteger(e?.pid) || e.pid <= 1 || e.pid === process.pid || e.pid === j.pid) continue;
        if (!(e.started || e.startedKey)) continue;
        if (!procLive(e.pid, e.started, probe, e.startedKey, e.startedUtcKey)) continue;
        try { signal(e.pid, sig); sent = true; } catch { /* gone */ }
    }
    return sent;
}

/** Send `sig` to a job's RECORDED process group and its tracked tree pids. A record with no `pgid` is read as `pgid =
 *  pid` for an old detached record while live; an old attached record with no `pgid` is signalled by its recorded
 *  leader pid alone. An ended record or one whose group is known gone (`groupGoneAt`) is never signalled. Never a
 *  pattern, pid 0, 1 or this process's own group. Returns whether a signal was sent. */
export function signalJob(j, sig, deps = {}) {
    const signal = deps.signal ?? ((target, s) => process.kill(target, s));
    const selfPgid = deps.selfPgid ?? ownPgid();
    const probe = deps.probe ?? defaultProbe;
    if (isEnded(j) || j.groupGoneAt) return false;
    const pgid = jobPgid(j);
    if (pgid !== null) {
        let sent = false;
        if (safePgid(pgid, selfPgid) && recordGroupOk(j, probe, pgid)) {
            try { signal(-pgid, sig); sent = true; } catch { /* gone */ }
        }
        if (signalTrackedTree(j, sig, { signal, probe })) sent = true;
        return sent;
    }
    let sent = false;
    if (j.mode !== "detached" && Number.isInteger(j.pid) && j.pid > 1 && j.pid !== process.pid) {
        try { signal(j.pid, sig); sent = true; } catch { /* gone */ }
    }
    if (signalTrackedTree(j, sig, { signal, probe })) sent = true;
    return sent;
}

/** One stop path for every reason: SIGTERM to the recorded group once (noted as `termAt`), then SIGKILL `graceMs`
 *  after `termAt` if it is still around (noted as `killAt`). `kill` stands in for the signalling in tests. */
export function stopGroup(j, { now = Date.now(), graceMs = KILL_GRACE_MS, kill = signalJob, track = trackTree, trackDeps = {} } = {}) {
    const send = (sig) => { const ok = kill(j, sig); return ok !== false; };
    if (!j.termAt) {
        try { track?.(j, trackDeps); } catch { /* no snapshot; the group is still signalled */ }
        if (!send("SIGTERM")) return null;
        j.termAt = new Date(now).toISOString();
        return "SIGTERM";
    }
    if (!j.killAt && now - Date.parse(j.termAt) >= graceMs) {
        if (!send("SIGKILL")) return null;
        j.killAt = new Date(now).toISOString();
        return "SIGKILL";
    }
    return null;
}

/** Whether anything of a running record is left: its recorded process group if it has one (a dead leader with living
 *  members still counts), else its leader pid. An old detached record with no pgid reads its pid as its group. */
const remains = (j, probe = defaultProbe) => {
    if (j.groupGoneAt) return false;
    const tree = treeLive(j, probe);
    const pgid = jobPgid(j);
    if (pgid !== null) {
        if (!Number.isInteger(pgid) || pgid <= 1) return tree;
        if (probe.alive?.(pgid) && procLive(pgid, j.started, probe, j.startedKey, j.startedUtcKey) === false) return tree;
        return groupAliveIn(pgid, probe) || tree;
    }
    return procLive(j.pid, j.started, probe, j.startedKey, j.startedUtcKey) || tree;
};
const mins = (ms) => `${Math.round(ms / 60_000)} min`;
/** Why a job stopped at its cap, for the log and the runner's message: short builds and type checks are over-cap. */
export const capStopReason = (j) => (j.kind === "batch" ? "split the work into chunk jobs" : j.kind === "short" ? "a short build or type check is stopped over its 2 min cap and is not requeued" : "submit with --max-time <minutes> if it needs longer");

/**
 * Stop a running job past its cap (`capMs` from its grant, else `cap`): SIGTERM once, noted in its log and as `termAt`, then
 * SIGKILL to what is left `graceMs` later. `kill` stands in for the signalling in tests.
 */
export function enforceCap(j, { now = Date.now(), graceMs = KILL_GRACE_MS, kill = signalJob, cap = null } = {}) {
    if (j.state !== "running") return;
    j.capMs ??= cap;
    if (!j.capMs) return;
    const ran = now - new Date(j.grantedAt).getTime();
    if (!j.termAt && ran >= j.capMs) {
        if (stopGroup(j, { now, graceMs, kill }) === "SIGTERM" && j.log) {
            try { fs.appendFileSync(j.log, `\ntest-slot: stopped after ${mins(ran)}, past its cap of ${mins(j.capMs)}; ${capStopReason(j)}\n`); } catch { /* no log */ }
        }
    } else if (j.termAt && !j.killAt && now - new Date(j.termAt).getTime() >= graceMs) {
        stopGroup(j, { now, graceMs, kill });
    }
}

/** Who wrote a record's end, so the next silent abandon has an author: this process, and the script copy it is running
 *  (a clone can hold a stale copy, and it is that copy's reap which has to be named). */
const reaper = (at) => ({ pid: process.pid, script: SELF, at });

/** Mark what has died: a running job whose process is gone is `lost` (`timedout` when its cap stopped it), a queued
 *  attached one whose runner is gone is `abandoned`. A running job past its cap is stopped first (`enforceCap`); one
 *  granted with no cap (by a copy from before the cap, in this clone or an older one) gets its kind's default. Then
 *  keep only the last finished jobs, deleting the logs of the rest. Returns the reaped records. */
export function reap(state, probe, deps = {}, dir = slotDir()) {
    const now = new Date().toISOString(), reaped = [];
    const nowMs = Date.parse(now);
    probe ??= defaultProbe;
    const selfPgid = deps.selfPgid ?? ownPgid();
    const kill = deps.kill ?? ((j, sig) => signalJob(j, sig, { ...deps, selfPgid, probe }));
    const leader = (j) => {
        if (!Number.isInteger(j.pid) || j.pid <= 1) return "dead";
        if (!probe.alive(j.pid)) return "dead";
        return procLive(j.pid, j.started, probe, j.startedKey, j.startedUtcKey) ? "match" : "mismatch";
    };
    const end = (j, state) => {
        Object.assign(j, { state, endedAt: now, exit: null, reapedBy: reaper(now), groupGoneAt: j.groupGoneAt ?? now });
        try { (deps.leaveBench ?? leaveBench)(j); } catch { /* dropped when the pid dies */ }
        reaped.push(j);
    };
    for (const j of state.jobs) {
        // A `lost` a REAP wrote is not a death certificate: the record keeps the pid and the start, so a read that finds
        // the process alive at that start has found a foreign reader's mistake (a copy from another locale or zone, the
        // 2026-11-29 shape). Left lost, its memory counts as free and the queue admits underneath a live suite, so put
        // it back and re-join the bench (an upsert by pid). A `finish`-written lost carries `durationMs`: that is the
        // runner's own report of the end, and is never restored.
        if (j.state === "lost" && j.durationMs === undefined && procLive(j.pid, j.started, probe, j.startedKey, j.startedUtcKey)) {
            Object.assign(j, { state: "running" });
            delete j.endedAt; delete j.exit; delete j.groupGoneAt;
            (deps.joinBench ?? joinBench)(j);
            continue;
        }
        if (j.state === "running") {
            enforceCap(j, { now: nowMs, graceMs: deps.killGraceMs, kill, cap: j.capMs ? null : (deps.timeCap ?? timeCapFor)(j.kind, dir) });
            const pgid = jobPgid(j);
            if (pgid === null) {
                if (!procLive(j.pid, j.started, probe, j.startedKey, j.startedUtcKey)) {
                    const tree = treeLive(j, probe);
                    if (tree) {
                        if (!j.stopState && !j.termAt) j.stopState = "lost";
                        stopGroup(j, { now: nowMs, graceMs: deps.killGraceMs, kill });
                        if (j.killAt && !treeLive(j, probe)) end(j, j.stopState ?? "timedout");
                    } else end(j, j.stopState ?? (j.termAt ? "timedout" : "lost"));
                }
                continue;
            }
            const who = leader(j);
            if (who === "mismatch") { j.groupGoneAt ??= now; end(j, j.stopState ?? (j.termAt ? "timedout" : "lost")); continue; }
            const members = groupAliveIn(pgid, probe);
            if (!members && !treeLive(j, probe)) { j.groupGoneAt ??= now; end(j, j.stopState ?? (j.termAt ? "timedout" : "lost")); continue; }
            if (who === "dead") {
                // No process has pid == pgid, yet the group or the tracked tree has members: these are the original
                // members (a SIGKILLed leader's children, or a descendant that changed group). Stop them by pid.
                if (!j.stopState && !j.termAt) j.stopState = "lost";
                stopGroup(j, { now: nowMs, graceMs: deps.killGraceMs, kill });
                if (j.killAt && !groupAliveIn(pgid, probe) && !treeLive(j, probe)) end(j, j.stopState ?? "timedout");
                continue;
            }
            // leader alive and matching, group alive: still running (cap/SIGTERM cleanup progresses above)
            continue;
        }
        if (j.state === "queued" && j.mode === "attached" && !procLive(j.by.pid, j.by.started, probe, j.by.startedKey, j.by.startedUtcKey)) {
            end(j, "abandoned");
            continue;
        }
        // An ended record is never signalled again: its group may have ended and the id been reused. A read that
        // finds the group empty records that once (`groupGoneAt`); an ended record without one is left alone.
        const pgid = jobPgid(j);
        if (pgid !== null && !j.groupGoneAt && !groupAliveIn(pgid, probe)) j.groupGoneAt = now;
    }
    // Prune by END, not by submission order (a long job submitted first is the newest record when it finishes), and
    // never a record that ended within PRUNE_AGE_MS: this very pass may have marked it (a reaped `lost`), and its
    // waiter has to be able to read it. A record with no `endedAt` counts as old.
    const ended = (j) => { const t = Date.parse(j.endedAt ?? ""); return Number.isNaN(t) ? 0 : t; };
    const done = state.jobs.filter((j) => !["queued", "running"].includes(j.state));
    const beyond = [...done].sort((a, b) => ended(a) - ended(b)).slice(0, Math.max(0, done.length - KEEP_DONE));
    for (const j of beyond) {
        if (nowMs - ended(j) < PRUNE_AGE_MS) continue;
        // The record goes; its LOG is moved to the archive and indexed, not deleted. A ticket pruned a moment before
        // its waiter arrives still has its ending to read, and a record that vanishes with no archive line is what
        // warnLost names as a foreign prune rather than this copy's own.
        try {
            const adir = path.join(dir, ARCHIVE_DIR);
            fs.mkdirSync(adir, { recursive: true });
            if (j.log && fs.existsSync(j.log)) fs.renameSync(j.log, path.join(adir, `${j.ticket}.log`));
            fs.appendFileSync(path.join(dir, "pruned.jsonl"), `${JSON.stringify({ ticket: j.ticket, endedAt: j.endedAt ?? null, prunedBy: reaper(now), why: "end-order" })}\n`);
        } catch { /* the prune goes on */ }
        state.jobs.splice(state.jobs.indexOf(j), 1);
    }
    boundArchive(dir);
    return reaped;
}

/** Start every queued job that is admissible (`admit`): queued short jobs first, then queued jobs in submit order,
 *  with any batch job that has waited BATCH_AGE_MS, then the remaining batch jobs in queue order. An attached one is
 *  GRANTED (its runner sees it and goes), a detached one is spawned. Each start is counted against the same reading
 *  before the next is judged. A full suite held for the box is passed over; one that has waited FULL_AGE_MS and does
 *  not fit stops the later jobs, but only when it would fit once every running job has ended: else waiting for them
 *  gets it nothing. Records why each job left waiting waits (`job.why`), and the first one's reason (`state.waiting`). `deps.now` (function or
 *  ms) is the clock used to judge a batch job's age. Returns the started records. */
export function startNext(state, dir, deps = {}) {
    const queued = state.jobs.filter((j) => j.state === "queued");
    state.waiting = null;
    // A pass may end before it judges a job: what an earlier pass said of it is no longer known to hold.
    // `fits` is what the pass says of a full suite's room here; one it never reaches does not start either (placeWaiting).
    for (const j of queued) { delete j.why; if (j.full || j.part) j.fits = false; }
    if (!queued.length) return [];
    const running = state.jobs.filter((j) => j.state === "running");
    const m = (deps.memory ?? readMemory)();
    const maxRuns = deps.maxRuns ?? (Number(process.env.TEST_SLOT_MAX_RUNS) || MAX_RUNS), maxWorkers = maxWorkersFor(m.cores ?? os.cpus().length);
    const above = m.available - (m.coming ?? 0) - RESERVE_FRAC * m.total;
    const resident = deps.resident ?? residentOf();
    let promised = promisedBy(running, resident), workers = running.reduce((a, j) => a + (j.jobs ?? 0), 0);
    const started = [];
    let behind = null;
    let batches = running.filter((j) => j.kind === "batch").length, shorts = running.filter((j) => j.kind === "short").length;
    const now = typeof deps.now === "function" ? deps.now() : deps.now ?? Date.now();
    const aged = (j) => j.kind === "batch" && now - Date.parse(j.submittedAt) >= BATCH_AGE_MS;
    const cooled = state.jobs.find((j) => diedBySignal(j));
    for (const job of [
        ...queued.filter((j) => j.kind === "short"),
        ...queued.filter((j) => j.kind !== "short" && (j.kind !== "batch" || aged(j))),
        ...queued.filter((j) => j.kind === "batch" && !aged(j)),
    ]) {
        // A run killed by a signal is not room: one run at a time until the wave has passed, so a wave of kills cannot
        // become a wave of starts (on 2026-11-28 a pkill killed four runs and the queue started four in nine seconds).
        if (cooled && running.length) { state.waiting ??= { ticket: job.ticket, why: `a run ended by a signal ${age(cooled.endedAt)} ago; one run at a time until it settles` }; job.why = state.waiting.why; break; }
        const k = sizingFor(job, m, dir, deps);
        const room = above - promised;
        const floor = job.kind === "batch" ? job.want ?? 1 : floorOf(job.kind, k.cap, job.full);
        const a = admit({ kind: job.kind, running: running.length, workers, room, price: k, cap: k.cap, floor, maxRuns, maxWorkers, want: job.kind === "batch" ? job.want ?? 1 : 0, batches, shorts, full: !!job.full });
        if (job.full || job.part) job.fits = a.jobs > 0;
        if (job.full && isHeld(job, now)) { job.why = "held for the box, where it should finish first"; state.waiting ??= { ticket: job.ticket, why: job.why }; continue; }
        // An aged batch that does not fit is passed over too, not a barrier: later jobs are still judged and it stays
        // queued for the next pass.
        if (!a.jobs) {
            state.waiting ??= { ticket: job.ticket, why: a.why };
            job.why = a.why;
            if (running.length >= maxRuns) break;
            if (job.full && running.length && now - Date.parse(job.submittedAt) >= FULL_AGE_MS) {
                const freed = running.reduce((sum, j) => sum + resident(j), 0);
                if (priceAt(k, floor) <= above + freed) { behind = job.ticket; break; }
            }
            continue;
        }
        const grantedCap = typeof deps.memoryCap === "function" ? deps.memoryCap(k, a.jobs) : deps.memoryCap;
        const { limit } = atGrant(job.cmd, a.jobs);
        Object.assign(job, { state: "running", grantedAt: new Date().toISOString(), jobs: a.jobs, ...(limit != null ? { limit } : {}), capMs: capForGrant(job, dir, deps),
            memoryCap: Number.isFinite(grantedCap) && grantedCap > 0 ? grantedCap : memoryCapFor(k, a.jobs),
            sizing: { available: m.available, coming: (m.coming ?? 0) + promised, total: m.total, base: k.base, slope: k.slope, from: k.from ?? null, measured: k.measured ?? 0, runs: running.length + 1, workers: workers + a.jobs,
                ...(running.length === 0 && a.jobs < floor ? { alone: true, floor, room: Math.max(0, room) } : {}) } });
        if (job.mode === "attached") Object.assign(job, { pid: job.by.pid, started: job.by.started, startedKey: job.by.startedKey, ...(job.by.startedUtcKey ? { startedUtcKey: job.by.startedUtcKey } : {}), ...(job.by.pgid != null ? { pgid: job.by.pgid } : {}) });
        else Object.assign(job, (deps.spawnJob ?? spawnJob)(job, dir));
        (deps.joinBench ?? joinBench)(job);
        running.push(job);
        promised += priceAt(k, a.jobs);
        workers += a.jobs;
        if (job.kind === "batch") batches++;
        if (job.kind === "short") shorts++;
        started.push(job);
    }
    if (behind) for (const j of queued) if (j.state === "queued") j.why ??= `behind the full suite ${behind}, which has waited over ${mins(FULL_AGE_MS)} and starts next`;
    // The most runs each running job has shared the machine with, for its footprint.
    for (const j of running) j.peakRuns = Math.max(j.peakRuns ?? 1, running.length);
    return started;
}

/** Start a detached job: this script's `__job` in the ticket's cwd with the ticket's environment, in a process group
 *  of its own, so it outlives whoever started it and `cancel` stops all of it. */
function spawnJob(job, dir) {
    const child = spawn(process.execPath, [SELF, "__job", job.ticket], { cwd: job.cwd, env: { ...job.env, TEST_SLOT_DIR: dir, ...(process.env.TEST_SLOT_MAX_RUNS ? { TEST_SLOT_MAX_RUNS: process.env.TEST_SLOT_MAX_RUNS } : {}) }, detached: true, stdio: "ignore" });
    child.unref();
    // `started` and `startedKey` are the INHERITED-zone read: a copy from before #2207 compares `started` as text with
    // its own read, and one from #2207 on compares `startedKey` with its local read, so the writer's zone must be the
    // one written. The pin's key rides beside them, and is the only one a copy that has it compares.
    const local = startTimeLocal(child.pid);
    return { pid: child.pid, pgid: child.pid, started: local, startedKey: startKey(local), startedUtcKey: startKey(startTime(child.pid)) };
}

/**
 * Why a batch job declaring `want` workers is refused at submit, or null: more workers than the machine's cap, or, with
 * nothing running, more memory than the room above the reserve. Both are figures the submitter acts on by asking for
 * fewer; with something running the job queues and waits for both caps like any other.
 */
export function batchRefusal(state, want, dir, deps = {}, shape = null, cls = undefined) {
    const m = (deps.memory ?? readMemory)(), maxWorkers = maxWorkersFor(m.cores ?? os.cpus().length);
    if (want > maxWorkers) return `${want} workers is more than this machine's worker cap of ${maxWorkers} (its cores less two)`;
    if (state.jobs.some((j) => j.state === "running")) return null;
    const price = sizingFor({ kind: "batch", shape, class: cls }, m, dir, deps), room = m.available - (m.coming ?? 0) - RESERVE_FRAC * m.total;
    if (priceAt(price, want) <= room) return null;
    const most = fitIn(price, Math.max(0, room));
    return `${want === 1 ? "1 worker takes" : `${want} workers take`} ${fmtBytes(priceAt(price, want))} and, with nothing else running, the memory room is ${fmtBytes(Math.max(0, room))} above the reserve; ${most ? `ask for at most ${most}` : "not even one fits now: try later"}`;
}

/** Why a batch job asking for `maxTimeMs` is refused at submit, or null: longer than BATCH_TIME_CAP_MS, whose work
 *  must be split into separate chunk jobs. */
export const batchTimeRefusal = (maxTimeMs) => maxTimeMs != null && maxTimeMs > BATCH_TIME_CAP_MS
    ? `a batch job may run at most ${BATCH_TIME_CAP_MS / 60_000} minutes; split the work into chunks and submit each chunk as its own batch job`
    : null;

/** The cap a job gets at grant: what it asked for, else its kind's usual; a batch ticket submitted under
 *  BATCH_CAP_VERSION is at most BATCH_TIME_CAP_MS (older queued tickets keep theirs, so nothing waiting is shortened). */
const capForGrant = (job, dir, deps) => {
    const asked = job.maxTimeMs ?? (deps.timeCap ?? timeCapFor)(job.kind, dir);
    if (job.kind === "short") return Math.min(asked, SHORT_CAP_MS);
    return job.kind === "batch" && (job.sv ?? 0) >= BATCH_CAP_VERSION ? Math.min(asked, BATCH_TIME_CAP_MS) : asked;
};

/**
 * Put a job in the queue. A detached job with the same clone, command, head, working-tree hash and recorded environment
 * (`jobEnv`; and, for batch, the same declared workers) as one still QUEUED gets that one's ticket (`shared: true`): two
 * sessions asking for the same check get one run, with the longest `maxTimeMs` either asked for. A batch job
 * `batchTimeRefusal` or `batchRefusal` refuses is not queued: `{ refused }`, no ticket. A copy whose SCRIPT_VERSION is below the queue
 * folder's `script-version` floor is refused the same way before the queue is read or written. `maxTimeMs` replaces the
 * job's default cap (`timeCapFor`). `since` is an earlier ticket's `submittedAt`: the job takes that place again.
 * @param {{ cmd: string[], cwd?: string, kind?: "unit" | "e2e" | "batch", workers?: number, maxTimeMs?: number, mode?: "attached" | "detached", env?: object, dir?: string, deps?: object, tree?: object, runner?: object }} o
 */
export function submit({ cmd, cwd = process.cwd(), kind = "unit", workers = 1, maxTimeMs = null, mode = "detached", env = process.env, dir = slotDir(env), deps = {}, tree = treeState(cwd), runner = null, since = null }) {
    // A copy below the queue's floor refuses before reading or writing the queue: nothing queued, nothing reaped.
    const tooOld = floorRefusal(dir, deps.warn);
    if (tooOld) return { refused: tooOld, reaped: [] };
    if (shortCommandFor(cmd)) kind = "short";
    else if (kind === "short") return { refused: "a short job is classified by its exact command, not by --kind", reaped: [] };
    if (kind === "short") {
        if (workers !== 1) return { refused: "a short build or type check runs one worker", reaped: [] };
        if (maxTimeMs != null && maxTimeMs > SHORT_CAP_MS) return { refused: `a short build or type check may run at most ${SHORT_CAP_MS / 60_000} minutes; it is stopped over its cap and not requeued`, reaped: [] };
    }
    const timeRefused = kind === "batch" ? batchTimeRefusal(maxTimeMs) : null;
    if (timeRefused) return { refused: timeRefused, reaped: [] };
    // The environment a job will RUN with is part of what it is: two submits that differ only in E2E_MODEL run different
    // things, and sharing answered the second with the first's result (the join line only said "the same tree and
    // command"). `jobEnv` is the subset a detached job is actually given, secrets excluded; sorted, so the hash does not
    // depend on object order. A copy from before this key existed records the old one and no longer shares a queued job
    // with this one, and vice versa: dedupe across versions is given up rather than run the wrong model.
    const runEnv = JSON.stringify(Object.entries(jobEnv(env)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    const key = createHash("sha256").update(JSON.stringify([tree.clone, cmd, tree.head, tree.dirty, runEnv, ...(kind === "batch" ? ["batch", workers] : [])])).digest("hex").slice(0, 16);
    const ticket = `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-${randomBytes(3).toString("hex")}`;
    // The class is read from the WHOLE command: the shape is capped, and its tail may hold the test paths.
    const shape = shapeOf(cmd, tree.clone), cls = priceClass(cmd, classOf(shapeOf(cmd, tree.clone, Infinity)));
    // What the command names for a unit run: the files it runs and any explicit worker ceiling, so the grant is no
    // more workers than it can use. Unknown shapes carry neither field and are booked by the kind's cap and floor.
    const run = runShape(cmd, { cwd, kind });
    const workerCap = run.files == null && run.jobs == null ? null
        : Math.max(1, Math.min(capFor(kind, ((deps.memory ?? readMemory)()).cores ?? os.cpus().length), run.files ?? Infinity, run.jobs ?? Infinity));
    // `started` and `startedKey` are the INHERITED-zone read: a copy from before #2207 compares `started` as text with
    // its own local read, and one from #2207 on compares `startedKey` with its local read, so the writer's zone must be
    // the one written. `startedUtcKey` is the same instant under the pin, for copies that have it; one without falls
    // back to its inherited zone's read.
    const byStarted = (deps.startTime ?? startTime)(process.pid);
    const byLocal = (deps.startTimeLocal ?? startTimeLocal)(process.pid);
    const by = runner ?? { pid: process.pid, started: byLocal, startedKey: startKey(byLocal), startedUtcKey: startKey(byStarted) };
    const { out, reaped } = withQueue(dir, (state) => {
        const same = mode === "detached" && state.jobs.find((j) => j.state === "queued" && j.mode === "detached" && j.key === key);
        if (same) { if (maxTimeMs) same.maxTimeMs = Math.max(same.maxTimeMs ?? 0, maxTimeMs); return { job: same, shared: true }; }
        const refused = kind === "batch" ? batchRefusal(state, workers, dir, deps, shape, cls) : null;
        if (refused) return { refused };
        const job = { ticket, mode, kind, cmd, shape, ...(cls ? { class: cls } : {}), cwd, key, clone: tree.clone, head: tree.head, dirty: tree.dirty, by, state: "queued", sv: SCRIPT_VERSION, submittedAt: since ?? new Date().toISOString(),
            ...(boxJobFor({ cmd, cwd, kind }) === "unit" ? { full: true } : mode === "attached" && partNames({ cmd, cwd, repo: REPO, kind }) ? { part: true } : {}),
            ...(run.files != null ? { files: run.files } : {}), ...(workerCap != null ? { workerCap } : {}),
            ...(kind === "batch" ? { want: workers } : {}), ...(maxTimeMs ? { maxTimeMs } : {}),
            ...(mode === "detached" ? { env: jobEnv(env), log: path.join(dir, `${ticket}.log`) } : {}) };
        const later = since ? state.jobs.findIndex((j) => j.state === "queued" && j.submittedAt > since) : -1;
        if (later >= 0) state.jobs.splice(later, 0, job); else state.jobs.push(job);
        return { job, shared: false };
    }, deps);
    if (out.refused) return { refused: out.refused, reaped };
    return { ticket: out.job.ticket, shared: out.shared, reaped };
}

/** How a spawned command's own end is recorded: its exit code, or null when a signal ended it. A wrapper that exits
 *  128 for a signalled child still records null — the cool-off keys on the null, not on what the wrapper passed on. */
export function exitOf(code, signal) { return code ?? (signal ? null : 1); }

/** Mark a job ended with `exit` and start the next one. One its cap stopped ends `timedout`, with no footprint: its
 *  duration is the cap's, and would raise the next cap. One that ends with no exit code (a signal, not a result) ends
 *  `lost` inside its first second and `done` after, with no footprint either way: a run killed part-way measured what
 *  it held when it died, not what it costs. `state` names an end state an explicit stop passes (a signal before go
 *  ends `cancelled`), below a recorded `stopState` and above the derived one. `overCap` says the memory cap was hit
 *  during the stop grace: whatever the end state, no footprint, or a leak's peak would raise later prices and caps. */
export function finish(ticket, exit, { dir = slotDir(), deps = {}, peak = null, peakAtMs = null, queuePeakRss = null, memoryReadFailures = null, state = null, overCap = false } = {}) {
    let rec = null;
    withQueue(dir, (q) => {
        const j = q.jobs.find((x) => x.ticket === ticket);
        if (!j || j.state !== "running") return;
        const endedAt = new Date(), ranMs = endedAt - new Date(j.grantedAt);
        const signalled = exit == null && ranMs < SHORT_RUN_MS;
        const at = endedAt.toISOString();
        Object.assign(j, { state: j.stopState ?? state ?? (j.termAt ? "timedout" : signalled ? "lost" : "done"), exit, endedAt: at, durationMs: ranMs, groupGoneAt: j.groupGoneAt ?? at, ...(peak ? { peakRss: peak } : {}), ...(peak && peakAtMs != null ? { peakAtMs } : {}), ...(peak && queuePeakRss != null ? { queuePeakRss } : {}), ...(Number.isFinite(memoryReadFailures) ? { memoryReadFailures } : {}) });
        rec = j;
    }, deps);
    if (rec) (deps.leaveBench ?? leaveBench)(rec);
    if (rec?.kind === "short") {
        try { fs.appendFileSync(path.join(dir, "short-runs.jsonl"), `${JSON.stringify({ at: rec.endedAt, ticket: rec.ticket, waitMs: Date.parse(rec.grantedAt) - Date.parse(rec.submittedAt), durationMs: rec.durationMs, state: rec.state, exit: rec.exit, ...(rec.capMs ? { capMs: rec.capMs } : {}), ...(rec.shape ? { shape: rec.shape } : {}) })}\n`); } catch { /* unlogged */ }
    }
    if (!overCap && rec?.kind !== "short" && rec?.state === "done" && rec.exit != null && rec.peakRss && rec.durationMs >= MEASURE_MIN_MS && rec.jobs) {
        try { fs.appendFileSync(path.join(dir, "footprints.jsonl"), `${JSON.stringify({ at: rec.endedAt, kind: rec.kind, jobs: rec.jobs, peakRss: rec.peakRss, ...(rec.peakAtMs != null ? { peakAtMs: rec.peakAtMs } : {}), perWorker: Math.round(rec.peakRss / rec.jobs), ...(rec.shape ? { shape: rec.shape } : {}), ...((rec.class ?? classOf(rec.shape)) ? { class: rec.class ?? classOf(rec.shape) } : {}), ...(rec.files != null ? { files: rec.files } : {}), sv: SCRIPT_VERSION, runs: rec.peakRuns ?? 1, durationMs: rec.durationMs, exit: rec.exit, ...(rec.kind === "batch" && rec.durationMs > BATCH_OVERRUN_MS ? { overran: true } : {}), ticket })}\n`); } catch { /* unmeasured */ }
    }
    return rec;
}

/** Look at the queue (reaping and starting on the way, so a poll keeps it moving): the job, what runs, what is ahead
 *  of it, and why the first waiting job waits. */
export function look(ticket, { dir = slotDir(), deps = {} } = {}) {
    const { state, reaped, started } = withQueue(dir, () => undefined, deps);
    const job = state.jobs.find((j) => j.ticket === ticket) ?? null;
    const running = state.jobs.filter((j) => j.state === "running");
    const queued = state.jobs.filter((j) => j.state === "queued");
    return { job, running, ahead: job ? queued.indexOf(job) : -1, queued, why: state.waiting?.why ?? null, state, reaped, started };
}

const home = (p) => (p && p.startsWith(os.homedir()) ? `~${p.slice(os.homedir().length)}` : p);
const age = (iso, now = Date.now()) => { const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000)); return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`; };
const cmdText = (cmd) => cmd.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ").replace(process.execPath, "node").slice(0, 120);

/** The line a waiting runner prints: what runs, since when, why the queue waits, and how many are ahead. */
export function waitingLine({ job = null, running = [], ahead, why = null }, now = Date.now()) {
    const one = (r) => `pid ${r.pid} (${home(r.clone)}, ${cmdText(r.cmd)}, ${r.jobs} worker${r.jobs === 1 ? "" : "s"}, held ${age(r.grantedAt, now)})`;
    const who = running.length ? running.map(one).join(" and ") : "a slot to free";
    const own = job?.why && job.why !== why ? `; this run: ${job.why}` : "";
    return `test-slot: waiting for ${who}${why ? ` (${why})` : ""}; ${ahead} ahead of you${own}`;
}

/** What a grant's price was measured from, in words. */
const fromText = (z) => (z.from === "shape" ? `, from ${z.measured} run${z.measured === 1 ? "" : "s"} of this command` : z.from === "class" ? `, from ${z.measured} run${z.measured === 1 ? "" : "s"} of commands like this one` : z.from === "kind" ? `, from ${z.measured} run${z.measured === 1 ? "" : "s"} of this kind` : z.from === "first" ? `, a first price for Python test files until ${SLOPE_MIN_POINTS} runs are measured` : z.from === "fixed" ? ", fixed estimate for short build and type-check commands" : z.from === "default" ? ", unmeasured: the defaults" : "");

/** The line a granted run prints: its workers, the memory the run is priced at and the reading they came from; when the
 *  alone rule started it below its kind's floor, that too and the figures it could not meet; then, for a command the
 *  queue holds to its grant (`atGrant`), the command as it is run. */
export function grantLine(job) {
    const z = job.sizing, p = priceOfSizing(z), fixed = z.from === "fixed";
    const alone = z.alone ? `; started alone below its kind's ${z.floor}-worker floor: ${fmtBytes(z.room)} above the reserve, ${z.floor} workers take ~${fmtBytes(priceAt(p, z.floor))}; with nothing running it starts anyway` : "";
    const { cmd, limit } = atGrant(job.cmd, job.jobs);
    const as = limit == null ? "" : `\ntest-slot: runs as: ${cmdText(cmd)}`;
    return `test-slot: ${job.jobs} worker${job.jobs === 1 ? "" : "s"} (~${fmtBytes(priceAt(p, job.jobs))} for the run${fixed ? "" : `: ${p.base ? `${fmtBytes(p.base)} + ` : ""}${fmtBytes(p.slope)} a worker`}${fromText(z)}; ${fmtBytes(z.available)} available${z.coming ? `, ${fmtBytes(z.coming)} of it promised to bench browsers and other test runs starting up` : ""}, ${fmtBytes(RESERVE_FRAC * z.total)} reserved${z.runs > 1 ? `; run ${z.runs} at once, ${z.workers} workers between them` : ""}${alone})${as}`;
}

/** `--max-time`'s minutes as milliseconds: a whole number from 1 to MAX_TIME_MAX_MIN, else NaN. */
export const parseMaxTime = (minutes) => (/^\d+$/.test(String(minutes)) && minutes >= 1 && minutes <= MAX_TIME_MAX_MIN ? Number(minutes) * 60_000 : NaN);
/** `TEST_SLOT_MAX_TIME` (minutes) as milliseconds, or null when unset or not a valid `--max-time`. */
const maxTimeFromEnv = (env = process.env) => (env.TEST_SLOT_MAX_TIME ? parseMaxTime(env.TEST_SLOT_MAX_TIME) || null : null);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Interval before the next sample: MEMORY_SAMPLE_FAR_MS while the tree is under half its cap and grew less than
 *  MEMORY_GROWTH_NEAR since the previous sample; otherwise MEMORY_SAMPLE_NEAR_MS. */
export function memorySampleMs(previous, current, cap) {
    const half = Number.isFinite(cap) ? cap / 2 : Infinity;
    const grew = previous == null ? 0 : current - previous;
    return current < half && grew < MEMORY_GROWTH_NEAR ? MEMORY_SAMPLE_FAR_MS : MEMORY_SAMPLE_NEAR_MS;
}

/** Whether a platform has a real footprint reader, so a null reading from `footprintTable` is a failure; on
 *  RSS-only platforms null means RSS is the reading and is not failed. */
export function footprintReaderExpected(platform = process.platform) {
    return platform === "darwin" || platform === "linux";
}

/** Sample this process tree's real footprint (compressed and swapped pages included) with one footprint call for the
 *  whole tree, on `memorySampleMs`'s adaptive interval, recording descendants it sees into `track` (once each, with
 *  start identity) and, when `queueDir` is given, also summing every running queue job's tree from the same call.
 *  Returns a function giving `{ peakRss, peakAtMs, queuePeakRss, memoryReadFailures }`, the peak so far, the offset from
 *  `since` of the sample that set it, the sum of all running queue trees at that sample, and how many samples could
 *  not be read. A failed reading (or an RSS fallback where a footprint reader is expected) sets the next interval to
 *  MEMORY_SAMPLE_NEAR_MS until a reading succeeds, keeps the last good figure for the growth test, and is counted
 *  but never stored as lastOwn. When `cap` is set, `onCap` is called once with `{ peak, cap, atMs, queuePeakRss }` the
 *  first sample at or above it. The price reads `peakRss`. */
export function samplePeak(pid = process.pid, since = Date.now(), {
    cap = null, onCap = null, track = null, read = null, readQueue = null, queueDir = null,
    now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
    platform = process.platform, readTable = processTable, readFootprint = footprintTable,
} = {}) {
    let peak = 0, peakAt = null, peakQueue = null, hit = null, timer = null, stopped = false, lastOwn = null, nextMs = MEMORY_SAMPLE_FAR_MS, failedReads = 0;
    const failedReading = (fig = {}) => ({ own: fig.own ?? 0, queue: fig.queue ?? null, failed: true });
    const measure = () => {
        try {
            if (read) {
                const r = read(pid);
                if (r == null) return failedReading();
                if (typeof r === "number") return { own: r, queue: readQueue ? readQueue(pid) : null, failed: false };
                if (r.failed === true) return failedReading(r);
                return { own: r.own ?? 0, queue: r.queue ?? null, failed: false };
            }
            let table;
            try { table = readTable(); } catch { return failedReading(); }
            if (!table || table.size === 0) return failedReading();
            if (track) {
                for (const p of treePids(table, pid)) {
                    // Skip `ps`, which built the table from under this very process and is gone by now.
                    if (p === pid || track.has(p) || !alive(p)) continue;
                    const st = startTime(p);
                    if (st) track.set(p, { started: st, startedKey: startKey(st), startedUtcKey: startKey(st) });
                }
            }
            let roots = [pid];
            if (queueDir) {
                try {
                    const running = readState(queueDir).jobs.filter((j) => j.state === "running" && Number.isInteger(j.pid) && j.pid > 1);
                    roots = [...new Set([pid, ...running.map((j) => j.pid)])];
                } catch { roots = [pid]; }
            }
            const trees = roots.map((root) => treePids(table, root).filter(alive));
            // A descendant seen earlier that has left the tree (reparented or its own session) still counts while
            // it is alive at the identity recorded for it.
            const tracked = [], inOwn = new Set(trees[0]);
            if (track) for (const [p, id] of track) if (p !== pid && id && !inOwn.has(p) && procLive(p, id.started, undefined, id.startedKey, id.startedUtcKey)) tracked.push(p);
            const ownPids = [...new Set([...trees[0], ...tracked])];
            const all = [...new Set([...ownPids, ...trees.slice(1).flat()])];
            if (!all.length) return { own: 0, queue: 0, failed: false };
            const fp = readFootprint(all);
            if (fp) {
                const sum = (pids) => pids.reduce((a, p) => a + (fp.get(p) ?? 0), 0);
                return { own: sum(ownPids), queue: sum(all), failed: false };
            }
            const rss = (pids) => pids.reduce((a, p) => a + (table.get(p)?.rss ?? 0), 0);
            return { own: rss(ownPids), queue: rss(all), failed: footprintReaderExpected(platform) };
        } catch { return failedReading(); }
    };
    const sample = () => {
        const { own, queue, failed } = measure();
        const prev = lastOwn;
        if (failed) failedReads++;
        else lastOwn = own;
        if (own > peak) { peak = own; peakAt = Math.max(0, now() - since); peakQueue = queue; }
        if (cap != null && Number.isFinite(cap) && own >= cap && !hit) {
            hit = { peak: own, cap, atMs: Math.max(0, now() - since), queuePeakRss: queue };
            if (onCap) { try { onCap(hit); } catch { /* the caller stops itself */ } }
        }
        nextMs = failed ? MEMORY_SAMPLE_NEAR_MS : memorySampleMs(prev, own, cap);
        return own;
    };
    const schedule = () => {
        if (stopped) return;
        timer = setTimer(() => { if (stopped) return; sample(); schedule(); }, nextMs);
        if (timer && typeof timer.unref === "function") timer.unref();
    };
    const done = () => {
        sample();
        stopped = true;
        if (timer) clearTimer(timer);
        return { peakRss: peak, peakAtMs: peakAt, queuePeakRss: peakQueue ?? hit?.queuePeakRss ?? null, memoryReadFailures: failedReads };
    };
    sample();
    schedule();
    done.sample = sample;
    done.hit = () => hit;
    return done;
}

/** Spawn the attached supervisor: a child of this process in a process group of its own, with this process's stdio
 *  and an IPC channel. Its group is the ticket's recorded group, so no signal ever targets this process's terminal
 *  group; input/output and the exit status still reach the terminal through this parent. */
function spawnSupervisor({ cwd, env, dir }) {
    const child = spawn(process.execPath, [SELF, "__supervise"], { cwd, env: { ...env, TEST_SLOT_DIR: dir }, detached: true, stdio: ["inherit", "inherit", "inherit", "ipc"] });
    const exited = new Promise((resolve) => {
        let done = false;
        const fin = (code, signal) => { if (done) return; done = true; resolve({ code, signal }); };
        child.once("exit", fin);
        child.once("error", () => fin(127, null));
    });
    const local = startTimeLocal(child.pid);
    return {
        child,
        exited,
        identity: { pid: child.pid, pgid: child.pid, started: local, startedKey: startKey(local), startedUtcKey: startKey(startTime(child.pid)) },
    };
}

/** Environment names and prefixes that change what a test run IS, so a box job named only by job+sha would not match
 *  it: those runs stay on the laptop. Empty values count as unset. */
const AUTO_ROUTE_ENV_NAMES = new Set(["LIVE", "NODE_OPTIONS"]);
const AUTO_ROUTE_ENV_PREFIXES = ["E2E_", "WML_", "BENCH_", "REVIEW_LOAD_", "OPENWEBUI_"];

/** The sorted names in `env` that select or alter tests and therefore forbid automatic box routing. */
export function autoRouteEnvRefusal(env = process.env) {
    const hit = [];
    for (const [name, value] of Object.entries(env ?? {})) {
        if (value === undefined || value === null || value === "") continue;
        if (AUTO_ROUTE_ENV_NAMES.has(name) || AUTO_ROUTE_ENV_PREFIXES.some((p) => name.startsWith(p))) hit.push(name);
    }
    return hit.sort();
}

/** Whether a command may be routed, its environment matches the box job, and the fixed switch is set; a synchronous
 *  gate so acquire does not yield when routing is off. */
export function autoRouteCandidate({ cmd, cwd = process.cwd(), kind = "unit", env = process.env, deps = {} } = {}) {
    if (boxJobFor({ cmd, cwd, kind }) !== "unit") return false;
    if (autoRouteEnvRefusal(env).length) return false;
    return deps.autoRouteEnabled ? deps.autoRouteEnabled() : autoRouteEnabled(deps.autoRouteConfigDir ?? autoRouteConfigDir());
}

/**
 * Send an eligible named job to the box first when the fixed switch is set and the box reports a free slot in its
 * queue, also when the laptop could start it now. Returns the box result (`{ jobs: null, ticket: box <job> <sha>,
 * supervised: true, code, box: true, summary, rawLogPath }`) or null so the caller takes the laptop queue once; a
 * full box or a run already waiting takes the laptop silently, and the box not answering inside the request timeout
 * prints the fixed fallback line first. Never sends command text to the box: only the job name and the checked-out
 * commit sha. Refuses before reading or writing the queue when this copy is below the queue's script-version floor,
 * and does nothing when environment variables that alter the tests are set. A commit the box may not run at all (one
 * that is not pushed, say) is told to `onRefused` with the reason: asking again gets the same answer. So is a worktree
 * whose `testslot.box` is `never`, before any request. `onBack` is told why there is no result in every other case.
 */
export async function routeToBox({ cmd, cwd = process.cwd(), kind = "unit", log = (s) => console.error(s), out = (s) => console.log(s), env = process.env, signal = null, onRefused = () => {}, onBack = () => {}, deps = {} }) {
    const boxJob = boxJobFor({ cmd, cwd, kind });
    if (!boxJob) return null;
    if (autoRouteEnvRefusal(env).length) return null;
    const configDir = deps.autoRouteConfigDir ?? autoRouteConfigDir();
    const enabled = deps.autoRouteEnabled ? deps.autoRouteEnabled() : autoRouteEnabled(configDir);
    if (!enabled) return null;
    const dir = slotDir(env);
    const tooOld = floorRefusal(dir, log);
    if (tooOld) throw Object.assign(new Error(`test-slot: refused: ${tooOld}`), { code: "TEST_SLOT_REFUSED" });
    if ((deps.boxMark ?? boxMark)(cwd) === "never") { onRefused(NEVER_LEAVES); return null; }
    const sha = (deps.headSha ?? deps.boxAttemptOptions?.headSha ?? defaultHeadSha)(cwd);
    const boxed = await (deps.attemptBoxJob ?? attemptBoxJob)({
        job: boxJob, sha, cwd, configDir, logDir: boxLogDir(env), signal,
        ...(deps.boxAttemptOptions ?? {}),
        requireFreeSlot: true,
    });
    if (boxed.cancelled) throw signal?.reason ?? new Error("test-slot: box job cancelled");
    if (boxed.ok) {
        out(boxed.summary);
        if (boxed.rawLogPath) log(`raw log: ${boxed.rawLogPath}`);
        return { jobs: null, ticket: boxed.label, supervised: true, code: boxed.exit, box: true, summary: boxed.summary, rawLogPath: boxed.rawLogPath, ...(boxed.memoryStopped ? { memoryStopped: true } : {}), ...(boxed.timedOut ? { timedOut: true } : {}) };
    }
    if (boxed.busy) { onBack("busy"); return null; }
    if (boxed.fallback === false) {   // it ran there to this script's limit: the session decides, not a second whole run
        log(boxNoResultLine(boxed.reason));
        return { jobs: null, ticket: null, supervised: true, code: BOX_NO_RESULT_EXIT, box: true, noResult: true, reason: boxed.reason };
    }
    if (boxed.refused) onRefused(boxed.refused); else { log(boxFailureLine(boxed.reason)); onBack(boxed.reason); }
    return null;
}

/**
 * Send a waiting run of named tests to the box, as `plan` ({@link partPlan}) says: the box result, or null when there is
 * none, after one line that says so. `onRefused` is told when asking again would get the same answer, `onBack` otherwise.
 */
async function routePart({ plan, cwd, log, out, env, signal, onRefused, onBack, deps }) {
    if (plan.change) log(`test-slot: sending the box this worktree's change on ${plan.sha.slice(0, 12)}, ${plan.change.files.length} file(s): ${plan.change.files.join(", ")}`);
    const boxed = await (deps.attemptBoxJob ?? attemptBoxJob)({
        job: "part", sha: plan.sha, only: plan.only, change: plan.change, cwd, configDir: deps.autoRouteConfigDir ?? autoRouteConfigDir(), logDir: boxLogDir(env), signal,
        ...(deps.boxAttemptOptions ?? {}), cleanTree: trackedClean,
    });
    if (boxed.cancelled) throw signal?.reason ?? new Error("test-slot: box job cancelled");
    if (boxed.ok) {
        out(boxed.summary);
        for (const title of boxed.failing ?? []) out(`  ✖ ${title}`);
        if (boxed.rawLogPath) log(`raw log: ${boxed.rawLogPath}`);
        return { jobs: null, ticket: boxed.label, supervised: true, code: boxed.exit, box: true, summary: boxed.summary, rawLogPath: boxed.rawLogPath, stopped: !!(boxed.memoryStopped || boxed.timedOut) };
    }
    if (boxed.refused) onRefused(boxed.refused);
    else { log(`test-slot: no result from the box (${boxed.reason}); this run is back in its old place in the laptop queue`); onBack(boxed.reason); }
    return null;
}

/** {@link routeToBox} with this process's signals: one that arrives while the box run is awaited stops that run and
 *  resolves supervised with the signal's exit code. Null when the box did not take the run. */
async function tryBox({ cmd, cwd, kind, log, out, env, signal, onRefused, onBack = () => {}, deps, plan = null, shape = null }) {
    const dir = slotDir(env), at = Date.now();
    const signalCode = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }, handlers = {};
    let boxSignal = signal, ownAbort = null, caught = null;
    if (!boxSignal) {
        ownAbort = new AbortController();
        boxSignal = ownAbort.signal;
        for (const sig of Object.keys(signalCode)) {
            handlers[sig] = () => { if (!caught) { caught = sig; ownAbort.abort(); } };
            process.on(sig, handlers[sig]);
        }
    }
    const stopped = () => { log("test-slot: box job cancelled"); return { jobs: null, ticket: null, supervised: true, code: signalCode[caught], box: true, cancelled: true }; };
    try {
        const boxed = plan ? await routePart({ plan, cwd, log, out, env, signal: boxSignal, onRefused, onBack, deps }) : await routeToBox({ cmd, cwd, kind, log, out, env, signal: boxSignal, onRefused, onBack, deps });
        if (boxed && !caught && !plan) recordBoxRun(dir, boxed, Date.now() - at);
        if (boxed && !caught && plan && !boxed.stopped) appendLine(dir, "part-runs.jsonl", { at: new Date().toISOString(), shape, durationMs: Math.max(1_000, Date.now() - at - PART_COST.setup - PART_COST.poll) });
        return boxed ?? (caught ? stopped() : null);
    } catch (e) {
        if (caught) return stopped();
        throw e;
    } finally {
        for (const [sig, fn] of Object.entries(handlers)) process.removeListener(sig, fn);
    }
}

/**
 * Why a run may not go to the box, asked while its ticket is still in the queue: `{ refused }`, or `{ deps }` for the
 * sender. It reads the worktree's mark first, then everything the sender refuses for, the pushed branches included. The
 * sender checks again and is given the branches read here, so the remote is asked once.
 */
export function beforeLeaving({ job, plan = null, cwd, deps = {} }) {
    if ((deps.boxMark ?? boxMark)(cwd) === "never") return { refused: NEVER_LEAVES };
    const o = deps.boxAttemptOptions ?? {};
    const sha = plan ? plan.sha : (deps.headSha ?? o.headSha ?? defaultHeadSha)(cwd);
    let heads = null;
    const check = (deps.boxRefusal ?? boxRefusal)({
        job, sha, change: plan?.change != null, cwd, cleanTree: plan ? trackedClean : o.cleanTree, headSha: o.headSha, remoteUrl: o.remoteUrl, isAncestor: o.isAncestor,
        remoteHeads: (at) => (heads = (o.remoteHeads ?? defaultRemoteHeads)(at)),
    });
    return check.refused ? { refused: check.refused } : { deps: heads ? { ...deps, boxAttemptOptions: { ...o, remoteHeads: () => heads } } : deps };
}

/** Why a run that could have gone to the box started here, from the box as last read (null: silent) and the estimates.
 *  `asked` is whether an answer from the box was waited for at all, `margin` how much
 *  earlier the box had to finish. */
export function stayedWhy({ on, asked, back = null, box, est, margin = PART_MARGIN_MS }) {
    if (!on) return "automatic placing is off for this run";
    // Not read since the box was last offered this run: what came of that offer is the reason.
    if (!asked && back) return `offered to the box first: ${back}`;
    if (!asked) return "it started before the box was read";
    if (!box) return "the box did not answer";
    if (est?.box == null && lastPlace(box)) return "it is long, and the box's last free place is kept for short runs";
    if (est?.box == null) return box.free ? "it is too long for a part on the box" : "no free slot on the box";
    return box.free && !(est.laptop - est.box > margin) ? "the box would not finish it enough earlier" : "a slot came free here first";
}

/** Append one record to a file of the queue folder; a record that cannot be written is dropped. */
function appendLine(dir, name, record) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(path.join(dir, name), `${JSON.stringify(record)}\n`); } catch { /* measurement only */ }
}
/** Whether a box run measures how long a full suite takes there: not stopped or cancelled, and not over too soon. */
const boxMeasured = (boxed, tookMs, min = BOX_SUITE_MIN_MS) => !boxed.cancelled && !boxed.noResult && !boxed.memoryStopped && !boxed.timedOut && tookMs >= min;
/** Keep a box run's duration for the next estimates, when it is one ({@link boxMeasured}). */
export function recordBoxRun(dir, boxed, tookMs) {
    if (boxMeasured(boxed, tookMs)) appendLine(dir, "box-runs.jsonl", { at: new Date().toISOString(), durationMs: tookMs - HANDLERS.box.setup - HANDLERS.box.poll });
}
/** The durations of the full suites the box finished, oldest first, less the set-up and poll the estimate adds. */
function boxDurations(dir) {
    try { return fs.readFileSync(path.join(dir, "box-runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).durationMs); } catch { return []; }
}
/** How long a job of another shape than a full suite counts for while its shape has no record, by kind. */
const USUAL_MS = { unit: 180_000, e2e: 120_000, batch: 120_000, short: 5_000 };

/**
 * Where a waiting full suite should run by the estimates of test-slot-place.mjs: `{ chosen, est }`, with `est` the
 * finish per handler in ms from now. `box` is readBoxQueue's last answer (null: silent or switched off, so only the
 * laptop is offered). A box run counts its whole usual duration, because the box does not say when it started.
 * A run the last pass found no room for (`fits`) while a slot is free waits for memory or workers, which no slot count
 * shows: until the first running job ends at the least, and as long again as it has waited already.
 */
export function placeWaiting({ job, state, box, dir = slotDir(), now = Date.now(), maxRuns = MAX_RUNS }) {
    const est = { laptop: laptopFinish({ job, state, dir, now, maxRuns }).finish };
    if (box) {
        const durations = boxDurations(dir), one = durationOn("box", durations);
        est.box = finishOn("box", { wait: box.free ? 0 : slotWait(box.slots, Array(box.running).fill(one), Array(box.queued).fill(one)), durations });
    }
    return { chosen: choose(est, job.hold ? "box" : "laptop"), est };
}

/** The laptop's side of a waiting run's estimate: `{ finish, here }`, in ms from now, with `here` the recorded durations of its shape. */
function laptopFinish({ job, state, dir, now, maxRuns }) {
    const footprints = readFootprints(dir);
    const took = (j) => footprints.filter((f) => f.kind === j.kind && f.shape && f.shape === j.shape).map((f) => f.durationMs);
    const usual = (j) => { const d = took(j); return d.length || j.full ? durationOn("laptop", d) : USUAL_MS[j.kind] ?? USUAL_MS.unit; };
    const running = state.jobs.filter((j) => j.state === "running").map((j) => remaining(usual(j), now - Date.parse(j.grantedAt)));
    const queued = state.jobs.filter((j) => j.state === "queued");
    const ahead = queued.slice(0, Math.max(0, queued.findIndex((j) => j.ticket === job.ticket))).filter((j) => !(j.full && isHeld(j, now))).map(usual);
    const noRoom = job.fits === false && running.length < maxRuns;
    const wait = Math.max(slotWait(maxRuns, running, ahead), ...(noRoom ? [running.length ? Math.min(...running) : 0, now - Date.parse(job.submittedAt)] : []));
    const here = took(job);
    return { finish: wait + (job.full ? durationOn("laptop", here) : usual(job)), here };
}

/**
 * Where a waiting run of named test files or genres should run: `{ chosen, est }` as {@link placeWaiting}, with the box
 * offered only while its queue for parts has a free slot. It is never held for the box.
 */
export function placePart({ job, state, box, dir = slotDir(), now = Date.now(), maxRuns = MAX_RUNS }) {
    const { finish, here } = laptopFinish({ job, state, dir, now, maxRuns });
    const onBox = partOnBox({ box, onBox: partDurations(dir, job.shape), here, median: (d) => durationOn("laptop", d) });
    const est = { laptop: finish, ...(onBox == null ? {} : { box: onBox }) };
    return { chosen: choose(est, "laptop", PART_MARGIN_MS), est };
}
/** How long parts of this shape ran on the box, oldest first, less what PART_COST adds. */
function partDurations(dir, shape) {
    try { return fs.readFileSync(path.join(dir, "part-runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.shape === shape).map((r) => r.durationMs); } catch { return []; }
}

/** Hold a queued full suite for the box until `until` (ms), or drop its hold with null. */
function holdTicket(ticket, until, dir) {
    withQueue(dir, (state) => {
        const j = state.jobs.find((x) => x.ticket === ticket && x.state === "queued");
        if (!j) return;
        if (until == null) delete j.hold; else j.hold = { until: new Date(until).toISOString() };
    });
}
/** Take a ticket out of the queue because its run goes to the box, only while it is still queued: whether it was. The
 *  ticket ends BEFORE the box is asked, so no copy of this script can start the same run here meanwhile. */
function withdraw(ticket, dir) {
    return withQueue(dir, (state) => {
        const j = state.jobs.find((x) => x.ticket === ticket && x.state === "queued");
        if (j) { const at = new Date().toISOString(); Object.assign(j, { state: "boxed", endedAt: at, exit: null, groupGoneAt: at }); }
        return !!j;
    }).out;
}

/**
 * Wait in THIS process for the slot, then hold it until the supervised command exits: what test.mjs, Playwright's
 * config and `run` call. Resolves `{ jobs, ticket, supervised: true, code }` after the command ends, or
 * `{ jobs: null, skipped }` when this process does not queue (CI, `TEST_SLOT=off`, inside a job, where
 * `TEST_SLOT_JOBS` is the job's workers). Before spawning a supervisor, an eligible full unit command is sent to the box
 * first when the fixed auto_route switch is set, no test-selecting environment variable is set, and the box `tests`
 * queue reports a free slot; a full box takes the laptop at once without enqueueing: a box result prints its summary
 * and raw log path and resolves with `box: true` and the label `box <job> <sha>`; a box failure prints the fixed
 * fallback line and then takes the laptop queue once; a signal while the box run is awaited stops the client's own box
 * run and resolves supervised with the signal's exit code. The command runs in a
 * detached supervisor whose group is
 * recorded as the ticket's pgid; this process keeps the terminal and forwards SIGINT/SIGTERM/SIGHUP to that group.
 * `signal` gives up the wait while queued (a test's deadline): the ticket is cancelled and the abort reason thrown.
 * `maxTimeMs` defaults to `TEST_SLOT_MAX_TIME` (minutes), else the kind's default cap. `deps` is for tests.
 * @param {{ cmd: string[], cwd?: string, kind?: "unit" | "e2e" | "batch", workers?: number, maxTimeMs?: number, log?: (s: string) => void, out?: (s: string) => void, env?: object, signal?: AbortSignal, deps?: object }} o
 */
export async function acquire({ cmd, cwd = process.cwd(), kind = "unit", workers = 1, log = (s) => console.error(s), out = (s) => console.log(s), env = process.env, maxTimeMs = maxTimeFromEnv(env), signal = null, deps = {} }) {
    const skipped = skipReason(env);
    if (skipped) {
        if (skipped === "off") log("test-slot: TEST_SLOT=off, not queueing: other runs on this machine are not waited for");
        return { jobs: Number(env.TEST_SLOT_JOBS) || null, skipped };
    }
    const dir = slotDir(env);
    // Once the box has refused this commit, the run stays here: it is not offered again, and not held for the box.
    let refusedByBox = false;
    let back = null;
    const onRefused = (why) => { refusedByBox = true; back = why; log(`test-slot: this run stays on the laptop: ${why}`); };
    const onBack = (why) => { back = why; };
    // One line per decision about where a run goes. `went` is laptop, box, or back: sent, and returned without a result.
    const decided = (what, went, why, { ticket = null, est = null, free = null, ...more } = {}) =>
        appendLine(dir, "decisions.jsonl", { at: new Date().toISOString(), sv: SCRIPT_VERSION, ticket, what, went, why, free, est, ...more });
    const sent = (what, boxed, since, seen) => {
        const tookMs = Date.now() - since;
        if (!boxed) decided(what, "back", back ?? "no result", { ...seen, tookMs });
        else decided(what, "box", boxed.cancelled ? "cancelled" : boxed.noResult ? `no result: ${boxed.reason}` : "ran there", { ...seen, tookMs });
    };
    const routed = () => !refusedByBox && autoRouteCandidate({ cmd, cwd, kind, env, deps });
    const send = (d = deps) => { back = null; return tryBox({ cmd, cwd, kind, log, out, env, signal, onRefused, onBack, deps: d }); };
    if (routed()) {
        const since = Date.now(), boxed = await send();
        if (boxed || refusedByBox) { if (boxed) sent("suite", boxed, since); else decided("suite", "laptop", back); }
        if (boxed) return boxed;
    }
    const sup = spawnSupervisor({ cwd, env, dir });
    const sayReaped = (list) => { for (const r of list) log(`test-slot: reclaimed the slot from pid ${r.pid ?? r.by.pid} (${r.state}: its process is gone)`); };
    let handlersOn = false, forwardedSig = null;
    const forward = (sig) => {
        forwardedSig ??= sig;
        try { if (sup.child.connected) sup.child.send({ type: "signal", sig }); } catch { /* gone */ }
        signalJob(sup.identity, sig);
    };
    const handlers = { SIGINT: () => forward("SIGINT"), SIGTERM: () => forward("SIGTERM"), SIGHUP: () => forward("SIGHUP") };
    try {
        const enter = (since = null) => {
            const r = submit({ cmd, cwd, kind, workers, maxTimeMs, mode: "attached", env, dir, runner: sup.identity, since, deps: deps.queue });
            if (r.refused) throw Object.assign(new Error(`test-slot: refused: ${r.refused}`), { code: "TEST_SLOT_REFUSED" });
            sayReaped(r.reaped);
            return r.ticket;
        };
        let ticket = enter(), lastSaid = 0, place = null;
        // The box as last read, for a run that may go there: read in the background, so a slot granted here never waits for it.
        const readBox = deps.readBox ?? (() => readBoxQueue({ configDir: deps.autoRouteConfigDir ?? autoRouteConfigDir(), ...(deps.boxReadOptions ?? {}) }));
        let box = null, reading = false, readAt = Date.now();
        const boxReadMs = deps.boxReadMs ?? BOX_READ_MS;
        // A waiting run of named tests is read for at once: it is short, and it was not offered to the box before it queued.
        let partDone = false, partReadAt = 0, asked = false, partSeen = null;
        const partsOn = () => !autoRouteEnvRefusal(env).length && (deps.autoPartsEnabled ? deps.autoPartsEnabled() : autoPartsEnabled(deps.autoRouteConfigDir ?? autoRouteConfigDir()));
        const readParts = deps.readParts ?? (() => readBoxQueue({ queue: "part", configDir: deps.autoRouteConfigDir ?? autoRouteConfigDir(), ...(deps.boxReadOptions ?? {}) }));
        for (;;) {
            const q = look(ticket, { dir, deps: deps.queue });
            sayReaped(q.reaped);
            if (q.job?.state === "running") {
                if (!handlersOn) { for (const s of Object.keys(handlers)) process.on(s, handlers[s]); handlersOn = true; }
                // What this run starts (a test that spawns test.mjs, test-isolated-bundle) is inside the slot, not behind it.
                try { if (sup.child.connected) sup.child.send({ type: "go", ticket, dir, cmd, cwd, jobs: q.job.jobs, grantedAt: q.job.grantedAt, memoryCap: memoryCapOf(q.job) }); } catch { /* supervisor gone */ }
                log(grantLine(q.job));
                if (q.job.part && !partDone) decided("part", "laptop", stayedWhy({ on: partsOn(), asked, ...partSeen }), { ticket, est: partSeen?.est, free: partSeen?.box?.free });
                else if (q.job.full && !refusedByBox) decided("suite", "laptop", stayedWhy({ on: routed(), asked, back, box, est: place?.est, margin: MOVE_MARGIN_MS }), { ticket, est: place?.est, free: box?.free });
                const end = await sup.exited;
                if (q.job.full && place && !forwardedSig) appendLine(dir, "placements.jsonl", { ticket, at: q.job.grantedAt, chosen: "laptop", est: place.est, tookMs: Date.now() - Date.parse(q.job.grantedAt) });
                const code = forwardedSig ? { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[forwardedSig] : end.code != null ? end.code : 128 + (os.constants?.signals?.[end.signal] ?? 0);
                return { jobs: q.job.jobs, ticket, supervised: true, code };
            }
            if (!q.job || q.job.state !== "queued") throw new Error(`test-slot: ticket ${ticket} was ${q.job?.state ?? "removed"} before it ran`);
            if (signal?.aborted) { cancel(ticket, { dir }); throw signal.reason; }
            if (q.job.full) {
                const now = Date.now(), on = routed();
                if (!on) box = null;
                else if (!reading && now - readAt >= boxReadMs) {
                    reading = true;
                    readAt = now;
                    Promise.resolve().then(readBox).then((b) => { box = b; }, () => { box = null; }).finally(() => { reading = false; asked = true; });
                }
                place = placeWaiting({ job: q.job, state: q.state, box, dir, now });
                if (place.chosen === "box" && box.free) {
                    const since = q.job.submittedAt, seen = { ticket, est: place.est, free: box.free };
                    const may = beforeLeaving({ job: "unit", cwd, deps });
                    if (may.refused) { onRefused(may.refused); decided("suite", "laptop", may.refused, seen); continue; }
                    if (withdraw(ticket, dir)) {
                        const boxed = await send(may.deps);
                        sent("suite", boxed, now, seen);
                        if (boxed) {
                            if (boxMeasured(boxed, Date.now() - now, deps.boxSuiteMinMs)) appendLine(dir, "placements.jsonl", { ticket, at: new Date(now).toISOString(), chosen: "box", est: place.est, tookMs: Date.now() - now });
                            return boxed;
                        }
                        // The box did not take it: back to the place it had, and no new try before the next read.
                        box = null;
                        asked = false;
                        readAt = Date.now();
                        ticket = enter(since);
                    }
                    continue;
                }
                const until = q.job.hold ? Date.parse(q.job.hold.until) : null;
                if (place.chosen === "box") { if (until == null || until - now < HOLD_MS - boxReadMs / 2) holdTicket(ticket, now + HOLD_MS, dir); }
                else if (until != null) { holdTicket(ticket, null, dir); continue; }
            }
            // A worktree that keeps its runs here is no candidate: the box is not even read for it.
            if (q.job.part && !partDone && partsOn() && (deps.boxMark ?? boxMark)(cwd) === "never") {
                partDone = true;
                decided("part", "laptop", NEVER_LEAVES, { ticket });
                log(`test-slot: this run stays on the laptop: ${NEVER_LEAVES}`);
            }
            if (q.job.part && !partDone && partsOn()) {
                const now = Date.now();
                if (!reading && now - partReadAt >= boxReadMs) {
                    reading = true;
                    partReadAt = now;
                    Promise.resolve().then(readParts).then((b) => { box = b; }, () => { box = null; }).finally(() => { reading = false; asked = true; });
                }
                const at = placePart({ job: q.job, state: q.state, box, dir, now });
                partSeen = { box, est: at.est };
                if (at.chosen === "box") {
                    const names = partNames({ cmd, cwd, repo: REPO, kind }), seen = { ticket, est: at.est, free: box.free };
                    // The remote is asked once: the plan's base and the last check read the same branch heads.
                    const o = deps.boxAttemptOptions ?? {};
                    let read = null;
                    const remoteHeads = (at) => (read ??= { heads: (o.remoteHeads ?? defaultRemoteHeads)(at) }).heads;
                    const plan = (deps.partPlan ?? partPlan)({ names, cwd, table: genreTable(path.join(cwd, "scripts", "test-genres.mjs")), remoteHeads });
                    const may = plan.stays ? { refused: plan.stays } : beforeLeaving({ job: "part", plan, cwd, deps: { ...deps, boxAttemptOptions: { ...o, remoteHeads } } });
                    if (may.refused) { partDone = true; onRefused(may.refused); decided("part", "laptop", may.refused, seen); }
                    else if (withdraw(ticket, dir)) {
                        const since = q.job.submittedAt;
                        partDone = true;   // one try: whatever the box answers, the run is not offered again
                        back = null;
                        const boxed = await tryBox({ cmd, cwd, kind, log, out, env, signal, onRefused, onBack, deps: may.deps, plan, shape: q.job.shape });
                        sent("part", boxed, now, seen);
                        if (boxed) return boxed;
                        ticket = enter(since);
                        continue;
                    }
                }
            }
            if (Date.now() - lastSaid >= 30_000) { log(waitingLine(q)); lastSaid = Date.now(); }
            await sleep(pollMs(env));
        }
    } finally {
        if (handlersOn) for (const s of Object.keys(handlers)) process.removeListener(s, handlers[s]);
        try { if (sup.child.connected) sup.child.disconnect(); } catch { /* already gone */ }
    }
}

/** The body of an attached job: in the supervisor's own process group, run the granted command with inherited stdio,
 *  stop surviving group members when it exits, record how it ended, and exit with its status. The parent forwards
 *  signals to this group with `-pgid`; a signal here (from an old copy that signals the pid alone, or from the
 *  queue's cap) is forwarded to the other members and escalated after the grace. Losing the parent (SIGKILL included)
 *  ends the group. */
async function runSupervise() {
    let go = null, started = false, ended = false, stopping = null, peak = null, seenSignal = null, memoryHit = null;
    let goSignal = null, stopRequested = false, graceKill = null;
    const parentSignals = new Set();
    const known = new Map();
    const members = () => ownTreeMembers({ root: process.pid, pgid: process.pid, known });
    const sendMembers = (sig) => { for (const pid of members()) { try { process.kill(pid, sig); } catch { /* gone */ } } };
    const stopped = () => { stopping ??= stopOwnGroup({ root: process.pid, pgid: process.pid, known }); return stopping; };
    const stopMemory = (hit) => {
        if (memoryHit) return;
        memoryHit = hit;
        if (ended || stopRequested) {
            // A cancel, timeout or the direct child's exit already began the stop grace: keep the first cause, kill
            // the tree at once at the cap, and let finishAndExit record it with the memory line added.
            if (!graceKill) graceKill = stopOwnGroup({ root: process.pid, pgid: process.pid, known, sig: "SIGKILL", waitMs: 5_000 });
            return;
        }
        ended = true;
        void (async () => {
            await stopOwnGroup({ root: process.pid, pgid: process.pid, known, sig: "SIGKILL", waitMs: 5_000 });
            const p = peak ? peak() : null;
            const used = Math.max(hit?.peak ?? 0, p?.peakRss ?? 0);
            const cap = hit?.cap ?? go?.memoryCap ?? null;
            if (go) finish(go.ticket, 137, { dir: go.dir, peak: used, peakAtMs: p?.peakAtMs ?? hit?.atMs ?? null, queuePeakRss: p?.queuePeakRss ?? hit?.queuePeakRss ?? null, memoryReadFailures: p?.memoryReadFailures ?? 0, state: "failed" });
            console.error(`test-slot: stopped: used ${fmtBytes(used)}, cap ${fmtBytes(cap)} (${go?.ticket ?? "?"}, memory cap)`);
            process.exit(137);
        })();
    };
    const finishAndExit = async (code, signal, state = null) => {
        if (ended) return;
        ended = true;
        await stopped();
        peak?.sample?.();
        if (graceKill) await graceKill;
        const p = peak ? peak() : null;
        if (graceKill) await graceKill;
        const used = Math.max(p?.peakRss ?? 0, memoryHit?.peak ?? 0);
        const rec = go ? finish(go.ticket, code, { dir: go.dir, peak: used || null, peakAtMs: p?.peakAtMs ?? memoryHit?.atMs ?? null, queuePeakRss: p?.queuePeakRss ?? memoryHit?.queuePeakRss ?? null, memoryReadFailures: p?.memoryReadFailures ?? 0, state, overCap: !!memoryHit }) : null;
        if (rec?.state === "cancelled") console.error(`test-slot: cancelled: this run was cancelled`);
        else if (rec?.termAt) console.error(rec.kind === "short" ? `test-slot: stopped over its cap: this short build or type check ran past its ${mins(rec.capMs)} cap and is not requeued` : `test-slot: stopped: this run passed its cap of ${mins(rec.capMs)}; ${rec.kind === "batch" ? "split the work into chunk jobs" : "TEST_SLOT_MAX_TIME=<minutes> gives it longer"}`);
        if (memoryHit) console.error(`test-slot: stopped: used ${fmtBytes(used)}, cap ${fmtBytes(memoryHit.cap ?? go?.memoryCap ?? null)} (${go?.ticket ?? "?"}, memory cap)`);
        let out = code;
        if (rec?.termAt || rec?.state === "cancelled") out = seenSignal === "SIGINT" ? 130 : seenSignal === "SIGHUP" ? 129 : 143;
        else if (out == null && signal) out = 128;
        if (goSignal && out == null) out = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 }[goSignal];
        process.exit(out ?? 1);
    };
    const onSignal = (sig) => {
        goSignal ??= sig;
        seenSignal = sig;
        if (started) stopRequested = true;
        setTimeout(() => { if (!ended && !parentSignals.has(sig)) sendMembers(sig); }, 25);
        if (started) setTimeout(() => { if (!ended) sendMembers("SIGKILL"); }, KILL_GRACE_MS);
    };
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => onSignal(sig));
    process.on("message", (m) => {
        if (!m || typeof m !== "object") return;
        if (m.type === "signal" && m.sig) parentSignals.add(m.sig);
        if (m.type === "go" && !started) {
            started = true;
            let rec = null;
            if (!Number.isFinite(m.memoryCap) && m.dir) { try { rec = look(m.ticket, { dir: m.dir }).job; } catch { rec = null; } }
            const cap = Number.isFinite(m.memoryCap) ? m.memoryCap : rec ? memoryCapOf(rec) : null;
            go = { ticket: m.ticket, dir: m.dir, memoryCap: cap };
            peak = samplePeak(process.pid, m.grantedAt ? Date.parse(m.grantedAt) : Date.now(), { cap, onCap: stopMemory, track: known, queueDir: m.dir });
            // The first sample can be over the cap (in tests with a small one): stop without spawning the command.
            if (memoryHit) return;
            // A signal that arrived before go is remembered: never start a command already cancelled.
            if (goSignal) { finishAndExit(null, seenSignal, "cancelled"); return; }
            let child;
            const run = atGrant(m.cmd, m.jobs).cmd;
            try { child = spawn(run[0], run.slice(1), { cwd: m.cwd, env: { ...process.env, TEST_SLOT_TICKET: m.ticket, TEST_SLOT_JOBS: String(m.jobs) }, stdio: "inherit" }); }
            catch (e) { console.error(`test-slot: could not start: ${e.message}`); finishAndExit(127, null); return; }
            child.once("error", (e) => { console.error(`test-slot: could not start: ${e.message}`); finishAndExit(127, null); });
            child.once("exit", (c, s) => { finishAndExit(exitOf(c, s), s); });
        }
    });
    process.on("disconnect", () => {
        if (!started) { process.exit(0); return; }
        stopped();
    });
}

/** Stop a job: a queued one is taken out at once; a running one goes through stopGroup (SIGTERM to its recorded group,
 *  SIGKILL after the grace) and stays in its slot until the group is gone. */
export function cancel(ticket, { dir = slotDir(), deps = {} } = {}) {
    let was = null;
    const probe = deps.probe ?? defaultProbe;
    const kill = deps.kill ?? ((j, sig) => signalJob(j, sig, { ...deps, probe }));
    withQueue(dir, (state) => {
        const j = state.jobs.find((x) => x.ticket === ticket);
        if (!j || !["queued", "running"].includes(j.state)) return;
        was = j.state;
        if (j.state === "queued") { const at = new Date().toISOString(); Object.assign(j, { state: "cancelled", endedAt: at, exit: null, groupGoneAt: j.groupGoneAt ?? at }); return; }
        j.stopState ??= "cancelled";
        if (!remains(j, probe)) {
            const at = new Date().toISOString();
            Object.assign(j, { state: "cancelled", endedAt: at, exit: null, groupGoneAt: j.groupGoneAt ?? at });
            try { (deps.leaveBench ?? leaveBench)(j); } catch { /* dropped when the pid dies */ }
            return;
        }
        stopGroup(j, { now: Date.now(), graceMs: deps.killGraceMs, kill });
    }, deps);
    return was;
}

/** Block until a job ends, starting the queue's head whenever it finds the slot free; prints the waiting line, then
 *  the log's last lines. Resolves the job's record; `signal` gives up the wait (the job is left as it is). */
export async function waitFor(ticket, { dir = slotDir(), log = (s) => console.error(s), tail = 40, deps = {}, signal = null } = {}) {
    let lastSaid = 0;
    for (;;) {
        const q = look(ticket, { dir, deps });
        if (!q.job) {
            // A pruned ticket's FOOTPRINT still says when it ended (both exports strip the record, not the footprints):
            // name the ending instead of a bare "no ticket", so a waiter can tell a finished-and-pruned job from a typo.
            // A record this copy pruned is in the archive, and the error names where its log went.
            const archived = readPruned(dir).some((p) => p?.ticket === ticket);
            const where = archived ? `; its log is archived at ${ARCHIVE_DIR}/${ticket}.log` : "";
            const seen = (deps.readFootprints ?? readFootprints)(dir).findLast((f) => f.ticket === ticket && f.at);
            if (seen) throw new Error(`test-slot: no ticket ${ticket}: it finished ${age(seen.at)} ago after ${mins(seen.durationMs ?? 0)}${Number.isInteger(seen.exit) ? ` with exit ${seen.exit}` : " (its footprint records no exit)"}, and the queue pruned its record (finished records are kept an hour, and the newest ${KEEP_DONE} finished)${where}`);
            throw new Error(`test-slot: no ticket ${ticket} (finished jobs are kept for the last ${KEEP_DONE})${where}`);
        }
        if (!["queued", "running"].includes(q.job.state)) {
            if (tail && q.job.log) { try { log(fs.readFileSync(q.job.log, "utf8").split("\n").slice(-tail).join("\n")); } catch { /* no log */ } }
            return q.job;
        }
        if (signal?.aborted) throw signal.reason;
        if (q.job.state === "queued" && Date.now() - lastSaid >= 30_000) { log(waitingLine(q)); lastSaid = Date.now(); }
        await sleep(pollMs());
    }
}

/** The body of a detached job: run the ticket's command with its output in the log, then record how it ended. A stop
 *  signal (a cancel, the time cap) does not end this process: it stays, sampling against the memory cap, until its
 *  tree is gone, and SIGKILLs what is left after the grace. */
async function runJob(ticket) {
    let stopSignal = null, childEnded = false;
    const known = new Map();
    const killTree = () => stopOwnGroup({ root: process.pid, pgid: process.pid, known, sig: "SIGKILL", waitMs: 5_000 });
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => {
        if (stopSignal) return;
        stopSignal = sig;
        // The queue signals the whole group; this repeat is for a child spawned just after that signal, or a signal
        // sent to this pid alone. Unref'd: a timer must not hold the process once the job is recorded.
        setTimeout(() => {
            if (!childEnded) for (const pid of ownTreeMembers({ root: process.pid, pgid: process.pid, known })) { try { process.kill(pid, sig); } catch { /* gone */ } }
        }, 25).unref();
        setTimeout(() => { void killTree(); }, KILL_GRACE_MS).unref();
    });
    const dir = slotDir();
    const { job } = look(ticket, { dir });
    if (!job || job.state !== "running") return;
    const fd = fs.openSync(job.log, "a");
    fs.writeSync(fd, `test-slot: ${ticket} in ${job.cwd} at ${job.head ?? "?"}${job.dirty ? ` (dirty ${job.dirty})` : ""}: ${cmdText(job.cmd)}\n${grantLine(job)}\n\n`);
    const run = atGrant(job.cmd, job.jobs).cmd;
    const child = spawn(run[0], run.slice(1), { cwd: job.cwd, env: { ...process.env, TEST_SLOT_TICKET: ticket, TEST_SLOT_JOBS: String(job.jobs) }, stdio: ["ignore", fd, fd] });
    const cap = memoryCapOf(job);
    let capHit = null, capResolve = null, inGrace = false, graceKill = null;
    const capP = new Promise((r) => { capResolve = r; });
    const peak = samplePeak(process.pid, job.grantedAt ? Date.parse(job.grantedAt) : Date.now(), { cap, onCap: (hit) => {
        capHit ??= hit;
        // A stop or the direct child's exit already began the grace: that first cause stays the ticket's end state.
        if (inGrace || stopSignal) graceKill ??= killTree();
        else capResolve(hit);
    }, track: known, queueDir: dir });
    const exitP = new Promise((r) => { child.on("error", (e) => { fs.writeSync(fd, `test-slot: could not start: ${e.message}\n`); r({ code: 127 }); }); child.on("exit", (c, s) => r({ code: exitOf(c, s), signal: s })); });
    const end = await Promise.race([exitP, capP]);
    childEnded = true;
    // A command that catches the stop signal and exits 0 was still stopped: that code is not a result.
    const stoppedBy = stopSignal;
    if (capHit && !graceKill) {
        await killTree();
        const p = peak();
        const used = Math.max(capHit.peak, p.peakRss);
        fs.writeSync(fd, `\ntest-slot: stopped: used ${fmtBytes(used)}, cap ${fmtBytes(cap)} (${ticket}, memory cap)\n`);
        try { fs.closeSync(fd); } catch { /* closed */ }
        finish(ticket, 137, { dir, peak: used, peakAtMs: p.peakAtMs ?? capHit.atMs, queuePeakRss: p.queuePeakRss ?? capHit.queuePeakRss ?? null, memoryReadFailures: p.memoryReadFailures ?? 0, state: "failed" });
        return;
    }
    // The direct child is gone; stop whatever it left in this job's group or tree before the ticket ends and its slot
    // is freed. Sampling stays on through that grace: a sample at the cap kills the tree at once and adds the memory
    // line, while the end state stays the direct child's own exit.
    inGrace = true;
    await stopOwnGroup({ pgid: process.pid, known });
    peak.sample();
    if (graceKill) await graceKill;
    const p = peak();
    if (graceKill) await graceKill;
    const used = Math.max(p.peakRss ?? 0, capHit?.peak ?? 0);
    if (capHit) fs.writeSync(fd, `\ntest-slot: stopped: used ${fmtBytes(used)}, cap ${fmtBytes(cap)} (${ticket}, memory cap)\n`);
    fs.writeSync(fd, `\ntest-slot: ${stoppedBy ? `stopped by ${stoppedBy}: not a result` : end.code == null ? `killed by ${end.signal}: not a result` : `exit ${end.code}`}\n`);
    fs.closeSync(fd);
    finish(ticket, stoppedBy ? null : end.code, { dir, peak: used || p.peakRss, peakAtMs: p.peakAtMs ?? capHit?.atMs ?? null, queuePeakRss: p.queuePeakRss ?? capHit?.queuePeakRss ?? null, memoryReadFailures: p.memoryReadFailures ?? 0, overCap: !!capHit });
}

function printStatus(dir = slotDir()) {
    const { state } = withQueue(dir, () => undefined);
    const row = (j) => `  ${j.ticket}  ${j.state.padEnd(9)} ${j.kind.padEnd(4)} ${j.mode.padEnd(8)} ${Number.isInteger(j.sv) ? "" : "unversioned copy  "}${home(j.clone)}  ${cmdText(j.cmd)}`;
    const running = state.jobs.filter((j) => j.state === "running"), queued = state.jobs.filter((j) => j.state === "queued");
    const done = state.jobs.filter((j) => !["queued", "running"].includes(j.state)).slice(-10);
    const slow = (j) => { const u = usualMsFor(j.kind, dir), ran = Date.now() - new Date(j.grantedAt).getTime(); return u && ran > SLOW_FACTOR * u ? `, SLOW: past ${SLOW_FACTOR}× its kind's usual ${mins(u)}` : ""; };
    console.log(running.length ? `running:\n${running.map((j) => `${row(j)}  pid ${j.pid}, ${j.jobs} workers, ${age(j.grantedAt)}${j.capMs ? ` of a ${mins(j.capMs)} cap` : ""}${j.termAt ? ", STOPPING at its cap" : slow(j)}`).join("\n")}` : "running: nothing");
    console.log(queued.length ? `queued:\n${queued.map((j) => `${row(j)}  waiting ${age(j.submittedAt)}${j.why ? `: ${j.why}` : ""}`).join("\n")}` : "queued: nothing");
    if (done.length) console.log(`finished:\n${done.map((j) => `${row(j)}  exit ${j.exit ?? "-"}${j.durationMs ? `, ${Math.round(j.durationMs / 1000)}s` : ""}`).join("\n")}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
    stopBackgroundCompile();
    const [op, ...rest] = process.argv.slice(2);
    const dash = rest.indexOf("--"), cmd = dash >= 0 ? rest.slice(dash + 1) : [];
    const opts = dash >= 0 ? rest.slice(0, dash) : rest;
    const kind = opts.includes("--kind") ? opts[opts.indexOf("--kind") + 1] : "unit";
    const boxArg = opts.includes("--box") ? opts[opts.indexOf("--box") + 1] ?? "" : null;
    const shardArg = opts.includes("--shard") ? opts[opts.indexOf("--shard") + 1] ?? "" : null;
    const grepAt = opts.findIndex((o) => o === "-g" || o === "--grep"), grepArg = grepAt >= 0 ? opts[grepAt + 1] ?? "" : null;
    const repeatArg = opts.includes("--repeat-each") ? opts[opts.indexOf("--repeat-each") + 1] ?? "" : null;
    const boxSpecs = op === "run" && boxArg === "e2e" && shardArg == null && dash >= 0; // what follows `--` names browser specs, not a command
    const boxShard = op === "run" && boxArg === "e2e" && !boxSpecs; // a browser shard is named, so it takes no command
    const boxPart = op === "run" && boxArg === "part"; // what follows `--` names test files or genres, not a command
    const withChanges = opts.includes("--with-changes"), withUntracked = opts.includes("--with-untracked");
    const commitArg = opts.includes("--commit") ? opts[opts.indexOf("--commit") + 1] ?? "" : null;
    const wArg = opts.includes("--workers") ? opts[opts.indexOf("--workers") + 1] ?? "" : null;
    const workers = wArg == null ? 1 : /^\d+$/.test(wArg) ? Number(wArg) : 0;
    const tArg = opts.includes("--max-time") ? opts[opts.indexOf("--max-time") + 1] ?? "" : null;
    const maxTime = tArg == null ? maxTimeFromEnv() : parseMaxTime(tArg);
    if (op === "__job") await runJob(rest[0]);
    else if (op === "__supervise") await runSupervise();
    else if (op === "submit" || op === "run") {
        if (boxShard && dash >= 0) { console.error("test-slot.mjs: refused: --box e2e takes no command; the shard is never run on the laptop instead"); process.exit(2); }
        if ((grepArg != null || repeatArg != null) && !boxSpecs) { console.error("test-slot.mjs: refused: -g and --repeat-each before -- are for run --box e2e with named specs"); process.exit(2); }
        if (!cmd.length && !boxShard && !boxSpecs) { console.error(`usage: test-slot.mjs ${op} [--kind unit|e2e|batch [--workers N]] [--max-time MIN] -- <command…>`); process.exit(2); }
        if (Number.isNaN(maxTime)) { console.error(`test-slot.mjs: --max-time is a whole number of minutes from 1 to ${MAX_TIME_MAX_MIN}`); process.exit(2); }
        if (!["unit", "e2e", "batch"].includes(kind)) { console.error("test-slot.mjs: --kind must be unit, e2e or batch"); process.exit(2); }
        if (wArg != null && (kind !== "batch" || workers < 1 || workers > BATCH_MAX_WORKERS)) { console.error(`test-slot.mjs: --workers is for --kind batch only, an integer from 1 to ${BATCH_MAX_WORKERS}`); process.exit(2); }
        if ((boxArg != null || commitArg != null || shardArg != null) && op !== "run") {
            console.error("test-slot.mjs: --box, --commit and --shard are for run only");
            process.exit(2);
        }
        if (op === "submit") {
            const { ticket, shared, refused } = submit({ cmd, kind, workers, maxTimeMs: maxTime });
            if (refused) { console.error(`test-slot.mjs: refused: ${refused}`); process.exit(2); }
            const capNote = shortCommandFor(cmd) ? `\ncap:  ${Math.round((maxTime ?? SHORT_CAP_MS) / 60_000)} min (a short build or type check is stopped over its 2 min cap; not requeued)` : kind === "batch" ? `\ncap:  ${Math.round((maxTime ?? BATCH_TIME_CAP_MS) / 60_000)} min (a batch job is stopped at its cap; split longer work into chunk jobs)` : "";
            console.log(`${ticket}${shared ? "  (the same tree and command was already queued: sharing its run)" : ""}\nwait: node scripts/test-slot.mjs wait ${ticket}\nlog:  ${path.join(slotDir(), `${ticket}.log`)}${capNote}`);
        } else {
            if ((withChanges || withUntracked) && !boxPart && !boxSpecs) { console.error("test-slot.mjs: refused: --with-changes and --with-untracked are for --box part only, or --box e2e with named specs"); process.exit(2); }
            if (boxArg != null || commitArg != null || shardArg != null) {
                if (boxArg == null || commitArg == null) {
                    console.error("test-slot.mjs: refused: --box <build|unit|e2e|part> and --commit <full sha> must be given together");
                    process.exit(2);
                }
                const tooOld = floorRefusal();
                if (tooOld) { console.error(`test-slot.mjs: refused: ${tooOld}`); process.exit(2); }
                if (boxMark(process.cwd()) === "never") { console.error(`test-slot.mjs: refused: ${NEVER_SENT}`); process.exit(2); }
                let only = null, change = null, specs = null;
                if (boxPart) {
                    // The table of the checkout whose commit is sent, which may be another clone than this script's.
                    const table = genreTable(path.join(process.cwd(), "scripts", "test-genres.mjs")) ?? genreTable();
                    const named = table ? partOnly(cmd, table) : { refused: "cannot read scripts/test-genres.mjs" };
                    if (named.refused) { console.error(`test-slot.mjs: refused: ${named.refused}`); process.exit(2); }
                    only = named.only;
                }
                if (boxSpecs) {
                    const named = browserSpecs(cmd, { grep: grepArg, repeat: repeatArg });
                    if (named.refused) { console.error(`test-slot.mjs: refused: ${named.refused}`); process.exit(2); }
                    specs = named.specs;
                }
                if (boxPart || boxSpecs) {
                    if (withUntracked && !withChanges) { console.error("test-slot.mjs: refused: --with-untracked goes with --with-changes"); process.exit(2); }
                    if (withChanges) {
                        change = /^[0-9a-f]{40}$/.test(commitArg) ? uncommittedChange({ cwd: process.cwd(), commit: commitArg, withUntracked }) : { refused: "commit must be a full 40-character sha" };
                        if (change.refused) { console.error(`test-slot.mjs: refused: ${change.refused}`); process.exit(2); }
                        console.error(`test-slot: sending the change of ${change.files.length} file(s), ${change.patch.length} bytes; nothing private may be in it:\n${change.files.map((f) => `  ${f}`).join("\n")}`);
                    }
                }
                const ac = new AbortController();
                let signalName = null;
                const onSignal = (name) => { signalName ??= name; ac.abort(); };
                const onInt = () => onSignal("SIGINT");
                const onTerm = () => onSignal("SIGTERM");
                process.once("SIGINT", onInt);
                process.once("SIGTERM", onTerm);
                let boxed;
                try {
                    boxed = await attemptBoxJob({ job: boxArg, sha: commitArg, shard: shardArg, specs, only, change, shardRoom: browserShardFits, cwd: process.cwd(), signal: ac.signal });
                } finally {
                    process.removeListener("SIGINT", onInt);
                    process.removeListener("SIGTERM", onTerm);
                }
                if (boxed.cancelled || signalName) {
                    console.error("test-slot.mjs: box job cancelled");
                    process.exit(signalName === "SIGTERM" ? 143 : 130);
                }
                if (boxed.refused) { console.error(`test-slot.mjs: refused: ${boxed.refused}`); process.exit(2); }
                if (boxed.ok) {
                    console.log(boxed.summary);
                    for (const title of boxed.failing ?? []) console.log(`  ✖ ${title}`);
                    console.error(`raw log: ${boxed.rawLogPath}`);
                    if (boxed.pictures) console.error(`pictures: ${boxed.pictures}`);
                    if (boxed.picturesLost) console.error("pictures: the box kept some, and they could not be fetched");
                    process.exit(boxed.exit);
                }
                if (endsWithoutLaptop(boxArg, boxed)) { console.error(boxNoResultLine(boxed.reason)); if (boxed.rawLogPath) console.error(`raw log: ${boxed.rawLogPath}`); process.exit(BOX_NO_RESULT_EXIT); }
                console.error(boxFailureLine(boxed.reason));
            }
            const r = await acquire({ cmd, kind, workers, maxTimeMs: maxTime, ...(boxArg != null ? { deps: { autoRouteEnabled: () => false } } : {}) }).catch((e) => { if (e.code !== "TEST_SLOT_REFUSED") throw e; console.error(e.message.replace("test-slot:", "test-slot.mjs:")); process.exit(2); });
            if (r.supervised) process.exit(r.code);
            const run = atGrant(cmd, r.jobs).cmd;
            const child = spawn(run[0], run.slice(1), { stdio: "inherit", env: { ...process.env, ...(r.jobs ? { TEST_SLOT_JOBS: String(r.jobs) } : {}) } });
            // The wrapper still exits 128 for a signalled child; the RECORD is null, so the queue's cool-off sees one.
            child.on("exit", (c, s) => { process.exitCode = c ?? (s ? 128 : 1); });
        }
    } else if (op === "wait" && rest[0]) {
        const job = await waitFor(rest[0]);
        console.error(`test-slot: ${job.ticket} ${job.state}${job.exit != null ? `, exit ${job.exit}` : ""}`);
        if (job.state === "boxed") { console.error("test-slot: this run left the laptop queue for the box; the process that started it reports the result, or waits here again under a new ticket"); process.exit(MOVED_EXIT); }
        if (job.state === "timedout" && job.kind === "short") console.error(`test-slot: stopped over its cap: this short build or type check ran past its ${mins(job.capMs ?? SHORT_CAP_MS)} cap and is not requeued`);
        process.exit(job.state === "done" ? (job.exit ?? 1) : job.state === "timedout" ? 124 : 1);
    } else if (op === "cancel" && rest[0]) {
        const was = cancel(rest[0]);
        console.log(was ? `cancelled ${rest[0]} (was ${was})` : `no queued or running job ${rest[0]}`);
    } else if (op === "status") {
        printStatus();
        if (sharedNever(process.cwd())) console.log("testslot.box: this clone's shared config says never, so no worktree of it sends anything to the box; `git config --local --unset-all testslot.box` ends that");
    } else if (op === "box") {
        const r = setBoxMark(process.cwd(), String(rest[0] ?? ""));
        if (r.refused) { console.error(`test-slot.mjs: box refused: ${r.refused}`); process.exit(2); }
        const shared = r.mark === "never" && rest[0] !== "never" && sharedNever(process.cwd());
        console.log(r.mark === "never" ? `testslot.box: nothing is sent from this worktree to the box${shared ? ", because the clone's shared config says never" : ""}` : "testslot.box: a waiting run of named tests may go to the box from this worktree, with its uncommitted and unpushed work");
        if (shared) process.exit(1);
    } else if (op === "raise-floor") {
        const r = raiseFloor();
        if (r.refused) { console.error(`test-slot.mjs: raise-floor refused: ${r.refused}`); process.exit(2); }
        console.log(raiseFloorLine(r));
    } else { console.error("usage: test-slot.mjs submit|run [--kind unit|e2e|batch [--workers N]] [--max-time MIN] [--box build|unit --commit SHA (run only)] -- <command…> | run --box e2e --shard 1..4 --commit SHA | run --box e2e --commit SHA [-g PATTERN] [--repeat-each N] -- <specs> | run --box part --commit SHA -- <test files or genres> | wait <ticket> | status | cancel <ticket> | box never|changes|unset | raise-floor"); process.exit(2); }
}
