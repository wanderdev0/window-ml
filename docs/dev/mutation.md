# Mutation runs on the box

A mutation run breaks the code on purpose and asks whether the named tests notice. `scripts/mutate-box.mjs` sends one or
more patches against a pushed commit to the test box's `mutate` job and prints one line per patch: killed, survived or no
result. It never runs a mutant on the laptop. The owner has allowed real runs for pushed commits of public work
(2026-12-26); a PR marked private stays off the box.

The pure rules (patches, ids, reading the log) are in `scripts/mutate-rules.mjs`, the command is `scripts/mutate-box.mjs`,
the box transport is shared with the test queue (`scripts/test-slot-box.mjs`), and the tests are `tests/mutate-box.test.mjs`.

## Running one

```
node scripts/mutate-box.mjs --commit <full sha> --tests "<test files>" --patch <file> [--patch <file> …] [--seconds <10..600>]
```

- Run it from a clean checkout whose HEAD is the commit, and push that commit to a branch of the repository first.
- Make each patch in your scratchpad with `git diff --full-index`, restore the tree after each, and never commit or post one.
- `--tests` names files of `scripts/test-genres.mjs`; `tests/live.test.js` is refused. `node scripts/test-cover.mjs <file>`
  names the files that can notice a change.
- `--seconds` is what one mutant's build and tests may take together (default 120). The control has the same limit, and the
  rerun below gets its own.
- The job ends itself at 40 minutes. Plan for (a fresh copy + `seconds`) × 2 per mutant.

Exit codes: 0 when every mutant was killed or survived, 1 when at least one has no result, 2 for a refusal here before any
request (a dirty checkout included), 77 when the commit is not on a pushed branch or the
remote's branches cannot be read (the message says which).

## What the job does

It prepares the unpatched tree once and packs it. The control runs first: a fresh copy, no patch, the named files. Only a
green control opens the mutants. Each patch is then applied to its own fresh copy, built, and run by `node --test`
directly with the preloads of the unpatched `scripts/test.mjs`, so that file and what it imports may be mutated. A mutant
that would be killed has its failing files run again without the patch; if they fail there too, the kill does not count.
The copies are deleted after the job; the scheduler's run history keeps the patches for 3 days, with the run's state and log.
The job's environment holds no key and never sets `USE_ENV`, `E2E_BACKEND`, `E2E_MODEL`, `E2E_KEY` or `LIVE`.

The job does not use `scripts/run-test-files.mjs`, so name `tests/run-test-files.test.mjs` for a mutant of that file. It
gives no result at all (`control-no-result`) when one of these texts changes at the commit, so the box's copy is updated
before such a change merges: in `scripts/test.mjs` the line of `NO_CDN`, the line of `IMPORTS`, and the start of the runner
up to its `--jobs` argument; in `scripts/run-test-files.mjs` the call `run({ files, concurrency, signal: stop.signal })`.

## What may be patched

Only existing regular files under `src/` and `scripts/` that are not on `scripts/mutation-excluded.txt`: the scripts the
build runs, and the list itself. The list is one path per line, sorted by bytes, LF line ends, no blank line or comment. The
client reads it at the commit, the job reads its own copy, and the two hashes must agree.

A patch may not add, delete, rename or copy a file, change a mode, touch a symlink or a binary, or name a path that is
absolute or has a dot component. Limits: 64 KiB, 16 files and 1000 changed lines per patch, 100 test files and a request of
120,000 bytes per run. The client refuses all of this before it sends anything, and refuses a patch made from another version
of a file and the same patch given twice (exit 2). It also refuses when `testslot.box` is `never` in the checkout the script
is in, in the folder the run is started from, or in the folder a patch lies in. The job checks the patches again on every
copy.

## Outcomes

`killed` and `survived` are the only results. Everything else is `no-result` with a reason, and is in no score. **A verdict
may not rest on a mutant with no result: run it again, or name it as not judged.**

| The job says | The client prints | Meaning |
| --- | --- | --- |
| `killed` | `killed` | a named test failed in a file that loaded, and passed again without the patch |
| `survived` | `survived` | every named file ran and nothing failed |
| `not-applied` (`path`, `shape`, `excluded`, `blob`, `apply`) | `no-result` `not-applied` | the patch was refused on the box |
| `build-failed` (`build`) | `no-result` `build` | the patched tree does not build |
| `timed-out` (`timeout`) | `no-result` `timeout` | past `--seconds` |
| `file-failed` (`file-failed`) | `no-result` `file-failed` | a test file failed as a whole and no named test did, or the runner ended by itself without a report |
| `flaky-control` (`flaky-control`) | `no-result` `flaky-control` | the failing files fail without the patch too |
| `runner-stopped` (`signal`) | `no-result` `signal` | a signal ended the build, the runner, or (SIGKILL) one test file |
| `out-of-memory` (`memory`) | `no-result` `memory` | stopped at the memory cap; the line names `peak_mb` and `cap_mb` |
| `not-run` (`not-run`) | `no-result` `not-run` | the job ended before this mutant did |

A mutant has these reasons when the run as a whole gives it no result:

| Reason | When |
| --- | --- |
| `control-failed`, `control-no-result`, `control-memory` | the control failed, gave no result, or was stopped at the memory cap |
| `control-missing` | the log has no single well-formed control line for the commit |
| `precheck-refused` | the box refused the request or the job refused to start |
| `list-mismatch` | the job used another excluded list, or did not name one |
| `id-mismatch`, `hash-mismatch` | the line's id and patch hash do not belong together |
| `bad-line` | the mutant's line is malformed, printed twice, or contradicts itself (killed with no failing test, survived with one) |
| `missing-done`, `count-mismatch` | the mutant has no line, and the job's last line is absent or gives another count |
| `box-busy` | another mutation job holds the queue; nothing was sent |
| `box-unavailable` | the box did not answer, or its answer could not be used |
| `box-error` | the job ended, but its result could not be read or saved here |
| `stopped` | the command was interrupted; it stopped its own job |

For every outcome but `killed` and `survived` the counts are information only: a stopped runner can carry counts above zero.
A peak of `-` means it was not measured, not zero. A peak equal to the cap means the job hit its own cap; a lower one means
the whole box ran out of memory.

`partial=yes` on the totals line says the job stopped early. Whatever the exit code, a verdict then names every mutant with
`not-run` or `missing-done`.

## What stays private

The raw log and a record with each killed mutant's first failing test are saved beside the queue's box logs, readable by
their owner only. Never post, commit or print either one; the client's own lines may be quoted. If a kill looks odd, check
that test's title with `node scripts/ci-flaky.mjs`: the rerun without the patch catches a flaky test only when it fails
again.
