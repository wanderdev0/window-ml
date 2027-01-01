# Spec (WIP): `ml` over the wire, the one protocol every executor speaks

**Status: the server half is built (`ML_CALL`, `src/sw/sw-ml-wire.ts`; how it is bound: [`docs/dev/site-access.md`](../dev/site-access.md), "The `ml` wire"); its client is a `python_exec` cell, whose `ML_CALL` the offscreen document relays (`src/offscreen.ts`; #757, b38b2574).** Written on 2026-10-15. Four pieces of work
turned out to depend on the same missing thing: `ml` inside Pyodide, JS values reaching Python, Python running at the
process host, and policies answering a call from inside a script. The missing thing is a definition of ONE `ml` call as a
message, so that every place code runs is a client of the same server.

## The idea

Today `ml` is a JavaScript object, built per realm: the page's `window.ml`, the worker survey's allow-list facade
(`mlFacade` in `src/readonly-exec/policy.ts`), the isolated world's copy. Pyodide has none, because the worker it runs in
cannot see any of those objects, and the readonly hardening purges the `js` bridge on purpose
([`docs/dev/python-sandbox.md`](../dev/python-sandbox.md)). The CPython a process host would run has none for the same
reason, one hop further out.

The fix is not a bridge per place. It is a wire form of an `ml` call, served by the service worker, which already answers
most of these requests for the isolated world and the background-hosted run (the run-keyed dereference resolver, `derefByRun` in `src/sw/sw-runs.ts`, `GET_CONFIG`, the
pointer store, the run's `current` snapshot).

## One call, one message

```jsonc
// request, from any client
{ "client": "mlw-<uuid>", "run": "<run id>", "seq": 12, "call": "dereference", "args": ["@tool:a1b2c3f", { "pipe": ".rows" }] }

// answers
{ "seq": 12, "value": { … } }                                  // plain data
{ "seq": 12, "pointer": { "token": "@tool:9f2e1a0", "label": "…", "size": 20480 } }   // too big to cross: stays home (a table's or a fetched text's whole, POINTER_VALUES.md slices 5 and 9)
{ "seq": 12, "error": { "code": "NotInDialect", "message": "…" } }
{ "seq": 12, "ask": { "card": "…" } }   // the call needs the person; the client WAITS, and a later message answers
```

`client` is the handle the server issued when it started the code making the call (built: one per Python cell); the
server answers by it and the verified sender together, and checks `run` against it. **The step an ask rides is a fact
of the handle, never of the message** (ruling, 2026-10-15, lane 4's `ml.sh` over the wire): the server recorded which
run and which step started the client when it issued the handle, so a nested ask raised for a wire call attaches to
that step with nothing in the request naming it; a request that did name a step would be the sender-never-message rule
broken. The opener that issues a handle records the step with it. An `ask`'s final answer is a later
`ML_ANSWER` push carrying the same `client` and `seq`.

**What crosses.** Plain JSON; bytes as Arrow (the one copy, as `injectStoredTable` makes today), carried as a transferred
`ArrayBuffer` on the Pyodide-worker↔offscreen hop and as `{ "$bytes": "<base64>" }` on every `chrome.runtime` hop, which
is JSON; a `@tool:` pointer; a table value with its `shape`; a secret HANDLE as a tagged reference `{ "$secret": "github" }` that names a grant
and carries no value ([`SECRET_HANDLES.md`](SECRET_HANDLES.md)). **A tag is a single-key object whose key starts with
`$`**, and data that happens to look like one is escaped (ruling, 2026-10-15, from lane 1's facade PR #728): a data
object whose only key starts with `$` crosses wrapped as `{ "$": <object> }`, in both directions, and the receiver
unwraps exactly one level; so a dereferenced JSON value `{"$bytes": "x"}` arrives as that dict, never as bytes, and a
cell cannot spell a handle out of data. **A handle's name is never its authority**: on receiving `{ "$secret": name }`
the server resolves it against the grants the RUN holds and judges the use at its sink, so a renamed or invented handle
is `Denied` like any other name the run was not granted. **A preview is marked at the top level of the answer**:
`{ "seq", "value", "truncated": true, "size" }`, where `value` is the model-sized text and `size` the whole's length;
the whole is reachable by the pointer the producing call already returned (root J), so the answer carries no second
reference. **Never a proxy**, in either direction: a live object
would be a capability into the realm that made it, which is exactly what the Pyodide hardening exists to remove.

**Who may call what** is decided by the CLIENT'S REALM, with the same table the worker survey uses today: a read-only
dialect client (a JS survey, a Python dialect cell) sees `ML_READONLY_METHODS`, plus the members that are free only
for some arguments, each judged per call and refused when it would need the person (the cache-only `fetch`, and
`table` by [`ML_TABLE.md`](ML_TABLE.md)'s source rule); an approved client (a full `exec`, an
approved Python cell) sees the full gated set, each member still gated per call (a fetch by URL, `ml.sh` by argv). A
member a realm does not have is ABSENT, and reaching it is an error the client's dialect reports as a refusal, so adding a
member later costs a hop, never a hole.

**The run id is not authority.** A hostile page knows every run id. The server answers by the SENDER it can verify (the
offscreen document, the native-messaging port, the isolated world's frame, a sealed hub command), never by the id in the
message, the same rule the origin gate applies to page-started messages ([`SITE_ACCESS.md`](SITE_ACCESS.md)).

## Clients

| Client | Transport | Realm |
| --- | --- | --- |
| the Pyodide worker | worker → offscreen → service worker, the path its stdout tee already rides | the Python dialect, or approved |
| CPython at the process host | native messaging, later the hub | the Python dialect, or approved (in a container) |
| a JS survey at the process host (placement, [`SHELL.md`](SHELL.md) slice 4) | the same | the JS dialect |
| the isolated world | `chrome.runtime` messages, as today | approved |
| the page's main world | as today | approved; never a pointer, `ml.current`, `ml.sh` or a secret |

## Per-call asking

The `ask` answer is the capability the earlier specs assumed without naming. A policy returning no opinion from INSIDE a
script ([`POLICIES.md`](POLICIES.md)) means that one call waits on a card while the script is suspended on its promise,
and continues when the person answers. The JS survey could not do this before because its fallback was a different
executor (the whole script re-run under `eval` after approval); a Python dialect cell and a worker-side survey both run
under an async evaluator that can simply wait.

Three rules while a call waits: the dialect's STEP budget does not run (it measures interpreter work, not the person);
a WALL-CLOCK cap does, and a card unanswered past it fails the call, not the script; and a suspended survey records that
it waited, so a reading taken after the wait is not presented as simultaneous with one taken before.

**How it is raised: a NESTED ASK on the running step** (ruled 2026-10-15, built by lane 4 of the plan as its own PR; `ml.sh`
is its first user, the wire's gated members and policies' per-call asking the next two). Today every gate is raised by
the agent loop before a tool runs, keyed `${runId}:${seq}`, and is the step's own pending event; a call made from inside
an already-running step has no gate to open. So a step gains `asks[]`, each `{ id, kind, facts, state, raisedAt,
answeredAt }`, keyed `${runId}:${seq}#${askId}` in the same pending-approvals store, answered by `SET_APPROVAL` with an
optional ask id under today's origin check, drawn as a card inside the running step with two answers (allow, or deny
with a note), showing the resolved facts and never the script, recorded in the run log and both exports. The ask's
`facts` IS the policy's `c` object, one shape for the card, `judgeCall` and the log, so a pending ask is re-judged when
a policy changes with no extra plumbing. An unattended run refuses an ask at once; one unanswered past the wall-clock cap
is denied; cancelling the run denies its pending asks with that reason. An approve that lands after the ask's step has
ended (code that started the call and returned without awaiting it) settles the ask `ended` with the note "no step of
this run is running under that seq", and the call is not made; a deny or a cancel keeps its own outcome. The arrival
cards are the exception (`outlivesStep`, `sw-run-host.ts`): each is raised under the step running when the tab committed
and is answered while the next call waits on it, so its answer stands whichever step of that turn is running; when the
run's turn ends it ends as every ask does. A nested ask rides the same approval event the chat page and the phone
render, or the phone could not answer it. Rejected: a synthetic sub-step with its own `seq`, because `seq` is the
model's call index and nothing may put a call the model never made into it.

**Where the cell paused (`site`, display only).** A Python cell's request may carry `site`, the span of the call in the cell's
own text (`AskSite`: 1-based lines, 0-based UTF-16 columns, the end exclusive), which the facade reads off the cell's frame
(`co_positions()` of the CALL instruction). The worker checks it (`askSiteOf`, a bad one is ignored, never refused), the
member that raises the ask (`sh.*`, `fetch`, `table`'s Sheet) puts it on the ask's `site`, and the sidebar's step card (and the chat page) draws
it on the cell's code while the ask waits: the expression boxed, and an arrow at the line the cell is stopped on (next paragraph). Nothing decides on
it, no model reads it, and neither export carries it. The chat page draws it through the same shared step view; the phone ignores it for now. JavaScript cells send none.

**Where the cell is stopped (`site.at` and `ML_STOPPED`, display only).** A call and the place its cell waits are two places:
`a = ml.sh.run(x); b = ml.sh.run(y); await asyncio.gather(a, b)` asks for lines 1 and 2 and is stopped on line 3. The runner
awaits the cell through a small driver (`_Drive`, ml-facade.ts) that hands `send`, `throw` and `close` through unchanged, so it
is told each stop and each resume. The driver changes nothing a cell can see: a return value, the whole text of a traceback, a
cancel, a Stop and `close` read as they do without it. At a stop it reads the innermost frame of the cell's own file along `cr_await`, on exact
coroutines only, and a position only: no locals. A call that waits in place (`ml.fetch`, `ml.table`) is stopped at itself. The
place goes with a call as `site.at`, a span or null (running, or it cannot be told); an older sandbox sends none. While a call
waits, a new place goes as `ML_STOPPED` (`client`, `run`, `at`), at most one per `STOPPED_NOTE_MS` (250 ms), the newest, and
none once every call is answered. The offscreen document stamps the client and the run from its own record of the cell, as for a
call; the worker takes a note only for an open client, from that client's own sender and for its run, and says nothing to any
other. No page can send one: `ML_STOPPED` is not in the page relay's `HANDLE_MAP`, so a page's message of that type goes nowhere,
and the worker checks the sender against the one the client was opened for. The step and the task are the worker's own record of the client.

The worker holds the place to its own copy of the code (`stoppedSiteIn`): it starts on the keyword `await` as a token, ends where
a token ends with its brackets whole, or is the ask's own checked call. Anything else is null, and no arrow is drawn. The limit: a
cell can point the arrow at another `await` of its own code. It moves no box, raises, answers and times no ask, and is on no
settled ask. A Stop, the time limit and the cell's own end take the arrow away with the ask it sits on. A detached cell keeps
its arrow: its asks wait with the task, and the place is held to the task's own code. Neither export carries it, no model reads it, and `ml.__events()` and an event a page adds lose it.

A debugger stops a whole thread; here the cell is stopped at one `await` while other tasks of it may still run, and the arrow is on the
cell's own body, as VS Code's is on the selected frame. `async for` and `async with` wait with no `await` keyword on the line, so
they draw no arrow. A cell inside the read-only dialect has no `await` and never meets the driver. The driver costs about 15
microseconds a stop (rough: 100,000 stops, two runs each way).

**What the call's variables held (`site.values`, display only).** Beside the span a Python cell may send name and text
pairs, at most 400 UTF-16 units each, read at the call by exact type: `None`, booleans, numbers, strings, and lists, tuples
and dicts to three items and one level. Any other value is its type's name, so nothing of the cell's runs to be read, and
functions, modules and classes are left out. The worker reads the pairs with `sentSiteOf`, masks each in full, cuts it to 80
characters with the cut live output uses, and keeps at most six as the ask's `values`, only for names the call's arguments
use in its own copy of the code. A name that stands alone as a whole argument is never given a value, whether or not the card
shows that argument as a fact. There are none without a kept `site`, for a run privacy mode covers, or when the secrets
cannot be read. They are the cell's own claim: they are on the ask from its first event, no fact, gate or policy holds one,
and the model reads none. Both exports label them "values the code reported at the call, not shown to the model". A page
gets none: `ml.__events()` carries no ask's values, and an event a page adds loses them.

A name followed by at most three simple subscripts (`urls[i]`, `row["url"]`, `m[0][-1]`) gives the element's value under the
same rule, before the names, and the container's own value is left out. An index is a bare name, a whole number or a plain quoted
key of at most 40 characters; the pair's name is the subscript exactly as the code spells it, without spaces, and the worker
keeps one only when the call's arguments spell it in its own copy. A container is exactly a `list`, `tuple` or `dict` and an
index exactly an `int` or a `str` (no `bool`, no subclass), so no `__getitem__`, `__missing__`, `__index__`, `__hash__` or `__eq__`
of the cell's runs. A list or tuple is read by position after a range check. A dict is walked for the first key of the
index's own type that equals it, never looked up, since a lookup would compare the cell's own keys. All the subscripts of one
call share 10,000 entries of walking; a dict longer than what is left of them gives nothing. Names are read from the frame's names as
plain text keys, and a namespace of any other kind gives no values. A key that Python finds by equality across types (`d[1]` on a key `True` or `1.0`) gives nothing here,
since only a key of the index's exact type is matched. A missing key, a place out of range or any other index gives nothing for the subscript, and the names
still show. The values are as they are when the call is made, after its arguments ran, not as the call received them: `f(a[i], a.clear())`
gives nothing for `a[i]`. A debugger evaluates any expression it is asked to (VS Code, IntelliJ); here only lookups that run
no code of the cell are made.

## One budget a cell

Every call a client's code makes draws on ONE step budget, the dialect's `STEP_BUDGET` (built 2026-10-23), held by the
client, so it lasts exactly as long as the cell. Each call is already bounded alone: a pipe's regex search is priced on
its input before it runs ([`readonly-exec.md`](../dev/readonly-exec.md), the Halting table) and refused over one
budget's worth. That bounds a call, not a loop: a cell calling `dereference` with a search priced just under the cap
in a loop held the worker's one thread about a second a call until the cell's watchdog, and every other run and tab
with it. So the pipe charges
the client at the dialect's rates (what each stage reads and makes, at 64 characters a step, and what its searches
can cost), and holds each stage to the dialect's `MAX_STRING`. A search or a stage's input past what is left answers
`OverBudget` before it runs; a stage's output is charged once made, so the call that crosses the line has spent at
most one stage past it, and a stage that would build more than `MAX_STRING` (`sed`, pretty-printed JSON) is refused
before it builds. An unpiped read of a stored text and a call's arguments are charged their size too, at the same rate and before the copy, so a loop of either is stopped like a loop of pipes. A call that does no metered work (`config`) still answers. The next cell's
client starts whole. In figures: a stage over a 1 MB text costs about 16k steps to read and as much again for what
it makes, so a cell can pipe such a text about ninety times.

Per cell, not per run: the person approves a cell, or the dialect admits it, one at a time, and the model can only
spend one more cell by making one more call. A budget per run would make a late, cheap cell fail for what an early
one spent. The budget measures the worker's work, never the person's time, so a call waiting on a card spends none.

## The members a Python cell has, and the order the rest are built (2026-11-22)

Shane, 2026-11-22, in the coordinator's session: Python is to get the functions that work in JS, and the work starts
now. The transport is built: a cell's `ml` (`src/python/ml-facade.ts`) sends each call by its dotted name and the
server decides whether the member exists (`membersFor`, `src/sw/sw-ml-wire.ts`). A row here is the record of what a
cell can call; a member is added to the server's table and to this table in the same PR.

**What is not built is a call from INSIDE the dialect** (the packages lane's measurement on the pinned restricted
core, 2026-11-22). The facade's members are `async`, and `Await` is excluded from the Python dialect, so every cell
that calls `ml` today leaves the dialect and is asked. A synchronous member built through JSPI is refused too, as an
attribute of a type the dialect does not admit. So "served" below means served on the wire to a cell the person
approved; the read-only realm's members have no Python caller yet.

| Member | In JS | In a Python cell | Owner and order |
| --- | --- | --- | --- |
| `getModel`, `config`, `models`, `capabilities`, `ps`, `serverTools`, `info`, `schema`, `range`, `dereference` | built | served; reachable only from an approved cell until step 1 below | packages, step 1 |
| `settings` | built | served to a client bound to a run the worker built; reachable as the row above | packages, step 1 |
| `sh.run`, `sh.read`, `sh.put` | built | served to an approved client that a running step of its run opened; never inside the dialect | none |
| `tasks.wait`, `tasks.cancel`, `tasks.tail` | built, isolated world and (`tail` only) the worker's read-only survey ([`ONE_EXECUTOR.md`](ONE_EXECUTOR.md)); not in the JS sandbox | built, synchronous, for a cell of a run the worker built; in the dialect `tail` is served, and `wait` and `cancel` ask | none |
| `vars.get`, `vars.set`, `vars.keys`, `vars.delete` | built, isolated world, the worker's read-only survey and the JS sandbox (which cannot read a table) ([`ONE_EXECUTOR.md`](ONE_EXECUTOR.md), section 4) | built, synchronous, for a cell of a run the worker built; served in the dialect too, where changes are kept when the cell ends | none |
| `view.compile` | built ([`PROVENANCE_TEMPLATES.md`](PROVENANCE_TEMPLATES.md), "Where it is reachable") | served, in both realms, for a cell of a run the worker built, and named in no list of members until the facade has it; rows: `tests/ml-view-wire.test.mjs` | packages, after the worker side |
| `names` | no member (JS has `ml.state`) | NOT built; ruling 99; not the store (`ml.vars`, [`ONE_EXECUTOR.md`](ONE_EXECUTOR.md), section 4), which is a separate member | packages, step 2 |
| `table` | built (#2043) | built, synchronous (2026-11-24; [`ML_TABLE.md`](ML_TABLE.md), "Page callers"); red-team rows: `tests/redteam-python-table.test.mjs`, `tests/redteam-ml-table.test.mjs` | packages, step 3 |
| `fetch` | built | built for an approved cell of a run the worker built, synchronous (PF-1; [`ML_TABLE.md`](ML_TABLE.md), "The member"); a dialect cell reaches the run's fetch cache only once PF-2 admits it; a page-started cell has none | packages, step 3 |
| `current` | built | NOT built and not specified; [`ASYNC_CALLS.md`](ASYNC_CALLS.md) records it as open. Its `tasks` are reached today by the `Detached` error on `sh.run`, `ml.tasks` and the `task` tool | no owner; a spec section first |
| `state` | built (the page heap) | NOT built; [`PYTHON_DIALECT.md`](PYTHON_DIALECT.md) specifies the read, by copy or as a pointer | no owner; after `table` |
| `queryAll`, `a11y` | built | absent: they read the page, and the worker's realm has no page | not planned |
| `chat`, `click`, a credentialed or rendered fetch | built, each behind its own gate | absent; each comes with its consent path ("Per-call asking") | not scheduled |
| `fs` | the read members are #2083 | NOT A MEMBER, by design: Python has the `/files` mount and its own `open` and `os` ([`FILE_ATTACHMENTS.md`](FILE_ATTACHMENTS.md), "Python is not this API") | none |

**Step 1: the facade becomes synchronous and the dialect admits its read-only members** (the coordinator's calls; one PR, before any new member).

- **Every member is synchronous, the old ones included.** The facade blocks on the wire answer through JSPI
  (`pyodide.ffi.run_sync`, captured by the harness before the cell runs), as ruling 77 decided for `table`. One
  spelling for every member and for every cell: a member that is awaited in one place and called plainly in another is
  a trap for the model, and `Await` can never be in the dialect. `await ml.x()` stops working; the error a cell gets
  for it names the plain call. Every model-facing text that shows the `await` form in Python changes in the same PR,
  under the prompt-review rules.
- **The dialect admits the facade by the harness's own type object, never by a name.** An approved cell can define a
  class with the facade's name and leave an instance in the namespace for a later cell inside the dialect; that
  instance is not admitted. Admitted inside: the members of `ML_READONLY_METHODS` that the worker's realm has, and
  `names` once built. Not admitted: `sh.*` and anything gated, which stay with the approved client. This is a change
  to the dialect's data and to no fork source; a change that turns out to need the fork is stopped and brought to the
  coordinator.
- **It is an extension of the dialect**, so it lands with adversarial tests and a re-check of the whole contract
  (halting, failure, the doc), and e4 red-teams it: a look-alike class, a rebound or shadowed `ml`, a subclass, an
  attribute set on the facade, a member name reached through `getattr` or a computed string, a hostile value passed as
  an argument, and the cell's one budget under a loop of calls.

The rules every new member follows (the coordinator's calls):

- **The spelling is the JS one.** A member has the name and the argument order it has in JS, and a keyword where JS
  takes an options object.
- **A member that reads and has no effect does not ask**, once step 1 has landed and the member is in the admitted
  list. Nothing decides this for a Python cell today: `sh.read` is served only to an approved client.
- **A member is gated exactly as it is in JS.** `table` and `fetch` are judged as [`ML_TABLE.md`](ML_TABLE.md) says,
  by the same function the JS member calls, never by a second copy of the rule.
- **What a member answers is scrubbed and capped on the server**, as a tool result is, and charged to the cell's one
  budget ("One budget a cell").
- **`names()`** answers the run's namespace as `{ names: [{ name, type }], total }`, sorted by name, at most 50
  entries, each string one line of at most 64 characters. It reads the run's scope manifest (`python.run-namespace`,
  written when a cell finishes), so it lists the names as they stood at the end of the LAST FINISHED cell: a name the
  calling cell bound is not in it, and the member's one line of description says so. It runs no code of the cell's. It
  is absent for a client with no run, which keeps no namespace. It is not the retired `ml.current.env`: nothing is
  added to a result or to the prompt unless the model calls it.
- **Each member gets a red-team pass** (AGENTS.md, a new `ml.*` member): what a hostile page, a hostile value left in
  the namespace by an approved cell, and a hostile program's output must not get from it.

## Related

- [`PYTHON_DIALECT.md`](PYTHON_DIALECT.md): the first new client, and the reason for the handle and copy rules.
- [`SHELL.md`](SHELL.md): the process host is both a client (CPython there) and a server of its own values.
- [`CURRENT_CONTEXT.md`](CURRENT_CONTEXT.md): `ml.current` was shaped as plain data so that it could cross this way
  ("Python parity constrains the shape").
