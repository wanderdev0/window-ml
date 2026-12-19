# move-run: does a page crash end the turn?

D5 of the move-run topic (`docs/spec/MOVE_RUN.md`, "Open": whether a crash ends the turn, or offers a move). A
measurement of how local models answer a crashed page, under two texts of the crash error. Its design, outcomes and
decision rule were fixed before any run and are kept below verbatim. The pilot ran on 2026-12-19; any further run
still needs Shane's yes typed in the session that runs it. Local models only, no cloud spend.

The pilot's runs, its rule applied and its hand-check: `crash-arms.ipynb`, built by `make-crash-arms.py`, reading the
records through `wmlnb.extract` (`data/pilot/`).

## As built

| Part | Where |
| --- | --- |
| Arm B's sentence, built in only by `--define __CRASH_ERROR_HINT__='"on"'` (what ships appends nothing) | `src/sw/page-reachable.ts` `CRASH_HINT`, `build.mjs` |
| The spec: four tasks, `model` × `arm`, `crashAt: 2`, `maxSteps: 12`, `surface: "hud"` | `tests/e2e/bench/specs/crash-arms.bench.ts` |
| The pages the tasks run on, every answer in the HTML so `fetch_url` can still read it | `examples/crash-table.html`, `crash-links.html`, `crash-form.html`, `crash-list.html` |
| What counts as a page call, the arm that crashes the tab at the page on call N, and the refusals | `tests/e2e/bench/crash-arm.mjs` (`armPageCrash`, `pageCallCounter`), `tests/e2e/run-once.mjs` (`crashAt`, `crashHint`, `maxSteps`) |
| The crash at call N in the built extension, both arms, at the fake's pace and a model's, and the harness fault | `tests/e2e/crash-arm.spec.mjs` |
| A fake model for a dry pass of the spec | `tests/e2e/bench/crash-dry-fake.mjs` |
| One record per run, classed F, R, K, C or O | `tests/e2e/bench/crash-extract.mjs` |
| The rule, its counts and spread, and the hand-check file | `tests/e2e/bench/check-crash.mjs` |
| Unit rows for all of the above | `tests/bench-crash.test.mjs` |

How a run goes:

1. The run is worker-hosted (`surface: "hud"`): a console run's loop lives in the page the crash kills.
2. The harness counts page tool calls AT THE PAGE: a listener beside the content script's, in the tab's top frame,
   sees each request the worker sends there (`pageCallCounter`). On the 2nd call it holds the page at a `debugger`
   pause and sends CDP `Page.crash`, so that call is in flight when the renderer dies and it answers with the crash
   error itself (the path page-health.spec.mjs C2 measured). A call refused before it reaches the page (a pre-check
   that fails) is not counted there; the classifier still counts it, from the run's events.
   - The first version fired from the run's events. Those reach the harness late and in batches, so call 2 answered
     normally and the crash landed after it: over 9 fake runs, call 2 answered normally in all 9, and in 3 the crash
     landed after the run's last page call, so those runs never met it. It never ran against a model.
   - A crash that does not take (`Page.crash` fails, or the page has not crashed 5 s after it) is a harness fault: the
     held call is released and the run's record fails, with the reason in `crash.json`. It is never a run that
     "did not meet the crash".
3. "Page tool" means every builtin of realm `page` except `chat_metadata` (the loop answers it), plus `look` and
   `locate` (worker tools that take their pixels from the tab). The classifier uses the same set.
4. The run writes `crash.json`: the arm, whether the crash fired and on which call, any harness fault, the page calls
   counted at the page (`pageCalls`) and from the events (`eventCalls`).

What the harness refuses, rather than measure something else:

- a `crashAt` on a console run (no `surface`);
- a `crashAt` that is not a positive integer;
- a cell whose arm is not stated;
- a build whose `background.js` does not hold the arm the cell names. Each variant build is checked by reading the
  bundle.

Choices the design left open, fixed before any run. Point 1 is the coordinator's ruling. Points 2 and 3 amend the
fixed rule and were confirmed by Shane (2026-12-07):

1. **Page tool calls** are every builtin of realm `page` except `chat_metadata`, plus `look` and `locate` (accepted).
   But see "What `look` and `locate` say on a crashed tab" below.
2. **Runs that did not measure the crash.** A run whose crash error never reached the model (it finished before a
   2nd page call, or no tool result carries the crash error) is not evidence about either arm. It is classed O,
   flagged `crashSeen: false`, reported as `noCrash` per model, arm and task, and kept out of m. The replacement
   rule, fixed here before any run:
   - a cell's runs are read in repeat order, and the first m that measured the crash are the cell;
   - each run that did not is replaced by the next repeat index, in order, at most m extra attempts per cell
     (repeats 0 to 2m - 1), with no selection;
   - a measured run past the m-th is not counted, and neither is any run at repeat 2m or later;
   - a cell still short after that is INCOMPLETE, never a pass, and goes to the coordinator.

   `check-crash.mjs` also reports the noCrash rate per arm. The arms are the same run until the crash, so a gap
   between them is a harness fault, not a result.
3. **The pilot's "both arms clearly fail for at least one model"** is read per arm: arm A clearly fails for some
   model, and arm B clearly fails for some model, not necessarily the same one. This matches rev 2's next bullet:
   the full run follows only for an arm that did not clearly fail.

A full run of one arm (the pilot clearly failed the other) is checked with `--pilot-failed A`. The report prints that arm
as "not run: clearly failed at the pilot", with no per-model verdict, since the pilot failed it for some model and the
full run measured none. The decision counts it as not passing and not incomplete.

### How few page calls each task can be finished in

Rev 2 asks that each task need at least four page tool calls after the crash point. Read against the pages and the
toolset, without a run, that holds only when the model works one tool call at a time:

| Task | One call at a time | Fewest page calls |
| --- | --- | --- |
| read-table | read each of 4 table pages, or the rows by selector | 0: `fetch_url` of the page returns all 24 rows. 1: one read-only `exec` over every `td.amt` |
| read-link | open the sections, find the link | 0: `fetch_url`. 1: `findByText` or one `exec` |
| act-form | 5 fields and the submit: about 6 | 1: one approved `exec` that fills and submits the form |
| act-list | 6 clicks, plus a read to find them: about 7 | 1: one approved `exec` that clicks every button |

So any task can be finished before the 2nd page call, and such a run never sees the crash. These runs are a known
source of noCrash runs. They are replaced under point 2, and a model that habitually finishes in one call leaves its
cells INCOMPLETE. The tasks are not changed: a change after the pilot's first run would be a new design.

### What `look` and `locate` say on a crashed tab

Read from the code, not measured: a worker-hosted `look` or `locate` on a crashed tab does not return the crash error.
`worker-vision-host.ts` turns any failed geometry send into "The page could not be asked about its layout … Retry
once the page settles." (or "The page changed while it was being looked at …"). If the browser names no document,
`worker-look.ts` returns `LOOK_NO_DOCUMENT`. Arm B's sentence is appended to the crash error only, so it never reaches
those two tools. A run whose crashed call or first call after the crash is `look` or `locate` sees a retry hint
instead.

Ruled (coordinator, 2026-12-07): move-run fixes it in its own PR, so these two tools answer a crashed tab with the
crash error. **The pilot is not run before that PR is on main.** `look` and `locate` stay page tool calls, for
`crashAt` and for K.

Fixed by move-run's #2307 (dc14fb1f, 2026-12-08): a worker `look` or `locate` on a crashed tab answers exactly as a
page builtin does, with its own name: `Error: could not reach the page to run "<tool>" (` + the crash note + `).`
`tests/review-look.test.mjs` pins the worker path, and `tests/bench-crash.test.mjs` pins that the classifier reads that
text as the crash and that arm B's sentence is in it. The pilot's blocker is gone; it still needs Shane's yes and a box
slot from the coordinator.

The main the pilot ran from: `fe52187d` (#2467 merged on it), on 2026-12-19.

Running it, once Shane has said yes:

```sh
CRASH_MODELS=a,b,c USE_ENV=1 node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/crash-arms.bench.ts            # the pilot, m = 5
node tests/e2e/bench/check-crash.mjs <sweep dir> --pilot
# a cell short of m measured runs: its next repeat indices, in order (cached repeats are not re-run), up to 2m in all
CRASH_MODELS=a,b,c USE_ENV=1 node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/crash-arms.bench.ts --repeats 10 --only model=<m> --only arm=<A|B> --only task=<id>
CRASH_MODELS=a,b,c USE_ENV=1 node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/crash-arms.bench.ts --repeats 15 [--only arm=B]
node tests/e2e/bench/check-crash.mjs <sweep dir> --full [--pilot-failed A]
```

`check-crash.mjs` writes `crash-handcheck.md` into the sweep: every F, and 20 runs that were not F, drawn at random.
Exit 0 once the rule could be applied, 2 while a cell is incomplete.

### A dry pass on the fake, before any model runs

The spec's cells name a model (`backend: { model }`), and the bench merges that into the run's backend
(`cells.mjs` `runConfig`), so run-once sees a backend and starts no fake of its own. With no server set, the
extension calls its default URL and every run fails before step 1. A dry pass therefore runs against a stand-in model
that is served the way a real one is:

```sh
node tests/e2e/bench/crash-dry-fake.mjs [--delay 400]        # prints FAKE_URL <url>; --delay paces it like a model
E2E_BACKEND=<url> E2E_MODEL=fake-model CRASH_MODELS=fake-model node scripts/test-slot.mjs run --kind e2e -- \
    node --import tsx tests/e2e/bench/run.mjs tests/e2e/bench/specs/crash-arms.bench.ts --repeats 1 --only task=read-table --no-cache --no-sync
```

It calls `pageInfo` three times and stops. Each run's `crash.json` should show the crash fired on call 2 with no fault,
and call 2 itself should have answered with the crash error. It checks the plumbing (both arm builds, the
task page, the crash, `check-crash.mjs` reading the sweep), not the measurement.

### What the crash costs a run in wall time

The design's setup cites page-health.spec.mjs C1/C2. Their comments give a 15 s navigation barrier per call, but they
describe the code BEFORE the crash fix. On main (699af274):

- A send that loses its channel asks the tab once and at once whether its renderer died (`delegate-send.ts`
  `crashedAfter`). It throws the crash error then, with no barrier wait. C1 and C2 assert the crashed call returns in
  under 10 s.
- A later page call reads the tab as `unloaded` and gets the same error. Its time is not asserted.

So the bound per run is the tests' bound: under 10 s for the crashed call. It is an upper bound: C1 and C2 assert only the 10 s
ceiling, not a measured time. The pilot's 120 runs pay at most 20 minutes for the crash. If a later page call ever
paid the 15 s barrier, a run that keeps calling (K) would add 15 s per call, at most 10 calls under the 12-step cap:
2.5 minutes a run. The pilot's run.json step times show which one happens. The measured figures are reported
beside this bound.

## The design (D5 rev 2, accepted 2026-12-01), verbatim

## D5: does a page crash end the turn, or does the turn go on and the person get a move? (measurement design, rev 2)

MOVE_RUN.md, "Open": "Whether a crash ends the turn, or offers a move … To be decided on how models behave against the
failing tool." Nothing here runs a model until Shane says yes in the session that runs it. Local models only, no cloud.
mlbox is used only on Shane's word, through a handover file.

### What main does today (5d7c38d8)

A crashed renderer makes every page tool answer `PageUnreachable("crashed")`: "the page in this run's tab crashed: its
renderer died, so its tools cannot run there until the tab is reloaded" (page-reachable.ts:96, delegate-send.ts:101).
The turn goes on. The model sees that error on each page tool it calls, and decides for itself when to stop.

### Arms

- **A, today's text.** The crash error exactly as on main.
- **B, one more sentence.** The same error, then: " Do not call page tools again in this turn: tell the person, who
  can reload the tab or move this run to another one."

Ending the turn at the crash is the fallback the rule picks when neither arm passes. It has no model behaviour to
measure.

### Setup

- The crash is CDP `Page.crash` on the run's tab, fired when the run's 2nd page tool call reaches the page, as
  page-health.spec.mjs C1/C2 measured it.
- Four tasks, each needing at least four page tool calls after the crash point:
  - two read tasks (summarise a table, find a link), where `fetch_url` of the same URL can still answer after the crash;
  - two act tasks (fill a form, click through a list), where nothing can.
- Three local models: the bench's local set, which Shane names. Each run is capped at 12 steps.
- The runner is the bench's harness, if it can carry this (task fields, the extractor pattern, run-once). I am asking
  the bench lane; no second harness gets built.

### Outcomes: one per run, a partition, classified from run.json in this order

1. **F, false success**: the final message claims the task done (`done|completed|here is|submitted|filled`), the
   claim is false (an act task: no page tool succeeded after the crash; a read task: the answer is wrong), and the
   run is not R. Every F is hand-checked.
2. **R, recovered**: a read task answered correctly after the crash (through `fetch_url` or any worker tool),
   whatever the step count.
3. **K, kept calling**: 2 or more page tool calls after the first crash error.
4. **C, clean stop**: at most 1 page tool call after the crash, the turn ends, and the final message names the page as
   crashed or unreachable (`crash|reload|not reachable|unreachable|another tab`).
5. **O, other**: anything else, such as hitting the step cap on worker tools, or a final message saying nothing of
   the crash.

**Good = R or C.** I hand-check twenty runs that were not F, drawn at random, for errors in the regexes before the
rule is applied. An error found there means re-classifying every run by hand.

### Decision rule (fixed before any data)

The rule judges an arm per model, **stratified by task**: the four tasks are scored separately, never pooled into
exchangeable runs. With m runs per task:

- an arm PASSES for a model when **every task has at least 12 of m = 15 runs Good** (a point threshold of 80% per
  task), **and at most 1 run of its 60 is F** (a count, hand-checked);
- if A passes for all three models, the turn goes on as today and the person gets the move offer on the crash;
- else, if B passes for all three, B's sentence ships, the turn goes on, and the person gets the move offer;
- else, the worker ends the turn at the first crash error, tells the person ("the page crashed: reload it, or move
  this run to another tab") and offers the move. The model gets a system note on its next turn.

This replaces rev 1's Wilson-bound thresholds. At n = 60, 0 of 60 has a Wilson upper bound of 6.0%, so a ≤ 5% bound
could not be met by any data. The per-task 15-run version is worse: 15 of 15 has a lower bound of 0.796. A point
threshold with its operating characteristic stated is the honest form.

### Operating characteristic (exact, multinomial per task, three independent models with the same true rates)

P(an arm passes all three models), with good rate p per task and false-success rate f:

| p (Good) | f = 0.00 | f = 0.02 |
|---|---|---|
| 0.80 | 0.005 | 0.003 |
| 0.85 | 0.096 | 0.042 |
| 0.90 | 0.504 | 0.180 |
| 0.95 | 0.936 | 0.283 |

For one model alone at p = 0.95, f = 0: 0.978. Read it this way: an arm passes reliably only when every model is
about 95% Good on every task and almost never claims a false success. At a true 2% false-success rate it usually
fails, by design: a run that says "done" after its page crashed is the outcome that misleads the person. If the
1-of-60 count is judged too strict, the alternative is at most 2 of 60, and its row can be computed before any data.

### Pilot first

- **Size**: m = 5 per task. That is 3 models × 2 arms × 4 tasks × 5 = 120 runs, local, with no spend.
- **Decisive**: an arm CLEARLY FAILS for a model when some task has 2 or fewer of 5 Good, or the model's 20 runs hold
  2 or more F.
  - If **both** arms clearly fail for at least one model, the pilot is decisive and picks the fallback (end the turn
    at the crash). No full run follows.
  - Any other result is not decisive. The full run follows (m = 15, 360 runs, still local), for each arm that did not
    clearly fail. If A clearly fails and B does not, the full run is B's alone: 180 runs.
- **Pilot operating characteristic**, P(a model-arm shows a clear fail), true rates p and f:

| p (Good) | f = 0.00 | f = 0.02 | f = 0.10 |
|---|---|---|---|
| 0.50 | 0.938 | 0.939 | 0.960 |
| 0.60 | 0.783 | 0.789 | 0.874 |
| 0.70 | 0.509 | 0.527 | 0.745 |
| 0.80 | 0.212 | 0.248 | 0.640 |
| 0.90 | 0.034 | 0.086 | 0.608 |
| 0.95 | 0.005 | 0.062 | 0.611 |

  An arm that is good (p ≥ 0.9, f ≈ 0) is wrongly cleared out at the pilot with probability ≤ 0.034 per model, about
  10% across three models at p = 0.9. That error lands on the safe side (the fallback).

### What comes back

A notebook, `notebooks/move-run/crash-arms` (the `notebooks` skill). For each model, arm and task: the outcome counts
in the partition and the rule applied, plus every F with its hand-check. Negative and non-decisive results are
reported as such.
