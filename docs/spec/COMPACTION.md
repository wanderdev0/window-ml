# Open topic: compaction of long sessions

**Status: open, not started** (noted 2026-09-15). Decided so far: it manages the register only (2026-12-05, below), and the rules for stopping one
(2026-12-25, below).

## The problem

A session can outgrow the model's context: a long discussion on the chat page ([`CHAT_PAGE.md`](CHAT_PAGE.md)), a
saved agent session resumed days later, a long agent run. Today nothing handles it. The loop reports the context
window to the model (`agent-loop.ts`, the orientation lines) but never trims, so what happens at the limit is up to
the backend. What Ollama does with a prompt longer than `num_ctx` should be checked before anything is built on an
assumption about it.

## What this repo already has that changes the shape of it

- **Pointers.** A tool output is referred to by `@tool:<id>` and can be read back with `dereference`, so an old
  tool result can be replaced by its pointer and a one-line gloss without losing it: the model can still get it
  back. That makes compacting tool outputs close to lossless, which a summary of the conversation is not.
- **The raw-view rule** (AGENTS.md): the log and the exports always carry what the model actually saw. A compacted
  step has to show the compacted form the model got, with the original still reachable.
- **The server's prefix cache.** Rewriting early messages invalidates the cached prefix, so the next turn pays a
  full prefill. Compaction has a cost the request hints and the resource panel can measure.

The model can do part of this itself: [`AGENT_COMPACTION.md`](AGENT_COMPACTION.md) sketches a `collapse` operation over
pointers, with the same stub format and a different trigger.
[`TYPED_OUTPUT.md`](TYPED_OUTPUT.md) (a brainstorm) keeps tool output typed, so a view's text is rendered from the log's
segments and a seen-ledger rather than copied from frozen strings.

**Compaction manages the register only** (SESSION_HISTORY_STORE.md, "3a. The log and the register"): it writes a
view of what the model is sent and never changes the session's log, what the person reads.

## Stopping a compaction, and who has to think about it

Added 2026-12-25, from a morning in which a person stopped their tool to stop its compaction and lost the work that was
running with it. Shane, that day: "I stopped this to stop the compaction", "Idk why it cancelled your operations", and
for this project: "Let's make sure our wrapper doesn't behave stupidly like this". Nothing here is built ("It doesn't
have the mechanism yet at all"). These rules hold for whichever mechanism does the compacting, the harness default
here or one a model changed ([`AGENT_COMPACTION.md`](AGENT_COMPACTION.md)).

- **A compaction has its own Stop, and it stops only the compaction.** The run goes on from the context as it was. Its
  running calls, its waiting approvals, its queued messages and its background tasks are not touched. The run's Stop is
  a separate control and keeps its meaning.
- **A compaction takes effect only when it is complete.** Until then the model is sent the context it had. A stopped or
  failed compaction leaves no partial view behind.
- **A compaction a person stopped does not start again by itself at once.** The same morning: "I had to stop it again
  because it started compacting again". When it may start again (the next message, a new threshold, only when asked) is
  open below. If the context cannot take the next turn meanwhile, the run says so and waits; it does not compact
  against the stop.
- **Changing the limit never stops a run.** A new threshold applies from the next check.
- **The person is not the mechanism.** "Either way models should manage their own context and I do not want to manage
  any of this". A session never needs a person to choose the moment, to write the checkpoint or to press anything for a
  compaction to go well. Where it does today (AGENT_COMPACTION.md, "The checkpoint"), that is the gap, not the design.

## Open questions

- When: at a threshold of the context window, on resume, or only when asked?
- What goes first: old tool outputs (to pointers), then old turns (to a summary by the utility model)?
- Where it lives: the harness only, or the server too (which knows the real token counts and the cache)?
- How the lane and the log show it: a compaction is an event in the session, and should be visible as one.
- After a person stops a compaction, what lets it start again: the next message, a higher threshold, only a request?
- What does the person see while one runs, so that its Stop is found without stopping the run?
