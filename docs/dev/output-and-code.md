# Tool output and code blocks

Implementation notes for streamed tool output, the shared output cell, per-line timestamps, line maps, tracebacks, code-block affordances and retry diffs, moved out of AGENTS.md on 2026-09-12 so they are read when that code is being
changed rather than loaded into every session. AGENTS.md keeps the repository's working rules and the traps that
bite; this file keeps how the subsystem works and why it is built that way. Paths name files by their bare name,
as in AGENTS.md — they are all under `src/`.

**Live tool-output streaming (`ctx.stream`) + the shared output cell.** Any tool's `run(args, ctx)` may call
**`ctx.stream(text)`** to stream partial output AS IT WORKS (Jupyter-style) — a GENERIC capability, gated by the
same **`stream`** agent flag as the streamed thinking (`ctx.stream` is simply ABSENT when off, so a tool checks
`if (ctx.stream)` and otherwise returns its full result at the end, unchanged). The loop builds a throttled +
capped fan per tool call (90ms, `UI_OUT_CAP`) and threads it through `runTool` → `executeTool`; each push emits
an `agent-step` DELTA carrying only `{ step, seq, streamOutput }` (no `tool`), which the reducer patches
**additively** onto the pending row — the DONE (with the real result) supersedes it. Shipped consumers: `exec`
(its console patch also calls `ctx.stream` per line) and `python_exec` (the offscreen WORKER's stdout tees to a
JS callback — `_ml_stdout_cb`, set only when streaming — and rides worker → offscreen → SW → page → the tool's
ctx.stream). Works on BOTH paths: the page loop, and the BACKGROUND-hosted (design A) path via a reverse channel
(`RUN_TOOL_IN_PAGE {stream}` → the page posts `PAGE_TOOL_STREAM {runId, chunk}` → SW → the in-flight call's sink,
keyed by runId since the loop delegates tools sequentially). The page posts through a SENDER (`stream-sender.ts`): one
post per 90ms beat, the stream's first `UI_OUT_CAP` characters whole, and past them only the latest `UI_OUT_CAP` with
a `skipped` count the fan adds to what it dropped, so a runaway print is a few posts, not one copied message per line
(200 lines of 9 MB were 1.8 GB of messages). A REMOTE client (the chat page over a hub, which is also the phone app's WebView) gets the same
deltas: they are `agent-step` events, published whole (`tests/e2e/remote-stream.spec.mjs` guards it). Over the hub
they are paced like `agent-stream` (`LivePreview`, session-relay.ts: one frame per 500 ms per session), plus a
TRAILING send, since a tool can print a line and then wait for minutes; the step's result drops what is held, and a
discard (the empty output) is never held. Unpaced, a busy exec was a 12,000-char frame every 90 ms, filling the hub's
512-frame ring in 46 s. **CDP exec on strict-CSP pages streams too**, by a
different mechanism: `Runtime.evaluate` returns ONCE, and `Runtime.consoleAPICalled` can't help because our wrapper
REPLACES `console.*` with a collector that never calls through, so no console event is ever raised. So `cdpEval`
installs a **`Runtime.addBinding`** (the purpose-built page → debugger-client channel) and the patched console tees
each line through it, raising `Runtime.bindingCalled` on our client mid-eval — no RemoteObject serialization (the
page already stringifies) and no console pollution. The PAGE stamps `ts`; it is the executor. It degrades safely: a
binding that won't install compiles no tee into the wrapper and the full output still lands at DONE. A successful
CDP exec also REBUILDS its Out descriptor from the run's own console/value — forwarding the page's CSP-blocked
render would show that error beside a successful result and wipe the output you just watched stream in.

**A tool call being WRITTEN streams too** (a liveness signal, like the output above: a long script or a whole Markdown
document passed as an argument used to show nothing until the model stopped). `streamAgentTurn` (sw-llm.ts) already
accumulates the call's argument fragments; it now also hands them to `onDelta` as `calls` (`LiveToolCall { index, name?,
args?, chars }`), and `agent-stream` carries them to every surface. The final flush keeps the last `calls`, so the
preview stays until the step that replaces it lands (the reducer clears `liveStream` on `agent-step`). `LiveCall`
(live-call.tsx) draws one in the turn, shaped like the pending step it will become; `liveCallView` (live-call-view.ts)
chooses how: `exec`, `python_exec` and `answer` show their one long field decoded, as code or Markdown
(`LIVE_TEXT_FIELD`), and any other call the tree of its arguments so far. The partial JSON is read by
`parseLooseJson(text, { keepOpenString: true })`, which keeps a cut string VALUE, decoded, and holds back a half escape.
The code is TYPED OUT at an even pace rather than in the bursts it arrives in (`useReveal`, rules in reveal.ts): it
shows only text that has arrived, trailing it by about one gap between arrivals; a long backlog, a replaced text, a
render over 30 ms or reduced motion shows it at once, and the step that replaces the call unmounts it mid-reveal. Ticks
are spaced by the measured render cost so the reveal spends at most a quarter of the main thread; one tick is pending at
a time, since re-arming it on every arrival starved it on long cells. Costs and the pacing's simulation:
`notebooks/ui/live-call-reveal.ipynb`. A caret blinks where the text arrives (steady under reduced motion), the body
follows the text until the reader scrolls up, and the orb says "Writing the <tool> call…". Nothing new for longer than
the orb's `STALL_MS` and the row says "no output for Ns" and the caret stops (`stallNote`), timed by the panel's clock
from the last change in the count, so a stalled server is not mistaken for a slow one. That row is exempt from focus
mode's hiding of step previews (sidebar.css), so the calm view shows it too, as a slowly pulsing clock with the words in
its tip (`.live-call-quiet`): a spinner would say "working", which a stall cannot claim. In the calm view an `answer`
call being written is drawn as the reply it will be (`.live-answer`, `LiveStream`): words fade in as in a streamed
reply, and the settled answer takes over in place; the detailed view keeps the call. It is DISPLAY ONLY: what runs is
the parsed call. Which wires fragment a call: OpenAI-shaped SSE always; Ollama native only from a patched server's
`tool_call_deltas` (`docs/FORKED-BACKENDS.md`), whose whole `tool_calls` at the end is still the call that runs. Over a
hub, a call whose arguments exceed the preview bound goes as its name and size only (`tail()`, session-relay.ts), since
a cut JSON tail cannot be parsed. A call that never becomes whole is never run: arguments that do not parse (`/v1`
fragments that stopped being JSON) and a native call whose fragments came without the whole call (generation stopped
mid-call) both reach the loop as text, and it tells the model they did not arrive as complete JSON; the preview goes
with the turn, replaced by the next turn's stream or cleared by the run's end. Real streams from the patched server are
replayed from `tests/fixtures/tool-call-deltas/`. Tests: `tests/background-stream-calls.test.js`,
`tests/sidebar-live-call.test.js`, `tests/e2e/live-call.spec.mjs` (both wires, in a real browser).

*Streaming vs truncation.* The model's result is clipped to its context budget, but the UI keeps far more
(`UI_OUT_CAP`) — otherwise output you watched stream in would visibly SHRINK when the step landed. So the render
descriptors carry **`seen`**: how many characters the model actually received. Everything past it renders MARKED
("captured, but NOT sent to the model" — dimmed, dashed rail), so the fuller human view is never mistaken for
what the model read (the raw view still shows the model-facing text verbatim).

*Past the panel's cap: the start and the LATEST.* Output longer than `UI_OUT_CAP` keeps its first part and its newest
part, like a terminal's scrollback, with one line between them counting what was dropped (`… [N chars dropped here]
…`). The head is the model's cut (`panelHead(seen)`, at most half the cap), so what the model read stays on screen;
the rest of the cap is the latest output, from a line start. One module does this, `src/agent/output-clip.ts`:
`clipHeadTail` for every finished view (`exec`, the read-only survey, `python_exec`, CDP exec), and the stream fan
(`makeStreamFan`, agent-loop.ts) builds the same text a chunk at a time, keeping a fixed head and a sliding window,
so the output keeps its shape when the step lands. Line stamps are remapped across the gap: a dropped line's stamp
moves to the tail's first line, which began in the gap. An `@tool:` pointer does NOT read that copy: a JSON dump with
its middle cut out cannot be repaired, so when `stdout` dropped a middle part the descriptor also carries `capture`, the
first `UI_OUT_CAP` characters in one piece, and the pointer holds that (agent-loop.ts, `fuller`).

*The ceiling, and what the model is told.* One call KEEPS at most `OUTPUT_CEILING` (32 million) characters of output
(`boundedLines`, output-clip.ts): whole lines up to it, then every line only counted, and not streamed. All four
producers apply it where the output is made: `exec`'s console patch (tools.ts), the read-only recorder
(readonly-exec.ts), CDP exec's in-page wrapper (sw-cdp.ts, inlined since it runs in the page), and Python's `_MlTee`
(python-runtime.ts, reported back as `stdoutDropped`). Without it, a survey printing 200 lines of 9 MB held 1.8 GB and
then failed with `Invalid string length` when joined. The model is told in two places, both AFTER its clip of the
output, never inside it (a 500-character copy would cut a note at the end away): `ceilingNote` (the limit, how much was
not kept, "print less: filter, count or aggregate"), and, on any result cut before the model with a pointer to it, a
line naming the pointer, how much it holds, and the pipe verbs to read further with (agent-loop.ts, `cutLine`). It used to keep only the start, so a long-running loop's live
view froze on its first lines while a "[+N chars]" count ticked up beside it.

*The output cell.* `python_exec` and `exec` render their Out through ONE shared **`OutputCell`**
(src/sidebar/transcript/render-panel.tsx) — a future code-ish tool (a `bash_exec`, say) wraps its own sections in it and
inherits everything: a height cap (Settings → Appearance, per-cell drag-to-resize), scrolling, **tail-follow**
(new output scrolls into view only while you're parked at the bottom; scroll up and it holds; a find reveal's own scroll event never re-arms
following (`judgeScroll`, measured by `tests/output-cell.test.mjs:72`); only the reader returning to the bottom does), an output complete at its first draw opens at its TOP (`firstDrawFollow`: tail-follow arms then only if it fits, or when the caller marks the cell `tail`; the tail cells are still-streaming output, the housekeeping and execution logs, and a python traceback, whose exception is its last line), and an in-cell
**Ctrl+F find** (substring only — no regex — with a case toggle, match count, ↑/↓ navigation, painted via the
CSS Custom Highlight API so the syntax highlighting underneath is untouched). `exec`'s Out is a rendered cell
too (console / value / error sections), matching python's instead of a raw blob.

*The same find in a rendered CODE BLOCK.* The find is a hook, `useFind(box, reveal, within?)`, so the python In
and `CodeRender` (an exec's code, and a code block cited in an answer) search exactly as a cell does: focus the
block, Ctrl+F. Three things differ, all because a code block does not scroll vertically on its own. The bar sits in
a zero-height `position: sticky` holder (`.code-find`), so it stays on screen while you read further down a block
taller than the panel; where a toolbar is drawn with its block, `.code-tools` is hidden while it is open. A match is
revealed by the nearest ancestor that scrolls, and only when it is out of view, so stepping through matches already
on screen never moves the panel. And the search covers only `pre.code`, not the retry diff above it, which would
double every hit. In every find, cell or block, text that is on screen but is not the content is skipped
(`FIND_SKIP`: the line-number gutter, a tooltip's hidden prose, a margin note, the toolbar and the bar itself):
"3" used to match gutter digits, and a JSON tree's key descriptions matched as invisible hits. Real layout is
covered by `tests/e2e/code-block-find.spec.mjs`.

*A returned VALUE can be drawn as a tree (`ValueOut`, render-panel.tsx).* exec's and python_exec's value section
shows the JSON text the model got, with a corner "tree" button whenever that text is an object or array. The
interesting values are the big ones, and those are exactly the ones clipped for the UI (`clipOut`'s
`… [first K of M chars]`; the older `[+N chars truncated]` still parses), which `JSON.parse` refuses. `parseLooseJson` (src/json-repair.ts) strips the note, keeps
every value that arrived WHOLE, drops a string, number, key or literal cut in half, and closes the brackets that
were open at that point. It never invents a value, and text that is not JSON (a Python repr, `NaN`) gets no button
rather than a half-drawn tree. The tree marks the cut: a `JT_CUT` sentinel is appended to the innermost container
still open, drawn as "… cut here: N more characters were not kept", and every folded ancestor's preview says
"cut", so the reader can find it without expanding the whole value. Text stays the default: it is what the model
read, and a folded tree hides members from Ctrl+F. *The panel keeps MORE of a value than the model got* (`clipValue`, dom.ts). exec (approved and read-only) and
python_exec used to clip the value to the model's cap before the panel saw it, so a read-only survey (500 characters)
drew a 400-row result as six rows. Now the model's string is unchanged and the descriptor carries up to `UI_OUT_CAP`,
with `valueSeen` saying where the model's copy ended. The text view splits there the way the console does
(`SeenSplit`, now with a `lang`); the tree places a `JT_SEEN` row between the members the model received whole and the
rest, dims everything after it at every depth up to the root, and says "partly not sent" in each folded container on
the way. A container the model got none of whole is marked from its parent, before it. The tree itself (`JsonNode`) lives in `json-tree.tsx` so the
renderers can use it without importing agent-detail.tsx, and an open container draws `JT_PAGE` members at a time
(except the raw In view's `allOpen`, which must stay fully searchable).

*Per-line timestamps (the EXECUTOR stamps them).* Streamed output carries a **produced-at gutter** — when each
line actually happened, not when the UI saw it. `ctx.stream(text, ts?)` lets the producer stamp the instant:
python stamps in the Pyodide **worker** (the chunk then crosses worker → offscreen → SW → page, so anything
downstream would be skewed), and a remote tool (a `bash_exec` on a server) would stamp on its own host. A
producer in the local realm omits `ts` and the loop's fan stamps it. The loop records `[offsetInTheAccumulated
text, epochMs]` on `streamMarks`; the UI only decides whether to SHOW them (Settings → Appearance, default on)
and NEVER invents one — an offset no mark covers renders blank, and `alignedMarks` drops the whole set if it
doesn't index into the text being rendered. The gutter is `user-select: none`, so copying the output copies
only the output; a repeated stamp is blanked so a burst reads as one moment; hovering any row gives the exact
instant to the **millisecond** plus the gap since the previous line. The **hour is elided** (mm:ss) only while
every mark is in the hour we're in *right now* — and since that is answered at render time, a `hourNow` signal
bumped by ONE self-terminating timeout (armed at the next boundary, `unref`'d, re-armed only from a render)
widens every gutter to hh:mm:ss together when the clock rolls over. Time-only, no date: a run spanning
midnight gets a **day divider** at the change (`dayBreaks` — a dashed rule + the ISO date, in the gutter and both
exports), since a time-only gutter would otherwise put `00:00:01` directly under `23:59:58` and read as one second
later. The mapping is pure and shared — **`src/sidebar/timestamps.ts`**
(`timeForOffset`/`alignedMarks`/`elideHour`/`timedText`), imported by the sidebar gutter AND by both export
sinks, so they can't drift; `render-panel.tsx` re-exports it. The **exports** carry the times as a collapsed
`Out · timed` block BESIDE the verbatim Out rather than prefixed onto it (a `<pre>` inside `<details open>`, so
the PDF prints it expanded and monospaced, alignment intact). There EVERY line carries its own stamp — the
sidebar blanks a repeat to keep a burst reading as one moment, but a text file has the opposite ergonomics: a
blank means "look upwards" and can't be hovered, so each line is self-contained and greppable. Only an offset no
mark covers stays blank — the sidebar's gutter is
unselectable and markdown has no equivalent, so baking times into the output would make an exported log
un-pasteable (and the raw-view rule already demands the model-facing text stay verbatim).


**A python traceback names the line the USER wrote.** The sandbox indents the code into `def _user():` after
a three-line prefix, so every traceback pointed three lines past the statement that actually failed — on a
four-line script, at line 7, and the frame above it (`<exec>`, the prelude's own call site) reported line 166,
which is about nothing the user can see. Corrected in the AST (`increment_lineno` on the user's statements)
rather than by rewriting the traceback text, so CPython emits true numbers natively — which means **the MODEL
gets them too**: handing it a traceback that names the wrong line costs it a turn, and a UI that quietly
disagreed with the text the model was given would break the raw-view rule. A **SyntaxError needed its own
fix**: it is raised BY the parse, so the correction never runs for it, and the one error whose entire content
is "which line" was naming the wrong one — its `lineno`/`end_lineno` are shifted and it is re-raised, with a
real `filename` so the frame is identifiable as the user's. The user's frame is the one in `<python_exec>`;
anything in `<exec>` is the prelude. Five tests in `tests/python.test.mjs` against real CPython, because an
off-by-N that is right for one shape of script is not right for the next.

**Python is PRETTY-PRINTED for the human and never for the model (`src/python/py-format.ts`).** A model writes
dense one-liners on purpose — the right trade for the thing paying per token, the wrong one for the person
reading the step — so the RENDERED view reflows and the raw view, the export and the model's context all keep
the original. Two invariants make that safe rather than a second source of truth: **tokens are never
changed** (only whitespace and newlines between tokens that were already there, so the displayed code always
runs the same as the code that ran — the test compares the whole token stream), and **it reports what it
did** via a line MAP, because reflowing moves line numbers and a traceback's entire content is a line number.
The Python drawn for a cell has the cell's own tokens, or the cell is drawn as written (`drawnOrSource`).
The tokens are read by the formatter's own tokenizer on both sides, not by CPython.
A cell with a control character other than a tab and a line break, with a backslash outside its strings and comments, or with an f-string or t-string the formatter cannot close, is drawn as written.
A lone carriage return is drawn as the line break Python reads,
with its mark before the break, and a cell that holds one is drawn as written.
When it cannot account for the source it returns it untouched: a formatter that is WRONG is worse than one
that declines, since the reader would be looking at code that is not what ran with no way to tell. It
declines on an unterminated string, an unbalanced bracket (which otherwise JOINED the following line onto
it) and a triple-quoted string (whose statement it truncated) — all three found by writing the tests.

**Where a python_exec cell paused is drawn on its code (`pause` on `CodeBlock`).** While an ask of the step waits and carries a
`site` (ml-facade.ts, `_site`), the In block's code boxes the exact expression (`boxLineHtml` cuts the highlighted HTML at the columns, closing the box at each tag). The
span is in the code as the model wrote it; the block shows it reflowed, and columns do not survive a reflow, so
`siteInFormatted` (line-map.ts) carries it by the count of non-space characters before each end. A span that starts outside
the code draws nothing, and one that ends past it stops at the code's end. The worker keeps a site only when it is a call of the asking member in the code it holds for that python_exec step (`askSiteIn`, the only code `cellCodeOf` hands it), read by `tokenizePy`'s tokens: the span starts on a name token equal to the member's name, `(` follows, and the span ends at the `)` matching it; a comment, a string, a longer name, an alias or code that does not tokenize drops the site. The readers take only the four numbers (`askSiteOf` in `pausedSites`), and a badge is markup from whole numbers only. Display only; the sidebar and the chat page draw it (one shared view), the phone does not yet. Once answered the marks go.

**The arrow is on the line the cell is STOPPED on (`lineMarksOf`, code-block.tsx).** The ask's `at` (docs/spec/ML_WIRE.md, "Where the cell is stopped") says it: one amber arrow in the gutter of the first line of that `await`, its rows tinted, whatever number of calls wait. `at` null, the cell is running: boxes and no arrow. No `at` at all, a sandbox older than the field: an arrow and a tint on each waiting call's line. `pausedSites` and `taskPauseSites` read it checked (`stopOf`), and `siteInFormatted` carries it onto the reflowed text like the box. A mark has a kind (`LINE_MARKS`), from which its row class and its accessible name follow. A block with a scroller of its own (`.task-ask-excerpt .code`, `.action-codeblk`) brings the marked line to its middle when it is out of view (`useMarkInView`); the transcript is never scrolled for it, and a block the person scrolled in the last `MARK_SCROLL_WAIT_MS` is left alone. A detached card's excerpt is cut round the CALL, so a stop outside it shows only in the whole cell.

**What the call's variables held is drawn after the call's last line** (`PauseValues`, code-block.tsx), as a debugger's inline values: `ask.values`, read by `pauseValuesOf` (pause-values.ts), only while the ask waits and only beside a drawn box, on the step card and on a detached cell's excerpt. It is the cell's own claim: muted, one tip on the group says so and says where the facts stand (below the code on the step card, above it on the task card), and a value never fills or replaces a fact. Every name and text is a text node through `VisibleText`. It is no part of the code: `user-select: none`, in `FIND_SKIP`, and Copy writes the source string. With wrapping off it is a row of its own with `contain: inline-size`, so it adds nothing to the block's scroll width, and wraps at the block's visible width (`container-type` on a `pre` that holds values). The Markdown export writes them under "values the code reported at the call, not shown to the model"; the JSON export keeps `values`.

**Several asks waiting at once** (`await asyncio.gather(ml.sh.run(a), ml.sh.run(b))`): `pausedSites` (ask-card.tsx) gives every waiting ask's site, by the same `askWaiting` + `live` reading as the card, and `pause` takes a list. Each gets its box; the arrow and the tint are the cell's one stop, as above (from a sandbox that does not say, every row that holds a call its tint and every row that starts one an arrow). With 2+ asks waiting a small number (`PauseBadge`) marks each box and its card, in the order `AskList` lists the cards; a lone ask carries none. Hovering or focusing a card sets `hotAsk` and its box gains `.is-hot`. A site is drawn on its own step's code only: `pausedSites` reads the step's own asks, and the key that ties a card to its box (`markKey`) names the step, because the wire counter restarts per cell and two steps waiting at once (concurrent rounds) can carry equal ask ids; badge numbers count a step's asks, never the run's. No ask, and so no box, waits after its turn: `sw-asks.ts` settles the pending ones `ended` when the turn closes, and a detached cell's asks are its task's, not the step's (`hostTaskAsks`; docs/spec/ASYNC_CALLS.md, "Asks from a detached cell").

**An exec's unquoted JSX template** (`renderIn.templates`, `src/sw/exec-source.ts`): the code block shows the code that runs, with each template's string literal boxed by the same `boxLineHtml` (`.tpl-box`) and with no arrow or forced gutter. At rest it has no paint. With the pointer or focus anywhere in the code block (`.code-block` or the card's `.action-codeblk`) every box has a faint accent fill; the outline shows only on hover, keyboard focus or an open preview, on every piece of that one argument. Where nothing hovers (`@media (hover: none)`) a dotted accent underline says it can be tapped. Nothing else is drawn: the box is a button (`data-tpl`, `aria-expanded`) that opens the model's own source in `TemplatePreview` (`code/code-template-preview.tsx`). Hover (after `HOVER_CARD_IN_MS`) or keyboard focus shows it; a click, tap, Enter or Space pins it; Escape, a second click, a press or focus outside, or its block going closes it. It lives in `CodeBlock` (the `templates` prop), so the transcript and the approval card share it. Traps: it is `popover="manual"` so no step's overflow or opacity holds it; it stops Enter, Space and Escape, which on the HUD card answer the gate; the block's HTML is written again on re-render, so box state is re-applied by `data-tpl` after each. It is placed inside its own frame by `placePreview` (`code/code-preview-place.ts`), which never covers an approval button or the HUD card's foot; on the HUD card the frame is the card. Control and direction characters are marked in it as in the code. After a template that spanned several lines the blank rows the rewrite left are not drawn (`paddingRows`): the text keeps them, so the gutter skips those numbers and every line-keyed mark and Copy are unchanged. A pinned preview survives the window losing focus, so a press on the page beside the panel does not close it. A revising call showing its diff has no box until switched to the code. The panel drops the note's "turned into text" sentence (the preview's title says it). A template whose span does not fit the code draws no box, and then its source is shown under the code with the note kept. Both exports carry the note and the source under its label, having no hover.

**The `_ml_src` limit.** The facade reads the cell's text from `_ml_src`, a namespace global, so the span it sends is right only while one cell runs per kernel (another `python_exec` waits or is refused while a cell holds it, ASYNC_CALLS.md). That holds today, under the cell queue and call handles too. It would break only under background Python tasks, if one interleaved with the next cell, because `_ml_src` names the latest cell. The worker checks every span against the code it holds for THIS step (`askSiteIn`), so the failure is a DROPPED site, never a box on something that is not a call of that member (pinned in tests/pause-site.test.mjs, "a site computed against a different cell's text").

**Line numbers survive any reformat (`src/line-map.ts`).** Every pretty-printer we show code through moves
them, and a stack trace's whole content is a line number — so the rendered view and the error silently stop
agreeing. `py-format` builds its own map as it goes; **js-beautify hands back none**, so for `exec`'s JS the
map is DERIVED from the two texts: strip the whitespace from both and they are the same string, so a position
in that stripped stream identifies the same code in each. That works for any formatter that only moves
whitespace, which is why there is one mechanism rather than one per language. It REFUSES when the two do not
agree once whitespace is removed — a map derived from a mismatch points confidently at the wrong line, which
is worse than an un-mapped number the reader could at least distrust. **The one thing it cannot see** is
whitespace inside a string literal (`'a  b'` and `'a b'` strip identically); telling those apart needs a
tokenizer per language, which is the thing it exists to avoid, and both formatters using it copy strings
byte-for-byte. `tests/e2e/line-map.spec.mjs` is the only thing that runs the whole chain — real CPython
raising, the real worker returning, the real renderer mapping — because the demo asserts nothing and so
cannot fail.

**A traceback is rendered, not rewritten — but the NUMBER SHOWN is the row on screen.** Each
`File "<python_exec>", line N` becomes a link that maps through that line map and scrolls to the line,
pulsing it the same green a cited step gets; the DEEPEST user
frame is marked in the CODE (a traceback gives you a number, and the number is only useful once you have
found the line it names), with the "shown reflowed" caveat added ONLY when the formatter actually moved that
line — an unconditional caveat is noise that undermines the times it is true. A `<exec>` frame is the
prelude's own call site: dimmed, never dropped, because the raw view has to stay recoverable. Pointing at a
line turns the gutter on for that block regardless of the preference — you cannot mark a line in a block with
no lines. **The displayed number is REMAPPED, and only in the render**: the code beside a traceback is
reflowed, so printing the number CPython produced sends the reader to a line that is not the one that
failed — the exact failure the line map exists to prevent, reintroduced by the view. So the frame shows the
row it now sits on and its tooltip names both (only when it actually moved), while the raw view keeps the
traceback verbatim and the model keeps the number it was given. The map is derived ONCE — `inLineMap` in
render-panel.tsx, handed from the In block ACROSS to the Out by the step, since the two are separate
descriptors that cannot see each other and three copies of that arithmetic would be three chances to
disagree about which line a failure was on.

**JS reports its line too (`src/tools/exec-trace.ts`).** `exec` returned `e.message` and dropped the stack, so a JS
failure said WHAT and never WHERE — half the answer, for the reader and for the model about to retry it.
There is no traceback worth rendering (an evaluated script's stack is almost entirely the wrapper), so it
reports ONE line, which then travels the identical route a python frame does: through the derived map, into
the beautified code, marked red and clickable (`jumpToLine` is shared by both, rather than a second near-copy
of the same gesture). The awkward part is that the stack's line is NOT the model's line, and the two paths
`exec` can take shift it differently — an indirect `eval` inside a `Function` (offset 0) or an
`AsyncFunction` BODY when the source uses top-level await/return (offset 2, in V8 today). Both offsets are
**MEASURED at runtime** by throwing from a known line inside the real construct, with the same PARAMETER LIST
the real call uses, because a written-down constant is a guess about a wrapper we do not own and would drift
silently rather than fail. The line rides the `exec-out` descriptor as `errorLine` and is appended to the
model-facing message as ` (line N)` — it is retrying this code, and a line number is the difference between a
targeted fix and a rewrite. **Anything it cannot be sure of is null**: no stack, no evaluated frame, or a
frame that maps outside the source (a failure inside something the code called) is refused rather than
clamped, because a confident wrong line sends the reader to innocent code and they conclude the tooling is
broken instead of the number.

**A cell we cannot render says so.** `PyDfTable` coerced every cell with `String()`, so a pandas column
holding a dict — `dict(per_q)` in a cell is an ordinary thing to write — rendered as `[object Object]`: a
wrong fact printed exactly where the reader is looking for the right one, and it shipped because nothing
asserted on a non-scalar cell's TEXT. `dfCell` serialises an object as JSON (which is what the value already
IS by the time it arrives — the sandbox returns through `json.dumps`) and returns **null** for one that
cannot be serialised at all. Null is not the string "null": the cell then draws the same dashed red marker an
unresolvable pointer uses, naming the type, with a tooltip saying the failure is in the PREVIEW and not in
the run. The CSV copy goes through the same function, so what you paste cannot disagree with what you saw.
**The same bug in another costume was still live one layer up**: pandas serialises an arbitrary object — a
class instance, a function, a nested frame — to an **empty object**, and `{}` is a *plausible* value, so it
read as the truth and `dfCell` had no way to tell it from a genuinely empty dict. Named at the PRODUCER
(`python-runtime.ts`, before `to_json`), because the sandbox is the last place the real type is still known:
a lost cell becomes `{"__ml_unrenderable__": "<type name>"}` and the panel draws the same marker with the
**Python** type on it. Only what would be LOST is touched — a dict stays a dict, a set still becomes the list
pandas makes of it, numpy scalars and timestamps still convert — since a rule that swallowed working values
would be worse than the bug it fixes. Real-CPython tests both ways in `tests/python.test.mjs`, end to end in
`tests/e2e/line-map.spec.mjs`.

**Where a code block's toolbar is (explain / bench / copy).** Never over code (#2933). A step's is in a row that is
already there, so no block gains a strip: the `rendered | raw` row in the panel (`.io-bar`, hidden while raw is shown),
a revising call's diff header (code view only), and in the chat page's reading view, which draws neither, the step's
head (`.astep-tools`). The head never shrinks for them, so a long title is laid out the same closed and open: where they
do not fit beside it they wrap to a row of their own under the head, which is shown without hover (`tools-wrapped.ts` marks it, as CSS cannot ask), as are a narrow step's buttons. The step draws it
(`StepCodeTools`; `hostsCodeTools` says which descriptors), not the block. An embed in an answer has no row: its
toolbar is above the block while the pointer or keyboard is in it, over the line before, and takes a row of its own only
where nothing hovers. Rule cards and `CopyableCode` keep their own placement. `tests/e2e/code-block-find.spec.mjs`
measures every button against every drawn character.

**Affordances on a rendered code block (`CodeTools`, render-panel.tsx).** A block of someone else's code is
something you read, copy, and want explained, and it offered none of those. Quiet by design — half opacity
until the block is hovered, since a toolbar competing with the code for attention is the opposite of what a
code block is for. Python gets **explain** + **▶ bench**; JS gets **explain** + **copy**.
- **explain** annotates the interesting LINES with the utility model (`annotate.ts` is the pure half —
  prompt, schema, and the coercion of the reply; `summaries.tsx` holds the store, beside the approval-card
  gloss it is a sibling of). Opt-in per block, NEVER automatic: it spends tokens and, unlike the approval
  gloss, nobody is waiting on it to decide anything. Constrained by a **JSON schema**, because a line number
  recovered by regex from prose is exactly the confidently-wrong number this whole subsystem exists to stop
  producing.
- **The notes go in the MARGIN and never into the source.** Inserting a comment would shift every line below
  it, which invalidates `py-format`'s line map and stops a traceback resolving — so a note is a SIBLING of
  its line (`.lnote`, drawn under it rather than to its right: the panel is often 400px wide and a true
  right margin sits off the end of a horizontally scrolled block). Notes turn the gutter on for the same
  reason a `markLine` does — you cannot key a note to a line the reader would have to count to.
- **The model is numbered against what the READER sees.** The block draws reflowed source, so numbering the
  original would have the annotator pointing at lines that moved and the note landing on the wrong row,
  silently. `displaySource` is exported from ui-kit for exactly this: `Code` beautifies JS internally, so a
  caller cannot get the drawn text from what it passed in.
- **Nothing from the model is trusted.** A line outside the block is DROPPED rather than clamped (clamping
  invents a claim about a line it never looked at, and lands it on the first or last line, where a reader
  would believe it); repeats and blanks go; the set is capped in count and length. An unusable reply is an
  ERROR STATE offering a retry, not an empty success — a button that visibly does nothing reads as broken.
  The gloss is rendered through the markdown renderer (`mdInline`, one `<p>` peeled off) and its tooltip
  says it is model-generated and approximate.
- **▶ bench** hands the script to the Python bench (`lsSet(BENCH_CODE_KEY, …)` then navigate). The bench
  reads that key on MOUNT and is only rendered while it is the open view, so writing-then-navigating IS the
  handover. It sends the REFLOWED source deliberately: `py-format` never changes a token, so that is the
  code that ran and it is the code you pressed the button next to. `lsGet`/`lsSet` live in `store.ts`, not
  `vram.tsx`, because render-panel cannot import vram (vram imports RenderPanel — a cycle).

**The RAW view of either slot is an `OutputCell`.** Capped, scrollable, and findable with Ctrl+F — because
raw is the view you go to in order to SEARCH for a token (the one selector that differs between two calls,
a key buried in a wide args object) and the one with no structure of its own to cap it: a call carrying a
base64 image or a wide table otherwise stretches the step to any height. The RENDERED views are not wrapped
here — an Out's renderer puts its own sections in cells, and a rendered In is already a code block. The
composition question that raises is whether the JSON tree inside can hide text from the find, and it cannot:
`RawArgs` passes `allOpen`, which makes `JsonNode` non-collapsible at EVERY depth, so nothing can be folded
away from a search. That is load-bearing rather than incidental — a find reporting "No results" over data
that is visibly right there reads as the find being broken — so it has its own test.

**Code a person approves is drawn with a line break wherever its language ends a line, and with a mark on every character that is not drawn.**
A line that holds such a character is never folded into a run of unchanged lines.
The marks are `markedParts`' (src/agent/security.ts), the breaks `lineEndBreaks`' (src/sidebar/code/line-ends.ts). They are
in the text the block draws, so the gutter's numbers and every mark keyed to a line count the same lines. JavaScript ends
a line at a carriage return, U+2028 and U+2029, except U+2028 and U+2029 inside a quoted string; CRLF is one line end.
Python ends one at a carriage return. A shell command has neither: its marks stand in the line.

**The JavaScript drawn for a script has the script's own tokens, or the script is drawn as written** (`sameScript`, src/sidebar/code/js-tokens.ts).
Both sides are read in the ways `exec` reads a script (as a script, as the one expression or the body of an async
function): a reflow is drawn when its tokens, its comments, the places where a statement ends with no semicolon and its
marked characters are the script's in each way that accepts it. Drawn as written: a script none of them accepts (a syntax
error, JSX, TypeScript), a script that names a pointer, and one with a carriage return outside CRLF, a U+2028 or a U+2029.
A script that cannot be read is drawn with a line break at every character that can end a line. The check is in
`beautifyJs`, so the Markdown export's In block follows the same rule.

**The line a failure is marked on is the line the engine names, counted the way the engine counts lines.** An engine counts
a line at every line end, one inside a quoted string too; `shownLineMap` (line-ends.ts) gives the drawn line.

**An http(s) address in output is a link (`src/sidebar/output-links.ts`, `LinkedLine`/`PlainOutput` in render-panel.tsx).**
RENDERING ONLY: the text the model read, the raw text the copy button copies and both exports are the bytes they
always were, because the link is an anchor drawn over the same characters and no export reads the DOM. One pure
function, `outputLinks(line)`, splits a line into text and links; `TimedOutput` calls it per line (gutter on) and
`PlainOutput` for the no-gutter path and a finished step's raw Out. Text with no link still draws `<Code lang="text">`,
so nothing else changes; with one, the same `pre.code > code.hljs` markup is drawn, numbered like `Code` when the
setting asks. The click goes to `services().openLink` with `preventDefault`, as an approval's URL does, so the panel
(and the phone's WebView) never navigates; `href`, `target="_blank"` and `rel="noopener noreferrer"` stay for the
context menu. The in-cell find walks text nodes and a link is one, so a match may cross a link's edge.
- **Only `http://` and `https://`.** `javascript:`, `data:`, `file:`, `chrome-extension:`, `window-ml:` and the rest stay
  text, as does a scheme glued to a word (`xhttps://`).
- **The tip names the HOST first**, taken from `new URL(raw).hostname`, never from the printed text: a program can
  print any text. It is JSX, because a string tip is rendered as Markdown and the address is the program's to choose.
- **Left as text, because the shown text and the destination could disagree:** userinfo (`https://good.com@evil.com/`),
  a backslash, a non-ASCII character in the host (so the host field is only ever ASCII or `xn--`), any bidi control,
  zero-width or other format character (`\p{Cf}`) or C0 control or DEL anywhere in the address, a URL that does not parse, and one past
  `MAX_LINK_CHARS` (2048). A U+FEFF is whitespace to the scanner, so a URL ends before it.
- **Boundaries:** a URL stops at whitespace, quotes, a backtick and angle brackets; trailing `.,;:!?)]}'"` is not part of
  it, except a closer that a bracket inside the URL opened (`…/Foo_(bar)`).
- **An output embedded in a reply** (`![…](@tool:…:out)`) is linked too: a non-JSON value holding a link draws as plain
  output (`ValueOut`), a short inline value goes through `LinkedLine`, and the embed's jump-to-step ignores a click on an
  anchor. A JSON value keeps its highlighting and its addresses stay text, in the text view and the tree.
- **`ml.sh` output is linked where a person reads it.** `ShCalls` (sh-calls.tsx) draws a call's command and facts, never
  its output; the output is the calling step's console or stdout (`TimedOutput`), or, for a detached call, a `task`
  tail step (no render descriptor: its raw Out is `PlainOutput`). Embedded by pointer, as the sign-in flow does
  (docs/spec/ASYNC_CALLS.md, "Sign-in prompts"), a `task` tail and a `dereference` view of it (`{ type: "exec-out" }`,
  `derefRender`) both reach `ValueOut` or the inline value, so the link is an anchor; `tests/sidebar-answer.test.js`
  checks both with a `gh auth login` tail.
- **Highlighted code is linked too** (`src/sidebar/code-links.ts`, `linkifyHtml`). A code block (`Code`/`CodeBlock`), a
  retry's diff and split (`DiffLines`/`SplitLines`) and a reply's raw Markdown view take the same rules, because the
  addresses come from `outputLinks`, never a second matcher. The link is cut out of hljs's token HTML INSIDE the span it sits
  in, so it keeps the token's colour (a URL in a string is string-coloured, in a comment comment-coloured); an address
  across several tokens is one anchor per token, all carrying the whole address in `data-raw`. It is linkified per line
  after `htmlLines`, since an anchor would break that splitter. Click and tip are delegated on the `code` element
  (`codeLinkHandlers`) and re-check the anchor through `outputLinks`/the run, so markup that did not come from here opens
  nothing. `@tool:<id>` links to its step (`panelCodeLinks(hash)`: `resolveTokenStep`, `scrollToStepSeq`); an id naming no step
  stays text, and with no `hash` no pointer is linked. A page with no panel (the bench's) passes no `links` and draws none.
  In the raw view an `hljs-link` token holding no link we draw (relative path, `data:`, a refused address, a missing
  pointer) gets `hljs-link-dead`, which removes the theme's underline. Text in a `tt-pop` tooltip is never linked.
  `tests/code-links.test.mjs`.
- **Not covered:** output drawn by another path (`ExecError`, a live call's code being written, the locate step's prompt
  and output) is still inert text.

**A retry's DIFF against the call it revises (`src/diff.ts`, `CodeDiff`).** The commonest loop in a run is:
a code tool fails, the model retries with a tweak, and the reader diffs two twenty-line blocks BY EYE to
find the one line that moved. `exec` and `python_exec` take **`revises`** (an `@tool:` pointer to the
earlier call, in any of its three forms) and **`changed`** (a one-line account of what it altered).
- **WE compute the diff; the model never supplies it.** Asked what it changed, a model answers from what it
  MEANT to change — and the two disagree exactly when the diff is worth reading. Its `changed` line rides
  BESIDE the rows on its own ground, tagged as a claim (the same rule a `token:` label follows).
- **Both sides are REFLOWED before comparing** (the block's own `pyFormat`/`displaySource`), or pure spacing
  differences drown the real change: a model writes dense on purpose and two calls a minute apart are not
  spaced alike.
- **Resolved in the LOOP** (`revisionOf`, beside `derefLocally`) for the same reason: it is a pure read of
  run state the loop owns, so it behaves identically on the page-hosted and background-hosted paths with no
  round-trip and no approval. The loop carries the OLD SOURCE on the descriptor and the PANEL does the diff —
  it already owns both formatters, and shipping one into the loop would be for nothing. An unresolvable
  pointer yields no diff rather than a fabricated comparison.
- **The header says what it is diffing against and takes you there** — the pill is the resolved pointer
  (canonicalised to the minted id even when the model named an alias) and clicking it runs the same
  `scrollToStepSeq` a citation does. It draws through the shared **`PointerChip`** (ui-kit), which is also
  the copy chip under a step: a pointer must not read as a different KIND of thing depending on which
  surface names it, and this was a CSS copy of that chip for a while, which is how that starts. The chip is
  the SHELL only — one copies, one navigates. Its label is the model's own name for the output when it gave
  one (prefixed by the tool, so `the q1+q2 totals` is not mistaken for a step title) and the raw pointer
  when it did not, because an id you can copy beats a name we invented.
- **`scrollToStepSeq` re-queries the slot anchor after opening a collapsed step.** The lookup ran while the
  open was still re-rendering, so nothing was visible yet and it fell back to the row — meaning a slot
  citation worked on an already-open step and never on a closed one, which is the case you are usually in.
  Its test needs a step TALLER than the viewport or landing on the row and landing on the code are the same
  place, and it passes with the fix reverted (that is how the first version was caught). `TokenValue` gained `seq` for exactly that: `step` is the loop's counter
  and several records share it, while `seq` addresses one row.
- **It opens only when the step FAILED.** "What did I change" is the question you ask about a failure; on a
  retry that WORKED the output is the question, and a diff pinned open above it pushes that output out of
  the viewport to answer something nobody asked. Collapsed it is ONE line that still names what it revises
  and by how much — so the claim row lives inside the fold too, or "collapsed" would be two lines. Focus
  mode folds it either way, since it is a debugger's question even on a failure.
- **The gutter draws BOTH line numbers, and only when they line up with something.** The new-side column is
  the same numbering the code block below draws, so a diff row, a margin note and the failure mark all name
  the same line and you can read straight down between them — that is what makes the width worth spending.
  With the block's own gutter off they line up with nothing, so they are drawn when the line-number pref is
  on OR the step failed (which turns that gutter on by itself, so the two can never disagree). A row that
  exists on one side has one number; the other column is blank, which is the claim being made.
- Hunks ELIDE (`collapse`): two thirty-line scripts differing in one place must SHOW that place, not bury it
  in twenty-nine rows already read. A gap standing for ONE line is un-elided, since saying "1 line skipped"
  costs more than the line and makes the reader wonder what was hidden.


**A code block's `explain` (`src/sidebar/code/annotate.ts`).** A utility model is shown the code AND what it
produced, and answers under a JSON **schema** with a note per interesting line. Never automatic — it spends
tokens, and unlike the approval gloss nobody is waiting on it to decide anything — and asked at CLICK time
only, once: a second click while in flight is a no-op, and once notes land the button becomes show/hide
rather than re-asking.
- **The notes go in the MARGIN and never into the source.** Inserting a comment shifts every line below it,
  which invalidates the line map and stops a traceback resolving. A note is a SIBLING of its line.
- **The model is numbered against what the READER sees** — the reflowed text, via the exported
  `displaySource`. Numbering the original would key notes to lines that moved, landing each one a statement
  adrift, silently. (The demo made exactly that mistake first.)
- **Nothing it returns is trusted**: a line outside the block is DROPPED rather than clamped (clamping
  invents a claim about a line it never looked at, and puts it where a reader would believe it); repeats,
  blanks and non-numbers go; the set is capped. An unusable reply becomes a RETRY state, not an empty
  success — a button that visibly does nothing reads as broken.
- Prose renders through `mdInline` with **math on**: a note about arithmetic says `$q_1 + q_2$` in one glyph
  instead of a clause.
- **Not on the HUD card.** The card is a reading surface with no navigation of its own; `explain` belongs
  there (understanding the code is what the card is for) and `bench` does not.
