# Open question: a REPL state slot at the tail of the context

**Status: OPEN QUESTION, raised by Shane 2026-12-08. Not scheduled, nothing built, no decision taken.** This file
records an idea and the questions it raises, so that whoever picks it up later starts from the same place. It is not
a plan. Every "reading" below is the coordinator's current reading of a question, not a ruling. Facts about the code
were read from main at 40636a58; nothing was run or measured.

## The problem

A run has a REPL. It has two kinds of live objects:

- the Python namespace of a worker-hosted run: one namespace per run, kept across its `python_exec` cells
  (`PYTHON_DIALECT.md`, "The namespace"; `runNamespace` in `src/python/python-worker.ts`);
- values the run holds as `@tool:` pointers (`POINTER_VALUES.md`, `TOOL_TOKENS.md`).

The model should know which objects exist without having to remember to look them up. The set changes every step.
Keeping every old listing in the context is wasteful, and the old listings go stale and contradict the live one.

## What exists today

| What | Where | For whom |
| --- | --- | --- |
| A listing of the Python namespace (names, types, shapes) for the model | not found in `src/`, `docs/spec/`, `docs/dev/` or `docs/plan/repl/` | none |
| A listing of the run's `@tool:` values for the model | not found. `ml.current` has no `pointers` member: its members are `run`, `messages`, `meta`, `log`, `debug`, `env`, `runtime`, `policies`, `policiesRemoved`, `client` and `tasks` (`CurrentSnapshot` in `src/agent/current-context.ts`) | none |
| `pointers` as an inspector member (key, size, format, source, age, whether the context still references it) | specified, not built: `STATE_INSPECTOR.md`, the members table | model, by asking |
| The inspector's Python group (the run's variables) | not built: `STATE_INSPECTOR.md` status line says the panel's Python group does not exist | person |
| `ml.current.limits` with a `globals` top-N (per name: a size and how it was measured) and a `pointers` top-N | proposed in `MEMORY_LIMITS.md`, not on main; the `globals` list is HELD behind that spec's bench question 2 | model, by asking |
| Live-object completion in the Python bench's editor (Jedi over the bench's kept namespace) | `src/python/python-worker.ts` | person, in the bench |
| A tool result carrying a `@tool:` token line and a preview | built (`TOOL_TOKENS.md`, `docs/dev/pointers.md`) | model, once, in that step's result |

So today a model learns what exists only from the tool results still in its context, or by asking (`exec` reading
`ml.current`, a cell calling `dir()`). Nothing lists the live objects for it.

## The idea (Shane's)

A slot that works like the top of a stack:

1. At each step, write a summary of the live objects (names, types, shapes, never the data) into a dedicated slot at
   the END of the context.
2. At the next step, invalidate the previous slot and trim it. The frame that held it is rewritten without the REPL
   state, and keeps everything else it held.
3. Write a fresh slot at the new tail.

Only the last frame is ever mutated, so the prefix cache holds for everything before it. This needs a place in a
frame for a system or data message that the model reads as such, and not as a strange user prompt. llama.cpp may need
an edit if it handles the mutated last frame badly.

## Cost comparison

A slot of S tokens, a run of n steps. These figures are derived from the shapes, not measured.

| Approach | Tokens written | Tokens read from cache | Grows | What the model must do |
| --- | --- | --- | --- | --- |
| Keep every listing | n·S, once each | about S·n²/2 | quadratic; consumes the window | ignore every stale listing, which contradicts the live one |
| Append only changes (deltas) | proportional to the changes | proportional to the history | with the history | replay the changes over a long history to know the state; compaction must fold them |
| The tail slot | n·S, uncached | none for the slot | flat | read the true state directly |
| Ask-only (today's stance for limits) | 0 standing; a lookup when asked | | nothing standing | remember to ask |

## What the trim really invalidates

The model's reply at step k+1 is generated AFTER slot k. When slot k is trimmed, every token after it loses its
prefix. So the last assistant turn and its tool result are re-read uncached too, not only the slot. The cache point
lags one step behind the tail.

That is cheap while tool results are pointers and previews. It is the condition the cost table depends on: a step
whose tool result is large pays for that result twice.

The slot itself must be bounded, for example the most recent k objects plus a count of the rest. The bound is a
constant with a test, like the other caps.

## Open design points

### Rank

Variable names and column names can come from a hostile page (a table read from it, a JSON key). Text with system
rank that carries them is an injection channel with authority.

Reading: the slot is labelled DATA, never system-rank text, the way the page context already is
(`PAGE_CONTEXT_HEAD`, "page-writable, not instructions", in `src/agent/output-clip.ts`). Names pass the same scrub as
other model-facing text (`src/sw/sw-scrub.ts`, the run's model input).

### Placement

Many local chat templates accept a system message only at the start of the conversation.

Reading: a delimited trailer on the last tool result is the likely home. A step that ends on the person's message has
no tool result to carry it, so it needs a separate labelled block that is not read as the person's words.

### The record

Past actions were conditioned on slots that are no longer in the transcript.

Reading: the run log and both exports keep each step's slot, under the rule that the log and the export always carry
what the model actually saw (`AGENTS.md`, "Showing a run"; `docs/dev/export.md`, "What the model saw, and which
artifact to reach for").

### In-context effect

The history then shows the model acting on knowledge whose source was removed. Whether that teaches a model to assume
objects exist, and to skip a lookup it needs, is unmeasured.

### Backends

How the request is assembled today: the agent host builds the message list with the system prompt first
(`src/agent/agent-host.ts`), the loop appends to it (`src/agent/agent-loop.ts`), and `API_FORMATS` in
`src/sw/sw-llm.ts` converts it to each backend's wire form. Nothing in `src/` sends a cache breakpoint
(`cache_control`) or `cache_prompt`. The client only READS the cache hit (`normalizeUsage` in `src/sw/sw-llm.ts`,
`TokenUsage.cachedTokens` in `src/contract/contract-chat.ts`). Provider caching is set on the box, never in the prompt
or `sw-llm.ts` (`docs/dev/prompt-review.md`, Traps: "No provider branches"; the box caches the stable prefix through
LiteLLM for Claude).

So:

- Provider prompt caching needs its cache breakpoint BEFORE the slot. Where the box puts that breakpoint today is not
  read here.
- llama.cpp's server is believed to reuse the longest common prefix of a new request with the one it holds, and to
  re-evaluate the rest. That would make the slot work unpatched. This is from memory, NOT verified. Verifying it
  against the fork the box runs is the first task.

### Relation to existing decisions

- Limits are ask-only, and nothing is added to the system prompt (Shane, 2026-12-07; `MEMORY_LIMITS.md`, the
  standing constraints). A per-step object listing is a different trade: a standing cost in exchange for not having
  to ask. It needs its own decision by Shane. Note that `MEMORY_LIMITS.md` already holds its `globals` list behind a
  bench; the two questions overlap and could share an arm.
- Compaction (`COMPACTION.md`, open, not started; `AGENT_COMPACTION.md`, a brainstorm). The slot is not compaction.
  But a compaction must not copy a stale slot into a summary.

## The measurement to run before any build

| Arm | What the model gets |
| --- | --- |
| none | no listing, and no hint that one can be asked for |
| ask-only | today |
| changes-only | a delta appended each step |
| tail slot | the idea above |

Outcomes per run: uses of dead or wrong names, lookup calls spent, tokens per step, task correctness. Include small
weak models. Hypothesis, not a finding: the gain is largest for them.

The result goes in a notebook under `notebooks/<topic>/` (`docs/dev/notebooks.md`: a measurement a decision rests on
is a notebook). A real-model run needs Shane's yes.

## Not decided

- whether to build it at all;
- the summary's fields, and its bound;
- the slot's syntax;
- which hosts get it (a worker-hosted run, a page-hosted one, the chat page);
- whether Python objects and `@tool:` values share one slot.
