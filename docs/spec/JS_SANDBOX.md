# Spec: JavaScript in a run with no page (the JS sandbox, tier 2)

**Status: ACCEPTED (2026-12-09); being built. P1, the engine alone and reachable from no run, is in (`src/js-sandbox/`,
`tests/js-sandbox.test.mjs`).** Shane accepted the engine dependency on 2026-12-09 in the coordinator's session (QuickJS-ng,
the read-only evaluator first and the engine as the fall-through); the coordinator accepted the build plan the same day:
P1 the engine, P2 its host and its `ml`, `fetch` on the wire in packages' lane, the routing rows, then the routing (P3).

Written 2026-12-08: Shane decided on 2026-12-08 (the coordinator's session) that a run
with no tab gets JavaScript with `ml.sh`. It comes in two tiers. Tier 1 is [`TABLESS_RUN.md`](TABLESS_RUN.md)'s: a
detached run is offered `exec`, answered by the worker's read-only survey with no `document`. This file is tier 2: where
an APPROVED script outside the read-only dialect runs when there is no page, and with which `ml`. Facts about the code
were read from main at dc14fb1f; the package figures were read from the npm registry on 2026-12-08. A claim marked
"not checked" was not. The engine dependency below is accepted (above); the figures P1 checked say so.

## What it is

An `exec` in a run with no page whose script is outside the read-only dialect goes to the approval gate as today. Once
approved, it runs in a JavaScript engine compiled to WebAssembly (QuickJS), in a dedicated worker the offscreen document
starts, beside the Pyodide worker. Its `ml` is the facade a Python cell has, over the same wire (`ML_CALL`,
[`ML_WIRE.md`](ML_WIRE.md)). The realm has no DOM and no timer, and **nothing reachable from it makes a request of its
own**: the engine binds no network API, and the one way out to the network is `ml.fetch`, a wire member the service
worker performs and judges as it judges every fetch ("`ml.fetch` over the wire", below). Shane, 2026-12-08: "I think you
do want network in JS because of ml.fetch".

A run ON a tab is unchanged: its approved exec runs in the page's world or an isolated world (`exec-routing.ts`).

## Why here, and not elsewhere

A string of JavaScript must be compiled somewhere. The service worker cannot (MV3 forbids `eval`), and of the realms
the extension has, none that is not a page may compile one either:

| Place | Why not |
| --- | --- |
| the offscreen document (or any extension page), with `eval` | its CSP is `script-src 'self' 'wasm-unsafe-eval'` (manifest.json). Allowing `unsafe-eval` there allows it on every extension page, the sidebar and the settings included |
| a sandboxed page or frame (manifest `sandbox`) | its CSP is `script-src 'self'`, no `unsafe-eval`, and ruling 118 keeps the shipped sandbox CSP as it is |
| an isolated world with no tab | `chrome.userScripts.execute` and CDP both need a tab; opening a hidden tab is a page again, with its own origin and requests |
| `ses` (Hardened JS, already a dependency) | a `Compartment` evaluates through the host's `eval`, so the CSP above refuses it |
| the read-only evaluator in an "approved" mode, in the worker | needs no dependency, but runs only the dialect's syntax: no classes, generators, `break`/`continue`, `throw`, `switch`. Scripts models write use those, and a gap would be a refusal after the person said yes |
| Python only (what main has, once the getFrame repair lands) | Shane's decision is JavaScript |

A JS engine compiled to wasm needs only `'wasm-unsafe-eval'`, which the extension pages already allow for Pyodide,
sqlite-wasm and pdf.js. No CSP changes.

## The dependency (for Shane to accept or refuse)

| | Proposed | Alternative |
| --- | --- | --- |
| Engine | QuickJS-ng (the maintained community fork of Bellard's QuickJS) | Bellard's QuickJS |
| Packages | `quickjs-emscripten-core` 0.32.0 (the TypeScript binding) and `@jitl/quickjs-ng-wasmfile-release-sync` 0.32.0 (the engine) | `@jitl/quickjs-wasmfile-release-sync` 0.32.0 |
| Licence | MIT (both packages; QuickJS and QuickJS-ng are MIT) | MIT |
| The `.wasm` | 528,551 bytes (`dist/emscripten-module.wasm`) | 503,134 bytes |
| Package size, unpacked | the binding 794,874 bytes; the engine 675,582 bytes (checked by P1 from the registry; the Bellard engine's is 649,548) | |
| Engine version embedded | QuickJS-ng v0.12.1 (checked by P1: the package's README and the string in the `.wasm`) | not checked (not taken) |
| Brought in with them | `@jitl/quickjs-ffi-types` 0.32.0 (MIT, 79,995 bytes unpacked, types and constants for the binding), a dependency of both packages at that exact version | |
| npm integrity | engine `sha512-XAX2jjZWWh3M0YaRqi82xMKNW/gkF6mo3MpW3UY2cmVxnQai1JuboVsJQVoLU629iEL4XWvHtO4h5lo7NRnAcg==` | `sha512-BKNDI/TPBfGlLNGYpLrhcDGXmIk4xHm4MRAisOBnOzpXVn9HZWsfmMAc9WMBrAHjvvds6HOikKeaOBKdPdpVrg==` |
| Upstream | github.com/justjake/quickjs-emscripten, release of 2026-02-16 | same |

**The sync build, not asyncify.** The asyncify builds are twice the size (1,075,905 and 1,027,523 bytes) and exist so a
host function can look synchronous to the script. Here every `ml` member is `async`, as `ml` is in every JS realm: the
host hands the script a QuickJS promise, resolves it when the wire answers, and runs the engine's pending jobs. The
script writes `await ml.sh.run([...])`, as it would on a page.

**Why QuickJS-ng over Bellard's:** it is the one of the two with regular releases and current ECMAScript support, for 25
KB more. The ng package embeds QuickJS-ng v0.12.1 (checked by P1). Not checked: the Bellard package's embedded version (not
taken), and the ng fork's release cadence beyond the package dates.

**How it is pinned and shipped.** As `hash-wasm`, `jsqr` and `pdfjs-dist` are: exact versions in `package.json` (no
caret), the lockfile's integrity checked by `npm ci`. `build.mjs` copies the one `.wasm` file next to the worker's bundle,
as `copySqlite` does for `sqlite3.wasm`, and the worker finds it through `locateFile`. Nothing is fetched at run time and
nothing from a CDN; the extension ships the file. A version bump is a PR that changes the two pins together, with this
table.

## Where it runs

- **A dedicated worker, `js-worker.ts`, started by the offscreen document** on the first approved cell, as the Python
  worker is (`offscreen.ts`). It is chrome-free. The offscreen document relays its `ML_CALL`s to the service worker, the
  path Python's ride.
- **One QuickJS runtime per cell.** It is thrown away when the cell has ended: its script has settled, no job is queued
  and no `ml` call of it is open. Nothing a cell leaves behind can meet the next one, which has a runtime of its own.
  Keeping state across cells, as Python's worker-hosted namespace does, is an open question below, not part of this spec.
- **The realm's globals are QuickJS's own intrinsics and two names:** `ml` and `console` (whose `log`, `warn`, `error`
  write to the cell's output). The engine's `std` and `os` modules are not loaded. There is no `fetch`, `XMLHttpRequest`,
  `WebSocket`, `importScripts`, `Worker`, `setTimeout`, `setInterval`, dynamic `import()` of anything (the module
  loader is not set, so it fails), `document` or `window`. `eval` and `Function` exist and compile inside QuickJS,
  which is the engine's own business: they reach nothing the script did not already have.
- **The script is wrapped as an async function body**, as an exec is on a page: its `return` is the result, and a
  top-level `await` works.
- **The step's record carries the script, its output and each `ml` call the cell made**, as a Python cell's does, in
  the sidebar and both exports, with the exact arguments and results beside any pretty view (AGENTS.md, "Showing a
  run"). The script and output are the `exec` step's own arguments and result. The calls are its `cell` facts
  ([`CELL_FACTS.md`](CELL_FACTS.md)): `realm: "sandbox"`, with `wire` kept for this outside cell because its calls
  come from its own client. That lands in P3 with the writer, the routing's call of the sender (ruled 2026-12-14),
  with these rows:
  - end to end, the sidebar log and both exports carry the realm, the wire counts and the raw view;
  - an old record with `worker` or `page` reads the same;
  - an unknown realm from a stored record is dropped, never coerced to `sandbox`.

## Its `ml`

The same facade and the same server as a Python cell: the script's `ml` sends each call by its dotted name over
`ML_CALL`, and the server decides whether the member exists (`membersFor`, `sw-ml-wire.ts`). The worker's client is
opened for the running step and bound to its run, as Python's is (`openWireClient` through the step's grant); nothing
the script says names a run or a step. JS and Python cannot drift on what they may reach, because they reach it through
one table.

| Member | Here | Note |
| --- | --- | --- |
| `sh.run`, `sh.read`, `sh.put` | yes | each call judged when made (`judgeCall("sh", …)`); no opinion raises a nested ask the script waits on; `put` is judged as in [`SHELL.md`](SHELL.md), refused from a remote origin (`PUT_REMOTE`) |
| `dereference`, `range`, `info`, `schema` | yes | the run's pointers only |
| `table` | yes | judged as [`ML_TABLE.md`](ML_TABLE.md) says, by the same function |
| `getModel`, `config`, `models`, `capabilities`, `ps`, `serverTools`, `settings` | yes | as served to a Python client today |
| `current` | no, at first | the wire does not serve it ([`ML_WIRE.md`](ML_WIRE.md): "NOT built and not specified"). Tier 1's survey has it, so a script that only reads it never reaches the sandbox |
| `fs` | no, at first | the wire has no `fs` member (Python has its `/files` mount). Added to the wire, for both clients, as its own step |
| `fetch` | yes, a NEW wire member, for Python and JS together | performed and judged by the service worker ("`ml.fetch` over the wire", below) |
| `queryAll`, `a11y`, `answer`, `click`, `chat` | no | they need a page, or carry their own consent path |

**What `table` reaches (ruled 2026-12-09).** An `ml.table` answer over a `/files/` path is read in the offscreen
document as the run's principal, `run:<run>`: a JS cell reads `/files/` with exactly the reach a Python cell of the same
run has, and no more. As built (P2) it reaches less: an answer that is BYTES (a stored table, any `/files/` file, which
the Python sandbox reads into a DataFrame) is refused as `MlError` `Absent`, because this sandbox has no reader for
Arrow or Parquet. The refusal is made in the offscreen document BEFORE the read (ruled 2026-12-10): the answer's kind
(a stored table, a `/files/` path) is known from the wire's answer, so for a JS cell no store, no file and no secret
form is read, and no byte is posted to the js-worker (`jsTableRefusal`, js-host.ts). The realm's own check of the
answer's shape stays as a second guard. A JS reader for them is its own step (Open).

**One wire map, one sandbox per handle (ruled 2026-12-09).** The offscreen document keeps both sandboxes' wire handles in
one map (`wireByClient`), so the later `ML_ANSWER` serves both. Each entry names its sandbox; a handle already bound to
one sandbox is never bound to the other (that cell runs with no wire), and each side relays a call only on an entry of
its own. An answer therefore never crosses between the two workers even if two handles were ever equal; the service
worker's handles being unique is a second guard, not the only one. The entry is deleted at every end a cell has.
`ML_ANSWER` is answered only to the service worker: a sender with a tab, or from another extension, gets no answer and
reaches no cell.

## `ml.fetch` over the wire

A new wire member, `fetch`, that a Python cell and this sandbox both get: one server entry, one facade table, no drift
between the two languages. Shane, 2026-12-08: "Yeah Python should get a lot of the ml.* things." The Python spelling is
the synchronous form [`ML_TABLE.md`](ML_TABLE.md) already specifies ("The member": `ml.fetch(url, …)`, its answer
entering the run's fetch cache as a `fetch_url` result does); the JS spelling is `await ml.fetch(url, opts)`, as on a
page. Which other `ml.*` members Python gains is the coordinator's separate list, not this spec's.

### The wire shape (ruled 2026-12-08: agreed with `[window-ml packages]`, accepted by the coordinator)

This is the one statement of the shape. [`ML_WIRE.md`](ML_WIRE.md)'s member table gets a `fetch` row in packages'
PR that points here, and nothing else restates it. Packages builds the server member and the Python client; the
sandbox consumes the same member. There is no second server-side form.

It starts from the Python form already specified (ML_TABLE.md "The member": `ml.fetch(url, …)`, synchronous in Python,
its answer entering the run's fetch cache as a `fetch_url` result does) and ML_WIRE.md's one-call message. Nothing in
it is new to either language: the option names and the result's fields are the page's `ml.fetch`'s.

- **Request:** `{ "call": "fetch", "args": [url, opts?] }`. `url` is a string. `opts` holds at most the four fields the
  page's `ml.fetch` reads: `credentials` (boolean), `rendered` (boolean), `format` (`"markdown"` | `"html"`), `fresh`
  (boolean). The server copies those four into a fresh object; any other key, or a wrong type, is `BadRequest`, and so
  is `format` with `rendered: true` if the page refuses that pair (if the page accepts it, the wire does too; checked
  before building). Python
  passes them as keywords (`ml.fetch(url, credentials=True)`), the ML_WIRE rule for an options object; JS passes the
  object.
- **Answer, `value`:** the page's `FetchResult` as plain data (contract-fetch.ts): `url`, `status`, `ok`, `type`,
  `language`, `typeByHeader`, `typeByContent`, `typeByExtension`, `contentType`, `text`, `markdown`, `json`, `schema`,
  `truncated`, `bodyLines`, `redirected`. Differences, all because only data crosses:
  - `table` crosses as the page result's summary only ([`ML_TABLE.md`](ML_TABLE.md), "A fetched table", rulings 82
    and 83): `shape`, `columns`, the `dtypes` labelled as a guess, and the bounded prefix of rows the page result
    already holds. Never the full parse; the result's text names `ml.table("<url>")` for that, as on the page. Python
    hands it over as a plain dict; JS may wrap it in the page's `Table` methods.
  - `valueKey` never crosses: a value-store key is the worker's. In its place:
  - `pointer`: the object `wirePointer()` builds (`{ token, label, size }`, the shape every pointer has on the wire),
    present when `text`, `json` or `table` was cut to cross. The client reads it with `dereference` or hands its token
    to `table`. This is the wire's `pointer` form ("One call, one message") carried as a field, because the result's
    metadata always crosses.
  - **The crossing cap is `WIRE_VALUE_CAP`** (`sw-ml-wire.ts`, 1 << 20 JSON characters), the cap `dereference`
    already answers under. Past it the metadata crosses whole and the bodies are cut.
- **A non-2xx response** is a `value` with `ok: false`, as on the page. Nothing is thrown for it.
- **Errors:** `BadRequest` (arguments), `Denied` (a policy or the person said no, or an unattended run's ask), and
  `Refused` (a scheme other than http(s), a private or local address, a mode this run cannot have, with the reason).
  The texts are `fetch_url`'s, through the scrub.
- **Ask:** no opinion from a policy raises a nested ask on the running step; the client waits.
- **Cache:** a successful default-mode answer enters the fetch cache of the run the worker built that made it, and
  that run's only (`workerFetchCached`), so a later read-only survey of the same URL, in either language, is answered
  without asking. A call with no run caches nothing.
- **Budget:** what crosses is charged to the cell's one budget at its size ("One budget a cell").

- **Performed by the service worker**, by the code the worker-hosted `fetch_url` uses (`sw-fetch-url.ts`,
  `worker-tools.ts`), never by the realm and never by the offscreen document. The request is the worker's; the realm
  gets an answer.
- **Judged as every fetch is**, by the same functions: the fetch mode (`credentials`, `rendered`, `format`), the
  run's policies, the per-call ask when none decides (a nested ask on the running step, [`ML_WIRE.md`](ML_WIRE.md),
  "Per-call asking"), the refusal of private and local addresses and of every non-http(s) URL, the error scrub
  (`sw-scrub.ts`), and registered values served as fakes (ruling 133). A call from the realm is never judged more
  leniently than `fetch_url` is.
- **Privacy mode** ([`PRIVACY_MODE.md`](PRIVACY_MODE.md)): a URL privacy mode covers is refused or gated as
  `fetch_url`'s is, by the same gate, and no covered URL enters the fetch cache or a log in the clear.
- **Nothing is free for being "the page you are on".** With no page there is no current page (`isCurrentPage` has
  nothing to match), so no URL is free on that ground, in any mode, and no `rendered` read is answered from a live
  DOM.
- **`rendered` from a run with no tab: unverified, pinned by a row in the Python fetch PR** ("a rendered fetch
  from a run with no tab asks and, approved, answers"). This spec promises nothing about it.
- **Tier 1 agrees.** The worker's survey keeps its cache-only `ml.fetch` (policy.ts `_fetchCached`): a cached URL is
  answered free, anything else is not answered there. With no page, that goes to the gate and then here, so the
  sandbox is the only place a no-page fetch is made.
- **Red-team scope.** The member is new on the wire, so it gets its own pass: a fetch from the realm must not escape any
  judgement the page path gets (a redirect to a private address, a credentialed mode without its consent, a URL
  smuggled through a hostile `toString`, a scheme other than http(s), the cache answering a different mode, a
  registered value in the URL or the answer, a URL privacy mode covers answered, cached or logged in the clear).

**Secrets.** What the wire serves reaches the script with registered values as fakes (ruling 133), by the server's code,
not this worker's. No registered value crosses to the process host beyond the exceptions already ruled for `ml.sh`.

**One budget a cell.** The client holds the dialect's `STEP_BUDGET` for the wire's metered work, as Python's does
([`ML_WIRE.md`](ML_WIRE.md), "One budget a cell"). A call waiting on the person spends none of it, and none of the
cell's time bound below.

## Bounds

Constants in one module of the sandbox's own (proposed: a `limits.ts` in a new `src/js-sandbox/` folder), each with a row that crosses it and reads the text:

| Constant | Proposed | Enforced by | What the model reads |
| --- | --- | --- | --- |
| `JS_CELL_MS` | 15,000 ms of running time (as `PY_TIMEOUT_MS`) | the engine's interrupt handler, checked by deadline; time spent waiting on an `ml` call is not counted | "The script ran past 15 s and was stopped." |
| `JS_KILL_MS` | 1,000 ms past an interrupt that did not land | the offscreen document terminates the worker | "The script did not stop when asked and its sandbox was ended." |
| `JS_MEMORY_BYTES` | 256 MiB (as the Python dialect's byte cap) | `runtime.setMemoryLimit` | "The script ran out of memory (256 MiB) and was stopped." |
| `JS_STACK_BYTES` | 32 KiB (measured by P1; proposed at 1 MiB): plain recursion runs about 200 frames deep; a deeper stack needs our own build of the engine (Open) | `runtime.setMaxStackSize` | QuickJS's own `RangeError`, as the script would see it: "RangeError: Maximum call stack size exceeded", one line |
| output | `OUTPUT_CAP.exec` (500 by default, 8,000 ceiling) | as an exec today: the rest is held as a pointer | as an exec today |
| the wire | `STEP_BUDGET` a cell | the client | `OverBudget`, as for Python |

**The stack bound is under the build's own C stack (measured by P1).** QuickJS checks its stack against the bound, but a
native recursion (`JSON.stringify` of a deep array, the parser on a deeply nested script, `Array.prototype.sort` calling back)
runs in the wasm build's own C stack. A bound past that stack lets the recursion overrun it before the check fires, and the
module aborts. On the 0.32.0 sync build, 128 KiB and more aborted in `JSON.stringify` and 48 KiB in the parser; 32 KiB held on
every deep native path tried (the row "the stack bound"). The cost: plain JS recursion runs about 200 frames deep at 32 KiB (measured: 200 calls of a one-line function, 165 with a `try` in each). A deeper stack needs a build of the engine with a larger C stack, which no 0.32.0 package ships (Open).

**Three more ends, with their words** (P1; accepted by the coordinator, 2026-12-09):

- A promise nothing can settle: with no job left and the script's promise pending, the cell ends at once, "The script's
  promise never settled: nothing it was waiting for can answer." Once the script has `ml` (P2), a call the wire has not
  answered yet is something that can answer, and the cell waits for it.
- The engine itself failing (a wasm abort, which the stack bound exists to prevent): "The script's sandbox failed and was
  restarted; nothing of the script was kept." The module is not used again; the worker loads it anew for the next cell.
  A promise job chain interrupted by the time bound can end either as the time bound or as this end (the engine's
  teardown assertion fails), and the next cell is clean either way (the red-team rows of part A).
- The engine not loading at all (P2, ruled 2026-12-14): "The script's sandbox failed to start; nothing of the script
  ran.", never the loader's error, which can name a URL or a path; that error goes to the worker's own console. The next
  cell loads the engine anew.
- A result that cannot be read as JSON (a cycle, a `BigInt`, a nesting past the stack, a forged `JSON.stringify`) ends
  with one fixed sentence, "The script's result could not be read as JSON." (ruled 2026-12-09), never an error's own
  message, which can quote the value. The result is written by the realm's own `JSON.stringify` and only PARSED in the
  worker, as data.

**A cell waiting on the person.** `JS_CELL_MS` does not count time spent in an `ml` call, so a nested ask (an `ml.sh`
call or an `ml.fetch` no policy decides) is bounded by its own deadline, not by the cell's. A nested ask ends after
`ASK_WAIT_MS`, or 5 s before the person's `detachedTaskMaxMin` cap if that comes first. It does not end at
`JS_CELL_MS`, which counts running time only: an ask held to 15 s of wall time ended under a cell that was still
alive. An ask that reaches its deadline is answered as declined, and the call throws `Denied` in the script. Row: a
cell whose `ml.sh` call asks and is never answered ends by the ask's deadline, before the cell's kill, with the call
thrown as `Denied` and nothing started.

**A cell's wall time is bounded (ruled 2026-12-09).** The offscreen document counts a cell's ENGINE time from the
worker's marks (`run` while QuickJS executes, `wait` while it waits on an `ml` answer) and ends the worker once that
time reaches `JS_CELL_MS + JS_KILL_MS`, however the script splits it into bursts between calls. Waits are not counted,
but each is bounded by its call's own end (an ask's deadline, a wire call's answer), and a cell makes at most
`STEP_BUDGET` wire calls. So a cell's wall time is at most `JS_CELL_MS + JS_KILL_MS` of engine time plus `STEP_BUDGET`
waits, each within its ask's deadline. The marks are posted by the worker's own code around the engine, never by
anything the realm can call (red-team part B).

**What a cell leaves running.** The engine has no timers, so a promise left behind can move only when an open `ml` call
answers. When the script settles with a call open, the step answers at once with the script's value or error, and the
runtime is kept as one task of the run ([`ASYNC_CALLS.md`](ASYNC_CALLS.md) "(b)", item 3).

- The row ends when no call is open and no job is queued. A promise still pending then can never settle.
- It ends `done`, and its text counts the calls that answered an error: the engine's binding does not report a rejection
  nobody handled. It ends `failed` at a bound, or when its sandbox is lost.
- A kept cell spends what is left of its own `JS_CELL_MS`. Waiting is free. The cap is the person's `detachedTaskMaxMin`,
  from the cell's start.
- At most `JS_KEPT_MAX` (2: a placeholder with no measurement behind it, and no setting yet) runtimes are kept a run. Past
  it, what the cell left is cancelled at its return and the result says so.
- Its calls stay on its own client, with the same step budget, and are judged when made. An ask of one is the task's.
- A turn's end and its Stop leave a kept cell running. A cancel, the cap, the session's release and a service worker
  restart end it. A cancel disposes the runtime, so it reaches every promise of the cell, and undoes no call already made.
- A script stopped by a bound keeps nothing.
- In Jupyter a promise or task left by a cell runs on in the kernel and belongs to no cell. Here it stays a task of the
  cell, because a row, a cancel and an approval need an owner.

## What the red-team pass must show

A new execution surface: a separate agent writes these as tests that fail first.

- **No request of its own.** Every global of a fresh realm is enumerated against an allow-list; `fetch`,
  `XMLHttpRequest`, `WebSocket`, `importScripts`, `Worker`, `import("https://…")` and `new Image().src` are absent or
  fail; nothing reaches the offscreen document's network log during a cell. A request made through `ml.fetch` appears
  in the service worker's, judged.
- **`ml.fetch` is judged as `fetch_url` is**: the list under "`ml.fetch` over the wire".
- **No escape to the host worker.** A handle the host passes in (a promise, a returned object) cannot reach the host's
  functions or globals; prototype tampering in the realm (`Object.prototype`, `Promise.prototype.then`) changes nothing
  the host reads; a hostile `toString`/`valueOf`/getter on an argument is never called by the host (arguments are
  copied to plain data before they cross, as the survey's are).
- **The wire's binding holds.** The script cannot name another run, another step, or another client; a call after the
  cell ended is refused.
- **Secrets stay fakes**, through every member, and through what a program printed and the script read back.
- **The bounds hold** under each shape: a tight loop, an allocation loop, deep recursion, a promise chain that never
  settles, a loop of cheap `ml` calls (the wire budget), and output past the ceiling.
- **Nothing outlives the cell:** a second cell sees none of the first's globals.
- **A run with no page never reaches a tab** on any route (tier 1's rows, re-run with the sandbox present).

## The text

The model's and the person's words come to the coordinator before the PR that carries them; the model's are a
prompt-budget item ([`PROMPT_BUDGET.md`](PROMPT_BUDGET.md)).

- **The model, a run with no tab** (`NO_TAB_CONTEXT`, sw-run-start.ts), replacing tier 1's clause (`noTabExecClause`,
  no-tab.ts), and in the resumed-with-no-tab note where tier 1 puts that clause, in both `autoApproveReadonly` settings.
  As built (P3; it supersedes the draft this section first proposed), with `ml.sh` named only when the run is offered it:
  - on: " `exec` runs with no `document`: a read-only script that reads the run's own context, its pointers, files
    (`ml.fs`) and `ml.sh` runs without asking; anything else that needs no page runs once the person approves, in a
    sandbox whose `ml` has `ml.sh`, `ml.fetch` and its pointers."
  - off: " `exec` runs with no `document`, once the person approves: a read-only script reads the run's own context, its
    pointers, files (`ml.fs`) and `ml.sh`; anything else that needs no page runs in a sandbox whose `ml` has `ml.sh`, `ml.fetch` and its
    pointers."
  - "that needs no page" is there because a script that reaches for the page runs nowhere: it reads C2, below, approved
    or not.
- **C2**, for a script that needs a page (before any gate; one outside the dialect counts when it uses `document`,
  `window` or `location`, `PAGE_NAMES` in no-tab.ts): "Error: this run has no tab, so a script here has no
  `document` or page, and `exec` runs only scripts that use neither. Use `python_exec` for anything else. The person can
  bring this session to a tab." (the `python_exec` sentence only for a run that has it). A cell that stops reads its fixed
  sentence (`JS_BOUND_TEXT`), its printed lines first under `console:`.
- **A script that uses a name the sandbox lacks** (`SANDBOX_LACKS`, no-tab.ts: `URL`, `Intl`, `setTimeout`, `atob` and the
  rest of what a page has and QuickJS does not), when it is outside the dialect: "Error: this run has no tab, so this
  script would run in a sandbox that has no `URL`. Nothing ran. Write it without `URL`. Or use `python_exec`." (the last
  sentence only for a run that has it). Several names are listed, five at most and the rest counted, and it then says
  "Write it without them." It reads this before the gate, since the approved script would fail; with
  `autoApproveReadonly` off it reads it after the approval, as C2 does. A read-only script never runs in the sandbox and
  is unaffected. The names, and C2's three, are read from a parse: one the script declares or assigns, a property, a
  string and a comment do not count, nor does a name whose `typeof` the script asks (test for it with `typeof`). A name
  reached through `globalThis` (`globalThis["URL"]`, `globalThis.document`) is not seen: that script asks and then fails
  in the sandbox. A use inside `try` counts. A script that uses both a page name and a lacking name reads C2 alone. A
  script that uses a name kept by an earlier exec reads that name's own refusal first.
- **exec's description** is unchanged. It speaks of the page; the start line above is what tells a run with no page.
- **The person's card** for an exec in a run with no page is the exec card as today, showing the script. The start
  card's line "Run code on this page" (tool-registry.ts `cardLine`) is not changed: only a page-started run's start card
  draws it, and such a run always has a tab, so a no-page line would never be shown (dropped in P3, ruled 2026-12-15).

## What happens to tier 1's refusal

Tier 1 as built (`detached-exec`, move-run's branch at e9ce3147, not merged when this was written) answers a no-tab
`exec` through one function, `noTabExecAnswer` (no-tab.ts), by the survey's outcome:

| Outcome | Tier 1 | With this built |
| --- | --- | --- |
| answered (inside the dialect, no page read) | the survey's value | unchanged: the sandbox never sees it |
| needs-page (the script reaches `document` or another page member, or is outside the dialect and uses `document`, `window` or `location`), or `world: "page"` | C2, "this run has no tab, so a script here has no `document` or page …" | unchanged, BEFORE the gate (ruled by the coordinator, 2026-12-09): no realm without a page has a `document`, so asking the person would ask about a script that cannot work |
| out-of-dialect (not read-only, reaches no page name: `JSON.parse = null`, `eval`, a C-style `for`) | C3, "… and this one is not: <reason>. Use `python_exec` …" | goes to the approval gate; approved, it runs here; denied, nothing runs |
| out-of-dialect, reaches no page name, and it uses a name the sandbox lacks (`new URL(…)`) | C3 | refused BEFORE the gate, naming the names ("The text", above) |
| any exec with `autoApproveReadonly` off | C4, "… \"Auto-approve read-only exec calls\" is off in Settings …" | every exec goes to the gate; approved, a script inside the dialect is still answered by the survey, anything else runs here |
| held, threw, declined | C2 | unchanged, before the gate (the same ruling); held and threw are not reachable with no tab today (pinned on the pure row only) |

**With `autoApproveReadonly` off** (ruled 2026-12-09), every exec asks first, and after the person approves, the survey's
classification still runs: a script inside the dialect is answered by the survey, a needs-page script gets C2 without
running, one that uses a name the sandbox lacks is refused without running, and anything else runs in the sandbox. A row
pins the approved needs-page case.

C3 and C4 are retired in the same PR, with the tier 1 rows that pin them replaced by rows pinning the gate and the
sandbox. C2 stays, and its pointer to `python_exec` stays true. The start clause (`noTabExecClause`, which names `ml.sh`
only when the run is offered it) is replaced by the one under "The text".

## Rows (written first, by the finder lane)

- The routes: a no-page exec inside the dialect is answered in the worker (no sandbox started); outside it, approved,
  it runs in the sandbox; denied, nothing runs; with `autoApproveReadonly` off, every exec asks.
- The `ml` members above: each served one answers; each absent one fails with the wire's own code.
- Each bound, crossed, with the text the model reads.
- A cell waiting on an ask that is never answered ends by the ask's deadline, before the cell's kill ("Bounds").
- The red-team list above.
- An UPGRADE row: a session saved by tier 1 with a refused exec in its history resumes and its next exec takes the new
  route.

## Open

- **`ml.table` bytes in JS.** A stored table or a `/files/` file answers Arrow or Parquet bytes, which the JS sandbox
  refuses (`Absent`). Reading them needs a reader in the realm, or the offscreen document answering rows for a JS cell.

- **A deeper stack.** 32 KiB allows about 200 frames of plain recursion. Raising it needs the engine built with a larger
  C stack (emscripten's `STACK_SIZE`), which is a build of our own rather than the npm package: the Pyodide core's kind of
  recipe ([`docs/dev/pyodide-build.md`](../dev/pyodide-build.md)). Worth it only if real scripts meet the bound.

- **State across cells.** Python's worker-hosted run keeps one namespace; this spec keeps none. Whether a JS run wants
  one is [`REPL_STATE_SLOT.md`](REPL_STATE_SLOT.md)'s kind of question and is not decided here.
- **A run on a tab.** Whether an approved exec that names no page member should run here rather than in a page's
  world is not proposed: it changes what a page can observe and what a script can reach on a tab.
- **`ml.current` and `ml.fs` over the wire.** Each is a wire member first, for Python and JS together, with its own
  section in ML_WIRE.md.
