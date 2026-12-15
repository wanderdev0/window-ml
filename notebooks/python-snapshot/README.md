# python-snapshot: can a Pyodide kernel's state be saved as an image and restored in a fresh process?

- [snapshot.ipynb](snapshot.ipynb) (generator [make-snapshot.py](make-snapshot.py)): every table below, read from the
  pinned files in [data/](data/).
- [measure-snapshot.mjs](measure-snapshot.mjs): the driver. One item per run (feasibility, delta, timing, breaks,
  binding, determinism), each a series of [snap-child.mjs](snap-child.mjs) processes, one Pyodide per process.
  [stages.mjs](stages.mjs) holds the cells and the checks.

Run (each item is batch work, under five minutes except `timing`):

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
with any Pyodide version (images are bound to one build anyway). In the readonly worker these would have to be
captured before the lockdown strips them; not measured.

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
  determinism and crash-or-exception results are properties of the core and its JS glue and should carry over; not
  checked.
- **An image made in one engine and restored in another** (Node to Chrome), and across machines.
- **Table slots that are called again.** No stage called a function through a slot added after the loads, so the
  table repair is exercised but not proven necessary; ctypes callbacks (JS functions wrapped by `addFunction`) cannot be
  named by library export and would be refused.
- **The lockdown and the files mount** of the real worker: not in this harness.
- **Cost of the sequential load in production**: here it was faster than one call (1.9 s against 2.4 s for the
  start-up set), in Node with local files.
- Only Pyodide's own `scheduleCallback` webloop was tested; threads do not exist in this build.
