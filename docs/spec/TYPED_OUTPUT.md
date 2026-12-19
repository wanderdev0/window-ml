# Idea: typed tool output, a seen-ledger, and a register that can be rendered again

**Status: brainstorm, not started.** Written down on 2026-12-19 from a conversation with Shane about giving
`agent_api_docs` a function form. Nothing here is decided and nothing is measured. Related:
[`CURRENT_CONTEXT.md`, "The spam problem is solved at the PRINT boundary"](CURRENT_CONTEXT.md) is the one place this
is built today; [`SESSION_HISTORY_STORE.md`, "3a. The log and the register"](SESSION_HISTORY_STORE.md) is the rule
it has to keep; [`COMPACTION.md`](COMPACTION.md) and [`AGENT_COMPACTION.md`](AGENT_COMPACTION.md) are what it changes.

## The problem it came from

`agent_api_docs` does not re-print a section the model read earlier in the same dig: `DocsMemory.shown`
(`contract-agent.ts`) holds the keys of the sections it printed, and a section still in it prints as a one-line stub.
`countDocsStreak` (`tool-exec.ts`) clears it after more than one other tool call. The rule rests on one assumption:
**what the tool returned is what the model read.** At top level that roughly holds.

As a function called from `exec` or `python_exec` it does not. The code may slice the value, filter it, print part
of it or throw it away. Marking a section shown when the function returns would make the next call print a stub of
something the model never saw. A `pipe` already breaks the assumption, and it is handled the safe way: "A piped call
skips the burst memory both ways" (`api-docs-tool.ts`). A function call is the general case of a pipe.

The two errors are not equal. **A section wrongly marked seen loses information.** **A section wrongly marked unseen
costs repeated tokens.** Every rule below errs towards unseen.

## What already exists

The read-only dialect's print boundary (`Evaluator.printable`, `print.ts`) is most of the mechanism, for one type:

- It works by IDENTITY. The evaluator knows which objects are `ml.current.messages` rows (`this.rows`); a large one
  reaching `console.log` or the returned value prints as a summary naming the expression that prints it whole
  (`abridged:`). The value is untouched.
- Every substitution is recorded as data (`PrintSwap`), with the exact text it printed (`view`), "so a caller that
  CUTS the text can tell whether the reader saw this substitution at all". The crop check exists.
- Leaving the typed world ends it: `.content`, `String(x)`, `.slice` give a string, which prints as itself.

Missing: more than one type, memory across steps, the approved `exec` routes, `python_exec`, and the register.

## The model

1. **A model value.** A run holds an identity table `R : object → (type, key)` that page code cannot write. The key
   names the content stably (`"member:fetch"` for a docs section; a message index with its content hash). Values are
   plain objects and arrays registered by identity, never a String subclass: CURRENT_CONTEXT.md rejected the
   String-like wrapper, and the reasons hold here (`kindOf` defaults to deny; `JSON.stringify` unwraps it).
2. **A serialiser that depends on context.** `S(v, M) → (text, spans)`, with `M` the run's ledger and `spans` a list
   of `(start, end, key)`. It is Jupyter's mime bundle with one change: the rendering is a function of the object AND
   of `M`. A value renders in full, or as a stub.
3. **One stub form, and it does not point at a position.** This is Shane's standing requirement for compaction (a
   dropped `agent_api_docs` result leaves a stub naming the section, the section is fetchable again with the same
   text, and section names stay stable), taken as the ONLY stub form for every type: a stub names its key and the
   expression that returns the same text. It never says "shown in message `i`", and it never claims the text is in
   context. `abridged:` is already this form. A segment renders as a stub in exactly two cases: the view dropped it,
   or its key is already in `M` (its whole span is earlier in the same register). Otherwise it renders in full.
4. **Delivery is decided after both crops.** A key is delivered only if its WHOLE span survives the output cap at the
   call (`resolveOutputCap`, `exec` and `python_exec`). Later, a view may cut inside a message: the key then counts
   as seen in that view only if its whole span is in the view's text.
5. **The ledger is written when the result is committed, not when code runs.** An entry is `key → (message, span)`,
   written when the tool result enters `history`. "Seen" means that entry's whole span is in the register being sent.
6. **Escape.** Any step to a primitive (`toString`, a template literal, the model's own `JSON.stringify`, `.body`)
   drops identity. The text prints as itself, never stubs, never writes the ledger.
7. **Granularity is the unit that keeps identity.** If the docs function returns an array of section objects,
   `docs.find(s => s.key === "member:fetch")` is still tracked and printing it alone is tracked. Indexing and
   filtering keep identity; string operations do not.
8. **A segment's way back is a span of the log.** The text the model was sent is in `history` already (the raw-view
   rule), so the way back to a segment is that span, read again. "The same text" then holds by construction, across
   an upgrade too. Reading it is a new read of stored text and is judged as that read is today (the ranged reads of
   SESSION_HISTORY_STORE.md §4): it opens no new exit.

**Recency is a separate policy.** The streak rule ("clear after more than one other call") is a guess about whether
the model still USES text it can see. Under this model presence is exact, and the policy becomes a function of
position over a ledger that is true. What the policy should be is a bench question for Shane, not a mechanism one.

## Invariants (each one a test)

- **Soundness, per span.** If the ledger says `k` was seen, `k`'s whole span is in the register being sent.
- **A crop never counts, either crop.** A span the output cap cuts at the call, or a view cuts later, is not seen.
- **An escape never counts.** A value that became a primitive in the model's code writes nothing to the ledger.
- **Every render passes the gates of the first.** The first render and every re-render go through the same scrub and
  the same cap: `forModel` (`sw-scrub.ts`) over the source text before any transform, as today's pipe ruling has it.
  A value registered as a secret after the first render is masked in every later render.
- **Every stub can be resolved, with one stated exception.** A stub carries an expression that returns the same text,
  except a stub whose source the run may no longer read (below), which has its own rule.
- **The same text after an upgrade (required row).** A section seen under one build, fetched again from its stub
  under a later build whose text for that key differs, returns the text the model was first sent.

## What it does to compaction

Today a stub is rendered once, into a string, and frozen into `history`. That is what breaks compaction: a view that
rewrites earlier messages works on strings whose structure is gone.

With typed output, the register is RENDERED, not copied:

- `history` keeps, for each tool result, what the model was sent (the raw-view rule is unchanged) AND its segments:
  the spans and their keys. No value is copied: the way back is the span itself (point 8), or a pointer.
- A view is a selection over messages and segments. Building the request renders it left to right: `M` starts empty,
  each segment renders as `S(v, M)` and, once its whole span is delivered, adds its key. A segment the view drops
  renders as its stub (point 3), so it meets Shane's requirement directly, and adds nothing to `M`. A LATER segment
  with the same key then finds `M` without it and renders in full: render-in-full is kept, only the positional
  wording is gone. So Soundness holds as written in every view: a key in `M` always has its whole span in the
  register. What a dropped segment costs the model is stated, not hidden: its text is not in context, and getting
  it back costs a call to the stub's expression.
- Compaction then works on the typed structure: replace a segment by its stub, drop a section the model has finished
  with, keep a table's schema and drop its rows. Each is an operation over segments whose rendering is recomputed,
  never an edit of a frozen string.

This keeps SESSION_HISTORY_STORE.md §3a: the log is still append-only, and the re-rendered text is a VIEW.

**What the export stores, so every request is reproducible.** The render is a pure function of (view, segments, the
log, the stub wording of the build, the type registry, the secret set, what the run may read). Four of those change
under it: a build changes the stub wording; a registry change changes which values are typed; a secret registered
later changes a mask; privacy mode or an expired pointer changes what may be read. So the export does not rely on
purity. Per request it stores a render record: the view's id, and for each segment whether it rendered in full or as
a stub, and the stub's exact text. Full spans come from the log, so the request's text is the record read against the
log, in order. That costs a few small entries per segment per request, never a request stored whole. The raw-view rule
gains one sentence: a step's export shows, per request, the text the model was sent for it, which can differ from
what the same step read when it ran.

## Costs to be honest about

- **A compaction's saving is computed after rendering.** A stub replacing a segment costs its own tokens; the saving is
  the rendered register's size before and after, never the size of what was removed.
- **A source the run may no longer read.** A segment from a tab now covered by privacy mode, or a pointer the run may
  no longer read, cannot be fetched again. Its stub must not offer a fetch that would be refused or would read through
  privacy mode: it renders as a stub that says the text is no longer available, or not at all. Which one is its own
  rule, decided before build.
- **The prefix cache.** A compaction invalidates the cached prefix from its first change, as today. Removing a source
  can also turn a later stub of the same key into full text, so the rendered register can change after the removal
  too; the invalidation point is still the first change, and the saving is measured after rendering (above).
- **Main-world `exec`.** The page shares that realm. The identity table must live where the page cannot reach it.
  The worst a page could do with what is left is make the model read stubs instead of the text: a denial, not a leak.
  It owes a red-team session pass, not only a row.
- **Model-read text.** Every stub string is read by the model: each claim in it needs a row, no padding, and its
  wording goes to the coordinator with a bench check before any build.
- **Python** has no identity table yet. The facade's proxies would carry keys, and `print` and the last expression
  would go through the same serialiser before the cap. `str(x)` is the escape, as `String(x)` is in JavaScript.

## Open

- Recency: is a stub's distance a policy at all, or does a stub stay within one dig, as today? (Bench; Shane.)
- A stub whose source the run may no longer read: a stub saying so, or nothing?
- Does the model see segment boundaries (a `@tool:` pointer per segment), or only the rendered text?
- First slice. It waits on the plan order already ruled: `agent_api_docs` stays top-level and gets its function form
  later, in the function-surface plan. The first slice of THIS document is the ledger for that function form, in the
  read-only dialect only, with the top-level call and the function sharing one ledger, and it starts only after the
  function form is built. Everything after it waits on a measurement of what stubs save.
