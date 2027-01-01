---
name: test-slot
description: The machine-wide queue every local test run goes through (up to three runs at once under a memory budget, workers sized from free memory). Use when `npm test` prints a waiting line, when you want to start a suite without blocking on it, or before a full suite in a clone that has not pulled the queue.
---

# test-slot: a few test runs on the machine at a time, under a budget

`scripts/test-slot.mjs` is ONE queue shared by every clone and session on this machine. Every local test runner goes
through it: each `scripts/test.mjs` spawn (so `npm test` and the genres), Playwright's main process, and
`npm run coverage`. Up to 3 runs go at once (`TEST_SLOT_MAX_RUNS` overrides), 13 workers between them (cores − 2). A
queued run starts when free memory, less the 25% reserve, less what the running runs planned and do not hold yet, leaves
room for its minimum (2 workers for unit, 3 for a full suite, 1 for e2e) at the run's price, `base + slope × workers` (see State and
sizing); it gets the most workers that room buys, up to its kind's cap. FIFO among the admissible: a job is passed only by one that fits while it does not (a small
e2e probe past a waiting suite). With nothing running the head always starts, on one worker if that is all there is.
After a run dies by a signal (no exit code; `lost`, not `done`, when it dies inside its first second) admission starts one
run at a time for 30 s: a wave of kills must not become a wave of starts. The QUEUE's record is what this keys on: a
signalled child is recorded with no exit code whichever way it was started (`acquire`, `run`'s child — whose wrapper
still exits 128 — or a detached `__job`), and a killed run writes no footprint, since its peak is what it held when it
died, not what it costs.
Why the limits: on 2026-11-08 nine runners from different sessions ran at once (34 workers, 27 GB of swap); one at a
time then queued twelve sessions' suites behind a single 3-worker run.

```bash
node scripts/test-slot.mjs submit [--kind unit|e2e|batch] [--workers N] [--max-time MIN] -- <command…>   # queue a DETACHED job; prints its ticket, returns at once
node scripts/test-slot.mjs wait <ticket>                            # block until it ends; prints the log's tail, exits with its code (124: stopped at its time cap; 3: the run moved to the box, not a failure)
node scripts/test-slot.mjs status                                   # what runs, what waits, the last finished jobs
node scripts/test-slot.mjs cancel <ticket>                          # take a queued job out, or stop a running one
node scripts/test-slot.mjs box never|changes|unset                  # whether THIS worktree may send its runs to the box (Automatic box routing)
node scripts/test-slot.mjs raise-floor                              # owner only, from a clone at main: write this copy's SCRIPT_VERSION as the queue's floor
node scripts/test-slot.mjs run [--kind unit|e2e|batch] [--workers N] [--max-time MIN] -- <command…>      # wait in the FOREGROUND, then run the command here
```

## In a Claude Code session

Either run `npm test` (it waits in the foreground and prints the result), or do not block: `submit` the command, then
run `node scripts/test-slot.mjs wait <ticket>` in the BACKGROUND (the `background-work` skill) and let its completion
notice arrive while you do other work.

A waiting runner prints `test-slot: waiting for pid N (<clone>, <command>, W workers, held 3m) and pid … (<why>); K ahead
of you` at the start and every 30 s, where `<why>` is the cap, the workers or the memory that holds the queue's first
waiting job. When its turn comes it prints the grant line:
`test-slot: 5 workers (~2.6 GB for the run: 1.6 GB + 205 MB a worker, from 12 runs of this command; 18.2 GB available, 6.0 GB
reserved; run 2 at once, 9 workers between them)`. `from` says what priced it: runs of this command, runs of commands like this one
(the class), runs of this kind, or "unmeasured: the defaults". A waiting job's reason reads `memory: 1.5 GB above the reserve, 2 workers take ~2.2 GB`.
When the alone rule starts a run on fewer workers than its kind's floor, the line says so and why: `; started alone below
its kind's 2-worker floor: 1.9 GB above the reserve, 2 workers take ~4.8 GB; with nothing running it starts anyway`.

Give up a waiting run with `node scripts/test-slot.mjs cancel <ticket>`, never `pkill`, `killall` or `kill` by pattern,
and never a direct `node --test` to skip the wait. On 2026-11-28 a subagent's `pkill -f … -P 0` read `-P` and `0` as two
patterns, and `-f 0` matched every command line with a zero in it: SIGTERM to 46 launchd jobs, the browser's and the
editor's helpers among them. The whole incident: [`CASE_2026-11-28_PKILL.md`](../../../docs/plan/repl/CASE_2026-11-28_PKILL.md).

## Non-test jobs: `--kind batch`

A probe, a scan or a notebook data run that is not a test but wants the machine-wide memory lock is submitted as
`--kind batch`, never as `--kind unit` (that sizes it as a suite, puts its memory into the unit figures and takes a
slot ahead of tests). The rule of 2026-11-09:

- It declares the cores it really uses, `--workers N` (1 to 6, default 1); the queue grants all N or none. `--workers`
  with no value, outside 1..6, or with another kind exits 2.
- Alone, both caps still hold: the always-starts rule is for a run sized from free memory, not a declared count. So a
  submit (or `run`) exits 2 with the figures when N exceeds the machine's worker cap (cores less two: 2 on a 4-core box),
  or when nothing runs and N workers' memory exceeds the room above the reserve; ask for fewer. Waiting would never end
  on a small box, and granting fewer breaks all-or-nothing. Submitted while something runs, it queues and waits for both.
- The same command submitted with a different N is a different job (the dedupe key carries N). It also carries the
  recorded environment subset (the variables a detached job is given, sorted, secrets excluded), so a submit that
  differs in one of them (say `E2E_MODEL`) is a different job too. A variable the job is never given does not separate
  two submits.
- Every queued test job is judged before a batch job, whatever the submit order, until the batch job has waited 30
  minutes (`BATCH_AGE_MS`): a batch job that has waited 30 minutes is judged in submit order with the tests. One batch
  job runs at a time, the 20-minute cap and the memory rule stay. An aged batch job that does not fit the memory budget
  is passed over and stays queued, so tests behind it are still judged; it is retried on the next pass.
- It counts toward the 3-run and 13-worker caps like any run.
- Chunk it to about five minutes or less. A batch job is capped at 20 minutes (`BATCH_TIME_CAP_MS`): it defaults to
  that cap, and a submit or `run` asking for more with `--max-time` exits 2 with `a batch job may run at most 20
  minutes; split the work into chunks and submit each chunk as its own batch job`. Split longer work into chunks and
  submit each as its own batch job, so other batch tickets interleave; a ticket queued before this cap (script version
  3) keeps the cap it was queued under. At the cap the queue stops only that ticket's recorded process group, the
  record ends `timedout` (`wait` exits 124), the log says to split the work into chunk jobs, and no footprint is
  written. A run past 15 minutes is marked `overran: true` in its footprint (every footprint has `durationMs`) so
  the chunk can be tuned. The wall-clock cap below still applies.
- Its price is fitted from the batch footprints only; with none yet it takes the unit price (the defaults when unit is
  unmeasured too). Batch lines never size a test run.

## Short builds and type checks

Five exact commands are classified `short` by their full argv, whatever `--kind` the submitter passed: `npm run build`, `npm run build:all`, `npm run -s build`, `npm run -s build:all` and `npx tsc --noEmit -p .`. No other command enters the class: a chain such as `sh -c "npm run -s build:all && npx tsc --noEmit -p ."` stays a batch job, so submit its build and its type check as separate runs. A test run can never be short, and `--kind short` exits 2. The label cannot be chosen, only matched. The rule of 2026-12-25:

- One worker at a fixed 2 GiB estimate (`SHORT_MEMORY_BYTES`), with no alone-starts exemption: it needs 2 GiB above the reserve even when nothing else runs. The queue history's sampled peaks were 0.95 GB for `npm run build:all` and 1.45 GB for `npx tsc --noEmit -p .`, lower bounds because the 2 s sampler misses the shortest 2-4 s runs; 2 GiB keeps about a third above the highest measured peak until `short-runs.jsonl` has better samples. The estimate is fixed, not fitted from footprints.
- At most one short job runs at a time. It is judged ahead of every other waiting job, batch jobs included, and may run beside a batch or test job when its 2 GiB fits; it counts toward the 3-run and 13-worker caps. A short job whose estimate does not fit stays queued and later jobs are still judged.
- It is capped at 2 minutes (`SHORT_CAP_MS`), and `--max-time` may not ask for longer (a submit asking for more exits 2). At the cap the queue stops its recorded process group, the record ends `timedout`, `wait` exits 124 and says it ran past its 2 min cap and is not requeued; nothing requeues it in another class. A shorter `--max-time` is kept. The common memory cap applies too: 8 GB at the fixed estimate ("The memory cap").
- `--workers` other than 1 is refused; a short job always runs on one worker.
- It is never routed to the box, even with `auto_route` on: a box build leaves no `dist/` on this laptop.
- Each finished short job appends one line to `short-runs.jsonl` in the queue folder (`at`, `ticket`, `waitMs`, `durationMs`, `state`, `exit`, `capMs`, `shape`) and never writes `footprints.jsonl`, so short jobs do not price test runs. The wait and run time are what make the class's gain readable after a day.

## The wall-clock cap

Every job, of every kind, is stopped once it has run past its cap (rule of 2026-11-12). The default cap is the longer of
50 minutes (test.mjs's own 45-minute watchdog plus five, so a stuck suite fails there first, with its diagnostic) and 5×
the p90 duration of that kind's footprints. For a batch job the default is 20 minutes and `--max-time` may not
exceed it (see `--kind batch` above). `--max-time <minutes>` on `submit` or `run` (1 to 1440), or
`TEST_SLOT_MAX_TIME=<minutes>` for `npm test` and Playwright, replaces it; two sessions sharing one queued job get the
longer ask. Every job owns a RECORDED process group: a detached job's `__job` leads its own group, and an attached job
runs its command under a detached supervisor that leads the group (`pgid` = supervisor pid) with stdio and the exit
status forwarded to the waiting runner. Past the cap, the recorded group gets SIGTERM once, then SIGKILL 30 s later for
anything still alive; the slot is freed once the group is gone (or the final SIGKILL has been sent). A descendant the job started is snapshotted by pid and start identity when a stop begins and sampled at each memory check, so one that started its own process group or session is stopped by pid too. The record ends
`timedout` (`wait` exits 124), the log says why, and no footprint is written. The check runs on every read of the queue,
like reclaiming a dead holder. A running job granted before the cap existed gets the default on the next read. `status`
shows why each waiting job waits, and each running job's cap, and marks it SLOW once it has run 3× its kind's usual. Why: on 2026-11-11 a detached loop of
direct `node --test` runs with `--test-timeout=0` spun in a file's `before()` for 19.6 hours. It held three workers and a
5.4 GB plan, so every queued suite waited and every bench sweep found no room. A multi-run repro either declares
`--max-time` or goes in as one job per run.

## The memory cap

Each job's grant records a memory cap: `min(ceiling, 2 × the price it was admitted at (base + slope × workers) + 4 GB)`,
where the ceiling is `min(16 GB, two thirds of physical memory)`, read at the queue's start from `os.totalmem()` (a
24 GB machine gets 16 GB, a 12 GB machine 8 GB), from the same real-footprint figure admission prices and records
peaks from (`footprint -f bytes` on macOS, which counts compressed and swapped pages; Linux `/proc/<pid>/status`
RssAnon + RssShmem + VmSwap; RSS only where neither exists). The full unit suite (about 7 GB admitted at 8 workers,
from recorded peaks) lands on the 16 GB ceiling; a 1 GB + 0.5 GB/worker job at 8 workers gets 14 GB; a run admitted
at 0.58 GB gets 5.16 GB (rule of 2026-12-25). The queue samples the job's whole process tree with one `footprint` call
for the tree every 2 s while the tree is under half its cap and grew less than 1 GB since the last sample, otherwise
every 500 ms (`MEMORY_SAMPLE_FAR_MS`, `MEMORY_SAMPLE_NEAR_MS`, `MEMORY_GROWTH_NEAR`). A reading that fails, or a
fallback to RSS on a platform where a footprint reader is expected (macOS, Linux), is not stored as the last good
figure and is counted in the ticket record's `memoryReadFailures`; the interval goes to 500 ms (`MEMORY_SAMPLE_NEAR_MS`)
and stays there until a reading succeeds, while the last good figure is kept for the growth test. An RSS-only
platform's reading is not a failed reading. A sample at or over the cap
sends SIGKILL at once to the whole tracked tree, only the processes the queue started, walked from the job's own pid
or tracked since it started (never by name or pattern; SIGTERM then SIGKILL 30 s later stays for timeout and cancel
only). The ticket ends `failed` with exit 137, is never requeued and writes no footprint; the log and stderr carry one
line naming the ticket, peak and cap: `test-slot: stopped: used <peak>, cap <cap> (<ticket>, memory cap)`. The cap stays
in force until the tracked tree is gone: during the 30 s stop grace after a cancel, a timeout or the direct child's
exit, sampling continues and a sample at or over the cap sends SIGKILL at once to the tracked tree; the ticket keeps
its first cause (cancelled, timed out, or the direct child's exit), adds the memory line and writes no footprint. A
detached job's own process outlives the stop signal to do this, and records no exit code for a stopped run. The ticket
record also carries `queuePeakRss`: the sum of all queue trees sampled at that job's peak, with no limit on the sum of
running jobs in this version (kept so the question can be settled on figures later). Worst case, as an expectation
rather than a measurement: one job at its cap beside two full suites at their admitted price is about 16 + 7 + 7 = 30
GB on a 24 GB machine, so the machine swaps for up to one sample interval before the over-cap job is killed, and the
cap bounds it there. A tree that outlives its job (timeout, cancel or a memory stop) is reaped the same way, by pid
and start identity, so a grandchild in a process group of its own counts toward the footprint and is stopped, while a
process the queue did not start is never touched.

Attached runners keep their terminal: while queued, a terminal signal ends the waiting process and its ticket is
abandoned on the next read; once granted, the waiting parent forwards SIGINT/SIGTERM/SIGHUP to the supervisor's group,
and the supervisor ends the group if the waiting parent dies (SIGKILL included), detected when the IPC channel to the
parent closes. A command that exits leaves no child alive in
its group: the leader of the group stops surviving members before the ticket ends. Only the RECORDED `pgid` and the job's own tracked tree are ever
signalled, never a pattern and never pid 0, 1 or the caller's own group; a reused pid (leader alive at a different start
identity) is skipped, while a dead leader whose group still has members stops those original members. An ended record is
never signalled again: the first read that finds its group empty records `groupGoneAt`, and `finish` sets it once the
group is stopped. Old records with no `pgid` are read as `pgid = pid` for a detached job while live (the base code
spawned `__job` detached), under the same guards as any `pgid`; an old attached record with no `pgid` is signalled by
its recorded leader pid alone.

## The script-version floor

`scripts/test-slot.mjs` carries `SCRIPT_VERSION` at its top; the queue folder stores a floor in `script-version`, a plain non-negative integer in its own file (never a field of `queue.json`, which an old copy rewrites without reading it). A copy whose `SCRIPT_VERSION` is below the floor refuses to queue: `submit` and `run` exit 2, `acquire` throws `TEST_SLOT_REFUSED`, and the line names this copy's version, the floor, and the update command — `git fetch origin && git merge origin/main` (merge main into that clone, do not re-clone) — then says to retry. `submit` never writes the floor file.

The floor is raised only by an explicit `node scripts/test-slot.mjs raise-floor`, run by the owner of the script from a clone at main after the version bump has merged. A branch copy must not raise it before merging: it would refuse every lane with no way to comply, and an abandoned branch would leave it raised. `raise-floor` refuses, writing nothing, when the working tree's copy differs from origin/main's (`git diff --quiet origin/main -- scripts/test-slot.mjs` exits 1) or when that check cannot run (says why); otherwise it takes the queue's lock, writes its `SCRIPT_VERSION` when above the stored floor by tmp+rename, never lowers, and prints old and new floor (`test-slot: script-version floor 0 -> 1`; at or below the floor it writes nothing and says `stays N`).

A missing floor file means floor 0, silently; an unreadable or malformed one warns once per folder per process and is read as 0, so it never blocks a run. Only a well-formed integer above this copy's version refuses. Every `run --box …` and `scripts/mutate-box.mjs` check it too and exit 2 before anything is sent. `wait`, `cancel` and `status` never check the floor, so a stale copy can always cancel its ticket. Every job submitted by a versioned copy carries `sv`; a live ticket without an integer `sv` (written by a copy that predates the check) is named once in a warning and every such row is tagged `unversioned copy` in `status`, but nothing is refused, cancelled or signalled.

## Opt-in box job (`run --box`)

`node scripts/test-slot.mjs run --box <build|unit> --commit <full 40-character sha> -- <command…>` is the only opt-in box path; without both flags `run` never reads the box config or makes a box request. Before reading the config or sending anything it requires a named job, a clean window-ml checkout whose HEAD is that commit, and a commit reachable from a pushed branch head on window-ml's GitHub remote (checked with `git ls-remote origin`, not local refs). The script reads the two config files under `~/.config/test-jobs/` itself and never prints, logs or passes the address or key; requests follow no redirects, and every transport or protocol failure becomes one fixed reason (`unreachable`, `timeout`, `unauthorized`, `frozen`, `bad reply`, `unknown state`) with no error text. The enqueue body carries `dagRunId` beside `params`; the client-chosen id is 128 crypto-random bits as one safe path segment, and a reply shape that does not carry that same id (another id, an unsafe id or no id) is `bad reply`, resolved against the client's own id without addressing the replied id.

**One browser shard: `node scripts/test-slot.mjs run --box e2e --shard <1-4> --commit <full sha>`**, with no `-- <command…>`. The box gets the commit and the shard number and nothing else, and reads the shard's files from that commit, the same list CI runs. It is never routed there automatically, and it never falls back: without a result it prints the fixed reason and exits 4, since the laptop would otherwise run a whole shard. Its wait is 140 polls (35 minutes), past the box's own 30 minute limit. `node scripts/e2e-shards.mjs compare <ci.log> <box.log>` lists the tests that differ between CI's log of the shard and the box's. The box runs one shard at a time, so a second one is refused as `busy`.

**Named browser specs: `node scripts/test-slot.mjs run --box e2e --commit <full sha> [-g <title pattern>] [--repeat-each <1-10>] -- <specs>`**, at most 40 files under `tests/e2e/`, each with an optional `:line`. Retries are off there. The commit must be the clean, pushed HEAD, or add `--with-changes` as for a part (below). It waits up to 10 minutes for its place, then ends as `busy`. Exit 0 is a pass, 1 a failed test, with the failed titles printed, and 4 no result, for example `no test matched` or `every test was skipped there`; nothing runs on the laptop instead. Pictures the specs save under `tests/e2e/artifacts/` come back as one archive, its path printed as `pictures:`. Specs that need a real process host skip there: run those on the laptop. Not for timings, and not while someone runs a timed model test on the box: ask the desk if unsure.

**A part of the unit suite: `node scripts/test-slot.mjs run --box part --commit <full sha> -- <test files or genres>`**, names of `scripts/test-genres.mjs` and no flags, files or genres but not both, never the live tests. The commit must be the clean, pushed HEAD, as for the other jobs. It is sent only when the box has a free slot for it, and it ends after 10 minutes. Exit 0 is a pass and 1 a failed test or a named stop; exit 4 is no result (`busy`, `refused by the box`, `stopped on the box`, `no test counts` or a transport reason): there is no verdict, and nothing runs on the laptop instead. Private work may run there: the box is the owner's own machine. It still never goes to a public place.

**With your uncommitted change: add `--with-changes`.** The commit is then a pushed one, HEAD or an ancestor of it, and everything your tree has beyond it goes as one diff. New files that are in no commit, staged or not, are listed and refused until you add `--with-untracked`. A path git's ignore rules match never goes, not even force-added or committed. Refused, with the file named: every name in `scripts/box-private-names.json` (keys, `.env` files, credentials, `.ssh`, `tmp` and `scratchpad` folders), in any folder and case, the root's `package.json`, `package-lock.json` and `.npmrc`, a binary file, a link, a mode change, a file marked `assume-unchanged` or `skip-worktree`, more than 200 files, 1 MiB, or 110,000 characters once compressed for sending. Deleted files go too; a renamed one goes as one deleted and one new file. The files sent are listed first: read the list. On the box the checkout is deleted after the job; the scheduler's run history keeps the diff for 3 days. The result reads `box part with uncommitted change <hash> on <sha>` and says nothing about the commit alone.

The client chooses a run id and sends it with the enqueue request. If the enqueue reply is lost or fails, it asks the box for that id's state: a run it finds is stopped by that id before falling back, and one it does not find is not submitted again. There is no automatic resubmit. If that state query itself cannot reach the box, the run may remain there under the known id until the box's time cap ends it. A run the cap ended is reported as `timeout`, never as a test failure.

The fallback reason is `timeout` for a lost enqueue reply, including when its state query itself times out or cannot reach the box; a failed enqueue reply (non-200 including HTTP 500, malformed JSON, or a 200 reply with another id or no id) keeps `bad reply`. The wait is a counted poll loop, not a wall-clock deadline: at most 4 polls in `queued` (1 minute at 15 s) end `frozen`; a run still going at the script's limit, 50 minutes for `unit` where the box itself stops one at 44, is stopped and ends `still running at this script's limit`: there is no result, the command exits 4 and nothing runs on the laptop instead, so decide yourself whether to run it again; three consecutive transport failures (`timeout` or `unreachable`) end the wait with that reason, and a successful poll resets the streak. One interrupted by SIGINT/SIGTERM while a run id is known is stopped by the run id this process enqueued before falling back (SIGINT/SIGTERM exits nonzero without falling back); only that id is ever sent to stop. On any other of the fixed failure reasons the command falls back to the laptop queue exactly as `run` without the flag. A failed box job the box stopped for memory or out of time is a completed failed box result (exit 1, no laptop fallback, no resubmit), for every box job kind (`unit`, `build`), classified structured-code first: a structured reply exit code 80 or 124 is a stop; with readable counts (all four unit summary counts) the summary keeps the counts and adds `; stopped: out of memory on the box after the counts` or the matching out-of-time clause (even all-pass counts, still failed at exit 1), and without readable counts it is the fixed line `box <job> <sha>: failed; stopped: out of memory on the box, not a test result` or the matching out-of-time line. With no structured 80/124 and readable counts, the run is a normal box result with its counts and every marker-like phrase in the log is ignored (`stopped: out of memory`, `stopped: out of time`, `exit status 124` and `out of time` included). With no structured reply code, no readable counts and a failed state, a log carrying `stopped: out of memory`, `stopped: out of time`, or `exit status 124` together with `out of time` reports the fixed not-a-test line; no marker is `bad reply` as before (or the normal box result where the job had no count contract). A structured code in the reply is preferred over a log marker, and a result that passed stays passed with its counts even when its log carries any of these markers. Only a transport fault or an unreadable reply falls back, once. The raw log is still saved under `box-logs/` in every case. A unit result counts only when the raw log has the four counts, the exact skipped-title multiset from `scripts/test-slot-box-skips.json`, a `chromium: available` line after `npm ci`, and a fail count matching the terminal state (`succeeded` needs 0, `failed` needs >0); any miss is `bad reply`, stops the client's own run id and falls back. A failed unit job with parseable counts and the expected skip set is a completed box result (exit 1), not retried on the laptop. A completed box job prints one safety-checked summary line labelled `box` with the job and sha (for `unit`: tests, pass, fail and skipped counts), never raw log text; the raw log is written only under the laptop's queue cache (`box-logs/`), mode 0600, for every completed or failed job including cap-ended and unparseable fallbacks. Box results are advisory and never stand in for laptop-queue or CI evidence.

## Automatic box routing

Automatic routing is shipped disabled. A person turns it on by creating one file, `auto_route`, in the fixed config folder `~/.config/test-jobs/`; no argument or environment variable enables it, and automatic routing never reads `TEST_SLOT_BOX_DIR`. With the switch present, the queue script inside every session reads the two config files and calls the box for itself, not only a dedicated CI lane; turning it on therefore covers every session's test runs on the machine. A session whose permission settings refuse the call falls back to the laptop with the fixed line; do not route around a refusal.

With `auto_route` alone, only one command shape may auto-route, and the box receives only the job name and the full checked-out commit sha, never the command text: the full CI unit suite (`node scripts/test.mjs` or `npm test` with no genres, files, shard or name filters, optional `--jobs`). Builds are never auto-routed (`npm run build` and `node build.mjs` stay on the laptop, because a box build leaves no built `dist/` here); only an explicit `run --box build --commit <sha>` may send a build. A lane's local pre-commit unit run and a reviewer's unit run may count a box result; CI, required checks and mutation runs must not use it. A run whose environment carries `LIVE`, `NODE_OPTIONS`, or any `E2E_`, `WML_`, `BENCH_`, `REVIEW_LOAD_` or `OPENWEBUI_` variable stays on the laptop, since a box job named only by job and sha would not be that run. A copy below the queue's `script-version` floor refuses with the version message and exit 2 before reading or writing the queue or contacting the box. Before any request the checkout must be clean at that commit and the commit reachable from a pushed window-ml branch head. With the switch on, an eligible job goes to the box first even when the laptop is free. Before sending the run the client reads the box `tests` queue and takes a slot only when `queuedCount` is 0 and `runningCount < maxConcurrency`; a queued reading beside a free running slot is read once more after 2.5 s, since a just-submitted run is counted as queued for about a second. A full or busy box takes the laptop at once without enqueueing, so a run never waits in the box queue while a laptop slot is free; a queue read that fails or does not answer inside the existing 15 s request timeout prints the fixed fallback line once and takes the laptop. A run that does not qualify never asks the box. Missing config makes zero requests and falls back once. A box result prints its summary and local raw-log path and returns without a laptop ticket; a box failure prints the fixed fallback line once and takes the laptop queue once. SIGINT, SIGTERM or SIGHUP while the box run is awaited stops the client's own run once and exits 130, 143 or 129, as the explicit `--box` path does. `SCRIPT_VERSION` 5 adds box-first routing, 6 adds the memory cap and the box memory/time stop results, 7 adds the short class, 8 adds the hold and the three-worker rule below, 9 holds `node --test` to its grant and prices Python test files by the worker (State and sizing), 10 counts a wait for memory or workers when a full suite is placed, 11 adds the runs of named tests and the `testslot.box` setting below, 12 reads that setting before a run leaves the queue and keeps `decisions.jsonl`, 13 sends uncommitted and unpushed work unless the setting is `never`, compressed, 14 checks the floor on every box call, and 15 adds named browser specs. A copy at version 7 ignores the hold and the three-worker rule: it can start a held run on the laptop early, or with two workers, but never a second time. A copy at version 8 starts `node --test` without the limit. A copy at version 10 does not read `testslot.box`, so `never` holds only once the floor is 11. Copies at versions 11 and 12 read unset as pushed commits only.

**A full suite that waits here is placed again.** Its own process reads the box queue once a minute and compares two estimated finishes: the wait for a slot plus the run itself, and for the box 20 s of set-up and 7.5 s for half a status poll. The run time is the median of the last five records of that handler (25 min on the laptop and 15 min on the box without a record). The laptop wait counts slots in queue order. A suite that finds a slot free but no room, in memory or workers, is counted to wait at least until the first running job ends, and as long again as it has waited already. The run moves only for a finish more than 2 min earlier; a tie stays on the laptop.

- The box should finish first and is full: the laptop holds the run (`held for the box`), and other runs may start. Every look judges again, so the laptop takes it back as soon as that is better.
- The box has a free slot: the worktree's mark and whether the commit is pushed are read while the ticket is still in the queue. If both allow it, the ticket ends as `boxed`, then the run is sent. If the box does not take it, it gets its old place in the queue back under a new ticket. `wait` on the `boxed` ticket says that the run left for the box and exits 3, neither a pass nor a failure: the process that started the run reports the result.
- The box refuses the commit, because it is not pushed for example: the run says why (`this run stays on the laptop: …`) and is not offered or held again. A full suite can go to the box only as a pushed commit.
- The box is silent or the switch is off: the hold ends at the next look. A hold that its process does not renew ends after 3 min.

**On the laptop a full suite needs three workers**, alone or not; with two it does not finish inside the runner's 45 min limit. `npm test -- --jobs 2` still gets two. The waiting line names the reason: do not submit again. After 30 min a full suite is not held any more, and no later test or batch job passes it, as long as it would fit once every running job has ended. When it would not, or nothing runs, later jobs that fit still start.

**A waiting run of named test files or genres may go to the box too, once a second switch file is there**: `auto_route_parts`, beside `auto_route`. Without it such a run never leaves by itself. The run must be the whole command, as `npm test -- core`, `node scripts/test.mjs --files <files>` or `node --test <files>`: one with a name filter, a reporter option or a shell around it stays here. It moves only while the box has a free slot for parts and would finish it more than 10 s earlier, set-up included, so a short run that can start here stays. No file is kept here by its name: what counts is how long runs of the same command took, or 25 s while none is recorded. A run expected to take more than 2 min needs two free places there, so that the last one stays open for short runs, and one expected to take more than 8 min stays here, because the box ends a part at 10 min. It gets one try. With no result from the box it is back in its old place, after one line that says why. A failed test on the box is the run's result, with the failed names printed, and so is a run the box stopped for memory or time (exit 1). The result line says `box part`: it is no whole suite.

Such a run sends the worktree as it is, private work included. The box fetches a commit from GitHub, so it gets the newest ancestor of HEAD that a pushed branch holds, and everything the tree has beyond it as one diff: commits you have not pushed, uncommitted edits and new files. The diff follows the rules and limits of `--with-changes` above, with one difference for new files in no commit, staged or not: they go without a flag when every one is under `src/`, `tests/`, `scripts/` or `docs/`, and one anywhere else keeps the run here. A run that stays says why in one line and names the file. A run that goes lists its files. The log of a run with private changes goes to no public place either (a PR, an issue, a comment): a failed test can print lines of the code it tests.

One setting of the worktree, `testslot.box`, turns this off:

| Value | What may go |
| --- | --- |
| unset or `changes` | the worktree as it is, as above; a full suite still goes only as a clean, pushed commit |
| `never` | nothing, clean commits and full suites included; a `run --box` you type and `mutate-box.mjs` are refused too |

Set it with **`node scripts/test-slot.mjs box never`**, and `box unset` to remove it. The command writes for the worktree you are in and no other. Never use a plain `git config testslot.box never` for it: that writes the clone's shared config, and then no worktree of the clone sends anything to the box, other sessions' included. A `never` in the clone's shared config counts for all its worktrees: `box unset` then says so and exits 1, and `status` prints a line about it. Any other value is read as `never`. `git worktree add` copies the mark of the worktree you run it in, so a new worktree may start with a `never` you did not set.

Each decision about a run that could go to the box is one line of `decisions.jsonl` in the queue folder: `went` is `laptop`, `box` or `back` (sent, and returned without a result), `why` is the reason, beside both estimates and whether the box had a free slot. Read it to see why a run stayed here.

Each full suite that waited appends its estimates and the time it took to `placements.jsonl`, and each box run its duration to `box-runs.jsonl`, both in the queue folder; a box run that was stopped, or was over within 2 min, is in neither; neither holds an address or a key.

## Opt-outs

- `CI` or `GITHUB_ACTIONS` set: no queue (the runner is a VM whose only job is the suite).
- `TEST_SLOT=off`: no queue; it says so, since other runs on the machine are then not waited for.
- A runner started INSIDE a job (`TEST_SLOT_TICKET` set) runs at once, inside the slot its parent holds.

`--jobs N` on `scripts/test.mjs` still fixes the workers; the queue only waits, it does not override it.

## State and sizing

State lives in `~/.cache/window-ml/test-queue/` (`TEST_SLOT_DIR` overrides): `queue.json`, `<ticket>.log` per job,
`script-version` (the floor), `footprints.jsonl` (each line has `runs`, the most runs that shared the machine with it, and `shape`, the command with the clone's path made
relative, so `scripts/test.mjs core` is one shape in every clone, and past 200 characters whole arguments ending `…+<n> #<hash>`;
`class`, read from the whole command at submit; `perWorker` is still written, for comparison). Short jobs write no footprint; each finished short job appends a line to `short-runs.jsonl` (`at`, `ticket`, `waitMs`, `durationMs`, `state`, `exit`, `capMs`, `shape`).

A finished record and its log are pruned by when they ENDED, never by submit order: the newest `KEEP_DONE` (20) by
`endedAt`, and nothing that ended within the last hour, whatever the count. Before 2026-12-07 the prune took the oldest
in submission order, so a long suite submitted before twenty short batch jobs was deleted in the pass that marked it
done, and nine `wait`s found "no ticket". A `wait` on a record that IS pruned reads the ticket's footprint and names its
ending in the error instead — the end time and duration, and the exit code when the footprint has one (`exit` was added
to the line on 2026-12-07; a footprint from before says it records none). The log is not deleted: the prune moves it to
`pruned/<ticket>.log` and appends one line to `pruned.jsonl` (ticket, `endedAt`, `prunedBy`, `why`), and a `wait` on a
pruned ticket names that archived log when the record is in the index. The archive is bounded to the newest `ARCHIVE_KEEP`
(200) logs and index lines, so it cannot become a second queue. Each queue read also names, once per folder, a finished
ticket whose footprint says it ended within the hour and that is in neither the records nor the archive: a copy older
than #2294 pruned it (its prune keeps 20 by submission order and knows no hour) and that clone must merge main. A record
inside either bound keeps its log where it is.

The price is measured (rule of 2026-11-18): a run costs `base + slope × workers`, from `priceFor`. The sample is the
last 40 footprints of the same shape when there are 3 or more, else, for a run that names test files, of the runs that
name about as many (1, 2 to 3, 4 to 6, or more) when there are 8 or more, with a fixed 0.4 GB a worker, else of the same CLASS (`classOf`: `suite` or
`suite:<genre>` for the runner and `npm test`, `files` for `--files` and `--test tests/…` paths, recorded as `class`), else, for a `files`
run, the defaults (1 GB + 0.4 GB a worker: the kind's history is dominated by suites, and ad-hoc file sets rarely repeat), else
the kind's last 40 (a line from before shapes counts here only, or by the class its shape gives), else the defaults; runs of 10 s or more only. The slope is the least-squares slope
of peak on workers, clamped to [0.1, 1.5] GB, and 0.4 GB with fewer than 8 points or one worker count; the base is the
p90 of `peak − slope × workers`. Why not peak / workers for the other classes: a unit run's peak barely depends on its workers (about 1.5-1.8 GB
at 2 or at 8), so the per-worker figure of a run granted few workers was high, priced the next one higher and granted it
fewer: the daily median went 0.20 → 1.46 GB in nine days and grants fell from 8 workers to 2. A job's `sizing` stores
`base`, `slope` and `from`; a record from before has only `perWorker`, read as a base of 0.

**`node --test` is held to the grant.** Node does not read the queue's grant: with one worker granted, six files ran at
once. So the queue starts `node … --test <named files>` with `--test-concurrency=<workers granted>`. A lower limit in the
command stays, a higher one comes down to the grant, and there is no opt-out: a job that needs more files at once asks for
more workers. The grant line prints the command as it is run (`runs as:`); the ticket keeps the submitted command and the
`limit`. A `sh -c` chain is not reached. Neither is a script that starts `node --test` itself: its author passes
`--test-concurrency=$TEST_SLOT_JOBS` on.

**Runs of named test files are priced by how many they name.** Two runs of one file cost alike whatever the file, so a file never run before does not wait for
a suite's memory. `--files`, `npm test -- --files` and `node --test` count the same.

**Python test files are priced by the worker.** A run of named files with one or more from the `python` genre (class
`files:python`) costs 1.5 GB a worker and no base: a first price, about the p90 of 159 runs of one such file. After 8 runs
of the class recorded by version 9 or later, their p90 of peak / workers replaces it; an older record can name fewer
workers than ran. The ratchet described above does not apply here: each worker holds a Python of its own.

Free memory is taken less what a bench sweep admitted in the last 30 s and has not started
yet (its ledger, the `bench` skill), which the grant line names ("… of it promised to bench browsers and other test runs starting up"; a running run's own unresident plan is counted from the queue, not the ledger).

**With the bench.** A granted run joins the bench's ledger (`~/.cache/window-ml-bench/ledger.json`) as kind `tests`, its
planned memory (its price at its workers) beside it, and leaves when it ends; `hold.mjs --ledger` lists it. A sweep counts the
part of that plan its workers do not hold yet against free memory, never against the bench's own limit. Bench sweeps do
not queue here: they size themselves cell by cell, so a sweep backs off while a suite runs, and a suite sized while a
sweep runs gets fewer workers. One run inside a job anyway (`--kind batch`) spends that job's grant: what it writes to
the ledger is marked `inside` the job's ticket and taken off the job's plan, and it does not count its own job's plan
against itself (until 2026-11-11 it did, and found room for no browser). A suite's workers are fixed once granted. A holder whose process has died is reclaimed on every read, so the queue does not stall
behind a crashed run. There is no daemon: every read of the queue starts whatever is admissible.

A DETACHED job runs in its own process, in the ticket's cwd, with a RECORDED subset of the environment (`PATH`, `HOME`,
`E2E_*`, `BENCH_*`, `PW_*` and a few more) and nothing named like a secret (`KEY`, `TOKEN`, `SECRET`, `PASS`, `CRED`,
`AUTH`). A job that needs `E2E_KEY` uses `USE_ENV=1` instead, which reads `.env` in the job's cwd.

## Mutants and experiments: never against the shared queue

`scripts/test-slot.mjs` reaps and starts the shared queue on every read, so a mutant or an experimental copy of it never
runs against that queue: on 2026-12-02 a review's mutants did, and two other sessions' tickets were lost. Submit through
an UNMUTATED copy (`node <an unmutated clone>/scripts/test-slot.mjs submit -- …`), so the slot is still reserved in the
real queue, and give the mutant a private queue for anything that reads the default directory: the setting exists, and
it moves the queue, its logs and its footprints, `TEST_SLOT_DIR=<your own empty dir>` (a job does not inherit it, so put
it on the command: `sh -c 'TEST_SLOT_DIR=… node --test tests/test-slot.test.mjs'`). Mutate the copy the test IMPORTS
(tests import `scripts/test-slot.mjs` by path); leave the submitting copy untouched.

## The limit

The process group stops everything that stays in the job's group. A descendant that starts its own process group or
session (setsid, a detached child — Playwright launches its Chromium detached) is outside the recorded group and is not
reached, yet a cancel still ends Playwright's browsers because Playwright closes them on SIGTERM, measured gone at
1.5 s and 4.5 s after the cancel. It covers only the runners above, in clones that have pulled it. A direct `node --import tsx --test <file>` does not
queue. A copy below the script-version floor refuses to submit (see that section); one that predates the check and
the 2026-11-22 fix does worse than ignore the queue: it reaps this machine's queue under its own locale, reads live
jobs as a reused pid and frees their slots (2026-11-29 14:07:28Z: two running suites `lost`, three waiting tickets
`abandoned`, a run granted while both suites still ran). Before either, check `pgrep -fl 'import ts[x].*(--test |run-test-files)'`
and wait if another run is going, and merge main in that clone; a current copy names such a writer once per queue
folder (`grep -c sameStart scripts/test-slot.mjs` is 0 on a clone that must pull).

The zone does not travel in a record's `started` or its key: both are the writer's INHERITED-zone `ps` read (what every
copy before 2026-12-03 compares them as — `started` as text before #2207, `startedKey` after), and `startedUtcKey`
rides beside them as the same instant under the pin. A copy that has `startedUtcKey` compares under the pin only, so
it reads a record from any zone correctly; one that does not compares its own inherited-zone read with the record, so
a record read from a different zone than its writer's reads live as dead: a running job is marked `lost` and restored
by the next read whose zones match (a flap between sessions), but a queued attached ticket is marked `abandoned`, which
nothing restores — its waiting runner throws "ticket … was abandoned before it ran". This copy's records are exposed to
an unpulled copy in another zone the same way; while such a job is not running, its planned memory counts as free. A
record a reap ends carries `reapedBy` (`pid`, `script`, `at`): the process and the copy whose read made the call, so
the next silent abandon has an author.
