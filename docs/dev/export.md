# Exports

Implementation notes for the Markdown/PDF export log and the programmatic JSON export, moved out of AGENTS.md on 2026-09-12 so they are read when that code is being
changed rather than loaded into every session. AGENTS.md keeps the repository's working rules and the traps that
bite; this file keeps how the subsystem works and why it is built that way. Paths name files by their bare name,
as in AGENTS.md — they are all under `src/`.

**Export log.** The detail-view header has an "Export log" button opening a small
menu with two formats (chat and agent both). It serialises the in-memory session
(options, turns/steps, exec JS beautified, results, model provenance, timestamps)
— no new plumbing, it's all already in the `Session` object.

*One walk, two sinks.* `writeAgent`/`writeChat` walk the `Session` and emit through
a **`Sink`** — a deliberately small *semantic* vocabulary (`note`/`block`/`prose`/
`image`/`details`/…, never "bold this"), so each format renders those meanings its
own way. A third format = a third sink, not a third walker.

- **Markdown** (`mdSink` → `serializeSession` → `{ md, images }`). **Screenshots
  ship as real PNG sidecars**, because base64 in a text file is unreadable to a
  coding assistant but a `.png` can be opened: the sink decodes each data-URL and
  the markdown references `images/step-N.png` (`.webp` for a saved screenshot the
  store has compacted: same pixels, see chat-page.md "Saved sessions"). A run with images downloads a
  **`.zip`** (`run.md` + `images/*.png`); a text-only run downloads a bare
  **`.md`**. The zip is written by a tiny dependency-free **store-method**
  `zipStore` (PNGs are already deflated, so no compression — local headers +
  central directory + a hand-rolled `crc32`). The iframe can't touch the
  filesystem, so it downloads via a `Blob` + `<a download>` click.
- **PDF** (`htmlSink` → `sessionToHtml` → `printSession`). A self-contained
  light-themed HTML doc (inline `PRINT_CSS` + the bundled Atom One *light* hljs
  theme, images inlined — a print doc has nowhere to put sidecars). `printSession`
  **routes the doc to the background** (`PRINT_SESSION` → `chrome.runtime.sendMessage`,
  which reaches it from BOTH surfaces), which opens a bundled **`print.html` tab**
  (`src/sidebar/print.ts`) that fetches the doc by key (`GET_PRINT_DOC`, one-shot),
  drops it into an iframe, prints THAT, and closes itself (`CLOSE_PRINT_TAB`). This
  is because `window.print()` is **SUPPRESSED for a frame inside DOCKED DevTools**
  (the panel surface) — a real top-level tab prints fine; markdown export was
  unaffected (it downloads via `<a download>`). The background stashes the doc in a
  `pendingPrints` map with a TTL timer (cleared on fetch) so a dismissed export
  never leaks. A `printInFrame` fallback (the old offscreen `.printframe` +
  `contentWindow.print()`) remains for when the runtime channel is absent. Chrome
  seeds the **filename from the printed doc's `<title>`**, so it's set to the same
  `ml-agent-<hash>` base as the `.md`. `@page` margins + `break-inside: avoid` on
  images/code/notes are the reason this isn't just the sidebar's stylesheet. The
  doc renders at the **extension's origin**, so the HTML sink pushes every dynamic
  string through `escapeHtml`/`markdown()`/`highlight()` (all three escape) — a
  hostile tool result or model reply can never inject markup. Disclosures are
  `<details open>`: a collapsed one prints as just its summary.

**Text from outside.** A string handed to the export sink is text from outside and makes no markup; markup comes only
from the sink's own verbs and from a value of type `Markdown` (`export-text.ts`). Four things are `Markdown`, each made
by one function in `export.ts` that calls `asMarkdown`: the model's answer, its thought, its reasoning, and the person's
own words. Everything else is a `Text` line, a code span inside one, or a code block: a tool's name, an address, an
error, a note, what a `look` was sent and answered. In the Markdown file a line's markup characters get a backslash, a
line break shows as its code point, and an underscore inside a word stays, so `a_b_c.py` reads as it is.

The model's and the person's Markdown keeps its headings, links and code; its HTML tags are written as text, with `&lt;`
for the bracket. Code stays byte for byte only where every Markdown reader takes it as code: a fence at the line's start,
or one closed at its own indent, and a span nothing before it could take a backtick from (a link's address, a bare address,
a table's cell). Elsewhere a tag inside code is written as text too. A fence the words leave open is closed at their end,
and words whose fences readers could part on stand in a quote, which ends for each of them. "raw (as the model wrote it)"
is a code block holding the words byte for byte; it stands beside an answer when the answer has citations or the Markdown
file changed a byte of it.

A cited value is text. It stands in the sentence, as a code span, only when it is plain (`standsInSentence`): at most 80
characters on one line, made of letters, digits, single spaces and `. , : % + -`, with an underscore only between two
ASCII letters or digits and a colon only after a word or inside a time. It ends in a letter, a digit or `%`, and is
neither a numbered item's start nor a `www.` address. Such a value makes no markup even where the words around it take
its span apart. Every other value gets a code block of its own, in both exports, so a value such as `a[0]` or `{"a":1}`
leaves its sentence.

A formula is typeset while it stays within fixed limits of length and expansion; otherwise its source is shown.
`src/sidebar/typeset.ts` holds the limits and is the only caller of KaTeX, for the sidebar, the chat page, the phone app
and the print document.

| | a formula | a reply |
| --- | --- | --- |
| characters of source | 10,000 | 20,000 |
| tokens written while commands expand | 20,000 | 40,000 |
| characters of HTML | 1,500,000 | 2,000,000 |
| elements inside one another | 400 | |

On screen, a formula wider than the text scrolls sideways: one on its own lines as a whole, and one inside a sentence by
each piece KaTeX does not break across lines (`.tex-piece`), so its line breaks stay. The print document gives the
pieces no style. A formula that stands on its own in the print document is drawn inside its own block. A part too wide
for the line is cut at the text's edge.

A formula may define commands with `\newcommand`, `\renewcommand`, `\providecommand`, `\DeclareMathOperator` (also starred)
or a plain `\def`; one defined outside every group holds for the later formulas of the same reply. MathJax, in Jupyter and
VS Code, takes `\newcommand` and `\DeclareMathOperator`; we take the same forms under a count of the tokens they write.
`\newcommand` on a name that exists defines it again, as MathJax does.

The time to draw a formula follows its HTML. Measured on one laptop in Chromium, for formulas of about 10,000 characters
in a 720 px column; expect a few times more on a slow machine:

| shape | typeset | layout and paint | HTML |
| --- | --- | --- | --- |
| an aligned derivation | 10 ms | 32 ms | 0.63M |
| the same with its own commands | 8 ms | 21 ms | 0.49M |
| rows of 20 matrix cells | 10 ms | 47 ms | 1.07M |
| fractions, 40 deep | 8 ms | 81 ms | 1.08M |

Nothing typeset is kept: every update of a streaming reply typesets all of its formulas again. Layout and paint are paid
only for the blocks it replaces, those whose HTML changed or whose words are still fading in (`drawBlocks`,
streaming-md.tsx).

A cited formula stands in the sentence, as `$…$`, when it is plain (`standsInSentence`) and ASCII, also where it is
the whole paragraph: the sidebar draws that one at display size, and the export does not, since no rule of Markdown's
reads the `$…$` of a plain value and a `math` block for `x` is noise. Every other one stands on its own: in the
Markdown file as a `math` code block holding its source byte for byte, which GitHub typesets and any other reader
shows as the source, and in the print document as the typesetter's HTML, where a wide one breaks between its parts. No
rule of Markdown's reads either, so what a formula holds does not matter. One the typesetter refuses is the value as
code: in the sentence when it is plain, such as `a_b_c`, and in a code block of its own otherwise. The formulas one
answer cites share the limits of a reply, and a command one defines does not hold in another (`typesetter(true)`).

`tests/export-outside.test.mjs` has a row for each place and shape.
The rows read the Markdown file with `marked` and with GitHub's own reader, cmark-gfm (`npm run fetch-gfm-reader`; the rows
skip without it, and CI has it), and the print document with the reader that draws it.

Three limits. A heading in an answer is a heading of the file, so an answer can write `## Step 9`. A bare address, a
`www.` address, an `@name` or a `#number` in a line of text is still made a link by a reader that links those, such as
GitHub. And text between two dollar signs is typeset by a reader that typesets it, as the print document does with the
model's own words, and with those between `\(` and `\)` or `\[` and `\]`; a value cited there is part of the formula.

**Three surfaces, one exporter (2026-09-24).** The chat page and the phone app export the same sessions with the
same code, so what used to be `chrome.*` inline in `export.ts` now goes through the services seam
(`sidebar/services.ts`): `saveFile` (a download in a browser, the share sheet on a phone), `printDoc`, `appVersion`
and `assetUrl`. Three things to know before touching it.

`printDoc` is NULLABLE and that is the interface, not a convenience. A PDF is really "print this document and choose
Save as PDF", which needs a print dialog: the extension's frames route the doc to a tab (above), a plain page prints
it in its own offscreen iframe (`sidebar/print-frame.ts`, extracted for exactly this), and a phone app's WebView has
neither. `canPrintSession()` is what the pickers ask, and the phone's picker offers Markdown and JSON only.

`assetUrl` exists because of KaTeX. The print doc loads from a blob URL, whose relative paths resolve against the
ORIGIN ROOT rather than wherever the page is served from, so `url(fonts/KaTeX_*.woff2)` silently 404s on any page
not served at `/`. Each host resolves it: `chrome.runtime.getURL` in the extension, `new URL(path, location.href)`
on a page.

And the diff moved OUT of `BUILD_INFO`. `build-info.gen.ts` carries the commit and the dirty FILE LIST; the
uncommitted diff is `build-diff.gen.ts`, imported only by `tools.ts`, which serves it on `agent_api_docs({ diff:
true })`. Nothing tree-shakes a property off an object literal, so the day the chat page began importing
`BUILD_INFO` for an export's provenance it also began carrying a whole `git diff` into a bundle that never reads
one — and the web build's `chrome.*` guard started failing whenever the working tree happened to contain that
string. A harness artifact that DOES want the diff folds it back in itself (`tests/e2e/run-once.mjs`).

**The picker (chat page, `src/chat/export-dialog.tsx`).** The panel's export is a menu of formats; the chat page's
is a dialog, because the three formats are a choice nobody arrives with an opinion about and a menu makes you pick
before reading what they are for. Each row says who the file is for, not its extension. It also says when the
session is only PARTLY loaded: a long transcript is paged (`transcript-window.tsx`), and a file holding just the end
of a conversation would be read as the whole of it.


**Programmatic export (`export-schema.ts` + `docs/spec/export.schema.json`).** The JSON export is a
PUBLISHED contract, and `export-schema.ts` (root, beside contract.ts) is normative. Two things about it are
easy to get wrong. **Internal types are RESOLVED, and tag their own instability**: the
generator chases every referenced type out of contract.ts lazily and transitively — no hand-kept list,
because one goes stale silently and the schema would then describe less than it claims while still
looking complete — so a consumer gets real types for `renderIn`/`renderOut`/`config` instead of an opaque
object. The ones that WILL grow carry **`@unstable`** in the JSDoc above their declaration; the generator
marks those `x-unstable`, says so in the description, and gives an unstable UNION a trailing branch that
accepts anything, so adding a render-descriptor variant does not start failing an old consumer's
validator. A union inherits its members' instability, which is what makes an inline
`DebugSessionConfig | DebugAgentConfig` permissive without being tagged itself. Put `@unstable` on a type
and the schema follows: that is the whole mechanism. **And a differ needs more than the field list**: `VOLATILE_FIELDS` names the fields to strip,
but a pointer id is also surfaced *as text* (an `@tool:` citation in an answer, a `dereference` ref, the
token line on a result), so removing `steps[].token` leaves every copy behind — `VOLATILE_PATTERNS` +
`canonicalizeText()` handle those, and the session hash is deliberately NOT a pattern (eight bare hex
characters would strike colours and short commits too; its value is known from `session.hash`).
`scripts/gen-export-schema.mjs` lifts the interfaces into **JSON Schema draft 2020-12** so a Python or Go
consumer can generate models (`datamodel-code-generator` → Pydantic, `quicktype`, …). It is a line scanner
for the same reason `gen-api-docs.mjs` is (typescript@7 is the Go port, no JS compiler API) and THROWS on a
type it cannot map rather than silently emitting "anything". Unlike the other generated files the output is
**checked in** — a spec people link to cannot be a build artifact — and `tests/export-schema.test.mjs`
regenerates, diffs, and validates real agent AND chat exports against it (the same generator also
writes `program-manifest.schema.json` for the hand-edited program manifests: a `closed` spec, with an overlay in
`scripts/manifest-schema-overlay.mjs`, held to `validateManifest` by `tests/manifest-schemas.test.mjs`), including a test that the
validator itself can fail. Each document opens with a **`$schema`** URL pinned to that BUILD's commit on
raw.githubusercontent (`schemaUrl()`, best-effort — omitted when there is no GitHub remote or no commit,
since a wrong URL gets validated against and quietly misleads; still emitted for a DIRTY build, with
`build.dirty` beside it as the caveat). It is the conventional key editors use to validate a file with no
setup, and it points at the commit rather than `main` because `main` drifts away from what the file is.
`generator.build` carries the COMMIT (a manifest version only moves on releases,
so it cannot answer "are these two runs comparable"); its `dirtyDiff` is opt-in via
`ExportProvenance.includeDirtyDiff` — on for a harness artifact whose job is reproducing a run, off for a
download the user shares, since it is unpublished source. `session.page` records where the run STARTED,
previously recoverable only by regexing the system prompt. **`session.events` is the resource panel's event
lane, published** — the run's TIMELINE, so it survives outside the panel that drew it. Derived by the same
`eventsFrom` the panel uses, so the two cannot disagree, and derived deliberately: the arithmetic is wrong
in the same three places every time a consumer redoes it (spans run BACKWARDS from a finish stamp; a tool
step is ONE event with `phases` splitting model/human-at-the-gate/tool, not three; a model load is its own
event because "slow" and "not there yet" are different answers). Sub-calls carry `parent`, so a reader
model's cost is attributable. `evict` is in the kind union but never exported — it is read off `/api/ps`
polls, a fact about the box rather than about a session. The kind union is **`@unstable`**: the timeline is
a general format, and other producers (a benchmark sweep) time spans a session has no concept of. Tagging a
LITERAL union needed a generator fix — `typeToSchema` recognises one as an enum and returns before the
branch that appends the permissive variant, so an `@unstable` enum stayed closed while its prose promised
otherwise. `ExportPhaseKind` is open for the same reason; the variant in sight is how a tool was DISPATCHED
(in process vs an HTTP evaluation endpoint) — a fact about OUR dispatch, never a claim about where the work
ended up, since an in-process tool can reach a VM/container over IPC unobservably. When that endpoint ships
it must report its own measured eval time, or the span is the tool plus the network as one number — the trap

**`totals.subcallTokens` counts a delegated sub-call once** (2026-12-27, no version bump: the fields and their meaning
are unchanged, the value was wrong). A step's `subUsage` is the run's tally so far, so the total is the latest tally,
added to an earlier one only where the tally started again (`subTallies`, `sub-tallies.ts`). `totals.subcallTokens` in a
JSON export made before this change is the sum of cumulative tallies and is too high for a run with more than one step
after a delegated call; so are the sub-call rows of `totals.byModel`. A tally that started again, lists no single calls
(`calls_`) and is already higher in every count at its first record is read as the earlier one gone on, so the earlier
spend is left out. `tests/export-subcall-total.test.mjs`.

**Schema widening, 2026-11-28 (no version bump).** `ExportResume.url` is optional: a resume with NO tab
(`session.resume` with a `detached` target, TABLESS_RUN.md, "Resuming with no page") names no page, so the field is
absent and `fromUrl` still says where it was. Both exports write it as "resumed with no tab". It only accepts more, so
`x-schemaVersion` stays 1; a consumer that generated models from the old file should regenerate, since the field becomes
optional. `tests/export-json.test.mjs` and `tests/export-schema.test.mjs`, the UPGRADE and no-tab rows.

**Schema widening, 2026-12-25 (no version bump).** `session.deletedFiles` is new and optional: the attached files the person
deleted. The export writes a record only when every field of `ExportDeletedFile` is there with a value it can have (`turn` a
whole number from 1, `size` a whole number from 0, `at` a time a date can hold, `by` "person"); any other is left out whole,
never repaired, and with none left the key is absent.

**Schema widening, 2026-12-26 (no version bump).** `askWhy.cause` may be `auto-approval-off`: a `python_exec` cell of a run with auto-approval of Python off, where every cell asks. It was `outside-dialect` before, and `askWhy.bridged` can go with either.

**A background task's picture (2026-12-27, no version bump).** A `python_exec` cell that detached and ended in an image gives the model the picture with the result line, so the `agent-task-say` event carries it (`image`) and both exports draw it: the Markdown/PDF export under `Task <id> Result`, after the text (a sidecar `images/say-<n>-task-img.png` in the `.md`), the JSON export as `messages[].images` on the message with `task`. No new field. What is drawn is what `rasterDataUrl` (`raster.ts`) passes, checked where the reducer reads the event, so an http(s) or SVG URL draws and fetches nothing. A session stored before the field has no picture. `tests/task-say.test.mjs`, section "the picture a task's result carried".

**Schema widening, 2026-12-27 (no version bump).** `messages[].imageRefused` (`"type"` or `"size"`) is new and optional, on the message with `task`: a picture came with the result and is left out. A background task's image is sent to the model only when it is a raster image within the size cap. The result's text says to the model that one was left out and why, and the Markdown/PDF export says so in words after that text.

**Schema widening, 2026-12-31 (no version bump).** `ExportStep.imageRefused` (`"type"` or `"size"`) is new and optional, and the `image` of a `look` render is optional. A step's image is shown, exported and sent to the model only when it is a raster image within the size cap (`step-images.ts`); `imageRefused` says an image of this step was left out and why, and the Markdown/PDF export says so in words on the step. `tests/raster-step-images.test.mjs`.

**Schema widening, 2026-12-27 (no version bump).** `messages[].omitted` (`true`) is new and optional, on a chat's user message: a hub left the message out because it was too large, so `text` is empty in this export, though the session holds it. Written only by a client that read the session over a hub. The Markdown/PDF export writes "Too large to show over the hub; open this session on the computer." in its place. `tests/hub-chat-words.test.mjs`.

**Schema widening, 2026-12-26 (no version bump).** `session.notes` is new and optional: the lines the worker said about the session (`agent-note`: a write that failed, Python state that was lost, a message that was not sent), each `{ text, at, atStep }`, `atStep` on an agent run only. Absent when there are none. The Markdown/PDF export writes each as a note line: after its step on a run, after the turns that had begun on a chat. The text arrives already masked. `session.notes[].at` is in `VOLATILE_FIELDS`. `tests/session-notes-export.test.mjs`.

**Schema widening, 2026-12-26, a moved tab (no version bump).** `ExportResume.tabMoved` (`true`) is new and optional: the
run resumed with no tab because the tab it ran on, still open, shows another page. Both text exports then write "resumed
with no tab: its tab is now on another page" (`noTabResumeText`); no export names that page. It only accepts more, so
`x-schemaVersion` stays 1. `tests/resume-note-upgrade.test.mjs`.

**Schema widening, 2026-12-26, kept names (no version bump).** `ExportStep.usesNames` is new and optional: on an `exec` step, the names from earlier execs its script uses, each `{ name, step }`, `step` the `seq` of the step that had last written it (null when unknown). Absent when it uses none and in a session from an older build. The Markdown/PDF export writes them as a note line under the step's heading.

**Schema widening, 2026-12-05 (no version bump).** `ExportStep.resumeResult` (`true`) and `ExportStep.neverStarted` (tool names) are new and optional, and both are written only when present. `resumeResult`: the step's `result` is the line the RESUME gave the model in the tool's place, because the run was stopped (a worker eviction, a restart) while the call ran; the call may or may not have taken effect. `neverStarted`: calls of the same model reply that never started and were left out of what the model was sent after the resume, on the `resumeResult` step or on a step of its own (no tool; its `seq` is then the step number). The names come from the model, so every surface draws them as text. The sidebar and the HUD trace draw "No result: the run stopped while this call ran, and the resume told the model so. It may or may not have taken effect." under the Out and "Never started: <names> — not sent to the model after the resume." as a line (a step of its own renders just that line); the Markdown/PDF export writes the same sentence as a note and the names as a block labelled "Never started — not sent to the model after the resume". The result text stays shown as the model saw it. It only accepts more, so `x-schemaVersion` stays 1. `tests/sidebar-session.test.js` (section "a call the run was stopped on"), `tests/export.test.mjs`, `tests/export-json.test.mjs` and `tests/export-schema.test.mjs`, same section name.

**Schema widening, 2026-12-03 (no version bump).** `ExportResume.python` (optional) is the resume divider's Python
line as text, its time as ISO ("Python: kept 12 names", "Python: started fresh at <ISO>, because …";
TABLESS_RUN.md, "As built, part 6"); the Markdown export writes the same line under the divider. Absent for a run
with no Python and for a resume recorded before it existed. `tests/resume-note-upgrade.test.mjs`.

**Schema widening, 2026-10-22 (no version bump).** `scripts/gen-export-schema.mjs` used to drop `null` from a union of two or more other members, so `export.schema.json` rejected a value the exporter writes: a table cell that is `null` (`TablePreview.rows`, the `table` and `python-out.df` render descriptors, in `renderIn` and `renderOut`; pandas `to_json` writes NaN as null) and `DebugAgentConfig.vision` of `null` (auto). Those unions now carry a `null` branch in every generated schema. It only accepts more, so `x-schemaVersion` stays 1 (additive changes are free by the version rule); a consumer that generated models from the old file should regenerate, since those fields become nullable. `tests/export-schema.test.mjs`, section "a null the exporter can write is a value the schema accepts".

**Schema widening, 2026-11-29 (no version bump).** `ExportStep.redactions` is new and optional: where the worker's scrub
cut a registered secret out of the step's `result`, as `[start, name]` (`start` in UTF-16 code units of `result`, and of
`modelResult`, which only appends), the offsets a view draws a redaction pill at (SECRET_HANDLES.md, "Where the scrub
cut"). Names and offsets only, never a value or a length. The turn's `display` gains `cuts` the same way. Absent when
nothing was cut and in every export of a step stored before it. The Markdown export does not draw it: it keeps the
`[REDACTED:<NAME>]` the model read. It only accepts more, so `x-schemaVersion` stays 1. `tests/redaction-pill.test.mjs`,
section "the exports".

**Schema widening, 2026-11-29, slice 2 (no version bump).** `ExportStep.strippedInside` is new and optional: how many
registered values the worker's scrub took out of what crossed into the step's script (an `ml.sh` stream's head, an
`ml.sh.read`), per name. Names and counts only, no offset: the script decided what reached `result`, so it can name a
secret `result` does not show (SECRET_HANDLES.md, "Where no position can be carried"). Absent when there were none and on
every step stored before it. The Markdown export does not draw it. `tests/redaction-inner-cuts.test.mjs`.

**Schema widening, 2026-12-19, a cell's edits slice 3 (no version bump).** `ExportStep.edits` is new and optional: the
person's rows of what a python_exec cell changed under `/files/agent/`, as the step stored them (`step-edits.ts`), each
file's masked path, its change, its sizes and either its diff rows or why it has none (`stat`, with the store's own
`long` and `many`), and `more`, how many further files the cell changed. Absent when the cell changed nothing and on
every step stored before it. The model never read it: it read the `[files:]` line at the end of the result, which both
exports keep as it was. The Markdown/PDF export draws it after the Out, as a collapsed `edited N files` block in the
sidebar row's words (`step-edits-words.ts`), each file a line and a fenced `diff`, then `and N more`. A file's line
quotes its path as the model's `[files:]` line does (`quotedPath`: a newline or a bidi control as its escape), in a code
span whose delimiter is longer than any backtick run in it: the name is the model's to choose, and a person reads the
export. Every inline code value of the Markdown export takes that span (`codeSpan`); one with no backtick is written as
before. The rows are a
snapshot of what was visible at the close: an export does not filter them by today's hide rule. It only accepts more,
so `x-schemaVersion` stays 1. `tests/step-edits-export.test.mjs`.

**Schema widening, 2026-12-24 (no version bump).** `ExportMessage.cites` (`{name, token}[]`) is new and optional: for
each tool NAME an answer cites (`@tool:python_exec`), the id of the call it means, or null when no call by the answer's
step has one. The text keeps the name as the model wrote it. Absent means "not stated" (an export written before the
field, or an answer that cites none by name), never "unresolved". It only accepts more, so `x-schemaVersion` stays 1.
`tests/cited-name.test.mjs`.

**Schema widening, 2026-12-22 (no version bump).** `ExportSession.pageTools` (`{origin, tools}`) is new and optional: the
tools the run's page offered it (`ml.offerTools`) and the origin of the document that offered them, as the worker stored
them (registered secrets replaced). The offer's id never leaves the worker. Absent when the page offered none and on every
session stored before it. The Markdown/PDF export writes a collapsed `Offered tools: <count> from <origin>` block with the
tools as JSON. It only accepts more, so `x-schemaVersion` stays 1. `tests/page-tools-session.test.mjs`.

**Schema widening, 2026-12-27 (no version bump).** `ExportStep.views[].arrived` is new and optional: when the record reached
its step (epoch ms), only on a view a detached call compiled, whose records come with its task's end. Volatile
(`VOLATILE_FIELDS`). Absent on every other view and on every step stored before it. The Markdown export places such a view's
name by it, as the live transcript does. It only accepts more, so `x-schemaVersion` stays 1. `tests/step-views-late.test.mjs`.

**Schema widening, 2026-12-26 (no version bump).** `ExportStep.stoppedMidCall` (`true`) is new and optional: the person's
Stop landed while the call ran and its result was not waited for. `result` is what the model was told, and
`streamOutput`, with its `streamMarks`, is what the call had printed, which the model was not given. Absent otherwise and
on every step stored before it. The Markdown/PDF export writes those lines under "Printed before Stop (not given to the
model)", then a sentence that the result was not waited for, then the model's text in the collapsed raw block. It only
accepts more, so `x-schemaVersion` stays 1. Where output was skipped because it came too fast, the 6,144 characters after
the gap are not kept, as in a task's output, and the gap line counts them. `tests/stopped-call-step.test.mjs`.

**Schema widening, 2027-01-01 (no version bump).** `ExportStep.renderInFrom` (`"page"`) is new and optional: the step's `renderIn` holds what the page said about the call in the fields used before `page`.

**A step's render and its arguments.** An export prints a step's render as stored, with the call's raw arguments beside it.

**Schema widening, 2027-01-01 (no version bump).** `ExportStep.approval` takes a new value, `refused`: the call did not
run and no person's Deny decided it (a policy, an unattended run, or the extension itself); `denied` is a person's or the
approvals channel's answer. The Markdown/PDF export writes `refused (not by the user)`. In a run stored before, a refusal
reads `denied` and cannot be told apart from a person's Deny. It only accepts more, so `x-schemaVersion` stays 1.
`tests/refused-approval.test.mjs`.

**Schema widening, 2027-01-01 (no version bump).** `ExportStep.askWhy.at` (`{line, col?, endLine?, endCol?}`) is new and
optional: where the code stands that the read-only dialect refused, in the cell's own text, for the cause `outside-dialect`
alone. Absent when it is not known, when its shape is not right, and on every step stored before it. The Markdown/PDF
export prints no reason for an ask, so it gives no line. It only accepts more, so `x-schemaVersion` stays 1. What the
numbers count: `docs/spec/CELL_FACTS.md`, "Where the refusal is". `tests/export.test.mjs`.

**Schema widening, 2027-01-02 (no version bump).** `ExportStep.cell.why.kind` takes two new values: `waited`, the cell
spent its waiting time on values that did not arrive, and `no-answer`, the page the cell was sent to did not answer in
time. Either way the call asked. The run log's `cell` takes them too. It only accepts more, so
`x-schemaVersion` stays 1. `tests/readonly-wait-legs.test.mjs`.

**A code card's note.** The Markdown/PDF export writes it after the code as a `Note:` block of plain text, never markdown, since it can hold text from outside; a proposal of several rules writes each rule's code with its own note under it. The reason on a `change_setting` card and on a `propose_files_rule` card is written the same way, with the card's other sentences and paths.

**A resume is in every surface, and it is not a step.** A session picked up again on a different page
(`session.resume`) shows as a divider in the log, a `---` + `**→ resumed on …**` in `run.md`, and
`session.resumes[]` in `run.json`. It is a fact about the SESSION rather than something in a turn, so it is
none of a step, a message or an answer, and it is positioned by the newest step that had already happened when
it did — `+0.6` in the panel, so it lands past that turn's answer at `+0.5` rather than between a turn and its
own reply. The Markdown export computes the same position through the same `inter` list the answers and says
use, because two orderings of one seam is how the log and the export come to disagree.

The list of what did NOT survive is in the panel's cursor tooltip and written out in full in `run.md`: a static
export cannot hover, and "earlier references no longer hold" is the whole reason the seam is drawn. A differ
should read `resumes` before concluding two runs diverged — everything before one describes a page that was no
longer there, and the model was told so in its own transcript.

**Three durations, three diagnoses (`TokenUsage`).** Ollama-native reports `load_duration`, `prompt_eval_duration`
and `eval_duration`; we also stamp our own `genMs` wall clock on every route. `prompt_eval_duration` (→
`promptEvalMs`) was being dropped, which made `genMs - evalMs` — rendered as "+Nms network" — charge the BOX
for reading the prompt, which is the model's own work and scales with a system prompt re-sent every turn. The
tooltip now subtracts it and shows both. The OpenAI route reports none of the three, so `genBasis` says the
rate includes the network; that whole matrix (openai/ollama x streamed/not) is pinned in
`tests/e2e/gen-phases.spec.mjs`, and the fake backend serves BOTH wire shapes — it grew an
`/ollama/api/chat` NDJSON route because only the OpenAI one had ever been exercised end to end.

## What the model saw, and which artifact to reach for

**A limit: the exports carry code as the model sent it, unmarked.** The Markdown export writes the characters themselves, so a
viewer may draw direction and control characters its own way; the JSON export is the exact record. The Markdown export's In
block is reflowed only under the rule in output-and-code.md ("The JavaScript drawn for a script"), and its raw args never are.

**RULE — the log/export ALWAYS carries what the MODEL actually saw.** The exports (Markdown +
PDF) and the DevTools/debug log exist for DEBUGGABILITY: there must ALWAYS be a view of the raw
model-facing INPUT *and* OUTPUT of every step — the exact args the model sent and the exact tool
result it received — even if collapsed behind a `<details>`. The default human-facing view may be
pretty and omit spam (a rendered table instead of raw HTML; a clean result instead of the
plumbing/token lines the model was fed), but the raw view must NEVER be *unavailable*. The
precedent is the tool call's raw-JSON-args disclosure that sits beside its rendered In (a static
export shows both since it can't toggle). **So whenever a rendered/pretty view DIFFERS from what
the model actually saw, add the raw view too** — in the sidebar (a rendered⇄raw toggle or a
disclosure) AND both exports. E.g. when a tool result carries an appended `@tool:<id>` token line,
that model-facing result — token line included — must be recoverable in the log, not silently
dropped for the clean render.

**A person's message follows the same rule.** A right-click "ask about this" folds the element's content into the
text the model gets (`framePrompt`, `src/agent/prompts.ts`). That text stays in `task` / `says[].text` /
`ExportMessage.text`, as it always was; beside it, `taskDisplay` / `display` (`PromptDisplay`,
`src/contract/contract-run.ts`) keep what was typed and the element, present only when the two differ. The
transcript and the HUD draw the typed words with the element as a chip, behind a rendered⇄raw switch; `run.json`
carries both; `run.md` shows the typed words, an `Element` line, and the model's text in a `raw (as the model got
it)` disclosure. A session recorded before the field existed has only the framed text, and is drawn as it always
was. Every surface that frames goes through `framePrompt`, so the three places a message is framed (the worker's run
recipe, its follow-up, and a page-built handle's follow-up in `injected.ts`) cannot drift apart. A run a PAGE built
cannot attach a display to its task: the worker drops it from `START_RUN` unless it built the run. Plain chat
sessions are not covered: an element sent into one is still drawn as the framed text.

A registered value the person sent as it was ("send as is" on the composer's chip, `display.asIs`) is named, never tokened: `run.md` has a
`Sent as is: <NAMES>` line under the message and `run.json` carries the names in the display (`src/sidebar/export/export.ts`,
`attachedRows`).

**A run's tool definitions and system prompt too.** A page-built run's `agent` start is emitted by the PAGE on the
overlay and DevTools surfaces, with the page's tool texts; the worker then gives a tool named like a builtin the
extension's description and schema texts (`ourToolTexts`, `src/sw/builtin-texts.ts`) and adds the page context to the
prompt. So the worker follows the page's start with an `agent-config` event (`src/sw/sw-run-host.ts`) carrying the
`system` and `tools` it sends, which the reducer folds over `agentConfig`: the tool cards, `run.md` and `run.json` then
show the wire's texts. On the off surface, and for a run the worker built, the worker's own start already carries them.

**WHICH ARTIFACT TO REACH FOR.** A run can be got out four ways and they are not interchangeable. Picking
the wrong one costs a whole read-through, so:

| You want to | Reach for | Because |
| --- | --- | --- |
| READ a run — what the model did, in order, with the images | **`run.md`** (+ `images/`) | It is the canonical human narrative. Screenshots are real PNG sidecars, so a coding assistant can open them; base64 in a text file is unreadable to everyone. |
| Read it in a browser, folded | **`run.md.html`** | The same markdown rendered, every `h2` collapsible, and a failed run's status links AT the step that broke. Relative asset paths, so it works off the disk and under a server. |
| DIFF two runs | **`run.json`** | A markdown diff is mostly layout. Strip `VOLATILE_FIELDS` and run `canonicalizeText()` first, or every pointer id and timestamp shows as a change. |
| Parse a run from Python/Go, or build a tool on it | **`run.json`** + `docs/spec/export.schema.json` | The schema is normative and checked in; generate models from it. Fields tagged `@unstable` will grow. |
| Hand a run to a person who is not you | **the PDF** | Self-contained, light-themed, images inlined, prints with sane page breaks. Nothing to unzip and no sidecars to lose. |
| Collect data for tuning the server's VRAM predictor | **`ml.__loads()`** | One record per load: the prediction, the load's own figures and the measured trace (peak, settled, every sample). Collected only with the panel's "load predictions" toggle on. |
| Debug the resource panel / the event lane | **`ml.__events()`** | Not an export at all: the raw INPUTS the timeline is derived from (the debug stream, the server's frames, ps/info). Use it when the drawn events look wrong, because the drawing is what is in question. |

The one that surprises people: **`run.json` carries `session.events`**, the whole timeline the resource panel
draws — spans, phases, model loads, sub-call lineage. That is the "event spam", and it is the point: it is
derived by the same `eventsFrom` the panel uses, so a consumer never redoes arithmetic that is wrong in the
same three places every time (spans run BACKWARDS from a finish stamp; a tool step is ONE event with
`phases`, not three; a model load is its own event). If you are asking "where did the time go", that is the
file. If you are asking "what did it say", it is `run.md`.

A tool step's `cell` object is what the worker recorded about the cell (`exec` or `python_exec`): the evaluator, whether it ran
inside the dialect, outside it or was refused, and the step meter and the functions it called. It is in `run.json` as
is and in `run.md` as one `cell:` line (`cellFactsLine`). It is never model-facing and nothing reads it back. It is
absent on exports written before it landed and on page-hosted runs, and a reader treats absent as unknown, never as
inside or outside. `docs/spec/CELL_FACTS.md`.

A `python_exec` step's `names` (`set`, `gone`, and which namespace and cell) is in `run.json` alone, under the same rules:
display only, never model-facing, absent means unknown. `names.ns` is volatile: a random id per namespace.

## Traps

- **Diff two runs with `run.json`**, after stripping `VOLATILE_FIELDS` and running `canonicalizeText()`.
