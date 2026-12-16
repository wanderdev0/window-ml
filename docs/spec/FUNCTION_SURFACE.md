# Function surface: builtin tools offered as functions called from code

Status: slice 1 IN PROGRESS (work `fn-surface`). The bench section is DECIDED (Shane, 2026-12-16); the run comes after
the switch is built. Sections marked "to be filled" are written before the slice 1 PR.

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
| `findByText` | survey | `autoApproveReadonly` on, `exec` offered | read-only `exec` (`ml.queryAll`, `innerText`) | closed-shadow reach; the ready summary; no Python form |
| `interactives` | survey | same | read-only `exec` (`ml.queryAll`, `ml.a11y`) | same; the compose hint moves to `exec`'s description |
| `describeElement` | survey | same | read-only `exec` | same |
| `ancestors` | survey | same | read-only `exec` (`el.closest`, `parentElement`) | same |
| `countMatches` | survey | same | read-only `exec` (`ml.queryAll(sel).length`) | same |
| `sampleText` | survey | same | read-only `exec` | same |
| `pageInfo` | survey | same | read-only `exec` (`location`, `document.title`) | same |

When `autoApproveReadonly` is off the seven stay offered: code would ask where the tool does not.

`dereference` stays offered in slice 1. Its function form (`ml.dereference` in the read-only dialect) needs every
model-facing string that names the tool to follow the switch first (`derefHint(surface)`, slice 1b, its own PR).

### Safety (rule 1), per tool

All seven, and the page leg of a read-only `exec`, go through `sendTool` → `PAGE_TOOL_RUN` in the page.
- **Asks.** The read-only try of an `exec` runs only when `autoApproveReadonly` is on, which is the drop condition. A
  survey inside the dialect runs without asking, as the tool does.
- **Privacy.** On a covered tab a survey tool is refused outright. The `exec` read-only try throws `PrivacyRefused`,
  falls through to the approval gate (an ask) and, if approved, is refused by the same gate. Stricter.
- **Reach.** Equal origin rule for a worker-built run. Code cannot pierce a closed shadow root the tool can with
  `pierceClosedShadow`: a narrower reach, stated as a loss.
- **Secrets.** Not touched by the seven. For `dereference` (slice 1b): code reads a pointer faked before any pipe; the
  tool returns the text and the tool-result scrub marks it. Neither shows the value. Ruled (coordinator, 2026-12-16):
  a difference in form that passes rule 1. No change to either path.

### What the model reads (to be filled)

- Step 2 of the system prompt's general method, switch-on wording, chosen in `assembleRun` from the same filter.
- The compose hint on `exec`'s description, switch-on only. Switch-off text is byte-identical to main.
- Result strings that name a dropped tool follow `ctx.hasTool`.
- Net tokens: definition tokens saved minus text added.

### Python (to be filled)

What an unapproved `python_exec` cell is offered, and why the seven have no Python form yet.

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

10 per cell, flat. For strong models only, if they land near parity: extend to about 30 and apply a 10-point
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

Slice 1 (the seven), then slice 1b (`derefHint`), then the fixtures, the checkers, the examples arm's text and the
bench variant flag as their own PR. No real-model run before Shane's yes in this lane's session; a box run needs a
slot from the coordinator.

## Relation to async calls

`docs/spec/ASYNC_CALLS.md`, "Concurrent rounds" and the decided order for Python work that outlives its cell (#2416):
the cell queue, then call handles, then background Python tasks. Call handles are the members a function form uses to
be started and left; this lane builds none of them and uses them once they exist.
