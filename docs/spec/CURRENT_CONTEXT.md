# Spec: the model reads its own context (`ml.current`)

**Status: the READ half is built and reachable** (written 2026-10-05; built 2026-10-06, #380). The snapshot
(`current-context.ts`), the loop recording each message (`agent-loop.ts`, `contextSink`), the dialect reading it in
a WORKER realm (`readonly-exec.ts`) and the worker-side evaluator (`sw-readonly.ts`) exist and are tested
(`tests/readonly-current.test.mjs`). The host calls that evaluator first in `sw-run-host.ts`'s `tryReadonly` since the
site-access work's slice 2 part 1b (#410); the system prompt names it behind `selfIntrospection` (#435); the contract
type is `MlApi.current` (`contract.ts`); `ml.current.runtime` landed in #616, `ml.current.env` in #508 and `ml.current.client` in #624, and `policies` and
`tasks` ([`ASYNC_CALLS.md`](ASYNC_CALLS.md)) are members too (`current-context.ts`). `mounts` (2026-12-08) is the folders a run's
tools see, read only for a script that names it and kept out of the system prompt's signature (ask-only):
[`FILE_ATTACHMENTS.md`, "Space and mounts"](FILE_ATTACHMENTS.md#ml-current-mounts). Python has no `ml.current`. Where the build departed from the first
draft of this document, the section says so and why. `ml.current.presence` is PROPOSED (decided 2026-12-14, not
built): "Where the person is now". `ml.current.sessions` and `ml.current.sessionRows` are PROPOSED (decided
2026-12-15, not built): "The person's other sessions".

This is the first step of [`AGENT_COMPACTION.md`](AGENT_COMPACTION.md) — the model deciding what in its own history
it no longer needs — and it is deliberately only the step that cannot break anything. Everything here is read-only.
The write half is that document's, and the whole point of the decisions below is that adding it later does not
require redesigning this.

Related: [`COMPACTION.md`](COMPACTION.md) (the harness deciding a session is too long, a different actor),
[`POINTER_VALUES.md`](POINTER_VALUES.md) and [`TOOL_TOKENS.md`](TOOL_TOKENS.md) (how a large value is addressed
instead of copied), [`READONLY_EXEC_SPEC.md`](READONLY_EXEC_SPEC.md) (the dialect this is reached from).

A run a page built has no `ml.current`. Its prompt does not name it, its `agent_api_docs` does not serve it, and a script
that names it reads one sentence (`noCurrentText`, `src/ml/ml-member-tools.ts`) with no card. A script that reaches it
under another name reads the same sentence or `undefined`, and may ask first. A hand-over to the worker does not give the
run one: what decides is who started it (`readsCurrent`, `src/sw/sw-runs.ts`). The page's `selfIntrospection: true`
changes nothing.

## What it is for

A model cannot see its own context. It can be told things about it — the orientation lines already report the
context window, and `chat_metadata` reports token counts — but it cannot ask. Two kinds of question are unanswerable
today and both come up constantly:

- **When.** Wall-clock times and the gaps between them. A model has no idea whether the page it read was read ten
  seconds or forty minutes ago, whether the person went away between two turns, or how long it has been working.
  This is the single highest-value field precisely because it is the one the model cannot author or infer.
- **How big each part of it is**, and whether that size is a real count or an estimate. This is what makes
  self-compaction actionable at all, which is why it belongs in the READ half rather than waiting for the write
  half. (Which messages the cap is about to DROP is a further question, deliberately left open.)

## The shape

```js
ml.current.run        // { id, model, backend, step, maxSteps, startedTs } — which run this is; step (1 on a turn's first call), maxSteps and startedTs are THIS turn's
ml.current.messages   // `NeutralMessage[]` verbatim but for registered secrets' values — the exact array `ml.step()` takes, system prompt first, as of the exec reading it (its own call in, its result not)
ml.current.meta       // a PARALLEL array, same length and order: what we KNOW about each message
ml.current.log        // this run's execution log: records, carrying `.text` for ml.pipe
ml.current.debug      // { userWatches: [{ expression, note?, value | error }] }: watches the person shared (worker-hosted runs); a note is their question
ml.current.env        // this run's environment: page approved, isolation available, where an exec would run (sw-current-env.ts)
ml.current.runtime    // what the runtime this run executes in can do (below, "The runtime and the client")
ml.current.client     // who sent the latest user message, and what they can do and see from there (meta[i].client: each one's)
ml.current.usage      // what this turn's model calls cost, each figure true or null (below, "Usage and focus")
ml.current.focus      // { where }: where the person is when not on the run's tab; only for a script that names it
```

Five decisions make it survive the write half. Each is the non-obvious choice.

### 1. `ml.current`, not `self.current`

`self` is on the dialect's DENIED identifier list, beside `window`, `globalThis`, `parent` and `top`
(`DENIED_PROPS`, `readonly-exec/policy.ts`), because `self === window`: it is a realm escape in every other JavaScript context. Giving that
one name a second, safe meaning inside the dialect is a trap for everyone who reads or extends it afterwards, and it
would mean the deny list no longer reads as "these are the ways out".

`ml` is already the run-bound facade. `ml.answer` curates the run's answer set and `ml.dereference` reads a `@tool:`
pointer, both resolving against *the run currently executing a tool* and both throwing outside one (`tool-exec.ts`).
`ml.current` is the third member of a family, not a new concept — and it inherits the sentence that matters:
**the binding, not a permission check, is what scopes it.**

It also unifies with the Python half: the standing idea is a run-bound `ml` facade inside Pyodide, and `ml.current`
is then the same name reaching the same thing from both languages.

### 2. Stable ids, from day one — but in `meta`, never on the message

Array position is the obvious address and the one that breaks under mutation: drop message 3 and every index a
model is holding means a different message, silently. So an id exists from the start, minted the way `@tool:` ids
are (`token-id.ts`: payload plus a check character), and a stale or hallucinated one fails the check rather than
addressing a real message by accident. Retrofitting an address later is a breaking change to a contract the model
has already learned.

It lives in `meta[i].id`, NOT on the message. An earlier draft put it on the row, which was the one place derived
data leaked into the wire shape — and decision 3 exists to stop exactly that. Within a snapshot the index IS a
valid address, because the snapshot is one instant; the id is what carries identity ACROSS a filter, a later read,
or a mutation, which is the only thing position cannot do.

### 3. `messages` is the wire; `meta` is what we know — and they stay apart

`ml.current.messages` is `NeutralMessage[]` and nothing else: the same objects `ml.step(messages)` takes and
`ml.agent`'s own loop holds, with no field added, nothing capped and nothing renamed. A doctored copy would be
worse than no copy — a model reasoning about its context from a report ABOUT it is wrong in ways it cannot detect,
and code written against the doctored shape would not fit the function that consumes the real one.
`meta` is everything derived. Merging them reads better and is wrong: `messages` is what later becomes writable, and
a row carrying its own `ts` invites writing a false one. The entire value of the timing fields is that the model
cannot author them.

So: `meta` is read-only permanently, including after the write half lands. Same object graph, two trust levels, kept
apart by shape rather than by a rule in a document.

### 4. Writing to `messages` THROWS; `meta` hands back a copy you own

The two halves differ in write semantics, not only in content, and the rule is: **throw where a write will one day
mean something; copy where it never will.**

`ml.current.messages` is read-only and writing to it throws. Not because writing is dangerous today — it would be
discarded either way — but because assignment to a message is exactly what the write half will eventually MEAN.
Handing back a silently-discarding copy would teach the model that editing its context works, when nothing happened;
it would then be right about the syntax and wrong about the effect, and there is no error anywhere to tell it apart.
A throw is loud now and becomes the real operation later, so nothing learned here has to be unlearned.

A model that wants to work the messages as data has to copy them, and **the dialect cannot give it a deeply
mutable copy today**. That is measured, not assumed (`tests/readonly-exec.test.mjs`):

```js
const i = await ml.info();  i.compute = {};        // OK — the facade built this value for this call
const c = { ...i };         c.mine = 1;            // OK — the copy is the script's own object
c.compute.supported_gpus.push(x);                  // REFUSED — the spread carried it by reference
JSON.parse(JSON.stringify(i)).compute.a.b = 1;     // ALSO REFUSED — own() does not recurse, for any source
```

`own()` marks the value it is handed and does not recurse, for every source — an `ml.*` result, a spread, and a
`JSON.parse` result alike. So the top level is writable and nothing below it is, by any route.

That is exactly the guarantee this spec wants for `messages`, and it comes for free: a nested write is refused at
the depth where the alias is, loudly, instead of silently editing something the script did not create. **It is also
what stops the clone-and-edit workflow from working**, and those are the same rule, so one cannot be kept without
the other unless the rule is narrowed.

**Dependency, to be decided before building:** making a `JSON.parse` result owned RECURSIVELY would make the deep
copy usable, and it is narrowly safe in a way the general case is not — `JSON.parse` can only produce fresh plain
objects, arrays and primitives, so there is provably no live page object anywhere in its result to launder. No
other source has that property, which is why this is a change to one branch rather than to `own()`. Per AGENTS.md
it would owe adversarial tests of its own. Until it is made, the honest advice to a model is to rebuild what it
needs at the depth it needs (`msgs.map(m => ({ role: m.role, content: m.content }))`) rather than to clone.

`ml.current.meta` is the opposite case and gets the opposite treatment: a fresh array per read, which the
dialect marks owned, so the script may write to it — to the same one-level depth as everything else above, which is
why `meta` is specified FLAT (see the table) rather than as a nested record. It can afford that because `meta` is never going to be writable — it is derived provenance, and the
whole value of the timing fields is that the model cannot author them (decision 3). There is no future operation for
an assignment here to collide with, so the convenient thing is also the safe one. Annotating a working copy of the
metadata is the natural way to plan a compaction, and a frozen record would throw part-way through that and drop a
reading script out of dialect and into the approval gate.

Keeping `meta` flat is what makes that enough: with no nesting there is no second level for the ownership rule to
refuse, and annotating a working copy — the natural way to plan a compaction — just works.

### 5. It is read from the DIALECT, never from a tool that dumps

Reading your context into your context is a quine that grows. A tool returning the messages array would double the
context in one call, on the path whose whole purpose is usually to save it.

Inside `exec` (and later `python_exec`) the model's filter and slice run OUTSIDE the context, and only the result
lands in it. A survey over three hundred records costs whatever the model chooses to return.
Anything genuinely large is addressed rather than copied, through the value store and a `@tool:` pointer, which is
the machinery that already exists for exactly this.

## It is all RESOLVED UP FRONT, so the whole facade is synchronous

Every member is a plain value — two arrays, a record and a string. Nothing here is a call, nothing returns a
promise, and nothing needs an `await`.

That follows the house pattern rather than inventing one. `@tool:` pointers are resolved before a line of the
script runs — the macro pass is lexical, so every handle the source mentions is known in advance, `exec` awaits
them all in one `Promise.all` before evaluating, and `ml.dereference` is "an ordinary synchronous read for the
duration of the call" (`pointer-macro.ts`). The reason given there is the one that applies here exactly: a model
that writes `@tool:abc.length` gets a length, where against a promise it would get `undefined` and no error —
"which is exactly the plausible-wrong-answer shape this codebase keeps designing out". `ml.current.messages.length`
on a promise is that same silent `undefined`.

**Where it is read: in the WORKER, never evaluated on the page.** The first draft resolved the snapshot up front and shipped it
to the page, where a delegated `exec` ran, and scanned the source per member so as not to put the context on the wire
for nothing. The site-access work showed why that was wrong rather than merely costly: the page is the realm a
hostile site controls, and a read-only survey auto-approves, so a prompt-injected one would carry the run's whole
context (other origins' content, the system prompt) into it with no human asked. So a survey is evaluated in the
service worker FIRST, where the context is local and nothing crosses at all, and only a survey that reaches for the
page is retried there. The two realms have disjoint capabilities (`docs/dev/readonly-exec.md`, "Two realms"):

- the worker has the run's context and no page: any route to the page raises `NeedsPage`, and the host retries there;
- the page has the DOM and no run context: `ml.current` is a refusal there (not `undefined`, which would make a mixed
  survey evaluate to a plausible wrong answer);
- so a survey that needs both is refused on both sides and reaches the human, whatever order it touches them in.

**What that does NOT do, measured (2026-10-06, `demo/ml-current-e2e`).** It keeps the snapshot from being EVALUATED in
the page, and the page is never asked to run a survey that reads the run. It does not keep a survey's RESULT off the
page: what a survey returns is a tool result, and goes where every tool result goes, which today includes the debug
stream relayed through the page's own window (`__mlDebug:agent-step`, carrying the panel's copy, not just the model's
500 characters) in every `debugMode`, and the run's response to a page that started the run. A prompt-injected survey
returning `ml.current.messages.map(m => m.content).join()` is a plain string, so the print boundary does not touch it.
The same channel carries every other tool result already, so it is not new here; closing it is the site-access work's,
and until it is closed this realm is a necessary half, not the whole protection.

**What the snapshot carries** is the real messages, bodies included, because that is the point (decision 3), as a
COPY made when the survey runs, so nothing a script does reaches the loop's own array. The copy is made only for a
script whose source says `current`. That is a cost decision and nothing more: a script that reaches the member by a
computed key finds it absent, which in the worker defers to the page, where it is refused, so it reaches the human.

Combining the two is then the obvious code, and works inside a callback because everything is sync — the dialect
allows a sync read inside a `.map`/`.filter` and refuses an async one (`tests/readonly-exec.test.mjs`), so this
distinction is what decides whether the natural join runs or escalates to a human:

```js
const meta = ml.current.meta;
const stale = ml.current.messages
    .map((m, i) => ({ m, meta: meta[i] }))            // zip by index: same length, same order
    .map(x => ({ ...x, size: x.meta.tokens ?? x.meta.estimatedTokens }))   // one of the two, never both
    .filter(x => x.size > 500 && x.meta.ageMs > 10 * 60_000)
    .map(x => `${x.meta.id} ${x.m.role} ${x.size}t ${Math.round(x.meta.ageMs / 60_000)}m ago`);
```

Resolving up front also makes the facade a SNAPSHOT for free: every row and every record describes the same
instant. A run advances while a survey is being written, and a join whose halves were fetched separately could pair
a message with metadata from a later step and be wrong with nothing to report it.

**The JSDoc on the contract type carries this example**, because `agent_api_docs` lifts contract JSDoc verbatim
into what the model reads, and the join is the part worth showing. It belongs on `meta` itself as well as on the
facade, since that is where `agent_api_docs --member` lands.

**Do not add the contract type before the implementation.** The generator advertises whatever is in `contract.ts`,
so a type landing early would put a method in the model's own API reference that throws when called, with no way
for the model to tell "not built yet" from "refused".

## What `meta` carries

First set, in rough order of how much a model can do with it. All of it is derived from events the run already has.

| field | why it is there |
| --- | --- |
| `id` | the STABLE handle (decision 2), minted like a `@tool:` id with a check character. It lives here rather than on the message because the message is the wire shape and nothing derived belongs on it; within a snapshot the index already addresses a row, and this is what carries identity across a filter, a later read, or a mutation |
| `ts`, `ageMs`, `gapMs` | wall clock; how long ago that was, at the snapshot's instant; and the GAP since the previous message (a long one is someone going away between turns). Pre-computed, since a model doing arithmetic on two stamps pays tokens to get it slightly wrong. The first draft had one `sinceMs` that its table defined as the gap and its own example used as the age; these are both, under names that cannot be confused. Null for history carried in from an earlier turn, whose moment of arrival is gone |
| `surface` | where a user message was typed (`PromptSurface`, contract-run.ts) and what that implies: whether anyone can see the page. Already recorded per message |
| `tokens` or `estimatedTokens` | the size of THIS message — what compaction would actually reclaim — under a name that says WHICH KIND of number it is: `tokens` where the engine's count measures it, `estimatedTokens` where nothing did and it falls back to ~chars/4. Exactly one is present, so a size is `tokens ?? estimatedTokens`. The precedent is `RunStats.genBasis`, which carries the same distinction for timing "so a surface can be honest about what the rate measures". It was `tokens` plus a `tokensBasis` label until 2026-10-09: a real model (DeepSeek V4 Pro) summed the bare `tokens`, never read the label, and called the total exact, so the kind moved into the name (Shane's call). That rename is the one non-additive change this shape has had, made while nothing outside a model's own scripts read it. **Counted only when the turn produced no reasoning**: the completion count is the whole generation, reasoning included, and reasoning is re-sent only to an endpoint that asked for it (`ml_wants_reasoning`) and only on a tool-call turn, so for a thinking model it would overstate what compacting the message reclaims. A model whose reasoning is hidden entirely cannot be told apart and is counted |
| `images` | how many images the message carries, which `tokens` does NOT include: an image's cost depends on the model, and estimating a data URL by its characters would be wrong by orders of magnitude. Added in the build |
| `step`, `seq` | which step produced it, so a message joins up with the transcript, the exports and a `@tool:` pointer |
| `tool` | the tool a tool-result message came from |
| `truncated` | whether the tool output in this message was ALREADY cut before the model ever saw it (`resolveOutputCap`), so it does not reason about an ellipsis as though it were data. Nothing in `ml.current` cuts anything — this records a cut that happened upstream |

## The log

`ml.current.log` is the model-facing read of the execution log (`run-log.ts`, `docs/dev/run-log.md`), merged here
because it answers the same kind of question: what happened to me that my transcript does not say — the tab that
was discarded and reloaded, the CDP attach that was refused. The gate and the hazards are already written in that
document and are not re-decided here.

It is resolved up front and read synchronously like everything else on `ml.current`, and it is the clearest case
for scanning PER MEMBER rather than for the facade as a whole: a script that wants message times has no use for the
log, and one that wants the log has no use for the message table. Both are capped — `PER_RUN_CAP` records, N small
message records — so either is cheap to ship and neither should be shipped to a script that never names it.

**It is an array of RECORDS, not rendered text.** Each is the log's own record, narrowed to what a model can act on
— `ts` (the log's `t`, renamed so a time is spelled one way across `ml.current`), `subsystem`, `kind`, `reason`,
`detail`, with null for an absent one — and never `key`, which the housekeeping log withholds from a page that did not
report the event, nor `tab`/`origin`, which say who REPORTED it. Filtering is ordinary dialect code and needs no
query language and no new methods:

```js
const log = ml.current.log;                        // plain data, like the rest of the facade
log.slice(-20)                                     // the last twenty
log.filter(r => r.subsystem === "page")            // one subsystem
log.filter(r => r.kind === "discarded" || r.kind === "unreachable")
log.filter(r => r.ts > Date.now() - 60_000)        // the last minute
```

Records rather than a string, for three reasons. The dialect's array methods are already there, so a string would
mean inventing a grep where `filter` exists. A regex over rendered text would match the rendering — the column
layout and the human wording — rather than the facts, so the log's presentation could not change without breaking
scripts written against it. And `kind` is a closed vocabulary that the log's own sanitizer enforces
(`sanitizeRunReport` silently drops a record whose `subsystem`/`kind` is not a lowercase slug), which is exactly
what makes an equality filter reliable and a substring search a guess.

### The text form travels WITH it, as `log.text`

`ml.current.log` is one member, not two. It is an array of records that also carries `text`: the same log as
greppable lines, generated from those records by one pure function at snapshot time, so there is nothing to keep in
sync and no second member to discover.

```js
ml.current.log.filter(r => r.kind === "discarded")      // records, for deciding
ml.pipe(ml.current.log, "grep discarded | tail -20")    // text, for scanning
```

Both of those work, measured rather than assumed. The second needed one change, and it was not where this document
first said: `ml.pipe` was not in the read-only dialect at all, so the claim that it "works today" was wrong. It is now
(#375, under bounds of its own), and nothing about the log had to change for it:

- `Array.isArray` is true, and the dialect decides kinds STRUCTURALLY rather than by constructor
  (`kindOf`, `readonly-exec/policy.ts`), so it is an ordinary Array there: `filter`/`slice`/`map` are allowed, it is a writable
  target, and no new kind has to be registered in a `kindOf` that defaults to deny. That is what keeps this a data
  shape rather than a dialect extension owing its own adversarial tests.
- `mlPipe` already unwraps an object carrying a `.text` string — that is what "or a fetch result" means in its
  error — and it reads that BEFORE its array check, so an array with a `text` property pipes while a bare array
  still throws the same steering error it throws today.

In Python the same thing is a `list` subclass with a `text` attribute (and `__str__` returning it), which is
ordinary there — so the earlier claim that parity ruled this out was wrong twice over, and this is the shape that
makes the point moot rather than argued.

**The principle, since it is the second time this has come up:** two members for two different things (`messages`
is the wire, `meta` is what we know about it — and they must not merge, decision 3), one member for two VIEWS of
the same thing. `log` and `logText` were the second case dressed as the first.

The array is already bounded — `PER_RUN_CAP` records per run — so "the whole log" is a known, small quantity and
`slice(-n)` is the only recency control needed. If a model wants the human rendering (to quote it in an answer), it
builds that from the records; `housekeepingText` is a UI renderer with marks and column widths and is not part of
this contract.

## The kernel variable inspector shows the same objects

[`STATE_INSPECTOR.md`](STATE_INSPECTOR.md) is that panel's spec. It adds members to this shape (`init`, `input`,
`pointers`, `subagents`, `debug.userWatches` and others) and gives every member an AUDIENCE. A `model` member is in
`ml.current`. A `human` member (the mailbox, today) is in the panel only, because this document's invariant forbids
the model anything it was not already given.

The right-dock "kernel state" panel — the unbuilt half of the pair whose other half is the execution log
([`../dev/run-log.md`](../dev/run-log.md)) — is a VIEW of this shape, not a second description of it. One surface reads it as data, the other draws it. That has a
consequence for the contract: every value here must be plainly serializable and renderable, which is another reason
the shape is JSON-shaped data plus explicit calls, with no getters that do work and no live objects.

## Python parity constrains the shape, not the bridge

The same interface must be expressible in Python; how it crosses does not matter. In practice that rules out:
getters that look like properties but perform I/O, Proxies, array methods AS the API, and any distinction between
`undefined` and `null` carrying meaning. `ml.current.messages` and `ml.current.meta` are both lists of dicts. Absent is one value, spelled one way.

## The spam problem is solved at the PRINT boundary, not in the data

The system prompt is the case that forces this — around 3.2k tokens, re-sent every turn, the largest single thing
in the context and the one a model can least act on. An earlier draft capped it inside `messages` and put the full
text behind a separate call. That was the wrong trade: it is decision 3 again, and losing it costs more than the
spam does. A model reasoning about its context from an abridged copy is wrong in ways it cannot detect, every total
it computes is off by the part that was removed, and `ml.step(ml.current.messages)` stops being a thing that works.

So `messages` is complete, and the abridging happens where the cost actually is. **Holding the context costs
nothing; PRINTING it is what spends tokens**, because `console.log` from `exec` is what reaches the model as the
tool's result. `console.log(ml.current.messages)` therefore renders abridged — per message the role, the size, and
a short preview — and anything a model wants in full it prints by naming it
(`console.log(ml.current.messages[0].content)`), which is an explicit act over honest data rather than a shape it
was handed.

That is the house pattern rather than a new one: `IMG_PREVIEW_CHARS` (token-pipe.ts) shows "enough to identify the
media type, far short of flooding the context" of a base64 image, and the output caps (`UI_OUT_CAP`,
`resolveOutputCap`) bound what a tool result carries. All of them cut at the boundary where text reaches the model,
none of them change the value underneath.

**A view must say it is one.** Every print that differs from the value carries a note saying exactly what was
replaced, in JSONPath relative to what was printed (`$[0,3].content REPLACED by virtual $[0,3]['chars','preview',
'abridged']`), placed after any clip so the cut cannot remove it. The note is generated from a diff of the printed
object against the value, never written by hand, so a later substitution cannot ship without one. A reader is told
only about the part it received (a note about a row past the model's cut would describe something it never saw), and
a note stays one line however many places it covers (runs become RFC 9535 slices; past eight places it names the
first and gives the count).

It also generalises where a cap on `messages` would not. The rendering is keyed to SIZE, so a screenshot-bearing
tool result or a fetched page abridges the same way the system prompt does — and a rule keyed to "is this the
system prompt" is a special case the next large thing walks straight past.

**Considered and rejected: a String-like wrapper** whose `toString()` shows the first N characters and which needs
`.toFullString()` for the rest. Not because Python could not express it — it could, with `__str__` on a `str`
subclass, and the same objection was made and withdrawn for the log. Two things that do hold: a value that is a
string AND carries behaviour needs a kind registered in the dialect's `kindOf`, which defaults to deny, so it is a
dialect extension owing adversarial tests rather than a data shape; and it protects the wrong path, since
`JSON.stringify` unwraps a String object to its full primitive and serializing is how a model actually spends its
context. Abridging the PRINT has neither problem, because it touches no value at all.

Note the difference from `log.text`, which IS a wrapper of a sort and is kept: that one adds a property to an
ordinary Array, so it stays structurally a plain value the dialect already understands. A String subclass is not
structurally a string in the same way, which is the line between the two.

## The runtime and the client (agreed 2026-10-12; both built)

Two questions a model cannot answer today, and both change what a good answer looks like. **Where am I running**: can
this runtime open tabs, take screenshots, keep the session, run Python, call a utility model? **Who is talking to me,
and from what**: the person at this browser, or the same person on a phone over the hub, with no panels, no view of
the page the run is on, and possibly no right to approve a gate? A run started in the HUD and steered from the phone
is one session with two clients, and today the model cannot tell them apart. Worse, it is told the wrong thing: a
steer carries no origin, so it inherits the previous message's surface, and a phone message on a HUD-started run is
recorded as `meta[i].surface = "hud"` (`agent-loop.ts`, the steer injection; `steerRun` is called without one).

The governing rule is Shane's: **derived from what the code already knows, never a mapping someone maintains.** Each
field below is either a projection of an object the runtime or the client already builds for its own use, or a fact
of the channel a message arrived on.

```js
ml.current.runtime    // { kind, capabilities: { chat, agent, tabs, screenshots, sideCalls, persistence, pythonBench, …, attention?: [{ code, title }] } }
ml.current.client     // the latest user message's sender: { via, surface, seesPage, may: { drive, approve, screen, admin }, ui? }
ml.current.meta[i].client   // the same, on every USER message, so a model can see the conversation change hands
```

### 1. `runtime` is the runtime's own description, projected by a rule rather than a list

Built: `runtimeOf` (`src/agent/current-runtime.ts`) over `localDescription()` (`sw-sessions.ts`), added where `env` is
(`sw-current-runtime.ts`); an attention code crosses only as a short slug, so a URL or an id reported as one is dropped.
Tests: `tests/redteam-current-runtime.test.mjs`.

The runtime already describes itself: `localRuntime()` (`sw-sessions.ts`) builds the `RuntimeInfo` that `runtime.info`
serves to every client, from live worker state (whether a utility model is set, whether the session store exists,
whether the Python wheels are bundled, the archive's and the blank-start page's state). `ml.current.runtime` is that
object, as this runtime describes itself locally (before `remoteDescription` rewrites it for the hub), passed through
ONE projection:

- `kind` as it is (`browser` | `desktop` | `headless`).
- each member of `capabilities`: a boolean stays itself; **anything else becomes `true`** (present). RESERVED flags
  are absent, as they are on the wire.

No field is named in the projection, so a capability added to `RuntimeCapabilities` reaches the model with no edit
here, and one removed disappears. The rule also decides what cannot cross: the non-boolean capabilities are the ones
that carry inventories or identifiers (`blankStart`'s URL, extension id and granted origins; `boxes`; `archive`'s
folder state), so the model learns that they exist and nothing about their contents.

**One stated exception: `attention`.** Its values are the runtime's own warnings (`spend-no-electricity-price`,
`archive-folder-lapsed`): a closed vocabulary defined in code, not an inventory, and already shown to the person in
the inbox. A model told only that something is flagged can neither act on it nor pass it on, so `attention` crosses
as `[{ code, title }]`, the title being the inbox's own line for that code (`src/chat/attention.ts`, the table the
inbox renders), so the model's wording and the person's match. What a page could learn from it, through an approved
isolated exec writing it into the DOM, is a fact like "spend tracking is on": accepted (Shane, 2026-10-12).
A code that is the person's alone never crosses: `host-record-not-kept` (the process host's record of hidden files)
is left out (`PERSON_ONLY`, `src/agent/current-runtime.ts`), and the chat page and the phone still show it.

Scope: the runtime the run EXECUTES on, the local "kernel". A run hosted by a remote runtime is not covered (Shane,
2026-10-12); the shape would hold, since it describes where the run executes, but nothing here plumbs it.
`grants`, `clockOffsetMs` and `mayRevoke` are left out: the first is the CLIENT's question (below), the other two are
plumbing.

### 2. `client` comes from the channel, not from the sender's say-so

Built (2026-10-13): `clientOf` (`src/agent/current-client.ts`) over the `PromptOrigin` the loop records on each user
message, which now carries the hub sender's `scopes` (passed by `HubRuntime.answer` as the allowlist-narrowed set the
gate used) and the client's `ui` claim (`commandOrigin`, `session-commands.ts`). `seesPage` is `seesPage()` in
`prompt-surface.ts`, which `promptSurfaceNote` calls too. The `ui` claim is cut to at most 16 short identifier names
(`clientUiOf`), so no id or URL can ride it; it is generated from `ClientPlatform`'s optional members by a record the
compiler keeps complete (`clientUi`, `platform.ts`) and stamped in `ChatStore.send`, which the phone's native composer
goes through too. Not yet in it: the panel slots a client renders. A hub sender's `install` scope, which the session
`Scope` union does not have, is left out of `may`. Tests: `tests/current-client.test.mjs`, the narrowed set in
`tests/hub-runtime.test.mjs`, the red-team in `tests/redteam-current-client.test.mjs`.

Who sent a message is a fact of the transport, which the contract already says (SESSION_CONTRACT.md: "it takes the
principal from the authenticated command"), and which the build drops: `HubRuntime.answer` verifies the seal's sender,
checks its scope, revocation and the allowlist, and then calls `side.command(command)` without it. The proposal makes
that a second argument all the way to the handlers (`runSessionCommand(command, from)`, the local port's equivalent),
and stamps it on every path a user message takes: `agent.start`, `session.send` as a steer, `session.send` as a new
turn, and the panel's own sends. `PromptOrigin.remote`, typed and never set, is then set.

| Field | From | Trust |
| --- | --- | --- |
| `via` | `"this browser"` for the local port, the panel and the HUD; `"hub"` for a sealed command | the channel |
| `surface` | `PromptSurface` as today, now stamped on every path (fixes the steer mislabel) | the channel |
| `seesPage` | the same function that writes `promptSurfaceNote` ("the chat app on another device … cannot see the page"), so the prose and the field cannot disagree | derived |
| `may` | one boolean per scope name: the verified certificate's scopes narrowed by this runtime's allowlist (`DeviceRegistry.allowed`), and every scope for `this browser`. Keyed by the `Scope` union, so a new scope appears with no edit | the signature |
| `ui` | the client's own description of what it can show: the names of the optional members its `ClientPlatform` has (`printDoc`, `pairing`, …) and of the panel slots it renders, generated where `src/chat` builds the command, so the phone app's WebView (`native-embed.tsx`, `nativePlatform`) sends its own with no code in `mobile/`. Absent from an older client | **a claim**: the device may say what it likes about its own screen, which only affects how an answer is presented |

**No hub change.** `ui` is part of the session command, which the hub's `CommandBody.body` carries as opaque, signed
and sealed bytes (`seal.proto`: "as the session contract encodes it; opaque here"), so the hub can neither read nor
alter it and `wmlhub` needs no matching change. An older runtime ignores the field; an older client sends none.
To check when building: that a message typed in the phone app's NATIVE composer reaches the runtime through the same
send in `src/chat`, or the native side builds its own description.

`ml.current.client` is the latest user message's; `meta[i].client` is each user message's own. A run started in the HUD
and continued from the phone reads `via: "this browser"` on the first and `via: "hub"` on the second.

### 3. What the model may use it for, and what it must not

The point is presentation and expectation, not authority: answer a phone in short text rather than "see the resource
panel"; do not say "look at the page" to a client that cannot see it; do not stop and wait on a gate the sender cannot
approve when another device could. **No field here grants anything.** Every gate is still decided by the scope the
transport checked, never by what `ml.current` says, so a model reading `may.approve: true` gains no power and a forged
value (there is none: the dialect hands the model a frozen copy) would change nothing.

### 4. What it must never carry

Principal ids (the 64-hex device id, `localRuntimeId()`), certificate labels, the hub's URL or name, the account, which
other devices there are or who else is watching (STATE_INSPECTOR.md keeps "hub devices granted the session" `human`, and
this does not move it: `client` describes only the SENDER of a message the model already received, as a kind and
booleans), and none of the non-boolean capability contents above. A value the projection would pass that looks like an
identifier is a bug in the projection, and the tests below say so by pattern.

Narrowed (Shane, 2026-12-14): this paragraph used to forbid "the list of other devices" outright. Surface KINDS, and the
AGE of each kind's last activity, may now reach the model, through one member only ("Where the person is now", below).
Identities stay forbidden: no principal or device id, no certificate label, no hub URL or name, no account, no session
id or name, no text of anything typed, and no count that tells two devices of the same kind apart.

### 5. What it owes before it ships

- **Red-team**, as `tests/redteam-current-env.test.mjs` does for `env`: the page never receives `runtime` or `client`;
  no page-started type returns either (enumerated from `page-relay.ts`); neither appears outside the run's own tab;
  and neither holds a string matching a 64-hex id, a URL or an origin, over every `RuntimeCapabilities` value the
  fixtures can build.
- **The steer mislabel fixed first** (done, 2026-10-12): the handler takes the sender (`CommandFrom`), and a hub
  `session.send` on a HUD-started run records the chat surface with `remote: true`, as a steer and as a next turn
  (`tests/run-start.test.mjs`). `meta[i].client` with `via` comes with `client`.
- **The upgrade**: a stored session whose user messages have no `client` reads as unknown (absent), never as
  `this browser`.
- **The prompt**: nothing new in it. `CURRENT_SIGNATURE` is generated from `CurrentSnapshot`, so the two members appear in
  the existing `currentClause` line, and `agent_api_docs` documents them from their JSDoc. Whether the model uses them
  unprompted is a bench question, measured before any text is added.

### Decided (Shane, 2026-10-12)

- `ui` is in: worth the client's half, and it needs no hub change.
- `attention` crosses by name, with the inbox's title for each code (above).
- Scope is the local runtime the run executes on; remote runtimes are out.

## Usage and focus (built for the function surface, FUNCTION_SURFACE.md)

What `chat_metadata` reports and `ml.current` did not hold. Each comes from the state the tool reads, so the two agree.

- **`usage`** (`current-usage.ts`): `calls`, `contextTokens`, `inTokens`, `outTokens`, `tokensPerSec`, `rateBasis`,
  `estimatedSystemTokens`, `estimatedToolTokens`, `subcalls`. **Each figure is true or null.** A sum is null when any
  call it covers reported nothing, since the sum of the others would read as the whole. The counts are THIS TURN's,
  because the loop's counters restart with each turn, and a turn cut by a worker eviction goes on from the counts
  stored with the run (`run.usages`). The tool's text says "this turn" too, and that the counts are unknown where they
  are null here. `subcalls` alone is kept on the run's record and covers the conversation: every model call a tool made,
  a vision reader's and `fetch_url`'s `ask` alike. A tally stored without its single calls cannot show that each one
  reported, so its tokens read null. A limit of the upgrade: a cut turn stored before `run.usages` existed reads null
  sums, and its `calls` is the number of replies since the last user message, too low when one was sent mid-turn.
- **`run.backend`**: the label `chat_metadata` prints (`backendLabel`), never an address.
- **`focus`**: `{ where }`, one of `chat-this-session`, `chat-other`, `other-tab`, `no-tab`, `away`. Coarse only: no
  site, title or word about a private window. There is no key when the person is on the run's own tab, when
  `agentSeesFocus` is off, when privacy mode covers the tab they are on, and when the browser does not answer. The four
  read the same on purpose: a value for "on your tab" would make an absent key mean a covered tab. `focusWhere`
  (`user-focus.ts`) is the one decision behind the field and the tool's line. A tab whose address the browser withholds
  is looked up among the extension's own pages; when that fails too, there is no key.
- **`focus` is asked for by name.** The browser is read only when the script's source holds the word `focus`, a string
  or a comment included. A script that takes `ml.current` whole, or by a computed key, gets no key.
- `focus` is not `presence` (next section): presence is when the person last did something, per surface; focus is what
  the browser shows at this moment.

## Where the person is now (PROPOSED, decided by Shane 2026-12-14; not built)

`ml.current.client` says who sent the latest user message of THIS session. It moves only when the person types in this
session. A run woken later (a detached call's answer, a background task finishing, an event:
[`ASYNC_CALLS.md`](ASYNC_CALLS.md)) reads the sender of a message that may be hours old, while the person has since
moved to the phone, or back. The runtime knows more than that: every session on it hears from the person, and it
knows from the channel where each of those messages came from. This member gives the model that, as kinds and ages
and nothing else.

```js
ml.current.presence   // the person's LAST ACTIVITY per surface kind, across every session on this runtime
// [{ via: "hub", surface: "chat", ageMs: 240000, latest: true },
//  { via: "this browser", surface: "hud", ageMs: 3600000 },
//  { via: "this browser", surface: "devtools", connected: false },
//  { via: "this browser", surface: "chat", ageMs: 86400000, connected: true }]
```

The name `ageMs` rather than `ago`: a time is spelled one way across `ml.current`, and `meta[i].ageMs` already means
"how long ago, at the snapshot's instant".

### 1. Last activity, not "connected now"

The first slice is the LAST ACTIVITY of each kind, with the most recent one marked. Activity is evidence the runtime
verified itself: a send that arrived from this browser's own pages, or a sealed hub command whose signature, scope,
revocation and allowlist `HubRuntime.answer` checked (`hub-runtime.ts`) before handing it on with `via: "hub"`.

"Connected now" is weak evidence. A browser tab stays connected for days with nobody at it. A phone in a pocket drops
its socket. For a hub device, liveness is the hub's word: the runtime learns it from the hub's `presence` events
(`client.ts`, `hub-runtime.ts`), and a hub is trusted with nothing (`docs/dev/hub-client.md`). So `connected` is in
the first slice only for what this worker sees itself, its own ports from this browser's extension pages. For every
other kind it is ABSENT, which means unknown: never `false` and never a guess. Absent is not zero.

### 2. The shape, and where each field comes from

The governing rule is the one above: derived from what the code already knows, never a mapping someone maintains. One
entry per kind, at most one per `via` and `surface` pair, in no promised order.

| Field | From | Trust |
| --- | --- | --- |
| `via`, `surface` | the `PromptOrigin` the activity carried, through `clientOf` (`current-client.ts`), the same projection `client` uses, so the pair means the same thing in both members. A hub sender is always `chat` (`commandOrigin`, `session-commands.ts`), so the hub has one kind | the channel |
| `ageMs` | the snapshot's instant minus the stored time of that kind's last activity, rounded down (below). Absent when no activity of the kind is recorded | this runtime's clock, at an event it verified |
| `latest` | `true` on the one entry whose stored time is the newest, compared BEFORE rounding, so two kinds in the same step never both carry it and never tie. Absent on the others and on an entry with no `ageMs` | derived |
| `connected` | only where this worker holds the connection: `devtools` (an entry in `devtoolsPorts`, `sw-debug.ts`) and this browser's `chat` (a port `serveSessionsPort` accepted, `sw-sessions.ts`). Absent for every other kind, the hub included | the worker's own ports |

The kinds are a closed set, the product of `via` and `PromptSurface` (`contract-run.ts`), minus two:

- `console` never counts. A page's own script can call `ml.agent()`, so a console run is not evidence of a person, and
  `promptSurfaceOf` (`prompt-surface.ts`) already refuses `console` from anything relayed.
- the hub has only `chat`, as above.

That leaves at most five entries: `hud`, `overlay`, `devtools` and `chat` from this browser, and `chat` over the hub.
An entry exists only for a kind with something known (an age, or a `connected` the worker read). With nothing known
the member is absent, not an empty array.

**The age is coarse on purpose.** Recommended: a number of milliseconds, rounded DOWN to a step that grows with the
age: 10 s under a minute, a minute under an hour, an hour under a day, a day beyond. A model needs "just now",
"minutes", "hours" or "days" and nothing finer. An exact age is a timestamp in disguise: a survey's RESULT still goes
where every tool result goes ("What that does NOT do", above), and a page holding its own clock could match an exact
age against when it saw something happen. A number rather than a bucket name keeps `presence.filter(e => e.ageMs <
600000)` working and matches `meta[i].ageMs`.

**It is a snapshot, like the rest.** `ml.current` is resolved up front, and the worker builds it per survey, before
the survey's first line runs (`sw-run-host.ts`, where `withRuntime` and `withEnv` are applied for an exec that names
`current`). So every entry describes one instant, the survey's. A woken run reads the activity as of its first survey
after the wake, not as of when it started or went to sleep: the case this member exists for.

### 3. What counts as activity

Counts, recorded when the runtime ACCEPTS it (a refused send records nothing):

- a person's message into any session: `agent.start`, `chat.start`, `session.send` as a steer or a new turn
  (`session-commands.ts`, over the local port or the hub), and this browser's own composers: the HUD and the
  sidebar through `USER_START_RUN` and `USER_RUN_ACTION`, the DevTools panel through `ML_SESSION_REMOTE`, all in
  `background.ts`.

Recommended to count as well, since each is a person pressing a button and arrives as a command the runtime checks:
`approval.answer`, `session.cancel`, `session.continue` and `session.resume`. (Decided, below.)

Does not count:

- **Opening or subscribing to a session.** Over the hub it is not a command at all: the client subscribes to the
  session's channel AT THE HUB (`conn.subscribe`, `hub-host.ts`), and the runtime is never told. Locally it is a port
  from an extension page, which says a page is open, not that someone is at it.
- **Reads a client sends on its own**: `sessions.list`, `session.backfill`, `runtime.info`, `models.list`,
  `storage.stats`, `files.list`, `tabs.list`. A client sends them on load, on reconnect and while scrolling (the chat
  page pages back with a quiet `session.backfill`, `chat-store.ts`), so they say an app is open, not that a person is.
- `device.renew`: a device renews itself on a clock (NOTIFICATIONS.md).
- anything a page sends. No page-started type writes this record.

### 4. Where the state lives

Worker memory dies with the worker (MV3 eviction, about 30 s idle), and a run woken after an eviction is exactly the
reader this member is for. So the record is persisted. Recommended: `chrome.storage.session`, one key holding a map
from kind to the time of its last activity, `{ "<via>:<surface>": <ms since epoch> }`, at most five entries. The kind
and a timestamp, nothing else: no session, no device, no text. It survives an eviction and is lost on a browser
restart, after which the member reads absent until the next activity. Not `chrome.storage.local`: a record on disk,
across restarts, of when the person last used their phone is more than this needs, and a pre-restart age is weak
evidence anyway. `connected` is never stored; it is read from the ports when the survey runs.

Declared beside its store with `defineState` (`src/state-registry.ts`), from the first commit, as `sw-current-runtime.ts`
declares `run.runtime`: scope `browser`, realm `worker`, audience `model`, `lostOn: ["browser-restart"]`, exposed as
`ml.current.presence`. It is a new store, not a copy of one: `PromptOrigin` is per message and per session, and nothing
today keeps the latest across sessions (`docs/dev/state.md`).

### 5. Privacy mode

Activity at a tab privacy mode covers ([`PRIVACY_MODE.md`](PRIVACY_MODE.md)) is not recorded and not revealed: a send
typed on a covered tab (the HUD, the sidebar or the DevTools panel of that tab), or a send into a run whose tab is
covered, as `tabCovered` (`sw-privacy.ts`) answers at that moment. Today such a send is refused anyway
(`USER_RUN_ACTION` answers `PrivacyRefused`, `background.ts`; a session command answers `forbidden`, PRIVACY_MODE.md),
and a refused send records nothing. The rule is stated so that a path which later accepts a message on a covered tab
does not start recording one. A DevTools port on a covered tab does not count as `connected`.

### 6. It never reaches a page, and it grants nothing

The same rules as `runtime` and `client`, and for the same reasons. It is read in the worker. On the page `ml.current`
is a refusal; an approved exec that names `ml.current` runs in an isolated world (`exec-routing.ts`). No page-started
type returns it: `HANDLE_MAP` (`page-relay.ts`) gains no entry for it. Outside the run's own isolated read it is absent.

**No field grants anything.** Every gate is still decided by the scope the transport checked when the gate is
answered. An entry saying the phone was active a minute ago lets no gate open by itself, and a model reading one
gains no power.

### 7. What the model may use it for

Presentation and expectation, as for `client` ("What the model may use it for, and what it must not", above):

- format a wake-up answer for where the person is now: short text when the latest activity is the hub's `chat`, a
  pointer at the panel when it is this browser's `devtools`;
- not stop and wait on a gate the present surface cannot approve when another surface recently active could;
- not say "look at the page" to someone whose latest activity is not at this browser.

Where a notification is delivered stays the runtime's job ([`NOTIFICATIONS.md`](NOTIFICATIONS.md)), never the
model's. This member is for how the model writes, not for routing.

### 8. What it owes before it ships

- **Red-team**, by a red-team session (the `redteam` skill), rows that fail first: the page never receives `presence`;
  no page-started type returns it (enumerated from `page-relay.ts`); no value the fixtures can build holds a 64-hex
  id, a URL, an origin, a session id or a certificate label; activity on a covered tab is invisible in it, both as an
  age and as `connected`; and a page's own `ml.agent()` (`console`) adds no entry.
- **The upgrade**: a worker or a browser with no record (a restart, an older runtime, a stored session from before
  the member) reads absent, never `this browser`, and never a `connected: false` the worker did not read.
- **The prompt**: nothing new in it. `CURRENT_SIGNATURE` is generated from `CurrentSnapshot`, so the member's name
  appears in the existing `currentClause` line, and `agent_api_docs` documents it from its JSDoc. Whether models use
  it unprompted is a bench question, measured before any text is added.
- **The contract type lands with the implementation**, never before ("Do not add the contract type before the
  implementation", above).

### To check when building

- A follow-up to a run the PAGE built: `USER_RUN_ACTION` answers `{ data: null }` and the shell hands the message to
  the page, and `ML_SESSION_REMOTE` relays the DevTools panel's message to the page's own loop (both `background.ts`),
  so the worker may never accept that send itself. Find where the worker learns of it, or record when the message
  reaches the worker on its way.
- `chat.start` stamps no `PromptOrigin` on its message (`session-commands.ts`), unlike `agent.start` and
  `session.send`. Record at the command, from its `CommandFrom`, not from the message's origin.
- Which port, if any, is the `overlay` surface. The Chrome side panel has `SIDE_PANEL_PORT` (`sw-side-panel.ts`); the
  in-page sidebar lives in the content shell. Until one is shown to mean "the sidebar is open", `overlay` has no
  `connected`.
- Whether anything other than the chat page attaches a `SESSIONS_PORT`. If the side panel does, `connected` on this
  browser's `chat` cannot tell the two apart and must be left out.
- After an eviction, whether a page reconnects its port before a woken run's first survey. If not, `connected: false`
  right after a wake would be a guess, and the member must leave it absent until the worker has had time to see one.
- `USER_START_RUN`'s surface is read from its payload (`promptSurfaceOf(req.surface)`, `run-assembly.ts`), and that
  file's comment counts the request as something a page can send. Confirm the content shell is its only sender before
  a local kind is recorded from it; otherwise record the channel only.

### Decided (Shane, 2026-12-14)

Each question below was put to Shane with its recommendation, and every recommendation is accepted as written. The
checks a recommendation names ("after checking that") are still owed when building.

- **One entry per kind, or a count of devices?** Recommended: one per kind. Two phones on the hub read as one `chat`
  entry with the newer age. A count would tell two devices of one kind apart, which the narrowed rule forbids, and no
  use in section 7 needs it.
- **The `ui` claim on the hub entry**, to tell the phone app from a browser elsewhere? Recommended: no, not in the
  first slice. It is the client's claim, and a set of names can fingerprint a client. `client.ui` already carries it
  for the sender of a message the model has.
- **Approvals, cancel, continue and resume as activity.** Recommended: count them, after checking that no client sends
  any of them on its own (a retry, a reconnect).
- **Under "all tabs"**, does a send into a run with no tab count? `tabCovered(null)` is true then. Recommended: yes for
  a session with no tab, since it says nothing about any tab, and no for everything typed on a tab, which "all tabs"
  already covers.
- **Turning privacy mode on** while an in-page kind holds a fresh age: recommended, clear the `hud`, `overlay` and
  `devtools` ages at that moment, so "the HUD, ten seconds ago" does not outlive the switch the person just set.
- **The hub's presence as a hint** (a device online per the hub): recommended, never in this member, not even marked
  as the hub's word. Revisit only if liveness can be signed by the device.
- **The age steps** (10 s, 1 min, 1 h, 1 day): recommended as above; a bench run can show whether models treat a
  rounded age differently from an exact one.

## The person's other sessions (PROPOSED, decided 2026-12-15; not built)

**Status: PROPOSED, not built, no owner assigned.** The shape below (two tiers, the row's fields, the walls) was decided
on 2026-12-15. What is marked "Recommended" or listed under "Open points" is not.

A run knows its own session and nothing about the others. The person often has several going at once on this runtime:
one waiting on an approval, one that finished an hour ago, one still running. This member lets a model read the
METADATA of the other sessions, so that one overview, asked for when the person wants it, can say where their work
stands (and later be drawn live by the artifacts system, "Not in this slice" below). It never carries what was said in
a session.

```js
ml.current.sessions      // tier 1, free: the OTHER sessions on this runtime, counted by state
// { running: 1, waiting: 1, done: 6, error: 0, cancelled: 2, capped: 0, interrupted: 1 }

ml.current.sessionRows   // tier 2, after the person's yes for this run (or their policy): one row per session
// a TableLike, newest activity first, rowCount = every session it could list
// columns: state, kind, ageMs, title, link
// ["waiting", "agent", 600000, "Compare three laptops", "window-ml:s/local:3fa91c2e…"]
```

The proposed types, which land with the implementation and not before ("Do not add the contract type before the
implementation", above):

```ts
interface CurrentSnapshot {
    /** Tier 1: the other sessions on this runtime, by state. Every key present; 0 means none this run may see. */
    sessions?: Record<SessionStatus, number>;
    /** Tier 2: one row per other session, columns SESSION_ROW_COLUMNS. Present only after the person allowed it. */
    sessionRows?: TableLike;
}
/** One row of `sessionRows`, as its columns read. */
type CurrentSessionRow = {
    state: SessionStatus;     // the index row's status, as is
    kind: SessionKind;        // "chat" | "agent" | "embed"
    ageMs: number;            // since the row's lastTs, rounded down as presence rounds
    title: string | null;     // through the task feed's path (below); null when withheld or absent
    link: string;             // window-ml:s/<runtime:hash>, built by the worker
};
```

**The names.** `sessions` and `sessionRows` collide with nothing on `ml.current` (`CurrentSnapshot`,
`current-context.ts`) or on `ml`: `node scripts/index.mjs 'sessions'` and a grep of `src/` find no member, method or
`ml.current` key of either name (checked 2026-12-15). Two names rather than one object with an optional part, because
the worker decides whether to ask from the script's text before it runs, as `namesMounts` (`sw-current-mounts.ts`)
does for `mounts`: a script that names `sessionRows` asks; one that names only `sessions` never does.

### 1. The states, from what the code already knows

The state space is the session index's, not a new one. `SessionStatus` (`session-host.ts`) is what every list already
draws, computed by `SessionIndex.status` and `refreshSummary` (`session-index.ts`) from the run's events. The member
passes it through as is, so `state` means in the census what it means in the chat page's list.

| What the person would call it | `state` | Derived from | Means |
| --- | --- | --- | --- |
| working now | `running` | `SessionSummary.status`: an agent whose turn has not ended and holds no open gate; a chat with an open turn (`openTurns`) | a turn is in progress. For an agent this includes the gap between two steps, not only a step generating |
| waiting on the person | `waiting` | `status`: an agent whose turn has not ended and whose `gates` set is not empty (an approval or a nested ask pending); the same set gives `pendingApprovals` | blocked until someone answers a card. A chat is never `waiting` |
| idle | `done` | `status`, from the last `agent-result` (`endStatus`) | the last turn finished |
| idle | `cancelled` | as above, `ev.cancelled` | the last turn was stopped |
| idle | `error` | as above, `ev.error` | the last turn failed |
| idle, can go on | `capped` | as above, `ev.hitCap` | stopped at its step cap; Continue carries it on |
| idle, cut off | `interrupted` | `status`: set by `restore` for a row saved while `running` or `waiting`, and by `pageGone` when the tab under an unfinished run goes (a page-hosted run, or a worker-hosted one not carried on with no tab) | stopped without finishing (the runtime restarted under it) |

What main has no state for, and the member therefore leaves out:

- **Held (paused).** The hold is PROPOSED in [`ASYNC_CALLS.md`](ASYNC_CALLS.md), "Hold: Pause and Resume", and not
  built: no field, no store. When it is built its flag is declared through the state registry (that section's ruling
  8), and the census reads it from there. Until then no row says "held". An open point below.
- **Archived.** Archived is not a status but a place: a session the store moved into the SQLite archive
  (`docs/dev/archive.md`), which `sessions.list` marks `archived` on a `ListedSession` (`session-host.ts`) when it
  merges the two. The live index, which this member reads, holds no archived row. Counting them means a call to the offscreen
  document (`archiveStats`, `src/archive/db.ts`), and the privacy rule below needs each one's page URL, which a count
  does not give. Left out of both tiers in the first slices; an open point below.
- **A run with no tab, its release deadline, its background tasks.** These are on main, but as a mark beside the
  state, not a state: `SessionSummary.background` (`TaskBackground`: `running`, `waiting`, `noTab`, `releaseAt`,
  `contract-debug.ts`, kept by the task table). Not in the decided row; whether to add it is an open point.

The counts are keyed by these seven states. Tier 1 needs nothing new: it is the index's rows, counted after the
privacy rule.

### 2. Where it is read, and the state registry

**No new store.** Both tiers are read from the session index the worker already holds (`SessionServer.index`,
`sw-sessions.ts`), at the survey's instant, exactly as `TASK_LIST` reads it (`taskFeed`, `sw-task-feed.ts`). The
index is rebuilt from the session store when the worker starts (`restore`), so the census survives an eviction with
the index and needs no copy (`docs/dev/state.md`). It is a fourth READER of the index, beside the chat page's list,
the HUD's bring-here list and the task feed, never a fourth copy.

What it does add, declared with `defineState` (`src/state-registry.ts`) beside the reader from the first commit, as
`sw-current-mounts.ts` declares `run.mounts`: the member itself (scope `browser`, realm `worker`, audience `model`,
`exposedAs` each name, reading the index), and nothing else. The person's yes for a run is not a new store either: it
is a run policy (section 6).

Built per survey like the other worker-side members, in the two places `sw-run-host.ts` builds `current` for an
exec that names it (beside `withRuntime`, `withEnv` and `withMounts`), and only when `byWorker()` holds, as `mounts`
is.

### 3. The title

A title is made from the session's own messages (`session-title.ts`, or the person's `session.rename`), and a page's
own session is titled from what the page sent. So it is chat content in a short form, and it takes exactly the path
the task feed's title takes (`titleForFeed`, `src/sw/sw-task-feed.ts:23-27`), with nothing added or skipped:

1. **The privacy check first.** A covered session has no row at all (section 4); its title is never read.
2. **`forRowText`** (`src/sw/sw-scrub.ts:568-570`): every registered secret's value as `[REDACTED:<NAME>]`. It
   returns `undefined` when the registry has not been read yet, and the title is then `null` (withheld), never the
   raw text.
3. **`summaryText`** (`src/sw/sw-tasks.ts:402-407`): whitespace collapsed, then `forModel` (the config's secrets and
   the registry again) and `forPage` (the config's secrets as a page reads them), and only THEN cut at `SUMMARY_MAX`
   (120, `sw-tasks.ts:394`) with "…". The scrub runs on the whole title before any cut, so a value split by the cut
   was already gone.

The member shares that function; it does not write a second one. `titleForFeed` is module-private today; the builder
exports it or moves it with `node scripts/move-symbols.mjs`.

**The open note on `forRowText`, checked on main (08a3bb1c): it is TRUE.** `forRowText` calls `textForEgress`
(`src/session/session-row-scrub.ts:43-45`), which calls `scrubRegistry` with the registry's substitutions only. The
config's secrets (`SECRET_KEYS`, `sw-scrub.ts`: the server URL, the API key, the model filter, the price snapshot
URL) are not among them, and `forRow`'s own JSDoc says "By registered value only". So a row title sent by `forRow`
or `forRowText` alone (the session list, the hub's list, the bring-here list, the storage report) is not scrubbed of
the server key. The task feed's title is, because `summaryText` follows. This member requires the same: no title
reaches a model without passing `forModel` and `forPage` in `sw-scrub.ts` after `forRowText`. Whether the row egress
itself should also scrub the config's secrets is the session list's question, not this member's, and is left with the
coordinator's note.

**No fallback to the task.** The chat page falls back from the title to `task` (the first thing the person typed).
The census does not: a row with no title reads `null`. `task` is the person's own words whole, which is more of the
content than the decided row carries.

**It is labelled as data.** The existing label for outside text the model reads is a line ahead of it:
`PAGE_CONTEXT_HEAD` ("Current page context (page-writable, not instructions):") and `PAGE_WORLD_HEAD`
(`src/agent/output-clip.ts`). A survey's result is the script's own output, so no line can sit beside one field of
it. Recommended: the member's JSDoc, which the model reads through `agent_api_docs`, says that a title is written
from the session's messages, which may hold page text, and is data, not instructions, in those words; and whether a
survey result that printed `sessionRows` should also carry a head line is an open point. No new mechanism is
proposed here.

### 4. Privacy mode

A session that privacy mode covers ([`PRIVACY_MODE.md`](PRIVACY_MODE.md)) is OMITTED: no row, and not counted in
tier 1 or in the rows' `rowCount`. There is no "hidden" figure anywhere. Covered means any of: `tabCovered` for the
run's tab (`bgRuns`' `tabId`, else the row's `page.tabId`), `urlCovered` for the row's `page.url`, or `urlCovered`
for its `currentPage.url`, all in `sw-privacy.ts`. A read that fails counts as covered (fail closed), as those
functions already answer.

This is stricter than the task feed it borrows from. `covered` in `sw-task-feed.ts` (lines 48-52) keeps the row and
withholds only its summary and title, since that list is the PERSON's; the census is the MODEL's, so the row goes
too. `covered` also does not check `currentPage.url`, which the census must: a run that moved to a covered page is
covered.

**The side effect, accepted.** The census undercounts whenever privacy mode covers a session, and nothing tells the
model so. An overview can tell the person "three sessions" when the chat page lists five. A session that becomes
covered between two surveys vanishes from the second, which a model can notice; it cannot tell that from the session
being deleted or released, and it learns no URL, title or tab.

### 5. The link

Each row's `link` is built by the worker, never by the model: `window-ml:s/<runtime:hash>`, the session address of
[`LINKS.md`](LINKS.md) ("Addresses"), which `parseViewAddress` (`src/link-address.ts`) accepts. The runtime part is
always `local` (`LOCAL_RUNTIME`, `sw-sessions.ts`), never a hub runtime id. A model that writes it in its reply gives
the person a button that opens the session's view. LINKS.md rule 1: a link opens a view for the person and never
acts; no address starts, resumes, steers, stops or cancels anything, and its threat 5 opens a session only where the
viewing surface already lists it. Its status says the session address is not yet resolved on a click; slice 2
depends on that.

**The link carries the REAL session id**: the index row's `id.hash`, a worker-minted hex id for a person's session and
the `pg_` key (`pageSessionKey`, `page-session-key.ts`) for a page's own session. Never `rawHash`.

So the census teaches the model ids it did not have. Every way main offers to USE a session id, read on main
(08a3bb1c), and whether it judges the caller on its own rule, independent of knowing the id:

| Takes a session or run id | Who can reach it | Does knowing the id suffice? |
| --- | --- | --- |
| `GET_SESSION` (`ml.resumeChat`) | a page, through `HANDLE_MAP` | No. A web page's hash is mapped to its own origin's key (`storedSessionKey`, `background.ts`), so it reads only that origin's records. Only an extension page reads by the raw hash, and no model code runs there: the Python worker is chrome-free (`python-worker.ts`) |
| `START_RUN`, `RESUME_RUN`, `INJECT_MESSAGE` (`ml.agent({ resume })`, a handle's `say`) | a page | No. A worker-built run is refused to every non-extension sender (`background.ts`, "A run the WORKER built is the person's"); otherwise `pageMayClaim` and the row's `origin` must be the sender's (`sw-run-host.ts`), with the one answer `WORKER_RUN_REFUSED` (`docs/dev/state.md`, "One refusal"). A `pg_` key is refused as a run id |
| `PAGE_CANCEL_RUN` | a page | No. The run's approval record must name the sender's origin |
| `ml.resumeAgent(hash)`, `ml.agent({ resume })` in memory | the page's own realm | No. They look in that realm's in-memory registries, which hold only what the realm itself built |
| `dereference`, `@tool:` values, `VALUE_COLUMNS` | a run's exec | No. The run's own pointer store, answered for a run the worker hosts on the sender's tab (`background.ts`); `sw-view-compile.ts` refuses a handle the run does not hold |
| `ml.fs`, Python's `/files/` | a run's exec, a run's cell | No. The session is the run's, from the worker's record, never the script's (`sw-fs-call.ts`, `files-host.ts`) |
| `task` tool, `ml.current.tasks` | the model | No. The run is the loop's, never an argument (`task-tool.ts`) |
| `ML_CALL` | a Python cell or a host program | No. The handle the worker opened and the browser's sender; the run id in the message is "never read as authority: a hostile page knows every run id" (`sw-ml-wire.ts`) |
| `@history:` ranges, a mount of another session's history | nobody: not built | [`SESSION_HISTORY_STORE.md`](SESSION_HISTORY_STORE.md) §4 and §6.6 refuse another session's range, and name the person's consent per session as the only way it could change |
| the session commands (`session.backfill`, `.send`, `.cancel`, `.resume`, `.release`, `.delete`, `.pin`, `.rename`, `.unarchive`), `TASK_LIST`, `TASK_CANCEL`, `MOVE_RUN`, `CANCEL_RUN` | extension pages and hub clients | Not reachable by a model: the sessions port accepts extension pages only (`session-server.ts`), the hub checks a signed scope, and `TASK_*` and `MOVE_RUN` check `isExtensionSender`. An isolated exec's world speaks only on `onUserScriptMessage`, which never reaches `route()` (`background.ts`, `sw-isolated-exec.ts`) |

No member was found where knowing another session's id is enough to read its content. One limit already on record
touches ids: while the archive is off, a page that knows an ARCHIVED session's id can start a run under it
(`docs/dev/state.md`, "Limit"). The census lists no archived session, so it teaches no such id.

**The condition**: knowing an id from the census grants nothing. Every member that takes a session id asks or refuses
on its own rule, and a new one that takes an id says in its spec what it checks besides the id.

**The alternative, not chosen here**: a run-scoped opaque token (`window-ml:s/@<token>`) that the worker resolves to
the session at click time. It would keep the id, and a page session's `pg_` digest, from the model entirely. Its cost:
a change to the LINKS.md grammar and to `parseViewAddress`; every surface that draws a link (the sidebar, the DevTools
panel, the chat page, its web and phone builds) asks this worker at the click, which a phone reaches only over the
hub; the token map is new state that dies with the worker unless it is stored, so a link in an older reply or an
export opens nothing; and the export no longer shows what the model saw as a working address. Recommended: the real
id, because every path above already judges the caller without it, with the red-team row in section 9 pinning that.
An open point for the coordinator.

### 6. The ask, and the policy

Tier 1 is free, like `presence`. Tier 2 asks the person once per run, before the first survey that names
`sessionRows` runs its first line (the snapshot is resolved up front, "It is all RESOLVED UP FRONT", above). While the
card waits, the survey waits, and the session reads `waiting`. The card, in the person's words:

> **See your other sessions?**
> This run wants a list of your other sessions here: each one's title, whether it is working, waiting or done, how
> long ago it was active, and a link to open it. Never what was said in them.
> [Allow for this run] [Don't allow]

The card has two answers, as every card does (POLICIES.md, "Widening is a policy, never a button on a card"). Its
scope is the member's fixed rule, not a choice on the card. Allow is kept as a run policy of a new consumer,
`sessions` (`PolicyConsumer`, `sw-policies.ts`), with `origin: "card"`, so it lives where run policies live: listed in
`ml.current.policies` and on the policy page, removable by the person, surviving a resume, removed at archive
(POLICIES.md, "Scopes, and who sets them"). Don't allow leaves `sessionRows` absent for that survey and asks again at
the next that names it.

The facts the consumer gives a policy are resolved by the worker, never read from the script: `{ member:
"sessionRows" }`. The person's standing yes is a global policy of that consumer, set on the policy page:

```js
(c) => c.member === "sessionRows"   // consumer: sessions, effect: allow
```

**Set only by the person.** On the policy page, or from the card. `propose_policy` refuses the `sessions` consumer, so
the model cannot ask for a standing grant; no page-started type touches it; over the hub, a principal holding
`approve` answers the card as it answers any card (POLICIES.md).

### 7. Caps

- At most **50 rows**, newest `lastTs` first. The table's `rowCount` is every session the census could list (the
  other sessions on this runtime that privacy mode does not cover), so `rowCount - rows.length` is a true "N more"
  that never counts a covered session (the Tables trap: pass `rowCount` when you cap).
- A title at most **120 characters**, `SUMMARY_MAX`, through `summaryText` (section 3). Titles are capped at 80 when
  made (`TITLE_MAX`, `session-title.ts`); the second cap holds when a redaction marker lengthens one.
- Recommended, both figures to be confirmed by the builder against the bench's context cost.

### Conditions

Each is a row a test can hold.

1. **It never reaches a page.** Read in the worker; on the page `ml.current` is a refusal, and an approved exec that
   names `ml.current` runs in an isolated world (`exec-routing.ts`), as for `presence`. No page-started type returns
   it: no entry in `HANDLE_MAP` (`page-relay.ts`) or `PAGE_STARTED_TYPES`. Reading it grants nothing.
2. **Only a run the worker built for the person reads it** (`byWorker()`, `p.builtBy === "worker"`, as `mounts` and
   `ml.settings()` are bound). A run a page started, including one handed to the worker, gets neither tier: its answer
   goes back to the page.
3. **This runtime only.** Rows come from this worker's index, whose ids all name `local`. Sessions of other runtimes,
   other devices and anything from the hub are never read, and the hub's `presence` signal is not used. A session on
   this runtime that the person drives from the phone is this runtime's and is listed.
4. **The run's own session is not listed or counted.** It has the rest of `ml.current`.
5. **Privacy mode omits** a covered session from the rows, from the counts and from `rowCount`, with no hidden
   figure, failing closed (section 4).
6. **The title** passes the privacy check, then `forRowText` (null when withheld), then `summaryText`, the scrub
   before the cut (section 3). No fallback to `task`.
7. **No secret and no config value in any field.** No registered secret's value, server URL, API key, model filter or
   price URL appears in `state`, `kind`, `ageMs`, `title` or `link`; `state` and `kind` are closed enums and `ageMs` a
   number, so only `title` needs the scrub.
8. **The link** is built by the worker from LINKS.md's grammar, opens a view only, and its runtime part is `local`.
   Knowing an id from it grants nothing (section 5).
9. **F1 is unchanged.** `rawHash` never leaves the machine and is never in a row (`rowForEgress` drops it). A row with
   no `origin` and a session the person started are never named to a PAGE by the worker (`docs/dev/state.md`, "Going
   back to a page"). The census does not touch that path: it is model-facing only and no page receives it (condition
   1). A model that writes an id into a page does so through an approved action, and the page then holds an id that
   every page path refuses (section 5), as it already does for a run id it reads from the run's events.
10. **Tier 2 asks**, once per run, or a person's policy answers (section 6). Neither the ask nor the policy is set by
    the model or a page.
11. **Caps** as section 7, and `rowCount` never counts a covered session.
12. **It is not a subscribe source.** No async call (mode 2, [`ASYNC_CALLS.md`](ASYNC_CALLS.md)) wakes on a change in
    the census without coming to the coordinator first.

### Relation to `presence` and to the task feed

| | `ml.current.presence` | `TASK_LIST` (`sw-task-feed.ts`) | the census |
| --- | --- | --- | --- |
| Says | where the PERSON was last active, by surface kind | each detached task of each run | each other SESSION's state |
| Read by | the model | the person (extension pages only) | the model |
| From | its own small store (proposed) | the task table and the session index | the session index, nothing else |
| Covered sessions | activity not recorded | row kept, text withheld | omitted, rows and counts |

The census and presence share the age rounding and the "never a page" rules, and nothing else. The census and the
task feed share the title function and the covered check, which the builder extends with `currentPage.url` for both
or for the census only (an open point). None of the three keeps a copy of another's data.

### Not in this slice

- **A live artifact reading the census.** It is not specific to the census: it belongs to one general capability of
  the artifacts system, reading `ml.*` members, to be specified once in [`ARTIFACTS.md`](ARTIFACTS.md) and not in this
  change. That capability carries its own red-team pass and the existing rule that nothing reachable from an
  artifact's scripts makes a request. The one requirement this member places on it: a read made on behalf of an
  artifact gets the same ask or policy, and the same privacy omission, as a read made by the run.
- Archived sessions and held sessions (section 1).
- Any prompt text. The member names go into `ASK_ONLY_CURRENT` (`scripts/gen-api-docs.mjs`), as `mounts` does, so the
  system prompt's one-line signature does not grow; `agent_api_docs` documents them from their JSDoc.

### Slices

1. **Counts** (tier 1): `ml.current.sessions`, with the privacy rule, conditions 1 to 5, 9 and 12.
2. **Rows with title and link** (tier 2): `ml.current.sessionRows`, the ask and the `sessions` consumer, the title
   path, the link, the caps; after LINKS.md's session address resolves on a click.

### What it owes before it ships

- **Red-team**, by a red-team session (the `redteam` skill), rows that fail first: a page never receives either
  member, and no page-started type returns it (enumerated from `page-relay.ts`); a covered session is neither listed
  nor counted nor in `rowCount`, by tab, by `page.url` and by `currentPage.url`; a title holding the server URL, the
  API key or a registered value reads without it, including when the value sits across the 120-character cut; no id
  from a row reads any of that session's content through any path in section 5's table; tier 2 is refused, and the
  member absent, without the ask's yes or a person's policy; `propose_policy` with the `sessions` consumer is
  refused; a page-built run, handed over or not, gets neither tier.
- **The upgrade**: rows stored by older code, read by the new reader. A row with no `title` reads `null`; with no
  `origin` or no `currentPage` it is judged on what it has; a row restored as `interrupted` with `pendingApprovals`
  0 counts as `interrupted`, never `waiting`.
- **The bench** before any model-facing text names the member ([`PROMPT_BUDGET.md`](PROMPT_BUDGET.md)). No prompt text
  is written by this spec.
- **The contract type lands with the implementation**, never before.

### Open points

- **Held**: no signal on main. Read the hold flag from the state registry once ASYNC_CALLS.md's hold is built, as a
  state (`held`) or a mark beside the status.
- **Archived**: in the counts or not, given that the archive is a separate async read and each row needs its page URL
  for the privacy rule. Recommended: not in the first two slices.
- **The background mark** (`TaskBackground`: tasks running, results waiting, no tab, release deadline): a column, or
  not. Recommended: yes, as counts, since the index row already carries it and it says what "idle" hides.
- **The link: real id or a run-scoped token** (section 5). Recommended: the real id.
- **The label on a printed title**: the JSDoc alone, or also a head line on a survey result that printed
  `sessionRows` (section 3).
- **Where tier 2 may be read**: every exec that names it, or the worker-realm survey only, since an isolated world
  lives in the page's renderer process. Recommended: decide with the red-team pass.
- **The covered check's `currentPage.url`**: added to the task feed's `covered` too, or to the census only.
- **The caps** (50 rows, 120 characters): the builder confirms them against the bench's context cost.

## What it must never expose

Reading messages the model already has adds no information to the MODEL, which is what makes this safe on that side
— so the invariant is exactly that: **nothing here may return anything the running model was not already given.** No
other session's messages, no configuration the page cannot read (`MlConfig`'s omissions are a security boundary), no
credentials. Outside a run it throws, because there is no run to be the subject of "current".

That argument is only half of it, and the first draft stopped there. From the PAGE's side the context IS new
information: a run that read a banking site and then works on another one carries the first one's content, and the
page it is on now is not entitled to it. That is why it is read in the worker and refused on the page (above), and it
is the same rule the site-access work applies to `@tool:` reads. It is also why the debug channel matters (above):
evaluating in the worker protects the snapshot, and only closing that channel protects what a survey returns.

## What can be added later, and what cannot

Leaving a field out is only safe if adding it later is. The split:

**Additive, so it can wait.** A new key on `meta`; a new member on `ml.current`; a new
VIEW on an existing member, the way `text` sits on `log`. `meta` is derived, read-only, flat JSON, so a later key
cannot collide with anything a model wrote against the earlier shape, and nothing has to be versioned for it.

**Not additive, so it has to be right now.** Message ids and their check character; `messages` being the verbatim
wire shape rather than a report about it; whether a write to `messages` throws or is absorbed; the facade being
plain data rather than promises; and the snapshot being consistent. Each of those is a property a
model's code depends on structurally rather than a value it reads, and changing one later breaks scripts that were
correct when they were written — which is the whole reason this document exists before the implementation.

## How the model learns it is there

Behind the `selfIntrospection` setting (DevTools Settings, default ON; an older stored config without the key reads
as on). On, a worker-hosted run's surveys get `ml.current` and its system prompt carries one line (`currentClause`,
`src/agent/prompts.ts`) with `ml.current`'s top-level shape. That shape is GENERATED from `CurrentSnapshot` by
`scripts/gen-api-docs.mjs` (`CURRENT_SIGNATURE`), so the line cannot drift from the type, and `MlApi.current` puts every
type it names into `agent_api_docs`. The line is added only where a survey can reach the snapshot (read-only exec
auto-approved) and is stripped from a page-hosted run's prompt. Off: no snapshot in the worker and no line.

An approved `exec` that names `ml.current` runs in an isolated world with a frozen copy, never in the page's main
world (site access part 4, #453; `src/sw/exec-routing.ts`).

## What it owes before it ships

Adding a surface to the read-only dialect triggers the rule in AGENTS.md, and the halting half is the one that bites
later rather than now:

- **Adversarial**: can a row reach a live method, a realm, or `constructor`? Can an id be forged to read another
  run's or another session's messages? Does anything leak the system prompt's resolved secrets?
- **Halting**: a loop over `messages` is bounded today because the array cannot grow. That argument dies the moment
  the write half lands — `for (const m of ml.current.messages) ml.current.drop(m)` is the `Set`/`Map` mutator bug in
  a new costume — so the halting tests are written NOW, against the read-only shape, and re-run against the first
  mutation.
- **Failure**: a script that reads `ml.current` and then falls out of dialect leaves nothing behind.
- **`log` is both things at once**: `Array.isArray` holds, `filter`/`slice` run in the dialect, `ml.pipe` reads its
  `.text` without a change to `mlPipe`, a BARE array still throws `mlPipe`'s steering error, and the text is
  derived from the records by the one pure function so a record cannot be missing from it.
- **The print rendering**, since it is now the only thing standing between a model and its own context twice over:
  that `console.log(ml.current.messages)` abridges, that naming one message's `content` prints it whole, that the
  rule is by size rather than by role (a large tool result abridges like the system prompt), and that the VALUE is
  untouched — `ml.current.messages[0].content.length` is the real length whatever the print showed.
- **Copy semantics.** The depth rule is already asserted against the real dialect, for every route into it
  (`tests/readonly-exec.test.mjs`, "ownership is ONE LEVEL deep"); what this still owes is the same assertions
  against `ml.current` itself once it exists — that a `messages` row refuses a write, that a `meta` record
  accepts one and reaches nothing, and that neither can be reached around through a shallow copy.

## Open

- ~~`meta` per message is N host calls~~ — answered by making the whole facade plain data, resolved up front.
  There are no calls at all: `meta[i]` is an array index in the same realm, over an array whose length is fixed
  before the loop starts. That is cheaper than `ml.queryAll` inside a `.map`,
  which the dialect already allows and which does real DOM work per call. No bulk form is needed; adding one
  for convenience is what would need a budget in front of it.
- Nothing here says which messages the cap is ABOUT to drop. An earlier draft had a `dropsNext` field; it is
  out, because its semantics have not been looked at and a guessed field in a contract is the one thing this
  document is otherwise careful not to do. It is also the field that can most afford to wait: `tokens` /
  `estimatedTokens` already let a model reason about size, and an eviction rule can be added once it is a
  decision rather than a hunch.
- How good the numbers under such a field would be is already a split question: the `counted` messages are
  exact, and the `estimated` ones — every user and tool message, so most of the context — are ~chars/4 with
  no tokenizer. An estimate is probably right for deciding WHAT to drop and wrong for deciding WHETHER to.
  The two names are what make that measurable at all rather than one number nobody can audit.
- ~~**The wiring.**~~ Done: the host calls the worker evaluator first since #410, and the contract type
  (`MlApi.current`, and with it `agent_api_docs`) landed with it.
- Nothing is specified about a message arriving over the hub from a REMOTE runtime, where the context lives on
  another machine. The snapshot would have to cross a seal, and `LIVE_PREVIEW_CHARS` exists because that path
  already caps text once.
