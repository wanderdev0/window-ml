# Spec: artifacts, pages the agent writes and nothing can send anywhere

**Status: spec-wip, nothing built.** Written 2026-10-24 from [issue #320](https://github.com/wanderdev0/window-ml/issues/320)
(the "agent canvas", refined 2026-10-23 into artifacts) and a design session with @parawanderer the same day. The
decisions marked RULED are theirs; everything else is proposed. The spike that answered the open questions is
[docs/plan/artifacts/SPIKE.md](../plan/artifacts/SPIKE.md) (2026-10-24); what it changed is marked "(spike)" below.

## The problem

An agent can only show what the transcript draws: text, a table, an image, a code cell. A todo list over data it
gathered, a figure from `python_exec` with controls beside it, a view of `ml.current`, a small dashboard: each needs a
page, and a page the MODEL writes is code the model wrote, which is exactly what a prompt-injected model would use to
send the conversation somewhere.

An artifact is that page, made safe by construction: the model writes its markup, style and scripts as DATA, the
extension runs the scripts through a mediated evaluator, and nothing reachable from them can make a request.

It is not web development through the host. A project built with `ml.sh` is files on the host's disk, served by a
real server on its own origin: ordinary shell work. An artifact is part of the extension, has no files, and is
private, isolated and permissioned by default.

## What an artifact is

```
{ id, title, version, body, css, scripts[], state }
```

- **`body`** is HTML, with our elements for what an answer can draw (pointer embeds, diagrams, Markdown prose), and
  an optional `format: "markdown"` for an artifact that is mostly prose. See [The body](#the-body).
- The HTML it produces is sanitized on every write with an allowlist (DOMPurify): no `<script>`, no `on*` attribute,
  no `<meta>`, `<base>`, `<link>`, `<iframe>`, `<object>`, no form `action`. A `src` may only name a pointer
  (`@tool:<id>:out`, `@artifact:<id>`), which the host resolves to a `data:` URL. An `href` opens only through a
  host-drawn "open this URL?" that shows the whole URL.
- **`css`** is kept as written; the frame's CSP stops any load it names.
- **`scripts`** are source text in the read-only dialect's grammar, run by the [artifact realm](#the-artifact-realm).
  They are parsed when a version is WRITTEN, so a refusal reaches the model in the tool result, not at render time.
- **`state`** is JSON held by the host, never by the frame. See [State](#state).

### The body

HTML is the base, because varied layouts are expressed better in HTML than in Markdown (@parawanderer, 2026-10-24).
Everything an answer can draw is an element, so an artifact can draw it in any layout:

- **`<ml-embed ref="@tool:<id>:out">`** shows a pointer's value, as an answer's `![…](@tool:…)` does.
- **`<ml-mermaid>`**, **`<ml-chart>`** and the styled components below.
- **`<ml-markdown>`** holds Markdown prose, rendered by the answer renderer, so `![…](@tool:…)`, ```` ```mermaid ````
  fences, math and the [attribute block](#showing-one-in-an-answer) work inside it as they do in an answer.
- **`format: "markdown"`** is shorthand for a body that is one `<ml-markdown>`: an artifact that is mostly prose.
- **Dynamic content** is built by a script with the same elements: a todo row a script creates from `state` can hold
  an `<ml-embed>`. One element type serves both.
- **The HOST draws every embed, not the frame.** The frame cannot make a frame (`frame-src 'none'`) and holds no
  pointer it was not given, so an `<ml-embed>` asks the host by message; the host resolves the pointer and sends back
  what to show: a `data:` image, a sanitized table, a diagram's SVG from the existing mermaid frame as an inert
  `<img>`. Showing a value does not hand it to the artifact's scripts; reading one (`pointer` in the realm) is
  separate.
- **Rejected:** a JSON component tree. Safest of the three, but verbose, and models write it worse than Markdown or
  HTML.

Views nest here (2026-12-03, PROPOSED, nothing built): a provenance view drawn as an `<ml-embed>` whose ref names a
handle and a view, drawn by the host like any embed, with a count of verified views in the host-drawn border.
[`PROVENANCE_TEMPLATES.md`](PROVENANCE_TEMPLATES.md), "Views and artifacts". A pointer embed and a nested view are
both [protected elements](#protected-elements) (direction RULED 2026-12-07).

Every write makes a new VERSION; old versions are kept and can be opened. Code is immutable per version; state is not
versioned with the code, so a rewrite of the scripts keeps the data.

## Who owns one

One mechanism, two owners (issue #320):

- **A conversation** owns it: its state lives with the session record, syncs and archives with it, and dies with it.
  A fork copies it at the fork point.
- **The person** owns it: a named personal page with its own list, until deleted. "Keep as page" promotes a
  conversation's artifact. A run writing a personal page needs a per-page grant.

Phase 1 is conversation artifacts only.

### The source as files

PROPOSED (Shane's thought, 2026-12-07; not decided, nothing built): "it would be interesting if the base files for our
"artifacts" could be stored as files in `/shared/` or `/files`, this way sessions could reuse them." What follows:

- **The walls do not change.** The source is already untrusted data.
- **Checks move from write to load.** Anything can write a file, so sanitising, parsing and the test render run when
  the artifact is LOADED, not only when the tool writes it.
- **Versions need the host to snapshot the file on load**, since a file can change under it with no write through us.
- **Proposed split:** the source in the file, the state with the session. Two sessions then share a base without
  sharing data.
- **Not checked:** how `/shared` is scoped across sessions, beyond `/shared/packages`.

## Writing and editing

RULED in direction (Shane, 2026-12-07): the model can act on the LIVE artifact, not only on its source. Nothing
built. Their words: "I think models should be able to "attach" all the tools to their currently "running" artifacts.
The same tools the model would otherwise be able to use on a website, but probably with more freedom - e.g. you could
enable/allow the model to modify the page using JS. Downloading the page would let you download the live-modified HTML
as a single file with baked data (inline JS, CSS, html with current edits). So it is not an "app coder" with a
"compilation" step, and instead more interactive than that. The user's live changes in the UI are reflected for the
model." And, after the coordinator's recommendation: "Yeah I think we should let it operate on the live DOM in this
way. I think that makes it more useful. I think the "app builder" loop isn't ideal for what this should be".

Superseded 2026-12-07: "RULED: the model edits the SOURCE, never the live DOM. A live edit is lost on reload, is no
version and does not export." Each of those three reasons is answered below.

- **The stored truth stays the pair (source, state).** The page is `render(source, state)`. A live edit is a script
  the model runs in the [artifact realm](#the-artifact-realm), over the same `root` and `state` an event handler gets,
  with the same step budget, sanitizer pass and host diff. The person sees the page change with no rewrite and no new
  version of the code.
- **Why (source, state) and not the live tree as the truth.** The same artifact can be open on several surfaces (the
  Dock panel, an embed, the phone). With (source, state) each one redraws and they agree. A live tree as the truth
  would need its edits synced between them.
- **The old reasons, answered.** Lost on reload: a change that lands in `state` persists, as state already does. No
  version: code versions are unchanged, and the log records the script the model ran and who wrote the state (as
  [State](#state) already records who wrote). Does not export: the export bakes the current state, so it equals the
  live page.

PROPOSED (the coordinator, 2026-12-07; not decided):

- **A live script needs no approval.** The realm has no outflow by construction, so a write there has no effect
  outside the artifact. The caution in [State](#state) still holds: what the model then READS from an artifact is
  labelled data, and it is a prompt-injection path.
- **A change to `root` that is not derived from `state` is gone at the next redraw**, unless it is kept. Keeping it
  means the HOST writes a source patch as a new version, with the diff computed by us, never claimed by the model (the
  `revises` rule below).
- **What the person typed into a field not bound to state is not visible to the model today**: only state writes
  are. Whether the model's read of the live artifact includes such field values is open.
- **The surface** is either the `artifact` tool with a `run` field, or `ml.artifact(<ref>)` gaining a run member
  reached from `exec`. Either is a new tool capability or `ml.*` member, so it needs the red-team pass (AGENTS.md).

The source is written as before:

- **A builtin tool** (`artifact`, in the tool registry) creates one and writes a version: whole fields, or a
  `str_replace`-style edit of one field (`old` → `new`, unique match), the shape models patch text with best.
- **`exec`** reaches an artifact through an `ml.artifact(<ref>)` handle: it READS the rendered artifact
  (`querySelector` over its tree) to check its work, and WRITES through the same edits the tool makes. A live write
  (a script run over `root` and `state`, above) is the PROPOSED addition. Reads keep read-only `exec`
  auto-approvable. RULED: an edit re-renders the artifact wherever it is being shown.
- **`python_exec`** gets the source as a pointer value, transforms it, and writes it back as a new version.
- Each write lists what changed: the diff is computed by us between versions, never claimed by the model (the
  `revises` rule, `contract-render.ts`).

**A test render on write.** The scripts run once against the current state when a version is written, so a dialect
refusal, a thrown error or a spent budget comes back in that call's result.

### Protected elements

RULED in direction (Shane, 2026-12-07), nothing built: a pointer value drawn in an artifact (an `<ml-embed>` whose
ref names a pointer) and a nested view are PROTECTED elements. No script, the artifact's own or the model's live one,
and no source edit can change how the host draws them. Their words: "I assume you may need another concept that comes
down to "protected DOM elements" which would encompass pointer objects rendered in the artifact or templates. So that
the model can't edit their HTML/rendering to change what the user sees them as. So the provenance keeps being displayed
normally. Of course the model could hijack elements on top of them or draw fake ones, but I'll say I accept the
limitation, and we could build the container UI to let you identify the real ones externally"

PROPOSED (the coordinator, 2026-12-07; not decided):

- **What a script holds of one.** A node with its tag and attributes and NO children. The drawn content is never part
  of `root`. A script can add one, remove one, move one, or change which handle or view its `ref` names. The host then
  resolves that ref itself, and an unresolved or foreign ref draws as unresolved.
- **The same rules for every embed.** This generalises to every `<ml-embed>` what
  [`PROVENANCE_TEMPLATES.md`](PROVENANCE_TEMPLATES.md), "Views and artifacts", proposes for a nested view. The box
  rules proposed there, against the artifact's CSS, apply to a pointer embed and a nested view alike.
- **A write into one is dropped.** If a script writes children or text into a protected node in `root`, the host's
  diff drops them, and the run's result says so to the model, so the drop is not silent.

ACCEPTED LIMIT (Shane, 2026-12-07): the artifact can cover a protected element, hide it, or draw a fake that looks
like one. A mark seen inside an artifact proves nothing by itself. The answer is outside the frame: the host-drawn
container lets the person identify the real ones (their idea: "we could build the container UI to let you identify
the real ones externally"), as the nested-view row of [What must be impossible](#what-must-be-impossible) says.
PROPOSED: that border control lists and counts every protected element the host resolved, pointer embeds as well as
views, and can show them with the artifact's own content off.

### Live append

Shane, 2026-12-07: "Which does make you question if you could live-append either of the two instead of recompiling
the base file?"

Yes, and nothing new is needed: it follows from what is already specified. A script may create an `<ml-embed>`
(pointer or view) as it creates any element ([The body](#the-body)), so the model's live script can add one to a
running artifact with no rewrite of the source.

PROPOSED (the coordinator, 2026-12-07; not decided), the durable form: the artifact keeps its list of refs in `state`,
and its own script draws an embed per entry. The model's live script appends a ref to `state`. That persists, exports
and redraws on every surface, with no new code version. An embed added to `root` only, not derived from `state`, falls
under the PROPOSED item above: gone at the next redraw unless the host keeps it as a source patch.

## Showing one in an answer

An artifact is embedded like a tool output, with the inline image form the prompt already teaches
(`![caption](@tool:<id>:out)`, `prompts.ts`):

```
![budget board](@artifact:<id>)
![budget board](@artifact:<id>){side}
![the rows](@tool:<id>:out | head -n 20){collapsed}
```

RULED: placement is a THIRD layer, with its own position. Inside the ref, `:part` says WHICH value; after `|`, the
pipe says what is drawn FROM it; a trailing attribute block (the Pandoc / kramdown / markdown-it-attrs convention)
says WHERE it goes. It applies to every embed, not only artifacts.

- **A hint is a request, never a command.** A surface that cannot honour one draws the default: `side` is inline plus
  an "open beside" control wherever there is no Dock (the sidebar, the DevTools panel, exports), and on the phone,
  where the Dock draws an open panel full screen, so nothing sits beside the answer. An unknown or malformed block is
  dropped: never shown as text, never an error. Exports keep the raw text.
- **`side` means the CANVAS PANEL** (NOT BUILT). Where there is a Dock (the chat page, `docs/dev/chat-page.md`,
  "Panels dock to an edge"), `side` asks for the artifact to be drawn in the canvas panel. That is an ordinary Dock
  panel, not a pane of its own: the person moves it to any edge, tabs it with other panels, splits and resizes it,
  and the Dock remembers where they put it, as for every other Dock panel. The hint never picks the edge and never
  moves a panel the person placed. It only asks that the embed be shown in that panel. Confirmed by Shane in the
  coordinator's session, 2026-12-05; their reason, relayed from the Chat Page session: "since it's such a general
  purpose UI rendering component". Nothing else here changes: the hint stays a request, and exports keep the raw text.
- **First vocabulary:** `side`, perhaps `collapsed`. The parser accepts `{side}`, `{.side}` and `{placement=side}`;
  the spelling the prompt teaches is chosen by a panel of models.
- **Rejected:** a `| side` pipe stage (a pipe goes value to value, and order would start to matter); the image's
  title slot (`"side"`), where models put real titles.
- **An embed is LIVE: the latest code with the live state.** An artifact is a whiteboard that is updated over time
  (@parawanderer, 2026-10-24), and every embed of it is a window onto the one board.
- **Each answer records a SNAPSHOT** of the version and the state when it was written (state is small JSON, capped).
  The embed has "as of this answer", which draws the snapshot read-only, with no script writing state: an old answer's
  "3 items left" still reads right. Exports draw the snapshot, since the log carries what the model saw. Undo restores
  a snapshot as a new version. Old code never meets new state: it is the live board, or a version with its own state.
- **References** take the three forms `@tool:` has, told apart by shape (`docs/dev/pointers.md`): a quoted label, a
  minted id, a bare word for the latest. `ml.answer.add("@artifact:<id>")` and the `answer` tool resolve it through
  the same path.

Dock panels carry a CATEGORY (confirmed by Shane, 2026-12-05; NOT BUILT): user (Files, Pinned messages, the canvas) or
dev (Resources, the bench, the run log, run state). The category decides three things only: where a panel is opened
from, whether the calm view offers it, and the tab order in a shared group. Moving, resizing and remembering are the
same for both. A panel with no category reads as dev.

## The artifact realm

RULED in direction (2026-10-24): the model never writes a script that the browser runs. The scripts are data, run by
the read-only dialect's evaluator (`docs/dev/readonly-exec.md`) in a realm of its own beside the page, the worker and
the policy realms (the three built ones; a view realm is proposed too, [`PROVENANCE_TEMPLATES.md`](PROVENANCE_TEMPLATES.md)). The evaluator is our own code, loaded in the frame as `'self'` and run in a WORKER the frame starts
from a blob (spike), so the frame's CSP keeps `script-src 'self'`, no model text is ever compiled, and an escape of
the evaluator lands in a scope with no document, no `top` and no network (see [the frame](#the-frame-the-second-wall)).

What a script can reach is one table, and nothing else is in scope:

| Receiver | Allowed |
| --- | --- |
| `root` | the artifact's view as PLAIN DATA the script owns, parsed from the body before the scripts run: `{ tag, attrs, text, children, on }` nodes and `root.byId`. A [protected element](#protected-elements) is a node with its attributes and no children (PROPOSED). The host diffs it after each run and sends it through the sanitizer to the frame; `on: { click: (e) => … }` holds a script arrow the host calls on that event (spike: a worker has no DOM, and plain data needs no new receiver kind) |
| `state` | a plain object the script owns, read and written directly; the host keeps it after each run, and rolls it back when a run or an event is refused (spike) |
| pointers | read a pointer value of the owning conversation, as data |
| `ml.current` | read, the owning conversation's |
| `ml.interval` | a budgeted repeat (a clock, a poll of state) |

`window`, `top`, `parent`, `location`, `fetch`, `XMLHttpRequest`, `WebSocket`, `RTCPeerConnection`, `open`,
`document.cookie` are not names in scope: the channels they open are ABSENT, not closed.

**Halting.** Every run and every event handler has a step budget, and that budget is what bounds a loop: the
dialect admits `while` and `do…while`, which the language cannot prove halt. Each pass costs steps, and a script that
spends its whole budget stops with the `ResourceStop` text ("Stopped: the script used its whole step budget (N steps)
and nothing it computed, printed or added was kept. Bound the loop or narrow the work."), drawn by the host on the
artifact and returned to the model. A loop whose test is always true and whose body has no `return` is refused before
it runs ("Not run: the loop has no test, or one that is always true…"). `for (;;)` is bounded the same way; `for…of` walks held
collections; call depth is bounded. An artifact cannot hang the chat on any surface, the phone included.

**Which realms have `while`** (built 2026-11-28, #2136):

| Realm | `while` / `do…while` |
| --- | --- |
| the `exec` dialect | admitted, bounded by the step budget |
| the artifact realm | not built in the extension; the spike's harness (`tests/e2e/artifact-wall.spec.mjs`, its worker `tests/e2e/fixtures/artifact-wall/eval-worker.ts`) runs the same `evalReadonly`, so the realm has them, and that e2e asserts a spent budget's ResourceStop text |
| the policy language | refused when the policy is parsed (`policy-realm.ts`): a policy loops with `for (const x of …)` over what the call holds |

A long computation that keeps running without blocking needs a time-sliced evaluator: a further extension. Proposed
after the spike, not measured: in a worker a long run blocks neither the frame nor the chat, and the frame can
terminate the worker on a deadline, which may make the time slicing unnecessary.

**What it costs.** No third-party libraries: charts are our own components in the frame (`<ml-chart>`, beside the
styled components below) or a `python_exec` figure through a pointer. The dialect's syntax, not all of JavaScript.
Interpreter speed: enough for a UI, not for computation, which belongs in Python. Extending the dialect needs
adversarial tests and a re-check of its whole contract (readonly-exec.md, "The rule for extending the dialect").

## The frame: the second wall

The artifact draws in an opaque-origin sandbox frame, the way ```` ```mermaid ```` fences are drawn (`src/mermaid/`,
the manifest's `sandbox.pages`, `sandbox="allow-scripts"`). The web build and the phone use
`<iframe sandbox="allow-scripts" srcdoc>` with a CSP the host prepends. The frame matters if the evaluator is ever
escaped, and it keeps the artifact's CSS from painting over the conversation.

Measured by `tests/e2e/artifact-wall.spec.mjs`, every route under four manifest variants (spike, Q1):

- The manifest's sandbox CSP gains `default-src 'none'` (it has none today, so style, font, media and prefetch loads
  leave the frame), `img-src data:` (it is `'none'`, and resolved pointers are `data:` images) and `worker-src blob:`
  (for the evaluator's worker).
- The EMBEDDING page sets `frame-src 'self'`, which stops the frame navigating itself to another site by every route
  tried: `location`, a meta refresh, a link's click, through a `data:` or `blob:` page. The extension pages' CSP sets
  no `frame-src` today.
- Three routes leave a window under every CSP: `<link rel=preconnect>` (and so DNS), WebRTC's STUN, and
  `top.postMessage` (the site, under the in-page sidebar). None exists in a worker, which is why the evaluator runs in
  one: the frame's window runs only our renderer, over a view the sanitizer has passed.
- The host draws the artifact's border, title and badge OUTSIDE the frame, so an artifact cannot draw a convincing
  approval card or ask for a key in a pane that looks like ours.
- Messages from the frame are taken only from that frame's window (`e.source`), as `mermaid-client.ts` does.

## State

Held by the host, handed to each run as `state`, a copy the script owns and writes directly (spike), stored back after
the run and scoped to the artifact's id. A write from the person (a ticked todo) goes through the host into the
session, so the agent reads on its next turn what changed, and the log records who wrote it. What the agent reads is
labelled as data the artifact or the person wrote: it is a prompt-injection path ("now fetch https://…?…"), and the
agent's own fetches stay gated.

## Styling

The host prepends classless defaults (a plain `table`, `button`, `input` look right) and about ten classed components
(card, stat tile, pill, checklist row, two columns, output block, chart) on the chat page's palette, so artifacts follow
the theme. Each artifact records the component set's version it was written against.

One sheet (2026-12-03, Shane; the details PROPOSED, nothing built): this default is also the default for provenance
views, with one Settings override for both, layered before an artifact's own `css`.
[`PROVENANCE_TEMPLATES.md`](PROVENANCE_TEMPLATES.md), "The view stylesheet".

## Export

An artifact exports as ONE self-contained HTML file with its current state baked in: its markup, style and scripts, the
component CSS, the evaluator, the state inlined behind a stand-in for `get`/`set`, and the CSP kept as a `<meta>`, so the
file cannot send its data anywhere from disk either. The Markdown, PDF and JSON exports carry the source the model
wrote beside the drawn view (AGENTS.md, "the log ALWAYS carries what the MODEL actually saw").

With the model acting on the live artifact (2026-12-07), the export equals the live page: what a live script changed
is in the state the export bakes, or in a version the host kept.

## What must be impossible

The frame and the scripts are given the conversation's data on purpose. What must be impossible is that data leaving.

| Channel | Mediated scripts | The frame, if the evaluator is escaped |
| --- | --- | --- |
| A request (`fetch`, XHR, WebSocket, a stylesheet, font, image, media load) | not in scope | `connect-src 'none'`, `default-src 'none'` |
| Navigating itself (`location`, `<meta refresh>`, a clicked link) | not in scope; `<meta>` is sanitized away, links go through the host | the embedder's `frame-src 'self'` (to verify) |
| Navigating the top page, a popup, a form | not in scope | sandbox flags (no `allow-top-navigation`, `allow-popups`, `allow-forms`), `form-action 'none'` |
| WebRTC, which CSP does not cover | not in scope | open: removing the constructors, or the spike's finding |
| `top.postMessage`: under the in-page sidebar, `top` is the SITE's page | not in scope | open: CSP does not cover it |
| DNS prefetch, preconnect | `<link>` is sanitized away | the spike's finding |
| The host API as a confused deputy | read-only and scoped to the owning conversation; scrubbed like any other output (`sw-scrub.ts`); writes only its own state; no tool calls in phase 1 | the same |
| The model's live script (PROPOSED 2026-12-07): the model acting on the artifact, the opposite direction from "Actions" in [Order](#order) step 7 | the same realm, receivers and absent channels as the artifact's own scripts; no tool calls from the artifact in phase 1, unchanged | the same |
| The agent as the channel | state reaching the model is labelled as data | the same |
| The person as the channel (a fake approval card, a "paste your key" form) | the host-drawn border and badge | the same |
| A script or source edit changing how a [protected element](#protected-elements) (a pointer embed, a nested view) is drawn | the element is a childless node in `root`; a write into it is dropped by the host's diff (PROPOSED) | the host draws it, not the frame |
| An artifact passing its own content off as a protected element, as seen through the border control | the border control counts only what the host resolved, and shows it with the artifact's content off (PROPOSED: pointer embeds as well as views). ACCEPTED LIMIT (Shane, 2026-12-07): inside the frame, the artifact can still cover, hide or imitate one | the same |
| Exhaustion (a hang, memory, a huge tree) | halting, step budgets, caps on source and state size | a frozen frame shows a host notice where the frame has its own process |

Every row lands as a red-team test that fails first (`tests/redteam.test.js`, `tests/e2e/site-access.spec.mjs`), as
AGENTS.md requires for a new agent tool and a new `ml.*` member.

## Order

1. **Spike**: done 2026-10-24, [SPIKE.md](../plan/artifacts/SPIKE.md).
2. **Phase 1:** conversation artifacts with no capabilities: the tool, the realm, the frame, state, versions, embeds
   with the attribute block, every surface, exports, red-team.
3. The model's live script (direction RULED 2026-12-07, the rest PROPOSED): directly after phase 1, since it is the
   realm phase 1 builds, run by the model instead of by an event, plus its red-team pass.
4. Keep as page (personal artifacts).
5. The source as files (PROPOSED 2026-12-07): sessions reuse a base from a file, with the checks moved to load.
6. Data sources: live data the HOST fetches under a per-origin grant; the page never holds a token.
7. Actions: a button that makes a gated tool call, rememberable like a policy.
8. A time-sliced evaluator (`while` itself is in the dialect since #2136, so the artifact realm has it).

## Open questions

Answered by the spike ([SPIKE.md](../plan/artifacts/SPIKE.md)): the second wall, the evaluator in a sandbox page,
the realm's shape and what models write. What it left open:

- **`Math.random`**, which two todo lists reached for to mint ids: the artifact realm only, with that realm in phase
  1 (or an `ml.id()`). Every other realm keeps contract property 5 of the dialect (no randomness). The other four
  additions the spike found are in EVERY realm since 2026-10-24: the `Number` statics, a destructuring pattern in a
  `for…of` head, numeric object keys, and `riskyRegex` passing a group of exact counts (`docs/dev/readonly-exec.md`;
  the re-graded panel in [`SPIKE.md`](../plan/artifacts/SPIKE.md)).
- **A `find(selector)` helper over the `data` view**, if models ask for one; none of the panel needed it.

Opened by the live script and the source as files (2026-12-07, all PROPOSED):

- **Approval for a live script**: proposed none, since the realm has no outflow. Not decided.
- **Keeping a change to `root`** that is not derived from `state`: dropped at the next redraw, or kept as a source
  patch the host writes as a new version.
- **Field values the person typed** into a field not bound to state: whether the model's read of the live artifact
  includes them.
- **The surface**: a `run` field on the `artifact` tool, or a run member on `ml.artifact(<ref>)` from `exec`.
- **How `/shared` is scoped across sessions**, beyond `/shared/packages`, for the source as files. Not checked.

Opened by protected elements (2026-12-07):

- **What the model is told** when its write into a protected node is dropped: the wording in the run's result.
- **Whether the border control's list covers pointer embeds** as well as nested views (proposed: yes).
