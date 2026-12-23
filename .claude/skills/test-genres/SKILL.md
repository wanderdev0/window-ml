---
name: test-genres
description: Run a subset of the test suite by genre (core/panel/ext/python/live) instead of the whole suite. Reach for this while iterating; run the full suite before committing.
---

# Test genres

`npm test` is several minutes in parallel (CI runs it as three time-balanced shards, `unit (N/3)`, via
`node scripts/test.mjs --shard=N/3`), which is usually not what you just changed.

```bash
npm run test:core      # ~8s, 1,394 tests — pure modules. The default while iterating.
npm run test:panel     # ~19s, the sidebar UI against jsdom (twelve sidebar-*.test.js files)
npm run test:ext       # background / relay / CDP / the page loop
npm run test:python    # real CPython (self-skips without dist/pyodide)
npm run test:live      # the real-backend rows (tests/live.test.js); sets LIVE=1. A plain run never arms them
npm test               # everything. Before you commit.

node scripts/test.mjs --list      # what each genre holds
node scripts/test.mjs --timings   # per-file durations, slowest first. SERIAL: the total is a sum, not a wall clock
node scripts/test.mjs panel ext   # more than one
node scripts/test.mjs --timings-baseline   # refresh tests/test-times-baseline.json from this machine's history (refuses a thin one; --force)
node scripts/test.mjs --shard=1/3          # one CI unit shard: the time-balanced slice of the whole suite (or of a genre)
```

**Read the end of the output.** A block starting `test timings — warnings for whoever ran this` means a test file outlived its
tests (a leaked timer or server: the run held the queue's slot), or a test ran far past its own history or its peers. It never
changes the exit code; find what the test left running and stop it. See "Test timings" in `docs/dev/working-in-the-repo.md`.

## Which genre

Match it to what you touched, not to what you hope passes:

| You changed | Run |
| --- | --- |
| a pure module (`src/*.ts` with no chrome/DOM) | `core` |
| `src/sidebar/*` | `panel` — and `core`, since `model-stats`/`resource-model`/`timestamps` live there |
| `src/sidebar/card/*` (the HUD card) | `card` (`node scripts/test.mjs card`) |
| `background.ts`, `sw-*.ts`, `content.ts`, `injected.ts` | `ext` |
| `python-runtime.ts` / `python-worker.ts` | `python` |
| `offscreen.ts`, `py-reap.ts`, `sw-python.ts` (the sandbox's host side) | `python-host` (`node scripts/test.mjs python-host`) |
| the policy store's consumers or views (`sw-policies.ts`, `sw-policy-view.ts`, asks over a policy, the lifter, proposals) | `policy` (`node scripts/test.mjs policy`) |
| the page gate, answer caps and reachability, or the `page` policy consumer for tools a page offers (`page-*.test.*`, `page-descriptor.ts`, `pageToolPolicy` in `sw-policies.ts`) | `page` (`node scripts/test.mjs page`) |
| electricity prices and energy records (`electricity-price.ts`, `energy.ts`, `energy-stretch.ts`) | `electricity` (`node scripts/test.mjs electricity`) |
| anything security-relevant (a tool, a member, a page-started message) | `redteam` |
| the real backend's routes and capabilities (needs a live one) | `live` (`npm run test:live`) |
| anything you are about to commit | `npm test` |

## Why `core` is derived, not listed

The named genres list their files (`redteam` instead expands a glob — see Gotchas); `core` is everything
left over. That direction is deliberate: a new
test file lands in `core` and runs by default, rather than belonging to no genre and being silently
skipped — which a hand-kept list of every genre would eventually do.

The cost is the other way round: a new SLOW file lands in `core` and makes it less fast, invisibly. That
is what `--timings` is for. If `core` creeps past ~15s, run it and either move the offender into a named
genre or make it fast.

## Gotchas

- **A genre naming a file that no longer exists is a hard error**, not a warning — a stale entry means
  those tests stop running and nothing says so.
- **A genre key listed twice in the `GENRES` table is refused at load**, before anything runs: an object
  literal keeps only the last key, so the earlier entry's files would silently run in no named genre
  (`fetch` was listed twice once, dropping `fetch-target.test.mjs`). Merge the entries into one.
- **`redteam` membership is a glob, not a list**: every `tests/redteam-*.test.mjs` no other genre names is
  claimed there (plus the two the glob cannot see, `redteam.test.js` and `lapsed-ask-redteam.test.mjs`). A row
  another genre names keeps that home, and `--check-genres` refuses a `redteam-*python*` row that neither
  `python` nor `python-host` names.
- `--timings` spawns one node per file (~0.3s of startup each), so its total reads higher than the suite's.
  Compare the ROWS to each other, not the total to `npm test`.
- This runner does not touch **e2e** (`npm run test:e2e`, Playwright, separate suite) or the **bench**.
