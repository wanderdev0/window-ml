# Function surface: builtin tools offered as functions called from code

Status (work `fn-surface`): slice 1 BUILT by its PR: the switch, the seven survey tools leaving the offer, the
switch-on wording of the system prompt and of the `exec`, `scroll` and `click` descriptions, the guard and the ratchet.
Slice 1b BUILT by its PR: the result hints worded from the run's offer. `chat_metadata` BUILT by its PR: it leaves the
offer of a run that can read `ml.current`. `dereference` STAYS a tool (decided 2026-12-24). NOT built: the bench (DECIDED, Shane,
2026-12-16; its own PR after 1b); the Python route of "Python and the `ml` surface", point 3 (PROPOSED); page and
server tools as `ml.dynamicTools` (server tools from code built in step 1 and a page's offered tools in four PRs, both
behind `functionSurface`, which is off by default; the rest PLANNED, its section below).

**The setting.** `functionSurface` is GUARDED (coordinator, 2026-12-16): the model may propose it through
`change_setting` and the person is always asked. A change never adds to the offer of a run already built: its top-level
tools, and whether it has `ml.dynamicTools`, are those the worker assembled it with, kept on the run's record through
every turn, resume and worker restart (a record with no value reads as off). Turning the switch off ends
`ml.dynamicTools` at once for every run; the top-level offer stays as assembled. The switch is read at call entry
(coordinator, 2026-12-19): a call whose card is already up when the switch goes off is still sent once allowed.

## What it is

One settings flag, `functionSurface`, default OFF, in DevTools Settings (Advanced → JavaScript), not the popup. When it
is on, a run the extension builds (`assembleRun` called from the worker) does not offer a builtin tool whose function
form can do the same work from `exec`, under the condition that makes that code as free as the tool. The switch
changes only what is offered: no handler, gate or stored format changes. A run a page starts itself is unchanged.

The removable set is data in the tool registry (`fn` on a `defineBuiltinTool` declaration, `src/tools/tool-registry.ts`);
the filter reads only that. A tool with no `fn` is always offered.

## The two rules a tool must pass to leave the offer (coordinator, binding)

1. **Safety.** A tool leaves the offer only if nothing its function form does is judged more leniently than the tool:
   never fewer asks, never a wider reach, never a different privacy or secrets answer.
2. **Cost.** A loss of capability or friction is a measured cost, listed per tool below. It is not a blocker.

## Slice 1: the seven page-survey tools

| Tool | Kind | Dropped when | Function form | Stated loss |
| --- | --- | --- | --- | --- |
| `findByText` | survey | `autoApproveReadonly` on, `exec` offered | read-only `exec` (`ml.queryAll`, `innerText`) | closed-shadow reach (see below); the ready summary; no Python form; on a privacy-covered tab, a card before the same refusal |
| `interactives` | survey | same | read-only `exec` (`ml.queryAll`, `ml.a11y`) | same; the compose hint moves to `exec`'s description |
| `describeElement` | survey | same | read-only `exec` | same |
| `ancestors` | survey | same | read-only `exec` (`el.closest`, `parentElement`) | same |
| `countMatches` | survey | same | read-only `exec` (`ml.queryAll(sel).length`) | same |
| `sampleText` | survey | same | read-only `exec` | same |
| `pageInfo` | survey | same | read-only `exec` (`document.URL`, `document.title`) | same |

`pageInfo`'s function form reads the page's URL as `document.URL`, which the read-only dialect runs without asking
(as `document.title` and `document.documentElement.lang`). `location`, `document.location` and `window.location` are
denied in the dialect (`DENIED_PROPS`, readonly-exec/policy.ts) and send the cell to the approval card, as does
`new URL(…)`. Pinned by tests/function-surface-dialect.test.mjs.

When `autoApproveReadonly` is off the seven stay offered: code would ask where the tool does not.

`dereference` stays a top-level tool (decided 2026-12-24): pointers are a top-level mechanism, beside `ml.Point()` and
`ml.Box()`, and `ml.dereference` stays for code. Two things only the tool does: an attached file is read only in an isolated world, so `ml.dereference` of a file from
`exec` fails where the tool works; and an `exec` result past 12,000 characters keeps no stored whole.

### Safety (rule 1), per tool

All seven, and the page leg of a read-only `exec`, go through `sendTool` → `PAGE_TOOL_RUN` in the page.
- **Asks.** The read-only try of an `exec` runs only when `autoApproveReadonly` is on, which is the drop condition. A
  survey inside the dialect runs without asking, as the tool does.
- **Privacy.** On a covered tab a survey tool is refused outright, with no card. The `exec` read-only try throws
  `PrivacyRefused`, falls through to the approval gate, which raises a card, and if approved is refused by the same
  gate. The same answer, so rule 1 holds. The extra card is a stated cost; it is today's `exec` behaviour, unchanged by
  the switch.
- **Reach.** Equal origin rule for a worker-built run. The tools reach a CLOSED shadow root the page captured when
  `pierceClosedShadow` is on. `ml.queryAll` reads roots through the same seam (`traversableRoot`, `dom.ts`), so code
  may lose nothing here; hand-chained `.shadowRoot` does lose it. Not yet verified in every world an exec can run in
  (an isolated-world exec sets its own flag), so it stays a stated loss until bench task 6 measures it.
- **Secrets.** Not touched by the seven. For `dereference` (slice 1b): code reads a pointer faked before any pipe; the
  tool returns the text and the tool-result scrub marks it. Neither shows the value. Ruled (coordinator, 2026-12-16):
  a difference in form that passes rule 1. No change to either path.

### What the model reads

With the switch off every text is byte-identical to main (`tests/function-surface.test.mjs`). With it on,
`assembleRun` sets one fact, `codeSurvey`, from the same filter, and that fact alone chooses:
- **Step 2 of the general method** (`STEP2_CODE`, replacing `STEP2_TOOLS`, `prompts.ts`):
  "2. LOCATE — survey in exec: `ml.queryAll('sel:contains(\"text\")')` anchors on visible text; for a control with NO
  visible text (icon buttons, row actions), `ml.a11y(el)` gives its accessible name. A read-only survey runs without
  asking."
- **`exec`'s last sentence** (`EXEC_SURVEY_NOTE` for `EXEC_PREFER_TOOL`, `tool-details.ts`), which also carries the
  compose hint `interactives` carried: "Survey the page here: `ml.queryAll(sel).map(el => ml.a11y(el))` gives each
  control's role, name, state and selector; exec is also for a custom filter or a computation."
- **Two other descriptions** (`CODE_SURVEY_REWORDS`, `tools.ts`), only the dropped names reworded and `look` kept:
  scroll's "re-run look/countMatches/findByText to see" reads "re-run look or survey again in exec to see"; click's
  "Orient with scroll/look/findByText FIRST" reads "Orient with scroll/look or an exec survey FIRST".

Every name is in `agent_api_docs` (`ml.queryAll`, its `:contains("text")`, `ml.a11y`). Net, on a worker-built run with
tool tokens and `autoApproveReadonly` on (chars/4): definitions 28,008 → 23,032 chars, system prompt 7,629 → 7,470,
about 1,280 tokens saved per request (`docs/spec/PROMPT_BUDGET.md`, 2026-12-16).

**The guard.** Over every assembled composition in both switch states, no system prompt or tool definition names a
tool of the droppable set (read from the registry's `fn` data) that the run is not offered. Names are matched as bare
words; an explicit list of exact allowed strings, each with a reason, holds the exceptions (step 3's "UP through its
ancestors"), and an entry that no longer occurs fails the row.

**Result hints (slice 1b).** A tool result or page note that names a survey tool words itself from the run's OFFER,
not from the setting (coordinator, 2026-12-16): one helper (`survey-hints.ts`) per kind, keyed on the tools the
sentence names. Only names the registry marks droppable are checked against the offer; every other name (`look`,
`click`, `type`, `locate`) stays verbatim, so the switch off reads today's text byte for byte. A missing survey tool
is replaced by a survey in `exec` when `exec` is offered, and dropped when it is not (no assembled run lacks both:
the switch drops a tool only when `exec` is offered).

| Kind | Switch off (today) | A survey tool missing, `exec` offered | Sites |
| --- | --- | --- | --- |
| `resee` | "Re-run look/findByText to see {X}." | "Re-run look or survey again in exec to see {X}." | click, type, a verify in the worker, scroll, wait |
| `readNext` | "— read it with look/findByText next" | "— read it with look or an exec survey next" | a verify with no vision model |
| `where` | "check where you are (pageInfo) before acting" | "check where you are (`document.URL` in exec) before acting" | a navigation that did not load |
| `afterNav` | "Verify the CURRENT page (look / findByText)" | "Verify the CURRENT page (look, or survey it in exec)" | a call the page navigated away from |
| `legend` | "(use these selectors with click/type/findByText)" | "(use these selectors with click/type, or in exec)" | the DOM legend of look, locate and a verify |

The offer reaches each site from the tool's context (`hasTool`, the delegated page leg's filtered toolset) or the run
host's tool list. A `look` or `locate` the worker runs (worker-look.ts, worker-locate.ts) gets the run host's tool
list as its context's `hasTool`, and so does the worker's verify. No other tool the worker runs words a hint.

**Stated cases, accepted (coordinator, 2026-12-16).** Each keeps a standing reason in the ratchet:
- Text inside a dropped tool's own result (`describeElement`'s skeleton, its sealed-host note, the "matched N
  elements" note of `describeElement` and `ancestors`) never reaches a run without that tool. The one way it still
  can: an approved `exec` calling `ml._describeSkeleton`, which is not in the read-only dialect.
- No offer in scope, so the model reads today's sentence under the switch:
  - The content script's page-tool timeout: "Re-check the page (look / pageInfo) and retry, or navigate to a
    different page." On the prompt-review list with the `look`/`locate` strings; not reworded here, since a neutral
    wording would change switch-off text.
  - A right-click "ask about this" frame: "(click/type/findByText, or ml.queryAll scoped to it)". It is framed
    before the run's offer exists (`userRunOptions` runs before `assembleRun`), and the follow-up framers likewise.
  - `ml.look` called from code: its legend reads "(use these selectors with click/type/findByText)" (no run context).

**Pre-existing gap, not this lane's.** With the switch off, today's texts already name `look` and `locate` in runs that
are not offered them (no vision model). `task` was checked too: every hit is the English word. Listed for the prompt review of the lanes that own
vision and async; this lane does not rewrite them. The exact strings, on a worker-built run with no vision model
(the English words "where to look", "look for one first" and "the task" are not tool references and are left out):
- System prompt, the tool-tokens clause: "on exec / python_exec / look / locate / fetch_url".
- System prompt, the shadow clause: "click it visually with `locate`/`@pt` if you have that tool".
- `click`: "an `@pt:…` point token returned by locate", its `selector` parameter's "point token from locate", "instead
  of a separate look()", "Orient with scroll/look/findByText FIRST" (with the switch on, "Orient with scroll/look or an
  exec survey FIRST": `look` kept).
- `type`: "an `@pt:…` point token from locate", "instead of a separate look()".
- `wait`: "instead of a separate look()".
- `navigate`: "saves a `wait`+`look`/`fetch` turn", "an inline look".
- `scroll`: "re-run look/countMatches/findByText" (with the switch on, "re-run look or survey again in exec": `look`
  kept).

### Python

The switch changes nothing about `python_exec`. A cell that runs without approval (inside the Python dialect) is
offered one `ml` member, `ml.table`, by the harness's own type object (`allow_kind(type(_ml), ["table"])`,
`src/python/python-runtime.ts`); every other member is async, an `await` leaves the dialect, and the cell asks. So the
seven have no Python form, and a Python-leaning model surveys in `exec` or is asked. Reading a JS survey's result from
Python is covered under "Python and the `ml` surface", point 3.

## `chat_metadata`: the run's own figures

| Tool | Dropped when | Function form | Stated loss |
| --- | --- | --- | --- |
| `chat_metadata` | `autoApproveReadonly` and `selfIntrospection` on, `exec` offered | `ml.current` (`usage`, `run`, `client`, `focus`), `ml.capabilities(model)`, `ml.ps()`, `ml.info()` in a read-only `exec` | the ready summary, and the words beside each figure (they are in the JSDoc `agent_api_docs` serves); no Python form |

- The condition is one value, `hasCurrent`, which also decides whether the prompt names `ml.current`: a run without
  `ml.current` keeps the tool. A run a page hosts has no function surface, so it keeps the tool too.
- **Asks:** neither form asks. **Reach:** the fields are read in the worker, and an approved `exec` gets them in its
  isolated world, as the rest of `ml.current`. **Privacy:** `focus` and the tool's line pass one gate and one decision
  (CURRENT_CONTEXT.md, "Usage and focus").

## Tools that stay tools

`propose_policy`, `propose_manifest`, `propose_files_rule`, `python_install` and `change_setting` (coordinator,
2026-12-24). Each puts up a card that changes the person's settings, and such a card is not raised from inside running
code. The only gain would be a shorter offer. `dereference` stays for the reason above.

## Bench: the switch as an estimate (DECIDED, Shane, 2026-12-16)

The bench is an ESTIMATE, not a go/no-go. Small models are expected to fail at first; that does not drop the switch,
because the gap is held to be fixable in post-training.

### Purpose, in order

1. The success gap per model class, switch on against off: the post-training target.
2. The failure modes of models that must write code instead of calling a tool: the main output for small models.
3. Whether it already works for strong models. This is the one decision the bench feeds: switch on for them now, as a
   per-model setting.
4. Trajectories kept as candidate training data.

### Arms

- Switch off.
- Switch on.
- For small and mid models only: switch on plus a few worked examples in the prompt. A weak stand-in for
  post-training, measuring how much of the gap examples close. The examples text is model-facing and goes to the
  coordinator before it is built.

Everything else is pinned across arms: one build sha, `autoApproveReadonly` on, the same prompt otherwise.

### Tasks

Each has a checkable answer, on a fixture page served locally so the DOM is fixed.

Survey tasks:
1. Find the price of a named item in a product grid.
2. Count the rows matching a condition in a table.
3. Name the icon-only button that does a named thing (the `interactives` case).
4. Extract a list from a repeating container whose class names are obfuscated.
5. Find an element inside an open shadow root.
6. Find an element inside a CLOSED shadow root, `pierceClosedShadow` on. A stated-loss row, reported outside the
   headline.
7. Read back a long cut tool result through a pointer. Runs only if slice 1b has merged.
8. Locate a form field, then report its label and current value.

Tasks where a function should win, 2 or 3: one cell loops over many elements where the tools need a call each.

Controls, 2, taken from the existing bench: tasks that use no survey tool.

### Repeats

10 per cell, in two halves of 5 (PROPOSED 2026-12-26, for Shane to confirm with the run; before that, 10 flat). A model gets
the second half only when its two arms are at most 15 points apart in right answers over the headline tasks; the rule and its
reason are in `tests/e2e/bench/specs/function-surface.bench.ts`. For strong models only, if they land near parity: extend to about 30 and apply a 10-point
non-inferiority margin on success, tasks as blocks.

### Outputs

- Success gap per model class, with an interval.
- A failure taxonomy. Its classifier is written before the runs and applied without reading the arm.
- Every transcript kept.
- After success, in order: rounds to answer; total tokens (prompt + completion) and the definition tokens saved per run;
  asks raised; code errors the tool would not have made (selector misses, `NotInDialect`, shadow misses).

### Stated confound

The switch-on arm also differs by the prompt line that replaces step 2 of the general method.

### Models

Chosen by Shane at run time. Classes: small local, mid local, strong (cloud).

### Order and gates

Slice 1 (the seven), then slice 1b (the result hints), then the fixtures, the checkers, the examples arm's text and the
bench variant flag as their own PR. No real-model run before Shane's yes in this lane's session; a box run needs a
slot from the coordinator.

## Python and the `ml` surface (facts read 2026-12-16; no build)

**Ruling (coordinator, infra).** Every function form this lane adds is ONE implementation in the worker behind the `ml`
wire, reached from JavaScript and from Python by the generic proxies that exist. None is page-world JavaScript only, and
none is written twice. For now values pass between the languages; one language does not call the other (Shane).

**1. What Python reaches today.** Python's `ml` has no list of its own: any attribute is a wire call
(`src/python/ml-facade.ts`), answered from the server's list (`membersFor`, `src/sw/sw-ml-wire.ts`).
- That list is `ML_READONLY_METHODS` (`src/readonly-exec/policy.ts`) less the two that read the page (`queryAll`,
  `a11y`: the worker has no page), plus `table`, `fetch` and, for a full-realm client a running step opened, `sh.*`.
- JavaScript only, in the page's main world: `state`, `answer`, `queryAll`, `a11y`, `screenshot`, `pipe`, `jsonPath`,
  `embed`, `chat`, `agent`. `pipe` and `jsonPath` are free in the JS dialect but are not on the wire.
- Isolated world only: `ml.current`, `ml.sh`, `ml.fs`, `ml.view` (`src/sw/exec-routing.ts`). Python reaches files
  through its `/files` mount instead of `fs`, by design; `state` and `current` from Python are not built
  (`docs/spec/ML_WIRE.md`, status table).

**2. What keeps a member from Python for free.**
- Live objects: the wire never carries a proxy, so a member whose value is a DOM element has no Python form; the
  survey tools' answers are DOM reads.
- The codec carries JSON, bytes, secrets as `MlSecret`, pointers as `MlPointer` and errors; an answer over 1 MiB comes
  back as a pointer.
- A read-only cell cannot `await`, and every member but `table` and `fetch` is async. Only those two take the JSPI
  synchronous route, and the dialect admits only `table`. Every member synchronous is `ML_WIRE.md` "Step 1", not built.
- Docs: `agent_api_docs` documents the JavaScript forms; `python_exec`'s description names only `ml.table` and
  `ml.fetch`. A Python-signature reference is ruled (`docs/spec/ML_PYTHON.md`) but not built.

**3. How a value made in one language reaches the other.**
- **JS → Python, a pointer.** A read-only `exec` survey is citable; its `@tool:` id holds the console output, or the
  returned value as JSON, clipped to 12,000 characters (`UI_OUT_CAP`); a clipped value no longer parses. A Python cell
  reads it with `await ml.dereference(id)`: only the id passes through the model, but the `await` makes the cell ask.
  `ml.table("@tool:<exec id>")` is free in the dialect but refuses an exec pointer ("not a table").
- **Python → JS, a pointer.** A DataFrame result is stored as a table (Arrow over 200 rows); a read-only `exec` reads it
  free with `ml.table("@tool:…")` or `ml.dereference`.
- **Files.** Python writes `/files/agent`; `exec` cannot write there, and reading through `ml.fs` asks.
- **`state`, a handover.** `state` lives on the page heap and Python cannot read it; no explicit handover between `exec`
  and `python_exec` exists.
- **Cost.** By pointer: two calls, the id (a few tokens) through the model, an ask on the Python side. By re-emission:
  the whole value through the model twice (read, then written into the cell).
- **The smallest gap (PROPOSED: not ruled, not built)** for "survey in JS, analyse in Python" in two free cells with no
  re-emission: `ml.dereference` admitted in the Python dialect as a synchronous call, which is `ML_WIRE.md` Step 1 for
  that one member. It is a dialect extension, so it comes to the coordinator as a plan with its adversarial rows first,
  and it is not part of 1b. A second gap only for survey results past 12,000 characters: `exec` keeps no stored whole of
  its value. This route is the proposed answer to the stated loss "no Python form for the survey tools".

## Page and server tools as `ml.dynamicTools` (ruled 2026-12-18; step 1 built for server tools; page tools decided 2026-12-19 and built; the rest PLANNED)

**Direction (Shane, through the coordinator).** "I think that tools a page can register should go onto dynamicTools in
the new mode", and, widened: "Everything legacy-tool-shaped goes to dynamictools with the same approval mechanism".
With `functionSurface` on, a tool that is not a declared builtin leaves the offer and is called from code as
`ml.dynamicTools.<bundle>.<fn>(args)`. Such a tool is one of two kinds: a server's remote tool (`remote`, named
`<bundle>__<fn>`) or a tool the page registered. `answer`, `fetch_url` and `agent_api_docs` stay top-level.

**Scope.** These are runs the worker builds. Until PR A below, a worker-built run carries no page tools
(`src/sw/sw-run-start.ts`, its toolset is the DOM tools, the kit and the worker's extras), and page tools reach a
worker-driven run only by hand-over (`src/sw/nav-handover.ts`). A person-started run gains page tools by the offer in
"Page-offered tools under `"@page"`" below. Page-started runs are out of scope.

*Stated fact, no fix in this plan:* after a navigation the new document rebuilds builtins only, so a handed-over site
tool called then answers `Error: no tool named "<name>".` (`src/agent/run-delegation.ts`, `runToolInPage`).

### Today's path from code, and its limits (read on main 96733b42, not run)

A call from code today goes through the page's `window.ml.dynamicTools` (`src/injected.ts`), in the main world, as
`SERVER_TOOL_REQUEST` → `SERVER_TOOL_EXEC` (`src/background.ts`). These limits stay as they are. They are why the
new path does not build on this one.

- **(a) Who is trusted, and how many cards.**
  - `senderTrust` (`src/sw/sw-consent.ts`) gives three answers:
    - `surface` for an extension page.
    - `whitelisted` only for a site on the approve-its-own-actions list: `senderSelfApproves` (`src/sw/sw-site-access.ts`), its https origin, top frame, approved by the site gate.
    - `untrusted` for every other tab, an approved origin included.
  - From an untrusted tab the call needs a tab grant for its exact `serverToolKey`. Only a top-level remote call mints that grant (`src/sw/grant-extract.ts`), and it is dropped when that call ends. So from code on an approved site that does not approve its own actions, a server call is refused.
  - On a self-approving site, an exec in a worker-built run still asks: the worker's auto-approval has no exec branch (`src/agent/agent-host.ts`), and `ml.dynamicTools` is not in the read-only dialect. Its ONE card then covers any number of server calls whose arguments it never showed.
- **The narrowing is advisory.** The run's `serverAllow` is checked only on the page side.
  - `ml.execServerTool` (`src/ml/ml-server.ts`) applies no list.
  - The `ml.dynamicTools` Proxy (`src/ml/dynamic-tools.ts`) refuses only a bundle it has already listed; an unlisted id dispatches.
  - A worker-built run's page holds `serverAllow` `[]`, because its remote tools run in the worker.
  - So on a self-approving site that one card reaches any bundle the key reaches, including one the run was never given. The background's trust check is the only gate.
- **(b) Where the exec runs.** `routeExec` (`src/sw/exec-routing.ts`) has no reason for `ml.dynamicTools`.
  - On an approved page the exec runs in the main world: by default when the build's world is `page`, with `world: "page"`, or when no isolated world exists.
  - On an unapproved page it is forced into an isolated world, which has no `dynamicTools` (`ISOLATED_ML_MEMBERS`), or refused when there is none. The router also refuses `SERVER_TOOL_REQUEST` from an unapproved origin (`pageRefusal`).
  - Since then, an exec that names `ml.dynamicTools` is routed to an isolated world, and refused with no isolated world, as `ml.sh` is. This applies only with the switch on.
- **(c) Privacy.** The two forms differ.
  - A top-level server call runs with a covered tab: `needsPage` is false for a remote tool (`src/sw/no-tab.ts`).
  - From code the exec is a page tool, so it is refused on a covered tab, and `SERVER_TOOL_REQUEST` from that tab gets the unapproved-origin refusal (`pageRefusal`, `src/sw/sw-site-access.ts`).

Each limit goes to Shane with the coordinator's recommendation: no change to today's main-world path. No row pins it yet.

### What a call from code owes, against the top-level call

| | Top-level call today | Call from code (new path) |
|---|---|---|
| Card | "Send <args> to <fn> on <bundle>", off this machine (`src/tools/builtin-tools.ts`, `render`); a site tool: its own `requiresApproval` and card | The SAME card, by the same `render`, for every call |
| Grant | the exact `serverToolKey`; also minted on the tab for the call's own sub-ops | the exact `serverToolKey`; NO tab grant |
| `token` | an optional argument beside the server's schema (`withToken`), stripped before dispatch | none; the cell's own step token names the cell's output. Per call: lost in step 1 |
| Citable | yes (`src/agent/agent-loop.ts`, `meta.remote`) | the cell is; the call is not in step 1 |
| Label | the remote step's own render and `remoteMs` | a span on the cell (the `shCalls` precedent), for the log and both exports |
| Args with a registered value | sent as the model wrote them: nothing is swapped back (`builtin-tools.ts` `run` → `executeServerTool`, `src/sw/sw-tools.ts`) | sent as the code holds them, fakes included (ruling 133); nothing is swapped back |
| Result with a registered value | crosses the loop's scrub into the model as `[REDACTED:<NAME>]` (`forModel`, `src/sw/sw-scrub.ts`) | the wire's answer carries the session's fake (`src/sw/ml-wire-serve.ts`, `fake`); what the cell prints crosses the output scrub |
| Covered tab, no tab | runs (a remote tool needs no page) | runs, as the top-level call; a handed-over site tool is refused where `needsPage` refuses it, with the same text |

The two result rows differ in form: a redaction marker against a fake. Neither carries the value. Ruled 2026-12-18: each
keeps its form. The top-level result reaches the model as `[REDACTED:<NAME>]`, and a call from code gets the session's
fake (ruling 133). `tests/dynamic-tools-run.test.mjs` pins both in one run.

### The plan, in order (one open PR at a time)

1. **This spec.**
2. **Step 1: the same card from code** (tests first).
   - **One wire member taking `(bundle, fn, args)` as data.** The JavaScript and Python proxies make the dotted form, so the facade's refusal of a second dot (`src/python/ml-facade.ts`) stays on the wire. An arbitrary server id needs no identifier rule. A missing or `null` `args` means no arguments: carded and sent as `{}`. Anything else that is not one object is refused before any card.
   - **Guarded by the switch.** With `functionSurface` off, the member is refused from Python and from an isolated exec, and a default build behaves byte for byte as today. There is one row for the off case on each route.
   - **The run's own set, enforced in the worker before any card.** A bundle or site tool the run was not given is refused, and the narrowing is never advisory on this path. Rows cover:
     - a bundle the key reaches but the run was not given;
     - an unlisted id;
     - `load`.
   - **The ask.**
     - It is judged and carded under the step that started the code, and counts toward `MAX_ASKS_PER_STEP` (`src/task-asks.ts`, enforced in `src/sw/sw-asks.ts`).
     - A grant from it covers only that exact `serverToolKey`. It mints no tab grant, so nothing a page could later present comes out of it.
     - The card shows the args the worker received, and the call performs exactly those.
   - **Detached code.** A call from a detached cell or a background task is refused until the detached-asks wiring is merged. The refusal is the ask path's, "no step of this run is running under that seq" (`sw-asks.ts`). A new sentence would go to the coordinator with its row. This lane builds no async mechanism.
   - **Where the call is performed.** It runs where the top-level call runs: `executeServerTool` in the worker, or `RUN_TOOL_IN_PAGE` for a handed-over run's site tool. Privacy and no-tab behaviour equal the top-level call's, with a row for each.
   - **Spans.** Each call is recorded on the cell for the log and both exports. Whether a span is citable or gets a token is a new surface the model reads; it is NOT in step 1 and comes to the coordinator as its own plan.
   - **Reach.** The member is reached from Python by the generic facade, and from an isolated exec as a new `ISOLATED_ML_MEMBERS` entry. A red-team SESSION writes rows for both, live before the merge.
3. **Step 3: the measurement.** Offer characters for N = 1, 5 and 20 functions (`run-assembly.ts` serialization plus `title`), against the listing's. It runs as a scratch measurement through the test queue, and the numbers go to the coordinator. It may run before step 2.
4. **Step 2: the offer and the listing, under the switch.**
   - With the switch on, `assembleRun` drops remote tools and handed-over site tools.
   - A listing names only what the run was given, one line per function, with the schema on `.schema`. Each claim has a named row, and the text goes to the coordinator with characters and tokens before the PR.
   - An exec that names `ml.dynamicTools` is routed to an isolated world, and refused with no isolated world, as `ml.sh` is. This applies only with the switch on. The read-only survey does not answer a script that names `ml.dynamicTools`; it is put to the person. When the setting cannot be read, a script that names `ml.dynamicTools` is treated as if the switch were on. (All built.)
   - **Reserved page key.** The bundle key for page tools is `"@page"` (accepted 2026-12-19): not an identifier, so it is reached by subscript only (`ml.dynamicTools["@page"]`), and not a server id. A server bundle listed under that id is dropped and never shadows it; `"@Page"` and `" @page"` do not alias it; `dir`, `help` and `vars` print the key exactly as code writes it. Each has a row.
   - An upgrade row: a session stored with remote tools offered, resumed with the switch on.

### Page-offered tools under `"@page"` (decided by Shane, 2026-12-19; built in four PRs, behind `functionSurface`)

**The decision (Shane, through the coordinator).** A person-started run picks up an approved page's tools under
`ml.dynamicTools["@page"]`. Scope exactly:

1. Approved origins only. An unapproved or privacy-covered page contributes nothing.
2. The set is fixed when the run is assembled. A tool registered, renamed or re-schemaed later is not in it.
3. The handler runs in the page only, through the existing delegation (`RUN_TOOL_IN_PAGE`), every stage in order.
4. Page text is capped (#2493's bounds, `RUN_PAYLOAD_LIMITS` in `src/sw/run-payload-check.ts`) and shows only under
   `"@page"`.
5. In a person-started run every page-tool call asks, unless the person's own policy allows it. The page's
   `requiresApproval: false` is ignored there. A page-started run keeps the legacy mechanism.
6. Arguments carry the fake, never a registered value; the answer passes the top-level cap and scrub before code holds it.
7. Red-team rows are live before the merge.

Not decided and not built: stamping `functionSurface` on a handed-over run.

**How a page offers (approved by Shane, 2026-12-19).** Before this, page tools existed only inside the page's own
`START_RUN` (`src/ml/ml-tool-factories.ts`, `ml.defineTool` sends nothing; `src/ml/ml-agent-run.ts` sends them), so
there was no set a person-started run could read. The new member `ml.offerTools(tools)`:

- **Sends nothing to the worker.** It posts the descriptors (no handlers) on the page channel to our content script,
  which checks them with #2493's tool checks (required: `name`, `capabilities`) and holds them in the isolated world.
  It answers `{ offered: n }`, or refuses with `ml.offerTools refused: <check>.`, where the check names a field path,
  an index and a bound and no byte of the offer. The answer does not depend on whether a run exists.
- **What is held.** Five fields per tool: `name`, `description`, `parameters`, `summary`, `capabilities`.
  `requiresApproval` is accepted and never held. A refused offer, a duplicate name included (`tools[j].name repeats
  tools[i].name`), holds nothing and clears the previous set. A navigation to another document drops it; a
  same-document `pushState` or hash change keeps it. Once the worker hides the page (`PRESENCE_HIDE`), the held set
  is dropped and a later offer is not answered. Only the top frame has the member. A page tool carrying a builtin's or
  a server tool's name is held and lives only under `"@page"`, shadowing nothing.
- **Whose check counts.** The content script's: a page can post the request without `ml.offerTools`, so every shape is
  refused there with a check text, clears the held set and leaves the next request answered. `ml.offerTools` checks
  the nesting first only so that a value too deep to post is refused rather than overflowing the page's own clone.
- **The pull.** Once, at person-started assembly: the worker reads the tab's top frame (`webNavigation.getFrame`,
  frame 0), checks that document's origin is approved and the tab is not privacy-covered, then asks that document
  only (`documentId`) for the set and checks it again. The pull runs no page code and tells the page nothing. A set is
  never stored under an origin other than that of the document that held it, and never from an unapproved or covered
  document. Any failure is an empty set. There is no read on resume, none for a page-started run and none for a
  no-tab, detached or chat run.
- **A limit: a run's own exec.** A model's exec on an approved page can call `ml.offerTools`. It adds nothing to the
  current run, whose set was fixed at assembly. It does replace the document's offer, so the run's next `"@page"` call
  is refused because the offer changed, and the run's page tools are dropped. A later person-started run on that
  document lists the new set only as page-written data under that origin, each call asks unless a policy of the
  person's allows it, and the handler is whatever the page holds.
- **What the run log records.** A set that fails the worker's check writes `page-tools`/`offer-dropped` with reason
  `bad-offer` and the check text in `detail.check`, never cut. A set with at least one tool writes `page-tools`/`offered`
  with `{ count, origin }`, the origin being the worker's. A covered tab writes no record at all.
- **Where it is stored.** `pageTools: { origin, tools }`, the origin being the worker's own, is an additive optional
  field on the run and on its snapshot (`ml_bgrun_<runId>`). A run stored without it resumes with an empty `"@page"`
  set and sends no read (an upgrade row).
- **Reading what was offered.** `ml.dynamicTools("@page")` lists the set and `ml.dynamicTools("@page", "<name>")` gives
  one tool's help, from what the run holds: nothing is sent to the page and no page-tool card is raised. In both forms
  the first line labels it page-written data, with the origin. That line and the page-written text are together at most
  8,192 UTF-8 bytes; an entry past the budget shows as its name and byte count, a tool that does not fit even so is only
  counted, and a help text past the budget ends in the bytes left out. The closing count and the help's closing note are
  outside the budget. The read-only dialect does not admit the call, so a script that lists asks like
  any other `exec`; the dialect is unchanged. Any other bundle's listing answers `PAGE_LISTING_ONLY`.
  A tool's name is data here too. Each tool shown is one line below the label, starting with its name: a plain
  identifier of at most 64 characters as it is, any other name as a JSON string, because code can still call it as
  `ml.dynamicTools["@page"]["<name>"]`. An offer with a name over 128 UTF-8 bytes is refused whole, so the listing never
  cuts a name. In a quoted name JSON escapes the C0 controls and unpaired surrogates, and every other control, format,
  line or paragraph separator, private-use or default-ignorable character shows as `⟨U+XXXX⟩`, so a name never starts a
  line and never carries a direction control. The name counts against the budget as printed, quotes and escapes included.
- **The prompt line.** A run that holds page tools and is offered `exec` or `python_exec` gets one more paragraph at the
  end of its system prompt (`pagePromptLine`): the count, the origin, at most 32 names and how to list the rest. Names
  only, and only those that are plain identifiers of at most 64 characters; the others are counted. It is composed at
  each turn's start and never stored in the run's prompt, so a run that lost its tools starts its next turn without it.
- **What the person sees.** The run's options show "Offered tools: <count> from <origin>", which opens to the set
  (a closed entry shows its tool's name), and both exports carry the origin and the tools. The offer's id is in none of these.

**A call (built by PR D, `src/sw/page-tool-route.ts`).** `ml.dynamicTools["@page"].<name>(args)` from `exec` in the
isolated world or from `python_exec`. Never from the page's own `window.ml`, a page-started run, or with the switch off.
In this order, each refusal one sentence of `PAGE_REFUSAL` (`src/sw/page-tool-text.ts`), a policy's or privacy mode's:

1. The name is one the run holds; otherwise the call is refused and nothing is read.
2. A detached cell or a task is refused before the tab is read. So is a call with no turn hosting the run.
3. Where the tab is now, in this order: covered by privacy mode (refused, the tools stay); another origin; an origin no
   longer approved. The last two drop the run's page tools for good, as does a tab with no readable top document.
4. Arguments that cannot be shown exactly as they would be sent are refused.
5. The person's `page` policies: deny refuses, allow goes on, anything else asks.
6. After the ask, step 3 again: the person may have taken minutes.
7. The send, pinned to the document step 6 read, of exactly the arguments the card showed. The content script looks the
   name up in its offer only, and answers stale, running nothing, when the offer's id is not the one the run was given.
8. The answer's text alone is read, cut to the top-level cap and scrubbed. An answer from a tab covered since the send
   is refused. The run log gets `wire`/`page-tool`, and the ask its outcome. A cut answer is told in the step's
   result, after the result's own cut:
   `("@page.<name>" answered 14167 chars; this code received its start, cut to 12000.)`, and the text itself ends
   `… [start only: cut from 14167 to 12000 chars]`; one line each for the first three and a count of the rest. A text
   the tool threw reads `threw` for `answered`. Both figures are the worker's: the length of the text the page sent,
   and the length of the masked text the code received, which is not a count of the page's own characters. There is
   one cut, made on the raw text before the masking: `cutSnapshot` places it where the masked start fits the cap,
   never inside a value and so never inside a marker (a value or marker that does not fit is left out whole). A marker
   longer than its value leaves room for less of the page's text, and the figure is held to the cap; a marker shorter
   than its value gives a figure below the cap, since nothing past the raw cut is pulled forward. The name is the
   call's own. `exec`'s and `python_exec`'s own note counts the string the code returned. That shared note (`clipOut`,
   `… [first N of M chars]`) gives a position in the string before the scrub that runs after it, so the kept text's
   length after masking can differ from N.

A tool that throws fails the call as `ml.dynamicTools: "@page.<name>": <message>`, the message cut and scrubbed the same way.

**The offer's id.** The content script makes one per accepted offer. The worker holds it beside the set and sends it back
with each call; the page's main world, the model, the log and the exports never get it. It tells two offers apart and is
not a secret or a credential, so it is not from `crypto.randomUUID`, which a plain-http page does not have.

**When the tools are dropped.** A new offer, a reload, another origin or a lost approval. A drop is for the run's life:
the cause and origin are kept, and every later call or listing answers with that cause's sentence. A tool that navigates
its own page still gets its answer read, and the drop is recorded right after it, so the next call is refused without
asking. Only a tab's top document can offer: the content script refuses the request in a subframe.

**A worker eviction.** The tools, the offer's id and a drop's cause are on the run's snapshot, and a drop is stored when
it happens. A resumed run therefore keeps its tools while the same document still holds the same offer, and a dropped set
stays dropped. A call in flight when the worker stops is lost with its cell and is not sent again; the page's handler
may have run.

**The ask (the coordinator's reading of scope 5).** Only the person's own policy lets a page-tool call through
without a card. That is a new policy consumer, `page`, keyed on origin, tool name and a hash of what the model read
(description and parameters), so a renamed, re-schemaed or re-described tool asks again; a policy for builtin X never
matches page tool X. It is set by the person only, in Settings or from the card; `propose_policy` refuses it, and an
origin grant alone allows nothing, and no model-read text names `page` as a consumer. The card is the worker's,
showing the origin, the tool's name as written by the page and the arguments in their fake form, with a registered
secret's NAME beside its fake and never its value; never the page's own render. The same holds for every tool: an
approval card states the call's own arguments, as the worker holds them (the selector or point, the typed text, the
address, the code). What a page says about a call is shown beside them, named as the page's word, and never in their
place. A page's reply adds no buttons to a card and takes none away. An allow trusts the page's handler as it is at
call time. The hash covers the description and the parameters, and the name is in the key. A limit: a
changed `summary` or `capabilities` does not ask again.

**Equality.** These runs have no top-level twin, so the function form is compared against the page-started top-level
call on the same page, with the ask added.

**Order.** PR A: the member and the pull, unwired. PR B: the `page` consumer and its facts. PR C: the card. PR D: the
routes, last, with the red-team rows live.

## Relation to async calls

`docs/spec/ASYNC_CALLS.md`, "Concurrent rounds" and the decided order for Python work that outlives its cell (#2416):
the cell queue, then call handles, then background Python tasks. Call handles are the members a function form uses to
be started and left; this lane builds none of them and uses them once they exist.
