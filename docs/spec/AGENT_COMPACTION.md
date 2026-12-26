# Idea: the agent manages its own context over pointers

**Status: brainstorm, not started.** Written down on 2026-09-17 from a conversation about pointers, to come back to.
Nothing here is decided and nothing is measured. The numbers people reach for when this comes up ("most of the context is
stale tool output") are hypotheses for the benchmark below, not findings.

Related: [`COMPACTION.md`](COMPACTION.md) is the harness deciding when a session is too long; this file is the MODEL
deciding what in its own history it no longer needs. [`TOOL_TOKENS.md`](TOOL_TOKENS.md) is the pointer mechanism, and
[`POINTER_VALUES.md`](POINTER_VALUES.md) is what a pointer holds.

## The idea

An agent's context is treated as append-only: every tool result stays in it, word for word, until the session ends or
the harness summarises it away. Pointers make a different arrangement cheap. Every tool output already has an address
(`@tool:<id>:out`), is kept outside the context, and can be read back (`dereference`). So an old output can be REPLACED
in the history by a short stub naming its address, and nothing is lost, because the model can expand it again.

What the harness cannot know, and the model can, is which outputs are stale. Three failed builds and their 500-line
logs, the first draft of a table survey, a page read before the page changed: the model has moved on from them. So give
the model the operation:

```
collapse(
  ["@tool:1a2b3c4:out", "@tool:5d6e7f8:out", "@tool:9a0b1c2:out"],
  strategy: "head 10",                    // how much of each stays visible
  reason: "superseded by the passing build at @tool:3c4d5e6"
)
```

Each collapsed result in the history becomes something like:

```
[@tool:1a2b3c4:out collapsed: text, 1,420 lines. Kept: head 10. Reason: superseded by the passing build at @tool:3c4d5e6]
<the first 10 lines>
```

and `dereference` (or an `expand`) brings any of it back, whole or as a slice.

It is one operation that falls out of pointers being addressable. The others that fall out the same way are listed in
[What else composes](#what-else-composes).

## Pointers are objects, not text files

What makes the idea stronger than text compaction is what a pointer holds. A pointer does not name a string. It names
the TYPED value a step produced, and the model can compute over that value without reading it into context:

- A fetched Parquet, Arrow or CSV file is held as a table (`TableLike`, with the `Table` facade in JavaScript), not as
  its text. Past the preview, the whole table sits in the value store (POINTER_VALUES slices 4 to 6, built).
- `dereference` with the pipe dialect (`PIPE_CMDS`: `grep`, `head`, `keys`, `schema`, `type`, …) is already a set of
  projections over a pointer's value.
- The read-only `exec` dialect reads `@tool:"label".table` as an object; `python_exec` opens a table pointer as a
  DataFrame (slice 5) and a DataFrame it returns becomes a new table pointer (slice 6). A derivation is a new pointer,
  and the source is never copied through the context.

So the model's context holds descriptors (type, shape, schema, a small projection), and the payloads live in the
runtime, which the model reaches through JavaScript and Python. `collapse` is then a statement about which PROJECTION of
each value the context should hold from here on, and the projection language already exists.

## Shape (a sketch, unvalidated)

- **What can be collapsed.** Tool results only. Never a user message, the system prompt, an approval decision or the
  model's own reasoning. A collapse names pointers, so anything without one is out of reach by construction.
- **The strategy is the existing projection language.** A pipe expression (`head 10`, `grep -i error`, `keys`, `schema`)
  or nothing at all (the stub alone). Inventing a second projection syntax would split the dialect `PIPE_CMDS` is the one
  source for.
- **Expanding** is `dereference` as it is today. Whether a separate `expand` is worth adding, one that also restores
  the result in place, is an open question below.
- **The log keeps both.** The raw-view rule (AGENTS.md) says the log and the exports carry what the model saw. From the
  collapse on, the model saw the stub, so the step shows the stub and keeps the original reachable. The collapse itself
  is an event in the session (the lane, `session.events`), with its reason.
- **It is not a way to hide anything from the human.** The originals stay in the log and the exports; only the model's
  next prompt changes.

## Costs to be honest about

- **The prefix cache.** Rewriting a message in the middle of the history invalidates the server's cached prefix from
  that point, so the next turn pays a prefill over everything after it. A collapse that saves 20k tokens of context
  but forces a 60k-token prefill can be a loss on a local model. Ways around it: batch collapses, apply them only at
  turn boundaries, or append a "collapsed" notice and physically drop the text only when the prefix is being rebuilt
  anyway. The resource panel and the request hints can measure which is right.
- **Regret.** A model that collapses something and then expands it the next turn paid twice. The count of expands of
  collapsed pointers is the number that says whether the model is any good at this.
- **Instruction cost.** The operation needs a prompt clause and a tool schema in every request. It has to save more than
  it costs on a typical session, not only on the long ones.

## What else composes

The same addressability gives more than one operation. Listed so they are not re-derived later, not proposed:

- **Harness-driven compaction** (`COMPACTION.md`) can use the same stub format, choosing by age and size instead of by
  the model's judgement. Agent-driven and harness-driven are one mechanism with two triggers.
- **Scoped reads**: `@tool:<id>:in:<line>` (parked) addresses part of a value; a collapsed log expanded by line range is
  the same address.
- **Replay and branching**: when every derivation is a pointer computed from pointers, a run is a graph of typed
  transformations, and a subtree can be re-run or branched without redoing the steps before it.
- **Subagents**: a subagent's result handed back as a pointer to its output, not its transcript
  ([`HEADLESS_AGENTS.md`](HEADLESS_AGENTS.md)).

## The checkpoint: the complement of `collapse`

Added 2026-10-19, from a day of running six sessions on the REPL plan by hand. `collapse` says what the model no
longer needs. Nothing above says what the continuation DOES need, and that turned out to be the primitive the day was
missing.

What happened: every long-lived session (three lanes, a red team, two hand-off sessions) was compacted by the human
when its context filled, and after compaction re-derived its state from the summary. One lost a finished document that
way (written, reported done, never committed; the recreated session had no record of it). Another held fourteen
commits nobody had pushed. The fix that worked was a rule: before a session stops for compaction it writes a plain
file (which checkout and branch it owns, what is done with PR numbers, the todo list in order, the exact next step,
the files to re-read), and after compaction its first action is to read that file. The human still compacts by hand,
only because the harness has no operation for it.

Formally a checkpoint is a STORED pointer value the agent AUTHORS, whose identity survives compaction, and which
compaction pins: the compacted history is the system prompt, the work order, the checkpoint, and whatever pointers the
checkpoint names, and nothing else. It is the dual of `collapse`: one names what to drop, the other what to keep, and
together they make compaction something the model asks for rather than something done to it.

**Which store, and why that is not the primitive.** Three lifetimes are independent here and must not be confused:
the context dies at compaction; the REPL heap (the per-run Python `dict`, JS `state`) dies with its worker (an
eviction, a kill: root C's `nsLoss` notice); session state (the archive, the stored half of the value store) outlives
both. A checkpoint lives in the third, never in the value store's worker-memory half (`tokensByRun`, which
[`../dev/state.md`](../dev/state.md) lists as dying with the worker): the one thing it must survive is the thing that
kills the heap. But the store is not what was missing on 2026-10-19. Every session had durable storage (a filesystem,
a git remote); the lost document was written, and the unpushed commits existed. What was missing was a BINDING of
that storage to two lifecycle events, which nothing guaranteed: a write before the reset, and a read after it. So the
primitive is the durable store, which exists, plus a distinguished slot in it with two obligations the HARNESS
owns: compaction pins the slot's value into the successor's prompt, and a resumed session reads it before anything
else. A store without the binding is a scratchpad the model may consult, which is what a `tmp/` directory already is.

The checkpoint also carries the heap's scope manifest (names and types, never values,
[`PERSISTENT_RUNTIME_SPEC.md`](PERSISTENT_RUNTIME_SPEC.md)), so that after an `nsLoss` the successor knows what it
held and what to rebuild. A checkpoint is to the context what the scope manifest is to the heap: the visible index of
state that lives elsewhere.

- **One operation.** `checkpoint(value)`: the harness compacts at the next turn boundary, keeping the value and the
  pointers it names. The compaction is an event in the session with the checkpoint's pointer as its payload, which is
  what [`COMPACTION.md`](COMPACTION.md) already wants (a compaction visible as an event in the lane). The human is
  out of the loop, and the attention inbox shows that it happened.
- **One object for peers and children.** A child's checkpoint on exit IS its result pointer, the half
  [`SESSION_CONTRACT.md`](SESSION_CONTRACT.md) §Agent to agent already has. A long-lived peer's checkpoint is the same
  object, read by its own successor instead of by a parent. Two readers, one primitive.
- **Versioned, never edited.** A new checkpoint `amends` the previous, matching the mail rule (a message is immutable;
  a revision is a new message). The previous ones stay in the log.
- **Who may read it** is the state registry's `audience` axis, not a new permission scheme: `self`, and the `lineage`
  chain, so a coordinator reads a lane's state by walking down instead of being told. Nobody else. On 2026-10-19 the
  only MUTABLE document any session kept was its own checkpoint, with exactly one writer; everything shared was
  append-only. A shared mutable status board, the thing one reaches for first, is where two sessions overwrite each
  other, and the mail spec's "last updated vs last read by me" argument already refuses it.

What this is not: `COMPACTION.md`'s harness summary (chosen by age and size, no model input), and not `collapse`
(stale outputs, which the model drops one by one). A checkpoint can name collapsed pointers; it is the index the
summary never had.

## Benchmarking it

Worth doing properly before building much, because the claims are easy to make and nobody seems to have measured them.
The bench (`tests/e2e/bench/`) already runs a matrix of cells with spread across seeds, and the pointer A/B pilot is the
precedent (`docs/POINTER-IDENTIFIERS.md`).

The order matters, because each step can end the idea more cheaply than the one after it.

1. **Measure the ceiling, with nothing built.** Take real `run.json` exports and, for each tool output, find the last
   turn anything used it: a `dereference` of its pointer, a citation in an answer, a later tool call's arguments naming
   it or quoting it. Count the tokens that sit in the context after that point, turn by turn, in every request that
   re-sent them. That is the most any compaction policy could remove, since a perfect one drops each output the moment
   it stops mattering. If it is a small share of prompt tokens on real sessions, the idea stops here. It also needs a
   known limit to be honest: an output the model read but never quoted still shaped what it did, so "never used again"
   is an upper bound on what is safe to drop, not a measurement of it.
2. **Try a mechanical rule** before any model judgement: an output is stale when a later call of the same tool with the
   same arguments superseded it (the build re-run, the URL re-fetched), or when nothing used it for N turns. No prompt
   clause, no tool schema. Measure what it removes against the ceiling, and what it costs in reprocessing, since the
   server reports prefill time and cache misses.
3. **Then the model-driven `collapse`**, scored against the rule from step 2, not against doing nothing. It earns its
   prompt cost only by beating the rule.

For steps 2 and 3:

- **Arms:** no compaction; the mechanical rule; agent `collapse`; both.
- **Tasks:** long-horizon ones that produce stale output as a matter of course: a fix-build-retest loop, a table
  survey that refines its query several times, a multi-page read.
- **Measures:** prompt tokens per turn and in total; prefill time and cache misses; task success; collapses made;
  expands of collapsed pointers (regret, the headline number for step 3); whether answers still cite the right pointers.
- **The collapse log is training data either way.** Each collapse with its reason, and each expand that followed, labels
  what turned out to matter; an expand right after a collapse is a clean negative. That is the route to the "post-training"
  column in the README if prompting alone does not get there.
- **Questions behind the measures:** does a context of descriptors keep a model on task over a longer horizon than a
  context of raw output? Does a type signature (a table's schema and shape) steer the code a model writes better than
  pasted rows? Can an off-the-shelf instruction-tuned model manage its own context usefully, or does this need
  post-training, as the pointer row in the README expects?

## Direction: a typed context stack over a log nobody edits

Added 2026-12-25. Shane's words that day, kept as said. This is a research topic of its own and not a design: "I think
this self-compaction topic is a whole RL topic that requires its own thought in the end." Nothing is built, scheduled or
measured.

- **The object.** "The higher-level idea is that the context is a typed array mostly being edited as a typed stack
  because most tasks are stack-like with obvious checkpoints. Models can modify that typed object. At the same time this
  stack based context array links back to the historical log that cannot be modified".
- **Who operates it.** "Plan is to let the model be able to modify its own compaction mechanism. A default fallback one
  could still exist because there's no reason to suspect any models right now would be able to operate that mechanism
  reasonably". The default is [`COMPACTION.md`](COMPACTION.md).
- **It is not a summariser.** "It's not a summariser in this case because the goal here is that the model leverages the
  fact that the cells have typed objects that can just be rerendered differently deterministically."
  [`TYPED_OUTPUT.md`](TYPED_OUTPUT.md) is where an entry's type and its renderings are described.
- **Where the edits fall.** "My intuition really is that you will have these long sessions that mostly end up appended
  at the end of the stack-list that you can cleanly compact once a subtask is done. I think that is how work is
  structured." A session that coordinates others may not have that shape ("you and the coordinator are different types
  of sessions than literally every other session here"); that is a case to measure, not an exception to design for yet.
- **The log stays exact.** Asked about learned or differentiable memory in its place: "I can buy your split but I can't
  buy replacing the deterministic typed log with fuzzy approximations". Whatever a model does to the stack, the log it
  links to is the session's record (SESSION_HISTORY_STORE.md, "3a. The log and the register").
- **Nothing in the context is enforcement.** Asked whether a model's compaction must keep approvals, grants, refusals
  and system text: "Does it even matter? We're not relying on prompting to keep the model in check in practice. The
  model needs to figure out if having that information in its context *right now* is useful to it - i.e. this would be
  part of the RL loop". So what a compaction keeps or drops changes what the model knows, never what it may do: a call
  is judged from the harness's own records (policies, grants, the origin gate), whatever the context says. No class of
  entry has to be kept for safety. A place that did lean on context text to hold a model back would be a defect in that
  place.

One reading of this, written by an agent session the same day and UNMEASURED:

- A compaction is a function from the log to the context under a token budget. The model changes the function. The
  harness checks the result (within budget, well-formed) and runs the default otherwise. The log being whole, a bad
  result is undone by running another.
- Popping a frame is a function return: a typed result and a link into the log.
- An edit at position i costs the prefix cache of everything after it, so editing at the top of the stack is the cheap
  order and every other edit has a price that can be stated.
- Two different edits can be compared from the same point of the same log.
- An early signal: how often the model looks up something it dropped.
- Open: a fact learned inside one frame that matters everywhere needs a place outside the stack.

How this meets the sketch above: `collapse` and the checkpoint are two operations on that object. "Tool results only"
in the Shape section is what pointers reach today, not a safety line; which entries a model may edit is open below.

## What the types allow

Added 2026-12-25, from Shane the same day, after the section above: "because it is not a free text array but a typed
array you get some operations that are disallowed". A frame's type fixes the edits it admits, so whether an edited
context is valid is a check the harness runs, with no judgement in it. Unbuilt and unmeasured, like the rest.

- **A tool frame stays a tool frame.** "Either you have a tool call frame or you don't." Its `in` may be collapsed to a
  link into the log, never edited. Its `out` may be re-rendered "in an allowed way based on the object's type", or
  dropped, "but not replace with free text".
- **Whatever is removed leaves a link.** "Anything that is removed, presumably, should point back at the historical log
  that still has the original copy."
- **A frame is never wiped.** "A completely wiped out tool frame (in removed, out removed) wouldn't be valid." What is
  left is the frame's stub and its link, which is also how the model knows there is something to look up.
- **Nobody writes in a person's place.** "For people's messages, the model is not allowed to write text in place of the
  person." What it may do: put its own summary there as a frame of ANOTHER type, under a block the harness writes and
  the model cannot, which links to the original and says, in Shane's sketch, "unconfirmed summary, check this to
  confirm this before acting on this summary". That block is provenance for the model to use. It is not a control, as
  nothing in the context is.

- **Dropping frames leaves a pointer too.** Later the same day: "You can even not allow it to completely delete
  frames. If it drops frames you could make sure you get a pointer to the full log for the full actions". So a run of
  frames is never deleted outright. It folds into one frame that links to its whole range of the log. A finished
  subtask folding that way is the stack's pop, and it is the one case where a frame goes without a stub of its own: the
  fold's link covers it.
- **What was dropped can come back.** "It could probably be allowed to take actions out of the historical log (which
  are readonly) and insert them back into its context if it wants them back". The log is read, never written: what
  returns is a copy, as a frame of the type it had. Whether it returns to its old place or to the top of the stack is a
  cache question, open below.

What follows from those six, as a reading and not as Shane's words:

- Every piece of text in the context is one of four things: a copy of the log, a deterministic rendering of a logged
  typed object, text the harness writes (a stub, a link, the block over a summary), or the model's own words in a frame
  whose type says so. Who wrote a thing is carried by the frame's type, never by prose around it.
- The context is a projection of the log: per frame, one choice from a small fixed menu, plus the model's own summary
  frames. Each choice can be undone by rendering from the log again, so an edit costs tokens and cache, never the record.
- Two older passages meet this section. The `collapse` stub above carries a `Reason:` the model wrote, which is free
  text inside a tool frame; and the checkpoint's "and nothing else" above predates the fold, which leaves links and no
  content beside what a checkpoint names. Both are open below.

## Images, and text drawn as an image

Added 2026-12-25, from Shane the same day: "There's an even weirder compaction target in transcripts and that is
images". And: "I assume the model should be able to do that", shrink one, "with a pointer back to the original in the
original transcript. Or drop it with a pointer back to the OG transcript". Unbuilt and unmeasured.

An image is a typed cell like any other, most often the `out` of a tool frame (a screenshot, a `look`). The rules above
already say what may happen to it: re-rendered in a way its type allows, or dropped, never replaced with free text, and
always with a link to the original in the log. "The original" of an image is the stored picture:
SESSION_HISTORY_STORE.md, 3a, lets the store re-encode an image, so the log holds the picture and not necessarily its
first bytes. For an image the type's renderings are:

| Rendering | What the model chooses | Where the pixels come from |
| --- | --- | --- |
| Smaller | a target size | the log's original, resampled by the harness |
| Cropped | a box | the log's original |
| Dropped | nothing | nowhere: the stub and its link stay |

In each row the model gives parameters and nothing else. The content is a deterministic function of the log, so a
shrunk image is the second of the four things in the reading above, and getting the full one back is the restore rule:
a copy from the log. A caption the model writes ("the screenshot showed the login form") is not a rendering of the
image. It is the model's own words, so it is a frame of the model's type beside the link, as a summary of a person's
message is.

Why it may pay, as a reading and not a finding of ours:

- Where a model's image cost grows with the pixel count, a smaller rendering is a direct cut. Not every model
  charges that way: one with a fixed cost per image (Gemma 3 takes 256 tokens for any image) saves nothing from a
  shrink, only from a drop. What we EXPECT to survive is not uniform: a page's layout and "what was on screen" far
  down, small text lost early. That is a guess until it is measured, per model and per kind of image.
- Shane recalled work on "compressing images down to being very small somehow working well in VLMs in some cases".
  That is DeepSeek-OCR (2025, "contexts optical compression"), as Shane confirmed: text drawn as an image is read
  back at about a tenth of the tokens with a few percent lost, and worse as the ratio grows. We have not reproduced
  it.
- Read the other way, that makes a rendering for TEXT cells: an old tool output redrawn as a small image. It is still a
  deterministic rendering by type, and it forgets by degrees, where a drop forgets at once. It pays only on a model
  whose image tokens cost less than the text they carry, and a model has to be able to read it back.

Which rendering a cell gets is the decision Shane put in the loop for everything else here: whether having it in the
context "right now" is useful to the model.

## Cheap to try here

Shane, 2026-12-25: "once you just have an arbitrary scripting environment like this you may as well test some of these
things". Nothing in the sections above needs a new system to try. The log and the typed objects behind pointers exist
already. A rendering of each type for a model does not: TYPED_OUTPUT.md has the print boundary doing it for one type.
For a trial that is enough, since a rendering can be a short script over the objects, and a trial is a row in the bench
matrix: the same recorded runs, one rendering changed, scored on the task, the tokens and how often the dropped thing
is looked up again. The image sizes are the cheapest first trial, since nothing in them is written by a model. No
trial is planned or run yet.

## Open questions

- Rewrite in place, or append a notice and drop text only when the prefix is rebuilt anyway?
- A separate `expand`, or `dereference` only? Does an expand restore the result into the history, or add a new result?
- Can a collapse be undone, and does undoing it cost another prefill?
- Should the harness suggest candidates ("these five outputs are 70% of your context") rather than leave it to the model?
- For the ceiling in step 1: which uses count? A quoted value is easy to find; an output that only informed a decision
  leaves no trace in the transcript.
- How does a collapsed step look in the sidebar, and in `run.md`, so the reader sees both what the model saw and what
  was there?
- Does a collapse belong to the session (surviving resume) or to the turn?
- For the typed stack: what are the entry types and the frame boundaries, and who marks a checkpoint (the model, a tool
  returning, the person's message)?
- May the model edit its own reasoning and the system text, which have no pointer today? A person's message is settled
  in "What the types allow": never edited, summarised only as a frame of another type. Safety does not decide the rest
  (see the direction section); usefulness and the cache do.
- What does the harness check of a model-made context before it is sent, beyond the budget?
- What is the reward for the RL reading: task success under a token budget, lookups of dropped entries, cache cost?
- A frame brought back from the log: to its old position (the prefix cache after it is lost) or to the top of the stack
  (cheap, but out of order)?
- A collapse's `Reason:` is the model's own words. Does it stay on the stub, move to a model-typed frame beside it, or go?
- Is a summary made only from the log's originals, never from another summary, so that it does not degrade by
  generations? Does a checkpoint count as a summary for that rule?
- With folds, is "and nothing else" in the checkpoint section still the rule, read as "no other content"?
- A person's own image: may it be shrunk or cropped like a tool's? The rendering is lossy, but nobody writes in the
  person's place, and the original stays one link away.
- Text drawn as a small image: on which models do image tokens cost less than the text they carry, and how much is read
  back at each ratio?
- Which size keeps what, per model and per kind of image (a page screenshot, a chart, a photo)? A measurement, so a
  notebook, before any default is chosen.
