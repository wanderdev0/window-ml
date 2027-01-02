# Spec: memory limits and usage, what a run can learn about its memory

**Status: proposed, 2026-12-07, nothing built. Owner: the `packages` lane, after its current PRs.** This is the memory
half of the limits and usage tooling Shane asked for on 2026-12-07. The disk half (`ml.fs.statfs`, truthful
`os.statvfs` on the files mount, `ml.current.mounts`, the disk-full line) is the `ml-fs` lane's and is only referenced
here; none of it is on main yet. Read from main at 699af2743; nothing was run.

The standing constraints:

- Every figure a model reads is true or absent, never a guess.
- Limits are ask-only: a model reads them when it asks. Nothing is added to the system prompt.
- The model proposes attaching a folder; only the person attaches one.
- A new `ml.*` member gets a red-team pass (`AGENTS.md`, the `redteam` skill).

## Decisions

(a) Shane, 2026-12-07:

- The split into two memories (the wasm heap, with an exact ceiling, and the worker's JavaScript heap, with none
  readable) shapes everything else in this spec.
- PRs 1 to 3 of the build order (the probe, `ml.current.limits` without the `globals` list, the failure line) are
  built without waiting for a bench.
- The `globals` top-N list is held until the bench in "Open, to be measured" (question 2) measures whether it changes
  what models do.

(b) The coordinator's calls, 2026-12-07:

- `os.statvfs` on `/tmp` and `/home` raises `OSError(ENOSYS)` with the words in option A (section 3a), and
  `ml.current.mounts` lists those folders as kind `memory` with size absent. Coordinated with the `ml-fs` lane, which
  owns `ml.current.mounts`.
- `limits` is computed by a service-worker round trip first (section 4, shape 1).
- `resource` and `os.sysconf` are probed first and patched only if they answer a non-heap figure.
- A byte cap on `TokenStore` is a separate PR in the pointers lane, not this spec's. `TokenStore` is capped by count,
  not bytes, and no size cap was found on an `image` data URL entry.
- The single 2.6 GB measurement is never reported to a model as a figure. The docs say instead that the worker can die
  before the wasm ceiling when `/tmp` or JS objects are large.

## 1. The short version

- A Python run has two memories, not one. The wasm heap (Python objects, numpy buffers) has a fixed, exact ceiling.
  The worker's JavaScript heap (files in `/tmp` and `/home`, typed arrays, proxies) has no ceiling we set or can read;
  it was seen to die once at about 2.6 GB.
- So "the heap ceiling" is true for the first and absent for the second. A model must be told which one a figure is.
- Running out of wasm heap usually raises Python's own `MemoryError` and the worker lives. Running out of JS heap
  kills the worker and loses the namespace. Only the second gets a memory-specific message today.
- One thing the sandbox tells a model today is false: `os.statvfs("/tmp")` (and `/home`) answers Emscripten's
  made-up figures, 1,000,000 blocks of 4096 bytes, half free (about 4 GB, 2 GB free). That space is JS memory.
- Nothing model-facing mentions memory at all (no hit for "memory" in `src/tools/tool-details.ts`,
  `src/agent/prompts.ts`, `src/python/python-tool.ts`).

## 2. The memory limits that exist today

| Limit | Figure | Where set or seen | What happens past it |
| --- | --- | --- | --- |
| wasm heap ceiling (python_exec) | 4,294,901,760 bytes (4 GiB minus 64 KiB) | `getHeapMax` in the built `pyodide.asm.mjs` of a local build of 2026-10-15; the pinned restricted core (`tools/pyodide-dist.json`, Pyodide 314.0.3, emscripten 5.0.3): not checked | `malloc` fails, Python raises `MemoryError`; worker survives (accepted as an outcome in `tests/python-spend-queue.test.mjs:247`). Whether the browser refuses to grow earlier than the ceiling: not checked |
| worker JS heap (python_exec) | none configured; one measurement: death at 2.6 GB | `docs/dev/python-sandbox.md:256`, `docs/spec/FILE_ATTACHMENTS.md:754` | worker `onerror`; `killWorker` (`src/offscreen.ts:356`) terminates it and every queued cell on it |
| per-cell byte cap, read-only Python dialect | 256 MiB (268,435,456 bytes, the same in Pyodide) of what goes through Python's own allocators; in one measurement it did not stop a pandas table of 488 MB, see [below](#the-byte-cap-and-arrays) (fork's `restricted.DEFAULT_BUDGET`, passed at `src/python/python-dialect-run.ts:700`) | `docs/spec/PYTHON_DIALECT.md:62` | `NotInDialect`, cell rolled back, then asked again outside the dialect (`docs/dev/python-sandbox.md:358`). The collector does not run during an inside cell, so its own reference cycles count until it ends and are freed after it (Jupyter leaves the collector on) |
| read-only `exec` survey (JS) | `STEP_BUDGET` 3,000,000; `MAX_COLLECTION` 1,000,000; `MAX_STRING` 10,000,000; `MAX_STORED_CELLS` 5,000,000; `MAX_EXPANDED_CHARS` 100,000,000 | `src/readonly-exec/limits.ts:117-194` | `ResourceStop`, naming the bound and its figure (`limits.ts:62-71`) |
| approved `exec` (JS, page or isolated world) | the tab's renderer heap; none set by us | not checked | not checked (a renderer crash; what the model is told: not checked) |
| `@tool:` pointers in worker memory | 200 per session (`TokenStore.CAP`, `src/pointers/token-pipe.ts:200`), 24 sessions (`MAX_TOKEN_SESSIONS`, `src/sw/sw-runs.ts:638`); `full` capture up to `UI_OUT_CAP` 12,000 chars (`src/contract/contract-chat.ts:152`); an `image` data URL: size cap not checked | `tokensByRun`, `src/sw/sw-runs.ts:634` | LRU by count, a read counts as a use; all lost on an MV3 worker eviction (`docs/dev/state.md:43`) |
| large pointer values (IndexedDB `ml-values`) | `valueStoreBudgetMB` 1024, lowered to half the origin quota (`src/sw/sw-values.ts:39-44`, `src/contract/contract-config.ts:376`); idle 24 h (`IDLE_MS`, `src/pointers/value-store.ts:71`) | disk, not memory; listed because the model thinks of it as "what I hold" | evicted with a tombstone; a write that cannot fit is `ValueTooLarge` |
| the Python namespace itself | no bound but the worker's memory | `docs/dev/python-sandbox.md:575` ("Not done: an eviction rule by size") | dies with the worker; also the idle reap, 30 min live (`REAP_LIVE_MS`, `src/python/py-reap.ts:29`) |

### The byte cap and arrays

The per-cell byte cap counts what goes through Python's own allocators. Measured on 2027-01-02, in the shipped core in
Node, inside the dialect, one run each: adding a Series of 8,000 rows to a DataFrame of 8,000 rows (`f + s`, a table of
488 MB by calculation) ran to its end with no ask, also with the result kept in a name. Python lists of 320 MB in all,
by calculation, asked at the cap. Over nine such cells, of 5,000 to 8,000 rows, the interpreter's wasm heap went from
167 MB to about 1.7 GB; it does not shrink. The cause is not traced, and no browser was tried. What bounds such a cell
is the wasm heap's ceiling and the cell's clock (15 s, or the person's own longer cap for a leased cell).

Where the worker runs: a dedicated `Worker` per principal in the offscreen document (`src/offscreen.ts:465`); one
worker serves one run (`docs/spec/FILE_ATTACHMENTS.md:695`, item 4 superseded). The offscreen document holds the
archive, image and PDF workers too (`src/offscreen.ts:817`, `849`, `1208`); whether they share one process memory
limit with the Python worker: not checked.

### What the model is told at each death today

| Event | Text the model reads | Where | State lost |
| --- | --- | --- | --- |
| wasm heap full | Python's own traceback ending `MemoryError`, prefixed `Python error:` | `src/python/python-tool.ts:218` | usually nothing; namespace kept (not checked for every allocation site) |
| JS heap death, worker `onerror` matching `MEMORY_DEATH` | "The Python sandbox ran out of memory, so it was stopped and the cell's result is refused (<reason>)." | `memoryKilled`, `src/offscreen.ts:273-277`, chosen at `:382`; regex at `:269` | namespace; next cell opens with `namespace reset at <time>: crashed` (`docs/dev/python-sandbox.md:533-537`) |
| same, during a cancel's spend | "...ran out of memory while the cancel was spending what this cell left..." | `src/offscreen.ts:275` | same |
| a worker death the regex does not match | "Python worker stopped (<reason>)." | `src/offscreen.ts:382` | same |
| the offscreen document closes (or its process dies) | not checked | `docs/dev/python-sandbox.md:539` | namespace, with no record |

The `memoryKilled` text names neither a limit nor a way on. A `MemoryError` gets no added text at all.

## 3. Standard calls: what they answer today, and the proposal

Read, not run. "Not checked" means the answer depends on the pinned core and needs one probe cell (PR 1 below).

| Call | Today | Proposal |
| --- | --- | --- |
| `os.statvfs("/tmp")`, `/home`, `shutil.disk_usage` there | FALSE: `statfsNode` returns `blocks:1e6, bfree:5e5, bsize:4096` (the built `pyodide.asm.mjs`, local build) | see section 3a |
| `/proc/meminfo` | absent: the build creates only `/proc/self/fd` (`createSpecialDirectories`, same file); `FileNotFoundError` expected, not run | leave absent. A made-up meminfo would be read by every library that sizes itself from it |
| `psutil` | absent: not in the built `pyodide-lock.json`; no wasm wheel known | leave absent |
| `resource.getrlimit`, `resource.getrusage` | not checked (whether the module is built into the core) | if present or added: `RLIMIT_AS` = the wasm heap ceiling (soft = hard), true for wasm32's address space; `ru_maxrss` = linear memory size in KiB (it never shrinks, so it is the peak). Every other limit `RLIM_INFINITY` only where it truly is unbounded, else `OSError(ENOSYS)` |
| `os.sysconf("SC_PHYS_PAGES")`, `SC_AVPHYS_PAGES` | not checked (Emscripten's libc decides) | if it answers anything but heap ceiling / page size, make it that or raise; never machine RAM |
| `tracemalloc` | present in the stdlib zip; works for Python allocations after `start()`, true | leave. Note: `start()` from outside the dialect swaps the allocators the dialect counts with; the fork re-installs its hooks at each entry (`docs/spec/PYTHON_DIALECT.md:62`) |
| `sys.getsizeof`, `gc.get_objects`, `gc.get_count` | standard CPython; true, with wasm32 (4-byte pointer) sizes | leave. The docs section says sizes are wasm32's, smaller than the 64-bit figures a model remembers |
| numpy `nbytes`, pandas `memory_usage(deep=True)` | true | leave; `ml.current.limits` uses them |
| `js.navigator.deviceMemory` from a cell | not checked (whether `js` is reachable after lockdown) | leave as the browser gives it. It is the machine's RAM rounded, not the sandbox's limit |
| JS `performance.memory` | Chrome only, window contexts; coarse unless cross-origin isolated; the page's heap, not ours | leave; say in the docs it is the page's heap |
| JS `navigator.deviceMemory` | browser's own, rounded, capped; already visible to every page | leave |
| `ml.info()` | machine RAM and VRAM of the Ollama host (`src/contract.ts:419-423`) | leave; the docs section says it is the model server's machine, which may not be this one |

### 3a. `os.statvfs` on `/tmp` and `/home` (the loose end from the disk lane)

MEMFS file contents are JS `Uint8Array`s (`expandFileStorage`, the built `pyodide.asm.mjs`), not wasm heap. They count
against the worker's JS heap, the one with no readable ceiling. So there is no true total and no true free figure. The
true figure is bytes used (sum of `usedBytes` over the tree).

| Option | What `statvfs("/tmp")` answers | True? |
| --- | --- | --- |
| A (decided) | `OSError(ENOSYS, "/tmp is held in the sandbox's memory, which has no fixed size; ml.current.limits reports it")`, same for `/home` | true or absent |
| B | `f_blocks = used`, `f_bfree = 0` | false: says full |
| C | the wasm heap ceiling as total | false: wrong memory |
| D | leave Emscripten's default | false (today) |

A breaks code that calls `shutil.disk_usage("/tmp")` blindly. That code is rare and the error names the way on.
`ml.current.mounts` lists `/tmp` and `/home` as kind `memory`, size absent.

## 4. The runtime-specific member: `ml.current.limits`

Read-only, beside `ml.current.mounts`. Each figure carries its unit (bytes) and is absent when it cannot be true.

| Field | Measured by | Cost | True? |
| --- | --- | --- | --- |
| `heap.max` | `Module.getHeapMax()` in the worker | constant | true as the most the heap may grow to; the browser may refuse earlier (not checked), so the docs say "at most" |
| `heap.size` | `HEAPU8.length` (committed linear memory) | constant | true; never shrinks |
| `heap.used` | dlmalloc's in-use bytes (`mallinfo().uordblks`) if the core exports it | constant | not checked whether exported; absent if not |
| `jsHeap` | none: `performance.memory` is absent in workers, `measureUserAgentSpecificMemory` needs cross-origin isolation | | absent. The 2.6 GB death is one measurement on one machine, never reported |
| `memfs.used` | sum of `usedBytes` over `/tmp`, `/home` | O(files) | true |
| `globals` (top N, N = 10; held, see Decisions) | per name in the run's namespace: `nbytes` for ndarrays, `memory_usage(deep=True).sum()` for frames, `len` for bytes/str, else `sys.getsizeof` shallow; each row says which (`how: "nbytes" \| "deep" \| "shallow"`) | O(names) plus pandas' deep walk over object columns | true for what `how` names; a shared buffer is counted under each name (said in the docs) |
| `pointers` (top N) | per entry of the run's own `TokenStore`: UTF-16 length of `out`, `full`, `image`; value-store rows the run holds: `bytes` | O(entries), in the service worker | true; `sharedWith` is never shown |
| `pointers.cap` | `TokenStore.CAP` and the value budget | constant | true |

Alternative to a full generic deep size: a `gc.get_referents` walk with an id set. It is true as "at least" only under
a step cap, costs O(objects), and holds the GIL for the walk. Recommended against for N rows; offered as
`ml.current.limits({ deep: "name" })` later if a bench shows the shallow rows mislead.

Where it is computed. The heap figures live in the Python worker; `ml.current` is assembled in the service worker
(`src/agent/current-context.ts`). Two shapes:

1. `ml.current.limits` fetched by the service worker from the offscreen document per read (one round trip, only when
   read; absent when no worker is running for the run, which is true: there is no heap).
2. The same figures answered locally inside the worker for a Python caller through the facade
   (`src/python/ml-facade.ts`), so a cell near death does not wait on a round trip. Whether `ml.current` is reachable
   from Python's `ml` today: not checked.

Shape 1 first (decided); shape 2 only if the probe shows a cell cannot reach it.

Red-team pass (required, a new `ml.*` member). What a hostile page must not learn:

- anything of another session: another run's globals, pointers, or a value's `sharedWith`;
- a machine fingerprint beyond what the page already has: no `deviceMemory`, no quota, no `ml.info` figures here;
  `heap.max` is a build constant and is fine;
- names of the run's globals when the run was not started on this page (reading `ml.current` already routes an
  approved exec to an isolated world, `AGENTS.md` security invariants; the pass checks `limits` inherits that).

## 5. The failure line

One line, appended after the existing text, the same for the three memory paths: `memoryKilled` (both variants,
`src/offscreen.ts:275-276`) and a `MemoryError` traceback (`src/python/python-tool.ts:215-218`, where a `hint` is
already appended). Exact text:

```
ml.current.limits reports the memory limit and what holds memory.
```

About 13 tokens. No figure in the line, so it cannot go stale. Whether `python-tool.ts` also builds the error for
worker-hosted runs: not checked; if not, the worker-side builder gets the same line.

## 6. The docs section: when data does not fit

Model-facing, for agent_api_docs (about 95 words, about 130 tokens by the 4-characters-per-token rule; not counted
with a tokenizer):

```
When data does not fit. Python's memory has a fixed ceiling (ml.current.limits); files in /tmp and /home use it too.
Before loading, compare the data's size (os.stat, ml.fs.statfs) with it. If it does not fit: read in pieces (pandas
chunksize, pyarrow batches, reads by range), keep what the next step needs and del the rest. Or propose that the person
attach the folder holding the data, then run a script from that folder through ml.sh, where the machine's own memory
and programs (duckdb, sqlite3) apply. Only the person attaches a folder: ask, say why and what the script will do.
```

The `ml.sh` sentence applies only where `ml.sh` is offered; whether the docs tool can condition a sentence on it: not
checked.

## 7. Open, to be measured

Model behaviour and statistics, Shane's to judge.

1. Does the failure line get read? Measure: a bench task whose data is about twice the ceiling; arms "today" vs "with
   line"; outcome the share of runs that read `ml.current.limits` within two steps of the death, and the share that
   finish or propose a way out. Repeats per model enough to show spread. Recommend: run it before PR 4 merges.
2. Does a top-N of globals change what models do (they `del` the right name, or not)? Arms: limits without `globals`
   vs with. Outcome: a second death in the same run, tokens to finish. Recommend: ship without `globals` if the arms
   do not separate beyond spread; it is the costliest figure.
3. Bytes or MiB in the figures. Models do arithmetic badly on 10-digit numbers. Recommend raw bytes (house rule,
   `formatBytes` once) plus one rounded string per figure, if the bench shows arithmetic errors.
4. Is shallow `sys.getsizeof` on a list of objects misleading enough to cause a wrong `del`? Measured in the same
   sweep as 2.

## 8. Build order (owner lane: packages)

1. Probe: a test in the real core pinning what `resource`, `os.sysconf`, `/proc/meminfo`, `statvfs("/tmp")`,
   `tracemalloc` answer today (each "not checked" above settles here). No behaviour change.
2. `ml.current.limits` with `heap.*`, `memfs.used`, `pointers`; red-team tests landing with it.
3. The failure line on the three paths (section 5), with a test per path that the line is present and has no double
   space.
4. `globals` top-N: held behind the bench in section 7, question 2; built only if the arms separate beyond spread.
5. `statvfs("/tmp")`/`/home` per 3a, and `resource`/`sysconf` fixes if PR 1 found false answers.
6. The agent_api_docs section (section 6) and a prompt-budget note; no system-prompt change.
