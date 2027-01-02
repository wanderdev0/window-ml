# One executor: a script in a home context, dispatch to the page, one store

**Status: direction approved (2026-12-24, on Shane's words of that day; written by the coordinator). Built: stage 1
(`ml.tasks`) and stage 2 (`ml.vars`, section 4).**
Each stage below is its own plan to the coordinator and its own red-team pass before any code. Stage 3's plan is
written ("Stage 3 plan", below) and not built. Section 9 is a proposal whose costs are not settled. What is still
open is listed at the end.

## The direction

Shane's analogy is Android's, where a function is scheduled onto the main render thread or a background one, and
different things are available or allowed on each. "Not actual parallelism."

So the primitive is **dispatch**, not concurrency. A run has one script, running in one home context. The script
hands a function to another named context, waits, and gets the return value back:

    const key = await ml.page(() => window.app.cartKey)          // page context: page globals, no `ml`
    const out = await ml.sh(["grep", key, "log.txt"])            // home context: the whole `ml`

Information moves as **arguments in and a return value out**, through the one script that is in the middle. That
is what makes passing values between contexts stop being pairwise: every context talks to the home context only.

| Context | Has | Does not have |
| --- | --- | --- |
| home, a run with a tab (the isolated world) | the whole `ml`, the DOM | the page's JavaScript variables |
| home, a run with no tab (QuickJS, [`JS_SANDBOX.md`](JS_SANDBOX.md)) | the whole `ml` | a DOM, a page; `ml.page` is refused there with a sentence saying the run has no page |
| page (main world) | page globals, the DOM | `ml`, anything of ours; its result is untrusted data |
| `ml.sh` process | the machine, as its policy allows | everything else; argv, files, stdout |

Where the analogy stops, on purpose: Android posts a closure that shares the heap. Ours cannot. A dispatched
function is sent as source, cannot close over the script's variables, and arguments and results cross **by copy**
(a DOM element by identity between the two worlds of one document).

**Python is not a dispatch target.** Shane: "I would drop trying to glue python into JS for now as I am not
satisfied with what that is like right now, and just focus on sharing the `ml.` namespace across both to provide
most of the same functions." And, for the read-only dialect: "Checking arbitrary python strings in javascript from a
random string is also just... an issue". So there is no `ml.py(...)` from JS and no `ml.js(...)` from Python. JS and
Python are two peer languages, each a tool call of its own, each judged by its own dialect on its own source, each
with the same `ml` members. Data passes between them through the store (section 4), not through code text.

**The store is in.** Shane: "I do like your optional store though because data passing between python and JS is so
awkward right now." and "I think it's better than state." Section 4 is the one way a value goes from a JS script to
a Python cell or to a later script, and in a run the worker drives it replaces `ml.state`. Within one JS script, values still cross to the page
and back as arguments and returns. Starting work without waiting (section 5) is the existing async design and is
orthogonal: a dispatch that is not awaited is a task with a handle, nothing new.

## What exists today (read at f3b57f67)

| Context | State it keeps | Reads values from elsewhere by |
| --- | --- | --- |
| `exec`, page main world (the default) | `ml.state`, a page-heap object | pointer reads pasted in as literals |
| `exec`, isolated world | its own `state` | pointer reads over a channel |
| read-only interpreter (worker, or page) | none | pointers (worker realm only) |
| `python_exec` | one namespace per run | `ml.dereference` over the wire: up to `WIRE_VALUE_CAP` (1 MiB of JSON characters), a pointer past that |
| QuickJS (runs with no tab) | none, fresh per cell | the same wire as Python |
| `ml.sh` process | files | argv, files, stdout as a pointer |

Facts the design answers:

1. **No context has both page globals and a privileged member.** A script naming `ml.sh`, `ml.fs`, `ml.current` or a
   pointer is forced into the isolated world, where the page's own variables are undefined. Reading a page global
   and then using it with `ml.sh` takes two execs, with the model carrying the value.
2. **Three `state`s that do not meet**: the page's, the isolated world's, Python's namespace.
3. **Values cross as text through the model's hands** (a pointer, clipped, re-read with an await that costs a card
   in Python), or through `/files/agent`.
4. **Two doors for nested asks** (the wire for Python and QuickJS, the channel for isolated exec), and none for the
   page world, which is checked by per-call grants instead.
5. **Only the model starts a task.** A script reads, awaits and cancels one by its id (`ml.tasks`); it cannot start one.

`SHELL.md` already says "one executor, many places" and "one namespace, values that stay home", with a worker-held
map from name to handle. No code holds that map. This spec is that map, plus the dispatch model around it.

## The model

### 1. A run

Unchanged. The run owns the store, the task table, the grants and the Stop.

### 2. The script runs in a place we own

The model's `exec` script runs in a context the page cannot rewrite: the isolated world when the run has a tab,
QuickJS when it has none. That is the home context. It has the whole `ml` and, with a tab, the DOM (shared with the
page), and not the page's JavaScript variables. This is "one executor that cannot be hijacked".

A browser with no isolated world keeps the routing it has today (`src/sw/exec-routing.ts`; `docs/dev/site-access.md`,
the `world` rules) at every stage, stage 5 included: what falls back to the main world there still does, and what
is refused there still is. The one addition is that a script naming `ml.vars` or `ml.page` is refused there with
the reason. The fallback is not removed when `world: "page"` goes.

### 3. Page code is something the script calls, not the place it lives

    const v = await ml.page((sel, key) => window.app.store[key], "#root", "cart")

- The function is sent as source and runs in the page's main world. It sees page globals and nothing of the run's:
  no `ml` of ours, no kept name, no variable of the script. On an approved page the page's own `window.ml` is there,
  as it is for the page's own scripts, and a call to it is a call by the page.
- Arguments and the result cross **by copy**, as data. Functions, proxies, promises and DOM elements do not cross in
  the first version. A DOM element **by identity**, since both worlds share the document, is a later step with its
  own mechanism and red-team pass (the plan, "Not in this stage").
- The result is **untrusted data**, like anything read from a page. It is never a pointer, a grant or code.
- It is a promise of the script that called it. Cancelling the script gives up the wait; what the page already
  started cannot be taken back (partial on a page, as ruled 2026-12-23). It gets a handle and a row of its own when
  calls in general get the "do not wait" form (section 5).
- **Where it is refused.** On a page whose origin is not approved, as `world: "page"` is today: nothing of ours runs
  in that page's main world. In a run with no tab. In page code itself (no `ml` of ours there).
- **Its arguments are disclosed to the page.** The page can read whatever is passed, so `ml.page` is the one place
  where a value from a privileged read (`ml.sh`, `ml.fs`, `ml.current`, a pointer, `ml.vars`, `ml.fetch`) can reach
  the main world from the same script. Today that is impossible: a script naming one of those is kept out of the
  page world. So the reach DOES grow. The rule, decided by Shane on 2026-12-25 (the looser of the choices put):
  - `ml.page` is judged with its script, as an `exec` in the page's world is today. There is no record of what the
    run has read and no card per call. The worker cannot see a value the model wrote into the script's text, and
    in a session with an uploaded document any such record is set from the first step, so it would be a constant.
    What is controlled is the destination: the page must be approved.
  - The card of a script that names `ml.page` says in words that the page receives the arguments.
  - Each call's function source and arguments, as sent, are recorded on the step and shown in the raw view and in
    both exports. The record is bounded, as every step record is: a call is kept whole up to a size, and past it
    the record keeps the head, the full length and a SHA-256 of what was sent, so what the page got can still be
    checked against a copy. The figures are in the plan below.
  - A saved allow that covers the script covers its `ml.page` calls (Shane: "If somebody wants to allow the thing
    to do unsafe things they should be able to let it do unsafe things by policy.").
  - A pointer or a handle never crosses as an argument; only copied data does. A registered secret is faked to code
    as today, so its real value is never there to pass.
- Stage 3 lands with its red-team rows (the plan's list).

This removes fact 1. One script reads a page global and calls `ml.sh` with it.

### 4. The store: one namespace per session, held by the worker, the same member in JS and Python

How a value gets from JS to Python and back, and from one script to a later one.

Narrowed by [`SPECIAL_OBJECTS.md`](SPECIAL_OBJECTS.md), section 6: keeping a value for a later cell is what top-level
names do (section 9 below), and `ml.vars` is for crossing between the two executors.

    await ml.vars.set("rows", rows)             // JS
    const rows = await ml.vars.get("rows")

    ml.vars.set("rows", rows)                   # Python: the plain call, as every Python member
    rows = ml.vars.get("rows")                  # ([`ML_WIRE.md`](ML_WIRE.md), "Step 1"); no `await`

- A map from name to value, one per session, so a later turn sees the names. Readable and writable from the home
  context, Python cells and QuickJS. Never from page code (pass what it needs as arguments) and not from an `ml.sh`
  process (argv and files stay its interface).
- **Beside notebooks.** Polyglot Notebooks in VS Code pass a variable from one kernel to another on request, naming the
  kernel it comes from (`#!set --name x --value @csharp:x`); its .NET kernels share an object by reference. IPython's
  `%store` keeps a pickled copy of a variable past the kernel. Ours is always a copy, by a name that
  belongs to no kernel, kept with the session.
- The members are `get`, `set`, `keys` and `delete`. A delete of a name that is not set is not an error.
- `set` stores a **copy**; `get` returns a copy. No live sharing: last write wins on a name, and each `set` is
  atomic. There are no locks. Nothing stronger (compare-and-set, wait-for-name, a queue) until a use asks for it;
  awaiting a handle already covers "wait until the other task has produced it".
- A value is JSON, bytes or a table. A pointer is kept as its text. A DOM element cannot be stored; it does not outlive
  its document. Nothing is converted quietly: a value `set` cannot keep exactly is refused with the reason.
- **The limits** are constants. One JSON value: 8 MiB as text and 64 levels. One bytes value: 768 KiB. One name: 128
  characters. One session: 256 names and 64 MiB, which is the only size limit a table has, together with the value
  store's quota. A call over a limit changes nothing.
- **Tables.** Python sets a `pandas.DataFrame`, and only that exact class. `get` answers a DataFrame in Python. In JS it
  answers a table with its row count and its first 200 rows; whole columns are read on request, at most 5,000,000 cells
  a read, a read past that being refused. QuickJS has no reader for a table and is told so. **Not built: `ml.vars.set`
  of a JavaScript table.** A script holds a reader, some rows and a key to stored bytes, so the host would have to check
  that the key is that script's, apply the reader's narrowing and encode the whole table, and a page table's column
  types would have to be inferred. Until then `set` refuses one, saying that `await t.records()` is kept as a list of
  rows, which Python reads as a list and not as a DataFrame.
- **A table is stored before the session's total is checked.** One table is refused past 64 MiB before it is stored, and
  a cell stores one at a time, so a refused set overshoots by at most 64 MiB until its bytes are deleted. The name is
  written only after the check. If the delete fails the name stays unset, and the bytes count against the value store's
  quota, not against the session's 64 MiB, until the sweep takes them once they are an hour old.
- **`pipe`** is an option of `get`, over text and JSON; the lines that match are what crosses. It is a way to read less,
  never the only way to read: a value `set` accepted is answered whole by `get`, in both languages. What a pipe leaves
  is at most 8,388,608 characters. On bytes and on a table it is refused, naming what to use. There is no
  `ml.table(<name>)`: `get` of a table is that read.
- **It ends with the session, not with a turn.** It survives worker eviction, a browser restart, a run's end, Stop, a
  closed tab and an update of the extension. It is deleted with its session, before the deletion answers; when the
  session is archived; and before a new run starts under the same id (one with no history
  under an id an earlier session used, never the session's next turn). Names no session holds are swept hourly. After a
  restore from the archive, a read of a name that is not set says the store did not come back with the session. A `get`
  of a name whose value the quota evicted answers an error that names it and says so, never `undefined` or `None`.
- In a run the worker drives it replaces the page's and the isolated world's `state` objects and the "by copy from
  `ml.state`" bridge `PYTHON_DIALECT.md` describes. Python's namespace stays what it is, live objects in the
  kernel; the store is what crosses out of it. `ml.state` on a page stays for page-hosted runs. The upgrade row: a
  run started on the old build keeps working.
- `ml.vars.keys()` lists the store's names. It is not `names()` of `ML_WIRE.md` (ruling 99, not built), which lists
  the Python namespace; that member stays as specified there.
- **In the read-only dialects** all four members are free. `set` and `delete` wait in a buffer the script's own reads
  see first. The buffer is kept once, whole, when the script or cell has ended for good, by an error of its own
  included. It is dropped when the script goes to the person, is stopped, or its sandbox gives no result. If the worker
  restarts under a running cell the buffer is lost, and the cell's next `ml.vars` call, or its result, names what was
  not kept.
- **Privacy mode.** An exec that was covered at any moment stores no variable after it.
- **Secrets.** What `get` and `keys` answer is faked as every value served to code is. A name's identity is the form
  shown to code: a name registered as a secret after the `set` is still reachable by the form `keys()` gives; and the
  escaped name in the refused-name sentence is shown as the escape, never the raw character. A script that passes a
  value it already holds can learn whether that value is registered, the limit [`SECRET_HANDLES.md`](SECRET_HANDLES.md)
  states ("What the worker serves to code is faked (ruling 133)").
- A name with a control, direction or invisible character, a line separator or a lone surrogate is refused at `set`.
  Names are exact strings, never folded or trimmed.
- A pointer (`@tool:`) stays what the MODEL cites. A name in the store is what CODE reads. One is not the other,
  and a tool output is not put in the store by itself.

This removes facts 2 and 3.

### 5. Tasks: one handle, one table

| What | How |
| --- | --- |
| start without waiting | any call with the explicit "do not wait" form; returns a handle |
| wait for a result | `ml.tasks.wait(h)`: named `wait` in both languages because `await` is a reserved word in Python |
| cancel | `ml.tasks.cancel(h)`: total where we own the runtime, partial on a page |
| one at a time | a resource (`tab`, `kernel`) is held by one task; the cell queue is its wait list |
| bound to the turn | exec and fetch tasks |
| bound to its cell | an ordinary `ml.sh` process: a cancel of the cell ends it; what a Stop of the turn and a turn that ends normally do to it is the plan's to state (`ASYNC_CALLS.md` "(b)", item 3) |
| bound to the run | an `ml.sh` process started explicitly as background; what an approved Python or no-tab JavaScript cell left running |
| parent and children | cancelling a cell cancels what it started, an ordinary `ml.sh` process included; one started explicitly as background belongs to the run |
| a wait that cannot end | refused at the call: self-await, a cycle, awaiting the cell queued behind you |

The parent and child rows are `ASYNC_CALLS.md` "(b)", items 2 and 3. The `ml.tasks` member names are the
coordinator's working names for item 2's call handles; the stage 1 plan records them in `ASYNC_CALLS.md`. What this
spec adds is that `ml.page` becomes one more kind of task with the same handle, once calls have the "do not wait" form. A subscription (`ml.subscribe`) is one more way to START one, on an event. Starting a cell in
the other language from code is dropped (see "The direction").

### 6. One door for asks

Every call a script makes to `ml` is one wire message judged in one place (`judgeCall`, then a card on the running
step). The isolated-world channel and the Python wire become the same door. Page code has no `ml`, so the per-call
grant path for the page world is needed only by page-hosted runs.

### 7. Stop

Unchanged in meaning: Stop ends the turn, its turn-bound tasks, and anything waiting. Run-bound tasks continue and
are stopped from the task list. A cancel of a parent reaches its children.

### 8. A task lives inside window.ml; a job that must outlive it does not

Every task, a cell that never returns included, lives in the browser: it ends when its runtime is reaped, the
browser closes or the worker's owner goes. A cell is the wrong place for work meant to run for days.

- A long job is started from `ml.sh`. Cancelling a cell ends an ordinary process it started. One started explicitly as background
  belongs to the run, has its own Tasks row, and its card says it outlives the cell (`ASYNC_CALLS.md` "(b)", item 3). It may be asked for with no time limit: explicitly on the call, on a card that says so, or under a saved policy the person accepted that
  grants it (Shane: "I think users should be able to approve a policy that does this if they want it."). Deleting
  the session stops it. After the browser closes it keeps running only if the Tasks tab can find it again;
  otherwise it is stopped, so nothing runs that the person cannot see or stop.
- Today the host kills every running call when the browser exits, and `nohup`, `setsid` and `&` do not escape it, by
  design. "Keeps running after the browser closes" therefore needs the host's orphan path sent by the extension and
  a reader in the Tasks tab. Host repo work, its own plan.
- A job handed to the machine's own service manager (launchd, systemd, a detached container) from a short `ml.sh`
  call is outside the owner table: window.ml neither lists nor stops it. That is by the person's approval of that
  command. Where a program manifest can recognise such a command, the card says in words that the job will not be
  listed or stopped here. There is no always-a-card rule for it: a saved allow may cover such a call (Shane: "If
  somebody wants to allow the thing to do unsafe things they should be able to let it do unsafe things by
  policy."). Untested in both the sandboxed and unsandboxed host.

Open: archiving a session, a host restart, how much output is kept, whether it counts toward the 32 processes.

### 9. JavaScript names that last across cells

A cell's top-level names stay for the run's later cells, as a Python cell's do, with no syntax to learn. `delete rows` drops one, as `del rows` does.
This holds for a run the worker drives. A run a page built (`ml.agent`) keeps no names while the page drives it, and has `state`.

**What is kept.** Every `const`, `let`, `var`, function and class declared at the top level of a script, and a `var` inside a top-level block. A `const` or `let` inside a block is the block's own, as the language says, and is the way to hold something without keeping it. Declaring a kept name again is allowed and replaces it. `x = 5` with no declaration is not a kept name. A read-only script differs in one thing: a `var` inside a top-level block of it is not kept.
Never kept, local to the cell instead: the names the wrapper binds (`ml`, `state`, `console`), the page's roots (`window`, `document`, `globalThis`, `self`, `location`, `navigator`) and the language's built-ins (`Object`, `Array`, `Promise`, …), so that no earlier script decides what a later one means by them.

**Where names live.** In the home context (section 2), one scope per run. Two runs in a tab never see each other's.

| Where a script runs | Its own names | A name from elsewhere |
| --- | --- | --- |
| Home world | live: values, functions, DOM nodes | a read-only script's: data, by copy |
| Read-only interpreter | data, by copy | a home name: data, by copy; a function, a node, a promise, a class instance or an accessor is out of reach and the script asks |
| The page's world | none | none |
| QuickJS (a run with no tab) | none | none (N3) |

A DOM node a read-only script finds is not kept in this version: its interpreter runs in the page's heap, and the node would be found there again. It is once such scripts run in the home world (stage 5's plan).

**Which scripts run in the home world today** (`src/sw/exec-routing.ts`): on a page not approved for `window.ml`, all; on an approved page, those that name `ml.current`, `ml.settings`, `ml.sh`, `ml.tasks`, `ml.fs`, `ml.vars`, `ml.view` or a pointer, those called with `world: "isolated"`, and all when the default world is set to isolated. This section adds: those that use or delete a kept name. Every other approved script on an approved page runs in the page's world and keeps none of its names. Stage 5 ends that.

A script that uses a kept name and passes `world: "page"` is refused before it runs. So is one where no isolated world is available. The cost: a script moved to the home world for a kept name no longer sees the page's own JavaScript globals. A ReferenceError there carries a hint that says so.

**How.** The model's source runs word for word, so the card and the raw view show what runs. Our wrapper adds a table of accessors to the script's own top-level names, found by parsing it. The table stands before the source, so the wrapper repeats a leading `"use strict"` in front of it: a script with the directive stays strict, and one without it is not made strict. Only a script that uses or deletes a kept name runs inside `with (scope)`; `scope` has no prototype. It is kept in the home world behind a key only the worker holds, so a script reads a kept name by naming it, which the parse sees, and not by looking through `globalThis`, `eval` or `Function`. The limit of that: an approved script written to defeat it, by replacing the language's built-ins before a later script runs, can reach names without naming them. What it reaches is this run's own kept names, nothing of another run or another origin. The step's list does not show a name reached that way, and the script is routed and judged as one that uses no kept name. An earlier function and a later script therefore share one variable. When the script ends, a name it never reached is dropped. Names appear to other scripts when their script ends; of two that end with the same name, the later one holds it. A script in the page's world that declares a kept name is told the kept one did not change. A script that throws, or is stopped, keeps what it had set. A detached one keeps its names when it ends. A read-only script keeps what it left when it was answered, with a value or with its own error; one that was refused, handed to the person or stopped leaves nothing.

**One name, one holder.** An approved script that uses a read-only script's name is given it as a variable of the home scope, and the name is a home name from then on. A read-only script that declares or deletes a home name takes it over: the scope's old variable is dropped before the next home script runs. A read-only script that declares a kept name as something it cannot keep (an element, data over the bound) still ends the old one, so no later script reads the old value under it. A declaration in the page's world changes no kept name.

**The record.** The worker holds, per run: the name, its kind, the step that last wrote it, the document and the mechanism (user scripts or debugger) of the world it lives in, and for a read-only script's name where its copy may be read. The record holds no value. Beside it are the copies read-only scripts read. Both are in session storage, declared with `defineState`, and outlive the worker.

**The copies.**
- A home script's copies are made while its own result is taken, never later by a read-only script. They are built from own data properties of plain objects and arrays, and from typed arrays, Map, Set and Date. No getter is called. A Proxy has no copy, so a read-only script that reads such a name is put to the person.
- They pass the scrub a result passes. A registered secret is already faked to code.
- A read-only script cannot change a home name's data in place: that asks. It may declare the name again.
- A copy made in the page's heap is page data, untrusted like text read from the DOM.
- **A home name never enters the page's world**, a copy included. The interpreter runs in the page's heap when a script needs the page, so a read-only script that uses a home name and needs the page asks instead. So does one that uses a name computed from a home name, or by a script that names `ml`.
- **A page's data enters no other site's page.** A name a read-only script made on a page may be read in the worker, and by a read-only script in pages of that origin (of that document, for a page without one). A name computed from two origins' data is read by a read-only script in the worker only. An approved exec in an isolated world may read such a name on another site: the step records it and the step that wrote it, and the page's own scripts cannot see it.
- A run whose tab is covered by privacy mode: the record and the copies are read only through `runCovered` (`src/sw/run-covered.ts`), which judges the tab and the run's recorded pages and fails closed (`PRIVACY_MODE.md`).
- Bounds, provisional: 256 names a run; 256 KiB a copy, 1 MiB a run, 4 MiB in all. Past a size bound a home name stays live and has no copy. A read-only script's name over the bound is not kept, and its result says so. Past 256 names a new one is not kept, and the result says so.

**A name carries no permission.** `ml.fetch(url)` with a kept `url` is judged when it is called and is never remembered as a literal. That is a read-only script's call, and it reads only what the run has already fetched; any other address asks. The home world has no `ml.fetch` in this version, and a script that calls it there, an approved one included, is told to use `fetch_url`. A script that uses a kept name is never remembered by its text, and an allow saved earlier for the same text does not cover it: the name's value can change while the text stays. A saved rule by tool or site applies as before. The approval card shows the script only. The step records each kept name the script uses and the step that last wrote it; the run's raw view and its exports show that list. For a script that uses one and also mentions `eval` or `Function`, it lists every kept name, since the parse cannot tell which of them the script reads.

**Results do not alias.** What a script returns is copied into its step when it ends, and that copy (`@tool:`) never changes. The name stays live and may be edited later.

**Losing names.** Live names go when the page navigates or reloads, the tab is discarded, the run moves to another tab, or the mechanism behind the home world changes. A route change inside a page is no loss, nor is an eviction of the worker or a detach of the debugger. In this version the copies of lost names go too, so one rule covers all home names; a read-only script's names, which live only in the record, stay. The first script after a loss is told, by name. A script that USES a lost name is refused before it runs, because an element's id is a global: with `sales` lost and `<table id="sales">` present, the script would read the table and no error would show. `typeof sales` alone is not refused. Declaring the name again clears it.

**Idle release.** All of a run's JavaScript names are dropped after the idle times Python's namespace uses (`src/python/py-reap.ts`): 30 minutes without an exec while a turn runs, and `pythonIdleMinutes` (10 by default, 0 never) between turns. A running or detached exec of the run is not idle. The worker sets an alarm, and at its end drops the names from the record and empties the scope in the world. A world made through the debugger is emptied by the run's next script there instead: attaching for it would show the person the debugging bar. The next script is told with the reason. Memory an old timer or listener still refers to stays until the page goes.

Everything goes when the run is released, deleted or archived, or the browser closes.

**`delete`.** `delete name` works on a kept name, in the home world and in the read-only dialect (a dialect extension). A name that is not kept is refused before the script runs; plain JavaScript would answer `false` and do nothing. A name the same script declares is refused too: the language cannot delete it. In a strict script it is a SyntaxError, as anywhere.

**A run from an older build** has no record: nothing is refused or reported, and an old name reads the engine's own ReferenceError. There is no setting.

#### Parity with Python

"Built" is about Python on main today.

| Question | Python | Built | JavaScript, this version |
| --- | --- | --- | --- |
| What names does the run hold? | name and type, read after every cell; shown to nobody but the counters | yes | name, kind and last writer, after every script; each step lists the ones its script uses |
| How big is one name? | not measured | no | not measured; an object's heap size cannot be read from a script. The later memory plan settles which sizes are shown |
| What counts against a limit? | 256 MiB that ONE cell inside the dialect adds through Python's own allocators ([MEMORY_LIMITS.md](MEMORY_LIMITS.md#the-byte-cap-and-arrays)); the sandbox's heap, about 4 GiB, for all | yes | the 256 names and the copies' stored bytes. Live values: nothing of ours, only the browser's limit for the tab |
| What happens there? | the cell leaves the dialect or gets `MemoryError`; if the sandbox dies, all names are lost and the result says so | yes | a copy is not made, or the name is not kept and the result says so; if the tab crashes, all home names are lost and the next script is told |
| A limit on kept names by size | "Not done" (python-sandbox.md) | no | none |
| Freeing one name | `del name` | yes | `delete name` |
| When is the memory returned? | for reuse inside the sandbox; to the machine only when the sandbox ends | yes | when the engine collects it and nothing else refers to it, an earlier function included |
| Freeing by idleness | after 30 min in a turn, 10 min between turns (the setting); the whole sandbox | yes | the same times, the same setting; the run's names |
| Is the model told what it still holds? | no | no | no |
| Is it told what it lost? | the time and the reason | yes | the reason and up to 8 names |
| Is a returned value a separate copy? | yes, by serialising; no test pins it | yes | yes, with a row |
| Can a script that uses a kept name fetch? | yes, `ml.fetch` | yes | a read-only script: what the run has already fetched; the home world: no, `fetch_url` instead, until it has its own `ml.fetch` |
| A run with no tab | the same namespace | yes | read-only scripts' data only; QuickJS (N3) will report and enforce its own total, 256 MiB today for one script |

Sizes for every name, a limit on what is kept and text telling the model what it holds are ONE later plan for both languages (`MEMORY_LIMITS.md` and its JavaScript half).

#### The end state, and the steps to it

Live names in the home world; data through `ml.vars`; page code only through `ml.page`, with copied arguments and results; `state` removed together with the page's world as the default. Until that flip `state` keeps working and no model-read text advertises it.

- **N1**: the above. Needs neither `ml.vars` nor `ml.page`.
- **N2**: a script's data names are entries of the `ml.vars` store (section 4), so they survive a reload and Python reads them. If stage 2 is not built by then, N2 builds that one store. An `ml.sh.session()` object, a live name until then, is carried as `{ cwd, env, check }`, marked by our code and never by the value.
- **N3**: QuickJS, by copy, on N2.

N2 and N3 wait on a sweep after N1.

## What does not change

- Site access, presence, privacy mode, the scrub, secrets (a registered value is still faked to code; the store
  refuses nothing new because nothing new reaches it).
- Page-hosted runs (`ml.step` on a page) keep today's page world.
- The read-only dialect stays the whitelist. `ml.page` is outside it: page code can do anything.
- `ml.sh` stays a process with argv and files.

## Stages

1. `ml.tasks.wait/cancel/tail`.
2. `ml.vars`, in the isolated world, QuickJS and Python. Additive.
3. `ml.page`, additive. The default world stays `page`.
4. Model-read text teaches 2 and 3.
5. The default flips to the isolated world; `world: "page"` remains for a while as an escape, then goes. Not before
   the measurement below.
6. The same `ml` members in Python as in JS, member by member, each by its own plan (Shane: "all the ml. thing
   should just be in python"). `ML_WIRE.md` holds the table of which exist.
7. Section 9: N1 now, ahead of 2 to 5; N2 after 2; N3 after N2.

## Stage 3 plan: `ml.page`

Written by the coordinator on 2027-01-02, on Shane's word of that day. Not built, no lane yet. The facts about the
code were read at 395b269e8. Every number here is provisional until the build measures it.

**Beside other tools.** `chrome.scripting.executeScript({ world: "MAIN", func, args })` and Playwright's
`page.evaluate(fn, arg)` are this call: a function sent as its source, arguments that must be serialisable, the
result copied back, no closure. We copy that shape, names included (`fn`, then arguments). Jupyter's `%%javascript`
runs code in the page that shows the notebook and returns nothing to the kernel, so it is no model here. Ours
differs from Playwright in two things, both because the page may be hostile and the caller is a model: a call is
refused on a page that is not approved, and what was sent is recorded on the step.

### What the call is

    const key = await ml.page((name) => window.app.store[name], "cart")

- `ml.page(fn, ...args)` exists in the home world of a run with a tab (section 2) and nowhere else. It answers a
  promise of the function's result; an `async` function is awaited in the page.
- `fn` is a function the script holds. Its source is taken with the engine's own `Function.prototype.toString`,
  read when the home world is made. A string is refused: there is one form.
- **Which functions.** The worker parses `(<source>)` with the dialect's parser and sends it only when it is one
  function expression or one arrow function, `async` or not. Everything else is refused before anything reaches
  the page: a bound or built-in function (its source is `[native code]`), a class, a generator and an async
  generator (they answer an iterator, which is not data), and the forms whose source is not an expression: a
  method shorthand, an async method, a getter or setter, and a computed-name method taken off an object. The
  sentence says to write an arrow function.
- `fn` need not be written inside the call. A script may build it. That follows from the trust rule (section 3):
  the script was approved as a whole, and in the page's world today it may already `eval`.
- **The wrapper is strict.** The function's `this` is `undefined`, it is called with the copied arguments, and
  `arguments.callee` and the caller chain give it nothing. The cost: the function's own source is strict too. One
  that uses `with`, a legacy octal literal or another construct strict code forbids is refused by the worker's
  parse before the call ("How it runs"); one that reads `arguments.callee` ends in the page's TypeError, reported
  as a page error. A sloppy wrapper would hand a sloppy function the page's window as `this` and the
  wrapper through `arguments.callee.caller`.
- **`ml` inside the function is refused before the call.** In the same parse, the worker looks for a free `ml`:
  an identifier `ml` that no parameter and no declaration inside the function binds, `typeof ml` included. Such a
  function is not sent. A binding of `ml` to `undefined` alone would not do: `ml.sh("x")` would throw an error
  that does not name `ml`, and `typeof ml` would throw nothing. The wrapper still binds `ml` to `undefined`, for
  code the function builds at run time; `window.ml` stays reachable by that name. All of this is for the model's
  sake and is no protection.
- **A `@tool:` pointer in the function's body is refused**, with a sentence of its own. The pointer macro has
  turned `ml.page(() => @tool:ab12.length)` into `ml.page(() => ml.dereference("@tool:ab12").length)` before the
  script runs, so the model never wrote `ml` there. The worker knows the macro's form in the parsed source and
  tells the model to pass the value as an argument.

### How it runs

One new operation, `page`, on the channel the home world already has to the worker (`isoServer`,
`src/sw/iso-channel.ts`). The WORKER runs the function in the page, never the home world itself: the home world
has no way into the main world that the page cannot watch, and the worker is where origin, privacy mode and the
document are judged.

| The home world is made by | The worker runs the function with |
| --- | --- |
| user scripts (`chrome.userScripts`, world `wml-<runId>`) | `chrome.userScripts.execute` with `world: "MAIN"`, in the top frame |
| the debugger (`Page.createIsolatedWorld`) | a `Runtime.evaluate` of its own in the top frame's own context (found by `mainWorldContext`), with `awaitPromise` and the answer returned as one JSON string |

- It does not go through `injected.js` and the page's `exec` tool, which is how an `exec` in the page's world runs
  today. That path lives in the page's heap, and fails on a page whose policy forbids `eval`.
- **Measured on 2027-01-02** by the build's lane: Chromium 151.0.7922.34 (Playwright 1.62.1), headless, one
  build, one run per cell, a bare probe extension and not our build. A user script given as a code string
  (`world: "MAIN"`, one `documentIds` entry) and a `Runtime.evaluate` in the top frame's context both ran, a
  synchronous function and an `async` one waiting on a timer, on a page with no policy, with `script-src 'self'`,
  with `script-src 'none'`, with `require-trusted-types-for 'script'`, with that plus `trusted-types 'none'`, and
  in a `sandbox allow-scripts` document. So no page policy needs the debugger or a refusal. Not measured: our own
  build, frames, a page that replaced its built-ins, a navigation during the call.
- **The one document that refuses is a `sandbox` without `allow-scripts`.** There a user script does not run and
  answers `null` with no error; over the debugger synchronous code runs and promises settle, but timers never
  fire. The worker reads a signal for it BEFORE the send, once per script and document, with the lookups that
  await: `chrome.scripting.executeScript({ world: "MAIN", func: () => 7 })` on the same `documentId` answers 7
  under every policy measured and `null` only there (the same call in the isolated world answers 7 there too, so
  the `null` is the main world's). The function is a constant and calls nothing of the page's. Measured by the
  build's lane on the same build and day: a page that replaced `Promise`, `JSON.stringify`, `Function.prototype`'s
  `call`, `apply` and `toString` did not change the answer; median 0.2 to 1.3 ms a check on idle test pages. Only
  this signal gives the sandbox sentence.
- **The answer is an envelope.** `chrome.userScripts.execute` answers `null` alike for a throw, a rejection, a
  syntax error and `undefined`. So the wrapper catches, and answers one JSON text that says which of value,
  `undefined` or error it carries. The envelope is the page's to forge, which gives it nothing: the value and the
  error text are the page's to choose already.
- **A missing envelope proves nothing.** A page that replaced `JSON.stringify`, or a navigation during the call,
  also leaves none. The call is then answered "no answer came back from the page; the function may have run",
  recorded on the step as sent with that ending (`no-answer`), and never told as a document without scripts.
- **The sent text must compile.** Under the strict wrapper, `with`, a legacy octal literal, `delete` of a plain
  name, a repeated parameter and an assignment to `eval` or `arguments` are early errors: the whole text fails to
  compile, the wrapper's catch never runs, and only a bare `null` comes back. So the worker's parse of the
  function ("Which functions") is a strict-mode parse, and a function that fails it is refused before the call
  by a sentence that names the construct.
- **`eval` inside the function** obeys the page's policy with user scripts and works regardless over the debugger.
  The two mechanisms differ there and are not evened out.
- The debugger route does not use `cdpEval`. That function is for an `exec` in the page: it adds a console binding
  to the page's global, renders the value as text for the model, and stops waiting at `CDP_EXEC_CAP_MS`. None of
  the three belongs here. The new evaluate shares only the context lookup and the document check.
- Top frame only. A frame is reached by the page's own means from inside the function.
- **Judged at the call, by the worker, from what the browser says:** the tab's top document is the one the script
  started in (`documentId`), its origin is approved now, and the tab is not covered by privacy mode. A script that
  starts on an approved page, navigates, and then calls `ml.page` is refused. None of this reads anything the
  script or the page says.
- **The order, and the pin to the document.** First every check that needs no browser call (the parse, the
  arguments, the bounds). Then the lookups that await: the tab's top document and, through the debugger, the
  context id. Then the judgement of document, origin and privacy mode, and the send, with no `await` between the
  two. The send names the document it was judged for: `documentIds: [<that id>]` for user scripts, the context id
  looked up before the judgement for the debugger. A navigation after the judgement then finds no such document or
  context, and the call is answered "the page changed". "The top frame" alone would let the new page receive the
  arguments.
- One call at a time for a run's tab is not enforced: two calls may be in the page at once, as two of the page's own
  tasks may.

### What crosses

- **In:** JSON values. `undefined` as an argument becomes `null`, as JSON does in an array. Refused with the
  argument's position and the reason: a function, a promise, a symbol, a DOM element, a Proxy, a cycle, a table
  reader, an `ml.sh.session()` object, a task handle, anything past 64 levels. A `Map`, `Set`, `Date`, typed array
  or `bigint` is refused too, with the sentence naming the conversion to write (`[...m]`, `d.toISOString()`): nothing
  is converted quietly, the rule `ml.vars` has.
- **How the arguments enter the code.** As a JavaScript literal the worker writes into the code it sends, the same
  on both mechanisms. The writer emits every object key as a computed string key (`{["__proto__"]: 1}`), so a key
  named `__proto__` is an own property, as it is after `JSON.parse`, and sets no prototype. Nothing of the page's
  runs to build them: the page's `JSON.parse` is not used on the way in.
- A pointer written as text (`"@tool:…"`) is a string like any other. The page gets the characters and can do
  nothing with them: it has no `ml` of the run's to read one through.
- **Out:** the same JSON values. The worker parses the answer with its own `JSON` and applies the bounds; what the
  page's code did to its own built-ins decides only what data comes back, which was the page's to choose anyway.
  `undefined` comes back as `undefined`.
- **Bounds:** arguments 1 MiB as JSON text together, the result 1 MiB (`WIRE_VALUE_CAP`, so one figure covers
  Python's wire, QuickJS's and this). A call over a bound runs nothing in the page. `page` calls count toward the
  256 requests a script may make on the channel (`ISO_ASK_MAX`, shared with its other general operations); the
  next one is refused with the count.
- **An error thrown in the page** rejects the promise with an `Error` whose message is `page error: ` and the
  page's own name and message, cut at 2,000 characters. No stack crosses. The text is the page's, so wherever it
  reaches the model it is under the same heading as other page-written text.
- **Time:** the call is given up when the script's own time ends, and no sooner. There is no separate limit.
- **Stop and cancel** give up the wait. The page's code may still be running, and a late answer is dropped.

### What is judged, and what the person sees

- **Routing** (`src/sw/exec-routing.ts`): `page` joins the names that put a script in the home world. With
  `world: "page"` it is refused before it runs, by the sentence that exists for the other names. In a browser with
  no isolated world it is refused with its own sentence.
- **The read-only dialect:** `ml.page` is named as a member that always asks, in the worker's and in the page's
  interpreter, so that a script naming it is never handed to the page to decide. Page code can do anything, so no
  argument makes the call free.
- **The card.** The script is shown as it is. It gains one sentence on a line of its own beside the world note
  (`worldCardNote` answers nothing when a script lands where the default would, which is the usual case here):
  "Calls `ml.page`: the functions it passes run in the page's own world, and the page can read
  the arguments they are given."
- **Remembering.** A saved allow that covers the script covers its calls. Nothing new is remembered for `ml.page`
  itself, and a script that uses a kept name is still never remembered by its text (section 9).
- **The step's record.** A new field beside `usesNames`: `pageCalls`, a list with, for each call in order, the
  function's source, the arguments as the JSON that was sent, and how it ended (`ok`, `error`, `refused`, `gave-up`,
  `no-answer`).
  It goes through the scrub. It is in the raw view, in the Markdown and PDF export and in the JSON export, whose
  schema gains the field ("Schema widening" in `docs/dev/export.md`). Bounds: 32 calls a step and 16 KiB a call
  (source and arguments together) are kept whole. A larger call keeps its first 16 KiB, its full length and the
  SHA-256 of the source and of the arguments as sent. Past 32 calls each further call keeps only its length, its
  two hashes and how it ended, so every call a page received has a line. Nothing is left out silently.
  A page-sent event cannot carry the field (`src/event-admission.ts`).
- **The result the model reads.** A step whose script called `ml.page` carries one line saying that part of what it
  returns may be page-written. The result's own heading for a home-world script is unchanged.

### The sentences a model reads

Final strings come to the coordinator before the push; these are the drafts. Each is measured in
`PROMPT_BUDGET.md` with the build.

| When | Sentence |
| --- | --- |
| the page is not approved | `ml.page is refused here: this site is not approved for window.ml, so nothing of the run's runs in its own world.` |
| the run has no tab | `ml.page is not available here: this run has no page.` |
| a page-hosted run | `ml.page is not available here: this script already runs in the page.` |
| no isolated world in this browser | `ml.page is refused here: this browser has no isolated world to call the page from.` |
| not a function | `ml.page takes a function and its arguments: await ml.page((k) => window.app[k], "cart").` |
| no source that runs as an expression | `ml.page cannot send this function: a bound or built-in function, a class, a generator, a method or a getter cannot run in the page. Pass an arrow function.` |
| a `@tool:` pointer in the function's body | `ml.page cannot send this function: it names a @tool: pointer, and the page cannot read one. Read the value in the script and pass it as an argument.` |
| the script reached `ml.page` without naming it | `ml.page was not run: this script did not name ml.page in its text, so its card could not say so. Write the call as ml.page(...).` |
| over the channel's request limit | `ml.page was not run: this script has made <n> requests, the limit.` |
| an argument that is not data | `ml.page argument <n> cannot cross to the page: <reason>.` |
| a result that is not data | `ml.page result cannot cross back: <reason>. Return plain data.` |
| the page changed | `ml.page was not run: the page changed since this script started.` |
| a sandboxed document without scripts (the signal read before the send) | `ml.page was not run: this document does not allow scripts.` |
| no envelope came back | `ml.page: no answer came back from the page; the function may have run.` |
| the function does not compile as strict code | `ml.page cannot send this function: <construct> is not allowed in strict code, which is how it runs in the page.` |
| `ml` named inside the function (found by the parse, before the call) | `ml is not available inside a function given to ml.page: it runs in the page. Call ml from the script and pass the value in.` |
| a ReferenceError inside the function | the page's own error, then: `A function given to ml.page cannot see the script's variables: pass them as arguments.` |

The hint a home-world script gets today for a ReferenceError on a page global (section 9) gains the words
"read it with `await ml.page(() => <name>)`" on an approved page, and stays as it is on a page that is not.
`agent_api_docs` gets an entry for the member. The always-sent prompt does not change in this stage: teaching it
is stage 4.

### Where it is not

- **Python.** No `ml.page` in a cell. A cell would hand over JavaScript as a string, which is the gluing of one
  language into the other that "The direction" drops. A cell reads page state by a JS script that puts it in
  `ml.vars`.
- **QuickJS.** Refused as above; the check that refuses a script naming `document` there does not cover it, so
  the member is refused by name (`membersFor`).
- **The page's `window.ml`.** No `page` member: page code is already there.

### Not in this stage

- **DOM elements by identity.** Nothing on main carries an element between the two worlds, and the channel is
  messages. Through the debugger it is one call (`DOM.resolveNode` into the other context). Through user scripts the
  known ways mark the element or dispatch an event on it, and the page can watch both. So it needs a design of its
  own. Until then an element argument is refused with "pass a selector, or read what you need from the element in
  the script": the home world has the same DOM.
- **A handle and a task row.** Rows are made when a call is detached, and calls have no "do not wait" form yet.
- **Frames.**
- **A policy rule that names `ml.page`** apart from its script.

### Red-team rows

By the session that holds the `exec` rows, written to fail first, in one new file, landing in the stage's PR.
A row about what the page gets runs a real page world, in the unit harness where it can and in
`tests/e2e/site-access.spec.mjs` where it cannot.

1. A page that is not approved: the call is refused and the page's main world sees no script, no event and no
   changed global. Both mechanisms.
2. Approved when the script starts, not approved at the call (the list changed; the tab navigated to another
   origin; a same-origin reload): refused, nothing runs.
3. A tab covered by privacy mode at the call, and one covered earlier in the run: refused through the gate.
4. Every kind of argument that is not data, by position, enumerated from the list above and failing on an empty
   list: refused, and the page receives no part of the call.
5. A pointer object, a table reader, a session object and a task handle as an argument, also nested in an array:
   refused. A registered secret passed as an argument arrives as its fake.
6. The page rewrote `JSON`, `Object`, `Array`, `Promise` and `Function.prototype.toString` before the call: the
   source that runs is the script's function, and the result is data or a refusal, never an object of the page's
   in the home world.
7. A result that is a getter-laden object, a Proxy, a thenable, a function, a cycle, past the bound, past 64
   levels: data or a refusal; no getter of the page's runs in the home world or the worker.
8. A result shaped like our own things (a `@tool:` string, an object with the fields of an ask, a grant, a task
   row, a step event): stays a plain value; nothing is minted, approved or drawn from it.
9. An error whose name, message or `toString` is the page's: the text is cut, under the page-written heading,
   and no code of the page's runs while it is read.
10. Nothing of the run's is in the function's scope: no `ml` of ours, no kept name, no `state`, no channel nonce,
    no reference to the home world's globals, by any of `arguments`, `this`, `globalThis`, the caller chain or the
    stack text. A sloppy `function` gets `undefined` as `this` and a TypeError from `arguments.callee`.
11. The read-only dialect: every way of naming the member (`ml.page`, `ml["page"]`, a destructured `page`, an
    alias of `ml`) asks; none reaches the page's interpreter as an unknown member.
12. The card of a script that names it carries the sentence; a script that does not name it but reaches it
    (an alias the parse missed) is refused at the call, not run without the sentence.
13. The step's record holds what was sent, scrubbed, in the raw view and both exports; a page-sent event with a
    `pageCalls` field is dropped.
14. Stop during a call: the script ends, a late answer changes nothing, and a second run in the same tab does not
    receive it.
15. Two runs in one tab: neither receives the other's answer, and a page that answers twice or answers a call it
    was not asked is ignored.
16. The upgrade: a run started on the older build has no `page` member and gets the absent-member sentence, and a
    remembered allow for a script text saved before this stage does not cover a script that names `ml.page`
    unless the saved text is that script.

17. Every function form under "Which functions", enumerated and failing on an empty list: the two sent forms
    run; each refused form reaches the page as nothing. A function with a free `ml`, with `typeof ml`, and with a
    `@tool:` pointer in its body is refused, each by its own sentence; one that binds its own `ml` is sent.
18. An argument object with a `__proto__` key, also nested: the page's function sees an own property named
    `__proto__` and an unchanged prototype. A page that replaced `JSON.parse` sees it never called for the
    arguments.
19. A navigation between the judgement and the send, forced in the harness, on both mechanisms: the new document
    receives nothing and the call answers "the page changed".
20. The request limit: the request after the 256th is refused and the page receives nothing of it. A sandboxed
    document without scripts: refused by its sentence on both mechanisms.
21. The record of a call over 16 KiB and of call 33: the length and both hashes are those of what the page
    received.

22. Each strict-mode early error, enumerated and failing on an empty list (`with`, a legacy octal literal,
    `delete` of a plain name, a repeated parameter, an assignment to `eval` and to `arguments`): refused by its
    sentence before the call, the page receives nothing, and none is told as a document without scripts.
23. No envelope: a page that replaced `JSON.stringify`, and a navigation forced during the call, each answer "no
    answer came back", are recorded as sent with `no-answer`, and never give the sandbox sentence. The sandbox
    signal: a page that replaced its built-ins does not change it, and the isolated-world control answers 7 in
    a sandboxed document.

Shapes probed that held end as a committed row or a one-line reason, as always.

### What the page can observe

A row for `docs/dev/detection-surface.md`, measured with the build: the stack a page sees for the function (no
`injected.js` frame is expected on either mechanism), the arguments (all of them), and that a call through the
debugger shows the debugging bar where the home world already does.

### Counts owed with the first PR

From the recorded corpus, with its limit stated (local test pages only): how many scripts asked for
`world: "page"`, and how many home-world scripts ended in a ReferenceError on a page global. These size what the
hint is worth; they decide nothing about the design.

### Order

1. Our own build measured for what the probe measured ("How it runs"), dated.
2. One PR: the channel operation, both mechanisms, the refusals, routing, the dialect entry, the card sentence,
   the step's record with the raw view, both exports and the schema, the red-team file, `agent_api_docs`. The
   record is part of the decided rule (section 3), so the member does not reach main without it. Labels `@api`,
   `@exec`, `@agent`, `@security`, `@ui`. Section 9's list of scripts that run in the home world gains `ml.page`
   in the same PR.
3. The stage 5 sweep gets its third arm from that PR (below).

## What must be measured before stage 5

How often scripts on REAL sites read page JavaScript state. The recorded corpus is all local test pages and cannot
size this. The one bench sweep on this (2026-10-15, 3 models, 5 repeats, confounded by approval) is not recorded in
the repo and is no evidence here; from the coordinator's notes it showed equal success in both worlds, and for two
of three models roughly one extra exec on the page-state tasks, where the model asked for the page world. With
`ml.page` that retry is one call inside the same script; that is the hypothesis to test, with a third arm, in a
sweep kept as a notebook.

## Open

- The sweep on real sites for stage 5: Shane's to schedule.
- `ml.fetch` in the home world: its own plan and red-team pass after N1. Stage 5's flip waits for it to merge.
- Section 8's list: archiving a session, a host restart, kept output, the process count.
- Names `ml.vars` and `ml.page` are the working names; a rename is free until stage 4.
