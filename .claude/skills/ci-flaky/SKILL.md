---
name: ci-flaky
description: Say whether a failing test is a known flake on main, from the last N CI runs' logs. Use when a CI test failed (or a local run printed a "failed tests" hint) and you need to know if it is a known flake before rerunning or chasing it.
---

# ci-flaky: is this failure a known flake?

`scripts/ci-flaky.mjs` reads the job logs of the last N finished `tests` runs on main (push events): every `e2e (N/4)` shard
(Playwright list reporter) and every unit job, `unit (N/3)` (shard 1 also runs the isolated-bundle suite since 2026-12-23; older runs
name it `unit (isolated bundle)`) (node:test; `test (node 26)` in runs from before the unit suite was sharded). Needs `gh`, logged in. Read-only against GitHub, and it writes nothing unless you name a cache
folder: `--cache <your scratchpad>/ci-flaky` (or `CI_FLAKY_CACHE`) keeps the logs by job id, which never change, so a second
scan is local. A scan of 30 runs downloads about 150 logs.

```bash
node scripts/ci-flaky.mjs 'DOM-quiet settle'          # the history of every test whose `file › title` matches (case-insensitive regex)
node scripts/ci-flaky.mjs --runs 60 'offerTools'      # a longer window (default 30)
node scripts/ci-flaky.mjs --pr 2542                   # each test that failed in the PR's CI, with a one-line verdict against main
node scripts/ci-flaky.mjs --json '<regex>'            # machine output
node scripts/ci-flaky.mjs --cache <scratchpad>/ci-flaky '<regex>'   # keep the logs for the next call
```

Per test it prints in how many runs the log listed it, in how many it failed on every attempt, and in how many it was flaky
(failed, then passed on retry), each with the run's link. The verdicts of `--pr`:

- `known flake on main (k of N runs)`: it was flaky on main and never failed every attempt there (when both happened, `failed on main too` takes precedence). Rerun the failed job once. A second red goes to the session
  window-ml-flaky-ci with run id, job and failing row.
- `failed on main too (k of N)`: red on main as well. Do not rerun; report it to window-ml-flaky-ci.
- `no failure or flake recorded on main (listed in s of N runs; passes there)`: main runs it and it passes: likely this branch.
- `no record on main`: no log lists it (a test new on the branch). Unknown, not "not flaky".

Reading the output: the list reporter prints passes too, so "listed in s of N" is how often main ran it. A shard skipped by the
`changes` job has no log and counts as not listed. A title that never failed in the window is evidence, not proof: the window is
N runs. A local `npm test` or genre run that ends with failures prints a `failed tests` block with this command per failing
test (`flakeHintLines`); it prints, never runs, and never changes the exit code. `npm run test:e2e` is bare `playwright test`
and prints no hint.

The parsers (`parsePlaywrightLog`, `parseNodeTestLog`, `tally`, `verdict`) are pure and tested in `tests/ci-flaky.test.mjs`.
