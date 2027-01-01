# Async calls: how detached calls are built

How a call that outlives its turn is built today. What each mode SHOULD do, the open questions and the rulings live in
[`docs/spec/ASYNC_CALLS.md`](../spec/ASYNC_CALLS.md); this file holds only what the code does, and grows with each
slice. Built so far: mode 1 (the escalation lease) on `ml.sh` and on `python_exec`, and a pointer on a running task's
tail. Not built: mode 1 on `exec` and on a fetch, modes 2 and 3.

## Two tiers, two kinds of executor

A detach means a different thing for each kind of executor, and the code treats them differently:

- **Out of thread: a process on the host.** An `ml.sh` call is a process with its own pid, exit code and output. When
  it detaches, it really runs on while the loop does anything else, and several can run at once. This is the tier
  that is built.
- **In thread: the run's own kernel.** A `python_exec` cell runs on the run's one Pyodide worker, and an `exec` in the
  page's JavaScript. Neither can leave its thread. When this tier is built, a detached cell will mean only that the
  worker stops awaiting it, with the kernel staying busy and locked until the cell returns.

The two compose: an `ml.sh` task belongs to the RUN, not to the cell that started it. A cell can start a long build,
catch `Detached`, keep `e.task` and return; the kernel is free, and the build runs on. Parallel or long Python goes
through `ml.sh` (`python sim.py`): a background coroutine shares the kernel's one thread.

## What an approved Python cell leaves running

An asyncio Task that an APPROVED cell leaves pending runs on after the cell's result, as a task of the run. The result
ends "Still running: work this cell started is task <id>…". A read-only cell's Tasks still end with the cell
(`docs/dev/python-sandbox.md`, "Where the cancel runs"). The rules are [`ASYNC_CALLS.md`](../spec/ASYNC_CALLS.md) "(b)", item 3.

- **Whose work it is** is the cell's number, which the loop's queue carries in JavaScript (`spend-queue.ts`). Nothing
  Python says decides it.
- **cell-left.ts** (in the worker) decides at the return: entries, timers or open `ml` calls with the cell's number, and no
  stop, so the cell is kept, at most `PY_LEFT_MAX` a run. It is over when none of the three is left. A Task that waits for
  something only a later cell can give does not keep it.
- **A cancel** refuses the number's calls, cancels its Tasks for a counted number of loop rounds, then drops its queued
  entries, which ends code that swallows `CancelledError` with the variables kept. Code that never gives the thread back
  meets an interrupt aimed at the number, then the kill, which takes the run's variables and every other kept cell.
  The handler that reads the aim goes in when a worker first keeps a cell; until then CPython's own stands, for a
  read-only cell would have the handler's attribute reads judged as its own.
  An interrupt that only the loop's own code meets is set again: raised there it would lose the step that was due, and
  the cell would wait for ever.
- **left-rows.ts** (in the offscreen document) keeps a row for each kept cell: its output since the return, the cap's timer,
  the kill. It answers `PY_LEFT` when the cell is over, `PY_LEFT_TAIL`, and `PY_LEFT_CANCEL`. The end is the reply to the service
  worker's own question, so the service worker takes no new message for it.
- **sw-py-left.ts** makes the task right after the stop check, with no wait between. The cell's wire client stays open until
  the end and is marked with the task, so a call it makes later is judged, asked for and cancelled as that task's. The
  next cell runs beside it.
- **A cell that had itself detached** ends its own task with its result, which names a second task for what it left. Its
  open calls and waiting asks are the second task's from then on (`goesOnAs`), so none is refused in between. `task` on the first id answers that it is done; those calls are awaited and
  cancelled with the second id.
- **A cell sent while such work never gives the thread back** cannot start. Its lease counts from the send (and again, in
  full, from its start), so it detaches and its text names the tasks that run. A cancel of it is answered at once:
  the document and the worker settle "started" or "dropped" on one slot of the interrupt channel (`claimStart`,
  `dropUnstarted` in cell-left.ts), so a dropped cell never runs. The sandbox's 120 s start limit does not count behind
  such work; the waiting cell's own cap does.
- **When ending that work restarts Python** (its cap, or a cancel it does not obey), the waiting cell is not sent again: it
  was written for variables that are gone. Its error says it did not run and why, and the run's next cell starts
  on the fresh Python with the usual line on the lost names.
- **What ends it:** its own end, a cancel, the cap (`detachedTaskMaxMin`, from the cell's start), and the session's end. The
  turn's Stop and end do not.

`PY_RUN` carries when the service worker started. After a restart nobody holds the grant of what an earlier one's cells
left, so the first cell of the new one ends it, and a cell that was still running has its Tasks cancelled at its return.

Names a kept cell writes between cells are in no cell's names record, and files it edits after the return are in no
cell's list of edits.

## Mode 1 on `ml.sh`

A call that runs past its lease DETACHES into a task instead of holding the step: the script's `await
ml.sh.run(...)` throws `Detached` with `e.task` (a `MlError` with `.task` in a cell), the process runs on, and its
result reaches the model through the run inbox at the next step boundary, or through `task await`.

- **The lease is `expectMs ?? SH_LEASE_MS`** (`sh-call.ts`), measured from `start`, never while a card waits. One
  deadline: a model's own `expectMs` REPLACES the lease rather than adding to it. `SH_LEASE_MS` is 15 s, measured by
  the lease bench (`notebooks/bench/sh-lease.ipynb`, the bench lane's, and #1437's body): no lease moved correctness,
  5 s cost more task turns, 60 s caught no more stalls. A bench cell sets it with the build define `__SH_LEASE_MS__`
  (a positive integer, checked in `build.mjs`); what ships is the default.
- **`shRun` races `runCall` against a timer.** `runCall` is the whole call as before; the timer answers the script and
  registers the task (`detachTask`, `sw-tasks.ts`). `runCall` keeps `withShell` held until `done`, so the port is
  never idle-closed under a detached call and the kill policy stays the host's. The `Detached` text says which case it
  was (the script's estimate, or the default) and the host's time limit (`timeoutMs`, or the host's 120 s).
- **The cap holds an `ml.sh` call's `timeoutMs`.** `shRun` clamps a named `timeoutMs` to the `detachedTaskMaxMin`
  setting (`detachedCapMs`, `sw-tasks.ts`) when the call can detach (`lease` is not false); `SH_LIMITS.timeoutMs` (60 min)
  stays the ceiling parseShRun applies, and a call naming none keeps the host's 120 s. There is no host-sent end message,
  so a detached call's result has no path to a new worker: while it runs, its open native port keeps the worker alive, and
  a worker that crashes loses the port (the host kills the call by its `onOwnerLoss` default), which `hydrateTasks` reports
  as an `orphaned` row (`ref: { kind: "sh" }`).
- **One task table for every executor** (`sw-tasks.ts`, state `run.tasks`), with statuses `running`, `done`, `failed`,
  `cancelled` and `orphaned`. An executor gives `cancel`, `tail` and a `settled` promise. `tail` may answer a promise
  (the host is asked). `ml.sh`'s `tail` calls the host's `peek` when `hello.peek` is true (`docs/dev/shell.md`, "A
  running call's tail"); on a host without it, and over the hub, it is null with a sentence saying why. Two bounds, by who asked:
  the tail nobody asked for (`ml.current.tasks`) shows 500 characters per stream; a `task tail` shows the N lines asked
  (at most 200) up to 8 KiB per stream, and a stream that hit the 8 KiB cut is also stored whole and pointed at.
- **The result goes one way, once.** `taskOutcomeOf` (`sw-shell-call.ts`) cuts each stream's text to exec's output cap, with its pointer. If
  a `task await` is waiting, it gets the result. Otherwise the result is queued
  in `runInboxes` as `{ text, task }` (only `sw-tasks.ts` sets `task`). It is DELIVERED only when the loop drains it
  (`taskDrained`, called from the run host's `drainInbox`): only then is it fanned as `agent-task-say` (worker-only,
  `event-admission.ts`), logged `task`/`collected`, and drawn and exported under the task's id, never as the person's
  words. A result an `await` took between the queue and the drain is dropped from the inbox, so the model never reads
  it twice and the transcript never shows a result the model did not read. A task message has no surface or client,
  and leaves `ml.current.client` the latest person's.
- **The views a detached call compiled come with its end.** `TaskOutcome.views` never reaches the model or a waiter. `finish`
  checks each record against the scrub again (`viewsToKeep`; only for `done` and `failed`, and none for a run privacy mode covers) and hands them to the run host
  BEFORE it releases the result, which fans one worker-only `agent-step-views` event for the call's own step. A run this
  worker does not host has no fan, and its views are lost (docs/spec/PROVENANCE_TEMPLATES.md, "Where it is reachable").
- **The inbox also carries a files notice.** When a file a run was writing is discarded unsaved, `sw-files-lost.ts` puts
  one line naming it in the run's inbox (shown as `agent-notice-say`, source `files`). It starts no turn: a live turn
  reads it at its next step, and otherwise it waits for the start of the next turn the person starts.
- **A task outlives its turn (rule 4b, slice A).** The run host's `settle` calls `closeTurnTasks`: it drops the turn's
  sink and any await and leaves the tasks running. A result that lands with no turn live stays in the task table,
  undelivered, and is logged `task`/`parked`; no inbox is kept between turns (`runInboxes` means "the turn is live").
  `openTasks`, called at each turn's start after the inbox exists, queues every ended undelivered task of the run in
  the order it ended, with its true elapsed time, and the first step's `drainInbox` reads it through `taskDrained`. A
  result a turn queued but never drained is queued again by the next turn. `endTasks(runId, reason)` is what ends tasks
  now: at session release (`onSessionRelease`, reason `session-release`) and at archive or delete (`sw-sessions.ts`,
  reason `archived`/`deleted`). It cancels each running task through its executor (a cancel that cannot reach it is
  logged `task`/`orphaned`), drops the table and its stored key, so a later result is dropped. Slice B made the table
  durable across a worker eviction and added the cap setting (`detachedTaskMaxMin`, below). Slice C made a finished
  result start the next turn, with notify-only and the chain cap (below). Slice D added the lifetimes list to the default
  system prompt (`lifetimesClause`, `prompts.ts`). The HUD's per-run task mark is `task-mark.tsx`. Not built yet: the
  no-tab state on the chat page.
- **The `task` tool** (`task-tool.ts`, a worker builtin offered with `ml.sh` or `python_exec`, not gated, not citable): `await` (with
  its own `timeout_ms`, capped at `TASK_AWAIT_MAX_MS`, 150 s; past it the answer says what comes next, from
  `wakesOnFinish` and `turnBound`), `cancel`, `tail`. It is keyed by the loop's run id, so another
  run's id and an invented one read the same `UnknownTask`. `ml.current.tasks` is computed at the snapshot's instant by
  `withTasks`, beside `withPolicies`. Python has no `ml.current` yet.
- **Tasks from code** (`ml.tasks`, `sw-ml-tasks.ts`): `wait`, `cancel` and `tail` over the same table (`awaitTask`, `cancelTask`,
  `tailTask`). A result a cell waited for is claimed by that cell: when the cell ends well, its own result carries a
  `collected task <id>: <status>` line and the inbox holds nothing; when it fails, is stopped or is lost, the claim is given
  back and the result is delivered once. `task-waits.ts` holds who waits for whom, so a wait that could never end is refused.
- **Rendering.** The dev view draws a task's result as a labelled `UserBubble` (speaker `task <id>`); the calm surfaces
  draw `TaskResultLine` (`task-line.tsx`), one quiet line that opens to the exact text the model got.
- **The picture.** A result that carried an image puts it on the event (`image`), from the inbox item the model was
  given. `rasterDataUrl` (`raster.ts`) checks its type and its first bytes at the worker and again where the reducer
  reads it, and both views and both exports draw it; the Tasks tab stays text. A result whose row was released, or whose stored image is gone, has
  none. Over a hub `fit-event.ts` drops it first from an event too large, and the line says so.
  A background task's image is sent to the model only when it is a raster image within the size cap: `finish` (`sw-tasks.ts`)
  checks it, and `mergeStored` checks a stored row's. One left out is not in the row, the store or the inbox; the result's
  text ends with a sentence that says so and why (`imageLeftOut`), the event carries `imageRefused` (by type or by size), and
  both views and both exports write a note.
- **A call that must not detach** (the extension's own read in `sw-library-proposal.ts`) passes `lease: false`.

## Mode 1 on `python_exec`

Only a worker-hosted run's cell is leased (`workerPython` passes the tool's `late` formatter; a page-hosted run, the
bench and a page's `ml.pythonExec` keep the 15 s kill). The pieces, in `sw-python-task.ts`, `py-lease.ts` and the
offscreen document:

- **The lease starts when the cell does.** The cell's `PY_RUN` carries `cell` (the worker's own stream id). On the Python
  worker's `started` the offscreen document posts `PY_STARTED`, and `leaseCell` arms `expect_ms ?? PY_LEASE_MS` (15 s
  placeholder, `__PY_LEASE_MS__`). A cold start and a wait behind another cell are never charged to it. The document
  swaps the 15 s cap for `PY_DETACHED_MAX_MS` (the 60 min ceiling, `__PY_DETACHED_MAX_MS__`) for a leased cell, or for the person's cap when the PY_RUN names one: the
  lease, not the cap, decides when it stops being attached. The lease is clamped to `PY_LEASE_MAX_MS` (a fixed 150 s,
  never more than half a bench build's ceiling) and to half the cap in force, whatever `expect_ms` says: a lease at the
  cap would never detach, because the sandbox kills the cell when the cap ends, and a detached cell keeps as long again
  to run as a task. The `python`/`detached` record carries `{ seq, id, leaseMs, expectMs? }`, as the shell's does.
- **Past the lease the call answers `Detached`**, the tool shape's text (`pyDetachedText`, which states the cap applied) with the output so far, and
  the cell runs on. Its `sendMessage` reply stays pending, which keeps the service worker alive, but not for ever:
  measured in Chrome 151 on a SILENT cell, a reply 345 s after the send reached the same worker in both runs, and one at
  390 s or later reached nobody (the worker was gone; the next message started a new one). A worker with nothing pending
  was evicted at about 65 s. That wall bounded the cell to 5 min before slice B; it no longer does, because the result
  does not depend on the reply (below). The cap is the `detachedTaskMaxMin` setting (1 to 60 min, default 60), sent on
  the cell's `PY_RUN` as `detachedMaxMs`, read at the call, and clamped by the offscreen document to the 60 min ceiling;
  it is honoured only on the worker's own leased cell, as `cell` is.
- **The kernel is locked while a cell is detached, and one more cell waits for it** (`takeKernel`, `waitingCells`). The wait
  is in the service worker and no `PY_RUN` is sent during it: queued behind the offscreen document's chain, its 120 s start
  bound would kill the worker and the detached cell with it. It waits attached for `PY_LEASE_MS`; past that `waitAsTask`
  makes it a task row with `queuedBehind`, which `taskStarted` removes in the step before the send, so a stored row that
  still has it never ran (`mergeStored` ends it "Not run"). `holdKernel` hands the lock over in the step it frees, told by
  `blocksNext` whether the next cell may follow. The send's own `stopped` callback is the last check: a cancel or a lost
  agent level keeps the cell from being sent. A further cell is refused (`pyQueueFull`), before any card.
- **The result goes through the tool's own formatter** (`format` in `python-tool.ts`): the output cap and the hints, then
  `finish`'s scrub. A whole longer than the text is stored, and its key, length and figure travel with it, so the loop
  mints a `@tool:` pointer with the step's cut line and the figure reaches the model as an image (#1730). `verify` is
  not run late.
- **Cancel is the interrupt first** (`interruptCell`, offscreen.ts): SIGINT into the cell's worker's buffer, and the
  worker killed after `PY_INTERRUPT_KILL_MS` (1 s) if it has not answered. The cancel says which (`pyCancelText`): names
  kept, and which (`keptNamesText`, py-lease.ts; the table is in docs/spec/ASYNC_CALLS.md, ruling (b)), or the
  sandbox restarted and the names lost. The answer's `kept` is the offscreen document's own word: a cell it posted as
  `inside` that ended in an error left `earlier` names only, any other left `all`. A kill also carries WHY the interrupt did not end the cell
  (`CellCancelWhy`), read from the flag at kill time: `unread` (still 2 — a C call held the thread, so the
  KeyboardInterrupt can only come when it returns), `kept-running` (read to 0 and the cell kept running — it caught
  KeyboardInterrupt, or handles SIGINT itself, signalmodule.c:1898; the flag cannot tell those apart), or `no-channel`
  (no SharedArrayBuffer, so the kill is the only cancel there is). The text names what the flag showed and does not
  guess beyond it; an answer without a `why` names none. The channel's second slot tells the ending that looks like
  `kept-running` apart from it: a run that ends with its SIGINT still pending clears the slot in `endInterrupt` and
  notes the ending there first, so the kill timer finds nothing to kill, answers the cancel as ended, and lets the
  result — already on its way — arrive. What that does not cover is the few synchronous JS lines between the cell's
  last bytecode and `endInterrupt`'s read: a kill timer firing there still reads 2 and answers `unread`. A cancel
  that arrives before the cell started is done when it starts, since the worker clears the buffer before each cell.
- **Stop reaches an attached cell.** The run's abort interrupts it by the same `interruptCell`. Before this, nothing on
  the Python path read the abort and a runaway cell ran to its 15 s kill. Once detached, neither a Stop nor the
  turn's end touches the cell: the model cancels it with `task cancel`, and `endTasks` does at session release. The
  kernel lock (`detachedCells`) holds into the next turn, whose `python_exec` waits behind it. The turn's
  end (`PY_END_TURN`) arms the idle reap, which never fires on a worker with a running message (`armReap` and
  `reapWorker` both check `pending`).
- **The tail is kept in the offscreen document**, beside the worker: the last `PY_TAIL_RING_CHARS` of the cell's
  output, read by `PY_TAIL`. The service worker keeps no copy. A leased cell always streams to the document. Once
  detached, its chunks no longer reach the step's live output.
- **A result whose worker died is fetched, parked and read once.** The offscreen document keeps each leased cell's
  result (`heldResults`: the last 8, dropped after 10 min, handed over once) and posts `PY_DONE` (cell id, run, outcome,
  size) after every leased cell's reply. The worker that sent the cell ignores it: it is still waiting (`liveCells`) or
  has just settled it (the last 64). A worker that knows neither is a new one, woken by that message: `pythonDone`
  hydrates the run's task table (`hydrateTasks`), and if it holds a running row whose `ref.cell` is this cell, asks
  `PY_RESULT`, formats the answer plainly (`plainPyOutcome`, `sw-python-late.ts`: the tool's own `format` closure is
  gone) and settles the row, which `finish` parks (no inbox is live) and persists. The next turn's `openTasks` queues it
  once; draining it flips `delivered` in the store. With no row, or no result held, it logs `python`/`orphaned` as
  before (a row with no result held is also settled `failed`, so the kernel is not locked for ever).
- **The table is stored** (`ml_tasks:<runId>` in `chrome.storage.session`, `defineState` `run.tasks`): written through
  after a detach, an end, a delivery and a page change's cancel; removed by `endTasks`. `hydrateTasks` rebuilds it when
  memory holds none: a running cell row is attached again by its id (cancel, tail, the kernel lock) once `probePyCell`
  finds the sandbox still running it (`PY_TAIL`); one that ended while no worker listened is settled there from
  `PY_RESULT`, or `failed` when nothing is held, since its `PY_DONE` reached nobody. One past its own
  deadline plus 60 s (its start plus the cap it ran under, `ref.capMs`) and every running `ml.sh` row is `orphaned`, since the host's port closed with the dead worker. `sw-tasks.ts`
  imports `sw-python-task.ts` for the cell rebuild only when a row needs it (the two sit in one import cycle).
- **The messages are the service worker's alone.** `PY_STARTED`, `PY_CANCEL`, `PY_TAIL`, `PY_RESULT` and `PY_DONE` are not in `HANDLE_MAP`, are
  answered only for our own id with no tab, and name a cell by an id only the worker made. A `cell` on a `PY_RUN` is
  honoured only from the worker and only for the wire's own `run:<id>` principal.

## Mode 1 on `exec`

`src/sw/sw-exec-task.ts` (`leaseExec`), wrapped around `runIsolatedExec` in the exec branch of `delegateTool`
(`sw-run-host.ts`); the figures are in `src/agent/exec-lease.ts`, so the prompt's lifetimes list can read the cap. The
rules and the measurements behind them: docs/spec/ASYNC_CALLS.md, "Mode 1 on `exec`".

- Only the isolated routes are leased; a page's-world exec gets `EXEC_EXPECT_IGNORED_NOTE` when it was given an estimate,
  and `withoutWorld` drops `expect_ms` with `world` before anything goes to the page. `withExecLease` adds the parameter
  and the description's sentence beside `withExecWorld`, so only a run the worker drives is told of either.
- `on_ask` (`src/sw/sw-on-ask.ts`): `withOnAsk` adds it to `exec` and `python_exec` where they offer `expect_ms`, right after it, so one
  place decides who is offered it; an unattended run is not. `onAskOf` is its one reading (only the exact string "refuse"
  refuses), `onAskSentence` the detach texts' sentence, and `withoutWorld` drops it before anything goes to the page.
- The lease gives the run its controls (`ExecLeaseCtl`): the console tap, present only while the run streams tool output
  (the tail ring, and the step's sink only while attached; `redteam-isolated` pins that a call opens no messaging or
  binding it would not otherwise, so with streaming off `task tail` answers `EXEC_TAIL_ABSENT`), `guard` over the call's server (every served call refused once a cancel began), `inner` around each `ml.sh`
  call (its time is not charged), the sourceURL tag, and `onContext` for the CDP world.
- The task is `pageBound` and `turnBound`. `settle` calls `endTurnTasksThenRelease`: with a turn-bound task running it
  cancels first and releases the debugger after (at most `EXEC_CANCEL_BOUND_MS`, through `releaseDebuggerAfter`, which
  leaves the attachment alone when anything called `ensureDebuggerAttached` meanwhile: a new turn's), otherwise it
  releases at once as before. A Stop while the exec is still attached sets the guard, so its served calls fail, the lease
  never detaches once the turn's inbox is gone, and the script is ended by the same function as a detached one's (armed at
  the Stop; `execStopsUnderWay` is what the release then waits for). A cancel verdict of not-confirmed or orphaned settles the task
  `orphaned` (`confirmedVerdict`).
  `endTurnTasks` and `cancelPageTasks` CLAIM the task before they cancel it, and `finish` drops an executor's own end on
  a claimed task: an exec's cancel settles its task at once, and that end would otherwise park a result with no turn
  live and start a turn.
- The tab's Debugger domain is shared by its tasks (`armExecTask`, a count; the last `disarm` disables it). Cancels
  at the same time share its pauses: `onPause` gives each to the cancel whose own script it is in (`ownScript`), and the last
  window to end makes breakpoints inactive.
  **A busy tab does not take a session's commands in the order they were sent** (measured, Chromium 151): `Debugger.pause`
  and `Debugger.setBreakpointsActive` are taken at once, `Debugger.disable` and `Debugger.enable` only when the thread frees.
  So a cancel that begins while the last one's domain is being enabled again waits for that (`again`, at most
  `EXEC_TERMINATE_MS`), and an arm let go of before its enable is answered leaves the domain on for a newer arm.

## A finished task starts a turn (rule 4b, slice C)

`finish` (`sw-tasks.ts`) parks a result when no turn is live, and then calls `startTurnFor`. It is the only place that decides.
The awaits come first (the two settings, the chain count, `chrome.tabs.get` of the run's tab); then ONE synchronous stretch checks
every condition and ends in the start, so two completions finishing together cannot both start:

- Checked in this order, each failure parking the result and logging `task`/`not-started` with a lowercase reason: `page-run`
  (not `isWorkerRun`), `busy` (an inbox, a controller or a `startingControllers` entry: a live or starting turn reads the result
  through `openTasks`), `no-tab` (no stored run, or its tab is gone: nothing starts on a run with no tab), `own-page` (the tab is
  not http or https: an extension page hosts no run), `notify-only` and `chain-cap` (both also say a line in the transcript through
  `noteRunLine`, `task <id> done; its result is read at your next message…`). `start-refused` (warn) is the host failing to start,
  such as the page not answering the adopt; the chain count is given back.
- A result that arrives for a run that was archived or released (its table is gone) or a task already ended is dropped: `task`/`dropped`
  with reason `run-ended` or `late-result`. Nothing starts.
- The start is `userRunAction(runId, "continue", {}, undefined, undefined, { line, ready })` (`sw-run-start.ts`), registered with `setTaskTurnHost`
  because the run host imports `sw-tasks.ts`, never the other way. It is the person's Continue path: the stored payload, the stored
  step budget, `adoptOnTab`, `hostRun` with a `RESUME_RUN` whose task is "". `ready` is `taskTurnHasWork(runId)` (below), awaited once the adopt has answered; `line` (`Turn started by task <id> (done after N s).`) is
  said as an `agent-note` just before the turn is hosted, so the transcript and both exports carry it (the reducer's `notes`). The turn
  has no `PromptOrigin` of its own: nobody typed it, so the run's last origin stands, as it does for a task's result in the inbox.
  There is no model-facing note: the first step drains the inbox (the parked results, queued by `openTasks`) as user messages, so the
  model never sees an empty user turn. A result that an `await` or another turn read while the page was being adopted would
  leave nothing for the turn to read, so `userRunAction` asks `taskTurnHasWork` (`sw-tasks.ts`) once the adopt has answered and
  before anything is announced or hosted: with no unread ended result it starts nothing, says no line, gives the chain count back
  and logs `task`/`not-started` with reason `empty-inbox`.
- `session-index.ts` folds `agent-task-say` as "the turn is running": a started turn has no `agent-say` of the person's to open it.

**Coalescing.** A completion that arrives while the turn is starting (the adopt is in flight) sees `startingControllers` and parks
as `busy`; `openTasks` queues every undelivered result when the turn opens. A PERSON'S message sent in the same window is held in
`pendingSteers` (`sw-run-start.ts`) and steered into the turn's inbox once `hostRun` has opened it; a start that never hosts says
`Your message was not sent: the run's turn did not start.` and takes back the pointers the message added. This applies to any resume
that is starting, not only a task's: it used to answer "busy" and lose the message.

**The chain.** `ml_task_chain:<runId>` (`chrome.storage.session`, `defineState` `run.taskChain`, classified in `backup-inventory.ts`
beside `ml_tasks:`) is the number of turns tasks started in a row. `startTurnFor` raises it before it starts and gives it back when
the start fails. It is reset by `resetTaskChain` wherever the person's word is delivered: `noteSend` (every delivered message:
a steer, a turn or a held one), a person's Continue, `steerRun` (the hub's steer into a live turn), and `INJECT_MESSAGE` from an extension
frame (`background.ts`). `endTasks` removes it. A key that is absent reads as 0, which is also what a table written by slice B has.
The settings are `taskNotifyOnly` (default false) and `taskTurnChainMax` (1..20, default 5, a value outside reads as 5), DevTools Settings only.

## A page change (rule 4a)

Each executor declares where its call runs: `TaskExecutor.pageBound` (`sw-tasks.ts`; `ml.sh` and `python_exec` say `false`, absent
means false). `webNavigation.onCommitted` (`background.ts`) calls `cancelPageTasks(runId)` for every worker-hosted run on the tab,
which cancels the page-bound tasks through their executor, queues `[task <id> cancelled: it ran in the page this run left]` (or
answers a waiting await with it) and records `task`/`cancelled` with reason `page-change`. A cancel the executor does not confirm leaves the task
`orphaned` instead: the line reads `[task <id> orphaned: …, and its cancel was not confirmed]`, a waiting await gets status
`orphaned`, and the record is `task`/`orphaned`. A runtime-bound task is left alone. The
cancelled task's late result is dropped by `finish`'s status guards. No page-bound executor exists yet; the tests use a fake one
(`tests/sh-lease.test.mjs`). `rekeyRunInbox` (`sw-runs.ts`) moves a live run's inbox to another tab (tasks are keyed by run id and
follow); `senderOwnsRun` is the owner check `SET_APPROVAL` uses. The run host's `settle` still closes over the starting tab id.

## A session's row shows its tasks (rule 4b, slice E, the state half)

`SessionSummary.background` (`{ running, waiting, noTab?, releaseAt? }`) is how a session list marks a run with background
tasks. It is present when SOMETHING is true, not only a count: both counts may be 0 with `noTab` (a run with no tasks and no
tab to start a turn on) or `releaseAt` (epoch ms, set only while a release deadline is set). One predicate decides, `backgroundOf`
(`contract-debug.ts`): undefined when both counts are 0 and neither field is set, else a normalised copy with only the true fields.
`refreshTaskRow`, `SessionIndex.setBackground` and `taskMarkText` all call it, so no place tests `running + waiting === 0` itself. `taskCounts(runId)` (`sw-tasks.ts`) counts the table: `running` rows, and ended rows with `delivered` false
(the result waits for a turn). `persist` and `endTasks` call `announceCounts`, which fires the `onTaskCounts` listeners; nothing
stores the counts. `sw-task-rows.ts` (bound by `sw-sessions.ts` once the server exists) turns a change into
`sessionServer.background(hash, ...)`, adding `noTab` when a count is above 0 and the run's tab (`bgRuns`, else the row's
`page.tabId`) is not open (`chrome.tabs.get` rejects); a finished run whose tab closed is NOT marked. Two plug-in hooks cover
what the table cannot: `setNoTabReader(f)` is asked for a run with both counts 0, and a true answer gives `{ 0, 0, noTab }`
(the move-run lane sets it); `setReleaseAtReader(f)` is asked for every run and a number becomes `releaseAt` (the release
build sets it). Both default to none, are `// state: plumbing`, and the table is re-read after they are awaited.
The `agent-tasks` event still sends counts only, and null whenever both are 0. It refreshes again on `tabs.onRemoved` and after an adopt or move. At worker start, after the
index is restored, `syncTaskRows` hydrates every `ml_tasks:*` key and sets each row, and clears a marker with no table behind it,
so an evicted worker's rows are rebuilt from storage; `restore()` drops a saved `background`. The type is `TaskBackground`
(`contract-debug.ts`), the one representation for the row, the setters and the HUD.

The HUD half: `refreshTaskRow` also sends the run's own tab (`bgRuns` tab) an `agent-tasks` event, `background:
TaskBackground | null` (null at zero, no `noTab`: the HUD has its tab), through `toPageUi` and `relayDebugEvent` as the
other worker notices go. It is worker-only (`WORKER_ONLY_KINDS`, so a page cannot write one), a live notice (`save:
false`, not in the session index's known kinds, not in an export) and is not stored: the reducer (`debug-reducer.ts`) holds
the latest on `Session.background`, replaced on each event and cleared on null, and a panel opened late gets the last one
from the debug ring. `TaskMark` (`card/task-mark.tsx`, words in `taskMarkText`, `src/chat/task-mark-text.ts`, where the chat page's list and the phone's list read it too) draws
"2 running · 1 result waiting" at the top of the card's body, its tip saying a result is read at the run's next turn.
The chat page and the phone draw the same row: a mark on the session's list row (`taskMarkText`, both lists) and,
for `noTab`, a banner in the resume bar's place (`src/chat/no-tab.ts`; chat-page.md, "Resuming a saved run on another
page"). On a runtime with `capabilities.detachedResume` the banner has no button: the page chip beside send
(`PagePick`) attaches the run to a tab, between turns only, and only for a device holding the `session.resume` grant.
On an older runtime "Bring it here" stays, asking that grant directly (`mayBringHere`), not `resumableHere`. The
sentence that a message starts the next turn appears only when the composer is drawn under the banner. No new state,
so `state.md` needs nothing.
Tests: `tests/task-row.test.mjs`, `tests/session-index.test.mjs`, `tests/task-mark.test.mjs`,
`tests/event-admission.test.mjs`.

## The person's task list (ruling b; CHAT_PAGE.md, "Background tasks")

The chat page's `#/tasks` page and the session summary's tasks tab read this browser's worker through two messages,
both for EXTENSION PAGES only: the router checks `isExtensionSender` before it reads the payload, neither is in
`HANDLE_MAP` or `PAGE_STARTED_TYPES`, and no tool, `ml.*` member, `window-ml:` address or hub command reaches them.
The page side is `src/sidebar/task-feed-client.ts`, plugged in by `chat-ext.tsx` (`HostReadings.tasks`) and
`services-ext.ts`; the worker side is `src/sw/sw-task-feed.ts`.

- `TASK_LIST` answers `{ rows: TaskRow[], at }` (`TaskRow` in `contract-debug.ts`): every run with a task table,
  in memory or only in session storage (`taskRunIds` reads every `ml_tasks:*` key back first), sorted by session, then
  newest start first. A row says what runs, never what it said: no text, result, tail, value or image.
  A cell waiting for the kernel is a `running` row with `queuedBehind`; the list draws it as queued, and learns that it
  started at its next poll.
- Where each field comes from. `summary`: the executor's `what` at detach (`ml.sh` its argv joined; `python_exec` the
  cell's first non-blank line; an `exec` its script's, or "exec" when it has none, passed by the run host), through `summaryText`
  (`sw-tasks.ts`): whitespace collapsed, `forModel` (registered values; a command line can hold one), `forPage` (the
  server URL, the key, the model filter), cut at 120 with "…", kept on the stored row so the raw line is never stored.
  `step`: the call's step seq. `title`: the session index's title as the task detaches (`setTaskTitleReader`, bound by
  `bindTaskFeed`), scrubbed the same way; the row's header uses the live index title and falls back to the kept one
  once the session is gone. `stopCost`: by tool, except an `exec`, whose Stop ends the script through the debugger
  (`kills-process`) and in the userScripts world only stops the run waiting (`stops-waiting`).
- A run on a tab privacy mode covers (`tabCovered`, or with no tab its row's page by `urlCovered`) lists with an empty
  summary and a null title.
- `TASK_CANCEL { session, run, id }` is the person's Stop (`stopTaskByPerson`). The session key splits on its last
  `:`; a runtime that is not this browser, a run that is not the session's or an id the run does not hold stops nothing.
  The executor's own cancel runs, and the task is CLAIMED as a page change's cancel claims it, so the executor's later
  end is dropped. It ends `cancelled`, or `orphaned` when the cancel is not confirmed (`PERSON_STOPPED`,
  `PERSON_STOPPED_UNCONFIRMED`): the model reads "[task t3 cancelled after 12 s: the person stopped it from the task
  list]", or "[task t3 orphaned after 12 s: the person stopped it from the task list, and its cancel was not
  confirmed]", and an await waiting on it "task t3 cancelled after 12 s: the person stopped it from the task list". When
  the cancel ended the Python sandbox, or its interrupt ended the cell, its answer carries `names` (`cancelDone`,
  sw-python-task.ts), the clause on what is left of the run's names, and `stopClaimed` ends the line with it: "; this
  run's names are lost.". A site's lost agent level reads the same way. It starts NO turn: a turn running now reads it at
  its next step, an await waiting on it is answered with it, and otherwise the next turn's `openTasks` queues it. `personStopped` holds that even when the
  task's own end won the race. A second Stop gets the first one's answer.
- The worker decides at the click whether the Python confirm is owed, since the list polls and a row shown queued may
  have started: a client that skipped the confirm for that reason sends `ifQueued: true`, and a running task with no
  `queuedBehind` is then left untouched and answers `{ confirmed: false, owed: "may-reset-python" }`, for the client to
  ask and send an ordinary Stop.
- The stored row gains three optional fields (`summary`, `step`, `title`) and `stopCost`; `v` stays 1. A row stored before
  them lists with an empty summary, a null step and title, and a field this build does not know is ignored.

Tests: `tests/task-feed.test.mjs`.

## A run whose tab closed: the release (docs/spec/ASYNC_CALLS.md, points 1 to 7)

`sw-release.ts` owns the deadline. `tabs.onRemoved` (`background.ts`) calls `onTabClosed`: each `bgRuns` run on that tab
with no turn live gets `ml_release_due:<runId>` = `{ due, closedAt }`, with `due` = now + `closedRunGraceMin` minutes
(a DevTools setting, an ordinary number, 0 to 1440, a longer one read as 1440; default 10, 0 releases at once). The one
alarm `ml-release` is set to the earliest `due`. A run with a RUNNING task gets the entry with `due: null`, so the tab's
closing is remembered across an eviction, and the `onTaskCounts` listener sets `due` when the last running task ends and
the run still has no tab. A waiting result does not hold the run. The task table is read back (`hydrateTasks`) before
any count, since a fresh worker holds none in memory and a count of 0 there would release a cell that still runs.

The alarm and worker start (after `hydrationDone`) call `releaseDue`. A due entry whose run has a live turn or a tab
(the `chrome.tabs.get` recheck, `runLacksTab`) is dropped: the turn's end sets a new one. One whose run has a running
task goes back to `due: null`. The rest are released by `releaseRun`, which calls `releaseSessionTokens(runId,
"tab-closed")`. `cancelRelease` runs at a turn's start (`hostTurn`), in `moveRun` and in a resume that adopts the run
on a tab (`sw-sessions.ts`). A turn's end (`settle`) calls `rearmAfterTurn`: a run still on no tab gets a fresh
deadline. `runLacksTab` is the stand-in for the move-run lane's `runHasNoTab` until that lands.

Known gap: a settled run is not read back into `bgRuns` after an eviction, so a tab that closes after one arms nothing
for it. What it held then is what outlived the worker: its Python namespace, which the idle reap ends, and its task rows.

The reason (`ReleaseReason`: `tab-closed`, `person`; none for `forgetRun`, a failed start and the install purge) goes to
every `onSessionRelease` hook. `deletePythonRun` puts it in `PY_DELETE_RUN`, and the offscreen handler passes it to
`dropNamespace` (below). The session store's eviction passes `archived` or `deleted` the same way. `endTasks(runId, reason, { keepUndelivered })`
is how the task hook reads it: with a reason, the ended rows no turn has read stay in the table (persisted), their
`result` pointer cleared and `releasedAt` stamped. The inbox text (`[task <id> done after 3 s: <text>; its value was
released at <ISO time>]`), an `await` and a `tail` of that row say so. Running tasks are cancelled; archive and delete
keep nothing.

The namespace-drop record (point 6) has one writer, `dropNamespace(run, reason)` in `offscreen.ts`. Every drop calls it
instead of deleting `runNsVars` itself: `killWorker` (`timeout`, `start-timeout`, `stopped`, `library-removed`,
`kernel-death`, `crashed`; never `install-deadline`, since an install candidate runs with no wire and is in no run's
`runPrincipals`, so its kill drops no run's namespace and leaves no record), the idle reap (`idle`, `idle-between-turns`) and the `PY_DELETE_RUN`
handler (`tab-closed`, `person`). It reads `runNsVars` first, deletes it, sets `nsLoss` (the line the run's next cell
prints) and posts `PY_NS_DROPPED { run, at, reason, names?, total? }`: `names` at most 50, names only. `names` and `total`
absent mean nothing was known (`runNsVars` held nothing for the run); `names: []` with `total: 0` means the cell's
manifest listed no names. A `PY_DELETE_RUN` with reason `archived` or `deleted`, or
with none (`forgetRun`, a failed start, the install purge), deletes `runNsVars`, clears `nsLoss` and posts nothing: no
session is left to hold a record. The kernel's death is written here, inside `killWorker`, and nowhere else.
`pythonNamespaceDropped` (`sw-sessions.ts`, routed from `background.ts`) answers only the offscreen document (this
extension's id, its URL, no tab), validates the shape, and hands `SessionStore.noteNsDropped(runId, record)` the record
(the run id is the session hash); the type is in neither `HANDLE_MAP` nor `PAGE_STARTED_TYPES`. Tests:
`tests/python-ns-dropped.test.mjs` (the writer), `tests/python-ns-dropped-sw.test.mjs` (the handler over a real store).

The session row's `releaseAt` is `setReleaseAtReader(releaseAtOf)` (`background.ts`); `armRelease` and `cancelRelease`
refresh the row. The person's release is the `session.release` command (`session-commands.ts`), which no page sends
yet (the chat page's Stop sends `session.cancel`): this browser's own pages only (`from.via`; a hub device is
`forbidden`), `conflict` while a turn runs, reason `person`. Tests: `tests/release.test.mjs`
(the bundle, with `loadBackground({ alarms: true })`), `tests/session-commands.test.mjs`.

## A running task's tail gets a pointer (sign-in piece 1)

A `task` tail of a RUNNING task answers with `cite: <task id>` (`ToolResult.cite`, `contract-agent.ts`), so the step
mints a pointer although `task` is not citable, and names it with the same embed line `token: true` gets. Only
OUTPUT is cited: an executor's `tail(lines, asked)` returns the program's output as a `TailAnswer` (`{ text, value?,
chars? }`, `value` set only when a stream was cut) and its own notice ("it has just ended") as a plain string, and
`taskAction` (`sw-tasks.ts`) sets `cite` only on the object. A tail of an ended task, `await` and `cancel` carry none.

`cite` reaches the loop through the same hops as `textValue`: `tool-exec.ts`, then the worker's run host
(`sw-run-host.ts`). The loop (`agent-loop.ts`) honours it only for a name in `WORKER_BUILTINS` and not `meta.remote`,
which does not cover a page-built run: there the worker delegates even a worker builtin's name (`task`,
`python_exec`) to the page, and the page's answer passes the name check. The run host's gate is what stops it: it
passes `cite` only on an envelope in `workerEnvelopes`, one the worker made itself. A cited
result is never withheld as failed for an `Error:` line in it: that is the program's output. The pointer's `out` is
the scrubbed text the model read, and `TokenValue.citeKey` is the task id. `lastCited` reuses the newest pointer
with the same tool and key when the text is byte-identical, so a model polling a quiet program adds nothing to the
store; any other text mints a new pointer, and an old one never changes.

The person's answer draws an embed from the saved step's `token` and `result`, not from the token store, so it
survives the pointer's eviction. Tests: `tests/task-tail-pointer.test.mjs`; the executors' side in
`tests/sh-lease.test.mjs` and `tests/python-lease.test.mjs`.

## The sign-in worked example (sign-in piece 3)

The flow is written once, as the static `agent_api_docs` section "Sign-in prompts" (`signInPromptsSection`,
`api-docs-tool.ts`), and every executor's detached text ends its own words with `SIGN_IN_HINT` (`sw-tasks.ts`), a call
that reaches it: `agent_api_docs({search: "sign-in prompts"})`. A static section goes in the tool's `env` list, so the
default view only names it and `search` returns it. A section carries its own `gloss`, printed beside its name in the
"Also searchable by name" line (`api-docs-query.ts`), so leaving a live section out never shifts another's gloss.

Every call the section teaches is run by `tests/sign-in-docs.test.mjs`, extracted from the section's own text: a new
step or a changed call must still pass `parseShRun` or its tool's schema, and the pipe must still return gh's link and
code lines. Two traps it caught on the way in: `ml.sh` is not callable (`ml.sh.run` is), and the pipe's grep is
JavaScript's regex, so `\|` is a literal bar and alternation is `-E 'a|b'`. The extraction keeps a backslash as the
character the model reads; evaluating it as a JS string would turn `\|` into `|` and pass the broken form.

## A step ask that moves at the detach (docs/spec/ASYNC_CALLS.md, "What a detached cell can still ask for", (A))

`raiseKept` (`sw-asks.ts`) registers a mover for each waiting step ask, by its key, beside its ender. `leaseCell`'s
detach (`sw-python-task.ts`) and the isolated exec's (`sw-exec-task.ts`) call `moveStepAsks(runId, seq, taskId)` after
`detachTask` and before the step's DONE, so the step's asks are still live when they move.

A mover first applies the decision order (`rejudgeApproval`, `sw-consent.ts`): a policy that now decides the ask answers
it with no card. A judge that throws on facts it cannot read leaves the ask to the person. Otherwise it calls
`raiseTaskKept` with `moving`, which keeps the id and the arrival time and returns null when the task cannot host the ask.
On null the step's gate is put back and the ask stays with the step. A task ask settled at once (on_ask refuse, the run's
8 waiting, five minutes gone) reports it through `MoveOut.settled`, and the step's copy takes that state and text instead
of `moved`. Either way the step's own `pendingApprovals` entry is deleted when no task gate replaced it, or it would wait
with nothing behind it and count toward the 8.

## Traps

- **In a vm test, never `await` a `SET_APPROVAL` send.** The router answers it fire-and-forget, and `bg.send`
  (`tests/helpers.js`) resolves only through `sendResponse`, so the await never returns and the test hangs to its timeout.
  Send it with `void`, then wait on what it changes.
- **A short `expectMs` shortens the lease.** The deadline is `expectMs ?? SH_LEASE_MS`, and models underestimate: on
  the bench every estimate for a 40 s build was 20 to 45 s. The `Detached` text, not the lease, is what carries a
  model through an underestimate.
- **A workspace manifest for a script that runs other programs needs `runs-code`.** Without it the sandbox refuses
  every child (`Permission denied` on stderr) while the call reports `ok: true` and finishes at once, so nothing ever
  detaches. It made the first lease bench invalid (`docs/spec/SHELL.md`).
- **An `ml.sh` task's `tail` is null only where the host cannot `peek`** (no `hello.peek`: an older host, or the hub),
  said in the tool's answer, never a fake empty string.
- **Never send `Runtime.terminateExecution` for an exec that is not paused in its own frame.** It stops "the current or
  next" script on the thread: sent while ours waits at an await, it kills whatever runs next, possibly the page's own.
  An unarmed task's cancel therefore sends nothing at all (`cancelExecTask`, docs/spec/ASYNC_CALLS.md "Mode 1 on `exec`").
