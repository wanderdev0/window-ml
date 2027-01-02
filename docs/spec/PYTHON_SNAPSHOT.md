# Spec: a worker-hosted run's Python state, saved on idle and restored on return

**Status: slices 0, 1 and 2 are built; slice 2 is behind the setting `pythonSaveState`, off by default.** What is marked
"Decided" was decided on 2026-12-15. What is marked "Recommended", and everything under "Open points", is not. Facts about the code were read
from main at 0c9a7ef5; nothing was run for this spec.

A worker-hosted run keeps one Python namespace across its cells and turns (`docs/dev/python-sandbox.md`, "A run's
namespace"). Today the idle reap ends that worker after the person's `pythonIdleMinutes`, and the model must rerun its
cells to get its variables back. This spec saves the worker's whole Python state as an IMAGE when the idle reap is about
to end it, stores the image as a file in a reserved folder of the session's own file tree, and restores it in the next
worker of that run before its first cell. The person sees the file in the files panel, can delete it there, and sees
in the session's summary whether the state is kept. The model is told whether its namespace was restored or lost. The
route, its costs and what breaks are measured in `notebooks/python-snapshot/README.md`; this spec cites it and does not
repeat it.

## Decided (2026-12-15)

1. It is worth building, given the measured cost.
2. Accepted losses, not blockers: the filesystem is not in the image (it is kept separately); a file object open in the
   image is dead after a restore (the model opens a new one); JS-side references are lost; the project's pointer
   objects are kept on our side already. Each fails CLEANLY, as an ordinary Python exception, never a crash or a
   corrupt interpreter.
3. Patching Pyodide in our fork is an allowed route if it makes this work, or work better.
4. The person can find out whether a session's Python state is kept, and can DELETE it to get the storage back.
5. Archiving a session deletes its image. Invalidation deletes it: a mismatched core build, package set or layout, or
   any failed check.
6. It is shown in the session's summary ("Session Information") and in any storage-usage overview.
7. Scope is variables, not live loops: pending asyncio tasks are not carried.
8. The image lives IN the session's file tree, in a reserved system folder: the existing files panel shows it, and the
   tree is the ONE ledger of what occupies storage. A later central "clean up storage" page is a view over that tree,
   not a per-feature screen. So the image's size is counted by the tree's own accounting and by nothing else, and this
   spec adds no storage figure of its own.
9. An image that no longer fits the installed build is flagged to the person until it is cleaned up, and it is cleaned
   up automatically.
10. (2026-12-26) It is ON by default as soon as it works. The setting is off only while the items under "When it goes on"
    are not all met. `python_exec`'s `keep` argument is removed in the change that turns it on, not before.

## What the measurement says, in one table

From `notebooks/python-snapshot/README.md`, sections 2 and 4 (Node 26 on one laptop, not Chrome; median of five):

| stage | image, raw | image, zstd | restore | cold start that reruns the cells |
| --- | --- | --- | --- | --- |
| a: bare interpreter | 30.0 MiB | 5.7 MiB | 828 ms | 801 ms |
| c: numpy | 68.2 MiB | 11.6 MiB | 978 ms | 1153 ms |
| e: the start-up set (`PY_PACKAGE_LOADS`) | 241.1 MiB | 55.4 MiB | 2884 ms | 7477 ms |

The restore still pays the boot and the package loads; what it saves is rerunning the cells, which in a real session
can take minutes. Pyodide's own snapshot API does not do this (it crashes on the first call into a C extension); the
"direct route" of the README's section 1 does, using Pyodide internals and three driver repairs.

## Where the image lives: a reserved folder in the session's file tree

### What the session's file tree is today

Read from the code:

| Part | Store | Code |
| --- | --- | --- |
| `/files/attached/<handle>/<name>`, the person's attachments | value-store rows | `filesVolume` in `src/session/files-volume.ts`, through `FilesSource.attached` |
| `/files/agent/…`, what the session's runs made | the `ml-agent-files` IndexedDB database: a `nodes` store keyed by session and path, a `blobs` store | `AgentFiles`, `AGENT_FILES_DB` in `src/session/agent-files.ts` |
| the root | nothing stored; `filesVolume` answers `["agent", "attached"]` | `src/session/files-volume.ts` |

Every reader of the tree goes through ONE `RangedReader` in the offscreen document (`filesReader` in `src/offscreen.ts`),
and each front end opens its own channel on the `files` volume with `filesReader.openChannel("files", opts)`. There are
exactly three callers:

| Channel | Opened at | Serves |
| --- | --- | --- |
| Python's `/files` | `setFilesReader(…)` in `src/offscreen.ts`, handed out by `attachFiles` in `src/python/files-host.ts` | a worker-hosted run's mount (`src/python/files-mount.ts`), its loader redirect, and `ml.table` over a `/files/` path (`readWholeFile`) |
| `ml.fs` | `fsServer(…)` in `src/offscreen.ts` (`src/session/fs-serve.ts`), reached by `FS_CALL` from `fsCallFor` in `src/sw/sw-fs-call.ts` | every `ml.fs` op of an isolated exec |
| the person's listing | `filesListServer({ open: … { formsOnce: true } })` in `src/offscreen.ts` (`src/session/files-list-serve.ts`) | the `files.list` session command, which the files panel (`src/chat/files-panel.tsx`) sends |

The session's run-made files are deleted with the session (`forgetAgentFiles`, `src/sw/sw-agent-files.ts`, called from
`src/sw/sw-sessions.ts` on a delete and on an eviction whose outcome is `deleted`) and KEPT when it is archived.

### The design

**A third top-level folder, `system/`, that only the person's channel lists.** Recommended name and layout (the name is
an open point): one file, `/files/system/python-state`, holding the binding record, the MAC and the compressed image
together, so one delete removes all of it and one MAC covers all of it.

- **Store.** A new object store in the same `ml-agent-files` database (a `system` store keyed by session and path; its
  bytes in the existing `blobs` store), added by a database version bump. `AgentFiles.all`, `children`, `stats` and
  `usage` read the `nodes` store only, so the image is outside `agent/`, outside the run quota (`filesQuotaMB`) and
  outside every figure a run reads, by construction. `forgetSession` deletes the session's `system` rows too.
- **Who lists it.** `openChannel` gains an option naming the person's channel (`{ person: true }`), passed only by
  `filesListServer`. On that channel `filesVolume` answers the root as `["agent", "attached", "system"]` (only when the
  session holds a `system` entry) and resolves `system/…` read-only. On every other channel the volume answers
  `system` and every path under it exactly as it answers a top-level name that does not exist.
- **Who writes it.** Only the offscreen document's own snapshot code, writing the `system` store directly, never
  through a channel's write verbs. A channel's writes stay `agent/`-only (`given.startsWith("agent/")` in
  `RangedReader`, else `EROFS`), the person's channel included.
- **Who reads its bytes.** Only the snapshot code at a restore. Every command that reads a file's bytes for the panel
  (`files.read`, `files.preview`, `files.thumbnail`) must refuse `system/`, so it cannot be opened or downloaded.

### The person's view

| Surface | What it shows | What must be added |
| --- | --- | --- |
| Files panel (`src/chat/files-panel.tsx`) | a `system` folder and a `python-state` row: name, size, modified, like any row | the person's channel listing `system/` (above); a readable label for the folder, recommended "System (kept by window.ml)"; the row drawn as not previewable; no Hide/Show menu on it (a hide rule there is meaningless) |
| Delete | the files panel's own delete, on the row, with one sentence in its dialog: the state may be saved again while the setting is on | a third place for `files.delete`, which today takes a path under `agent/` and one attached file ([`FILE_MANAGE.md`](FILE_MANAGE.md)); no Download on the row |
| Session summary, Summary tab (`summaryLines`, `src/chat/session-summary.tsx`) | one line, "Python state" (SESSION_SUMMARY.md already lists "Python kernel loaded" as needed) | the line, read from a `files.list` of `system/` so there is no second copy of the fact |
| Storage overview (`storageReport`, `src/sw/sw-sessions.ts`; `StorageBody`, `src/sidebar/settings/storage-section.tsx`) | the file tree's total, the image within it | a line. Today `storageReport` counts the session store's rows (`snapshotRows`, `largest`) and the archive, and NO byte of `/files`: neither `agent/` nor attachments nor a reserved folder. The line is the tree's, for every file, not a Python figure |

**Deleting it.** The person deletes the saved state with the files panel's own delete, the `files.delete` command of
[`FILE_MANAGE.md`](FILE_MANAGE.md), which is built for `agent/` and for an attached file and does not reach `system/` yet. The rules for this file:

- The command's path is `system/python-state`, and every other spelling, `/files/system/python-state` included, is refused
  with `invalid`. Rename and move are refused, and no other
  path under `system/` can be deleted. The run is not told: it was never shown the file. The model is told only when a
  restore finds no image.
- Download is refused for it, in the panel and in `files.read`: an image holds whatever the namespace held. `files.read`,
  `files.preview` and `files.thumbnail` each refuse `system/` in the command itself, before any byte is read, and the
  thumbnail server's channel is not the person's: two layers.
- A delete removes the saved image only. A live kernel keeps its variables, and the next idle save writes the file again.
  To stop saving, the person turns the setting off.
- A save in progress when the delete arrives is abandoned and stores nothing. A restore that has already read the image
  finishes; one that has not finds none, and the model is told its names are lost.
- It is answered only to this browser's extension pages (the `ml-sessions` port, which `serveSessionsPort` in
  `src/sw/sw-sessions.ts` serves only when `isExtensionSender` holds). A hub client is refused whatever its scopes, as
  FILE_MANAGE.md, "Who may send them", has it for every path. It is absent from `HANDLE_MAP` and `PAGE_STARTED_TYPES` (`src/page-relay.ts`), and no tool, `ml.*`
  member or dialect form reaches it for `system/`.
- Deleting wakes no Python worker and starts no turn: it can delete in the service worker's own handle on the database,
  as `forgetAgentFiles` does.
- Rename and move of a `system/` entry are refused. A renamed image would fail no check, but the restore looks for it
  under its one name only, so it would never be found: the run would cold-start, and the renamed file would sit in the
  tree as dead weight until the session goes.

**Words, proposed.**

| Where | Text |
| --- | --- |
| Summary line, usable | `Python state: saved 14 min ago, 55 MB (Files › System)` |
| Summary line, stale | `Python state: no longer usable with this version, will be removed (55 MB)` |
| Summary line, none | absent when the session never ran Python; `Python state: not saved` otherwise |
| Files row, stale | the row's kind column reads `no longer usable with this version, will be removed` |
| Delete confirmation | `Delete the saved Python state (55 MB)? The session's variables are gone the next time it starts Python. Your files are not affected. It may be saved again while the setting is on.` |
| After an eviction for space | `Python state: removed on 3 Jan to free space` |
| Summary line, not saved, this browser | `Python state: not saved (<reason>)`, the reason one of: `a task was still running`, `too large`, `not enough memory`, `turned off in Settings`, `this browser did not give its version or system`, `a package may not have loaded completely` |
| Summary line, not saved, a hub client | `Python state: not saved (<reason>)`, with the same reasons |
| Summary line, refused | `Python state: could not be restored (<reason>)`: `the file could not be verified`, `this version differs`, `the layout differs`, `its library <module> was removed or changed`, `its packages could not be loaded the same way`, `the restore did not finish`, `turned off in Settings` |

The person may see the fine reason; the model never does (Conditions 4). No reason names a secret (there is no scan,
Conditions 11), so a hub client's line reads as this browser's. A skip leaves no
file, so the line's reason for one comes from the session's namespace record (`noteNsDropped`, `src/sw/sw-sessions.ts`),
not from a listing.

### Options considered

| Option | For | Against | |
| --- | --- | --- | --- |
| A reserved folder in the file tree, hidden from runs, the image under a keyed MAC | the panel shows and deletes it; the tree's accounting counts it; one ledger (decided 2026-12-15) | the tree is shared with runs, so placement alone is not a boundary: the MAC is required | **specified here** |
| A separate store outside the tree | no run path reaches it by construction | delete, archive, the storage report and the summary each need code of their own; a second ledger | not recommended |
| A run-visible read-only folder (like `attached/`) | no new listing rule | a run could read the whole heap of an earlier worker (every value a cell held); `EROFS` is a reader rule and `ml.sh` on a host-mounted folder (below) is not the reader; the image's size would sit in a run's listing | not recommended |

## Every path by which a run reaches the tree

The refusal is not a literal: a run's every operation on `system` or `system/…` answers byte for byte what it answers
for a top-level name that does not exist (`nosuch/…`): `ENOENT` for a read, a stat or a listing, `EROFS` for a write
(the reader's `agent/`-only write rule), and the root's listing never names it. The test asserts the two answers equal.

| Path | Reaches the tree through | What keeps `system/` out | New rule? |
| --- | --- | --- | --- |
| Python's `/files` mount, every op of `files-mount.ts` | the run's channel (`attachFiles`) | `filesVolume` on a non-person channel | yes: the channel option |
| The restricted dialect's loader redirect (`Image.open`, `pd.read_csv`, `pd.read_html`) | the same mount | the same | no further |
| `ml.table` over a `/files/` path | `readWholeFile` on the run's channel | the same | no further |
| `ml.fs`, every member: `FS_READ_OPS` (`stat`, `opendir`, `open`, `read`, `fstat`, `close`, `statfs`) and `FS_WRITE_OPS` (`begin`, `openWrite`, `write`, `truncate`, `closeWrite`, `commitTx`, `abortTx`) in `src/ml/ml-fs.ts` | `FS_CALL` → `fsServer`'s channel | `filesVolume` on a non-person channel; writes also by the `agent/`-only rule | yes: one enumeration row over every op, `system/…` equal to `nosuch/…` |
| `statfs` / `os.statvfs` `used`, and `ml.current.mounts` (`agentFilesUsage`, `src/sw/sw-current-mounts.ts`) | `AgentFiles.usage` | the `system` store is not read by `usage` | no (by construction) |
| `ml.sh` and a host-mounted session folder (FILE_ATTACHMENTS.md, "One folder per session") | the host's disk | built with no caller: no session mounts a folder today (`mountForSession`, `docs/dev/shell.md`). Rule for when it is wired: `system/` is never written to disk, whichever copy is primary | yes, recorded now |
| The dump of a `@tool:` value into `agent/`, and any fetch-to-file | not built (FILE_ATTACHMENTS.md, "Dumping a `@tool:` value into `agent/`") | would write through a channel, so `agent/` only | no |
| Attachments (`file.put`, the composer) | value-store rows under `attached/` | a different store | no |
| A `python_install` candidate, the bench, a page's `ml.pythonExec`, `library` | no mount (`attachFiles` serves `run:` principals only) | no channel at all | no |
| `ml.dereference`, `@file:` pointers | attachments and frozen versions, not the live tree | not under `system/` | no |
| Backup and the archive folder carrying files | not built (FILE_ATTACHMENTS.md, rulings 35 and 47) | rule for when built: they read `AgentFiles.all` or a non-person channel, so `system/` is skipped by construction; a test row | yes, recorded now |
| A hub client | `files.list` over the hub | lists the row (name, size, date), never bytes; `files.delete` is refused | no |
| `policy.files` hide rules | rules over paths | the panel offers no Hide/Show on `system/`; a rule there changes nothing for runs, which never see it | no |

## Integrity: a keyed MAC, required

Placement in a tree that runs share is now load-bearing for a sandbox boundary: the restricted-mode state lives in the
image (the allow tables `kinds`, `modules` and the ownership set are C statics in the fork's `Python/restricted.c`; the
restricted flag, step budget and depth are fields of `PyThreadState`; README, "Restricted mode"). A tampered image is a
sandbox escape. Storage placement alone is not enough: it rests on every path in the table above staying correct
forever, and a later front end (a byte-reading command, a backup reader, a host sync) could break it once. So:

- **A MAC over the record and the image**, HMAC-SHA-256 under a key that only the extension's own realms hold, written
  beside them when the image is taken and verified BEFORE a byte is written on restore, before the layout guard. The
  signed bytes are the file's head (its magic, the record's length and the image's length), the record and the image's
  SHA-256. Each field has a fixed length or has it stated in the head, so two different sets of fields never give the
  same signed bytes. At a restore the image's length is checked against the file before anything is hashed; the image is
  read once, and the buffer that was hashed is the one written into the worker; the tag is compared by WebCrypto's
  `verify`, never by a comparison of ours.
- **Where the key lives** (decided 2027-01-01). One HMAC-SHA-256 `CryptoKey`, `extractable: false`, usages `sign` and
  `verify` and no other, stored in the IndexedDB database of the extension's own origin that holds the age mark
  (Conditions 4). The offscreen document makes it with `crypto.subtle.generateKey` and is the only code that uses it: the
  MAC is computed and checked there, over the bytes the Python worker hands over, and the key is in no message, to a worker
  or to anything else. Extension code can ask for the key to be used; nothing can copy it. The pattern is the one
  `src/sw/secret-vault.ts` and `src/hub/keys.ts` follow. It is never derived from another key, and it survives a worker
  eviction and a browser restart.
- **Who cannot reach it.** A page and a content script have another origin, so this database is not among theirs. The run's
  Python worker has the extension's origin but cannot open the database that holds the key: `indexedDB` is removed from it
  before any cell runs (`src/python/lockdown.ts`; the browser row is "a READONLY cell reads NONE of the net/IO names, and
  the same probe finds every one in a FULL worker (route 1)", `tests/e2e/redteam-hard-python-realm.spec.mjs`). A worker
  started without that lockdown could open it; no product code starts one, and a message that leaves `hardened` out gets
  the locked worker (both in `tests/python-hardened-senders.test.mjs`). Who may ask the offscreen document to start a
  worker at all is `docs/dev/site-access.md`, "What the content script sends outside the gate".
- **A key that is missing or is not this key.** A stored key that is extractable, or has another algorithm or other usages,
  counts as lost. With no key every image fails its MAC and is deleted, and a new key is made for the next one. The key and
  the age marks are in one database, so losing the database deletes every image: safe.
- **What fails it.** Anything altered, replaced, truncated or copied from another session (the session hash is inside
  the MACed record). It is deleted, logged, and the run cold-starts. So the person deleting the file, or anything else
  editing it, is harmless by construction: the worst outcome is a cold start.
- **What the MAC does not cover.** The image is what the worker was. A cell outside the dialect can already change its
  own worker's memory; the image carries that state forward and no further, which is why the outside mark and the
  bridge mark ride with it (Conditions 3).

## Conditions

Each is a test or a row a builder writes.

1. **Trust.** The image is written and read only by the offscreen document's snapshot code. No run reads, writes,
   replaces or lists it by any path in the table above; each row is a test that fails first, with `system/…` answering
   exactly as `nosuch/…` for every `ml.fs` op and every mount op.
2. **Binding.** Recorded beside each image, inside the MAC, and checked before a byte is written on restore:

   | Item | From |
   | --- | --- |
   | session hash, time taken, record version | the offscreen document |
   | our code and the core: the sha256 of every file the sandbox starts from | `python-build.json`, which `build.mjs` writes into the build |
   | the browser and the machine: Chromium's full version, the operating system, the processor architecture | the browser, read by the offscreen document |
   | packages in load order, one per call, dependencies first, each wheel's sha256: `PY_PACKAGE_LOADS`, `PY_LAZY_LOADS`, then the run's installed wheels (`installWheels`) and tier 3 libraries, in the order loaded | `pyodide-lock.json`, the install record |
   | the hash seed | the boot |
   | the layout: function-table length; each library's name, memory base and table base, in order; the address of `__main__.__dict__` | the dynamic linker (`LDSO`) |
   | the addresses of every Python object the boot handed to JS and JS still holds at its end, `__main__`'s namespace first | the boot |
   | memory size; the table slots added after the loads as (library, export); the library handles opened after the boot as (address, library); the hiwire record (paths, primitives, dead markers) and its interned strings; the open descriptors | README, "What a design would have to record and guarantee" |
   | the outside mark (`py-mark.ts`) and the bridge mark (`python.bridged`, `sw-python.ts`) | the offscreen document and the service worker |

   The table slots a cell adds all lie after the boot's: the linker gives a freed slot to the next function, so the boot
   ends by taking every freed one, in both workers alike. Without that, a function in a boot slot would be in no record.

   Any difference: refuse, delete the image, log it, and the run cold-starts with the loss told. Never restore without
   the guard: the README's section 6 measured a crash, or `SystemError: Type does not define the tp_name field` (a
   live, corrupt interpreter), for every mismatch with the guard off.

   **The build row.** The list is `PYTHON_BUILD_FILES` (`scripts/gen-python-build.mjs`): our worker's bundle, Pyodide's
   two scripts, its wasm, its standard library and the lock file, whose hashes cover the packages. It names every file the
   boot reads, each by a hash of all its bytes, so a change in our own code that moves nothing the layout guard sees is
   still another build. A row starts the real worker, records every file it reads, and fails when one is not in the list
   (`tests/python-build-files.test.mjs`). The expected value comes from the build's output only. A missing row, or one with
   other names, is a mismatch, reason `build`. The cost: an extension update that changes one byte of these files drops
   every saved state once. Jupyter has no counterpart, since it keeps no kernel state.

   **What "still holds at its end" is measured by.** From the moment Pyodide has loaded, every proxy Pyodide makes of a
   Python object is noted, whoever asks for it (`watchProxies`, `src/python/snapshot-image.ts`). At the end of the boot,
   after the lockdown and before any cell, those not destroyed are the list. So a hand-off added to the boot later is in
   the binding with nobody listing it. Each noted proxy is kept for the worker's life: Pyodide gives a proxy's reference
   back when JS collects it, and after a restore that would be one reference too few in the image's memory.

   **The browser row.** The core is the same file in every browser, but what fills the heap at boot is not only the
   core: the browser's own JavaScript and WebAssembly engine runs it. Nothing measured says an image taken under one
   Chromium version or on one machine restores under another, so any difference is refused, with fine reason `browser`.
   A value the browser does not give is no image at the take (`not-saved`, fine reason `browser`) and a refusal at the
   restore: never a match of unknown with unknown. The cost is that a browser update drops every saved state once. The
   version is the `version` of the entry whose `brand` is `Chromium` in `fullVersionList`
   (`navigator.userAgentData.getHighEntropyValues`), not the single `uaFullVersion` and not the vendor's own entry
   (Chrome, Edge, Brave); it was read in a real extension's offscreen document on 2026-12-31. A list with no `Chromium`
   entry is an absent value. A measurement across versions may loosen this row, in its own change (Open point 15).
   Jupyter keeps no kernel state across a kernel restart, so neither this row nor "The last good image outlives the
   worker" (Conditions 5) has a counterpart there.

   **The load list** (`loadRecord`, `src/python/load-record.ts`). One entry per load that succeeded: its kind (package,
   wheel or library), its name and its sha256, in the order the loads were started. A load that was refused or failed is
   absent, and a repeat of one already in place adds nothing.
   - **Names and hashes.** A package's are the lock file's. A wheel's or a library's hash is computed by our own code over
     the bytes that are loaded, and a library whose source does not match its pin is refused before it reaches the
     interpreter. Never a name or a hash a cell states.
   - **Whether a package loaded.** Pyodide logs a wheel it could not load and does not throw, so this is read from its
     list of loaded packages, straight after our own load returns. In a readonly worker every package load happens at the
     boot, before any cell. In a full worker, which holds no run and of which no image is taken, a cell can edit that list,
     so its record is not relied on.
   - **Whether a library loaded** is the interpreter's answer, which a cell outside the dialect can falsify; an entry can
     then name a library that was refused, never a name or a hash of the cell's choosing. Such an image carries the outside
     mark, so no inside cell runs in what it restores.
   - **A library's names** (decided 2027-01-01; built in slice 2). A library's entry also holds the names a cell may read
     from it, taken from our own message and never from the interpreter's answer. The entry holds the names given at the
     load that took effect, the first of that module in the worker: a repeat at the same pin changes nothing in the
     interpreter, so it changes nothing in the entry.
   - **A library is checked at a restore, not loaded again** (`libraryGone`, `src/python/snapshot-host.ts`). The module in
     the restored interpreter is the image's own, and the person's store is what it is checked against: memory is
     overwritten whole, so a module loaded before the overwrite would be gone after it. This rests on two halves. In a
     worker with no outside mark, a library's module holds only what our own load put there. A worker with the mark restores
     with the mark, and every cell in it asks. The stored library must have the entry's module, its sha256 and the same set of names. If it is gone or differs in any of them,
     the restore is refused before a byte is written, reason `loads`, and the image is deleted: a restore never brings back
     an import the person has withdrawn. A library approved since the image does not refuse it; the next inside cell loads
     it. The cost: removing a library, or approving it with other names, loses the saved names of each run that had loaded
     it. What the person reads of the refusal names the module, not its names.
   - **A compiled wheel** is one entry. Its libraries are loaded when they are first imported, and that moment is not in the
     list. So **no image is taken of a worker that loaded a compiled library after its start-up** (fine reason `loads-late`), which is read from the linker's own list in JavaScript, compared with that list at
     the end of the start-up, and never from anything Python says, since an approved cell can rewrite what Python keeps. The
     comparison is of libraries, not of handles: the first import of a shipped compiled module opens another handle on a
     library the start had loaded, which is no load; those handles are recorded and put back (the table above). At the
     take, two entries are the same library when they are the same record object of the linker's, whatever path or handle
     leads to it, since the start lists each library under two paths. In another worker no such object can be compared, so
     at the restore a library is its path in the linker's list, and the layout guard has already required the same paths at
     the same addresses; a handle whose path the fresh worker's start did not load is refused before a byte is written. The
     linker puts a library's data where the heap has room, which depends on what the cells had allocated, and a fresh
     worker has no such cells. Measured 2027-01-01 (Node, the shipped core, contourpy and kiwisolver on numpy, 5
     repetitions, the same each time): with the libraries loaded after cells had run, a replay put both at other
     addresses, whether they were loaded at the import or at the install; loaded before any cell, it put both at the same
     ones. The shipped packages are not affected. Measured the same day, in the same way, with the packages moved to
     `/shared/packages` as the worker moves them: of 189 of their compiled modules asked for, 185 imported and 4 refused,
     and the start's 197 libraries were the only ones loaded afterwards. A package's own test modules and pillow's Tk
     bridge, whose import ends the interpreter, were left out (README, section 9). A wheel with no compiled part, and a
     compiled one no cell has imported, do not stop an image. Recorded addresses in the linker would lift this (Slices, 4).
   - **A load of unknown outcome** (it threw, or its answer could not be read) leaves no entry and sets a mark on the
     record, which stays for the worker's life even when the same load works later. The mark is what stops the take. A
     refused or failed load leaves neither; a wheel refused for a clash counts as refused, since nothing was written.

   **The outside mark is never guessed.** An image whose outside mark is missing or unreadable is refused; it never
   restores as unmarked. A refused image leaves a fresh namespace and the existing names-lost line, and nothing new for
   the model.
3. **The marks ride with the image.** A worker restored from an image of a worker that ran a cell outside the dialect
   gets the outside mark before any post, the restore's own included (PYTHON_DIALECT.md, "What an inside run may leave behind is data, never
   code": an inside cell must never run in a namespace an outside cell shaped). The bridge mark is restored the same
   way (each new post to a worker is entered in `WORKER_POSTS`, `src/python/py-mark.ts`, with its fields, or it would mark
   the worker itself), since `python.bridged` lives in `chrome.storage.session` and a browser restart would otherwise lose it while the
   namespace comes back.
4. **Truth to the model.** After a session resumes, the model is told in one line whether its namespace was restored or
   lost, true or absent. "Restored" only after a restore passed the MAC, the guard and the repairs, never on the cheap
   check (below) alone. What is lost by design is stated once: JS references, pending tasks, and the filesystem
   state Emscripten keeps in JS rather than in the heap. That last is: every file and directory a cell wrote outside
   the files mount (`/tmp`, `/home/pyodide`, its working directory, the root), symlinks, the working directory itself
   (it resets to `/home/pyodide`), and open file handles (dead after the restore, Conditions 8). Measured 2026-12-19
   in Node on the shipped core, the slice 0 boot route: a whole-HEAP8 image restored into a fresh boot; files
   written to `/tmp`, `/home/pyodide` and `/` were absent after it, and a 64 KiB marker written to `/tmp` had no
   copy in the heap (`notebooks/python-snapshot/README.md`, section 8). A package loaded after boot is lost the same way unless the
   restoring boot loads it again: measured with pytz, pure Python, so the layout guard passed, `import pytz` worked
   from the heap, and the first `pytz.timezone(…)` raised `UnknownTimeZoneError` and `import pytz.reference`
   `ModuleNotFoundError`; with the same load replayed before the overwrite, both worked. So the binding's load list
   (2), not the layout guard, is what makes the replay in (7) complete, and slice 0's harness replays only the
   boot's fixed set, never a load made during the run. A
   restore is told with the time the image was taken (the lines below). A loss is told with today's names-lost line
   (`nsResetLine`, `src/python/ns-reset.ts`), unchanged, whatever became of the image: nothing in the model's text says
   that an image existed, was skipped, refused or removed. What became of it has a coarse reason from a CLOSED set,
   `not-saved` (no image was taken), `refused` (an image existed and failed a check) or `removed` (evicted, deleted by the
   person, or archived), and a fine one (the table below). Both go only to the housekeeping log and the person's summary
   line, never to the model, a page, a hub response or a tool result. They plug into what exists: `nsLoss` and
   `dropNamespace` (`src/offscreen.ts`), `nsResetWords` (`src/python/ns-reset.ts`), `PY_HAS_RUN` for the resume divider.

   **A session resumed from the archive** opens its first Python cell with the names-lost line. A namespace dropped before
   the archiving has a record that travels with the archived history, so that loss is told. A namespace still held when
   the session is archived is a silent drop (`SILENT_DROPS`, `src/offscreen.ts`) and leaves no record: the archive move
   writes one into the history it stores, reason `archived`, in place of any older one, and the line reads `namespace reset
   at <ISO>: the session was archived`. `<ISO>` is the moment of the archiving, the `archivedTs` the same move stores.
   A namespace whose worker was shut and whose image is on disk counts as held here, since the archiving deletes the image.

   Resumed with no tab, the run reads the loss in the no-tab note instead (`resumedNoTabNote`, `src/sw/no-tab.ts`), and its
   first cell does not say it again. The note is today's with the new words in its Python clause. Whole, for a run that has
   `exec` and `navigate`, with read-only scripts run without asking:

   > \[this session was resumed with no tab: the tab it ran on (https://example.com/) is not open. The tools that need a page
   > answer that they need one; the others work. `exec` runs with no `document`: a read-only script that reads the run's own
   > context and its pointers runs without asking; anything else that needs no page runs once the person approves, in a
   > sandbox whose `ml` has `ml.fetch` and its pointers. Its Python namespace was not kept (reset at
   > 2027-01-01T09:30:00.000Z: the session was archived): names defined in earlier cells are gone. `navigate` to an absolute
   > http(s) URL opens a tab there once the person approves, and the run goes on there.\]

   **A session archived by a build that wrote no record.** The resume can tell: the history holds a `python_exec` call
   (`calledPython`, `src/python/ns-reset.ts`), no namespace is held and no record is stored, which the resume divider
   already reads as `gone`. The first Python cell after a resume onto a tab then opens with `namespace reset: names defined
   in earlier cells are gone`, with no time and no reason, and no later cell does. With no tab, the note's clause is the one it has
   today, `Its Python namespace was not kept: names defined in earlier cells are gone.`, and the cell adds nothing. Limit: a
   call the person refused counts as a call, so a session whose every Python call was refused reads the line too.
   The record is made when the session is brought back (`unarchivedHistory`, `src/python/ns-reset.ts`), reason `unrecorded`,
   so that the loss is told once like any other.

   **A resume of a session whose state is on disk** says nothing of its names, in the no-tab note or the resume divider:
   whether they come back is known only once its next cell runs, and that cell says which.

   **The sandbox probe takes no line.** The service worker asks a sandbox with one empty cell of its own whether it runs the
   dialect (`pythonDialectReady`, `src/sw/worker-tools.ts`). No model reads that answer, so the restored line and the loss
   line both wait for the next cell, and the probe does not count as a cell since the image.

   **The reap's line in the transcript**, which only the person reads: `Python shut after <n> min idle between turns: its
   state is being saved for the next python_exec cell.` when the worker handed its state over, and the line it has today
   when it did not.

   **Each fine reason and where it is written.** The list is closed.

   | Fine reason | Coarse | Housekeeping record | The person's summary line |
   | --- | --- | --- | --- |
   | `pending-task`: a pending task, a spend queue that is not empty, or a scheduled webloop callback | `not-saved` | `snapshot-skip` | `a task was still running` |
   | `size` | `not-saved` | `snapshot-skip` | `too large` |
   | `memory` | `not-saved` | `snapshot-skip` | `not enough memory` |
   | `time`, a save past its 60 s | `not-saved` | `snapshot-skip` | `saving it took too long` |
   | `given-up`: the session or its file was deleted while the image was being written, or the write failed | `not-saved` | `snapshot-skip` | none |
   | `setting-off`, an image found while the setting is off | `refused` | `snapshot-refused` | `turned off in Settings` |
   | `browser`, a value absent at the take | `not-saved` | `snapshot-skip` | `this browser did not give its version or system` |
   | `browser`, at the restore | `refused` | `snapshot-refused` | `this version differs` |
   | `browser`, at the sweep | `removed` | `snapshot-sweep` | none |
   | `build` at the restore, `build-changed` at the sweep | `refused`, `removed` | `snapshot-refused`, `snapshot-sweep` | `this version differs`, none |
   | `mac` | `refused` | `snapshot-refused` | `the file could not be verified` |
   | `layout`, at the restore | `refused` | `snapshot-refused` | `the layout differs` |
   | `layout`, at the take: the function table holds a function that no library exports (a `ctypes` callback a cell made), or a slot of the boot's was written since | `not-saved` | `snapshot-skip` | `it held something that cannot be saved` |
   | `loads-unsure`, at the take: a load of unknown outcome | `not-saved` | `snapshot-skip` | `a package may not have loaded completely` |
   | `loads-late`, at the take: a compiled library loaded after the start-up | `not-saved` | `snapshot-skip` | `a package with compiled code was loaded during the session` |
   | `loads`, at the restore: a library of the list is gone or differs | `refused` | `snapshot-refused` | `its library <module> was removed or changed` |
   | `loads`, at the restore: anything else | `refused` | `snapshot-refused` | `its packages could not be loaded the same way` |
   | `restore-unfinished` | `refused` | `snapshot-refused` | `the restore did not finish` |
   | `unreadable`: a record the sweep cannot read | `removed` | `snapshot-sweep` | none |
   | `evicted` | `removed` | `snapshot-evict`, reason `budget` | `removed on <date> to free space` |
   | `deleted`, `archived` | `removed` | none: asked for | none |

   `archived` in the table is the image's fine reason. The drop record of reason `archived`, above, is the namespace's: two
   records, of two things.

   A full worker holds no run, so a take is never considered for it and nothing is recorded.

   **The setting** is `pythonSaveState`, in the DevTools Settings panel. It is not in the public config: no page reads it.

   **The setting off** means no take and no restore. A worker that starts for a run with the setting off and finds an image
   deletes it, with one `snapshot-refused` record, reason `setting-off`. Cells run while it is off do not move the age mark,
   so a kept image could come back as clean once it is on again.

   **A clean restore and a restore from an older image read differently.** A restore is CLEAN only when no cell of the
   run was posted to a worker after the image was taken. That is an age mark on disk beside the image, not a count in
   memory, because a browser restart loses every count in memory and would otherwise turn an old image into a clean one.
   `clean` is written only after the new image is whole, and names that image by its MAC tag. It is changed to
   `cells-after` before the first cell after the image is posted: the post waits for the write, and if the write fails the
   image is deleted and the cell still runs. A mark that is missing, unreadable, any other value, or that names another
   image reads as `cells-after`, so doubt always gives the older wording.

   The age mark is outside the MAC, since it changes after the image is written; it chooses the wording and nothing else.
   It is stored in an IndexedDB database of the extension's own origin, not in the session's file tree, which runs share:
   no run, cell or page can write there. Whoever can write that store can make an older image read as clean, and nothing
   else.

   The number of cells posted since the image is kept in the offscreen document's memory only, and is left out when that
   document closed in between. It counts this run's cells only, and includes a cell whose worker died before it started.

   The words, model-read, on the first cell after the restore and on no later one (accepted 2026-12-31):

   | Restore | Line | Characters |
   | --- | --- | --- |
   | clean | `Python names restored as of <ISO>. Files outside /files and open file handles are not restored.` | 114 |
   | older, count known | `Python names restored as of <ISO>, before your last <n> cells: names they bound or changed are missing or have their old values. Files outside /files and open file handles are not restored.` | 206 at n = 3 |
   | older, one cell | the same with `before your last cell: names it bound or changed` | |
   | older, count unknown | the same with `before your latest cells: names they bound or changed` | 206 |

   The mark is written with strict durability to IndexedDB, straight from the offscreen document. Measured 2026-12-31 in a
   real extension (headless Chromium 151, arm64 Mac, a busy laptop, n = 200 each, ms):

   | Route | Durability | Median | 95th | Worst |
   | --- | --- | --- | --- | --- |
   | IndexedDB, straight from the offscreen document (chosen) | strict | 0.8 | 1.5 | 10 |
   | the same | relaxed | 0.3 | 1.5 | 6 |
   | IndexedDB, through the service worker | strict | 1.2 | 7.5 | 31.8 |
   | the same | relaxed | 0.7 | 2 | 21 |
   | `chrome.storage.local`, through the service worker | none to choose | 0.5 | 0.8 | 11.2 |

   It is paid once per image, by the first cell after it. Relaxed is not chosen: a write lost in a power cut leaves
   `clean` on an older image, which the mark exists to prevent. The service worker routes are not chosen: a second hop
   with a worse worst case, through a worker that may be asleep, whose waking was not measured.

   **The lifetimes list follows the setting** (`lifetimesClause`, `src/agent/prompts.ts`; accepted 2026-12-31). Today's
   sentence says Python variables are gone if the sandbox dies or after the idle time, which is untrue once images are
   on. The minutes come from `pythonIdleMinutes`, and stay in this sentence because the JavaScript one after it says "or
   the same idle time". `LIFETIMES_RE` matches every form, so a prompt stored by an older build is still recognised.

   | Setting | Sentence | Added to every call |
   | --- | --- | --- |
   | off, or a run whose Python is not kept | today's, unchanged | 0 |
   | on | `Python variables: this run; after 10 min idle between turns or if the sandbox dies, restored from the last save if any, else gone (the next cell says which).` | 68 characters |
   | on, `pythonIdleMinutes` 0 | `Python variables: this run; if the sandbox dies, restored from the last save if any, else gone (the next cell says which).` | 69 characters |

   None of these words was measured on a bench.
5. **When.** The image is taken in `reapWorker` (`src/offscreen.ts`), after the `takeDropped` answer and the re-check
   that no cell was posted meanwhile, and before `entry.w.terminate()`, only when the worker holds a run's namespace
   (`heldRun(principal) !== null`). Recommended: on both reaps of a held namespace, the between-turns one
   (`idle-between-turns`, `pythonIdleMinutes`) and the live-turn one (`idle`, `REAP_LIVE_MS`); the first is the main
   case. Not per cell: a one-line cell rewrites about a hundred 64 KiB pages scattered over the heap, 2.2 MiB of zstd
   against 11.7 MiB for the whole numpy image (README, section 3). A cell posted while the image is taken cancels the
   take, as a post cancels the reap today. No image on a kill (timeout, crash, kernel death: the heap may be corrupt), on
   a release, or when the offscreen document closes (no event to take it at).

   **The last good image outlives the worker.** A kill, or a reap that skips its image, deletes nothing: the run's next
   worker restores the image taken before it. Names bound or changed since that image are lost, and the line says so by
   the time the image was taken and by its own words (Conditions 4). A new image replaces the old one only once it is
   written whole. Beside what already deletes an image (Conditions 14 to 16, the person's delete, a refused restore) and a
   failed write of the age mark, one more thing does: a restore that does not finish, where the worker dies or times out
   before its first cell is posted, so that a bad image cannot end every later worker. The offscreen document closing during
   a restore counts as a restore that did not finish. The record is `snapshot-refused`, reason `restore-unfinished`.
6. **Only with an idle loop.** Taken only between cells, and only when the event loop holds no pending task, the spend
   queue (`spend-queue.ts`) holds nothing, and no webloop callback is scheduled: a pending task never wakes after a
   restore, silently (README, section 5). Recommended: SKIP the image and record the reason (`pending-task`, Conditions 4),
   rather than cancel the tasks: cancelling changes the run's state without anyone asking.
7. **The restore.** In the run's next worker, after the same boot as the maker (the same core, the same seed, the same
   loads one per call, the same lockdown), and before any cell, cell-gate drain or wheel install of the run is posted.
   It is not "before any Python": the boot itself runs Python (`pinEnvironment`, the files mount's words,
   `PY_STARTUP_PREPARE`, the lockdown's Python half, in `getPyodide`, `src/python/python-worker.ts`), which is why the
   boot-captured addresses are in the binding. Order: MAC, cheap check, the load list, layout guard, then the files mount re-entered,
   the image's descriptors reserved, memory overwritten, the table and hiwire repairs. The load list comes before the layout
   guard because a layout exists only once the loads are made: the worker replays the recorded loads and compares its own
   list with the image's, and a list that differs only in order is refused, with `loads`. A library is the one entry that is
   checked and not loaded (Conditions 2). A release drops the run's install record, so an image of a run that had installed a
   wheel is refused after one, with `loads`. A restored worker's start-up
   imports from the library folders only, and holds no module loaded from outside them, or its next cell asks.
8. **Repairs, required.** A dead JS reference raises an ordinary exception (`JsException`), never a trap. The image's
   descriptors are reserved by dead streams, so a dead file object raises `EBADF` and never aliases a file opened later.
   The layout guard (2). A hiwire slot is rebound only by looking its recorded name up in a fixed table of the
   boot's captured hand-offs, the list the binding records (2). Where Pyodide's record holds a path, the path is a key into
   that table and nothing else: none is walked from `globalThis`, and no getter or function of the restoring realm runs.
   A name that is not in the table becomes a dead marker.
9. **Loading order, for EVERY run.** One `py.loadPackage` call for the whole start-up set installs the packages
   concurrently and gives a different layout each boot (README, section 6: 5 of 5 distinct). So `startPackages` loads
   one package per call, dependencies first (`loadOrder`, `loadInOrder`, python-env.ts), with `PYTHONHASHSEED` passed to
   `loadPyodide` (`pyodideLoadOptions`), whether or not an image will ever be taken, since the maker's layout is fixed at
   its boot. Both are needed: with either one missing, every Chrome boot had its own layout; with both, six boots under
   each of three random seeds had one layout per seed. The start is not slower for it: 4.0 s against 4.5 s (medians,
   README, section 7).
10. **The hash seed is random, never a constant.** Drawn from `crypto.getRandomValues` at each fresh boot, 1 to 2^32-1
    (0 turns CPython's hash randomisation off), and recorded in the image under the MAC; a restoring boot reuses the
    image's. That is per session in effect (one lineage of images per run). A seed known in advance lets anyone who can
    shape a cell's input (a page's table, a fetched file) precompute colliding keys and degrade every dict and set to
    quadratic time, which is what hash randomisation exists to prevent. Per boot and not per install, because a seed kept
    for an install would be shared by every session on it: what one session's output shows of its hash order would then
    serve against the next. The seed is taken out of `os.environ` before any cell runs (`pinEnvironment`); that is
    hygiene and not a boundary, since a cell can call `hash()` and print the order of a set.
11. **Privacy and secrets.** The image holds everything the cells read; it has the session's retention and is deleted
    with it.
    - Privacy mode needs no rule here (decided 2026-12-15; an image is taken whatever the switch says). Privacy mode
      gates a run's reach into a covered tab (`docs/spec/PRIVACY_MODE.md`, "The choke points"), so a covered tab's
      content does not enter Python while it is covered. What the heap holds came from before the cover, which is not
      tracked, or from elsewhere. Each way page-derived content reaches a cell, read from main:

      | Path into a cell | The gate for a covered tab |
      | --- | --- |
      | `python_exec`'s `tables:` from the page, and `ml.table` of a page table from a cell | `workerTableRead` (`src/sw/worker-tools.ts`) sends a page table to `ctx.media.table`; the read is `src/sw/worker-page-read.ts`, which calls `refuseIfCovered` then `delegateSend` (gate 1) |
      | `python_exec`'s image media (geometry, pixels) | `src/sw/worker-media.ts`: geometry through `delegateSend` (gate 1), pixels through `workerShot` (gates 2 and 3) |
      | `ml.table("current")` on a Sheet's tab, a relative path on the tab's site | `ctx.tabUrl()` is `tabUrlNow` (`src/sw/sw-run-host.ts`), which is `pageUrlShown` and reads a covered tab as no page (gate 6) |
      | a `@tool:` value dereferenced in a cell (`ml.dereference`, `ml.table` of a pointer) | a stored value; no page tool can make a new one from a covered tab (gates 1 to 4), so it predates the cover |
      | `ml.fetch` from a cell | plain only: `credentials`, `rendered` and `fresh` raise `Absent` (`src/sw/sw-ml-fetch.ts`), so it never carries the person's session; a relative URL resolves against no page (gate 6) |
      | a cell a page started (`ml.pythonExec`), with its hoisted tables | the router refuses every page-started type from a covered tab (gate 9) |
      | a file a page tool wrote under `/files` | none can: no page tool writes the tree (the dump into `agent/` is not built) |

      Not a covered tab's content, and outside this rule: in "This tab" mode the model may still fetch the same URL with
      the person's session through the `fetch_url` tool (`credentials` or `rendered`) or read a Sheet with their login,
      when approved, since only "All tabs" covers the person's session (PRIVACY_MODE.md, ruling 2; gate 8). Such a
      result can reach a cell as a `@tool:` value. A rule keyed on the run's own tab would not have stopped that either.
    - Registered secrets. By design Python holds none: everything the worker serves to code reaches it faked
      (SECRET_HANDLES.md, "What the worker serves to code is faked", ruling 133; `/files` bytes by rulings 100 and 101).
      The residue is what that section's "Known limits" state: a value no form matches (split across two cells or two
      answers, or a spelling not among its forms); a value held as a number, a decimal, a date or a boolean; an error's
      text (which reads `[REDACTED]`, so it carries no value); the live page; the page's own `window.ml` in a main-world
      exec. One more case: a value the person sent as is (the scrub of what the person sends spares it, SECRET_HANDLES.md,
      "What the model can see of a secret", ruling 39) reaches the model, which can write it into a cell.
    - What is already at rest. The session store keeps a tool result as the model saw it, after the scrub
      (SECRET_HANDLES.md, the first table: "what the run stores beside a result" reads `[REDACTED:<NAME>]`; "What is
      stored and exported stays what the model saw"). So a value a cell printed in a spelling no form matches is already
      in the session's history in that spelling; one a form matches is stored as its marker. The image is a new place
      only for values that stayed in memory unprinted, and for a split value a cell joined in memory.
    - No scan: a stated limit (decided 2026-12-19, Open point 8). An image can hold a registered value that stayed in
      the heap unprinted in a spelling a form matches, or that a cell joined in memory from parts, and nothing looks for
      it before the image is written. The image keeps the session's retention, stays on this device and is never in a
      backup or sent to a hub (below), so such a value goes no further than the session that already held it. A value
      held only as a number, or in a spelling no form matches, could not have been found by any scan. This spec once
      proposed scanning the uncompressed heap for every registered form, with no image on a hit, kept only if it cost
      under a quarter of the take's time. It is dropped for three reasons:
      - Slice 0's figure does not decide it either way. It timed a naive byte loop over 200 generated values at 25–56%
        of the gzip time (`notebooks/python-snapshot/data/chrome-compress.json`, field `scan`), not the product's
        matcher at a session's real form count.
      - The product's matcher, `secret-fake.ts`, cannot run over a whole heap as written. Its `byteString` widens
        non-ASCII bytes to UTF-16, so it briefly needs about four times the heap's size (read from the code, not measured), which undoes the
        chunked take.
      - The scan cannot run where the image is taken. The real forms are never in the realm a cell reaches: every fake
        is made outside the cell's interpreter (`src/python/table-fake.ts`: "an approved cell runs any Python"). A scan
        in the Python worker would put every registered secret there.

      Not built, and not planned: a scan on the receiving side (the offscreen document decompressing the image as it
      arrives, testing only whether any form occurs over windows widened by `fakeOverlap`, and committing the image
      only after a clean pass).
    - Never in a backup or the archive folder, never sent to a hub or another device (Conditions 1, the table's backup
      and hub rows). It is a rebuildable cache, and large.
12. **Memory.** Two limits, each with its own reason; past either, no image is taken and the one before it stays:

    | Limit | Figure | Fine reason |
    | --- | --- | --- |
    | the worker's memory, before compression | 1 GiB | `memory` |
    | the stored file | 256 MiB | `size` |

    WebAssembly memory grows and never shrinks, so the first is the run's high-water mark, not what its names hold now: a
    run that once held a large table stays over it until its worker is replaced. The dialect's cap on a cell's memory does
    not bound it: data that numpy and pandas allocate is not counted there, so cells that run without asking can take a
    worker past 1 GiB. The model is told the same in both cases: the loss line, and nothing of the reason.

    Measured 2027-01-02 on the shipped path (headless Chromium 151, an Apple silicon laptop with 24 GB, 3 repetitions;
    README, section 10). Up to 1 GiB, 27 of 27 states came back with equal values, easy and hard to compress. The first
    cell after a restore took 3.1 to 4.9 s, the boot included, and a fresh worker's 3.9 to 4.8 s: the person waits about
    as long as for an empty worker. The limit is set by the save, which nobody waits for: 35 s at 1 GiB and 59 s at
    1.6 GiB, where the worker is given 60 s. The memory is read in chunks into the compressor and written in chunks from
    it, so neither way makes a whole second copy of it. The renderer's peak during a restore of 1 GiB that compressed to
    195 MiB was 1.2 to 2.0 GiB above its size with no worker, the worker itself included.

    **A save past its 60 s** (`SNAPSHOT_TAKE_MS`) gives no image, reason `time`: the worker is ended, an answer that comes
    later is dropped, and the image before it stays. A slower machine than the one measured can meet this below 1 GiB.
    The model is told what any save not made gives.
13. **Compression.** gzip through `CompressionStream`, which the browser ships. Taking an image happens with nobody
    waiting, so a slow compressor costs CPU, not latency; the restore's decompression is what the person waits for, and
    Conditions 12 has its time. A wasm zstd would be a new dependency and is not used.
14. **Quota.** At most 256 MiB stored per image (the start-up set is 55 to 61
    MiB compressed) and 1 GiB for all images in the profile. Past the total, the oldest image by time taken is deleted
    first, logged, and the summary line says it was removed to free space. The image is never counted against the
    session's `filesQuotaMB`, which is the run's.
15. **Upgrade and staleness.** See "Compatibility, the sweep and the flag" below. An image from an older build is shown
    as not usable and swept, never attempted.
16. **Archive and invalidation delete.** Archiving deletes the image (where `deletePythonRun` is called for an archive
    today, `src/sw/sw-sessions.ts`), although the session's `agent/` files are kept on archive. Deleting the session
    deletes it (`forgetAgentFiles` extended). A refused restore deletes it.
17. **State registry.** The image and its record are run state: `defineState` id `python.snapshot`, scope `session`,
    realm `worker`, audience `human`, declared in `src/sw/sw-agent-files.ts` beside `session.files`, reading the record
    (size, time taken, usable or not), never the bytes. The MAC key: `defineState` id `python.snapshotKey`, scope `browser`, realm
    `offscreen`, audience `never`, beside the age mark.
    The seed, the outside mark and the bridge mark are fields of the record, not stores of their own (`docs/dev/state.md`:
    no fourth copy). The age mark is the one exception, because it changes after the image is written: `defineState` id
    `python.snapshotAge`, scope `session`, realm `offscreen`, audience `human`, beside its database. Its `lostOn` is
    empty: the registry's losses (`StateLoss`, `src/state-registry.ts`) have no value for a backup, and it survives each
    one they name. The backup inventory classifies the database that holds the MAC key and the age marks as `never`, so a
    restored backup carries neither: an image that came with it fails its MAC and is deleted. Only a mark that is missing
    alone, its key still there, gives the older wording.
18. **Red team before it ships.** The restore is a new way state enters the sandbox. A red-team session writes, failing
    first: a run cannot read, write, stat or list the image by any path (every row above); a tampered image (one flipped
    byte of `restricted.c`'s allow tables, a wrong layout, a truncation, an image copied from another session) is
    refused by the MAC before any write; the same images with the MAC key known are refused by the guard where the
    layout differs; no page-started type, tool, `ml.*` member or dialect form deletes, renames or moves a `system/` entry; an
    image of an outside-marked worker restores with the mark set; the model's line is identical whatever fine reason
    an image was skipped for (a pending task, its size, too little memory, the setting).
19. **Internals risk.** The route uses Pyodide internals that are not public API: `_api.serializeHiwireState`,
    `_module.__hiwire_set`, `LDSO`, `wasmTable`, `growMemory`, `FS.createStream` (README, "What a design would have to
    record and guarantee"). In the worker they must be captured before the lockdown strips them, as `_api.on_fatal`
    already is in `getPyodide`. Slice 0 must prove this in the real worker.

## Compatibility, the sweep and the flag

**1. The cheap check, with no boot** (`staleState`, `src/python/snapshot-build.ts`). The record's build row (Conditions 2)
compared with the installed extension's `python-build.json`, and its browser row with the browser running now, so the sweep
and the flag below cover a browser update as well.

**2. The sweep** (`src/sw/sw-python-sweep.ts`). Once per service-worker start, every image whose record fails the cheap check
is deleted. An update starts a new service worker, so `runtime.onInstalled` needs no pass of its own. Each deletion is one housekeeping record (`docs/spec/HOUSEKEEPING_LOG.md`: an
eviction or sweep the system made on its own is logged; `docs/dev/housekeeping.md`): subsystem `pyodide`, kind
`snapshot-sweep`, reason `build-changed`, `browser` or `unreadable` (a record that cannot be read), `key` the session hash,
`bytes` freed. Nothing is deleted without a record.
The other automatic deletions log the same way: kind `snapshot-evict` (reason `budget`), `snapshot-refused` (reason
`mac`, `build`, `browser`, `layout`, `loads`, `setting-off` or `restore-unfinished`), `snapshot-skip` (reason the fine reason the image was skipped for). A person's delete and a
session's delete or archive are asked for, so they are not logged, as `session.delete` is not.

The sweep compares the browser row only when it can read it, and never deletes on an absent value; the restore's own check,
in the offscreen document, still refuses one. The service worker can read it: measured 2027-01-01, `getHighEntropyValues`
gave the `Chromium` version, the architecture and the platform in 5 of 5 fresh profiles (headless Chromium 151.0.7922.34,
arm64 Mac, one machine).

The sweep of files no session holds (`startFilesSweep`, `src/sw/sw-agent-files.ts`) removes an image too.
`forgetSessionSized` takes the image in its one transaction, and the sweep's candidates are the sessions with a file node OR
a `system` row. Its one `files` / `swept` record is the record for that path: its `bytes` count the image's, which it also
names in a field of their own, and no `snapshot-*` record is written beside it.

**3. The flag.** A sweep can lag: a profile with many sessions, a worker that has not started since the update. So the
files row and the summary line run the same cheap check when they are drawn, and show "no longer usable with this
version, will be removed" (the words above) for a failing image. A passing cheap check shows the image as saved, and
nothing more: only a real restore makes the model's "restored" true (Conditions 4).

**The upgrade row.** A fixture of an image record written by an older build (another `BUILD_ID`, another lock),
met by the new code: the files row and the summary line show it as no longer usable; the sweep deletes it with one
housekeeping record; and no restore is attempted, even if the session runs Python before the sweep. A second fixture is a
record with no browser row: refused with `browser`, never read as a match. A third is a record with no build row, as an
older build would have written it: refused with `build`. They are made by hand, since slice 1 writes no image.

## Test rows for slice 2

Beside the rows named in Conditions 1 and 18 and in the slices table. Each is a row of its own.

- **The browser row.** An image under one version met by another is refused before a byte is written, deleted, reason
  `browser`; the same for the operating system and for the architecture. A value absent at the take gives no image; absent
  at the restore, a refusal. In a `fullVersionList` of several brands the `Chromium` entry is the one compared.
- **The last good image.** An image holds `x`; the next worker binds `y`, changes `x` and dies: the worker after it has
  the old `x`, no `y`, and the line gives the image's time. The same when that worker's reap skips its image for a
  pending task. A second image cut off while being written: the first restores. A worker that dies during the restore: the
  image is deleted and the worker after it starts fresh.
- **The age mark.** Missing, unreadable and an unknown value, a row each: the older wording, never the clean one. Its
  write fails: no image is left and the cell runs. A browser restart between an image and its restore, with cells after
  the image: the unknown-count line. A mark that names another image: the older wording. A second image cut off while
  being written: the first restores with the older wording.
- **Resumed from the archive.** A namespace held when the session is archived: the first cell after a resume onto a tab
  opens with the archived line, its time the archiving's, and the second cell does not; with no tab, the note carries it and
  the cell does not. The upgrade: a fixture of an archived session as the old build stored it, its history holding a
  Python call and no record, opens its first cell on a tab with the line that has no reason, once; the same fixture with no
  Python call opens with nothing.
- **The sweep.** After a browser change it deletes the image and writes a record with reason `browser`; the record with
  no browser row is swept the same way.
- **The person's line.** An image not taken because the browser gave no version, system or architecture reads `this
  browser did not give its version or system`, and the model's line is the one every `not-saved` gives.
- **The MAC key.** `exportKey` rejects, in every format. A stored key that is extractable, and one with another usage or
  another algorithm, a row each: every image fails and is deleted, and the next image is under a new key. The database
  lost: every image is deleted, with no older wording. The mark lost alone: the image restores with the older wording.
  A restored backup: its images are deleted. No message to a Python worker carries the key: a row over every kind in
  `WORKER_POSTS` (`src/python/py-mark.ts`). The key is made and used in the offscreen document only.
- **The outside mark.** Missing, and any value but the two written ones: refused. Changed with the MAC not redone:
  refused. A marked worker restored, saved and restored again is still marked.
- **The lines.** Clean; older with n = 1 ("before your last cell", never "last 1 cells"), with n = 3 and with no count.
  Each is on the first cell after the restore and not on the second.
- **The load list.** No image is taken of a full worker. A worker whose record carries the mark of an unknown outcome takes
  none.
- **A library's names.** A row each, the image made with a library and the store then changed: the library removed; the
  same source with fewer names; the same source with more; the same module at another pin: each refused, reason `loads`,
  and the image deleted. Another library approved since: restores. A second load at the same pin with other names, fewer
  and more, leaves the entry as it was, and the restore against the changed store is refused. A cell that falsifies the
  interpreter's answer changes no name in the entry. The same library under another build: refused, reason `build`.
- **Our own code.** An image whose `python-worker.js` hash differs is not restored; neither is one with the field missing.
- **The limits.** An image stored under a lower memory limit still restores. Memory over the limit: none taken, reason
  `memory`. A file over its limit: none taken, reason `size`. In both, the image before it stays.
  A save past its time: the same, reason `time`, and an answer after it is not written.
- **The function table.** One `ctypes` callback: none taken, reason `layout`, and the worker goes on. After the boot no
  freed slot is left to give out, and a boot slot written later: none taken.
- **The probe.** After a loss, and after a restore, the service worker's empty cell takes no line; the next cell has it.
- **The lifetimes list.** Setting on, off, and on with 0 idle minutes; the figure follows `pythonIdleMinutes`;
  `LIFETIMES_RE` matches every form and a prompt stored by an older build; no run of two spaces in any form.

## When it goes on

Items 1 to 3 are counts from a run on the build that is to ship, in Chrome. All four are written in the pull request of slice 2b.

1. **Red team.** Every row of Conditions 18 exists as a test and passes: 0 failing, 0 skipped, 0 marked `todo`.
2. **Recorded sessions.** At least 100 recorded sessions of two or more cells, with every recorded task that can be
   replayed among them and at most 5 sessions of one task, the three bench tasks that hold most of the recordings
   included; at least 30 use pandas or numpy; at least one restore in each and 300 in all.
   - They are recorded cells replayed, most of them from benchmark tasks; a live model's cells are not measured.
   - In each restored worker, every variable that can be written as text equals its text from before the save,
     `gc.collect()` completes, and one further cell of the session gives the result it gives without a restore.
   - Failures are reported per task, per session and per restore, and the tasks are listed by name with their session counts.
   - Wrong values: 0.
   - Interpreter deaths: 0.
   - Refused restores: at most 3 of 300, each with a reason this spec lists. A reason it does not list is a failure.
   - The recordings hold 58 distinct tasks (counted 2026-12-26). If all 58 can be replayed, 0 failures bound the rate per
     task near 5% at 95%; the sessions of one task, and the restores of one session, are not independent. If fewer
     replay, the pull request states that number and its bound.
3. **Upgrade.** 20 images written by the build the previous release shipped, not by one made for the test, each met by
   the new build: 20 refused before a byte of memory is written, 20 deleted, 20 times the model is told its names are lost, 0 restored.
4. **The person's control.** The person can see that a session's state is kept and can delete it, by any control that does
   both, with a test row. This does not wait for the whole of slice 3.

A failure in items 1 to 3 resets that item's count after the repair.

## Slices

| Slice | What | Ships behaviour? |
| --- | --- | --- |
| 0 | MEASUREMENT in the real extension worker in Chrome: the restore works under the real lockdown and files mount; the internals captured before the strip; the boot-captured addresses stable; timings; `CompressionStream` gzip against a wasm zstd, both ways; the peak memory of a whole copy against a chunked one; the secret scan's cost. Added to `notebooks/python-snapshot/README.md` | no |
| 1 | Loading order and hash seed made deterministic for every run, no image yet, with its cost in Chrome measured; every load made during the run (`PY_LAZY_LOADS`, `installWheels`, tier 3) recorded in order, the record the binding's load list (Conditions 2) reads. Test row: a lazy load, an installed wheel and a tier 3 library made mid-run appear in the record in load order, one entry per call | yes (every run's boot) |
| 2 | Take and restore, the MAC, the guard and the repairs, behind a setting that is off until slice 2b (in the DevTools Settings panel, AGENTS.md's rule for a new flag); the reserved `system` store and the person-only channel rule; delete on archive, on session delete and on invalidation; the sweep and its records; the facts of the truth line; the marks; the load-list check at restore. Test row (the pytz case, Conditions 4): an image whose run loaded a pure-Python package after boot, met by a boot that does not replay that load, is refused before a byte of memory is written, with fine reason `loads`; the image is deleted and the run cold-starts with the loss told, never restored and then found broken | yes, behind the setting |
| 2b | The setting's default becomes on, and `python_exec`'s `keep` argument is removed; a call that still passes it gets one sentence. A change of its own, whose body carries the counts of "When it goes on" | yes |
| 3 | The files panel's `system/` row and label, the summary line, the flag, the storage overview's file-tree line. The delete's part of it ("When it goes on", item 4) may land earlier, with slice 2b | yes |
| 4 | Optional fork change (README, "What a fork change would buy"): the built-in restore grows the memory to the image's size; `serializeHiwireState` takes the loaded-packages record, primitives and unknown objects as dead markers; the dynamic linker loads each library at the image's recorded bases, removing the seed pin and the sequential loads. Any fork commit or pin bump comes to the coordinator as a plan first | yes |

## How this relates to other specs

- `docs/spec/MEMORY_LIMITS.md` owns the worker's two memories and their limits. Conditions 12 adds the two limits of an
  image; its "The byte cap and arrays" is why a cell's own cap does not bound one.
- `docs/spec/SESSION_HISTORY_STORE.md` plans `/history/` as a second VOLUME of the same reader (§6b); `system/` is a
  folder of the `files` volume, so a reader front end added there inherits the person-only rule.
- `docs/spec/ASYNC_CALLS.md`, "Stop, hold and archive" (PROPOSED): a hold holds delivery, not work, so a held session's
  running task keeps its worker busy and no reap, hence no image, happens until it is idle; a held session that is
  idle is reaped and imaged like any other. Archive there ends the tasks; here it also deletes the image.
- `docs/spec/FILE_ATTACHMENTS.md` owns the file tree, its layout and its panel; this spec adds a third top-level
  folder that only the person's listing names. The person's delete is `files.delete` of FILE_MANAGE.md, built for
  `agent/` and attached files; this spec states what it needs to reach `system/python-state`.
- `docs/spec/SESSION_SUMMARY.md` lists "Python kernel loaded" as needed; the summary line here is that row's saved
  half.
- `docs/spec/REPL_STATE_SLOT.md` (open question) is about the model knowing which names exist; a restore makes the
  last listing true again and changes nothing there.

## Open points

1. The folder's and the file's names (`system/`, `python-state`), and the panel's label for the folder.
2. Closed 2026-12-26: the files panel's delete is built; it needs `system/python-state` as a third place ("Deleting it").
3. Closed 2027-01-01: the MAC key is a non-extractable key in the age mark's database ("Where the key lives").
4. Whether the live-turn reap (`REAP_LIVE_MS`) takes an image too (recommended yes), and whether a release keeps an
   image already taken (recommended yes: a release frees memory, which the image does not hold).
5. Pending tasks: skip (recommended) or cancel.
6. Closed 2027-01-02: gzip through `CompressionStream` (Conditions 13).
7. Closed 2027-01-02: 256 MiB stored and 1 GiB of memory per image, 1 GiB stored per profile, the oldest removed first
   (Conditions 12 and 14).
8. Decided 2026-12-19: no secret scan. What an image may hold is a stated limit (Conditions 11, "No scan").
9. Settled in slice 1: `PYTHONHASHSEED` is removed from `os.environ` after the boot (Conditions 10).
10. Closed 2027-01-02: `python-build.json`, a hash of every file the sandbox starts from (Conditions 2, "The build row").
11. The storage overview's file-tree line, which this feature needs but which belongs to the tree: who builds it.
12. Whether the summary line reads `files.list` of `system/` (recommended, one source) or a field on the session's index
    row, which would reach a hub client without a listing.
13. Images are taken only by a reap. A browser closed before `pythonIdleMinutes` passes, or a setting of 0 (never
    reap), takes none: accepted, or a second trigger.
14. Everything slice 0 measures: the internals under the lockdown, the boot-captured addresses, timings, peak memory.
15. Whether the browser row (Conditions 2) can be loosened to the layout guard alone. The measurement: the same image
    restored under two Chromium versions, stated with the number of restores, both versions and the date. The version was
    read in one browser only (2026-12-31: headless Chromium 151, arm64 Mac); other browsers and systems are not checked.
16. Closed 2027-01-01: only an installed wheel's libraries are loaded on first import, a replay does not put them at the
    same addresses, and no image is taken then (Conditions 2, "A compiled wheel").
17. For slice 2b: when a save is not made and an older image is there, the reap's transcript line says the names are gone,
    and the older image may still bring some back. The line must then say which.

## Not in scope

- Per-cell deltas (README, section 3).
- A restore on another device or in another engine; the image never leaves this profile.
- The JS sandbox's state (`docs/spec/JS_SANDBOX.md`).
- Page-hosted runs, a page's `ml.pythonExec` and any stateless call: they keep no namespace.
- Live loops: pending asyncio tasks, timers, a detached cell.
- A run a page started: no image is taken or restored for it.
- A central "clean up storage" page. It is a later, general view over the file tree; this feature only has to be
  visible to it, which the `system/` folder in the tree makes true.
