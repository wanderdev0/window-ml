# python-snapshot: can a Pyodide kernel's state be saved as an image and restored in a fresh process?

- [snapshot.ipynb](snapshot.ipynb) (generator [make-snapshot.py](make-snapshot.py)): every table below, read from the
  pinned files in [data/](data/).
- [measure-snapshot.mjs](measure-snapshot.mjs): the driver. One item per run (feasibility, delta, timing, breaks,
  binding, determinism, fs-state, first-import), each a series of [snap-child.mjs](snap-child.mjs) processes (`fs-state`:
  [fs-state-child.mjs](fs-state-child.mjs), `first-import`: [first-import-child.mjs](first-import-child.mjs)), one Pyodide per process. [stages.mjs](stages.mjs) holds the cells and the
  checks.
- [chrome-harness.mjs](chrome-harness.mjs): the same route in Chromium, in a stand-in for the python worker (section 7).

Run (each item is batch work, under five minutes except `timing`; `fs-state` takes about a minute):

    SNAP_SCRATCH=<scratch dir> [SNAP_OLD_CORE=<an older fork core>] \
      node scripts/test-slot.mjs run --kind batch -- node --import tsx notebooks/python-snapshot/measure-snapshot.mjs <item>
    SNAP_SCRATCH=<scratch dir> NB_REFRESH=1 node scripts/nb.mjs make notebooks/python-snapshot/snapshot.ipynb

The images (30 to 240 MiB each) stay in the scratch directory and are never committed.

## The answer

Yes on our core, without a core change, by a route Pyodide does not ship. Pyodide's own snapshot API does not do it.

- **The built-in API** (`makeMemorySnapshot` / `loadPyodide({_loadSnapshot})`, present in this build) restores pure
  Python state only, and only while the heap is under its initial 30 MiB. It refuses to take an image after any
  `loadPackage` ("Unexpected hiwire entry at index 6") or while a cell holds a JS object ("Can't serialize object at
  index 9"). With those two checks worked around in the driver, an image holding numpy, pandas or the start-up set
  boots and then CRASHES on the first call into a C extension ("table index is out of bounds", a Pyodide fatal
  error): the shared libraries are not in the image and are not reloaded where the image expects them.
- **The direct route**, prototyped in the driver, restores every stage measured with values identical to the
  maker's (5 of 5 restores for stages a, c, d and e; one each for a2, b and r): pure Python, a 40 MiB bytearray, sympy, numpy, pandas, the sandbox's whole start-up
  set (9 packages, 196 shared libraries), and the restricted-mode dialect, which still refuses outside cells after a
  restore. The restoring process boots the same core with the same hash seed, loads the same packages one per
  `loadPackage` call in one fixed order, checks that every shared library landed at the address the image records, then
  overwrites the linear memory and puts back the JS reference table.
- **Cost.** An image is the whole heap: 30 MiB bare, 68 MiB with numpy, 241 MiB with the start-up set; zstd brings
  those to 6, 12 and 55 MiB. A restore is faster than a cold start that reruns the cells, but it still pays the boot
  and the package loads: 2.9 s against 7.5 s for the start-up set, 1.0 s against 1.2 s for numpy. Taking an image costs
  a memory copy (3 to 20 ms) plus compression (36 to 409 ms with zstd; gzip is ten times slower).
- **Per cell or on park.** A trivial cell rewrites 10% of the 64 KiB pages (1% of the 4 KiB blocks); its changed
  pages compress to 2.2 MiB against 11.7 MiB for the whole numpy image. A delta per cell is possible but only at 4 KiB
  granularity is it small; the figures favour an image when the session parks.

Every figure is from one Apple silicon laptop (15 cores, 24 GB) in Node 26, not Chrome; see "What I could not establish".

## 1. Feasibility

`EQUAL`: the restored process computed exactly the maker's values (arithmetic on the variables, the generator's next
value, the closure, fresh library calls: `slogdet`, FFT, `ndimage.label`, a Parquet round trip, a PNG render).

| stage | built-in API, as shipped | built-in + driver repairs | direct route (driver prototype) |
| --- | --- | --- | --- |
| a: pure Python | EQUAL | EQUAL | EQUAL |
| a2: pure Python, 40 MiB bytearray | boot fails: `RangeError: offset is out of bounds` | EQUAL | EQUAL |
| b: sympy (pure-Python package) | refused at make: hiwire slot 6 | EQUAL after `loadPackage` is replayed; without it `ModuleNotFoundError` on a lazy import | EQUAL |
| c: numpy, 16 MB array | refused at make: hiwire slot 6 | crash (fatal): table index is out of bounds | EQUAL |
| d: pandas DataFrame | refused at make: hiwire slot 6 | crash (fatal): table index is out of bounds | EQUAL |
| e: the start-up set (`PY_PACKAGE_LOADS`) | refused at make: hiwire slot 6 | crash (fatal): table index is out of bounds | EQUAL |
| r: restricted mode loaded | refused at make: hiwire slot 6 | dialect checks EQUAL; numpy would crash as in c | EQUAL, dialect checks EQUAL |

The driver repairs to the built-in API: empty hiwire slot 6 (Pyodide's loaded-packages record) for the make, and grow
the memory to the image's size before the restore. The second is needed because `prepareSnapshot` in `pyodide.mjs`
sets `INITIAL_MEMORY` to the image's size, but this build declares its memory inside the wasm module, so the setting
is ignored and `API.restoreSnapshot`'s `HEAP8.set` overruns.

In the pinned feasibility run the `direct` rows had the table repair but not the JS-reference repair (a driver bug,
fixed before the other items ran: the maker's hiwire record was summarised before the restorer read it). Every
other item's direct restores, the 20 timing restores among them, ran with both.

What the direct route puts back (from the notebook's second table): one or two function-table slots added by the
cells (each extension module's `PyInit_*` resolved through `dlsym`, named by library export), and five to eleven JS
reference (hiwire) slots. In these stages the table slots were never called again, so the "memory only" variant
(no table or JS repair) also passed the value checks; it crashes as soon as Python touches JS (section 5).

## 2. Size

| stage | raw | all-zero 64 KiB pages | gzip | zstd |
| --- | --- | --- | --- | --- |
| a: bare | 30.0 MiB | 43% | 5.7 MiB | 5.7 MiB |
| c: numpy | 68.2 MiB | 32% | 13.1 MiB | 11.6 MiB |
| d: pandas | 89.9 MiB | 26% | 21.7 MiB | 19.9 MiB |
| e: start-up set | 241.1 MiB | 19% | 61.4 MiB | 55.4 MiB |

## 3. Delta between consecutive cells (stage c, three repeats, identical within 1%)

| cell | 64 KiB pages changed | 4 KiB blocks changed | changed pages, zstd | whole image, zstd |
| --- | --- | --- | --- | --- |
| assign a variable | 108 of 1091 | 173 of 17456 | 2.2 MiB | 11.7 MiB |
| build a 10 MB array | 298 of 1091 | 2796 of 17456 | 2.8 MiB | 11.7 MiB |
| import pillow (load + import) | 541 of 1310 | 6504 of 20960 | 7.9 MiB | 13.5 MiB |
| assign a variable again | 103 of 1310 | 158 of 20960 | 2.2 MiB | 13.5 MiB |
| delete the array, `gc.collect()` | 326 of 1310 | 2561 of 20960 | 6.7 MiB | 13.5 MiB |

Even a one-line cell touches a hundred pages scattered over the heap (the interpreter's own bookkeeping), so 64 KiB
page deltas cost a fifth of a full image per trivial cell. At 4 KiB the same cell is 173 blocks, under 0.7 MiB raw.

## 4. Time (ms, median [min-max] of five processes)

| | a: bare | c: numpy | d: pandas | e: start-up set |
| --- | --- | --- | --- | --- |
| make: copy the memory | 3 [3-3] | 6 [6-8] | 8 [7-8] | 20 [19-25] |
| make: zstd | 36 [35-37] | 86 [86-87] | 137 [136-148] | 409 [404-449] |
| make: gzip | 352 [351-352] | 1300 [1291-1309] | 1395 [1381-1401] | 3934 [3927-4027] |
| restore: boot | 807 [797-810] | 799 [789-801] | 801 [794-813] | 797 [790-800] |
| restore: package loads, one per call | 0 | 132 [130-135] | 307 [304-312] | 1868 [1858-1912] |
| restore: read + zstd decompress | 20 [16-21] | 45 [43-47] | 62 [60-64] | 193 [189-222] |
| restore: overwrite + repairs | 2 [2-2] | 4 [4-5] | 6 [5-7] | 14 [13-16] |
| **restore total** | 828 [815-830] | 978 [971-984] | 1178 [1167-1188] | 2884 [2855-2913] |
| cold: boot | 799 [788-808] | 801 [797-933] | 807 [801-905] | 804 [801-822] |
| cold: package loads, one call | 0 | 134 [132-162] | 312 [305-324] | 2436 [2375-2504] |
| cold: rerun the cells | 3 [3-3] | 217 [216-266] | 1188 [1172-1275] | 4223 [4077-4719] |
| **cold total** | 801 [791-811] | 1153 [1146-1361] | 2301 [2280-2505] | 7477 [7282-7959] |

The restore is dominated by what it does not skip: the boot and the package loads. The built-in route's boot from an
image (stage a, the one case it handles) takes 153 [149-162] ms against an 800 ms cold boot; a core that could also
put the shared libraries back from the image would approach that, plus instantiating the libraries' code (not
measured separately). The cells rerun here are short; a session whose cells took minutes saves minutes.

## 5. What breaks, and how (stage x, direct route; one check per restoring process)

| state touched after the restore | JS refs not repaired | JS refs repaired (dead markers) |
| --- | --- | --- |
| file open for reading, next line already in Python's buffer | returns the buffered line | same |
| file open for writing, `write` + `flush` | `OSError: [Errno 8] Bad file descriptor` | same |
| reading the dead file object after `seek(0)` | `OSError: [Errno 8]` | same |
| a NEW file opened after the restore, then the dead object read | **silently reads the new file** (it got the same descriptor) | same; with the image's descriptors reserved by dead streams (a third driver repair): `OSError: [Errno 8]` |
| the file itself, FS not replayed / replayed | `FileNotFoundError` / reads fine | same |
| a JS object made by a cell (`js.Object.new()`) | **crash (fatal): table index is out of bounds** | `JsException: JS reference lost in a snapshot restore` |
| `js.Date`, `js.JSON.parse`, `js.Object.new()` (reached by a path from the JS globals) | crash or internal error ("Argument to hiwire_get is falsy") | EQUAL |
| `random` after `random.seed(12345)` | EQUAL: the generator's state is in the image | EQUAL |
| `time.time()` | moves on (wall clock, not in the image) | same |
| asyncio task pending on `asyncio.sleep(0.3)` | crash (fatal) | **never wakes, silently**: still pending after 0.8 s |
| asyncio task awaiting a JS promise | crash (fatal) | never wakes, silently |
| a NEW asyncio task after the restore | crash (fatal) | runs |
| tasks cancelled before the image, then a new task | crash (fatal) | cancelled tasks read as cancelled; the new task runs |

The built-in API takes no image at all while a cell holds a JS object: `makeMemorySnapshot` throws "Can't serialize
object at index 9". That refusal is clean.

Which piece is responsible, in the shipped core:

- **JS references.** Python holds a JS object as an index into the hiwire table, a wasm table of `externref`s whose
  bookkeeping is in linear memory (`_hiwire_get`, `_hiwire_set` exported from the wasm; upstream `src/core/hiwire.c`).
  A fresh process's table is shorter or holds other objects at those indices: an index past its end traps
  (`table index is out of bounds`, which Pyodide turns into a fatal error); an empty slot reaches
  `hiwire_invalid_ref_js` in `pyodide.asm.mjs` ("Argument to hiwire_get is falsy"). asyncio fails the same way even for
  a new task, because `pyodide/webloop.py` holds `pyodide_js._api.scheduleCallback` from its import. The repair fills
  every slot the image names: by path from the JS globals where `API.serializeHiwireState` records one, with the
  primitive where one was stored, and otherwise with a Proxy whose every use throws, which Pyodide hands Python as
  `JsException`.
- **Pending tasks.** The webloop schedules every wake-up with a JS `setTimeout` (`call_soon`, `call_later` in
  `pyodide/webloop.py`); the timer lives in the JS heap and dies with the process. The task object survives in the
  image, pending forever. Cancelling every task but the current one before the image gives a clean result; so would
  refusing to take an image unless the loop is idle.
- **File descriptors.** Emscripten's stream table (`FS.streams`) is JS state, so every descriptor the image's file
  objects hold is closed in the fresh process, and `FS.open` hands out the lowest free number: the dead object then
  aliases whatever was opened next. The repair takes each such number with a stream whose operations raise `EBADF`.
- **Shared libraries** (the built-in route's crash). Emscripten's dynamic linker (`loadWebAssemblyModule` /
  `getMemory` in the shipped `pyodide.asm.mjs`; upstream emscripten `libdylink.js`) gives each library a data
  address from `calloc` and a table base of the table's current length at load time. The image keeps the data; the
  code and the table slots are JS-side and gone. A replayed `loadPackage` after a built-in restore does not reload
  them either.

### Restricted mode

Restricted mode's state is in linear memory, so it is in the image: the allow tables are C statics in the fork's
`Python/restricted.c` (`kinds`, `modules`, the ownership set), and the restricted flag, step budget and depth are fields
of `PyThreadState`, set only for the C extent of `_restricted.run()`. The image is taken between cells, when the flag
is off. After a restore, by either route, a cell inside the dialect ran (`y = sum([1, 2, 3]) * 2` gave 12), `open(…,
'w')` and `os.remove` inside a cell were refused with `NotInDialect`, the file survived, and a binding a cell made
before the image was still there. The worker's JS-side lockdown (ses `lockdown()` and the strip, `lockdown.ts`) is not
in the image and was not exercised: Node only.

## 6. Version binding

| image restored into | guard on | guard off |
| --- | --- | --- |
| the same core, same load order (control) | EQUAL | EQUAL |
| built-in image, another build (stock 314.0.3, an older fork build) | refused: "Snapshot build id mismatch" | (no guard to turn off) |
| direct image, stock 314.0.3 core | refused: table length differs | crash (fatal) |
| direct image, an older fork build | refused: table length differs | crash (fatal) |
| packages loaded in another order | refused: library order differs | crash (fatal): function signature mismatch |
| one package missing | refused: table length differs | values EQUAL until the missing package is used (not tested further) |
| hash seed not pinned | refused: library order differs | **`SystemError: Type does not define the tp_name field`**: corrupt, not fatal |
| another pinned seed | refused: a library's address differs | crash (fatal) |

Without the guard, a mismatched image crashes, or corrupts the interpreter without killing it. The guard (compare the
layout before writing anything) refused every mismatch.

Determinism of where the libraries land (the start-up set, five fresh processes each):

| loading | hash seed | distinct layouts |
| --- | --- | --- |
| one `loadPackage` call (production) | pinned | 5 of 5 |
| one `loadPackage` call (production) | random | 5 of 5 |
| one package per call, dependencies first | pinned | 1 of 5 |
| one package per call, dependencies first | random | 5 of 5 |

Two causes. The order of the libraries inside a package comes from a Python set in Pyodide's package loader, so it
follows the hash seed. Across packages, one `loadPackage` call installs its packages concurrently, so the order is a
race. Only both fixed gives one layout.

## 7. In Chrome (slice 0 of docs/spec/PYTHON_SNAPSHOT.md)

The direct route again, in Chromium, in a stand-in for the python worker. [chrome-harness.mjs](chrome-harness.mjs)
copies a built `dist/` into the scratch directory (never a clone's `dist/`), bundles
[chrome/snap-worker.ts](chrome/snap-worker.ts) and [chrome/snap-page.ts](chrome/snap-page.ts) into that copy, and
loads it as an extension in Playwright's Chromium (`launchExtension`, tests/e2e/harness.mjs). The worker is a
dedicated worker at the extension's origin, named "readonly", running the product's own boot pieces in
`getPyodide`'s order: `loadPyodide`, `pinEnvironment`, the restricted listing charge, the `/files` mount over the real
wire (served by an in-memory channel of generated files), the start-up set, the lazy loads, `sharePackages`,
`PY_STARTUP_PREPARE`, then `lockdownReadonly`. One job per worker: a restore always lands in a worker that never saw
the interpreter it restores. [pin_chrome.py](pin_chrome.py) pins each item into `data/chrome-<item>.json`; the
tables are in the notebook's "Chrome (slice 0)" section.

    SNAP_SCRATCH=<scratch dir> node scripts/test-slot.mjs run --kind batch -- \
      node --import tsx notebooks/python-snapshot/chrome-harness.mjs <reach|layout|seeds|feasibility|lockdown|breaks|compress|timing|restricted|restart>
    SNAP_SCRATCH=<scratch dir> .venv/bin/python notebooks/python-snapshot/pin_chrome.py <item>…

Where the stand-in differs from the product worker, each is a job field: `seq` (one `loadPackage` per package,
dependencies first), `seed` (`PYTHONHASHSEED` passed to `loadPyodide`), `early` (internals held before the lockdown),
`product` (the start-up set before the stage's packages). Its imports are python-worker.ts's, in the same order, plus
`stages.mjs`; nothing in `src/` is changed or hooked, except that the `restricted` item hands `restrictedCharge` a
module whose charge copies the heap once (the take from inside a cell).

Measured on 2026-12-18 at branch commit 34040461 (main 5430b59f merged in); the restricted item at 2bc39811. Nothing the harness imports from `src/` or `stages.mjs` changed between the two; only the harness gained the `restricted` item (17d20468), behind job fields the other items do not set. HeadlessChrome 151, one laptop (Apple silicon).

The `seeds` and `restart` items were added for slice 1 and measured on 2026-12-27, `restart` at main dfc9ec48 and
`seeds` at main 69110821, on the same laptop and Chromium version, without `tzdata` in the start-up set. Both use the
stand-in's own one-by-one loader (`closure`, chrome/snap-worker.ts), not the product's `loadInOrder`;
the two give the same order for the shipped lock file (25 packages, compared on 2026-12-27).

### The answer in Chrome

- **The route holds under the product's boot.** Every restore matched the maker: stages a, a2, b, c, d, e and r with
  no lockdown (2 of 2 each), and a, c and e with the lockdown in both workers and `/files` mounted (2 of 2 each, with
  and without keeping the boot's own JS references, and with the internals reached only after the lockdown).
- **One layout needs both changes.** Five boots of the start-up set gave one layout only with one package per call
  AND a pinned seed; one call, or a random seed, gave five different layouts in five boots (200 libraries). The
  sequential load was faster here too: 1977 to 2073 ms against 2401 to 2556 ms for one call.
- **A random seed gives one layout as a pinned 0 does** (item `seeds`). Under each of three random non-zero seeds, six
  boots gave one layout (18 boots, one layout per seed); the start before slice 1 gave 12 layouts in 12 boots. Taken in
  turn, in both orders, on a busy laptop (load average 13), median [min-max]:

  | start-up set | boots | load ms | boot + load + lockdown ms |
  | --- | --- | --- | --- |
  | one call, random seed (before slice 1) | 12 | 3447 [3068-3818] | 4480 [3960-4901] |
  | one call per package, dependencies first (slice 1) | 18 | 2953 [2492-3204] | 4019 [3366-4389] |

- **An image survives a browser restart** (item `restart`). Eight images (stages a, c, e and r, two each, every one
  under its own random seed) were written to IndexedDB, the browser closed, and restored in a second launch on the same
  profile: 8 of 8 matched the maker, 0.2 to 0.6 s on top of a boot. A restoring boot with another seed was refused by
  the layout guard (1 of 1).
- **`pinEnvironment` removes `PYTHONHASHSEED` from `os.environ`** after boot. The seed still fixes the layout (it is
  read at start-up), but a cell cannot see which seed its kernel has (spec Open point 9).
- **Taking an image is gzip-bound.** `CompressionStream` gzip takes 0.22 s for the bare image and 3.0 s for the
  start-up set's 241 MiB (69 MiB out); deflate and deflate-raw are the same size and time. Node's zstd took 0.04 and
  0.43 s for the same stages. Decompressing costs 29 to 355 ms.
- **Peak memory of a take is the copy.** Compressing straight from the live heap, in 4 MiB chunks, took the same time
  and grew the renderer's RSS by 117 MB for the start-up set, against 338 MB for a whole copy first (medians of 5;
  stage a 12 against 44 MB). (An earlier run on 2026-12-15 gave 75 to 95 against 310 to 410 MB; its data was lost before it was pinned, so that figure is unpinned and cannot be reproduced.)
- **A restore costs the boot and the loads.** Start-up set: 3.9 s to restore (boot 0.7, loads 2.2, decompress 0.36,
  overwrite 0.02, check 0.3) against 8.4 s for a cold start that reruns the cells; numpy: 1.2 against 1.3 s.
- **The secret scan is not cheap.** A byte scan for 200 generated 24-character values took 140 ms on the bare image
  and 1.46 s on the start-up set's: 25 to 56% of the gzip time, well over the spec's quarter.

### Restoring under the lockdown: what the product worker must keep past it

Listed, not proposed. After `lockdownReadonly`, with nothing captured early, everything the restore uses is still
reachable through the interpreter object the worker already holds (`py._module`: `HEAP8`, `growMemory`, `wasmTable`,
`LDSO`, the hiwire get/set/immortal calls; `py._api`: `serializeHiwireState`, `getExpectedKeys`, `config.jsglobals`,
`lockfile`; `py.FS`: `streams`, `createStream`, `lookupPath`, `ErrnoError`); neither object is frozen. Gone from the
global scope: `self`, `postMessage`, `CompressionStream`, `DecompressionStream`, `ReadableStream`. Kept: `crypto.subtle`,
`performance`, `Proxy`. So the worker must hold, from before the lockdown:

- `CompressionStream` and `DecompressionStream` (or the compression happens outside the worker);
- `postMessage` (already captured as `post`);
- its own hiwire record: `serializeHiwireState` refuses after the lockdown ("Unexpected hiwire entry at index 2", a
  fixed slot the lockdown changed), so the worker records the table itself;
- the JS references its own boot made (the files mount's refusal, the cell gate, the harness), kept by index in the
  restoring worker: rebound by path or made dead instead, a new asyncio task fails ("JS reference lost").

Also: `js.Function.new` is refused under the lockdown (the CSP has no `unsafe-eval`); a pending JS promise has to be
built with `js.Promise.new` and a proxy.

### What breaks after a restore (stage x, under the lockdown)

As in Node: a file object open in the image returns what it had buffered ("line2"), then every read, write or seek
on it raises `OSError` (EBADF), and a reused descriptor too; a JS object the image held raises `JsException` ("JS
reference lost"); a JS global by path, its method and `new` work; `random`'s state is the maker's (the same three
values); a new asyncio task runs; tasks pending on a timer or a JS promise stay pending, without a crash; `/files`
reads fresh. A file written in MEMFS before the take is gone (MEMFS is JS-side).

### The restriction state

It is in linear memory only. The dialect setup added no hiwire slot and did not grow the heap; it changed 18.2 MB of
bytes over 38,486 4 KiB pages, 0.87 MB of them below `__heap_base` (the core's statics, where `Python/restricted.c`'s
tables are). That is an upper bound, since it includes the Python objects the tables refer to. The only JS-side piece
is the listing hook, which the boot installs and which charges whatever thread state is current. `_restricted.build()`
reports build flags, not the tables, so no size readout of the tables themselves exists.

Compared by behaviour (the probes, in this order, each in `restricted.run_cell` unless top-level): a cell's value;
`open(…, 'w')` refused ("call on builtin_function_or_method"); `os.remove` refused, the file kept; `os.listdir`
allowed; `glob.glob` allowed (a lifted call); `budget=1000` tripped by a 100,000-step loop and not by a 100-step one;
`depth=10` tripped at 50 frames and not at 5; `memory=100000` tripped by `[0] * 200000`; a binding a cell made before
the take; then, top-level, a 200,000-step loop, recursion 100 deep, a file write and the frame count.

| image taken | restore 1 | restore 2 |
| --- | --- | --- |
| between cells | every probe as the maker's | every probe as the maker's |
| inside a restricted cell (`os.listdir`, budget 20000, depth 30), restriction in force | still under that cell's restriction: the first top-level call raises "the step budget (20000) ran out" | the same |
| inside a lifted call in a restricted cell (`glob.glob`) | crash (fatal): "memory access out of bounds" | the same |
| between cells, a coroutine suspended on an await (a task on a Python future; a bare coroutine) | both resume: `set_result(21)` gives the task 42, `send(41)` gives 42 | the same |

**A requirement on the later build:** an image is taken only between cells, with no restricted extent live, and the
worker refuses a take otherwise (a worker-side check, with a test row). Evidence: the two rows above. The thread
state's restricted flag and its spent budget are in the image, and nothing in the restored worker ever leaves the dead
cell's `_restricted.run()` to clear them. Inside a lifted call the image also holds that call's live frames.

### The compressor

| stage | take s, copy + gzip | take s, chunked gzip | gzip MiB | RSS growth MB, whole / chunked | Node take s, copy + zstd | Node zstd MiB |
| --- | --- | --- | --- | --- | --- | --- |
| a: bare | 0.22 | 0.22 | 6.6 | 44 / 12 | 0.04 | 5.7 |
| c: numpy | 1.06 | 1.04 | 14.9 | 94 / 43 | 0.09 | 11.6 |
| d: pandas | 1.12 | 1.10 | 25.6 | 140 / 21 | 0.14 | 19.9 |
| e: start-up set | 2.99 | 3.03 | 68.9 | 338 / 117 | 0.43 | 55.4 |

The secret scan, measured as above, adds 25 to 56% of the gzip time on top. Recommendation: `CompressionStream` gzip,
chunked straight from the live heap, taken when a session parks and never per cell. It is the only compressor the
worker has without downloading code. It costs 3 s at most, on a worker nothing else is waiting for, and its peak memory
is a third of a whole copy's. zstd in wasm would cut that time about 7× and the bytes about 20%, but it needs a
downloaded module, so it is worth asking for only if a park's 3 s turns out to matter.

### What slice 0 could not establish

- **The real worker.** A stand-in runs the product's boot pieces at the product's origin; python-worker.ts itself, its
  message protocol and the offscreen document around it were not exercised.
- **Branded Chrome**, other machines, another version of the browser between the take and the restore, or another engine
  (Node to Chrome). Another launch of the same browser was measured later (item `restart`, above).
- **zstd in Chrome**: not measured (no download).
- **Peak memory beyond the renderer.** RSS is `ps` of the extension's renderer process, which also holds the page and
  every other worker; `performance.measureUserAgentSpecificMemory` needs cross-origin isolation, which an extension
  page lacks. A figure that could not be attributed to the take window is left out.
- **A take during a suspended restricted cell**: no such suspension exists today (an `await` leaves the dialect).
  What remains, as agreed with the async lane:
  1. async: the thread state's restricted flag, budget and depth across a webloop switch, with a field readout if the
     pinned fork offers one (after its WIRING item);
  2. this notebook: nothing further on restriction in slice 0; the requirement above records that a take is valid
     only between cells with no restricted extent live;
  3. whoever builds the await feature: re-run `chrome-harness.mjs restricted` with a take during a suspended
     restricted cell, against async's readout.

## 8. Filesystem state and packages loaded after boot

Node, the shipped fork core (`BUILD_ID` and wasm size in `data/fs-state.json`), run as `measure-snapshot.mjs fs-state`:
seven processes, each restore in a fresh one that never saw its maker. The image is the whole `HEAP8` written back over
a fresh boot's memory, with none of the repairs of sections 1 to 5, so what is shown is what the memory image alone
carries. Every figure below is read from `data/fs-state.json` (the notebook's section 8 prints them).

What is read from the code and not measured: Emscripten's `MEMFS` keeps a file's bytes in `node.contents`, a JS
`Uint8Array` of its own: `resizeFileStorage(node,newSize){…node.contents=new Uint8Array(newSize);node.contents.set(
oldContents.subarray(0,Math.min(newSize,node.usedBytes)));node.usedBytes=newSize}` (`pyodide.asm.mjs`, `MEMFS`). The
directory tree, the working directory (`FS.cwd`), the symlinks and the stream table (`FS.streams`) are JS objects as
well. The measurements below agree with that reading; they do not replace it.

What is measured, per figure:

- **A file's bytes are not in the heap.** A random 64 KiB file written to `/tmp` from Python had 0 copies in `HEAP8`
  (and 0 of its first 32 bytes), against 1 once Python also held the bytes as an object (the control that shows the
  scan finds a copy where there is one). It read back from `MEMFS` in the maker, and its `node.contents.buffer` was
  not `HEAP8`'s buffer. The image therefore holds no file written by a cell.
- **Files are absent after a restore, on every path.** One file each in `/tmp`, `/home/pyodide` and `/`: all three
  present in the maker, all three absent after the restore. The core boots with no mounts (`FS.mounts` is empty); the
  `/files` mount of the real worker was not reproduced here, because the worker builds it from the session's file tree
  with its own code, which this harness does not run (section 7 has it in Chromium). Nothing here says how that mount
  behaves under a restore.
- **Directories, symlinks and the working directory are lost.** After the restore `/tmp` was empty (the maker's had
  `sub`, `lnk`, `r.txt`, `a.txt` and the marker), the symlink was absent, and the working directory was `/home/pyodide`
  (the maker's `/tmp/sub`) for `FS.cwd` and `os.getcwd` alike. The next free descriptor was 3 (the maker's 6).
- **The umask is the host's, not the image's.** The maker set `0o27`; the restoring process read `0o22`. In this build
  `__syscall_umask_js` calls `process.umask` under Node (read from the code), so the value belongs to the Node
  process, and this row says nothing about a browser, where that function does not call `process.umask`.
- **An open file's Python side survives, its stream does not.** Python still reported descriptors 3, 4 and 5 for the
  three open files. Reading the two read handles gave the maker's own next values from the buffers in the heap
  (`558\n` and `ne0138\nl`); a write and flush on the append handle raised `OSError: [Errno 8] Bad file descriptor`.
- **Recreating the files and reopening each descriptor at its number and position works.** From the maker's walk of
  `/tmp` and `/home/pyodide`: directories, files with their modes and symlinks were recreated, each stream reopened
  with `FS.open` and moved to its number and position, and the working directory set back. The read handles continued
  at the next line (`line0559`, position 5040), the append handle wrote and closed, and `/tmp/a.txt` read
  `base-flushed-UNFLUSHED-TAILx+AFTER`: the bytes Python had buffered but not flushed at the image were in the heap,
  and reached the file at the first flush after the restore. `x` is the byte of the failed write above, still in that
  buffer.
- **A package loaded after boot is lost, silently, when the restoring boot does not load it again.** `pytz` (pure
  Python, one wheel) was loaded after boot in the maker. The restoring boot's layout (function-table length, library
  order and addresses, `__main__.__dict__`) was identical to the image's whether or not it loaded `pytz`, so the layout
  guard of section 6 passes. Without the replay: `loadedPackages` empty, `import pytz` worked (the module is in
  `sys.modules` in the heap), `pytz.timezone('Pacific/Auckland')` raised `UnknownTimeZoneError` and `import pytz.reference`
  raised `ModuleNotFoundError`, and `site-packages/pytz` was not in `MEMFS`. With `loadPackage(["pytz"])` in the
  restoring boot before the overwrite: all four worked and the files were there.

## 9. Libraries loaded after the start (slice 2)

`measure-snapshot.mjs first-import --reps 5`, 2027-01-01: Node, the shipped fork core, one arm64 Mac, a fixed hash seed
per repetition. Every case gave the same answer in all five repetitions.

An installed wheel's compiled libraries are loaded at their first import. Two wheels the core ships (contourpy and
kiwisolver, one library each) played the installed ones over a start that loaded numpy only. Each row compares the worker
that would be saved with a fresh one that repeats its loads:

| The libraries were loaded | The fresh worker repeats | Libraries | Same addresses |
| --- | --- | --- | --- |
| at the import, after cells had run | the load list, files only | 16 against 14 | no: two are missing |
| at the import, after cells had run | the load list, then those two libraries in order | 16 and 16 | no: both elsewhere |
| at the install, after cells had run | the same install | 16 and 16 | no: both elsewhere |
| at the install, before any cell | the same install | 16 and 16 | yes |

So what matters is whether cells ran before the load, not whether the import or the install made it: the linker asks the
heap for a library's data, and the answer depends on what the cells had allocated.

The shipped packages, loaded at the start and moved to `/shared/packages` as the worker moves them: 196 compiled files,
189 asked for, 185 imported, 4 refused to import on their own (`matplotlib.backends._tkagg`, `pyarrow.libarrow_python`,
`scipy.libs.libopenblas`, `scipy.linalg._matfuncs_sqrtm_triu`). 197 libraries were loaded before the imports and the same
197 after. Left out: the packages' own test modules, some of which end the interpreter, and `PIL._imagingtk`, which does
too. An import does open another handle on a library already loaded, which a save records and a restore puts back.

## 10. The shipped path by memory size (slice 2)

Measured 2027-01-02 in headless Chromium 151.0.7922.34, 15 cores, 24 GB, one machine ([product-sizes.mjs](product-sizes.mjs)).
The built extension, with the two limits and the save's 60 s deadline raised in a scratch copy and nothing else changed. One
cell fills memory, the worker is saved and shut, and the next cell runs in another worker that was given the state.
Median [min-max] of the repetitions; a repetition is equal when the next cell gives the maker's value.

| memory | contents | equal | save, s | stored | first cell after a restore, s | first cell of a fresh worker, s |
| --- | --- | --- | --- | --- | --- | --- |
| 201 MiB | the start-up set only | 3 of 3 | 2.0 [2.0-2.2] | 48 MiB | 3.1 [3.1-3.3] | 4.3 [4.0-4.4] |
| 347 MiB | easy | 3 of 3 | 7.3 [7.1-7.7] | 73 MiB | 3.2 [3.2-3.4] | 4.0 [3.9-4.1] |
| 347 MiB | hard | 3 of 3 | 3.5 [3.5-3.7] | 184 MiB | 3.4 [3.4-3.5] | 4.4 [4.1-4.5] |
| 500 MiB | easy | 3 of 3 | 12.4 [12.4-13.4] | 98 MiB | 3.4 [3.4-3.9] | 4.1 [4.0-4.8] |
| 500 MiB | hard | 3 of 3 | 5.0 [5.0-5.3] | 312 MiB | 3.4 [3.4-3.8] | 4.1 [4.0-4.6] |
| 700 MiB | easy | 3 of 3 | 23.6 [22.6-25.2] | 146 MiB | 3.8 [3.8-4.1] | 4.2 [4.1-4.3] |
| 700 MiB | hard | 3 of 3 | 8.4 [8.3-8.8] | 568 MiB | 4.0 [3.6-4.1] | 4.3 [4.2-4.4] |
| 1012 MiB | easy | 3 of 3 | 34.4 [32.5-34.5] | 195 MiB | 4.1 [3.9-4.5] | 4.4 [4.0-4.7] |
| 1012 MiB | hard | 3 of 3 | 11.3 [10.8-12.5] | 824 MiB | 4.8 [4.0-4.9] | 4.3 [4.0-4.8] |
| 1636 MiB | easy | 2 of 2 | 58.9 [58.3-59.4] | 323 MiB | 4.5 [4.4-4.6] | 4.0 [4.0-4.0] |
| 1636 MiB | hard | 1 of 2 | 18.6 | 1504 MiB | 4.6 | 4.0 |

Easy is consecutive integers, hard is random ones: gzip spends longer where it finds something.

- **The limits chosen**: 1 GiB of memory, 256 MiB stored. The restore is never the reason: it stays under 5 s at every size.
  The save is: at 1.6 GiB it takes 59 of the 60 s it is given. Of the rows above, the hard ones from 500 MiB on are over the
  stored limit, and are not saved as shipped.
- **One save did not finish**: 1.6 GiB, hard, repetition 1, still not stored after 10 minutes. Why was not looked into; it
  is past both limits. That series was then stopped by the test queue's cap of 20 minutes, in repetition 2.
- **Memory.** The renderer's peak during the restore, over its size with no worker, was 1.2 to 2.0 GiB for 1012 MiB, easy,
  the new worker and its boot included. At 1012 MiB, hard, where 824 MiB of compressed bytes are held too, it reached 2.9
  GiB. RSS is a loose measure here: with no worker at all it was between 0.6 and 3.4 GiB, since the browser gives freed
  pages back late. It fell again between rows, so it is not a leak.

## What a design would have to record and guarantee

Recorded beside each image:

- the core: `BUILD_ID` (`pyodide.mjs`), the wasm's sha256, the pin's tag;
- the packages in load order, one per call, dependencies first, each with its wheel's sha256;
- the hash seed (any value, chosen per session, passed as `loadPyodide({env: {PYTHONHASHSEED}})`);
- the layout to check before writing: the function table's length, each library's name, memory base and table base,
  in order, and the address of `__main__.__dict__`;
- the memory size; the function-table slots added after the loads, as (library, export); the hiwire table (paths,
  primitives, dead markers) and its interned strings; the file descriptors open in the image.

Guaranteed by the worker:

- an image is taken only between cells, with no task pending on the event loop (cancel all, or refuse);
- a restore refuses on any layout difference, before it writes a byte, and the image is then discarded;
- the filesystem is restored before the memory, and the image's descriptors are taken by dead streams;
- the restore runs before any other Python in that worker, after the same boot and loads as the maker.

None of this needs a core change: the driver used Pyodide internals (`_api.serializeHiwireState`,
`_module.__hiwire_set`, `LDSO`, `wasmTable`, `growMemory`, `FS.createStream`), which are not public API and can change
with any Pyodide version (images are bound to one build anyway). In the readonly worker they all stay reachable
through the interpreter object after the lockdown; what must be captured before it is listed in section 7.

What a fork change would buy, described and not made: (1) the built-in restore growing the memory to the image's size
(a line in `restoreSnapshot`); (2) `serializeHiwireState` accepting the loaded-packages record, primitives and
unknown objects as dead markers instead of throwing (about 20 lines); (3) the dynamic linker loading each library at
the memory and table base the image records, then writing the image over memory again, so the restore needs neither
the hash-seed pin nor sequential loads (an estimated 50 to 100 lines in Pyodide's emscripten patches). With (3) a
restore could start from the built-in route's 153 ms boot; how much library instantiation adds is not measured.

## What I could not establish

- **A browser.** Everything ran in Node 26 (`worker_threads` not used: one process per step). In a Chrome extension
  worker the boot and package-load times differ (Chrome's wasm tiers and code cache, the extension's fetch of the
  wheels), zstd is not assumed to be available (`CompressionStream` offers gzip and deflate; gzip was ten times slower
  here), and copying a 241 MiB heap doubles the worker's memory for a moment (docs/spec/MEMORY_LIMITS.md). The layout,
  determinism and crash-or-exception results are properties of the core and its JS glue and should carry over.
  Section 7 measures Chromium; its own limits are listed there.
- **An image made in one engine and restored in another** (Node to Chrome), and across machines.
- **Table slots that are called again.** No stage called a function through a slot added after the loads, so the
  table repair is exercised but not proven necessary; ctypes callbacks (JS functions wrapped by `addFunction`) cannot be
  named by library export and would be refused.
- **The lockdown and the files mount** of the real worker: not in this harness (section 7 runs them in Chromium).
- **Cost of the sequential load in production**: here it was faster than one call (1.9 s against 2.4 s for the
  start-up set), in Node with local files.
- Only Pyodide's own `scheduleCallback` webloop was tested; threads do not exist in this build.
