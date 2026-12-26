# One executor: a script in a home context, dispatch to the page, one store

**Status: direction approved (2026-12-24, on Shane's words of that day; written by the coordinator). Built: stage 1
(`ml.tasks`) and stage 2 (`ml.vars`, section 4).**
Each stage below is its own plan to the coordinator and its own red-team pass before any code. Section 9 is a
proposal whose costs are not settled. What is still open is listed at the end.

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

- The function is sent as source and runs in the page's main world. It sees page globals and no `ml`.
- Arguments and the result cross **by copy** (structured data). A DOM element crosses **by identity** in both
  directions, since both worlds share the document. Functions, proxies and promises of the page do not cross.
- The result is **untrusted data**, like anything read from a page. It is never a pointer, a grant or code.
- It is a task like any other: a row, an await, a cancel (partial on a page, as ruled 2026-12-23).
- **Where it is refused.** On a page whose origin is not approved, as `world: "page"` is today: nothing of ours runs
  in that page's main world. In a run with no tab. In page code itself (no `ml` there).
- **Its arguments are disclosed to the page.** The page can read whatever is passed, so `ml.page` is the one place
  where a value from a privileged read (`ml.sh`, `ml.fs`, `ml.current`, a pointer, `ml.vars`, `ml.fetch`) can reach
  the main world from the same script. Today that is impossible: a script naming one of those is kept out of the
  page world. So the reach DOES grow, and the rule for it is this, proposed and Shane's to confirm (open list):
  - A pointer or a handle never crosses as an argument; only copied data does. A registered secret is faked to code
    as today, so its real value is never there to pass.
  - The worker keeps, per RUN, its own record of whether it has answered any `ml` call to the run's code, in either
    language, other than a short list of calls named as free in the stage 3 plan. Per run and not per cell, because
    a value outlives its cell: in the isolated world's `state`, in the store, in a Python name, in a kept JS name
    (section 9). Before the first such answer, an `ml.page` call is judged as an `exec` in the page world is today:
    the function's source is part of the script the card showed, and its arguments can come only from script text
    and the DOM.
  - After the first such answer, every `ml.page` call of that run asks, on a card that shows the arguments as they
    are sent and says in words that the page will receive them. A saved policy may allow it (Shane: "If somebody
    wants to allow the thing to do unsafe things they should be able to let it do unsafe things by policy.").
- Stage 3 lands with red-team rows for both: the unapproved page, and each privileged read followed by `ml.page`,
  in the same cell and in a later cell or a cell of the other language that got the value through the store.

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
- **Secrets.** What `get` and `keys` answer is faked as every value served to code is. A name's identity is the form
  shown to code: a name registered as a secret after the `set` is still reachable by the form `keys()` gives; and the
  escaped name in the refused-name sentence is shown as the escape, never the raw character. A script that passes a
  value it already holds can learn whether that value is registered, the limit [`SECRET_HANDLES.md`](SECRET_HANDLES.md)
  states ("What the worker serves to code is faked (ruling 133)").
- A name with a control, direction or invisible character, a line separator or a lone surrogate is refused at `set`.
  Names are exact strings, never folded or trimmed.
- For stage 3: an answered `get` or `keys` counts as an answered `ml` call in the per-run record that gates `ml.page`;
  `set` and `delete` do not.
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
| bound to the run | an `ml.sh` process started explicitly as background; an approved Python cell's leftovers |
| parent and children | cancelling a cell cancels what it started, an ordinary `ml.sh` process included; one started explicitly as background belongs to the run |
| a wait that cannot end | refused at the call: self-await, a cycle, awaiting the cell queued behind you |

The parent and child rows are `ASYNC_CALLS.md` "(b)", items 2 and 3. The `ml.tasks` member names are the
coordinator's working names for item 2's call handles; the stage 1 plan records them in `ASYNC_CALLS.md`. What this
spec adds is that `ml.page` is one more kind of task with the same handle. A subscription (`ml.subscribe`) is one more way to START one, on an event. Starting a cell in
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

### 9. Proposed: JS names that last across cells, as Python's do

Today a worker-hosted run's Python cells share one namespace; a JS script's `const`, `let` and functions are gone
when it ends, and only what it put on `state` stays. Three ways to close that, not exclusive:

| | How | Keeps | Loses a name when |
| --- | --- | --- | --- |
| A | The read-only interpreter keeps its environment per run. It is our own evaluator, so this is a map we hold. | every top-level name of a survey | the worker is evicted (about 30 s idle), unless the value can be copied to the store |
| B | An approved script's top-level declarations are rewritten onto a per-run scope object before it runs (what a browser console and the Node REPL do). | live objects, functions, DOM nodes | the page navigates or reloads; in QuickJS, when the runtime is reaped |
| C | At a cell's end, each top-level name whose value can be copied is saved to the store, and restored at the next cell's start. | data: JSON, bytes, tables | the store's quota evicts it; a function, a DOM node or a promise is not saved |

Python has the same split underneath: its namespace is live objects in one kernel and is lost when the kernel
resets. The difference is that the kernel is long-lived and the page is not.

The proposal is C on top of A and B. A name is live while its context lives, and its data comes back from the
store after that; a name that could not be saved is reported BY NAME at the next cell's start ("`rows` was kept;
`el` and `fn` were not: the page reloaded"), so the model never reads a stale or silently undefined variable. The
store is then the one mechanism under both languages, and `ml.vars` is the explicit form of what top-level names do
implicitly. The two have different jobs ([`SPECIAL_OBJECTS.md`](SPECIAL_OBJECTS.md), section 6): names keep a value for
later cells, `ml.vars` crosses between the two executors.

Costs to settle in the plan, before any code: B changes what runs (a source rewrite of approved code: the card must
show the form that RUNS); a redeclared `const` must not throw across cells; the read-only dialect gains assignment
to kept names (a dialect extension, adversarial rows); a page-world script's names are the page's to tamper with,
so B applies to the home context only; the size of what is saved per cell counts against the quota.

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
7. Section 9, after 2, if its plan settles the costs.

## What must be measured before stage 5

How often scripts on REAL sites read page JavaScript state. The recorded corpus is all local test pages and cannot
size this. The one bench sweep on this (2026-10-15, 3 models, 5 repeats, confounded by approval) is not recorded in
the repo and is no evidence here; from the coordinator's notes it showed equal success in both worlds, and for two
of three models roughly one extra exec on the page-state tasks, where the model asked for the page world. With
`ml.page` that retry is one call inside the same script; that is the hypothesis to test, with a third arm, in a
sweep kept as a notebook.

## Open

- For Shane, the trust model of `ml.page` arguments (section 3): the per-run record and the card after a privileged
  read, or something stricter or looser.
- The sweep on real sites for stage 5: Shane's to schedule.
- Section 8's list: archiving a session, a host restart, kept output, the process count.
- Section 9's costs.
- Names `ml.vars` and `ml.page` are the working names; a rename is free until stage 4.
