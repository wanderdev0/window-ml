# Special objects: what the model can name, and what makes one

**Status: proposed, nothing built (2026-12-26).** This file is the one categorisation of everything a model can name in
window.ml (`@tool`, `@pt`, `@box`, `@focus`, `@view`, `@file`, task ids) against ordinary values in code (kept names,
`ml.vars`). Sections 1 to 6 state the target. Section 7 lists what in today's code does not fit it. Where another spec
says otherwise, this one holds.

The code facts were read from main at bb134346f; nothing was run. The counts are from 8,299 recorded real-model sessions
(2026-09-03 to 12-25, 34,725 tool steps).

## 1. The rule

There are two kinds of thing, and they never mix.

- A **value** lives in code. A name of the language holds it, functions take it and return it. The model never types it;
  code does. `ml.sh.run(...)`, `ml.fetch(...)` and `ml.dereference(...)` return values. A call inside a cell is a
  function call, and it creates nothing the model can cite.
- A **reference** is a short text the MODEL types (`@tool:a1b2c3f`). It names something outside the code: a block of the
  transcript, a place on the page, a file a person attached. A reference is created when the thing it names comes into
  being, never by an operation inside a script.

A value becomes citable in exactly one way: the cell returns it, and the cell's frame is citable.

## 2. The categories

| Category | Forms | Names what | Created when | Changes later? |
| --- | --- | --- | --- | --- |
| Frame | `@tool:<id>`, `@tool:"label"`, `@tool:<tool name>` | one tool-call block: its input and its output | the block is written to the transcript | never (a label or a tool name moves to the newest block; an id does not) |
| Rendering of a frame | `@tool:<id> \| fmt` | a projection of one frame | on use; it gets no id | never; the frame under it is fixed |
| Handle | `@pt:<id>`, `@box:<id>`, `@focus`, `@view:<id>` | something a later call or an embed takes in ONE slot | a tool call returns it (`@focus` is a fixed word, section 4) | a place goes stale with scroll and layout and is lost on navigation; a view's id is fixed, its name moves to the newest compile |
| Attached file | `@file:<id>`, `@file:"name"` | bytes a person gave the session | the person attaches them | never |
| Live work | a task id (`t3f9a1c`) | a call that is still running, or that finished late | a call outruns its lease | yes: its status. Its result is fixed once set |
| Kept value | a name (`rows`) | whatever code bound | the cell's top level binds it | yes, freely |
| Crossing value | `ml.vars.<name>` | plain data shared by the two executors | code assigns it | yes, freely |

The last two are not references. They are in the table because they are what people reach for a reference to do.

`ml.vars.<name>` here means the value stored under that name. Its calls (`get`, `set`) are in
[`ONE_EXECUTOR.md`](ONE_EXECUTOR.md), section 4.

## 3. Frames

- `@tool` does not mean "a tool" in the MCP sense. It names a frame of the context window: a tool-call block, with the
  script or arguments that produced it (`:in`) and what came back (`:out`).
- A frame is the notebook's saved cell output. Changing a variable later does not change an earlier cell's output. Only
  running the cell again makes a new one, and that is a new frame with a new id.
- The frame holds its own COPY of what the cell returned, taken when the cell ends. The name the cell bound stays live
  and editable. The two never alias. IPython differs here: its `Out[n]` is the live object, while a frame read back in
  code, `ml.dereference("@tool:<id>")`, is the copy. The difference is forced: the transcript and the exports must hold
  what the model saw.
- **The target: the copy is the whole returned value, for every type.** It is written at the cell's edge and never
  deferred, because an in-place change to a list, an array or a JavaScript object gives no signal to copy on. Today, of
  what a cell returns, only a DataFrame of more than 200 rows is written whole to the value store; section 7 has the
  other types. (A fetched body past its preview is stored whole too; that is a tool call's own result, not a cell's
  return.)
- The copy lives on disk, not in the heap: in the value store (IndexedDB; Arrow for a table), read on demand
  ([`pointers.md`](../dev/pointers.md), "The value store"; [`python-sandbox.md`](../dev/python-sandbox.md), "A returned
  DataFrame larger than its 200-row preview becomes a stored table"). `del df` drops the cell's own object; the frame is
  unaffected.
- The store has a byte budget (1,024 MB by default). It evicts values unread for 24 hours, then the least recently read
  ones when a write needs room, and what a session alone held when that session ends. An evicted frame keeps what the
  model saw. A read of its whole value fails, saying why and to run the step again. That is the notebook again: the
  saved output stays, the data needs a rerun.
- One id per frame. A frame has many renderings (a slice, a table as CSV, a table drawn through a view). A rendering is
  addressed through the frame and gets no id of its own.
- A part of a frame is addressed by id plus path, not by a second id.

## 4. Handles

A handle is returned by a call and is good in one slot. It is not a frame: it cannot be cited as an output or
dereferenced.

- `@pt:<id>` and `@box:<id>` are a point and a rectangle of the viewport. They go where a call takes a place: `click`
  and `type` take a point, `look` and `locate` take either. The coordinates are fixed when the handle is made, so scroll
  and layout make it stale, and a navigation loses it.
- `@focus` is the one form no call returns. It is a fixed word for the element that has focus now, and `type` takes it.
- `@view:<id>` is a template for the answer's Markdown. `![label](@tool:<id> | view:<view id>)` draws that frame with
  that template, and `![label](@view:<id>)` draws it over the output it was compiled for. A view is not a frame and not
  a rendering; the drawing it makes is the rendering.

The precedent for the rule is already in the code: `python_exec` creates a `@pt` or a `@box` when the cell RETURNS an
`ml.Point` or an `ml.Box`, not when code constructs one (`src/python/ml-points.ts`, `mintPoints`).

## 5. Values in code

- `const res = await ml.sh.run([...])` binds a value. For a long stream the value is a lazy handle in the programming
  sense: it reads ranges from the process host when code slices or searches it. The model reads a 29 MB output by
  scanning the name across cells.
- To cite shell output in an answer, a cell returns it, or the part wanted. Then it is that cell's frame.
- A lazy stream can die: the host keeps 32 streams a run, and a JavaScript name is lost with its world. A dead one
  raises an error that names it. It never reads as empty.
- A late result belongs to the task. `ml.tasks.wait(id)` returns the same value the call would have returned. The `task`
  tool call that reports it is a frame like any other.

## 6. Keeping and crossing

- **Names keep.** Keeping a value for a later cell is what top-level names do: in Python today (a worker-hosted run's
  cells share one namespace), and in JavaScript once names last across cells ([`ONE_EXECUTOR.md`](ONE_EXECUTOR.md),
  section 9). In JavaScript this holds in the home context only. A cell in the page's own world keeps none, and says so.
- **`ml.vars` crosses.** It carries plain data between the two executors. ONE_EXECUTOR.md also gave it the keeping job
  ("from one script to a later one"); this document narrows that.
- There is no `@var` form. A name is typed in code, where it is already a name.

## 7. What does not fit today, and the proposed change

"Shown" counts ids the model was shown; "used" counts how many of those it used.

| # | Today | Count | Proposed |
| --- | --- | --- | --- |
| 1 | `ml.sh.run` mints a `@tool` id for each of stdout and stderr, inside the script (`keep`, `src/sw/sw-shell-call.ts`) | 358 shown, 14 used (4%) | it returns a value with a lazy stream; no id |
| 2 | `ml.sh.read(token, …)` reads the rest of a long stream by that id | part of row 1 | a read on the held value |
| 3 | `ml.tasks.wait` mints a `@tool` id when the task has a stored whole and no pointer yet (`src/sw/sw-ml-tasks.ts`) | part of row 1 | it returns the value; cite it by returning it |
| 4 | The result text of a detached `ml.sh` call prints a `@tool` pointer for each stream (`taskOutcomeOf`, `src/sw/sw-shell-call.ts`) | 11 of the 14 uses | it names the task id only |
| 5 | A piped `dereference` call mints its id on a path of its own, labelled `source \| pipe` (`mintView`, `src/agent/agent-loop.ts`). It is the only id that step carries; an unpiped call gets none | 91 shown, 2 used (2%) | the call's own frame id is the reduction, like any other call's; no second id and no special path |
| 6 | `ml.view.compile` in a script mints a `@view` id (`src/sw/sw-view-compile.ts`) | not counted | it returns a value; the handle is created when the cell RETURNS it, as for `ml.Point` |
| 7 | Ids minted in a script cannot be embedded in an answer, though the prompt says any `@tool:<id>` can. By reading, not run: an answer resolves an id against the run's steps (`resolveTokenStep`, `src/pointers/answer-tokens.ts`), and these ids are on no step | 10 of the 14 uses were such citations | gone with rows 1 to 4 |
| 8 | The JSDoc of `ml.dereference` says a call with `pipe` "mints its own pointer" (`src/contract.ts`). No code does; only the tool mints | | remove the clause |
| 9 | A piped `ml.dereference` in Python or QuickJS whose result is too large for the wire returns a pointer to the UNREDUCED source, with the reduction's size (`dereferenceOverWire`, `src/sw/sw-ml-wire.ts`) | | return the reduced value, or a handle to it |
| 10 | [`TOOL_TOKENS.md`](TOOL_TOKENS.md) and [`PROVENANCE_TEMPLATES.md`](PROVENANCE_TEMPLATES.md) propose minting at every primitive `ml.*` call | | superseded by section 1; both say so at that place |
| 11 | Mints inside a script do not check the `toolTokens` setting (by reading, not run), and each takes one of the 200 entries of the run's store, an empty stream's included | | gone with rows 1 to 4 |
| 12 | `@tool:ml.sh`, the tool-name form for row 1's ids, does not parse in an answer: a tool name there has no dot | | gone with row 1 |
| 13 | `@pt` and `@box` ids are random, with no check character, and the page's own registry of them has no cap (`src/util.ts`) | | keep the forms; add the check character and a cap; low priority |
| 14 | Small drifts: 4- and 6-digit ids in doc examples (a real id has 7); a comment that promises a fallback for an unquoted label, which the code does not have (`src/pointers/token-pipe.ts`); `ml.sh` arguments refuse four reference prefixes but not `@view:` (`src/shell/sh-call.ts`) | | one docs change and one small code change |
| 15 | A returned list, dict, string or array (Python), or array, object or table (`exec`), is kept as cut text only | not counted | the frame stores the whole returned value in the value store for every type, by the DataFrame's rule |
| 16 | What the pointer keeps past the model's copy depends on the tool and on printing. The fuller copy uses the returned value only for `exec` (`fullerOutCopy`, `src/contract/contract-render.ts`), so Python's is smaller. Once a cell of either tool printed anything, the value's longer copy is not used, so a read can return the print WITHOUT the value | not counted | as row 15 |
| 17 | The `dereference` TOOL does not read a stored table whole (`derefLocally`, `src/agent/agent-loop.ts`). Unpiped it gives the text the pointer holds; piped it works on JSON of the preview rows. Only `ml.table("@tool:…")` and column reads in JavaScript reach every row | not counted | as row 15, and a read reaches the whole value |

For comparison, the ids that fit the rule, a call's own result: 1,112 shown, 450 used (40%).

### What a frame keeps today, by type

"The pointer's row" is the entry the run's token store holds for the id, in the worker's memory; it is gone if the worker
restarts. All of this is by reading, not run.

| The cell returns | What is kept |
| --- | --- |
| Python: a DataFrame of more than 200 rows | whole, as an Arrow file in the value store, without its index; and a 200-row preview with `rowCount` in the pointer's row. If Arrow cannot hold it or the budget refuses it, the preview only (`src/python/python-runtime.ts`, `storeReturnedTable` in `src/offscreen.ts`) |
| Python: a DataFrame of 200 rows or fewer | every row, as `{ columns, rows }` in the pointer's row |
| Python: a Series | no table and no pointer that reads it, unless its length is 1. `_ml_default` calls `.item()`, which pandas refuses for a Series of any other length, so the cell takes the fallback return, which sends no table (`src/python/python-worker.ts`). That return still sends the Arrow file, so a Series of more than 200 rows is stored, but its key is dropped and nothing reads it. The `.item()` step was run in a local pandas; the rest is by reading. A defect, though the comments say "DataFrame/Series" |
| Python: a list, dict, string or numpy array | cut text only: the first 2,000 characters by default, up to 20,000 with `maxChars` (`OUTPUT_CAP`, `src/contract/contract-pointers.ts`). A read by pointer gets nothing past the cut |
| `exec`: an array, object or string | text (JSON for an array or object). The model's copy is 500 characters by default, up to 8,000; the pointer's row holds up to 12,000 (`UI_OUT_CAP`) |
| `exec`: a `Table` | JSON text of the rows in hand, cut as above. Its pointer is not a table (`tableOfRender`, `src/table/table-data.ts`) |
| a picture | whole, as a data URL in the pointer's row |

[`POINTER_VALUES.md`](POINTER_VALUES.md) ("Other large values", among its open questions) already names output past
`UI_OUT_CAP` as not stored.

## 8. Open points

1. **Data that must survive a page reload.** ONE_EXECUTOR.md, section 9, option C saves names that can be copied to the
   `ml.vars` store. Is that crossing reused, or a third job? Recommended: the same store, stated as a second use, since
   the mechanism is identical.
2. **Citing several results of one script separately.** Today's ids minted in a script were the only way. After this: id
   plus path into the returned value, or one cell per result. The recorded sessions hold at most 14 such uses in 34,725
   steps.
3. **Ids used only inside code are not in the counts.** 62 recorded cells read `.token`. Those cells break under row 1,
   so the value that replaces it must offer the same reads.
4. **A late result that arrives as a message.** When a finished task's result is delivered to the model without a `task`
   call, and its whole is longer than the text shown, the loop mints a `@tool` id for it (`taskPointer`,
   `src/agent/agent-loop.ts`). That block is not a tool call. Not checked: whether an answer can embed that id.

## 9. Order

- Rows 1 to 4, 7, 11 and 12 need kept names in JavaScript first (ONE_EXECUTOR.md, section 9). Scripts that call `ml.sh`
  already run in the isolated world, so these rows can follow the names directly and need not wait for the default world
  to change.
- Rows 5, 8, 9, 10 and 14 need nothing first.
- Rows 6, 13 and 15 to 17 are not placed yet.
- Most rows change text the model reads (the contract JSDoc of `ml.sh`, the prompt's TOOL OUTPUT TOKENS paragraph, the
  description of `dereference`). Each of those is agreed as text before any code, and the rows about ids minted in a
  script get a red-team list.
