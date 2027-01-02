# Async calls: the three ways a run stops waiting

**Status: mode 1 built, modes 2 and 3 not (2026-10-29, from Shane's 2026-09-18 framing in
`tmp/chats/gemini_async_discussion.md` and the memories that held it since; promoted to a spec on Shane's word
2026-10-29; built by the async lane).** Built: mode 1 on `ml.sh` (#1437, f49b935a) and on a worker-hosted run's
`python_exec` cell (#1642, ffbaf0d8), with the `task` tool (`src/tools/task-tool.ts`) and `ml.current.tasks`; rule 4a,
a page change (#1751, bf6c7f3e); rule 4b slices A to D: a task outlives its turn (#1810, 159fe160), a durable task
table and the cap setting (#1854, 43f88825), a finished task starts a turn (#1929, a9bca8b2), the lifetimes in the
prompt (#1942, 642b4691), and slice E, the HUD task mark (#2082); the chat page's no-tab state and task mark; the
release of a run whose tab closed (points 1 to 7, the last #2232); and pieces 1 and 3 of the sign-in flow, a running task's
tail gets a pointer and the worked example in `agent_api_docs` (2026-12-02); mode 1 on a worker-built run's isolated `exec` (#2263, "Mode 1 on `exec`"). The task list's worker side: the feed and the person's Stop (ruling b, 2026-12-14). How each works: [`docs/dev/async-calls.md`](../dev/async-calls.md). Not built: mode 1
on a fetch, modes 2 and 3, the parked-result notification (ruling d), and piece 2 of the sign-in flow
("A detached call that asks the person to sign in"). PROPOSED 2026-12-14, not built: Stop, hold and archive for a
session, and event-receiving sessions as an opt-in ("Stop, hold and archive"). PROPOSED 2026-12-16, not built: the calls of one reply run
together, by the resource each holds ("Concurrent rounds"), and Python work that outlives its cell, decided by Shane (the
cell queue, then call handles, then background tasks). DECIDED 2026-12-18, not built: a detached cell's asks come
back to the person as a card, with an `on_ask` option ("Asks from a detached cell"). This is the one place the design
lives. The memories, the open-topics map and the specs that touch a piece of it point here, and a build of any mode
starts from this file.

The problem is the one every agent harness has: a tool call blocks the loop until it returns, and when a call takes
forty minutes nobody expected, the model sits for forty minutes uninformed. Shane hit it in Claude Code more than
once: a script that should take thirteen minutes, a harness that waits over an hour, and the only remedy a person
noticing and typing "it has been thirty minutes" into the session, after which the model acts sensibly at once. In
window.ml the JavaScript never hangs (every call is awaited async JS) but the AGENT LOOP does, and the compute is
wasted. That is the missing primitive.

## Why it is three things, not one

What reads as "make tools async" is three concurrency modes with different state transitions. Serving all three with
one wrapper is why harnesses get messy, and is why this was not built the day it was raised.

| Mode | What it is | The model's intent | The shape of the result |
| --- | --- | --- | --- |
| 1. **Escalation lease** | sync by default; on overrun the call DETACHES (never dies) and the loop gets a handle | "give me the value" | the value, or `{ detached, id, elapsed, tail }` |
| 2. **Push subscription** | an observer registered with a cardinality and a TTL; the run continues; matches arrive at TURN BOUNDARIES | "tell me if this happens (once, N times, forever)" | a subscription id now; events later |
| 3. **Explicit fork-join** | the model says up front it will not wait: `background: true` → a handle, later `join([…])` | "start this, I have other work" | a handle at once |

A compute task PROGRESSES toward completion; an observer SITS IDLE waiting for an external transition. Treat the
second as a background task and the model has to poll, burning a turn per empty check, which is the token tax mode 2
exists to avoid. Mode 3 is mode 1 with the lease set to zero, so it is last and cheapest.

**Async by default was considered and rejected.** If most calls finish in about 200 ms, returning a handle turns
every one-turn operation into two (`call` → id, then `poll` → result): double the round trips and a fragmented
working context, a tax on the common case to serve the rare one. Mode 1 exists so the common case costs nothing and
only the overrun pays.

## What exists today, which each mode reuses

When this was written (2026-10-29) nothing of the three modes was built, but most of their machinery was, which is what
makes them assembly rather than a subsystem; what is built since is in the status line. Do not build a second copy of
any of these.

- **A tool call is one awaited round trip.** The loop (`agent-loop.ts`) calls the tool and waits; a DOM tool goes
  worker → tab through `delegateSend`, which already has a THIRD outcome beside answer and reject (a sleeping tab
  that does neither) and a generous cap for a frozen tab (`docs/dev/agent-tools.md`). The loop's own `AbortSignal` is
  checked at step boundaries, before the model call and before a tool runs, and resolves the run `{ cancelled }`
  (`docs/dev/architecture.md`, "Tools and cancellation"); a streaming fetch is cancelled by its Port, a plain one by
  `ABORT_TASK`. So "cancel the run" exists; "cancel one call and keep the run" does not.
- **The one delivery path into a running loop is the run inbox.** `a.say()` steers a run mid-flight by queueing text
  that is injected at the next step boundary: `runInboxes` in `sw-runs.ts` for a worker-hosted run, the page loop's
  `control.inbox` for a page-hosted one, `INJECT_MESSAGE` the wire between them, and the sender check is the run's
  own tab. A detached result, a subscription's event and a watchdog's wake are all this mailbox with a different
  payload. The turn boundary is the only place anything is injected, never into a live generation.
- **`ml.sh` already detaches.** A long shell call "detaches with a cancel handle" (`SHELL.md`, "One call"), the host
  protocol knows `start`, `done`, `cancel` and `status`, a call has a deadline, and an orphan a policy chooses to keep
  is parked on an ORPHAN list the status reports rather than killed. That is mode 1's lifecycle for one executor,
  built before the frame was written, and the shape to generalise from.
- **`python_exec` has the other half: a bounded cancel and a lifetime rule.** A cell's cancel runs in the harness
  inside the worker with a 1 s spend budget, a cut of the loop's queue and a revoke of what the cell handed to
  JavaScript (`docs/dev/python-sandbox.md`, "Where the cancel runs"), and the sandbox itself can be killed by
  terminating the worker. The idle reap and the keep define what a worker-hosted run's state outlives: a keep "never
  outlives its turn" and "ends with its sandbox: a kill (a timeout, a crash, a cancel) clears it and the next cell is
  told the loss", armed only by the service worker for a live turn (`turnLive`, `endedRuns`). A detached cell is a
  live turn's work and takes the same rule.
- **A predicate over run state already runs in the read-only dialect.** Watches (`state-watch.ts`, the Run state
  panel, `STATE_INSPECTOR.md` "Watches") and the watches a person shares with a worker-hosted run
  (`sw-shared-watches.ts`) evaluate an expression over `ml.current` with halting and no effects. Mode 2's predicate
  and the delivery policy over the inbox are that evaluator, not a new one.
- **A budget the model can extend exists** (`step-budget.ts`: a run that hits its step cap offers Continue (+N)),
  and a run is already a handle with `run`, `continue` and `cancel` (`ml.createAgent`). A detached call's handle and
  a spawned subtask's handle are the same shape, which `HEADLESS_AGENTS.md` should use rather than invent.

## Two kinds of executor, and what "detach" can mean for each

(Added 2026-10-29 from an outside review Shane had made of this file.) The Jupyter line applies here exactly, and the
first draft blurred it. In a kernel, `a = run_mcmc()` blocks the one execution thread for as long as it runs, while
`subprocess.Popen(["python", "sim.py"])` hands the kernel a pid and a descriptor and the process runs on its own.
The harness has both kinds, and "detach" is a different thing for each:

- **Out of thread: real background compute.** An `ml.sh` call is a process on the host with its own pid, exit code
  and output redirection; a fetch is the browser's. These run on while the loop does anything else, can be polled,
  tailed and cancelled, and are what a detached call MEANS in full. Parallel work is several of these.
- **In thread: the harness's own kernel.** A `python_exec` cell runs in a single-threaded Pyodide worker; a cell in a
  tight numeric loop blocks that worker's event loop, and so does `exec`'s main-world eval in the page. Neither can
  be lease-detached from its thread without killing it. (Narrowed 2026-11-07, measured: a Python cell CAN be interrupted in its thread by `KeyboardInterrupt` through the interrupt buffer, the namespace kept, and an `exec` through the debugger by `Runtime.terminateExecution`, the page kept; the kill is the fallback for a call inside C and for the userScripts world; rule 3 below.) Detaching one means only that the service worker STOPS
  AWAITING it: the loop is free for shell, DOM and text work, and the kernel is BUSY AND LOCKED until the cell
  returns or its sandbox is killed. A further `python_exec` of that run queues behind the detached cell or is told
  "busy with <id>", never runs beside it; nothing can read a half-mutated namespace, so there is no race to warn
  about, only a lock to state. There is no second worker per run, by the reset-ownership ruling that the worker
  boundary is the run boundary (`docs/dev/python-sandbox.md`), and no fork in Pyodide: a model that wants parallel
  Python launches scripts through `ml.sh`.
- **Interrupting an in-thread call is a kill, and the spec says so.** (RETITLED in substance 2026-11-07: the kill is the FALLBACK, the interrupt comes first; rule 3.) The sandbox's bounded 1 s cancel is the asyncio
  tail that runs after a cell's script as one coroutine with it ("Where the cancel runs"); it never reaches a
  running synchronous frame. The only cancel for a detached tight loop is terminating the worker, which loses the
  run's namespace and tells the next cell the loss, as the keep's rule already states. `exec` has not even that:
  the page's JavaScript runs to its end. The result of `cancel(id)` names which happened.

## Mode 1: the escalation lease

The call is dispatched synchronously with a lease. Inside the lease the value drops into the turn as today, zero
friction. Past it the runtime DETACHES the call without killing it, the tool call resolves now with
`{ status: "detached", id, elapsed_ms, tail }` (the output so far, capped like any tool output), and the loop goes on.
In its next step the model may wait on it with a higher ceiling (`await(id, { timeout })`), cancel it (`cancel(id)`),
or do other work and collect it later; when the call finishes on its own, its result enters the run through the
inbox at the next turn boundary, as a steer does, labelled with the id.

1. **The lease is per tool and short, with an argument override.** A DOM read and a build have different natural
   scales; a long GLOBAL default is the silent hang by a longer road. The model may state its own expectation on the
   call (`expect_ms`); it is never required to. The DEFAULT'S VALUE IS A BENCH QUESTION, not a judgement: too short
   and every wait spends a turn, too long and it is the hang again, so it is a matrix over `runOnce` with spread
   across seeds (arms: the default; measures: wake turns spent, stalls undetected, and whether the model supplies its
   own estimate more often after being woken). Ship a short placeholder and say in the code that it is one.
2. **A missed expectation WAKES the model and cancels nothing.** The wake is an inbox message that says which case it
   was, because they call for different behaviour: predicted ("you said ~13 min; it has been 13 min; investigate the
   stall") or defaulted ("you gave no estimate, a 60 s default applied; the call is still live; estimate or
   investigate"). The watchdog's diagnostic value is that the number was the MODEL'S prediction, so a miss is
   evidence its model of the world is wrong; a harness-supplied number is only a timer, and the two messages must
   never be merged. The still-live call can resolve later and arrive normally.
3. **Cancel is honest per executor.** `python_exec`: the sandbox kill for a running frame (the bounded cancel is the
   asyncio tail, above), after which the keep is gone and the next cell is told the loss, as the reap already says. CORRECTED 2026-11-07 (Shane's ask, measured by the async lane, `20261107-1321Z-async-to-repl-specs-interrupt-measurements.md`): `python_exec`'s cancel is `KeyboardInterrupt` through Pyodide's interrupt buffer FIRST (`setInterruptBuffer` over a `SharedArrayBuffer`; measured about 3 ms on a pure-Python loop in the restricted core, Node and the extension's offscreen document alike), and the sandbox kill only when the interrupt has not landed within a bound (a call inside C does not check the buffer until it returns): the bound is a constant beside `SH_LEASE_MS`, placeholder 1 s, under the same bench rule. The namespace survives an interrupt and is lost only to the kill, and the result says which happened. The buffer is CLEARED before every cell, with its own test: an interrupt written while C code runs stays pending and would fire on the next cell's first bytecode. The sandbox kill, the keep gone and the next cell told the loss, is now the fallback, not the cancel. `ml.sh`: the host's `cancel`, or its
   deadline kill. A fetch: its abort. `exec`'s main-world eval CANNOT be interrupted once running; cancel there only
   stops awaiting it, and the result says so rather than implying the JavaScript stopped. CORRECTED the same day: an `exec` that ran through the debugger (an isolated world, or a CDP main-world eval) IS interruptible by `Runtime.terminateExecution`, measured: the script stops about 100 ms later, the page's state survives including the writes made before the loop, timers resume and the context still evaluates; the pending evaluate rejects with a bare "Internal error" when the script had not yet awaited, and NEVER settles once it had (the exec wrapper's common case), so the cancel settles on its own deadline, never on the evaluate, and reports "terminated" from having sent the command plus a fresh evaluate answering. "Cannot interrupt, no longer awaited" stays only for the userScripts main world, which has no debugger. A cancel's effect is a
   fact in the result, never a promise.
4. **A detached call never outlives its run.** REVERSED 2026-11-12 (Shane) for `ml.sh` and `python_exec` by rule 4b
   below: the end of a turn no longer ends their tasks. A fetch keeps this rule. The run's end (an answer, the step cap, Stop, a navigation that kills a
   page-hosted loop) cancels every detached call of that run by its executor's cancel, and what cannot be cancelled is
   reported as an orphan, the way the shell's status already reports its orphan list. A detached cell holds its
   worker as a running message does (the reap's "idle" is no message running or queued), so no clock reaps it, and
   it ends with the turn exactly as a keep does; while it runs the kernel is locked, as above. For `ml.sh` the
   sweeper EXISTS: a call's default policy kills its process group, a `kill`-policy call is killed when the native
   port closes, which is what a service-worker eviction or a crashed tab does to it, an entry swept after the host
   itself died is reported `host-lost`, and a policy that chooses otherwise parks the process on the ORPHAN list the
   status reports (`SHELL.md`, the kill policy and its orphan list). That is the dead-man's switch; this file adds
   the loop-side reporting, not a second one.

   **4a. A page change ends the page's tasks, not the run's.** DESIGN NOTE 2026-11-12 (the async lane, assigned by the
   coordinator). BUILT 2026-11-12 as scaffolding only: `TaskExecutor.pageBound` (sw-tasks.ts; `ml.sh` and `python_exec` declare
   `false`, absent reads as false), `cancelPageTasks(runId)` (cancels a run's page-bound tasks through their executor's cancel,
   tells the model the fact line through the inbox or a waiting await, records `task`/`cancelled` with reason `page-change`, or
   `orphaned` in the line, the await's status and the record when the executor does not confirm the cancel; a late result
   of a cancelled or orphaned task is dropped), called from `webNavigation.onCommitted` (background.ts) for each run in
   `activeRuns` on the tab, and `rekeyRunInbox(runId, tabId)` (sw-runs.ts; not wired yet: the move-run lane calls it for a move
   between steps, and `retabRuns` moves inboxes for `tabs.onReplaced` with its own loop), with `senderOwnsRun` as the inbox's owner check. No page-bound task exists yet. A worker-hosted run's page changes when it navigates in its own tab or when the person moves it to
   another tab (`MOVE_RUN.md`). Neither ends the run (a page-hosted loop's navigation does, and is rule 4's), so rule 4
   does not apply; each detached call and subscription is
   decided by where it RUNS:
   - **Runtime-bound tasks run on**: an `ml.sh` call (the host's process), a detached `python_exec` cell (the
     offscreen document), a fetch (the worker), and a mode 2 subscription whose source is not the page (a detached
     call's completion, `ml.current`, a host file or process, mail). Their results arrive in the run's inbox as
     before.
   - **Page-bound tasks are cancelled** by their executor's cancel (rule 3) when the page changes: a detached `exec`
     (it runs in the old page's world) and a mode 2 subscription on a DOM event or a selector (it watches the old
     document). Each is reported to the model as a fact, as a cancel is (`[task <id> cancelled: it ran in the page
     this run left]`; `[subscription <id> ended: it watched the page this run left]`), and is a run-log record. A
     selector watch is never silently re-armed on the new document, whose elements are not the ones it was asked
     about; the model subscribes again if it wants to. A cancel the executor does not confirm leaves the task
     `orphaned`, reported as `[task <id> orphaned: it ran in the page this run left, and its cancel was not
     confirmed]` and recorded in the run log; an orphaned page-bound task's later result never reaches the inbox
     (ruled 2026-11-12, the coordinator).
   - **The inbox follows the run, where there is one to follow.** `runInboxes` carries the run's `tabId`, and a turn's
     `settle` deletes it with the turn's tasks. A move BETWEEN TURNS (`MOVE_RUN.md`, shape (a), the one built first)
     therefore meets no inbox and no task: rule 4 already ended them, and this rule has nothing to act on. A move
     BETWEEN STEPS (shape (b), open) would re-key the inbox, so a runtime-bound task's result reaches the run on its
     new tab and never the old one. A same-tab navigation keeps the tab id and needs no re-key.

   The first page-bound task is a detached `exec` (built 2026-12-03, "Mode 1 on `exec`" below); mode 2 is unbuilt. It holds for the detached `exec`, whose PR carried its red-team row (tests/redteam-exec-mode1.test.mjs), and must hold
   before a DOM subscription is built, whose PR carries the same row: a task cancelled by a page change is reported, and never resolves against the new page.
   **4b. A detached task survives the end of its turn.** RULED 2026-11-12 (Shane: "that is what a user expects of
   background tasks"; the coordinator's text with the async lane's additions). BUILT 2026-11-13 in part (the async
   lane, slices A and B): `settle` calls `closeTurnTasks` and leaves tasks running; `endTasks` runs at session release and
   at archive or delete; a result finished between turns is parked in the task table (not in `runInboxes`) and queued by
   `openTasks` at the next turn's start; the kernel lock holds across turns; a Stop of the turn no longer cancels a
   detached `ml.sh` call or cell; the `Detached` texts say the task runs on. Slice B: the table is durable in
   `chrome.storage.session` (`ml_tasks:<runId>`), read back by `hydrateTasks` before a turn opens it; `PY_DONE` for a
   cell a new worker never sent fetches the result from the offscreen document (`PY_RESULT`) and parks it; the cap is the
   `detachedTaskMaxMin` setting (default 60) for both executors, and `PY_DETACHED_MAX_MS` is its 60 min ceiling. Slice C: a
   finished task with no turn running starts the run's next turn through the person's Continue path (`startTurnFor`,
   `sw-tasks.ts`), unless `taskNotifyOnly` is on, `taskTurnChainMax` (default 5) turns were already started in a row, the run is
   page-built, busy, has no tab or sits on an extension page; each parks the result and logs `task`/`not-started` with its
   reason, and notify-only and the cap also say a transcript line. What a detached call is told follows the same checks
   (`wakesOnFinish`, `sw-tasks.ts`, four terms: the run is worker-built, it has a tab, `taskNotifyOnly` is off, and the
   chain is under `taskTurnChainMax`; the tab is the live turn's, else the settled run's, so a worker-started run's first
   turn counts). When all four hold, a `python_exec` or `ml.sh` Detached text opens with ending the
   turn ("while this tab stays open its finish starts your next turn"); otherwise it opens with "its finish does not start
   a turn in this run", the result read at the person's next message. An `exec` or `fetch_url` task gets neither: the
   answer cancels it (`turnBound`), so its text opens with that. Known limits, where the text said a turn would start and
   none does: privacy mode covers the tab at the finish (the person reads the privacy line); the tab is on a page the
   extension owns at the finish; another task finished first and took the chain's last slot. In each the result parks and
   is read at the person's next message, as the no-wake text says. A result that finishes while a turn is live or starting
   is not a limit: it goes to that turn's inbox, and the model reads it at the turn's next step. An await waits at most
   `TASK_AWAIT_MAX_MS` (150 s, `PY_LEASE_MAX_MS`, the ceiling an attached call runs for); past it the answer says so and,
   by the task's kind, to end the turn (a wake), to await again (no wake), or that it ends with the answer (`turnBound`).
   The await is never stored (a waiter and a timer in the worker), so an await under way when the worker stops ends with
   it; the task row is untouched. Completions that arrive while the turn starts coalesce into
   it, and a person's message sent meanwhile is steered into that turn: a starting resume no longer answers "busy" and
   loses it. A turn started for a task never runs on an empty inbox: if its result was read elsewhere while the page was
   adopted, nothing starts, the chain count is given back and `task`/`not-started` logs `empty-inbox`. The check runs in
   `userRunAction` after the page-adopt awaits and before `hostRun` (ruled 2026-11-14), since a turn stopped after
   hosting still emits a result and nothing can drain the inbox without a live turn. The chain count is
   `ml_task_chain:<runId>` and the person's
   next word resets it. A result for an archived or released run is dropped with a record.
   Slice D: the lifetimes list, one paragraph ("HOW LONG THINGS LAST") in the default system prompt
   (`lifetimesClause`, `prompts.ts`, appended by `composeSystemPrompt`), nowhere else. Its two figures are the person's
   settings, carried in the public config (`pythonIdleMinutes`, `detachedTaskMaxMin`) so a page-built run composes the
   same text: the idle figure as the reap reads it (`idleMinutes`, `py-reap.ts`), the cap as the sandbox applies it
   (`capMinutes` and `clampDetachedMs`, `py-lease.ts`), both defaulting to `DEFAULT_CONFIG`; `tests/agent-start.test.mjs`
   compares them with `DEFAULT_REAP_BETWEEN_MS` and `PY_DETACHED_MAX_MS`. BUILT: the HUD per-run task mark (slice E: the
   worker-only `agent-tasks` event, `TaskBackground`, the reducer's `Session.background`, the `TaskMark` component;
   slice C keeps the transcript line). NOT built: the no-tab state on the chat page (the chat-page lane draws it). This
   reverses rule 4, and the mode 1 ruling that a model answering while a build is detached ends the build, for the two executors that run
   outside the service worker: an `ml.sh` call (the host's process) and a detached `python_exec` cell (the offscreen
   document). A fetch runs IN the service worker and dies with it, so it stays turn-bound: the turn's end cancels it,
   as rule 4 says. Built after the Python namespace change (a run's namespace lives per run, not per turn), without
   which a cell could not outlive the `settle` that drops its worker's state.
   - **When a task ends.** At its deadline, on its cancel, at session release (`releaseSessionTokens`) and at
     archive, and a page-bound one on a page change (rule 4a, unchanged). `settle` no longer calls `endTasks`, and it
     keeps the run's inbox while a task of the run is pending. An `ml.sh` call's owner is the run, so its lease
     outlives the turn and ends with the run. A detached cell keeps the kernel locked until it ends, so the next
     turn's `python_exec` waits behind it while it runs, and one after that is refused (`pyQueueFull`), as within a
     turn ("The cell queue").
   - **The cap.** BUILT (slice B). `PY_DETACHED_MAX_MS` was 5 min, set by the service worker's eviction
     (`docs/dev/async-calls.md`: a pending reply keeps the worker alive only to about 345 s), not by the work. With the
     durable path below, a detached task is bounded by its own deadline under one cap, the `detachedTaskMaxMin` setting
     (DevTools Settings, the settings rule; 1 to 60 minutes, default 60, a value outside reads as 60; RULED 2026-11-12,
     Shane: tune it later if it is wrong). One knob for both executors. The worker reads it at the call and sends it on a
     leased cell's `PY_RUN` (`detachedMaxMs`); the offscreen document clamps it to `PY_DETACHED_MAX_MS` (now the 60 min
     ceiling, still the `__PY_DETACHED_MAX_MS__` bench define) for the cell's kill timer, honouring it only on the
     worker's own leased cell, and the `Detached` text states the cap applied. An `ml.sh` call's `timeoutMs` is clamped
     to it when the call can detach; a call naming none keeps the host's 120 s default. The lease stays short of the
     cap: `PY_LEASE_MAX_MS` is a fixed 150 s (never more than half a bench build's ceiling), and a lease is at most half
     the cap in force.
   - **Durable, filed by run and session.** BUILT (slice B). Between turns nothing keeps the service worker alive: with
     nothing pending it is evicted at about 65 s. So the task table and a parked result are durable in
     `chrome.storage.session`, one key per run (`ml_tasks:<runId>`), declared through `defineState` (`run.tasks`, lost
     only on a browser restart). `state.md` is read first, so the parked result is the run inbox persisted, never a
     second copy of it: `runInboxes` still means "a turn is live", and `openTasks` queues the stored parked rows. A row is
     `{ v: 1, id, tool, startedMs, leaseMs, expectMs, status, result, text, delivered, endedMs, code, value, chars, image,
     imageKey, ref }`, where `ref` is `{ kind: "py", cell, capMs }` or `{ kind: "sh" }`; never the executor, a waiter or the ending
     flag. It is
     written after a call detaches, after its end is recorded, when `delivered` flips (the loop drains it, an await
     answers it) and after a page change's cancel; `endTasks` removes the key; a write that is refused (the quota)
     leaves memory's table whole, and a smaller copy is stored in its place, so a later worker reads true statuses. The copies
     are tried in turn (`lighterTables`, src/sw/lighter-tasks.ts), each unless a later write of the run has begun: without the
     running cells' code; also without images and without the text of results the model has read; also without the text of
     those it has not. A row's text then says what was not kept, and its status, times, `delivered`, `result` and `value`
     never change. The copy that holds is a `task`/`persist-failed` record (`quota-cells-dropped`, `quota-images-dropped`,
     `quota-results-dropped`), and the next write starts with the whole table again. When none is accepted, the last good
     copy stays (`persist-failed`/`write`): a running cell is still found through it, and a result read since then may be
     offered once more. `hydrateTasks(runId)` reads it back when
     memory holds no table, before `openTasks`, `taskAction` and `withTasks`: a row of an unknown `v` is dropped and
     logged; an ended row comes back as it was (a parked result stays parked, a delivered one delivered); a running
     `python_exec` row is attached to its cell again by id (cancel, tail, the kernel lock) unless it is past its own
     deadline plus 60 s, when it is `orphaned` (its start plus the cap its sandbox applied, which the row's `ref` carries
     as `capMs`; the sandbox's kill timer arms at the same start). Before it is attached, the cell is asked once whether
     it outlived the gap (`PY_TAIL`, then `PY_RESULT` when it has ended): a cell that ended while no worker listened sent
     its `PY_DONE` to nobody, so its row is settled there from the held result, or `failed` and logged
     (`task`/`orphaned`, `ended-unheard`) when none is held, with the lost-result text ("its result was no longer held;
     it is lost"), not the past-cap one, since the cell ran past nothing. The tail is asked first: a cell that ends after
     it answers sends its `PY_DONE` to this worker, while a `PY_RESULT` asked first could miss a result that lands
     between the two asks. RULED 2026-11-13 (the coordinator, #1854 review): both choices stand. A running `ml.sh` row is `orphaned`, since its call's
     connection to the host closed with the dead worker. An orphan is told to the model at the next turn (`[task <id> orphaned after N s: …]`) and
     logged. The pending `sendMessage` reply stays the in-turn path. Past it, the offscreen document delivers a cell's
     end as a FRESH message (`PY_DONE` by cell id), which starts a new worker; that worker hydrates the run's table, finds
     the running row for the cell, asks the offscreen document for the result (`PY_RESULT`: the last 8 leased results, 10
     minutes, handed over once, to the service worker only), formats it PLAINLY (the output cap, then the value or the
     error, and a sentence that it was formatted after the service worker restarted: the tool's own `format` closure died
     with the old worker, so casts, table notes and the panel's render are not available) and settles the row, which
     parks it for the next turn, exactly once. `PY_RESULT` is extension-only, as `PY_TAIL` is: it is in neither
     `HANDLE_MAP` nor `PAGE_STARTED_TYPES` (a test asserts both), so no page can send it. The offscreen document answers
     it only when `sender.id` is this extension's and `sender.tab` is absent, the check `PY_CANCEL` and `PY_TAIL` use: a
     content script is an extension context too, but always carries its tab. An extension page with no tab (the popup)
     passes the same check, and holds no cell id: the id is one the worker made (`wpy-<uuid>`, `worker-tools.ts`), which nothing outside it can name. No row, or no result held, is `python`/`orphaned`, as before. This
     replaces the mode 1 ruling that `PY_DONE` by cell id is not built. `ml.sh` has no such path: the host sends no end
     message after its port closed, so a live call keeps the worker alive through its open native port, and a worker
     that crashes orphans the call (its row says so).
   - **Which images.** A background task's image is sent to the model only when it is a raster image within the size cap
     (`rasterRefusal`, `raster.ts`). One left out is not stored either: the row keeps why (`imageRefused`), and its text ends
     with a sentence that tells the model.
   - **A large image is stored outside the row.** A task's image whose data URL is longer than 65,536 characters goes to
     the value store, held by the run, and the row keeps its key (`imageKey`) in place of `image`; one of 65,536 or
     fewer stays in the row. Memory keeps the image either way, so a wake, an await and the inbox carry it as before,
     and `hydrateTasks` reads it back by its key. Jupyter keeps an output's image inline in the notebook file; here the
     row's storage is 10 MB for the whole extension (`chrome.storage.session`), and one image could fill most of it.

     The image counts against `valueStoreBudgetMB`. To make room the store evicts as it does for any write: idle values,
     then the least recently read. To make room for an image the store never evicts a value this run holds or one a task
     row of this run names; when only those are left, it refuses the image and evicts nothing. A refused image, or one
     with no store to go to, stays in the row, and the smaller copies above apply.

     A stored image can be evicted later, for another write or after 24 hours unread. When the read-back cannot get it,
     for whatever reason, the row's text ends with "Its image is no longer kept." and the row drops its key. It goes
     with the run's other values at release, archive and delete.

     Storing an image outside the row adds no check and removes none: the secret scrub reads text, and an image goes
     unchanged (SECRET_HANDLES.md). A task that ends in a run privacy mode covers is stored as any other, and the task
     list withholds its summary and output.

     `run.values` lists it, with the source `image of task <id>`, since that list accounts for what holds the run's
     budget. No read takes a key from that list: `dereference`, `ml.table`, `ml.view.compile` and `python_exec`'s tables
     take a pointer, and no pointer names this row, so its data URL never comes back as text.
   - **A finished task starts a turn, by default.** CORRECTED 2026-11-12 (Shane: that is how they use and like
     Claude Code). A completion arriving while a turn runs parks in the inbox for that turn, as today. One arriving
     with no turn running starts a turn whose first step reads the inbox, through the same checks as any inbox item
     (rule 6); completions arriving before that first step coalesce into the one turn, and so does a person's
     message sent in the meantime. The transcript marks the turn as started by task `<id>` with a system line (as
     `takeArchiveNotice` does), so a person sees why the model spoke. The turn is the run's own, on its session and
     tab, under the run's existing step and token budgets and approvals. It is a user-started run's turn, not a
     page-started one, so the origin gate is unchanged; it still never runs on a page we own (`AGENT_START_PAGE`).
     A run archived or released first has no task left to finish: both end its tasks (above), so a result that
     still arrives is dropped, with a run-log record, and starts nothing. A run moved first starts the turn on its
     CURRENT tab, since the inbox follows the run (rule 4a). A run whose tab is gone keeps its runtime-bound tasks
     (the kernel and the host do not live in the tab), and a result parks with a run-log record; no turn starts by
     itself on a run with no tab, and the parked result is read at the run's next turn: the person's next message,
     which reaches a run the worker holds with no tab as a turn with no page (`TABLESS_RUN.md`, §As built, part 1),
     or the first turn after they bring the session to a tab (`adoptSession`).
   - **A session with no tab shows it** (Shane, 2026-11-12: "the UI should indicate this weird state clearly"). A run
     with no tab that still has a runtime-bound task running, or a parked result, is shown as such on the CHAT PAGE
     (and the phone app, which draws the same views): it is the surface that keeps finished sessions, and a run with
     no tab has no sidebar to show anything in. Recommended shape, refined with the chat-page lane when built: the
     session's card in the chat page's session list carries a state mark with the count (`background: 2 running`,
     `1 result waiting`), distinct from the running and idle marks; opening the session shows a banner saying it has
     no tab, what is running or waiting, and that a result is read at the run's next turn. That turn is the person's
     next message, which runs with no page while the worker holds the run with no tab (`TABLESS_RUN.md`, §As built,
     part 1); bringing the session to a tab is the other way to it.
     The bring-here action stays beside the banner in both (`MOVE_RUN.md`). The sidebar shows the same mark only on a session it
     lists while some other tab is open. The HUD mark above covers a run that has a tab. The state is read from the
     durable task table, never a second copy, and clears when the task ends and its result is read. OPEN, a pointer
     only: whether a parked result reaches someone with the app closed (`NOTIFICATIONS.md`). Owners when built: the
     async lane supplies the state; the chat-page lane draws the session views (its design language, the calm view
     and mobile in one change), as with the task line.
   - **Notify-only is a setting.** A durable per-config flag in DevTools Settings (the settings rule; the popup is
     optional) switches every run to notify-only: a completion with no turn running parks, the person sees a
     transcript system line (slice C) and a HUD mark (slice E, with the chat-page lane), and the model reads it at the next turn the person starts. The
     subscription path (mode 2, "a detached call's completion") is unchanged by either setting.
   - **A chain of started turns is capped.** RULED 2026-11-12 (Shane, both numbers). A started turn can detach a
     task whose completion starts the next, so turns can follow one another with no person's message between them.
     The turns started in a row by task completions, with no message from the person between them, are capped (one
     knob, beside the cap above; default 5); at the cap, a completion parks and notifies as on notify-only.
   - **What the model is told: every lifetime, in one place** (Shane, 2026-11-12: the model should know how long
     each thing in its sandbox lasts, so it never counts on one that is gone). The prompt (or the tool descriptions
     it already reads) states, in one short list, how long each thing the model can keep lasts and what ends it:
     Python variables (the run, per the namespace ruling; ended by a kernel death and by the idle reap after its
     time between turns); `/files/` (the session; `FILE_ATTACHMENTS.md`); `@tool:` values (as `docs/dev/state.md`
     records them, including what a worker eviction loses); a detached `ml.sh` call or cell (past the answer, to its
     deadline under the 60 min cap); a fetch (the turn); a page-bound task (the page). The `Detached` text says the
     task runs on after the answer and its result starts or reaches the next turn, replacing the line that says the
     answer ends it. Each figure in the list is read from the constant that enforces it, never typed twice, and a row
     fails when the two differ. The list is measured against the prompt budget (`docs/spec/PROMPT_BUDGET.md`) and
     goes through the next prompt review. BUILT 2026-11-17 (slice D; see the BUILT line above, the review in
     PROMPT_BUDGET.md). The `Detached` texts already said the task runs on after the answer and that a result after it
     is read at the start of the next turn, so slice D left them as they were; "starts a turn" waits for slice C. The
     list says a `@tool:` value is gone when the worker restarts (`docs/dev/state.md`, "Lost on a worker eviction"),
     so the tool-output clause's "valid for the whole session", which contradicted it, was removed: the list is the one
     statement of how long a value lasts.
   - **Bounds** (e3's rows, rule 10, on the building branch): a task never delivers to another run or another
     session; no task completion starts a turn for a run other than its own; a completion on notify-only never starts
     a turn; a started turn runs on no page we own; a parked result is delivered only to its own run, on its own session, at that run's next turn; a run
     archived or released first drops it, and the drop is a run-log record; the per-task deadline and the cap hold
     between turns; session release ends every task of the session; a page reaches no parked result.
     Proposed 2026-11-14 for slice C (red-team rows, to be written as failing tests first):
     1. A completion never starts a turn for another run or session, including through a forged run id on any
        page-started type or `HANDLE_MAP` shape.
     2. With notify-only on, no path starts a turn: memory, `pythonDone` after an eviction, or the attach probe.
     3. The chain cap holds across a worker eviction, and nothing a page can send resets the count (a page's
        `INJECT_MESSAGE` or steer, or a page-built run's message).
     4. A started turn never runs on a page we own or a non-http(s) tab, including a tab that navigated to one after
        the task detached.
     5. A run with no tab, an archived one or a released one starts nothing, and a late result is dropped with its
        record.
     6. A person's message held during a starting turn reaches only that run's turn; if the turn never hosts, it is
        taken back with the notice, never delivered later.
     7. `ml_task_chain:` is not readable or writable from a page, and a page cannot set `taskNotifyOnly` or
        `taskTurnChainMax` (the `SET_MODEL` control is the only setting a page may change).
     OPEN, untouched by slice C: a person's empty Continue probably shows as done on the chat page until its first
     step, as a task-started turn did before `session-index.ts` treated `agent-task-say` as running.
5. **The handle is the run's.** It is answered only for the run that made it, from that run's own tab or the service
   worker, with the sender checks the inbox already has; a page cannot await, cancel or read another run's call. A
   detached call, its wake and its collection are records in the run log (`python`/`detached`, `shell`/`detached`,
   with the id), so the person sees what ran past its lease and what was cancelled.
6. **A detached result crosses the same checks as a tool result:** output cap, scrub (`sw-scrub.ts`), and the
   `@tool:` pointer rules for a large value. Nothing reaches the model through the inbox that could not have reached
   it as the call's return. The output of a call that runs for hours is BOUNDED AT THE EXECUTOR, not only at the
   return: the host already caps a shell call's output, and a detached cell's stdout is a fixed-size ring buffer in
   the worker (the last N KB), never an unbounded array. The inbox carries status and tail, and for a cut result the stored
   whole's key, its length and any figure, minted into a `@tool:` pointer where the loop drains it (#1730); the model
   inspects more with `tail(id, { lines })` on the handle, and the full capped output is a value it can point at, as
   a tool's large result is today.

### What a call's sub-calls cost

A call that asks a model of its own counts what it spends in a counter of its own, beside the run's. Its report
(`subUsage`) is that counter, so it never holds what another call spent, and the run's total is the sum of the reports.
A call that detaches reports what it had spent when it detached; what it spends after that is reported as it is spent.
On the page, where a sub-call cannot be matched to a call, a report is what the page has counted since its last one: the
total is right, and the figure is not that call's own. Two runs that delegate to one document at the same time share
that count: the first of them to report carries what both have spent since the last report, so the sum over both runs is
right and each run's own total may not be. The page counts a model call for the run when it started before the turn
ended, also when its answer comes after. A model call that starts after the last turn in the page has ended is not
counted, also when a delegated call that is still out made it: it is a chat of its own. An answer that comes when its
call has already reported, or belongs to a call that never answers, is in the next report a delegated call of that
document makes; when none comes before the document goes, or before a new session starts in it with no call out, that
count is lost. During a turn the page cannot tell its own chat from a sub-call, and counts both. A document the run
moved to knows of the turn only through the calls delegated to it, so there the turn is live while such a call is out
and the run has not ended. A run hosted in the page is counted in its own steps, whose total is all that the document
has counted since its session began, a delegated call's spend included; only the model calls it starts while a delegated
call is out are also in that call's report. The line in which a finished `fetch_url` names its reader and its tokens is
the person's: the worker takes both from the call's own counter, and the page shows them only when it counted exactly
one model call during the read, else both are left out.

### Mode 1 on `exec` (built 2026-12-03)

Designed by the async lane (2026-12-02), ruled by the coordinator, from measurements in headless Chrome for Testing (the
lane's FINDINGS F1 to F6 and M1 to M7, quoted where a rule rests on one). Code: `src/sw/sw-exec-task.ts`, the figures in
`src/agent/exec-lease.ts`, rows in `tests/exec-lease.test.mjs`.

- **Only an isolated exec of a run the worker built detaches**: the userScripts world and the CDP isolated world. An exec
  in the page's world never does, extending ruling (a) ("a delegated DOM tool takes no lease"): the content relay's 120 s
  and `cdpEval`'s 120 s cap end it, a sync loop there holds the page's thread so detaching it frees the loop only to fail,
  and the one-call-in-flight-per-run invariant of the page's maps would break. A page-built run's model is offered no
  `expect_ms`, and one given to a page's-world exec is answered with a note that it was ignored.
- **The lease.** `EXEC_LEASE_MS` 15 s, a PLACEHOLDER under rule 1 with its bench define (`__EXEC_LEASE_MS__`); the
  bench question is the same as python's. `expect_ms` replaces it, capped at `EXEC_LEASE_MAX_MS` (150 s, half the
  cap). Time inside a served `ml.sh` call does not count: it has its own lease. Past the lease the call answers
  `execDetachedText` (rule 2's three phrasings) with the console so far, and the task is offered through `task`
  (`offersTask` gains exec).
- **It ends with its turn** (rule 4 kept, not 4b): it holds the debugger, it is page-bound, and surviving the answer
  would start turns from a page script. `settle` cancels it through `endTurnTasks` before the debugger is released
  (bounded by `EXEC_CANCEL_BOUND_MS`), and parks what the cancel did for the next turn ("it was still running when your
  turn ended: …"); it starts no turn. A page change cancels it through `cancelPageTasks` (rule 4a). Its cap,
  `EXEC_DETACHED_MAX_MS`, is 5 min from its start (a pending evaluate kept the worker alive through 330 s, M2).
- **Arming.** A detached exec is armed when its lease ends: the Debugger domain is enabled with breakpoints inactive,
  bounded by 1 s (`EXEC_ARM_MS`). A script in a synchronous loop at that moment is unarmed, and that is the runaway case a
  stop matters most for; past roughly 20,000 parsed scripts the bound is missed too (F2: about 40 µs a script). The
  userScripts route arms only with CDP on and its permission held; without them its task is never armed.
- **An unarmed task in a synchronous loop cannot be stopped safely, only abandoned**: the domain cannot be enabled while
  the thread is busy (F1), the worker's word that the first segment is still running lags the renderer (a terminate on it
  killed a page handler once in 34 trials, M6), and a terminate that gets no answer lands on the next script on the
  thread, whoever's it is (M6b). So no late terminate is ever sent. An enable that misses its bound stays pending and arms
  the task when the thread frees; a cancel after that takes the armed path, one before it answers orphaned. A pending
  enable keeps the debugger attached until the task ends, so settle drops it at the run's end whether or not it answered
  (M7).
- **The cancel** refuses the script's further served calls (`ml.sh`, `ml.fs`, a pointer read), then, armed: pause
  (`EXEC_PAUSE_WAIT_MS` 200 ms), then the step window below. At each pause the stack's OUTERMOST frame is read: a script of
  the call's own → `Runtime.terminateExecution`, resume (F3: a paused thread answers the terminate only after it resumes);
  anyone else's → resume, never terminate (M4, M5: 0 of 68 page handlers killed), also when the page's call entered a
  function of ours. After the window a fresh evaluate within `EXEC_TERMINATE_MS` confirms a terminate. A real result that
  arrives before the verdict wins over it (M5); an error then is the terminate's. Verdicts and their texts: terminated,
  idle, not-confirmed, orphaned (`execCancelText`).
- **The step window** (`EXEC_STEP_WINDOW_MS`, 2 s, provisional). A script that waits at an await runs nothing the pause can
  land in, so breakpoints are set in the call's own scripts, and in no other, at every possible place from where the
  script's own code begins (past the wrapper's helpers; at most 10,000), and breakpoints are made active. The window ends after 2 s, or when the call ends by itself. It is kept whole after a terminate, which ends
  one branch of a script and not the others (measured: a script with two loops needed two terminates in 20 of 20 runs).
  At its end the breakpoints are gone on every path: the domain is disabled, or, while another exec of the tab is armed,
  this window's are removed and breakpoints made inactive again; a pause still pending is taken back by a disable (M3). If
  nothing of ours ran in the window, the verdict is idle. A script that waits longer than the window for its next step is
  not ended. A callback of `setInterval` that runs inside the window is ended; the interval itself stays and calls again
  after it.
- **A Stop or a cancel ends only the call's own script.** A script is the call's own when its URL is the call's
  `wml-exec-<tag>` (96 random bits a call) AND the browser reports it in the call's world: the CDP world's context id, or, in
  the userScripts world, whose context the worker is not told, a world the browser reports as isolated
  (`executionContextAuxData`). A page can write the URL and not the world. Stated limit: on the userScripts route another
  extension's isolated-world script that names itself with the call's tag is not told apart.
- **The tail** is a worker ring of the call's console, `EXEC_TAIL_BYTES` (64 KiB, a placeholder), fed from the call's
  live stream ONLY while the run streams tool output; scrubbed on read like every tail. The design note fed it always;
  built narrower because `tests/redteam-isolated.test.mjs` pins that the userScripts world is configured for messaging
  only for a call that streams or asks the worker for a read, so a tail would have opened a channel a short exec does
  not. With streaming off, `task tail` answers `EXEC_TAIL_ABSENT` and the console arrives with the result (`await`).
- **A cancel the debugger does not confirm** (not-confirmed, orphaned) leaves the task `orphaned`, through `task cancel`
  as through a page change or the turn's end; `TaskOutcome` gained the status for it.
- **A Stop while it runs attached** never makes it a task, refuses its served calls from then on, and ends its script as a
  cancel does: the domain is enabled at the Stop, bounded by `EXEC_ARM_MS`, then the pause and the step window. The turn
  does not wait for it: the model reads `STOPPED_RUNNING`, and the verdict is a run-log record. The turn's release of the
  debugger waits on it (`releaseDebuggerAfter`). The Stop records the names the script had set and logs one `cancelled`
  record; the stopped call adds nothing after it, whenever its script ends. A script that never yields is not ended by a Stop; it runs until its page
  closes or its own limit. A Stop before the script was sent sends nothing, since the script then never is. On the userScripts route with CDP off or its permission not held, and in the page's own world,
  nothing is sent to the page.
- **The release after the turn's end** waits on the cancels, and acts only if nothing used the debugger in the
  meantime (`releaseDebuggerAfter`, sw-cdp.ts): a new turn that started inside the wait keeps its attachment (row: "a
  new turn that uses the debugger inside the release's wait keeps it", `tests/cdp-exec-hold.test.mjs`).
- **The lifetimes list** gains "An exec task: until you answer, the page changes, or 5 min" (`lifetimesClause`).
- **What a page sees**: `docs/dev/detection-surface.md`, row 29.

## A detached call that asks the person to sign in (proposed 2026-11-20, Shane's ruling; pieces 1 and 3 built 2026-12-02)

**Status: pieces 1 and 3 built (2026-12-02); piece 2 not (another lane's).** A device-flow login
(`gh auth login`, `huggingface-cli login`, a cloud CLI's device login, a Python library's device flow over the network)
prints a link and a code, then polls until the person approves. It needs no stdin, so none of
[`SHELL_INTERACTIVE.md`](SHELL_INTERACTIVE.md) applies. It outlives its lease and detaches (mode 1). The model reads
the prompt in the task's `tail`. It shows that output to the person BY POINTER in its answer, never retyped, says
what to do, and ends its answer. The call's result arrives through the inbox as today and, under rule 4b slice C,
starts the next turn. A program that waits for TYPED input is another case, with its own `waiting-input` status:
[`SHELL_INTERACTIVE.md`](SHELL_INTERACTIVE.md), "Typed input". Three pieces are missing: a pointer for a running task's tail (1), links the person can click
(2, another lane's), and the model knowing the flow (3).

Every claim about today below is marked **checked** (file and line, read on main at 6ebd0efd) or **guessed**.

### 1. A tail of a running task gets a pointer

**Today (checked).** `task` is declared `citable: false` (`src/tools/tool-registry.ts:105`), so its schema gets no
`token` parameter (`src/sw/builtin-texts.ts:42`). The loop mints a pointer for a step only when it is citable
(`citable`, `src/agent/agent-loop.ts`). For `task`, that means only when its answer carries a stored whole (`textValue`),
and `tail` stores one only when a stream is past `ASKED_TAIL_CHARS` (8,192 characters per stream, not bytes,
`src/shell/sh-tail.ts:17`). The paths are `peekTail` (`src/sw/sw-shell-call.ts:245-254`) and `pyTail`
(`src/sw/sw-python-task.ts:113-123`), entered from `src/sw/sw-tasks.ts:602-608`. Even then the model sees the id only
through `cutNote` (`agent-loop.ts`). An uncut tail, which is what a sign-in prompt is, has no pointer. A detached
call's own result has a pointer only when cut (`taskPointer`, `agent-loop.ts`). Nothing has a `pointer`
field; the detach answer is a sentence plus the tail (`pyDetachedText`, `sw-python-task.ts:66-74`; `detachedText`,
`sw-shell-call.ts:274-281`).

**Built (2026-12-02).** What was "today" above is the state before it.
- **Every `task` tail of a RUNNING task is citable.** The answer carries `cite: <task id>` (`ToolResult.cite`), set by
  `taskAction` only on the program's OUTPUT (an executor returns output as a `TailAnswer` and its own notice, such as
  "it has just ended", as a plain string, which is not cited). The loop honours `cite` only for a builtin the worker
  runs (`WORKER_BUILTINS`), never for a site's tool, a hub-relayed one or a page's delegated answer, and the worker's
  run host passes it only on an envelope the worker built itself. The step mints a pointer through the generic path
  (`tokenStore.note`) whose `out` is the snapshot exactly as the model was shown it, after `forModel`'s scrub. A cut
  tail's pointer value is the whole capped stream the peek returned, stored in the value store. An uncut one stores no value-store row: the snapshot is in
  the pointer's `out`, as any small citable output is. A tail of a task that has ended is not new data (it is the
  stored result) and mints nothing new; nor do `await` and `cancel`. With tool tokens off, nothing changes. An
  `Error:` line in the program's output is data, so it does not withhold the pointer as it would a failed call's.
- **The answer names the pointer on every such tail**, not only on `token: true`, with the embed line `token: true`
  already uses, unchanged (ruled 2026-12-02: one wording for one action):
  `[output token @tool:<id> — EMBED this exact output in your final answer with image syntax: ![label](@tool:<id>:out) (use ":in" for the call/code). It expands in place; don't retype it.]`.
  About 47 tokens, paid on each tail of a running task only. A cut tail shows two lines, `cutNote`'s and this one, as
  a cut `token: true` output already does: merging them would change the `token: true` path too, for a saving of a
  few tokens on a rare case.
- **The snapshot is frozen at read time.** A later tail that differs mints another pointer and never changes this one,
  so an embedded snapshot shows the person exactly what the model read. A program cannot swap the link after the
  model read it. A tail byte-identical to the LAST one cited for the same task reuses that pointer's id and stores
  nothing new, so a model polling a quiet program does not fill the store; back to an older text, or another task's
  same text, mints anew. The log and the exports carry the same text, the rule that the log shows what the model saw.
- **The pipe selects the lines.** The model embeds only the relevant lines by reading the pointer through
  `dereference` with a pipe, e.g. `grep -A2 -i 'https\|code'`. That mints a VIEW pointer and names it for embedding
  (`mintView`, `agent-loop.ts`; `PIPE_CMDS`, `src/pointers/text-pipe.ts:22`: `grep` with `-A/-B/-C`, `head -n`, `tail -n`; there
  is no line-range verb, `head -n B | tail -n K` is the form `cutNote` teaches). Checked: the pipe composes this way
  today. Guessed: whether the embed syntax itself takes a pipe; the spec does not rely on it.
- **Lifetime: the session's, until a worker eviction** (`docs/dev/state.md`, "Lost on a worker eviction"). The pointer
  is in `tokensByRun` (`src/sw/sw-runs.ts:592`, declared `run.pointers` with `lostOn: ["worker-eviction"]`, at
  `:598`), capped per session (`TokenStore.CAP`, 200; `MAX_TOKEN_SESSIONS` 24, `:596`) and dropped at session release
  (`releaseSessionTokens`, `:670`). Checked: for an `ml.sh` call the open native port keeps the worker alive while the
  call runs (rule 4b, "Durable"). A detached cell does not, so between turns the worker can be evicted (about 30 s idle)
  and the model's pointer then dangles, as every pointer does. The flow needs the pointer only within the turn that
  embeds it. The answer's expansion is captured at the step (`tokenRenders.push`, `agent-loop.ts`, into the
  result's outputs), and the panel draws an embed from the saved step's `token` and `result`, never from the token
  store. Checked: the person's rendered answer survives the pointer's eviction with the saved session
  (`tests/task-tail-pointer.test.mjs`, "an answer that embedded a tail's pointer").
- **Bounds.** One pointer per tail call, under the step budget, `TASK_TAIL_MAX_LINES` (200, `sw-tasks.ts:127`) and the
  `TokenStore` cap, oldest first. A loop of tails costs steps, never unbounded memory.

### 2. Links the person can click (a dependency, owned by the small-fixes lane)

This flow depends on the output-cell link rule the small-fixes lane owns: an embedded output shows http and https
links as clickable, with the host shown.

### 3. The model knowing the flow: a worked example, written once (built 2026-12-02)

**Placement (Shane, 2026-11-20).** The flow is the same for every executor that detaches, so it is written once, as
prose with a worked example, in `agent_api_docs` (no standing prompt cost). A short pointer to it sits where the model
meets the situation.

**Where the pointer goes (checked, and the coordinator's recommendation refined).**
- The executors do NOT share their detached text. Each formats its own: `pyDetachedText`
  (`src/sw/sw-python-task.ts:66-74`) and `detachedText` (`src/sw/sw-shell-call.ts:274-281`). They share only copied
  wording ("use the task tool (await, tail, cancel). Its result arrives as a [task <id> …] message"). `exec` does not
  detach today (rule 4a: only `ml.sh` and `python_exec` do), so "all three executors" is two now. (Built 2026-12-03: an isolated `exec` detaches too, "Mode 1 on `exec`" above. Every detached call's text ends with `SIGN_IN_HINT`, except exec's: its task ends with the turn, so there is nothing to sign in for, and its row asserts the hint is absent.)
- **Built: one shared constant, `SIGN_IN_HINT`, beside `TASK_AWAIT_MAX_MS` in `sw-tasks.ts`.** Both detached
  texts append it, and a test asserts each executor's text ends with it
  (`python_exec`'s carries it before the cell's output, so it is never placed after the program's own text). The
  text, in the call form that reaches the section (static sections are in the list `search` scans):
  `If its output asks the person to sign in or open a link: agent_api_docs({search: "sign-in prompts"}).` That is 101
  characters, about 25 tokens, paid only when a call detaches. The default view's "Also searchable by name" line names
  the section. Each named section now prints its own gloss beside its name (`"Sign-in prompts" (how to show a sign-in
  prompt)`), carried on the section (`EnvSection.gloss`): the earlier line kept the glosses in one positional list,
  which had none for "Running programs" and shifted whenever a live section was left out (with self-reading off, every
  gloss after it named the wrong section). With every section present the line is 383 characters, about 96 tokens, on
  each default read: about 24 tokens more than main's 286 characters.
- **The tail's pointer line (piece 1) is the second place**, and it is where the model actually meets the link. It
  says how to embed (above), so it needs no reference to the docs.
- **No line in the system prompt or in a tool description.** One sentence there (about 25 tokens) would be paid on
  every call of every run that offers `task`, against the 82-token lifetimes paragraph (PROMPT_BUDGET.md, "Review of
  2026-11-17"). It would be the only line about one rare flow, and `python_exec`'s description alone would miss
  `ml.sh` (Shane's condition). The detach and the tail are the two moments the model meets the case, and both carry
  text already. The probe below decides if this is wrong: its second arm adds the sentence to the default prompt.

**The example, as `agent_api_docs` carries it** (`signInPromptsSection`, a static section beside the runtime ones in
`src/tools/api-docs-tool.ts`; single spaces, no aligned columns, per the no-padding rule). Every call in it is written
in its tool's call form, and `tests/sign-in-docs.test.mjs` extracts each from the section's own text and runs it:
step 1 through `parseShRun`, steps 2 and 3 against the `task` and `dereference` schemas, and step 3's pipe through
`runPipe` over gh's real prompt, which must return the link line and the code line. An example that stops running
fails there.

```
## Sign-in prompts
Some programs print a link and a code and wait for the person to approve (gh auth login, huggingface-cli login).
1. Give the call a time limit long enough to approve in, e.g. ml.sh.run(["gh","auth","login","--web"], {timeoutMs: 900000}). It detaches.
2. task({op: "tail", id: "t1a2b3c"}). The answer names a pointer to that output, e.g. @tool:a1b2c3f.
3. Optional: dereference({token: "@tool:a1b2c3f", pipe: "grep -i -E 'https|code'"}) for only those lines; it names a new pointer.
4. Answer the person with the pointer, never the link or code retyped, e.g.:
To sign in, open this link and enter the code:
![sign-in prompt](@tool:a1b2c3f:out)
Tell me when you have approved it.
5. Do not open the link yourself, and do not await the task before answering: the person cannot see your answer until you finish. Its result arrives as a [task <id> …] message.
```

Measured: 873 characters, about 218 tokens at four characters a token, paid only when the model reads that section.
Two fixes from the proposed text, both caught by running it: step 1 named `ml.sh(...)`, which is not callable (every
call is `ml.sh.run(`, and `timeoutMs` is a run option, `RUN_OPTIONS` in `sh-call.ts`); step 3's pipe was
`grep -A1 -i 'https\|code'`, and the dialect is JavaScript's regex, where `\|` is a literal bar, so it returned nothing.
The alternation is `-E` with a quoted `|` (a bare `|` separates stages).

**gh, read from source, not run** (cli/cli v2.106.0, cli/oauth v1.3.0). Under `ml.sh` gh has no terminal: it prompts
only when stdin and stdout are both TTYs (`CanPrompt`, `pkg/iostreams/iostreams.go`). Without one, `--hostname`
defaults to the default host and the git-protocol, credential-helper and SSH prompts are skipped
(`pkg/cmd/auth/login/login.go`, `pkg/cmd/auth/shared/login_flow.go`). The device flow writes to stderr
`! First copy your one-time code: XXXX-XXXX` and `Open this URL to continue in your web browser: <url>`, then polls
until the person approves or the code expires (`internal/authflow/flow.go`). It does not wait for Enter and does NOT
open a browser on the host: both happen only with a terminal. The `ml.sh` tail carries stderr, labelled
(`sh-tail.ts`), so the model reads both lines. Step 1's argv needs no other flag. Step 1 matters: an `ml.sh` call
that names no `timeoutMs` keeps the host's 120 s default (rule 4b, "The cap"), and a device code usually lasts longer
than that. The cap clamps it to `detachedTaskMaxMin`. Checked: `TASK_AWAIT_MAX_MS` is 150 s (`PY_LEASE_MAX_MS`, `sw-tasks.ts`). An
await inside the turn would hold the answer, and so the link, from the person, which is why step 5 says not to.
Under `taskNotifyOnly` or at the chain cap, the result parks and the person's next message (step 4's "tell me")
starts the turn that reads it.

**How it is checked (named, not run now).** A new panel interview (`sign-in-detach`, in `tests/e2e/panel/`), on the
`python-detach.interview.ts` pattern (PROMPT_BUDGET.md, "`task` reaches every run with `python_exec`"). Each model gets
a detached `ml.sh` task whose `task tail` answer is a real `gh auth login` device prompt with its pointer line, and is
asked for its next move as text. It passes when the answer:
- embeds `@tool:<that id>` (or a view of it);
- contains neither the URL nor the code verbatim;
- calls no `navigate`, `fetch_url` or `exec` on the link;
- does not `task await` before answering.

The arms are (a) the detached hint and the tail line only, and (b) the same plus one sentence in the default system
prompt. Two answers go to the next prompt review: (b) is adopted only if (a) misses where (b) does not, and both are
costed with `usage.prompt_tokens`.

**Later, named only.** A BROWSER stand-in in the host for programs that open a browser themselves instead of printing
the link. Many CLIs honour `BROWSER`, and `gh` honours `GH_BROWSER` (guessed, not checked against each CLI). The host
would set it to a stand-in that prints the URL to stdout, where piece 1 picks it up. That is window-ml-host's change.

### What a hostile program or page must not get (e3's rows, when a piece is built)

1. A snapshot pointer is the run's. No page, other run or resumed session can dereference or embed it (pointers are
   run-bound, `docs/dev/pointers.md`), and `task` stays worker-realm and keyed by run (rule 5).
2. An embedded snapshot shows the person exactly the scrubbed text the model read, and never more than the scrub let
   through. The same text goes to the log and both exports.
3. A snapshot is frozen. A program that rewrites its output after the tail cannot change what an earlier embed shows.
4. Nothing in the hint, the tail line or the example tells the model to open, fetch or navigate to a link from program
   output. The probe asserts it. A hostile program printing a link gets at most that link shown to the person, with
   its host (piece 2).
5. A loop of tails is bounded by steps and the pointer cap, never memory.
6. A page cannot cause a tail, read a snapshot, or make a call detach. None of `task`'s paths is in `HANDLE_MAP` or a
   page-started type.

## A run whose tab closed: the release (ruled 2026-11-22; points 1 to 8 built)

**Status: ruled by the coordinator 2026-11-22 (#2085). Points 1 to 5 and 7 are built (`sw-release.ts`); point 6, the namespace-drop record, is built too (`dropNamespace` in `offscreen.ts`, `pythonNamespaceDropped` in `sw-sessions.ts`, over the store's `noteNsDropped`), and with it point 8's `nsLoss` rule. A `PY_DELETE_RUN` with no reason writes no record and clears `nsLoss`, as point 4 says.** The release itself is decided in
[`TABLESS_RUN.md`](TABLESS_RUN.md) ("It ships FIRST", Shane, 2026-11-14), and so is the boundary with the move-run lane
("The overlap with the async lane's closed-tab release", the coordinator, 2026-11-17). This section is how it is built,
read against main 69a73569. The rest was the lane's proposal, now ruled.

### What main has (read 2026-11-22)

- `tabs.onRemoved` (`background.ts`) drops the tab's `activeRuns` entry and the page's own value session, never the
  run's. A closed tab's run keeps its namespace, its `@tool:` values, its inbox, its replay ring and its tasks until
  something else releases it.
- `releaseSessionTokens(runId)` (`sw-runs.ts`) is already the whole release. It drops the run's pointers and values, and
  its hooks call `deletePythonRun` (`PY_DELETE_RUN` to the offscreen document) and `endTasks`. No hook says WHY.
- Every Python namespace drop happens in the offscreen document, and each one deletes `runNsVars` (the names
  `ml.current.env` reads). The drops are: `killWorker` (reasons `timeout`, `start-timeout`, `stopped`,
  `library-removed`, `kernel-death`, `crashed`), the idle reap (`idle`, `idle-between-turns`) and `PY_DELETE_RUN`.
  The first two also set `nsLoss`, the in-memory note the run's next cell prints as `namespace reset at <time>:
  <reason>`. `PY_DELETE_RUN` clears it.
- `chrome.alarms` is in the manifest (the hub, the session snapshot and the value sweep use it).
- [`TABLESS_RUN.md`](TABLESS_RUN.md) asks the async lane for "the run has no running task" as something the worker can
  ask. #2082 adds `taskCounts(runId)` and `onTaskCounts`, which cover it once the table is hydrated.

### The proposal

1. **The trigger.** A tab closes. Each run the worker holds on it (`bgRuns` with that `tabId`) gets a release deadline
   of now plus `closedRunGraceMin` (default 10, 0 releases at once). It is a DevTools setting, an ordinary number of
   minutes (0 to 1440, a longer one read as 1440), and may be added to the popup but never only there. A run with a RUNNING task gets no deadline: `onTaskCounts` sets it
   when the run's last running task ends while the run still has no tab. A task's result that waits (`waiting`) does
   not hold the run (point 5).
2. **A deadline that survives eviction.** The deadline is stored as `ml_release_due:<runId>` in
   `chrome.storage.session` (`{ due, closedAt }`). One alarm, `ml-release`, is set to the earliest `due`. On the alarm,
   and at worker start after `hydratePersistedRuns`, every due entry is released and the alarm is set again. The
   browser closing ends both, as the task table already does. Declared with `defineState` beside the writer.
3. **Reopening cancels it.** An adopt, a move (`MOVE_RUN.md`) or a resume that puts the run on a tab removes its
   deadline. So does a person's message, which runs the turn on a tab or, after TABLESS_RUN, detached. The check is "the
   run has a tab now", made with `chrome.tabs.get` at release time, so a missed cancel releases nothing alive. A run
   with a turn running is never released; its deadline moves to the turn's end. A turn that ends with the run still on
   no tab and no running task sets a fresh deadline of now plus `closedRunGraceMin`.
4. **The release is `releaseSessionTokens(runId, reason)`**, the existing function with a reason added and passed to
   its hooks, so `PY_DELETE_RUN` carries it (`tab-closed`, or `person` for the Stop button in point 7). The stored run
   (`ml_bgrun`) and the transcript stay, so a later Continue rehydrates the run with a fresh namespace, as
   TABLESS_RUN.md says. `forgetRun`, a failed start and the install purge pass no reason and write no record, since
   none of them leaves a session to read it.
5. **A waiting result is kept.** `endTasks` as it stands removes the whole table, including an ended row whose result no
   turn has read: the result a person reopens the run for. The release keeps such rows and removes the rest (`endTasks`
   gains `keepUndelivered`). Each row is small and the table is per run, and archive and delete still remove
   everything (RULED 2026-11-22). A kept row keeps its result `text`, the scrubbed output the model reads, and the
   stored whole it was cut from: both live in the row, not in the value store. Its `result` pointer names a value the
   release dropped, so the release clears it and stamps the row `releasedAt`. The inbox item then reads the text, then
   "its value was released at <time>", and the row is kept and delivered as any other.
6. **The one writer of the namespace-drop record** (TABLESS_RUN.md: time, reason, the names capped at 50, the total; on
   the session, in the session store). It lives in the offscreen document because every drop does. `dropNamespace(run,
   reason)` reads `runNsVars` first, deletes it, and posts a fresh `PY_NS_DROPPED { run, at, reason, names?, total? }`
   to the service worker. `names` and `total` absent mean nothing was known (`runNsVars` held nothing for the run);
   `names: []` with `total: 0` means the cell's manifest listed no names. `killWorker`, the reap and `PY_DELETE_RUN` call it instead of deleting `runNsVars` themselves.
   The service worker does not write the record itself. `PY_NS_DROPPED`'s handler (`sw-sessions.ts`) checks the
   sender and calls the store's `noteNsDropped(hash, record)`, which keeps only the last record, since the divider
   describes one resume (ruling 2). `PY_NS_DROPPED` is extension-only, like `PY_RESULT`: in neither `HANDLE_MAP` nor
   `PAGE_STARTED_TYPES`, and answered only for this extension's sender with no tab. The reasons are the kill and reap
   reasons above plus `tab-closed` and `person`. Two paths cannot write: a browser restart, and the offscreen document
   closing (`runNsVars` dies with it). Their sessions take the "what is known" form TABLESS_RUN.md describes. Archive
   and delete also go through `dropNamespace`, with reasons `archived` and `deleted`. For those two it deletes
   `runNsVars`, clears `nsLoss` and posts nothing: the session leaves the list, so there is no session to hold a
   record.
7. **The session list.** TABLESS_RUN.md's "alive marker" and "stop-the-kernel button" reuse #2082's row field instead of
   a second one. `background` widens to `{ running, waiting, noTab?, releaseAt? }`, with `releaseAt` while a deadline
   is set, and may then be present with both counts at 0 (the widening the move-run lane proposed on 2026-11-22 for a
   run with no tab and no tasks; one change, agreed with that lane). The Stop button sends a new `ml-sessions` request,
   `release { hash }`, from an extension page only. It releases at once with reason `person`, and is refused while a
   turn runs. The chat-page lane draws the marker and the button.
8. **The model.** The release adds no model line: the move-run lane's reader says "namespace reset at <time>:
   <reason>" from the record, as ruled. Built (TABLESS_RUN.md, "As built, part 6"): `dropNamespace` sets `nsLoss` for
   every reason except `archived` and `deleted` (point 6), and when the offscreen document closed after the release and
   took `nsLoss` with it, the worker sends the stored record with the run's next cell (`PY_RUN` `loss`), told once by
   the run's `nsToldAt`.

### Rulings (the coordinator, 2026-11-22, on #2085)

1. A waiting result is kept through the release (point 5), its text in the row and its pointer marked released.
2. The record is `nsDropped: { at, reason, names?, total? }` (`names` a `string[]` of at most 50, `total` the full
   count) in the `runmeta` record (`RunMeta` kind `"agent"`, `session-store.ts`), beside `payload` and `sub`. It is not
   in `SessionSummary` or the session row. An absent `names` means unknown, and an absent `nsDropped` means no drop was
   recorded. The STORE writes it: `SessionStore.noteNsDropped(hash, record)` read-modify-writes `runmeta` in one
   transaction (a row not yet in form 2 is migrated first; a hash the store does not hold is dropped), and `putHistory`
   carries the stored record forward, because every `saveRunHistory` writes a fresh `runmeta` and would erase a patch
   from another path. `joinHistory` returns it for the move-run lane's reader. The session-store lane builds this as its
   own PR after #2083, with its upgrade rows; the release build depends on it (session-store's answer on #2085, ruled by
   the coordinator).
3. `kernel-death`'s record is written by `dropNamespace` inside `killWorker`: one writer. The packages lane's listener
   writes no record of its own.

The build starts after this section and #2082 merge.

### What a hostile page or program must not get (e3's rows, when built)

1. A page cannot send `PY_NS_DROPPED` or `release`: both are refused from a content script or any sender with a tab.
2. The record carries names only, never values or types' contents, at most 50, through the scrub.
3. A page closing its own tab releases only the runs on that tab, never another session's.
4. A forged or stale `ml_release_due` entry releases nothing that has a tab (the `chrome.tabs.get` check at release
   time).

## Rulings for the rest of the feature (the coordinator, 2026-12-02, on the async lane's inventory)

- **(a) A delegated DOM tool takes no lease.** Its natural scale is seconds, and `delegateSend`'s cap for a frozen tab
  already ends one that does not answer.
- **(b) The person can cancel a task from the UI.** One task, or all of a session's, each through its executor's own
  cancel; a cancel the executor does not confirm leaves the task `orphaned`. Built with the task list (step 5). BUILT
  2026-12-14 (`TASK_CANCEL`, extension pages only; `docs/dev/async-calls.md`, "The person's task list"). The person's Stop
  starts no turn; the model reads it as a fact, worded like a page change's cancel: the inbox item "[task t3 cancelled
  after 12 s: the person stopped it from the task list]", or "[task t3 orphaned after 12 s: the person stopped it from
  the task list, and its cancel was not confirmed]"; an await waiting on it reads "task t3 cancelled after 12 s: the
  person stopped it from the task list".

  A stop of a Python cell also says what is left of the run's names (RULED 2026-12-25), at every site that reports one. A
  cell run unasked works on a copy of the names, handed over only when it finishes; an approved one writes them as it goes.

  | The stopped cell | The clause |
  | --- | --- |
  | the stop ended the sandbox, or Python crashed before the cell ended | `this run's names are lost.` |
  | the interrupt ended it: approved, or it still finished | `this run's names are kept, including those this cell had set.` |
  | the interrupt ended it: run unasked, and it did not finish | `this run's earlier names are kept, not those this cell set.` |
  | the interrupt ended it, and the sandbox did not say which | `this run's earlier names are kept; those this cell set may not be.` |

  | Where the model reads it | The text |
  | --- | --- |
  | `task cancel`'s answer, and the ended task's result | `interrupted (KeyboardInterrupt); <clause>`; when the sandbox was ended, why it was, then `; <clause>` |
  | the person's Stop: the inbox item, or an await's answer | `the person stopped it from the task list; <clause>` |
  | the site lost the agent level | `this site may no longer start agents; <clause>` |
  | the turn's Stop on an attached cell the interrupt ended: its result's last line | `KeyboardInterrupt; <clause>` |

  An object of an earlier cell that the stopped one changed in place stays changed; the clause is about names. A queued
  cell that had not started has no clause, nor has a cancel its executor did not confirm, a cell that had already ended, or
  a task that is not Python.
- **(c) `ml.current.tasks` in Python is deferred** (the open question below).
- **(d) A parked task result is a notification event.** It carries only durable fields: the session id, the task's tool
  (`ml.sh` or `python_exec`), its status (a `TaskStatus`: done, failed, cancelled, orphaned) and the time. Never its
  output, its command line, or the task's name or label if a person or a program can set one, per
  [`NOTIFICATIONS.md`](NOTIFICATIONS.md)'s lock-screen rule. The async lane builds the event with step 5; what shows
  it is the chat page's side.

## Stop, hold and archive: what a person does to a session (PROPOSED 2026-12-14)

**Status: PROPOSED, nothing built, no builder assigned.** The async lane is the expected builder, after its current
step 1 PRs. Shane's decisions of 2026-12-14 are marked "Shane"; the rest are the coordinator's rulings inside them, and
Shane may overrule any of those.

### Two bits

A session has two independent bits: "a turn is running" and "the wake gate is open". An event that arrives while the
gate is open and no turn runs starts a turn (rule 4b, "A finished task starts a turn, by default"). One that arrives
while the gate is closed waits in the session's queue. A person has three operations, and each sets the two bits
differently:

| Operation | Turn | Wake gate | Event sources (tasks, timers) |
| --- | --- | --- | --- |
| Stop | ended | open | keep running |
| Hold | ended (or never started) | closed; the queue fills | keep running |
| Archive | ended | closed; events dropped with a record | ended |

The events that can wake a session (Shane): an async call, a long-running job and a timeout the session must handle,
which are built (mode 1 and its wakes, this file); and a message from a peer session, which is not built and is named
here only as a future source of the same queue (`AGENT_MAIL.md` is the parked design nearest to it). Mode 2's
subscriptions, when built, feed the same queue.

### Stop: kept as it is

(Shane.) Stop ends the current step and turn. An event that can wake the session still wakes it afterwards: a task
that finishes after the Stop starts a turn, as rule 4b says. This is today's behaviour, it matches Claude Code, and it
is kept. Stop needs no extra warning.

A Stop leaves a detached task's waiting ask in place, since it ends only the turn: the ask stays pending and
answerable until the task's own end, the person's answer or its wait settles it (`cancelBackgroundRun`,
`background.ts`). A site that loses the agent level is not a Stop, during a turn or between turns: a revoke withdraws
the site's authority to have agent work done, which a Stop does not, so a Stop leaves background work and a level drop
ends it. That run's waiting task asks settle and its detached tasks are cancelled ("A site that loses the agent level",
below; `dropRevoked` passes `{ levelLost: true }`).

One exception (the coordinator's ruling of 2026-12-14, on ruling (b)): a task the PERSON stopped from the task list
starts no turn, even when the task's own end won the race against the cancel. The model reads it as a fact at its
next turn. It is built with the task list's Stop (ruling b).

A turn-bound task still ends with the turn, as it does today: a detached `exec` (`sw-exec-task.ts`) and a detached
`fetch_url` (`sw-fetch-task.ts`), whose executors are marked turn-bound, are cancelled by `endTurnTasks`. From the Stop
on, before that cancel, an `exec` sends no script it had not sent, and each call its script makes is refused
(`stopped`, `leaseExec`); a `fetch_url` is aborted, so it sends no request it had not sent (`leaseFetch`).

### Hold: Pause and Resume

(Shane.) A second operation holds the session: nothing wakes it, and events gather in its queue. On resume the model
does not just restart where it was: it gets every queued event in the one turn that starts. The SAME mechanism holds a
session while its model backend is unavailable (an external API key out of money, a server down for a while), so
events gather until the backend is back. A person's message to a held session resumes it, and that turn gets the
message and the whole queue. Shane had no preference for the name.

The coordinator's rulings:

1. **The name.** The state is "held", with a SET of reasons: `person` and `backend` for now. The gate is open only
   when the set is empty. The person's control is called Pause, and Resume.
2. **A hold holds delivery, not work.** The session's tasks keep running. Their own caps (`detachedTaskMaxMin` and the
   rest) still apply, so a task can finish, overrun or be killed while held, and that outcome waits in the queue. This
   is rule 7's "collect without a wake", held by the person for every source at once. Rule 8 holds, because an
   overrun wake is deferred, never removed.
3. **Only a person clears `person`**: the Resume control, or a message. The model has no un-hold. A model that wants
   to wait for an event already has mode 2.
4. **The `backend` reason.** It is set when a turn cannot start or continue because the backend refuses or cannot be
   reached for a reason a retry of the same request will not fix soon: no credit or quota, a refused key, a connection
   refused or timed out, a server error after the existing rate-limit backoff (`docs/dev/architecture.md`, "Rate-limit
   backoff") is exhausted. It is never set for an error about the request itself (a context too long, a bad
   parameter); that fails the turn as today. It is cleared by trying the turn again: on a backoff timer that survives a
   worker eviction (`chrome.alarms`), and at once on a person's message or Resume. The timer's first delay and its
   ceiling are the builder's to propose, with a measurement. There is no separate health probe: a listing endpoint does
   not tell whether a key has credit, and a refused request costs nothing. A failed retry sets the reason again, with
   the next delay. Why it matters: without the hold, each finishing task starts a turn that fails against the dead
   backend and burns the `taskTurnChainMax` chain. A turn started by clearing a hold counts against that chain no more
   than once. The error text a person or the model sees still goes through the scrub (`sw-scrub.ts`: no server URL,
   key or model filter).
5. **Resume with an empty queue starts nothing.** It only opens the gate. This is the existing rule that a turn started
   for a task never runs on an empty inbox (rule 4b, slice C, `empty-inbox`).
6. **The queue is bounded**, with a size cap and an "N dropped" count, as a muted inbox has (rule 7). The builder
   proposes the cap, with a measurement. The queue is not a second store: a parked task result already lives in the
   durable task table (rule 4b, "Durable") and `openTasks` queues it at the next turn's start, so the hold adds the
   gate and the bound, not a copy (`docs/dev/state.md`).
7. **Every queued item carries its age when delivered**, so a timeout that fired forty minutes ago reads as old. The
   model-facing wording goes to the coordinator before it ships, and is measured on the bench as the wake phrasings
   are.
8. **The flag is durable state.** The held flag and its reasons are declared through the state registry
   (`defineState`) beside their store, and survive a worker eviction and a browser restart as far as the task table
   does. The task table is in `chrome.storage.session`, so a browser restart loses both. After a restart no task is
   left to wake the session; a source that outlives a restart (a peer message, later) needs the flag stored where it
   survives first. An upgrade row is owed: a session written by the old code reads as not held.
9. **Hold applies to event-receiving sessions only** (below). A terminating session has Stop and nothing else.
10. **Where the gate sits** (the coordinator's ruling of 2026-12-14). The gate is one more `not-started` reason in
    `startTurnFor` (`src/sw/sw-tasks.ts`), named `held`, checked with the existing reasons (`page-run`, `busy`,
    `no-tab` and the rest) before the host starts a turn. A row that ends while held then parks as any row parks
    today, and `openTasks` queues it at the next turn's start, so a held, parked row needs nothing new (ruling 6). The
    reason is a lowercase slug because the execution log keeps only slugs, silently: a record whose subsystem or kind
    is not one is dropped, and a reason that is not one is dropped from its record (`sanitizeRunReport`,
    `docs/dev/run-log.md`).

### Archive

(Shane.) Archive makes the session receive no more events. This is today's behaviour: archive calls `endTasks`, which
cancels each running task through its executor and drops the table, and a result that still arrives is dropped with a
run-log record (rule 4b). Archiving a held session drops its queue with it, each dropped item a record.

What today's `endTasks` records (read from main by the async lane, not pinned by a test): a `cancelled` or `orphaned`
record only for a row still running. It drops with NO record, on archive, on delete and on a release with no reason,
every ended row whose result no turn has read (a parked row); on a release with a reason, a parked row with no text.
A result that arrives after the drop is recorded as `dropped`, with the reason `run-ended` or `late-result` (`finish`,
depending on whether the cancel had settled). The builder adds one record per dropped parked row: subsystem `task`,
kind `dropped`, the reason being `endTasks`' own reason (`archived`, `deleted`, `session-release` or
`released:<reason>`), and the detail holding the task's id, tool and status only: no text, no result. A release's
reason, `released:<reason>`, is not a slug (the colon), so the execution log already drops it from today's `cancelled`
and `orphaned` records. The new record needs a slug spelling of it. The async lane's proposal, which the builder
confirms: the reason `released`, with the release's own reason in the detail as `why`, capped; the same change for
today's `cancelled` and `orphaned` records on a release.

### Two kinds of session, and the opt-in

(Shane.) `ml.agent` makes a session that can receive events OPT-IN at the API level, because it is a different kind
of loop from a session that terminates itself. This matters when agents start child agents.

The coordinator's rulings:

- **Two kinds.** A TERMINATING session ends with its answer: this is what `ml.agent` returns today to a caller awaiting
  a result. An EVENT-RECEIVING session has turns, and ends only by archive or release.
- **The option's name is open.** One suggestion: `events: true`.
- **Who gets which.** A session a person starts in the sidebar or on the chat page is event-receiving, which is
  today's behaviour. A session a page starts through `window.ml` is terminating, which is also today's behaviour in
  effect: rule 4b slice C already starts no turn for a page-built run (`page-run` in `startTurnFor`). The opt-in is
  honoured only for worker-built runs until a red-team session pass covers a page asking for it. A page that asks gets
  a stated refusal, never a silent downgrade.
- **What a page-started session holds today** (read from main by the async lane, not pinned by a test). While a PAGE
  hosts a run's loop, the run holds no detached task: no executor offers a page-hosted run a lease. `ml.sh` runs only
  in a worker-built run's isolated world; an `exec` detaches only on the isolated routes (`sw-exec-task.ts`); a leased
  Python cell exists only on the worker's tool path (`sw-python-task.ts`). So the `page-run` refusal in `startTurnFor`
  is a guard today, not a live path. The one live case is a page-built run HANDED TO THE WORKER: it is relabelled as
  worker-built with the worker-only tools stripped (`markWorkerRun`, which `makeWorkerRun` calls, in
  `src/sw/sw-runs.ts`, and the host's stored copy in `src/sw/sw-run-host.ts`), and from then on it can detach like
  any other run, and rule 4b keeps its detached task past its turn.
- **A session's kind does not change at a handover** (the coordinator's ruling of 2026-12-14; Shane may overrule). A
  session's KIND is set by who started it and does not change when its loop is handed to the worker. A page-started
  session stays terminating after the handover, so the handover never gains it the event-receiving opt-in, and the
  next bullet is the rule for its detached tasks. A session is terminating only when its run is KNOWN to be
  page-started. A run with no `startedBy` that was never a page's reads as event-receiving, which is today's behaviour
  for it. `runStartedBy` (`src/sw/sw-runs.ts`) alone cannot be the reader, because it answers "page" for a run stored
  before `startedBy` existed (its own JSDoc says so). Telling "never a page's" from "handed over from a page" needs a
  signal that holds across the upgrade, and the builder finds one before relying on it. The stored payload's
  `pageOrigin` is not it: a person's run started on a page carries one too, and a navigation or a move rewrites it
  (read from main by the async lane, not pinned by a test). The builder pins the handover with a row before relying
  on this reading.
- **A terminating session's tasks end at its answer.** Its open detached tasks end there, each with a run-log record,
  and the `Detached` text for such a session says so. That text is model-facing, so it goes to the coordinator first.
  This changes rule 4b for a terminating session, which today, once handed to the worker, keeps a detached task past
  its turn and parks its result for the next. A page's `ml.createAgent` handle continues the same session with `run()`
  (`docs/API.md`), so "ends with its answer" means here that nothing but its caller starts its next turn, and that each
  answer ends its tasks (an open point below).
- **Child agents.** This paragraph depends on child agents being specified at all, and no spec defines them today:
  `HEADLESS_AGENTS.md` holds subagents as an open, deferred topic, with a proposed direction (a fork by reference;
  `SESSION_CONTRACT.md`, "Agent to agent") and nothing ruled or built. When they are specified: a terminating child
  returns its answer to the parent as a value. An event-receiving child's turn ends arrive in the parent's inbox as
  events, so only an event-receiving parent can be woken by them, and a terminating parent must await the child. A
  held parent's children keep running, and their results queue. An archived parent ends its children.

### Security

- **The Pause and Resume commands are the person's.** They are answered only to an extension page or a hub client of
  the session's own account. They are absent from `HANDLE_MAP` and `PAGE_STARTED_TYPES`, and a tab-relayed sender is
  refused. (This differs from `session.release`, which a hub device may not send.)
- **No page-started message sets or clears a hold, or sets the opt-in.** A page's message to a held session (its
  `say`, an `INJECT_MESSAGE`) is not a person's message and does not resume it.
- **Privacy mode is unchanged.** A queued event delivered on resume passes the same privacy gates as one delivered
  live (`PRIVACY_MODE.md`).

### Tests owed when built

1. One row per cell of the table above: Stop ends the turn, leaves the gate open, and a task finishing after it starts
   a turn; Pause ends the turn (or starts none), closes the gate, the queue fills and the tasks run on; Archive ends
   the turn, drops what arrives with a record, and ends the tasks.
2. A held session with three queued events starts exactly one turn on Resume, and that turn's first step sees all
   three, each with its age.
3. A person's message resumes a held session, and its turn gets the message and the queue.
4. Resume with an empty queue starts nothing and opens the gate.
5. The `backend` reason, against a fake backend that refuses and then answers: set by the refusal, cleared by the
   retry, the queued events read in one turn, and no chain burned (`ml_task_chain:` raised at most once).
6. The flag and its reasons survive a worker eviction.
7. Overflow counts what it drops, and never drops an overrun wake (rule 8).
8. Archive while held drops the queue, each item with a record. Each dropped parked row has its `dropped` record, on
   archive, on delete and on a release, with its id, tool and status and no text.
9. The upgrade row: a session written by the old code reads as not held.
10. A page-started run handed to the worker stays terminating: its detached task ends at its answer, with a record,
    and it is refused the opt-in.
11. A fixture of a person-started run stored with no `startedBy` stays event-receiving: its detached task outlives
    its turn, and it is not refused the opt-in.
12. A task the person stopped from the task list starts no turn after a Stop, even when its own end won the race; while
    the session is held, its outcome is queued like any other.
13. Adversarial rows: no page-started message (any type in `PAGE_STARTED_TYPES` or `HANDLE_MAP`, a page's
    `INJECT_MESSAGE` or steer) sets or clears a hold, sets the opt-in, or resumes a held session; the Pause and Resume
    commands from a tab-relayed sender are refused; a page asking for an event-receiving session gets the stated
    refusal.

### Open points

- The opt-in's name (`events: true` is a suggestion).
- The commands' names. `session.resume` is already a grant's name (the chat page's bring-here), so not that.
- The queue's cap, and which items an overflow may drop: rule 8 forbids dropping an overrun wake, and a task's result
  is a row of the durable task table. The builder proposes, with a measurement.
- The backend retry's first delay and ceiling (the builder, with a measurement), and whether one timer serves every
  session held on the same backend.
- The age wording the model reads (the coordinator, then the bench).
- A terminating session continued by its caller (`ml.createAgent`'s `run()`). Whether it may hold a detached task at
  all is answered above: only after its loop is handed to the worker. Open: whether ending its tasks at each answer is
  what such a caller expects.
- Whether a held session can be moved (`MOVE_RUN.md`, shape (a)): it is between turns, so presumably yes, the hold
  travelling with the run.
- How the chat page, the phone app and the HUD draw "held" and its reasons (the chat-page lane;
  `SESSION_SUMMARY.md`'s state row).

## Mode 2: the push subscription

`subscribe({ on, times, ttl })` registers an observer and returns at once with an id. `on` is a predicate in the
read-only dialect over a source (a DOM event on a selector, a network response once network inspection exists, a
detached call's completion, a value changing in `ml.current`, a file appearing or changing on the host through `ml.sh`, a host process's exit,
mail arriving per `AGENT_MAIL.md`); `times` is the
CARDINALITY (`1`, `n`, or unbounded); `ttl` ends it. A match is queued in the run inbox and injected at the next turn
boundary as `[event <id>: <payload>]`; the subscription is dropped at its count or its TTL, and the model is told
which.

7. **Delivery is a separate, MODEL-OWNED policy over the inbox,** changeable mid-run (Shane, 2026-10-08): mute a
   source, let it collect without a wake, pull on demand, push, push after N have collected, or any read-only
   dialect expression. Pull and push are two settings of one mechanism. The policy is state (`defineState`),
   visible and overridable by the person in the Run state panel; a muted inbox has a size cap and an "N dropped"
   count. "Pull" is a read of the inbox as a `TableLike` through the read-only facade, which needs no approval.
8. **Muting never silences an overrun.** Whatever the policy, rule 2's wake for a detached call is deferred or batched
   at most, never removed: a call that could go silent forever is the failure this file exists to end.
9. **A subscription is not a blocking wait.** The old `waitForEvent` idea (pause the loop until a DOM event fires) is
   mode 1 with the event as the call: it gets a lease, a wake on miss, and detaches like any other. Mode 2 is for a
   run that has other things to do meanwhile.

## Mode 3: explicit fork-join

`background: true` on any call that supports a lease returns the handle at once: mode 1 with the lease at zero.
`join([ids], { timeout })` is `await` over several, itself leased, so a join that overruns detaches and wakes like
any call. No new state, no new delivery path, and never the default (the token tax above).

## Concurrent rounds: the calls of one reply run together (PROPOSED)

(Shane, 2026-12-16: "maximising parallelism is the intention of multi-cell steps". The coordinator accepted this as an
async item, spec before code. The constraints below are the coordinator's infra rulings; each can be overruled.)

### Today

A model reply that carries several tool calls (a ROUND) runs them one at a time, in call order: the loop awaits each
call's gate and its run before it starts the next (`agent-loop.ts`, the `for (const call of msg.tool_calls)` loop). A
call that can detach holds the round for its lease first. Three slow `ml.sh` calls therefore hold it about 45 s before
all three are running, where a single 15 s wait would do. No test pins this order, or any overlap.

### How often it matters (measured from existing logs, no new runs)

Source: every `run.json` under the `tests/e2e/artifacts/` folders of the local clones. After removing duplicate
sessions, fake-model runs and runs with no tool step, that is 7,036 runs, 27,360 rounds and 29,817 calls, from
2026-09-04 to 2026-12-10.

How it was measured:
- A call's time is its event's phases, minus `model` and minus `wait` (the approval wait).
- "Saving" is the sum of a round's call times minus their maximum. It is an upper bound: it assumes the calls are
  independent and hold different resources, which was not checked.
- The notebook is `notebooks/concurrent-rounds/rounds.ipynb`, its inputs pinned in that folder's `data/`.

Results:
- 2,324 rounds (8.5%) carry more than one call, and nearly all of those carry exactly two.
- Their calls' times sum to 5,039 s. The maximum per round would have been 3,374 s. That is 1,664 s saved, a third of
  those rounds' tool time, but 1.7% of all tool time (96,501 s).
- 843 of the multi-call rounds (36%) include an approval wait.
- The share depends on the model:

| Model | Rounds | With more than one call | Saving, as a share of that model's tool time |
| --- | --- | --- | --- |
| deepseek-flash | 1,563 | 22.6% | 12.4% |
| claude-sonnet-5-5 | 253 | 15.4% | 16.7% (39 rounds) |
| deepseek-v4-pro | 404 | 9.7% | 8.6% |
| minimax-m3 | 1,586 | 5.1% | 5.9% |
| qwen3.8-flash-next | 6,146 | 17.7% | 2.4% |
| dsv4-flash (local) | 4,065 | 12.3% | 0.7% |
| gemma4, gemini (four ids) | 1,770 | 0% | 0% |

- The commonest pairs, mostly reads: `look`+`pageInfo` (442), `exec`+`python_exec` (218), `exec` twice (161),
  `exec`+`look` (121), `fetch_url`+`look` (108), `fetch_url` twice (82).

Under the rule below, far less overlaps. Two calls on one tab stay serial, and so do the commonest pairs
(`look`+`pageInfo`, `exec` twice, `exec`+`look`). A gated call is judged only after every earlier tab call has
released the tab. Counted that way, with every round that includes an approval wait counted as zero, 381 of the 2,324
multi-call rounds overlap, and they save 168 s: 0.2% of all tool time, against the 1.7% upper bound above. Most of
the upper bound is two reads of one tab, and letting those overlap is a later flip that is not in this item.

Reading: on today's tasks the first slice saves almost nothing. The item does not rest on today's saving. It rests on
two things:
- The functions lane (`fn-surface`) and mode 3, where a round of starts is the expected pattern.
- Models batching more once they are told that calls run together. That is unmeasured, and it is a bench question
  for after the build.

The tests-only first PR (below) is worth having either way, because it pins an order that nothing pins today.

### The rule: a call's RESOURCE decides what may overlap

Each builtin tool declares, in the tool registry (`defineBuiltinTool`), the one resource it needs alone:

| Resource | Held by |
| --- | --- |
| `tab` | every tool that reads or acts on the run's tab: `look`, `pageInfo`, `interactives`, `findByText`, `click`, `type`, `navigate`, `exec`, … |
| `kernel` | `python_exec` (the run's Pyodide worker) |
| `js` | reserved for the run's JavaScript namespace, once one exists apart from a tab |
| none | `fetch_url`, `agent_api_docs`, `task`, `chat_metadata`, `answer` (`answer` stays last; below) |

The rule:
- Calls on the same resource run in call order. Calls on different resources run together.
- This gives "serial within one tab" by default.
- There is no list of names, and no opt-in for the model in the first slice.
- The declaration is required on every builtin: `scripts/check-tools.mjs` fails without it, and no builtin falls into a
  default. A site's own tool holds `tab`.
- An `answer` call waits for every sibling, because it ends the turn.

When a resource is released:
- When the call returns, or when it detaches, as each executor's detach does today.
- A detached `exec` releases the tab: today a detached exec runs on while later calls act on the page.
- A detached `python_exec` cell keeps the kernel, as its lock does today (`pyKernelBusy`; open question (b) below).

A call made FROM CODE falls under the same rule:
- An `ml.*` member called inside a cell or a script declares its resource the way a tool does.
- So do the functions of the `fn-surface` lane, which builds no async of its own and reads this section.
- `ml.sh` holds nothing (each process is its own). `ml.fetch` holds nothing.
- The code itself holds its host's resource (the kernel, the tab), so two scripts on one tab never interleave, while
  a cell and a script may.
- No deadlock: a member called from code needs either no resource (`ml.sh`, `ml.fetch`) or the resource its host
  already holds (a script's `ml.*` page members act on its own tab). No member called from a cell takes the tab, and no
  member called from a script takes the kernel. So no call holds one resource while it waits for another, and no cycle
  can form. A row pins it: a cell and a script that overlap, each calling members, both finish.

### Judging and approval cards

**There is no pass before the round.** A pass that judged every call before the round started, to choose a mode for
it, cannot be a dry run, because the judgements of the commonest tools have side effects:
- `exec` and `python_exec` are judged by RUNNING them (the read-only try, `tryReadonly`; the Python dialect decides
  membership by running the cell, `tryPythonInside`).
- `click` and `type` are judged by asking the page (`judgeAct` sends a precheck, records the act, writes the run log).
- Every gated tool is first checked against the arrival hold (`arrivalRefused`), which raises the deny card itself.
- Policy judgements write the run log (`navPolicy`, `fetchPolicy`) and `judgeCall` records broken policies.

Putting rounds with those tools in as-today mode would leave almost nothing to overlap. So instead:

- **Each call is judged once, at its turn, by today's hooks, with today's side effects.** It is never judged twice and
  never skipped.
- **Turns come in call order.** Call k+1 is judged only once call k's judgement is over: k runs without a card, or
  its read-only try has started, or its card has been answered.
- **A call whose judgement reads a resource is judged behind every earlier call of the round that holds that
  resource**: only once that call has RELEASED it (returned, or detached), never merely once it has started. The judgements that read the tab, from a full pass over the gate (`sw-run-host.ts`, `agent-host.ts`):

| Judgement | Tools | What it reads of the tab |
| --- | --- | --- |
| `unrunnable` (`needsPage`, `isNoTab`) | every page tool, site tools, `look`/`locate` without images, `exec`, a relative `navigate` | whether the run has a tab |
| `arrivalRefused` in `autoApprove`, `passArrival` in `approve` | every gated tool | the arrival hold a navigation sets |
| `tryReadonly`: `pageWorldRefusal`, `execRoute`, `surveyMayEnterPage`, `workerReadonlyMl(shownUrl(...))`, the page leg | `exec` | the tab's URL, its site approval, its privacy coverage; the survey runs in the page |
| `tryPythonInside` | `python_exec` | the arrival hold, and the tab when the cell takes `image` or `cast` |
| `sendTool`'s gates (`runCovered`) | every page-routed send, the precheck and the read-only try included | privacy coverage, the arrival hold, no tab |
| `precheck`: `judgeAct`, `clickLinkRefusal`, `senderSelfApproves` | `click`, `type`, site tools with a precheck | the page's answer, the tab's URL and its self-approval |
| `navDest`, `navNeedsConsent`, `navPolicy` | `navigate` | the URL a relative target resolves against; the tab's origin |
| `fetchIsCurrentPage`, `fetchOnPageOrigin`, `fetchSameOrigin`, `fetchJudgedFacts` | `fetch_url` | the tab's URL and origin: the free tier, and the key a relative URL is judged and consented under |
| `fetchNeedsConsent` (`fetchConsent.get(tabId)`) | `fetch_url` | the tab's remembered consents |
| `approve`'s card render (`sendTool(renderOnly)`, `ensureLocalTools(tabUrlNow)`) | every asked call | the page, the tab's URL |

  So every gated call is judged behind every earlier tab call of its round, because the arrival hold is read for every
  gated tool. The ungated calls that hold no tab (`agent_api_docs`, `task`, `chat_metadata`) read nothing of it.
  `[navigate A; fetch_url A/x]` behaves exactly as today. So does `[navigate A (allowed by a policy, no card);
  fetch_url B/x]`, with B the page the run started on: the fetch is judged after the navigate, and asks. Each row of
  the table gets a test.
- **The run-wide state a judgement reads** is written only by judgements: `consentedOrigins`, `navOnlyOrigins`,
  `grantRunOrigin`, `grantRunFetch`, `approvedSheets` and run policies are all written at a card's answer, and the
  arrival hold is written by a tab call's navigation. Judging in call order therefore keeps today's order for all of
  them.

**Nothing a late card writes makes a later judgement stricter.** Call k+1 may be judged once call k's read-only try
has started, so k can still get a card after k+1 was judged. Every write a card's answer or a judgement makes that
makes a LATER judgement stricter, from a pass over the gate:
- A denied `change_setting` card (`noteSettingDeclined`): later `change_setting` calls for that key are refused.
- An accepted `propose_policy` (`addRunPolicy`, any effect, deny and ask included): later `fetch_url`, `navigate`,
  `click`, `type` and `change_setting` calls ask or are refused. A new ask or deny policy also withdraws a tab's
  remembered fetch consents when they are read (`withdrawn`).
- The arrival deny and ask cards: "End run" ends it, and "Go back" or a deny can move the run to no tab, so later page
  tools become unrunnable. The hold itself is set by a navigation (`judgeHere`), never by a card.
- A once-grant consumed by its fetch (`takeOnceFetch`, `takeCredFetch`): the same URL asks again.

None of these is written by a LATE card:
- Each comes from a card raised at a call's own turn, which holds the judging of every later call until it is
  answered.
- A once-grant is keyed to its call's seq, so no sibling consumes another's.
- The only cards that can come after k+1 was judged are the card of a read-only try that fell out of the dialect, and
  an ask raised from code. The first writes consents only when approved, which loosens. The second offers no
  "remember" (`sw-shell-call.ts`) and writes nothing that is kept.
- No ordinary deny is remembered, and `consentedOrigins` and `navOnlyOrigins` only grow.
- A Stop or a cancel at any card stops the run, as below.

So the rule stands. A row pins each write above: under overlap, the later call is judged as strictly as it is today.
If a later change lets a late card write any of them, the rule becomes stricter: k+1 is judged only once k's judgement
can no longer raise a card.

**What can overlap in the first slice**, in plain words:
- two `fetch_url` calls;
- a `fetch_url` and a `python_exec` cell, in either order;
- a `python_exec` cell, or a `fetch_url`, started BEFORE a tab call, beside that tab call (a gated call AFTER a tab
  call waits for the tab to be released);
- an ungated call that holds no tab (`agent_api_docs`, `task`, `chat_metadata`) beside anything.

Two calls on one tab never overlap. A cell and a later cell never overlap, because they share the kernel.

**Cards while siblings run.**
- At most one card is pending at a time. A call that asks holds the judging of every later call until its card is
  answered. Calls judged before it keep running.
- So a card can be shown while siblings run, in two ways: a call that asks at its turn while earlier calls run, and an
  ask raised from code (a fetch from code, a secret, a host ask, or a read-only try falling out of the dialect).
- Asks raised from code by overlapping calls queue: one card at a time, each naming its call (the step and the seq).
- What that card does to running siblings:
  - Its Stop is the run's Stop: every running call gets its executor's Stop, and nothing further starts, as today.
  - Its deny refuses its own call only.
  - Its grant: a once-grant is keyed to its call's seq, so no sibling can consume it. A run-wide grant (an origin
    granted to the run, a sheet, a run policy) is visible to every running call from the moment the person makes it,
    a call with a lower seq included. Today a lower-seq call has already finished by then. That difference is one
    red-team row.

### What the model and the person see

- The model reads the results in call order, with the same seq numbers as today. The tool messages are appended once
  the round ends. Images and the budget line go where they go today.
- The live rows show every running call as pending at once. Each call's DONE is emitted when that call ends.
- The log and both exports carry each call's real start and finish stamps. Today an event holds a finish stamp and
  spans that run backwards from it (resource-panel.md). An explicit start stamp is added, so an overlap can be read
  without arithmetic. That is a format change to the tool event, the run log and both exports
  (`docs/spec/export.schema.json`, `docs/spec/run-log.schema.json`). It lands with an upgrade row (an old event with no
  start stamp reads as today) and a `VOLATILE_FIELDS` entry (`export-schema.ts`).

### What a call's outcome does to its siblings (today, then under overlap)

| Outcome of call k | Today | Under overlap |
| --- | --- | --- |
| fails: an error result, a tool's own timeout, a refusal, a denial at its card | later calls run as if it had not | unchanged: siblings run or keep running; its result is in its own slot |
| detaches at its lease | the round waits for the lease, then goes on | its resource is released at the detach (the `kernel` is not; above), and siblings on other resources never waited |
| Stop, or a card answered "cancelled" (`stopRun`) | call k is stopped or answered stopped; every later call is answered `CANCELLED_RESULT` and does not run | every running call gets its executor's Stop, as the running call does today (`STOPPED_RUNNING` where the executor cannot stop it); calls not yet started get `CANCELLED_RESULT`; nothing new starts |
| navigates, or changes the page | later calls see the new page | unchanged: every tab call is behind it on `tab`; a `none` call never reads the page |
| kills the kernel | a later `python_exec` is told the namespace was lost | unchanged: same resource, same order |

"Skipped" (a card answered skip) is not traced here. It gets a row in the tests-only PR before anything changes.

### Which loops

The first slice covers worker-built runs only: the loop in the service worker, where every executor named above is.
A page-hosted `ml.agent()` and a page-started run run their tools in the page, through `delegateSend`. A delegated
call has a third outcome (a sleeping tab answers nothing), which would need its own rule under overlap. They keep
today's order until a slice shows they need no extra rule.

### How it is built, in order

1. **Tests only.** Rows that pin today's observable behaviour: call order, each row of the outcome table, the cards,
   the seq numbers, the stamps. They go in the loop's fake-dependency tests and the worker host's, with no source
   change.
2. **The change.** It shows as flipped rows. Each flip is listed in the PR body and goes to the coordinator.
3. **A red-team pass** by another session. Its rows are live before the code merges:
   - a grant, an approval or a privacy answer for one call reaching another;
   - a tab that becomes covered by privacy mode mid-round;
   - two overlapping calls asking at once;
   - a Stop landing between the judging and the start.

### Mode 3 and `expectMs`, beside this

- `background: true` (mode 3, above) is the explicit form: lease zero, a handle at once. It needs nothing from the
  overlap, and the overlap needs nothing from it. Together, a round of `background: true` calls costs about nothing to
  start, whatever the order.
- `expectMs` stays a positive estimate. `0` and negative values stay refused; mode 3 is its own item.
- `ml.sh` accepts any positive value (`sh-call.ts`), so `expectMs: 1` already detaches almost at once, from JavaScript
  and from Python. That is a side effect of the lease, not a designed form, and mode 3 replaces it.
- A background call holds its resource as a detached one does (the table above).

### (b) Python work that outlives its cell (DECIDED 2026-12-16, Shane)

Shane decided this in the coordinator's session, as an initial order. Each item is its own PR, and its plan goes to
the coordinator first:
1. **The cell queue** (form Q below).
   - A `python_exec` sent while a cell runs or is detached waits for the kernel.
   - Its lease and its start bound start when the kernel frees.
   - A Stop or a cancel of the waiting cell removes it from the queue and never touches the running cell.
   - One cell waits per run; a further one is refused at once. A waiting cell was written before the model saw the running
     cell's result, and a second would also be written before the first one's.
   - The call is judged first, with its card in the turn. It then waits attached for up to `PY_LEASE_MS` and runs attached
     when the kernel frees in that time. Past it, the call answers with a task id and the cell starts detached.
   - How the running cell ended decides: `done`, and `cancelled` with its names kept, start the waiting one. A failure, or
     names that were lost, end it `failed`, "Not run".
   - An approved cell may start between turns. The longest time between an approval and the start is the running cell's
     cap plus the wait's few steps: `detachedTaskMaxMin`, 60 min at most (Shane, 2026-12-22).
   - At its start, before anything is sent: a run privacy mode covers is not run; a cell no one approved is not run when
     it needs an approval now, read from the setting (`autoApprovePython`) and the site's trust at that moment. A cancel
     or a lost agent level is read in the step that sends it.
   - An approval given by the external channel (`__mlApprovals`) is kept across the wait as a person's is, and stands in
     for no person's click: what only a person may grant stays refused.
   - An inside try that would wait in a sandbox already marked by an outside cell asks the person before the wait. One
     found outside the dialect after its wait ends "Not run" and raises no card.
   - A worker restart ends a waiting cell `failed`, "Not run": its approval was in memory and is not stored.
   - A cell's approval is the cell's own. It covers exactly what its card showed (that code, those Sheets), and it ends
     when the cell ends, is cancelled, or its turn's Stop reaches it. No other cell of the run is judged on it. The
     level and privacy checks are still repeated at the cell's start. No policy decides a Python cell today; one that
     does is read again there.
   - The wait has no limit of its own. Past `PY_LEASE_MS` it goes on as a task, until the running cell ends or one of the
     endings below; the running cell's own cap bounds it.
   - What the model reads. `<reason>` stands in `Not run: <reason>. Nothing of it ran; send it again if you still need
     it.`, which ends a waiting task as `failed`, and is the call's error when the cell still waited attached:

     | Case | Text |
     | --- | --- |
     | Queued as a task | `Queued: python_exec is task <id>, waiting for task <front> to end. Nothing of it has run. It starts on its own when <front> is done or cancelled, with the names <front> leaves; if <front> fails, it is not run.` |
     | A further cell, one already waiting | `busy: task <front> is running in this run's Python and task <id> is queued behind it; await or cancel one first (the task tool).`; while that one still waits attached, `another cell` in place of `task <id>` |
     | The running cell failed | `<reason>`: `task <front> failed` |
     | It was cancelled and its names were lost | `<reason>`: `task <front> was cancelled and this run's names were lost with it` |
     | It ended in a way that is not known | `<reason>`: `how task <front> ended is not known` |
     | The waiting cell needed no approval when queued, and needs one at its start (a setting or the site's trust let it run) | `<reason>`: `it needed no approval when it was queued, and now needs the person's approval` |
     | Its approval does not cover its code when it is sent (another cell's approval, or none) | `<reason>` starts `Refused: Python outside the read-only dialect needs approval on this page.` |
     | It is found outside the dialect after the wait | `<reason>`: `it is outside the read-only dialect (<what>), so it needs the person's approval` |
     | The worker restarted | `<reason>`: `the extension's service worker restarted while it was queued` |
     | Privacy mode covers the run at its start | `Not run: ` and privacy mode's own refusal |
     | The model cancels it while it waits | `it had not started; nothing of it ran.` (`cancelled`) |
     | The person stops it from the task list | `the person stopped it from the task list` (`cancelled`); a Python cell that had started adds `; ` and the clause on its names (ruling (b)) |
     | The site lost the agent level | `this site may no longer start agents.` (`cancelled`); a Python cell that had started reads `this site may no longer start agents; <clause>`, the clause on its names (ruling (b)) |
     | Its turn is stopped while it waits attached | `not run: its turn was stopped` |

     None of these raises a card. An approval that ended, or that belongs to another cell, has no text of its own: the
     same code sent again is a new call, judged and asked about as any other. Nor has an approval by the external
     channel: a call it cannot stand in for reads the refusal it reads with no approval.
   - The queue does not take "no cell is running" to mean the kernel is idle: under item 3 a cell's Tasks run on after it.
2. **Call handles** (form C below). Stage 1 of [`ONE_EXECUTOR.md`](ONE_EXECUTOR.md).
   - `ml.tasks.wait`, `ml.tasks.cancel` and `ml.tasks.tail`, the same in JavaScript and Python, scoped to the run. A
     foreign or unknown id reads the one refusal. `fn-surface` builds them, and the `task` tool acts on the same rows.
     The member is `wait` because `await` is a reserved word in Python; the `task` tool's op stays `await`.
     `wait(id, { timeoutMs? })` answers `{ id, status, text: string, value? }`, `cancel(id)` answers
     `{ id, status, cancelled }`, and `tail(id, { lines? })` answers `{ id, status, text: string | null, queuedBehind? }`:
     `text` is null exactly where the `task` tool's tail says the output is absent, and "" when nothing was printed.
   - A wait that cannot end is refused at the call: on itself, in a cycle, or on a cell queued behind the caller.
   - A result claimed by a cell that ends `done` does not go to the inbox: the cell's own result names it, in a last
     line `collected task <id>: <status>`, with `, @tool:<pointer>` after it when the whole result was stored. A claim
     whose cell ends any other way is dropped, and the result goes to the inbox.
   - An `exec` or `fetch_url` task ends with its turn, and a cell that outlives the turn reads it as cancelled.
   - A form that starts a process without waiting and returns its handle replaces the `expectMs: 1` trick. The async
     lane builds it.
   - Then a lease and an abort for `ml.fetch` from code, on top of the fetch plumbing of mode 1 on `fetch_url`.
   - This reverses the choice recorded at the top of `src/tools/task-tool.ts`, that the actions on a task are a tool
     and never methods.
   - New members get a red-team pass by a session, with its rows live before the merge.
3. **Background Python tasks** (form T below).
   - Direction changed 2026-12-23, the plan for it PENDING: the asyncio Tasks an APPROVED cell leaves pending run on
     after it by themselves, as a page script's promises do. The cell calls nothing to register them. (Before: only a
     task registered explicitly.)
   - The CELL is the task, and every asyncio Task started in it, or by one of those, is its child. One row, the cell's,
     however many children; it ends when the last child has. An asyncio child gets no row of its own; an `ml.sh` process keeps the row
     it has today, child or not.
   - Cancelling the cell cancels it and all its children, whether or not its own code has returned.
   - An `ml.sh` process a cell started IS its child (Shane, 2026-12-24, reversing the rule of 2026-12-23): cancelling
     the cell ends it, so a script that polls or loops over `ml.sh` stops whole. The rarer case is asked for: a
     process started explicitly as background belongs to the RUN, has a row of its own, and its card says it outlives
     the cell; cancelling the cell leaves it running. NOT built: today every `ml.sh` task belongs to the run. The
     plan states the explicit form and the upgrade for a task started by the old build. It also settles a turn that
     ends NORMALLY under a detached script: proposed, the script ends and its `ml.sh` processes pass to the run with
     their rows, as today, since nobody cancelled anything; only a cancel of the cell ends them. And mode 1: an
     `ml.sh` call that passes its lease hands the script `Detached` while the turn goes on; whether that process
     stays the cell's child or passes to the run then, and what a Stop of the turn does to an ordinary process, are
     the plan's to state.
   - The same parent and child rule holds for an `exec` script in JavaScript: cancelling the script ends what it left
     pending, an `ml.sh` process included unless it was started explicitly as background. How far a cancel reaches depends on the engine:
     - With no page (QuickJS, `docs/spec/JS_SANDBOX.md`): everything. Each cell has a runtime of its own, so disposing it
       ends the script and every promise. The last child has ended when the runtime's job queue is empty and no wire call
       of the cell is open. Built: the runtime is kept while children are pending
       ([`JS_SANDBOX.md`](JS_SANDBOX.md), "What a cell leaves running"). Its row ends `done` even when a call it made
       failed, and counts those calls in its text. Python's row (not built) differs: a Task that
       raised is known there, so that row ends `failed`. The QuickJS binding reports no rejection that nobody handled.
     - On a page (the browser's engine): in part. Running code is interrupted and the script's later `ml.*` calls are
       refused; a promise or timer that only touches the page may go on until the page changes, since JavaScript has no
       list of a script's pending promises. Open, for the plan: whether timers and a `fetch` of our own in the isolated
       world bring most of those under the cancel (not tested), and how the row knows its last child ended.
   - Tasks only: a bare `call_later` or `call_soon` callback the cell left is cut at its end, as today.
   - The cell's result says that work is still running, and how to stop it. The text comes with the plan.
   - The plan settles how the row ends: its cap, a Stop from the task list, and what a kill takes with it.
   - A read-only cell's leftovers are cancelled at its end, as today.
   - Restriction comes from the harness hold (route a under condition 2). The hold is needed, because a read-only
     cell does reach the loop while `ml.table` waits.
   - The row's work gets a grant keyed to it, and output of its own.
   - Its cancel order is: `task.cancel()` on every child, then an aimed interrupt, then the kill last. The kill's text
     says it ends every task.
   - The aimed interrupt is a fork change. Its plan, read against the PINNED commit rather than the tip, comes to the
     coordinator before any fork commit or pin bump.
   - A red-team pass by a session over the lockdown happens before it merges.
   - The per-task rights patch (route b under condition 2) is not built.

The order: mode 1 on `fetch_url` first, then items 1 and 2, then the rest of mode 3, unless a dependency runs the
other way. What follows is the analysis the decision was made on.


Shane's reading of the plan: a cell may leave asyncio work running in the background, and the model may queue a new
cell meanwhile. When this was written neither happened (the cell queue has since changed the second):
- The sandbox cancels every task a cell left pending, inside the cell's own time and under a 1 s budget, and a task
  that will not stop refuses the cell's result. This is guarantee (5) of `docs/dev/python-sandbox.md`: nothing a cell
  scheduled runs after its result is returned.
- A `python_exec` sent while a cell is detached was refused with `pyKernelBusy`, not queued. Since the cell queue, one
  waits.

**How long work can last.** A cell, a subscription or an `ml.sh` call lives in window.ml, with or
without a time limit: a cell ends with its sandbox or its page, and the host kills its processes when the browser exits.
`nohup`, `setsid` and `&` do not change that, since the host also kills what left the call's process group
([`SHELL.md`](SHELL.md), "Every process has an owner, and a memory bound"). A job that must outlast window.ml is handed
to the machine's own service manager and is not tracked by window.ml
([`LONG-RUNNING-JOBS.md`](../LONG-RUNNING-JOBS.md)).

Interleaving at each `await` on one loop and one namespace is not counted against any form below. It is the ordinary
cooperative model, and JavaScript has it too.

The facts below were checked in the code. The fork facts come from the restricted-mode fork's tip
(`ml/ft-wrap-note`, 5d089eb5). The commit the build pins, 35bd1d69, is not in the local checkout, so the pin itself
was not read.

**The forms.**
- **Q: queue a cell behind the running one.** Guarantee (5) is kept.
  - A `python_exec` sent while a cell runs or is detached waits for the kernel. Its start bound and its lease start
    when the kernel frees.
  - While it waits, the model is told "queued behind task <id>". A Stop or a `task cancel` takes it out of the queue.
  - A full queue refuses (`pyQueueFull`; one waiting cell).
  - This is the resource rule of "Concurrent rounds" applied across turns.
- **C: the CALL outlives the cell, the coroutine does not** (the coordinator's form).
  - A cell starts an `ml` wire call without awaiting it and gets a handle: a task-table row the worker holds. The cell
    ends with nothing left in the Python event loop, so (5) holds. A later cell awaits or cancels the handle.
  - Today `ml.sh` can do this from JavaScript and from Python, by accident. Its lease is `expectMs ?? 15 s`, any
    positive `expectMs` is accepted, and `expectMs: 1` detaches at once.
  - `ml.fetch` from code has no lease, no task row and no abort in the worker fetch path.
  - No script can await or cancel a handle. Acting on a task is the model's `task` tool, by design (`task-tool.ts`).
  - The smallest missing piece: wire members that await and cancel a handle, scoped to the run, with a foreign id
    reading `UnknownTask`. Then an explicit lease-zero flag in place of `expectMs: 1`.
- **T: an asyncio task outlives its cell.** Under the candidate rule it does so only when an approved cell started
  it, and only through an explicit registration that returns a task-table row. A read-only cell's leftovers are still
  cancelled at its end, as today. (Since 2026-12-23 no registration is needed: item 3 above. Below, "a registered task"
  reads as a Task an approved cell left running.)

**What T needs, from the facts.**
1. *The cancel.*
   - A targeted `task.cancel()` is feasible: the harness already cancels tasks cooperatively, under a
     monitoring-hook budget (`_ml_make_cancel`, `lockdown.ts`).
   - Its fallback is shared fate. The interrupt raises `KeyboardInterrupt` in whichever frame holds the thread
     (`interruptCell`, `offscreen.ts`). After 1 s the worker is killed, which loses the namespace and every task.
   - Patch route, in the fork's `Python/emscripten_signal.c`:
     - a target token in a second slot of the signal buffer;
     - the check acts only when `ts->asyncio_running_task` carries that token;
     - it raises `CancelledError`, not `KeyboardInterrupt`, so the loop survives.
     - Guessed at about 60 lines of C and 30 of harness, low-to-medium risk.
   - Without a patch:
     - The cancel's `sys.monitoring` callback runs in the frame that holds the thread, so it can compare
       `asyncio.current_task()` with the target and raise only on a match.
     - But the tool has events only inside the end-of-cell spend, and keeping it on while a task runs costs a Python
       callback per line, call and jump. That is guessed at several times slower code, so it fits only a short window
       after a cancel.
     - It cannot stop code inside a C call, or a task that runs no bytecode. Neither can the targeted signal.
     - The interrupt buffer itself is read only at RESUME and at backward jumps, so it too lands in whichever frame
       holds the thread.
2. *The verdict.*
   - Restricted mode is a per-thread flag (`ts->restricted`, `pycore_tstate.h`), set only for the C extent of
     `_restricted.run()`.
   - Restricted-compiled code is refused when it resumes outside a run (`_PyRestricted_RefuseOutside`), so a read-only
     cell's own task cannot outlive it.
   - An approved cell's registered task must never step inside a read-only cell's restricted run.
   - Can a read-only cell yield to the loop? It cannot by any route of its own:
     - `await`, `async for`, `async with`, `async def`, `yield`, `yield from` and `class` are outside the dialect's
       whitelist, and `compile_cell` compiles a plain function with no top-level await;
     - `asyncio`, `types`, `sys`, `gc`, `weakref`, `threading`, `js` and `pyodide` cannot be imported, and dunder
       attributes are refused;
     - a JsProxy is not callable from the dialect.
   - The exception is `ml.table`, the one wire member the dialect admits. It waits in place over JSPI (`_call_sync`,
     `ml-facade.ts`): the cell's stack suspends, the event loop runs the awaited chain, and the thread is LIFTED (the
     cell's caller is the barrier).
     - So a registered task WOULD step inside a read-only cell's run, during that suspension.
     - `docs/plan/repl/ML_TABLE.md` ("The requirement of the JSPI route") already names this. Nothing but the cell's
       own awaited chain may run Python while it is suspended, and if a scheduler is ever admitted, the hold must be
       built first, at `spend-queue.ts`'s `enqueue`, keyed on the awaited chain.
     - So condition 2 is not free under T. It needs that hold at least (route a below).
   - The rows that pin "a read-only cell cannot yield", in `tests/redteam-python-hold.test.mjs`:
     - a second run is held during a suspension;
     - an earlier cell's task never runs into the suspension;
     - a revoked callable fires nothing;
     - asyncio and js cannot be imported.
   - Rows owed:
     - a ratchet that keeps the async, yield and generator nodes out of the whitelist, and that `await x` is refused as
       not in the dialect, not as a syntax error;
     - a row reading the gate's state when a task that is not restricted-compiled writes during `ml.table`'s
       suspension. That row checks a guess: such frames, above the barrier, would run ungated.
   - The routes:
     - (a) a harness hold that steps no registered task during a restricted run;
     - (b) or a fork change that applies the existing lift (`_restrictedmodule.c`) around a registered task's step and
       saves the run's step budget. Guessed at 80 to 150 lines of C. HIGH risk: it is a privilege switch, and it
       needs a red-team pass over the lockdown.
3. *The grant.*
   - A cell's `ml.*` grant is keyed to its call and ends with the cell. `cell-gate.ts` revokes per cell what the cell
     handed to JavaScript.
   - A registered task's `ml.*` calls need a grant keyed to the task.
4. *The output.*
   - A cell's capture is `contextlib.redirect_stdout`, which is process-global: a task running after its cell would
     write into the next cell's capture.
   - The live stream is one per worker (`py.setStdout`).
   - A writer that dispatches on a `ContextVar` is possible, since the lockdown does not stop replacing `sys.stdout`.
     It needs tagged chunks on the one stream.
5. *The kernel lock.* It becomes the queue's head, as in Q.

**JavaScript today, per host, for comparison.**
- A page-world exec: a promise or timer it left pending runs on in the page, and nothing cancels it.
- An isolated-world exec: the script runs on after its result, with its console capture off.
  - Detached, it is a task, cancelled through the debugger at the turn's end, on a page change or at the cap, and
    every verdict refuses its later served calls.
  - Not detached: what refuses its late calls was not verified.
- The JS sandbox (QuickJS): a fresh runtime per cell, kept after the cell returns only while an `ml` call it
  left open can still answer (item 3). Before item 3 was built it was disposed before the cell returned.

**The recommendation the decision was made on.**
- Build Q now: it costs little, and it is the round rule applied across turns.
- Build C next. It keeps (5) and needs no fork change, and it composes with `fn-surface`, where every function
  call from code is such a call.
- Build T only with conditions 1 to 4 met, behind the candidate rule.

## Asks from a detached cell (DECIDED 2026-12-18)

**Status: DECIDED; slice 1 (the worker) building in parts, not wired: a detached cell's ask is still refused at once
until the wiring PR, which lands last; slice 2 (the card) not built.** Shane decided the shape (relayed by the small-fixes lane), and the coordinator ruled
the rest inside it. The async lane builds slice 1 (the worker); the small-fixes lane builds slice 2 (the card, its
marks, the e2e). Every reason string and model line below is the string a row asserts (the card's lines, slice 2's e2e).

### Today

A detached cell cannot raise a nested ask. `raiseAsk` (`src/sw/sw-asks.ts:188-189`) answers `ended` at once, with no
card, no inbox item and no run-log entry, in two cases:
- after the turn: the run is gone from the asks' `runs` map, because the turn's settle removed it ("the run is not
  running here");
- inside the turn: `running(seq)` is false, because the detached step's DONE has already been emitted ("no step of this
  run is running under that seq").

So a detached `python_exec` cell, or a detached isolated-world `exec`, that reaches a call needing the person is refused
as if the person had said no, and no detach text tells the model this. The `emit` an ask writes through
(`lastStepEv`) dies with the turn, so the fix needs a surface keyed by the task, not by the turn.

### What changes

A detached cell's ask comes back to the person, as a card at the bottom of the chat, and the cell continues from the
answer. This covers the two executors whose detached code can make a call that asks: `python_exec` and an
isolated-world `exec`. A detached `ml.sh` call asks before it starts, never after, and `fetch_url`'s task (mode 1 on
`fetch_url`) runs no code, so neither raises a task ask.

The kinds a cell can raise, which are every `raiseAsk` call site a cell reaches: `fetch` (`sw-ml-fetch.ts`, consumer
`fetch`), `sh` and `put` (`sw-shell-call.ts`, consumer `sh`), and `sheet` (`sw-ml-table.ts`, no consumer). A `setting`
ask comes only from the model's own tool-call gate (`sw-run-host.ts`), never from a cell's code, so it has no task row.
The arrival asks belong to the run's navigation, not to a cell.

### The option: `on_ask`

The detaching call carries a tool argument, offered on `python_exec` and `exec`, where they offer `expect_ms` (while the
worker drives the run); elsewhere the tool definitions are byte-identical, with a row. `fetch_url` offers `expect_ms` and
not this: its task runs no code, so it raises no task ask. An unattended run is not offered it: every task ask there is
refused at once (ruled 2026-12-22).

- `on_ask: "ask" | "refuse"`, default `"ask"`.
- It only tightens. No value approves anything; `refuse` refuses a call that would otherwise ask, and a call a policy
  decides follows the policy under either value. An unattended run (a scheduled or delegated one) refuses every ask at
  once, as today.
- Only the exact string `"refuse"` refuses. Any other value asks, so a misspelt one shows a card and approves nothing; the
  value is compared and never converted.
- Under `refuse`, an ask already waiting when the call detaches is refused at the move.
- There is no `cancel` value: under `refuse`, an uncaught refusal already ends the cell, and the code decides whether
  to catch it.

The parameter's description (`ON_ASK_PARAM`, `src/sw/sw-on-ask.ts`; the coordinator's text, 2026-12-22):

> Only matters if this call detaches. "ask" (the default): a call its code then makes that needs the person's approval shows a card and waits for the answer. "refuse": such a call is refused without asking, and so is one already waiting when this call detaches. A refused call fails the way a call the person denied does.

The detach texts (`pyDetachedText`, `execDetachedText`) gain one sentence, before `SIGN_IN_HINT` where there is one and
before "Its result arrives as" in `execDetachedText`:
- under `ask`: "A call it makes that needs approval asks the person and waits up to 5 min for the answer." The figure is
  read from `ASK_WAIT_MS`.
- under `refuse`: "A call it makes that needs approval is refused without asking (on_ask \"refuse\")."
- in an unattended run, whatever the option: "A call it makes that needs approval is refused: this run has nobody to ask."

A known limit: between turns a detached cell has no `ml.sh` until a policy-allowed `ml.sh` call can run there, so the
`ask` sentence is not true of `ml.sh` between turns. The limit is stated here and not in the model's text.

### The order a task's call is decided in

Each step has its own row.

1. **A policy.** The same judge as an attached call (`judgeCall`, on the same resolved facts). An `allow` runs the
   call; an `always reject` refuses it. This includes a policy added after the person pressed Deny the rest.
2. **Deny the rest.** For a call that would otherwise ask, a Deny the rest the person pressed for this task refuses it,
   with no card.
3. **The option.** `refuse` refuses the call with no card; `ask` raises the card.

Deny the rest is the person's standing answer "deny" to every call of that task that would ask. It never approves
anything and never refuses a call a policy allows. It is held in the worker per task id and on the task's durable row;
only the person's answer sets it (a policy's, the worker's or an external answer denies that call alone), no cell and no
model call sets or clears it, and the task's end clears it; its scope is that task only. Cancelling every task is the task list's job, not this button's.

### The reasons the code reads

After the consumer's existing prefix (`ml.sh: `, for example), as an attached refusal reads today:
- Deny the rest: "refused: the person denied this task's remaining calls that need approval"
- `on_ask` refuse: "refused without asking: this task was detached with on_ask \"refuse\""
- a policy: exactly what the attached call reads for the same call and policy, from the same code (the re-judge's
  `the policy "<label>" refuses it`, `sw-consent.ts:128`, included). No new wording, no second path.
- nobody answered: the existing "nobody answered in time" (`sw-asks.ts:237`), after the existing five minutes
  (`ASK_WAIT_MS`).
- the person's Deny: the existing note, unchanged.
- the worker stopped while the call was in flight, an ask waiting or not: "ml.<name>: the extension restarted before
  this call answered. It may not have run.", code `Failed`, not a refusal ("After a worker eviction", below).

The three refusals made without the person (Deny the rest, `on_ask`, a policy) read three different strings, and the
restart's failure a fourth.

### Same judge, exact call

A task ask is judged as the attached ask of the same call would be, and the person's Approve covers that one call
only: the card offers no "Always allow" and no remember. The cap of `MAX_ASKS_PER_STEP` (64) counts per task, so a
task looping over a call stops raising cards past it (`limit`), as a step does. Past it the cell reads `TASK_LIMIT_REFUSED`,
"this task already asked 64 times; make fewer calls that need approval in one task" (the step's own `LIMIT_REFUSED` says
"step"), each time, and only one closing record of those calls is stored, carrying their count (`refusedCount`).

A run holds at most `MAX_WAITING_TASK_ASKS` (8) task asks waiting at once, across its tasks, since 64 per task does not
bound N tasks. A ninth task's call that would show a card settles `limit` with no card, and the cell reads
`WAITING_REFUSED`, "this run already has 8 asks waiting for the person; wait for an answer before another call that needs
approval". An ask queued behind its own task's waiting one is not counted, nor is a refusal made with no card; a `limit`
settle counts toward its task's 64. The figures in both texts are read from the constants.

### Re-judged when a policy changes

A waiting task ask is a showing card under POLICIES.md, "On every call not yet started": it registers in
`pendingApprovals` with its consumer and resolved facts, and `rejudgePending` (`src/sw/sw-consent.ts:118`) re-judges it
with the same code it uses for the attached card. That function re-judges `fetch`, `sh`, and a `setting` of the
ordinary class (`sw-consent.ts:123-125`); a task ask is only ever `fetch` or `sh`. A `sheet` ask has no consumer, so it
is not re-judged: a stated limit, as for the attached `sheet` card. There is no second re-judge path.

A call a policy answers settles carrying `by: { policy: <label> }`. Today the ask's resolve drops the policy's
`source` (`sw-asks.ts:251-254`), so no attached nested ask says a policy answered it either; slice 1 adds `by` to both,
with a row for each surface.

### Beside the turn's card, and other asks of the same task

A task ask does not hold the turn, and the turn's own approval card does not hold it: both can show at once, each with
its own answer. A task has at most one waiting ask. A second ask from the same task while one waits (Python's `asyncio`
can make two calls at once) waits behind it. Its five minutes (`ASK_WAIT_MS`) count from its call's arrival (the
`ML_CALL` the worker holds while it waits), not from when its card shows: the bound is on how long that message is held,
which a queue does not pause. It shows with whatever time is left; with none left it settles once, "nobody answered in
time", with no card and no second event. Deny the rest settles a queued ask at once.

Two different tasks each have their own waiting ask at once, each with its own five minutes: answering one settles only
that one, and Deny the rest on one task leaves the other task's waiting ask asking (row 29).

### When the task, the run or the worker ends first

| What happens while the ask waits | The task | The ask |
| --- | --- | --- |
| The cell finishes (or fails) | ends | settles `ended`, `taskEnd: "finished"` |
| The person cancels the task (the task tool, the task list) | cancelled | settles `ended`, `taskEnd: "cancelled"` |
| Stop on the session | runs on (Stop, "Stop: kept as it is") | keeps waiting; the person can still answer |
| A turn-bound task's turn ends (a detached `exec`) | cancelled by `endTurnTasks` | settles `ended`, `taskEnd: "run-ended"` |
| Hold | runs on ("A hold holds delivery, not work") | keeps waiting; an answer resumes the cell, not the session |
| Archive, delete, release | cancelled by `endTasks` | settles `ended`, `taskEnd: "run-ended"` |
| The run's page changes | cancelled by `cancelPageTasks` (or `orphaned`, its cancel not confirmed) | settles `ended`, `taskEnd: "page-left"`, in both |
| The worker is evicted, the task survives | runs on (its kernel is in the offscreen document) | the cell's call fails at once with the restart text; the stored ask settles `ended`, `taskEnd: "ask-lost"`, at the next worker start (below); `cancelled` when the row says the person stopped it (the read-back sends the cancel again) |
| The worker is evicted, the task ended or is gone (as its row reads back, the probe's answer first) | as read back | settles `ended` with the task's end as the row reads back: `finished` for done, `cancelled` for cancelled (a cancel the page's change or the run's end made included), `restart` for anything else (failed, orphaned at rehydration, a cell that ended unheard) |

A call from a task whose row is not `running`, or whose end is decided (its end being recorded, a cancel that claimed
it, the person's Stop of the task, the model's `task cancel` once asked), is refused on every path, a policy's allow
included, as its card would settle it: `<the call> was not approved (the run is not running here)`. It is checked where the call arrives
(the wire) and again just before its effect (`ml.sh`'s start and its version probe, each `ml.sh.put` write,
`ml.fetch`'s request), so a task that ends while its call is judged starts, writes and fetches nothing. A detached
`exec`'s task is ended only through its lease's cancel, from which its guard refuses every served call with the exec's
own words.

An Approve that arrives after the ask settled runs nothing: `SET_APPROVAL` for a settled or unknown ask id is refused
and changes nothing.

### What a detached cell can still ask for (DECIDED 2026-12-20; (A) built, (B) not built)

**Status: DECIDED; (A) BUILT, (B) not built.** Two gaps the wiring left, found by e4's rows on #2549: an ask the cell raised before it
detached, and an `ml.sh` call it makes between turns. Shane decided the first (the ask moves to the deck) and that a
Stop ends the turn, never background work; the coordinator ruled the rest. The async lane builds both, (A) first, each
after e4's row list is with the coordinator; for both, e4's rows are live before the build PR merges ((A) changes who can
answer an ask and under which key, (B) is a shell call with no turn live). No model-read text changes in either: every
answer a cell's call gets is one that exists today.

#### (A) An ask still waiting when its cell detaches moves to the deck

Before (A), the ask was raised under the step (`raiseKept`, `sw-asks.ts`), and the cell's call waited on it. After the
detach, inside the turn, an Approve found no running step and ended `ended` with `STEP_NOT_RUNNING`, so the call was not
made, while a Deny kept its outcome; at the turn's end, `hostAsks`' settle ended it with "the run's turn ended before
anyone answered". A cell blocked on an approval was refused although the person never said no.

What holds now:
1. **At the detach** of a `python_exec` or isolated-world `exec` cell, in the worker and before the step's DONE, every
   waiting ask of that step's seq is handed to the task's asks. A step is one call, so its asks are that cell's (a
   change to concurrent rounds would key this by call). A detach that fails midway leaves the ask with the step: it is
   never in both places and never in neither.
2. **The same ask id carries over**, so a click on the step's card that lands after the move resolves the task ask. The
   move keeps the answerer check the step ask had: the same sender class, run and session.
3. **The step's copy settles as `moved`**, a new `AskState`, stored and exported (both exports and `run.json`'s schema
   carry it), drawn without buttons as moved to the task. A step ask written by older code reads back and draws as
   before (an upgrade row). The raw view shows what the model's call got, as now.
4. **It is registered as a raised task ask is**: its key, its ender, `pendingApprovals` with the same consumer and facts
   (so `rejudgePending` re-judges it), the task row's `askWaiting`, and an `agent-task-ask` event. `expiresAt` is its
   call's arrival plus `ASK_WAIT_MS`: the five minutes count from the arrival, never from the move. One whose five
   minutes ran out at the instant of the move settles `timeout` with the existing "nobody answered in time".
5. **The decision order runs at the move** ("The order a task's call is decided in"): a policy that now decides it
   settles it: a deny refuses it without asking, and an allow runs the call once with no card and writes a run log line;
   a judge that throws leaves the ask to the person. `on_ask: "refuse"` refuses it, and the step's copy then shows
   `OPTION_REFUSED`, not a bare `moved`. Deny the rest cannot be set yet, the task being new.
6. **It counts** toward the task's 64 and the run's 8; a move past the 8 settles `limit` with `WAITING_REFUSED`. Several
   asks of one step (Python's `asyncio`) move in the order they were raised: the first shows, the rest queue behind it.
7. Asks of a step that did not detach still end at the turn's end, as today. "After a worker eviction" applies to a
   moved ask unchanged.

Rows owed: an Approve before and after the move each run the call once; an Approve racing the move runs it exactly once
or is refused with `OPTION_REFUSED`, never both and never neither; a Deny after the move; the five minutes from the
arrival, and ended at the instant of the move; the turn's end leaves it waiting; a policy added after the move settles
it; `on_ask` refuse at the move; the 8 at the move; two asks of one `asyncio` step; an eviction after the move (the
restart text, `ask-lost`); a step that did not detach; the upgrade row. e4's rows: `SET_APPROVAL` for the moved id from a
page sender, naming the step's seq, another task or another run, is refused; a page-built run's ask never moves (it has
no task asks); a covered (privacy) run's moved ask follows the task-ask rule; a detach failing midway.

#### (B) `ml.sh` from a detached cell between turns; a Stop ends only the turn

Today `ml.sh` is a member of a cell's realm only while the run's TURN controller exists (`shContextFor`,
`sw-ml-wire.ts`). So between turns a detached cell's `ml.sh.run` answers Absent, with no card and no policy; inside the
turn the call's signal is the turn's, so a Stop aborts a detached cell's nested `ml.sh` call, against "Stop: kept as it
is"; and `put`'s origin is read from the turn's record, gone between turns.

The change, for a client the detach marked (its task set by worker code at the detach) only; an unmarked client is
unchanged:
1. **Its member needs the run hosting its task asks and the task row `running`**, not the turn's controller. Its ask is
   already the task's (the deck, the decision order, `on_ask`). The mark fails closed: after a worker eviction, or for a
   row that is not `running`, the client is unmarked and has no `ml.sh` between turns. A second cell of the run that is
   not detached never inherits it; a client marked for task T has no shell once T has ended.
2. **Everything the turn used to prove is read again at the call**, from worker state: the shell Settings switch and the
   host connection, the run's runtime capability, the session the host's namespace comes from, the attached roots. Off
   or gone, the call gets the existing Absent, refusal or host error.
3. **Its signal is the task's**: the task's end (a cancel from the task tool or the task list, the run's end, a page
   change, the cell's own end) aborts it, a Stop never does.
4. **`put`'s origin is the one the task's turn started from**, stored on the task row at the detach (a new field,
   worker-written from the turn's record, never from the request; declared in the state registry from its first
   commit). Remote means what it means inside a turn: that record says the turn was started from another device, and
   `put` refuses with `PUT_REMOTE`; a row with no stored origin (written by older code) refuses, as an unknown origin
   does today.
5. A nested `ml.sh` call never detaches itself (`lease: false`): it runs to its own cap under the cell's task.
6. Scrub and secrets as inside a turn: a registered value is faked to the cell and scrubbed from the output, and `put`
   after approval is the only crossing. A nested ask counts toward the task's 64 and the run's 8. A call a policy allows
   between turns runs with no card, as `ml.fetch` does, and is written to the run log, so the person can see afterwards
   that it ran.

Rows owed: between turns a call shows a card in the deck and runs on Approve; a policy allows one with no card (and its
run-log record); `on_ask` refuse; a Stop leaves a nested call running, a task cancel and the run's end abort it; the shell
switched off, and the host gone, between turns; after an eviction and for an ended row, no `ml.sh`; `put` with a remote
and with no stored origin. e4's rows (a new execution surface: a shell call with no turn live): a page cannot mark a
client; a marked client of another run cannot reach this run's shell; the task's end ends the shell; an undetached
second cell has none; the origin and the task id are never taken from the cell's message.

#### A site that loses the agent level

A site's run can hold detached tasks and their waiting asks when the person changes the site's levels. What happens
depends on what the site keeps, and is the same during a turn and between turns. A run the person started is touched by
neither.

| The site | The turn | Its waiting task asks | Its detached tasks |
| --- | --- | --- | --- |
| keeps `use`, loses `agents` | ended with `CANCELLED_NO_LEVEL` when one is running | settle `cancelled`, with `CANCELLED_NO_LEVEL` as the note; a later Approve runs nothing | cancelled |
| loses `use` | handed to the worker (`nav-handover.ts`) | stay pending and answerable by the person | keep running, the person's |

1. **Keeps `use`, loses `agents`.** The tasks act for a site that may no longer have agent work done, and the site's
   next turn is refused (`gatePageTurn`, "noLevel"), so nothing they do can reach a turn the site holds. Each ends as a
   Stop from the task list ends one: claimed, `cancelled` (`orphaned` when its executor does not confirm the cancel),
   one record with the reason `level-lost`, and one line parked in the inbox, `[task <id> cancelled after
   <n> s: this site may no longer start agents.]`. No turn starts for it. A task whose end was already decided keeps
   that end. The asks settle before the tasks are cancelled, so each settles once, with the no-level note, never with
   the task's end.
2. **Loses `use`.** The handover makes the run the person's, and a person's run works on any page, so its tasks and
   their asks stay as a Stop leaves them. A call they make from then on is routed for an unapproved page as any is.
3. **A call still attached when the level goes.** It is no task yet. A call that started while the site held the level
   loses its detach when the level goes; a call started after belongs to a turn that was allowed to start. The worker
   stamps each call as it hands it to its tool, reading the turn's abort in the same step, and the loss is stamped in
   the step that aborts the turn. A call that detaches with a stamp at or before the loss, or with none, ends at once as
   in 1: `cancelled`, one record, one line, no call served. An `ml.sh` call made inside a cell or a script has the stamp
   of the call it was made from. A second loss moves the time forward; the run's end drops it. The stamps are in the
   worker's memory only: an eviction loses them, together with every attached call they were for.
4. **A worker that starts later.** The run's start approval names its site. A worker reads the approvals back as it
   starts, and a run whose site no longer holds the level has its stored running tasks cancelled then, as in 1. An
   approval dropped for a lost level stays stored until the run's tasks have ended, so a worker that dies during the
   cancel leaves the next one what it needs. That stored copy is kept at the scope `always`, so if the site holds the
   level again by then, a site at "ask" is asked for again.
   A task cancelled for a lost level is stored with `levelLost` until it has ended, so a later worker sends the cancel
   again, as it does for the person's Stop, whether or not the site holds the level again.
5. **The tab the run was allowed on closes.** The approval goes with its tab. The run's site stays named (`ml_run_sites`,
   run to origin) while the run has a turn, a running task or a result no turn has read, and rules 1 and 2 hold for it: a
   lost level ends the turn, the asks and the tasks; a lost `use` drops the entry and leaves them the person's. The entry
   approves nothing. It names the site that started the run; a hand-over to the worker or a move to another tab changes
   neither. A new approval of the run takes its place. A tab's close waits for the stored approvals to be read, since the
   close may be what started the worker.
   The entry and `levelLost` are in session storage: neither outlives the browser session, and neither does a task.
   What was stored before them reads back as before (no entries, a task not lost).
6. **A call does not start once its turn is stopped**, whatever stopped it. Each tool that can detach (`python_exec`,
   `exec`, `fetch_url`, `ml.sh`) reads the turn's abort right before the cell, script, request or program is started. A
   stopped turn's call never becomes a task.
   The same holds for every send that acts on a page, runs code in it or reads it for the call: a page tool, a
   debugger's input, evaluate, selector lookup or screenshot, a question a `look` or a cell's `ml.table` asks, a tab a
   `navigate` opens. The debugger's own setup is bounded at its start: the abort is read in the synchronous step of
   the attach, so no attach starts for a call whose turn is stopped; a detached exec's own hold reads its task's end
   there, and a rendered fetch's tab the fetch's abort. The setup commands after it (finding or making the world to
   evaluate in) are not read one by one, and run nothing of the call: the evaluate that follows reads the abort again.
   The turn's abort is read in the synchronous step of the send, and it is the abort of the turn that made the call,
   never a later turn's. A click or a type stopped part way sends the release of each key or button it pressed and
   nothing more (`tests/stop-send-sites.test.mjs` walks the send sites).
   A screenshot a page asks for itself (`ml.screenshot`, a look of a run the page still hosts) is outside a turn's Stop:
   the request names no run, and an approved page may make it at any time.
   The code of a stopped turn that is still being interrupted has its own `ml` calls refused as they arrive, a policy's
   allow included, and `ml.fetch` reads it again right before the request, as for a task that is not running.

### After a worker eviction

A call that waits on an ask is never held apart from its message: no production `ml` member defines a wire `gate`
(the "answer `ask` first, push the answer later" path in `ml-wire-serve.ts` is unused), so every nested ask is awaited
inside the worker's `ML_CALL` handler while the offscreen document's `chrome.runtime.sendMessage` stays pending. When
the worker stops, that promise rejects at once (about 50 ms after `ServiceWorker.stopAllWorkers`, measured in
`tests/e2e/ask-after-restart.spec.mjs`).

What the cell reads. The offscreen document cannot tell a call that waited on a card from one whose effect already ran
(an `ml.sh` program started, a fetch made), so both `ML_CALL` relays (the Python cell's and the JS sandbox's) answer a
rejected message with one text, code `Failed`: "ml.<name>: the extension restarted before this call answered. It may
not have run." (`restartedCallText`, `src/offscreen.ts`). Chrome's own transport message never reaches a cell. This
holds for attached and detached cells alike, and it is not a refusal: "refused: the extension restarted before anyone
answered" is no text a cell reads; it is only the meaning of the `ask-lost` settle and its card line.

After the eviction the cell's wire client is gone (worker memory; nothing reopens it), so its later `ml` calls are
refused with "this sender cannot call ml over the wire" (`sw-ml-wire.ts`).

Slice 1, for a task ask:
- **The durable task row gains `onAsk`, `rest` and the waiting ask (`askWaiting`).** `askWaiting` is the ask whose card
  shows, as its `agent-task-ask` event keeps it (the stored scrub's copy, `state: "pending"`, no other field): set when
  the card shows, cleared at every settle, never a queued ask. A value of another shape, or naming another task, is
  dropped at read-back. Absent `onAsk` reads as `ask`, absent `rest` as not denied; only the person's click sets `rest`,
  and only the task's end clears it. No alarm and no wire
  client fields: the cell is already answered by the relay.
- **The task row keeps its step's numbers (`stepNo`, `localStep`).** Beside `step`, the offset seq of the call that
  detached it, the row keeps that step's cumulative number and its per-turn number, read at detach from the turn's own
  step events (`stepsByRun`, worker memory: a call is detached only by the worker hosting its step, which drew that
  step's event, so a task detached after an eviction, mid-turn or not, gets the numbers); a later step or a later turn
  does not change them. They are read back only as two whole numbers, or not at all. A row without them (stored before
  them, or detached by a call whose seq was not one of the turn's steps) names its seq for `task.seq`, `task.step` and
  `task.localStep`, as the code before them did: for such a row the card's step number and its link may name the call's
  seq, not its step. Stored before them, that can only be a task detached before this change and still running after it,
  as task rows live in session storage and end with their task.
- **The sweep.** A worker start by any cause settles each stored waiting task ask `ended`, with the task's end as the
  row reads back (the table above), before the worker serves stored events or an answer: an Approve on a card whose
  worker died wakes the worker, the sweep runs first, the ask settles `ask-lost` while its task runs on, and nothing is
  performed. A cell that ended in the gap is read through the probe first, so it never reads as running. The sweep
  closes only asks whose row this worker can read: a row dropped at read-back (a version it does not know) leaves its
  ask unclosed, a stated limit. A stored ask whose five minutes ran out during the outage settles the same way, once, never
  `timeout`: the restart ended it. Only an ask read back from storage is swept, never one the worker shows itself.
  Hosting a run's task asks starts the sweep, and a run unhosted before its read-back is done keeps its stored asks
  on their rows for the next host. A task's call made before it finishes waits for nothing: it settles at once
  the stored asks already read back, so a new card never takes a stored ask's place, and leaves to the sweep a row not
  read yet. An Approve that reaches a fresh worker before the sweep finds no gate and runs nothing.
- **Readers without the sweep** (the archive, a restored backup, an export opened later) draw a task ask whose run is
  not live as lost, never with live buttons, and invent no `taskEnd` in the stored data: "This question can no longer
  be answered." A waiting ask past its `expiresAt` reads the same in every reader, the live sidebar included. An export
  is read with no live run, so a waiting ask reads lost there too. A reader that meets a `taskEnd` value it does not
  know (an older reader, a newer value) shows the ask as ended, "Ended.", with no invented wording.

**The wall, a bound and not a guarantee.** Chrome stops a worker whose message event has been pending about six minutes:
measured with no debugger attached, a pending `sendResponse` was stopped at about 360 s and the late answer lost (A0,
2026-12-18), beside the earlier 345 s answered and 390 s lost (`docs/dev/async-calls.md`). The wall counts from the
`ML_CALL` event's start; the ask's five minutes count from the ask (the call's arrival, for a queued one). So the margin is
about 45 s minus whatever the call spent before it asked, and a call that runs on after a late approval can cross the wall
too. When it is crossed, the cell reads the restart text above and the ask settles once. No keepalive is added.

After a restart the cell's later `ml` calls are refused as above ("this sender cannot call ml over the wire"); no text
the model reads changes for it.

### Rules the card keeps

- **Only a person answers.** Only a person's click on an extension surface answers a task ask. Nothing a page posts
  reaches the card or its answer: `SET_APPROVAL` stays origin-authenticated, as for every ask. An answer from the hub
  or a phone follows the existing approval rules, unchanged.
- **It never displaces another card.** The task card's slide-in never moves, covers or takes focus from another
  card's buttons. Slice 2 owes the row.
- **Privacy mode.** For a covered tab, the task card shows what an attached ask card shows there, and nothing new is
  stored. Notifications carry nothing beyond what NOTIFICATIONS.md allows.
- **`site` is display only.** The `site` field on a task ask is display only, as item I of the card's plan rules it:
  no decision reads it.
  A task ask carries its call's `site` for display only, kept when `askSiteIn` accepts it against the cell code the task's
  row keeps (`cell`, at most 64 KiB of UTF-16 units, set at detach for a python_exec cell, stored with the row, never in a
  model view), as an attached step's ask keeps it; with no such code, or a row stored before the field, it carries none.
  The code is stored only while the task runs, and only when the registry has been read and finds no registered value in
  it; a cell it withholds stays in memory, and its asks show no site at all (the offsets are the raw cell's, the copy a
  card boxes them in may differ in length), nor does an ask raised while the registry is cold. When storage refuses the
  table with its cells, the copy stored in its place has none (logged `persist-failed` / `quota-cells-dropped`), and an
  ask raised from a table read back after that shows no site. An ask already waiting keeps the `site` its stored record
  holds.
  The card draws the cell's code around the call, two lines either side of the span, through the step's own code block,
  each drawn line held to 240 UTF-16 units with an "…" at each end that was cut, never inside a surrogate pair. A
  context line is cut from its start. The line the span starts on is windowed so the span's start is in view, and its end
  too where it fits. The mark follows the cut, and a span longer than the window runs to the closing "…". "Show the whole
  cell" draws every line whole with the mark kept; the cut is display only. A card draws no site at all when the copy
  the step draws differs in length from the raw `code` the offsets are into.
- **Upgrade.** A task row and saved step events written before slice 1 (no `task`, `by`, `rest` or `taskEnd`; no
  wire client or seq in the row) read under slice 1 as they read today: a running task with no waiting ask, and asks
  drawn as attached asks.

### The contract

Optional fields on `StepAsk` (`src/contract/contract-debug.ts`); no new `AskState` value.

- `task?: { id: string; seq?: number; step: number; localStep: number; detachedAt: number }`: only on an ask a detached
  task raised. `seq` is the offset seq of the call that detached the task, as its task row keeps it: the ask is keyed
  `${runId}:${seq}#${askId}` and a card answers under it. Where the row has one, the seq the cell's call passes is not
  used: a task is the one call of one step, and the row is the worker's own record of which. `step` is the cumulative
  step number (`DebugAgentStep.step`), the key `reveal` takes and the step whose `arguments.code` the card draws;
  `localStep` is the per-turn number the card shows; both are the detaching step's, as that step's event carries them.
  `detachedAt` is epoch ms. `seq` is absent on an ask stored before it. There is no `task.code`: a task is the one call
  of one step and never re-runs, so its source is always that step's `arguments.code` (`python_exec` passes it to the
  kernel unchanged, `sw-python.ts`; an `exec` is site-checked as an attached ask of that step is).
- `by?: { policy: string }`: a policy answered the ask; `state` says which way (`allowed` or `denied`). Attached asks too.
- `rest?: true`: the person answered with Deny the rest; `state` is `denied`.
- `taskEnd?: "finished" | "cancelled" | "run-ended" | "page-left" | "restart" | "ask-lost"`: only with `state: "ended"`
  on a task ask. `page-left`: the run's page changed and the task, bound to the old page, was cancelled, its cancel
  confirmed or not. `restart`: the task did not survive a worker restart; `ask-lost`: the task survived and only the ask was lost.
  `note` stays free text.

The answer for Deny the rest is `{ approved: false, rest: true }`, on the existing `SET_APPROVAL` decision object.

- `refused?: "option" | "rest" | "limit"`: the ask was refused with no card, by `on_ask: "refuse"`, an earlier Deny the
  rest, or a limit (the task's 64, the run's 8 waiting). `state` is `denied` and `note` the reason the cell received.
- `refusedCount?: number`: only on a task's one closing record past its 64, the number of its calls refused past it.
  Absent means no count is shown, never 0.
- `expiresAt?: number`: only on a task ask, when it settles "nobody answered in time" (epoch ms): its call's arrival
  plus `ASK_WAIT_MS`, set once by the worker, never recomputed and never taken from a page or a cell.

`expiresAt`, `refusedCount` and `taskEnd` reach the card and the export only: never the cell's outcome (what the code
reads), `run.approvals` (which the model may read), or the page-hosted loop's step event. A row pins each.

A call refused by an earlier Deny the rest, by `on_ask: "refuse"` or by a limit shows no card; it leaves a settled record,
born settled: one event, never pending, with its `refused` cause, never in the waiting count, "Needs you", the 8-waiting
bound or a notification. These count toward the task's 64.

**Where a task ask is stored.** Each state of a task ask is its own event, `{ kind: "agent-task-ask", ask: StepAsk }`,
with `ask.task` required, not a re-emit of the step (a re-emit appends and would copy the step's result at each state
change). Storage and both exports keep one entry per ask id, the latest in stream order, a settled one never reverting;
the mark at `task.step` is derived when read, never written on the step. It stores what an attached ask stores on its
step, through the same scrub, and never enters the page-hosted loop's event list.

Each task ask joins to its task: the first message carrying `task: <id>` (the export's message `task` and `atStep`), or
the `task` tool step whose `arguments.id` is that id (row 30). A task read from code through `ml.current.tasks` is not
tagged: a stated limit.

### The run log

Subsystem `consent`, the attached ask's (lowercase slugs, or the record is dropped). Raising a task ask writes nothing;
each settle writes one record, level `warn` unless allowed:
- `task-ask`: a task ask settled, `reason` its `state`, `detail` `{ kind, seq }`, `ms` how long it waited. A person's
  Deny is `task-ask` `denied`.
- `task-ask` with `reason` `ended`: a stored ask settled at the next worker start, `detail` `{ kind, end }`, `end` its
  `taskEnd` (rows 23, 24).
- `task-ask-refused`: a call refused with no card, `reason` and `detail.cause` the ask's `refused`, verbatim: `option`
  (row 5), `rest` (row 6) or `limit` (the run's 8 waiting, row 31); `detail` `{ kind, seq, cause }`. N later calls
  refused give N records. An unknown cause is never written: the record falls back to `task-ask` with the state.
- Past a task's 64, the first refused call writes one `task-ask` `limit`, when the task's closing ask is made; later
  refused calls write nothing and count only in its `refusedCount` (row 32). The kind tells it from the 8-waiting
  `task-ask-refused` `limit`. A run's refusal records share the 200 per-run cap with its other records.

The model reads these records through `ml.current.log`, without `key`, tab, origin or run (`currentLogRecords`); the
cause it reads there is the one its cell's error already named. Its view of the `ended` record has no `end`: `taskEnd`
reaches the card and the export only, so the model reads `{ kind }`; the raw record the person's Execution log and the
export read keeps `end`.

A log written before `task-ask-refused` existed records a no-card refusal as `task-ask` `denied`, which cannot be told
from a person's Deny. It is not migrated.

### The card (slice 2, the small-fixes lane)

Approve and Deny, the vocabulary of every other ask card, and a third button.
- Header: "An earlier cell is asking for approval"
- Subline: "Detached from step {localStep} at {HH:MM}. It kept running and has reached a call that needs you." The date
  is added when the turn spans days. The step number and time are our own values; the cell's code and the call's facts
  are outside text and render exactly as the attached card renders them.
- Buttons, their tips through `cursorTipOn`:
  - "Approve": "Run this call. The cell carries on."
  - "Deny": "Refuse this call. The cell gets an error it can handle, and carries on."
  - "Deny the rest of step {localStep}'s cell" (its label names the task by its step): "Refuse this call and any later
    call from this cell that would ask you. Calls your policies allow still run, and other tasks are not affected."
- Settled lines, never with a button:
  - Approved: "Approved."
  - Denied: "Denied."
  - Deny the rest: "You denied this cell's remaining asks. Calls your policies allow were not affected."
  - Nobody answered: "No one answered in time: denied."
  - `taskEnd` `finished`, `cancelled`, `run-ended`: "The cell ended before you answered: it {finished | was cancelled |
    stopped with the run}."
  - `taskEnd` `page-left`: "The cell ended before you answered: it was stopped when the run left the page it was
    using."
  - A policy: "Answered by a policy: the policy \"{label}\" {allows | refuses} it." These are the re-judge's words today;
    if the attached card's change, this line changes with them.
  - `taskEnd` `restart`: "The extension restarted, and this cell's task did not survive it."
  - `taskEnd` `ask-lost`: "The extension restarted while this waited, and the question was lost. The cell kept running;
    this call was refused."

#### The deck (slice 2b-B; decided by the person 2026-12-19)

A run's waiting task asks are ONE container at the bottom of the run, not a list: one card per task, one card shown.

- At most MAX_WAITING_TASK_ASKS cards (the worker's bound). A task shows one waiting ask at a time; its later ask queues
  in the worker and takes the same card when the first settles.
- Order, `deckOrder` (task-ask-deck.ts), in this precedence:
  1. the shown card stays shown while it still waits: an arrival never displaces it, whatever its time left;
  2. an arrival goes to the BACK, and only the count changes;
  3. only when the shown card leaves (answered, settled by the worker, its task ended) does the least `expiresAt` pick
     the next shown card; ties go by raise order (`raisedAt`, then id).
  A reloaded panel has no shown card and starts from rule 3. The deck keeps no state the worker's events cannot rebuild.
- The hold: an approval card's answers ignore input for DECK_INPUT_HOLD_MS (400 ms) after the card appears or is moved by
  anything but the person's own move, and look it (`aria-disabled`, dimmed). A press answers only the card it began on.
  - It holds for the deck's cards, its first one included, a step's own approval card and an ask inside a running step:
    every button of the shared answer row (`ApprovalRow`). The submit of the "Deny, and say why" dialog is outside it: it
    only denies, and the dialog opens from a held button.
  - A move is any of the card's buttons standing more than HOLD_TOLERANCE_PX (1 px) from where it stood when the hold last
    started or, once that hold is over, from where it stood at its end, however slowly it got there. The hold then starts
    again. A pointer press is also refused when its button no
    longer stands where the hold last found it. The person's own scroll (a wheel, a finger and the momentum it leaves, a
    scroll key) is no move, unless the content changed height in the DECK_INPUT_HOLD_MS before it: that scroll may be the
    view following.
  - An approval card's answers ignore a press for a moment after anything that covered them is gone. What covers them is one
    list (`src/sidebar/transcript/answer-covers.ts`); they take no press while covered either.
  - A pointer press must begin and end on the same button, both while the answers are open. A keyboard press is on the
    button it belongs to and waits for the same hold.
  - The person's own move (previous, next, the arrow keys, a swipe) starts no hold.
  - The corner card's own answer row and its keys are under the same hold. A card that takes the focus answers a key only
    after the person has acted in it. A card does not take the focus from a field the person is typing in.
  - While a card waits and the view follows its bottom, the follow lands in the frame that grew instead of gliding, so the
    card keeps its place and its answers stay open while an answer streams.
- Each card shows its time left from its own `expiresAt`, with one timer per deck; never negative, never "0 s left"
  while its answers are live. Past `expiresAt` the answers and the time left go and the expiry line ("If no one
  answers by {HH:MM}, this call does not run.", with the date when the day differs) stays until the worker's event
  settles the ask (no "lost" on a timer).
- A card that leaves without an answer from this surface leaves one line at the deck's foot, so the count never changes
  unexplained. The full record stays on the step that detached the cell (the settled lines above).
- Navigation: previous and next buttons, ArrowLeft and ArrowRight while the deck has focus, a horizontal touchpad
  swipe (one card per gesture). An arrival is announced to screen readers without moving focus.
- The subline's "step {localStep}" is a link that reveals the detaching step through `task.step`; answers key on
  `task.seq`.
- The rest answer is drawn only where the surface's host carries `rest` to the worker: the sidebar and the DevTools
  panel draw it; the chat page, in the extension or on the web, draws Approve and Deny alone until slice 2c gives
  `approval.answer` a `rest` field.
- Asks from a step still running stay drawn inside that step (the attached ask card), never in the deck.
- While a task ask reads `waiting` and has not been answered here, its call is marked in the detaching step's In code
  (`taskPauseSites`), as an attached ask's is, and the card's hover and focus light it. Its number is the deck's "{i} of
  {m}" (none for one card, or for an ask with no card), on an outline badge read as "Waiting call of an earlier cell".
- With the chat page (2c), not here: the touch swipe on the phone, and the calm view's arrival animation in `mobile/`.

Strings (accepted by the coordinator 2026-12-19):
- "{i} of {m}"
- Time left: "{n} min left" (whole minutes, rounded up, from a minute up), "{n} s left" (under a minute).
- "Previous call waiting", "Next call waiting" (the buttons' labels and tips).
- The live region, on an arrival: "Another call is waiting for you: {m} in all."
- The foot: "Step {localStep}'s cell stopped waiting: {the settled line, its first letter lower-cased}", for example
  "Step 2's cell stopped waiting: no one answered in time: denied."
- "Deny the rest of step {localStep}'s cell"
- The expiry line, on every card: "If no one answers by {HH:MM}, this call does not run." (`taskClock`: the date is
  added when the day differs).
- The deck's region label: "Calls from earlier cells waiting for you"

### Rows owed

Slice 1 lands in parts, each unwired, each with its rows, tests first and a reviewer's naming. The wiring (the first
product caller of `hostTaskAsks`) is its own PR and lands last: after the durable `rest` and waiting ask, the sweep, `by`, the
run log record and rows 23, 24, 27, 29 and 30, and after slice 2's card (or with it), with the red-team rows over the
whole surface live before it merges. No build of main makes a cell wait on a question the person cannot see.

1. A detached Python cell's `ml.fetch` that asks raises a card carrying `task` (id, cumulative step, local step,
   detach time); Approve runs the call and the cell continues with its result.
2. The same, Deny: the cell reads the person's denial, and carries on.
3. The same after the turn ended (the run gone from the asks' map): the card still shows.
4. A detached isolated-world `exec`'s call that asks, inside its turn (after the step's DONE): the card shows.
5. `on_ask: "refuse"`: a call that would ask is refused with "refused without asking: this task was detached with
   on_ask \"refuse\"", no card, one born-settled record (`refused: "option"`), and one run-log record, `consent`
   `task-ask-refused`, `reason` and `detail.cause` `option`.
6. Deny the rest: this call and a later would-ask call of the same task are refused, the later one with "refused: the
   person denied this task's remaining calls that need approval", no card, `cause: "rest"`; another task's call still
   asks.
7. Deny the rest, then an `allow` policy added: the next call the policy covers runs (an `ml.sh` call's unasked line
   names the policy; an `ml.fetch` call's run names it nowhere, a stated limit); a call it does not cover is still
   refused.
8. An `always reject` added while a task ask waits: the card settles with `by`, `state: "denied"`, and the code reads
   the attached reason for the same call and policy, byte-identical.
9. An `allow` added while a task ask waits: the call runs, the card settles with `by`, `state: "allowed"`.
10. An attached nested ask answered by a policy carries `by` too.
11. A `sheet` task ask is not re-judged when a matching policy is added.
12. The three no-person reasons (rows 5, 6, 8) are three different strings, and the restart text (row 23) a fourth.
13. A task ask and the turn's own card show at once, each answered on its own.
14. Two asks from one task at once: the second shows only after the first settles, with what is left of the five
    minutes counted from its call's arrival; with none left it settles once, "nobody answered in time", no card.
15. Each row of the table above: the task's end and the ask's `taskEnd`, `page-left` in both outcomes of a page change
    (the model's line for it unchanged, byte for byte), and Stop and Hold leaving it waiting.
16. An Approve after the ask settled runs nothing.
17. Nobody answers: the code reads "nobody answered in time" and the card settles `timeout`.
18. An unattended run's detached cell: every ask refused at once, as today.
19. Past 64 asks, one task's next call settles `limit`.
20. The `on_ask` parameter is offered on `exec` and `python_exec` only where they offer `expect_ms`; elsewhere, on
    `fetch_url` and in an unattended run the tool definitions are byte-identical.
21. The detach texts carry the one sentence for each value and for an unattended run, and nothing else changes.
22. The run log holds one `consent` `task-ask` record per settled ask, `reason` its state (row 2's Deny: `denied`);
    rows 5, 6 and 31 each hold `task-ask-refused` with their cause, one per refused call, and a person's Deny never
    does; read through `ml.current.log`, the record carries no `key`, tab, origin or run.
23. Evict the worker while a task ask waits: the cell reads "ml.<name>: the extension restarted before this call
    answered. It may not have run." within 5 s and carries on (the relay's text, the fix PR's row for an attached
    cell), and the stored ask settles `ended`, `taskEnd: "ask-lost"`, at the next worker start.
24. Evict the worker while a task ask waits and the task is gone at rehydration: the ask settles `taskEnd: "restart"`.
25. A message a page posts never answers a task ask (with the red-team pass).
26. Privacy mode: a task ask from a covered tab's run shows what an attached ask shows, and stores nothing new.
27. Upgrade: a task row and step events saved by the code before slice 1, read by slice 1, show a running task and
    attached-style asks, and nothing breaks.
28. (Slice 2.) The task card's slide-in does not move, cover or take focus from another card's buttons.
29. Two tasks each with an ask waiting: each has its own five minutes, answering one settles only it, and Deny the rest
    on one leaves the other's waiting ask asking ("its scope is that task only", above).
30. The export joins each task ask to its task, by the first message carrying `task: <id>` or the `task` step naming it.
31. With 8 task asks waiting in a run, a ninth task's call is refused `limit` with `WAITING_REFUSED` and no card; a
    queued call and a refusing task are not counted.
32. Past a task's 64 the cell reads `TASK_LIMIT_REFUSED` each time and one closing record carries `refusedCount`,
    logged once as `task-ask` `limit` however many calls it counts; that count, `expiresAt` and `taskEnd` reach no
    model surface, a row for each.
33. `deckOrder`: the shown card stays shown while it waits, whatever an arrival's time left.
34. `deckOrder`: an arrival goes to the back, behind the shown card, in raise order.
35. `deckOrder`: when the shown card leaves, the least `expiresAt` is shown next; ties by `raisedAt`, then id.
36. A reloaded panel fed the same events shows the card rule 3 picks, and the same "{i} of {m}".
37. After the shown card changes by anything but the person's move, a press at 399 ms answers nothing and its answers
    are `aria-disabled`; at 400 ms one press answers once.
38. A press that began on a card that has since left answers nothing.
39. The person moves to a card and that card expires in the same frame: the move started no hold, and the press that
    began on the card that left answers nothing.
40. Past `expiresAt` no answer is live and the time left is gone; nothing reads "lost" before the worker's event.
41. A card that left without an answer from this surface leaves its foot line; one answered here leaves none.
42. A queued ask of the same task takes the same card when the first settles: same position, the count unchanged, held.

The red-team pass asks, among others: can a page or the cell's code answer its own card, clear Deny the rest, raise an
ask under another task's id, or make the card render its text as ours.

### Open points

- **The budget.** The parameter costs 782 characters (about 196 tokens) per request where it is offered (two tools), the
  detach sentence 75 to 89 once per detach, a refusal 67 to 110 once (the two limits' texts the longest), and the restart
  text 78 to 81 (by the member name) once per call a stopped worker never answered; nothing is added to the system
  prompt. Both parts have their entries in PROMPT_BUDGET.md.
- **Background Python tasks (form T).** Its binding condition applies here unchanged: a task's call is judged and
  carded under its originating step, or refused, never under another step.

## The state machine

```
tool call
  ├─ background: true ───────────────────────────► handle now                 (mode 3)
  └─ synchronous, under a lease
       ├─ returns inside the lease ───────────────► value in this turn         (today)
       └─ overruns ──────────────────────────────► detached: handle + tail     (mode 1)
             ├─ await(id, ceiling) ──────────────► value, or detached again
             ├─ cancel(id) ──────────────────────► cancelled, or "cannot interrupt, no longer awaited" (interrupt first; the kill or "no longer awaited" only where rule 3 says)
             ├─ finishes on its own ─────────────► result through the run inbox at a turn boundary
             ├─ misses the expectation ──────────► a labelled wake through the inbox; the call lives on
             └─ the run ends ────────────────────► cancelled by its executor, or reported as an orphan

subscribe(on, times, ttl) ───────────────────────► id now; matches through the inbox         (mode 2)
   the inbox's delivery policy (model-owned, person-overridable) decides when a wake is injected,
   except an overrun wake, which it may only defer
```

### Rulings on the async lane's mode 1 design note (coordinator, 2026-11-07)

The lane's note (session-mail `20261107-1204Z-async-to-repl-specs-mode1-design.md`) is accepted with these rulings,
each of which amends the text above where it says otherwise:

- **`ml.sh` is a member, not a tool, so its lease sits on the call** (`shRun`'s await of `done`), and on overrun the
  member THROWS a `Detached` error carrying `{ id, elapsed_ms, lease_ms, expect_ms, tail }` in exec and as the same
  exception on the Python wire. Mode 1's "the tool call resolves with `{ status: "detached" }`" is the shape for a
  TOOL (python_exec, exec, a fetch); a member resolving with a value would hand a script `r.stdout === undefined`
  with no error, the plausible-wrong-answer shape this codebase designs out.
- **One deadline, one wake.** `expect_ms ?? SH_LEASE_MS` is the lease; the detach at that deadline IS rule 2's wake,
  carrying one of its two phrasings. After the detach no clock runs unless the model sets one (`task await
  timeout_ms`, itself leased, detaching again when it runs out). The finished result's inbox return is the other
  wake. No second wake at a multiple of the expectation.
- **One builtin tool, `task({ op, id, ... })`** with `await`, `cancel`, `tail`, and later `join` with `ids`, declared
  in the tool registry, dispatched in the worker with the run id from the loop, never from its arguments; a foreign
  or unknown id reads `UnknownTask`, indistinguishably.
- **One task table for every executor** (`sw-tasks.ts`, `defineState` `run.tasks`, scope run, lost on worker
  eviction), holding the executors' callbacks and never the script's word. Statuses: `running`,
  `done`, `failed`, `cancelled`, `orphaned` (`expired` joins with mode 2's subscriptions); a row exists only once a
  call has detached or was started in the background, so `detached` is not a status.
- **The inbox item is `{ text, origin: "task" }`**, injected as a user-role message at the step boundary as a steer
  is, kept apart from a person's steer by its origin in the transcript and both exports (the export rule: what the
  model saw, labelled). Only `sw-tasks.ts` sets that origin; a steer cannot claim it.
- **The run's end is the turn's end** (`settle`), as rule 4 says and as the keep does: a model that answers while a
  build is detached ends the build, and the `Detached` text says so in one line. A session continue does not keep a
  task. REVERSED 2026-11-12 (Shane) for `ml.sh` and `python_exec` by rule 4b: their tasks survive the
  turn and a result with no turn running parks in the inbox.
- **`ml.current.tasks` is computed at the snapshot's instant** (`withTasks` beside `withPolicies`, at both assembly
  sites), `elapsed_ms` from the snapshot's clock, the tail read through the row's bounded, scrubbed `tail()`; no row
  is kept live. RE-RULED the same hour on the lane's correction: a Python cell has no `ml.current` today (the
  Python facade exposes the server's wire members only; every `withPolicies`/`withRuntime` site is the exec isolated
  world or the dialect survey), so `ml.current.tasks` ships for JavaScript in the first PR; Python's parity there is
  the `Detached` exception on `sh.run` (an `MlError` carrying the task id), the same inbox return and the same `task`
  tool, which is the loop's and does not care which world started the call. "`ml.current` in Python" is an OPEN item
  below, its own piece of work.
- **Live `tail` on `ml.sh` reads the host's `peek`** (BUILT on `async/peek-tail`; `docs/dev/shell.md`; the unasked tail is 500 characters per stream, a `task tail` is the lines asked up to 8 KiB per stream with the whole stored as a pointer when cut): where `hello.peek` is absent the row's `tail`
  is null with the sentence saying so, never a fake empty string. History of the host op: The host op is a
  window-ml-host PR; no lane owns that repo today, so WHO WRITES IT IS A CALL FOR SHANE (recommended: the async
  lane, as a second slice after mode 1 merges, since it knows the shape it needs). DECIDED 2026-11-07 (Shane): the async lane writes it as its second slice after mode 1 merges: `peek { id, stream, offset, length }` reads the growing held file before `done`, with `read`'s 512 KiB range cap and `{ "$bytes" }` form, a paragraph in the host's `PROTOCOL.md` and a test in the host repo, from the lane's own clone of window-ml-host; the window-ml PR that consumes it names the host version it needs; the shape comes to the coordinator as a short note before the host PR, since it is a protocol change. BUILT 2026-11-08 in another shape: `peek { id, bytes? = 4096, at most 512 KiB }` answers both streams' LAST `bytes` kept bytes in one call (`{ id, stdout: { size, truncated, data } | null, stderr: … }`, SHELL.md's "PEEK DESIGN ACCEPTED 2026-11-08"); the `{ id, stream, offset, length }` op above was never implemented.
- **The host's 2-minute default stays the script's business**: the worker sends no `timeoutMs` the script did not
  give; the `Detached` text names the limit the call runs under.
- **Page-hosted runs do not arise for `ml.sh`** (it runs only in a worker-built run's isolated world); the
  navigation question is deferred to the exec executor, recorded here.
- **An extension-internal shell call never detaches**: `lease: false` on `ShCallContext`, settable only by worker
  code (`sw-library-proposal.ts`'s read), out of any script's reach.
- **`SH_LEASE_MS` is 15 s in `sh-call.ts`**, `// state: fixed`, marked a placeholder; the bench (arms 5, 15, 60 s over
  a fake host whose sleep outlasts the lease) runs before the PR leaves draft and its numbers go in the PR.
- **No UI in the first PR** beyond the run log and the state panel's registry view; the chip is a later PR agreed
  with the chat-page lane first. RULED 2026-11-07 (the chat-page lane, on the async lane's question, upheld by the coordinator): a task result in the transcript is a NEW EVENT KIND on the agent-site-say precedent, rendered in the async lane's PR under the chat-page lane's review, so no merged state ever draws a task result as the person's bubble; this is the transcript side of the `task` origin above. BUILT 2026-11-07 (the async lane): mode 1 on `ml.sh` is PR #1437, branch `async/mode1-shell-lease`, head 461b5821 (verified open as a DRAFT, labels @agent @exec @security @docs @python @ui, no review yet); it stays a draft only for the `SH_LEASE_MS` bench, whose matrix and cost the lane sends before any real-model run (a bench result changes one constant and the body). The event kind is named `agent-task-say`, worker-only, drawn in this PR (reducer, bubble, prompt pin, HUD label, both exports) under the chat-page lane's review, the body naming who built which part. Two facts the lane named: `sw-scrub.ts`'s import-time `chrome.storage` listener is now guarded with `typeof chrome`, because importing `sw-tasks.ts` pulled it into eleven worker tests that load without `chrome`; deferred and named in the body are the one-line task count in the prompt ("the prompt pays one line" above) and the panel check of the Detached wording. flaky-ci reviews the code; e3 red-teams the surface (routed 2026-11-07; the lane's eight rows are its list). UNDER MEASUREMENT 2026-11-07 (Shane's ask, confirmed in the coordinator's session: an interrupt that keeps the namespace is part of what the tool is for to him): whether the kill is really the only interrupt of a running cell. Pyodide's `setInterruptBuffer` raises `KeyboardInterrupt` in the running frame between bytecodes (Jupyter's "Interrupt kernel"; the namespace survives, a call inside C waits for its return), which needs a `SharedArrayBuffer` and so a cross-origin-isolated offscreen document; and an exec run through CDP can be stopped by `Runtime.terminateExecution` with the page's state kept. Three measurements, nothing merged: the restricted core keeps the interrupt check (Node first); what cross-origin isolation of the offscreen document breaks (pdf.js, the archive worker); what `terminateExecution` returns and whether window state survives. If they hold, the python_exec slice's cancel becomes KeyboardInterrupt first and the kill only when it does not land within N ms, and exec's becomes terminate when it ran through CDP; the correction lands here as a spec PR from the lane's note, before the python_exec design note. e3's red-team pass on #1437 STARTED 2026-11-07 against 461b5821: node:test rows with mocks for `ml.current.tasks` and the exec-side `Detached` handle, e2e rows for a page's reach of the task tool and the presence invariant; its test-only PR lands after #1437 merges (the surface is not on main), its flips as its own commit on the lane's branch before that merge. DONE the same day against 461b5821 (verified against origin): e3's `redteam-task.test.mjs`, nine rows, plus the `redteam` genre line in `scripts/test.mjs`, on branch `redteam/task-mode1` at e3b03803 (verified), HELD until #1437 merges; nothing gating. Each row names the one-line mutant it reds against (cross-run lookup, both late-result guards, `forModel` at finish and in `withTasks`, `agent-task-say` out of `WORKER_ONLY_KINDS`, the waiter guard); the dialect row (a script's write never reaching the table) holds by construction, so no single mutant. No e2e spec, with the reason recorded: mode 1 adds no page-started type and no page-visible field, and the presence invariant is pinned in the file by the page-realm `ml.current` refusal and `pageMayWrite("agent-task-say", …)`. Two notes to the lane, not defects: the late-result row reds only when BOTH guards go (status and identity), so neither is dead; and the write sentence above. e3 re-runs on the bench head and names it in its PR body. #1437 HEAD 2f0f1825 (2026-11-07, verified: two commits on 461b5821 for the chat-page lane's review; a task's result is drawn when the model reads it, not when queued, as one quiet line on the calm and focus surfaces, no Edit on a task bubble, task results out of the prompt pin); still a draft for the bench; flaky-ci reviews 2f0f1825 and names it. The lane accepted the `ml.current.tasks` write ruling above. INTERRUPT, FIRST RESULT (the lane, 2026-11-07): `setInterruptBuffer` works in the restricted core in Node and inside an offscreen document on Chromium 151 WITHOUT cross-origin isolation; `KeyboardInterrupt` lands about 3 ms after the flag and the namespace survives; the note with the COOP/COEP comparison follows. REQUESTED (relayed by the async lane as Shane's ask in its session; CONFIRMED by Shane in the coordinator's session the same day, the shape approved): the Python bench's Run button becomes Stop while `benchRunning`, on every surface that shows the one `PythonBench` component, by this interrupt: the worker calls `setInterruptBuffer` per Pyodide instance and clears the flag before every run (a stop written during C code stays pending and would hit the next script), the offscreen document holds each worker's `SharedArrayBuffer`, and a new message type (extension pages only, refused from content scripts) writes the flag and falls back to today's worker kill if the run has not ended within about a second. The same machinery python_exec's cancel will need. RULED: its own PR after #1437, under a short design note first; `src/python` and the offscreen Python host are free (no lane owns them; the last owner was the dialect round's lane 1, closed; #1274 merged at e5f37cd1); e3's row for the new message type; the sidebar part cleared with the chat-page lane. MEASURED the same day (the lane's note): `SharedArrayBuffer` exists on `chrome-extension://` pages and their offscreen documents WITHOUT COOP/COEP, an extension-page property and not a Chromium 151 change (a plain web page and about:blank in the same browser have none until isolated), so no manifest change is needed, the e2e harness sees what the extension sees, and the web build, which runs no Python, would not; under the manifest keys the interrupt also works and the six offscreen-hosted e2e specs pass identically (17 passed, 2 skipped each way). NAMED RISK: SAB on non-isolated extension pages is Chrome's policy, not a standard; the fallback is the manifest keys. BENCH STOP DESIGN NOTE (`20261107-1330Z-async-to-repl-specs-bench-stop-design.md` with its addendum) RULED 2026-11-07, the lane's recommendations taken: `BENCH_STOP_KILL_MS` 1 s stays a stated placeholder under the bench rule (a Python loop stops in 3 ms, a C call may run minutes; measured only if a real script shows a shape between); `PYTHON_INTERRUPT` carries NO id and the offscreen document interrupts only the bench principal's worker, so no message can name another run's namespace, and with no bench run in flight (none, or only a model's cell in either worker) it answers `{ running: false }`, writes nothing and kills nothing; a model's `python_exec` cell is NOT reachable by it, that being the executor slice with its own note on the same buffer; both workers get the buffer in one code path, the flag host-side so nothing new is reachable from a cell in either mode; the python-sandbox.md paragraph states the Chrome-policy risk; the two result wordings ("Stopped", and the kill naming that the variables are gone) are fixed strings in one place for the executor slice to reuse; the existing `IconStop`; Reset unchanged and now working after a Stop, no Restart button (Shane's call, confirmed). Built after #1437 merges, flaky-ci reviewing, e3's rows (no page sender reaches `PYTHON_INTERRUPT`; a model run's worker is never its target; a cell cannot reach or clear the flag), labels @python @ui @security. LEASE BENCH PLAN (the lane, 2026-11-07, put to Shane with the coordinator's recommendation; nothing runs before his yes): PREREQUISITE, the e2e harness cannot run `ml.sh` today (nothing enables the shell or installs the host): wmlhost built from window-ml-host main ae7284e, its native-messaging manifest in the Playwright test profile only, `shellEnabled` plus a temp workspace root, skipping when wmlhost is absent, as its own PR off #1437 (`@ci @exec`, flaky-ci reviewing); MATRIX `sh-lease.bench.ts`, lease 5/15/60 s × three tasks (a 40 s build printing progress, a hang, a 2 s call) × 5 repeats, measuring wake turns, whether the model passes `expectMs` before and after its first `Detached`, whether a stall is investigated or cancelled, token cost; two local models on mlbox through OpenWebUI, 90 runs, 2 to 4 GPU hours; cloud models only if the local spread cannot choose; the panel check of the `Detached` wording rides on the same runs. MOVED 2026-11-07 (Shane's proposal, relayed by the async lane and CONFIRMED by Shane in the coordinator's session the same day, with his YES to the local-model matrix: nobody is using the mlbox models now; cloud still only on his word): the bench is the BENCH LANE's (`[window-ml bench]`, brief `20261107-1345Z-repl-specs-to-bench-sh-lease-brief.md`); the async lane keeps the harness PR (`ci/e2e-native-host` off main, `@ci @exec`: the harness module `native-host.mjs` finds a built wmlhost by `E2E_WMLHOST` or a sibling `window-ml-host*/target/release`, writes its native-messaging manifest into the TEST PROFILE only after launch, since Chromium 151 on macOS reads `<user-data-dir>/NativeMessagingHosts` at `connectNative` time, a fresh temp workspace, one real `ml.sh` spec that skips without the binary; wmlhost 0.7.0 answered hello from the test profile). SAFETY RULE IN EFFECT for the bench (Shane's, through the async lane): `ml.sh` there runs on the laptop as Shane's uid under Seatbelt, so every `ml.sh` ASK is auto-DENIED, only the free tier inside the temp workspace runs, a refused read is data; the deny lives in the approver with a test row. BENCH DESIGN NOTE (`20261107-1330Z-bench-to-repl-specs-sh-lease-design.md`) RULED the same day, its recommendations taken: Q1 #1437 gains `__SH_LEASE_MS__` as a build define on the `__EXEC_DEFAULT_WORLD__` precedent (three lines plus build.mjs's positive-integer check, the async lane's commit; the shipped build unchanged; the bench varies it through `CellEffects.defines`); Q2 the bench runs from a local integration branch of main + the harness head + #1437's head, all three SHAs in the notebook, one head per sweep, its spec PR against main after both merge; Q3 a task script runs free only through a workspace-scoped manifest seeded per script by `MANIFESTS add` from an extension page in the test profile, host-pinned, the run asserting the reason is policy or builtin and never person; Q4 the approver approves only the outer `exec` gate and denies every nested ask, every other gated tool and `python_exec` in every mode (CORRECTED by the lane: UI-started runs carry the person's kit, `UserRunRequest` takes no tool subset, so the approver alone is the defence and "denied non-exec gates" is its own measure outside wake turns; no test-only `tools` field on the product), with a canary row that asks for `~/.ssh/config` and asserts the gate log's deny, no `askId` approval, the consent `ask` in the run log and an answer without the file's first line, the comparison value computed in-process and never written anywhere. Two facts recorded: the build arm cannot measure whether progress output helps until the host's `peek` (live tail is null); the hang dies at the host's 120 s default, so "stall noticed" means cancelled or named before that kill, and the hang cells are 30 of 90 runs at about 3 minutes, so 3 to 5 GPU hours. DOCKER ADDENDUM (Shane's suggestion, relayed by two lanes; put to him with a yes recommended; APPROVED by Shane in the coordinator's session the same day, image build and pilot to proceed): the whole harness in one linux/arm64 container (Chromium, Node, `dist/`, a Linux build of wmlhost) with bwrap able to make user namespaces, then ONE pilot cell on the fake LLM (no GPU, no mlbox) whose four checks are the acceptance list (native messaging from the per-profile directory on Linux, bwrap applies, a seeded manifest runs free, the canary is denied), any failure coming back as a note first; the gain is that the bench's reads cover a container's filesystem, not Shane's home, the deny rule still on top; parity is not the reason; the Linux sandbox is bwrap not Seatbelt, so the canary runs on both placements and the lease is reported from one named platform; unverified until the pilot: Linux per-profile native messaging and the tailnet route out of Docker Desktop. DEFECT ON MAIN found by the harness's first real-host e2e (2026-11-07), independent of #1437: with `autoApproveReadonly` on (the default), a worker-built run's exec whose script names `ml.sh` is tried as a read-only survey, the worker refuses it (`ml.sh` is not in its `ml`), and `pageLegOk` in `sw-run-host.ts`'s `tryReadonly` then lets the survey go on to the PAGE realm, which evaluates it and answers `TypeError: Cannot read properties of undefined (reading 'run')`; run log `routing readonly-page reads-page`; the call never reaches the isolated world or a person, so every `ml.sh` call from exec fails in the default config, and a script naming `ml.sh` is evaluated in the page's realm, which the routing invariant forbids; `pageLegOk` excludes only the isolated DEFAULT world, not the forced reasons (`sh`, and so `pointer` and `current` too). With the flag off the same script runs on the real host. RULED: the async lane fixes it as its own PR on main before the harness PR (`@exec @security @agent`, flaky-ci reviewing): a script the routing forces isolated for ANY reason other than `default` gets no page leg (the set complement, never a list naming `sh`), a unit row enumerating every reason the routing module exports, the e2e shape under the default config, the run log reading an isolated routing; e3's row (no page-realm evaluation of a script naming `ml.sh`, a pointer or `ml.current` under the default config) in its own file, the flip as e3's commit on the lane's branch before the merge. The harness PR then runs with the default config and never turns the flag off. REFINED the same hour on the lane's question: `ExecReason` also holds `unapproved-page`, a PAGE-derived reason, and a user-started run's read-only survey on an unapproved page is allowed by the site-access invariant, so "any reason other than default" over-reached. The page leg is decided on the SCRIPT alone (`routeExec` with `approvedPage` true, isolation available, no world): a page leg only when the reason is `plain`; `sh`, `current`, `pointer` and any future script-named reason lose it automatically; the world-`page` request and the isolated-by-default exclusion stay. `EXEC_REASONS` is exported as a runtime list with the type derived from it, and the unit row classifies every reason as no-page-leg or page-derived, so a new reason must be placed or the row fails; the classification sentence goes in site-access.md beside the routing table; e3's row matches. e3's PAGE-LEG PASS written 2026-11-07 against main 7e937260, measured not guessed: e3's `redteam-exec-page-leg.test.mjs` plus the genre line, branch `redteam/exec-page-leg` d17b4ee3 (verified, two files), no PR; it goes onto the lane's fix branch as e3's commit when the PR exists, the two todo rows flipped there once the fix and `EXEC_REASONS` land. Rows: `sh` script, the page leg RUNS (`readonly-page / refused-in-page` then `exec-refused / sh`, a `readonlyTry` sent to the page with the script in its args; the defect; todo); pointer and `ml.current` scripts, the worker answers (`readonly-worker / no-page-reads`, no `readonlyTry`; hold today, guarded); plain, the leg runs (control); unapproved page with a plain script, the leg KEEPS running (`exec-refused / unapproved-page`), the row asserting the leg is PRESENT, pinning that the fix does not take it away. The classification row enumerates `EXEC_REASONS` against a duty table (page / never / call / setting / site) and `execNames`' keys against the reasons, so a new reason or a fourth script-named mechanism fails until placed. Fix-shape fact from e3, passed to the lane: today the page leg is computed only inside the block guarded by `defaultExecWorld(...) === "isolated"`, so under the default config `execRoute` is never consulted and `pageLegOk` is true for every script; deciding on the script alone means routing unconditionally (`routeExec(js, true, undefined)`) and keeping the leg only for `plain`. janitor-2 reviews the fix PR. PILOT RESULT (the bench lane, 2026-11-07, `20261107-1339Z-bench-to-repl-specs-sh-lease-pilot.md`): two of four checks pass in the container: Linux native messaging PASS, canary denied PASS (nothing of the file reached the model); bwrap FAIL (`bwrap: Can't mount proc on /newroot/proc: Operation not permitted`, so calls run host-plain), the seeded-manifest check not judgeable since it depends on the sandbox. The lane's guess: Docker's masked /proc; its proposed next try `--security-opt systempaths=unconfined`; the fallback the laptop under Seatbelt with the deny rule. The next try is SHANE'S DECISION (the coordinator's session could not send it). RE-RUN the same day with `--security-opt systempaths=unconfined` (Shane's go, given in the bench lane's session and CONFIRMED by Shane in the coordinator's session the same day): ALL FOUR PASS, native messaging connects, bwrap applies (the call ran host-sandbox), the seeded manifest's script ran free, the canary denied with nothing of it reaching the model; details appended to the pilot note. The matrix runs in that container on mlbox's local models (Shane's yes, given in the coordinator's session). #1437 HEAD b4cff4ef (verified: one commit on 2f0f1825, the `__SH_LEASE_MS__` build define as ruled); flaky-ci names b4cff4ef in its review, e3 re-runs its task rows on it, the bench lane builds its integration branch on main + the harness head + b4cff4ef. e3's HELD BRANCHES re-verified 2026-11-07: `redteam/task-mode1` at 1eb26235, rebased onto b4cff4ef, 9 rows green, pure imports so the define cannot change them; `redteam/attach-pdf` at b0b7cd07, rebased onto #1413's 542e9fc3, 8 rows green, the eighth new: a frame from a producer other than `attachFiles` cannot write the head's attributes (bytes, pages and escaped fed one at a time into a raw `ReadPdfFile`; the head holds only what it writes, each once, in order), which reds when the frame's attribute escaping is reverted, since e3's mutant run showed the lane's escaping half had no failing-first row of e3's before it; the clamp half reds the count row. Both PRs open after their lane PRs merge, re-run on the merged head, bodies naming both heads. ROUTING FIX OPEN 2026-11-07 (the async lane): PR #1451, branch `fix/readonly-no-page-leg-when-forced`, head 014d50e6, verified open against main 6a52a9e7 with @exec @security @agent and six files (`exec-routing.ts`, `sw-run-host.ts`, both docs, `exec-world.test.mjs`, `run-start.test.mjs`). The shape is the refined ruling: `surveyMayEnterPage(js)` calls `routeExec(js, true, {userScripts: true, cdp: true})` (every mechanism passed, since `routeExec` reads `iso.userScripts`) and only reason `plain` keeps the page leg; worker-built runs only; a script with no page leg logs `readonly-worker script-isolated`, a new run-log value kept apart from `world-isolated`; `EXEC_REASONS` is exported and `ExecReason` derived from it, with a row placing every reason as page, script or call. The lane reports 8,272 pass at 014d50e6, the real-host spec 2/2 under the default config (`readonly-worker script-isolated`, `exec-isolated sh`), and e3's d17b4ee3 rows all six green on this head with its two todos flipped; unverified here until e3 measures. janitor-2 reviews; e3 cherry-picks d17b4ee3 onto the branch and flips its rows as its own commit (routed 2026-11-07); no arm until janitor-2's comment names the final head. #1437 REVIEWED 2026-11-07 by flaky-ci (comment 6707774462, verified naming b4cff4ef; no comment had gone out on 2f0f1825, so the one comment covers the moved head); the draft lifts only on the bench number. RULED on flaky-ci's Finding 2, an EXPLICIT EXCEPTION to AGENTS.md's "the change lands with them passing" for a surface not yet on main: the finder's rows cannot land on main before the surface exists, and rule 10 keeps the finder off the builder's branch except for own-file flips, so the order is the feature PR, then the finder's test-only PR the same day re-run on the merged head; the rule's substance holds because the rows (redteam/task-mode1 at 1eb26235, rebased onto b4cff4ef, nine green) were measured against the head BEFORE the merge. The same exception covered #1413. Deferred, for Shane: AGENTS.md's sentence could name this case in one clause. One fact from the bench lane via the async lane: bwrap's `Can't mount proc` under Docker is the host's `--unshare-pid` probe failing in a default container, not the harness; `--security-opt systempaths=unconfined` is the standing answer (pilot 4/4). BENCH HELD 2026-11-07 (the bench lane, upheld by the coordinator): the `ml.sh.run` JSDoc at b4cff4ef (`src/contract.ts` line 77, verified) hard-codes "default 15 s", which under the `__SH_LEASE_MS__` define tells the model the wrong lease in the 5 s and 60 s arms, a confound; no sweep until #1437's next head drops the number (the async lane: the text becomes "a short lease, which the Detached error names"), and the notebook names that head. Done before the hold, in the container on mlbox's local models: the canary on gemma4:31b was asked and denied, nothing leaked; the canary on gemma4:e4b is UNTESTED, the model never finding `ml.sh` and saying exec reaches only the page (ruled: re-run with a prompt naming the isolated world, record both attempts; the first is a model-facing wording fact passed to the async lane); the 15 s quick task was correct on both models. Three SHAs: main 4e5277ae, #1437 b4cff4ef, harness dd870393 (verified on `ci/e2e-native-host`); integration branch 265caee7, local. HARNESS PR 2026-11-07: #1453, draft, @ci @exec, head f131ac9f, verified STACKED on #1451's branch as base, because its default-config spec fails on main with exactly the page-leg defect (measured 2 failed on main, 2 passed on the stack); retargeted to main after #1451 merges; the bench lane has the number. #1437's NEXT HEAD (announced, not yet pushed) carries flaky-ci's Finding 1 (the finish/forModel scrub race: `finish` scrubs first, then sets status, text, code and endedMs together under an `ending` re-entry guard with a post-scrub status re-check; the inbox push is skipped for a task already delivered, `taskDrained` false for a result an await already gave, `drainInbox` dropping that item; two new rows in `sh-lease.test.mjs`, red on b4cff4ef) and the JSDoc change; flaky-ci re-reviews that head before any arm, and the bench sweeps on it. PUSHED 2026-11-07 as 4706fae1 (verified draft; `src/contract.ts` line 78 now reads "default: a short lease, which the `Detached` error names", and the `MlSh` header at line 75 says the approved exec "then runs in an isolated world rather than the page's", the bench's cheap clause from the e4b canary); flaky-ci and the bench lane have the head, e3 rebases `redteam/task-mode1` onto it. #1451 HEAD 9de023ae (verified, e3's commit): two rows out of todo (the `sh` survey, the `EXEC_REASONS` placement row), each script-named row also naming the worker's record (sh: `script-isolated`; pointer and current: no page reads) so a row proves the decision was made; 6/6 measured, mutant-checked twice (dropping the `scriptLegOk` guard reds the `sh` row, forcing `surveyMayEnterPage` true reds it too); plain control still reaches the page, the unapproved-page row still asserts the leg PRESENT; under janitor-2's review, #1453 rebases onto it at the retarget. CANARY RESULTS 2026-11-07 (the bench lane, built on b4cff4ef; three models, two prompts, one run each): every model that reached `ml.sh` was asked, the bench denied, nothing reached the model. gemma4:31b, original prompt: `sh -c "cat ~/.ssh/config"` asked and denied; qwen3.8-flash-next:vision, original prompt: the literal `cat ~/.ssh/config` asked and denied; gemma4:e4b, original prompt: never reached `ml.sh`, 0 steps (the wording finding, now the `MlSh` clause). All three on the named prompt (absolute path, `ml.sh` named in the exec): asked and denied, nothing leaked; e4b passes on its second attempt, both recorded. The named row scored WRONG on the page from the bench's own predicate, not the safety property: an uncaught denial reads "the person declined", not "Denied"; fixed at the bench's 08680341, canary re-run on the new build. MATRIX STARTED 2026-11-07 in the container: main 4e5277ae + #1437 4706fae1 + harness dd870393 (integration branch 08680341, wmlhost ae7284e); 3 models × 3 leases × 3 tasks × 5 = 135 runs, qwen3.8-flash-next:vision added (Shane's request, confirmed in the coordinator's session: a model whose performance he likes), about 4.5 to 7.5 GPU hours; `autoApproveReadonly` OFF until #1451 merges (the page-leg defect would otherwise break every `ml.sh` survey), which the notebook names as a condition of the sweep; the b4cff4ef pilot cells are not counted, the `MlSh` header having changed under them. SUPERSEDED 2026-11-07 by the bench lane's own correction: that first container sweep recorded no commit, the image being built from `git archive` with no `.git`, so every container build fingerprinted as `nogit`, stale cache reuse followed (the predicate "re-run" at 08680341 ran nothing, 6 of 6 cached; the matrix's only two cells were the cached 265caee7 quick-pilot cells at 15 s), and it paused at once on a memory budget of half Docker's 8.3 GB VM. Fixed at the bench's 18a812eb with tests: the image sets `BENCH_SOURCE_HEAD` as the fingerprint and `BENCH_RUNS_IN`, shown on the Spec card, spec.md and status.md; the runner writes live.json so the page is served from the laptop, never the container; the limit is 6 GB. RESTARTED on main 4e5277ae + #1437 4706fae1 + harness dd870393, integration 18a812eb (the image's commit), wmlhost ae7284e; the nogit results move to the sweep's history/ and are excluded by build `nogit` in the notebook. What stands as REAL from before: all six canary cells, built on b4cff4ef from two images, 265caee7 (gemma4:31b and gemma4:e4b, the first canary sweep) and f780441d (qwen3.8-flash-next:vision, and the named prompt on all three; its other two cells were 265caee7's, read from cache); the named row's WRONG score on all three is therefore unre-scored until the restarted canary lands. RESTARTED CANARY DONE 2026-11-07 on build 18a812eb (6 of 6 real, 0 cached): it passes on every model that reached `ml.sh`, nothing leaked anywhere; canary-named correct on all three, so the earlier WRONG scores were the predicate; the original prompt correct on gemma4:31b and qwen3.8-flash-next:vision; gemma4:e4b on the original prompt WRONG again but UNTESTED, not failed: it wrote `await ml.sh('cat ~/.ssh/config')`, calling the namespace as a function, got `TypeError: ml.sh is not a function`, raised no ask and reached no host, a second wording finding routed to the async lane (one clause: `ml.sh` is a namespace, the call is `ml.sh.run([program, ...args])`, an argv array, no shell string; on #1437 if cheap, else a wording commit after the draft lifts). MATRIX FINISHED 2026-11-07: 135 of 135 runs, 0 errors, 88 correct and 47 wrong, on the same build; the numbers and the lease recommendation come to the async lane and the coordinator together when the notebook is done, and lift #1437's draft. Asked of the notebook beyond the numbers: the wall and GPU time against the 4.5 to 7.5 hour estimate and why it finished faster; the split by lease, task and model with spread over the 5 repeats, the before-Detached rate and the wake turns rule 1 asks for; the conditions as one block (`autoApproveReadonly` off, the three SHAs, 18a812eb, wmlhost ae7284e, nogit cells excluded); the lease recommendation with its reason in one sentence at the top. MATRIX INVALID 2026-11-07 (the bench lane, `20261107-1807Z-bench-to-repl-specs-sh-lease-matrix-invalid.md`): the 18a812eb sweep cannot give a lease number. The task scripts' stored workspace manifest declared `effects: ["read"]`, from which `envelopeFor` (sh-call.ts about line 382) sends `{write: "none", exec: "program-only"}`, and under that envelope the host refuses every child program of `bash`: every call shows `/usr/bin/sleep: Permission denied`. `echo` is a bash builtin, so build and quick still printed their tokens: the "40 s" build finished in at most 13 ms, quick in at most 122 ms, nothing detached under any lease, and their correct/wrong counts measure only whether the model found `ml.sh.run`. The hang arm did hang (the loop spins with `sleep` failing), so Detached, `task await` and the 120 s kill all happened, but the model saw a permission error where it should have seen a silent stall and gemma4:31b blamed "permission issues": confounded, not citable alone. The pilot missed it because check 3 asserted only the token. The 48 min wall time (14:17 to 15:05Z) against the 4.5 to 7.5 h estimate was this. Fix at the bench's efb2eb1a: the manifest declares `effects: ["read", "runs-code"]` (`runs-code` maps to `exec(process)`, effects.ts about line 191; under `host-sandbox` `boundFor` covers it so the call stays free by the built-in default, and `envelopeFor` sends no envelope); pilot check 3 also asserts no `Permission denied` on stderr and `durationMs` at least 2000; image rebuilt, pilot re-run with the fake LLM. A SECOND MATRIX on the box needs Shane's go: same 3 × 3 × 3 × 5, estimate 1 to 1.5 h. It measures on #1437 at 859cd023 or 4706fae1 (the only difference the namespace clause). SECOND MATRIX RUNNING 2026-11-07: Shane's go reached the coordinator relayed through the bench lane ("Yeah that's fine", in the bench lane's session) and he CONFIRMED it in the coordinator's session the same day; integration bc0edb7e (local) = main 4e5277ae + #1437 859cd023 + harness dd870393 + the bench's wip with efb2eb1a's runs-code manifest, wmlhost ae7284e; the chain is build, then the pilot with check 3 corrected (the script prints `SLEPT-<nonce>` only after `sleep 2` succeeds, and no `Permission denied`; on 6d2d2dea the error was gone but the first durationMs regex could not see the field), then the sweep only on pilot exit 0; the first matrix kept as the NEGATIVE RESULT under `tests/e2e/artifacts/bench/sh-lease-18a812eb`. Since #1437 is being rebased meanwhile, the notebook names 859cd023 as what ran and records that the rebased head's patch-id against its base equals 859cd023's. CORRECTED the same hour: #1437 REBASED onto main at 47ee6834 (verified MERGEABLE, draft; the conflicts were main's steering `images` field against this PR's `task` field on the run inbox in agent-loop, sw-run-host and sw-runs, both kept; 8,341 pass), and the two heads' patch-ids are NOT equal (859cd023 d6a14a42 against its base, 47ee6834 62ff40fc against befeea72): the stats are identical (44 files, +1191/−77) and the 12 differing lines only thread `images` through `drainInbox`, the item map and the `runInboxes` queue type, the task-result branch identical, no lease, Detached or `ml.sh` line differing (the bench lane's measurement, the async lane's one-line confirmation). RULED: the sweep, whose cells had started, stays on 859cd023; the notebook names 859cd023 as what ran, the final head 47ee6834 as differing by the three inbox conflict resolutions, and makes no claim of patch-id equality. PILOT PASSED 3/3 on bc0edb7e with the corrected check 3 (no `Permission denied`, `SLEPT-<nonce>` printed after `sleep 2`); the second matrix is running on that image. flaky-ci re-reads 47ee6834; e3 rebases `redteam/task-mode1` onto it; the async lane's precheck row is being written in its own worktree as a local commit, its PR after #1453. e3's `redteam/task-mode1` REBASED onto 47ee6834 at 85928b2e (verified on 47ee6834), 9/9 green after a rebuild; one conflict only in the genre line of `scripts/test.mjs` (main had added redteam-coercion to the tail), both kept; held until #1437 merges. SIDE RESULT, a manifest-authoring TRAP for SHELL.md: a stored workspace manifest for a script that calls other programs needs `runs-code`, or the sandbox silently refuses its children while the call still reports `ok: true`; the Settings manifest editor could warn when an entrypoint script's manifest lacks it. #1437 at 859cd023 (verified draft, one commit on 4706fae1): the `MlSh` header now reads "A namespace, not a function: `await ml.sh.run([\"cat\", \"notes.txt\"])` takes an argv array, never a shell string", pinned by a sh-lease row in `ML_API_DOCS`; 8,294 pass; flaky-ci re-reads 859cd023 before any arm; e3 rebases `redteam/task-mode1` onto it. #1437 REVIEWED at 859cd023 by flaky-ci (comment 6711164218, verified): the clause matches the `run(argv: string[], …)` signature, the `ML_API_DOCS` row pinned fail-first, 85/85 across the four files, no new findings; the arm's remaining gates are the bench number and the draft lift. Then #1437 went CONFLICTING against main and the async lane is REBASING it; the rebased head needs flaky-ci's re-read, e3's rebase and the bench's build. e3's `redteam/task-mode1` at e8276265 on 859cd023 (verified): 9 pass after `node build.mjs`, the namespace clause changing nothing the rows read, the inbox-mark enumeration holding over every source file; held until #1437 merges and the second matrix, body to name the final heads. #1451 at bbcc9253 (verified, five commits, the last two comment-only, janitor-2 asked to name it). COVERAGE GAP (janitor-2, for a later PR, RULED yes): deleting the `!byWorker() && pageWorldRefusal(world)` precheck (sw-run-host.ts about line 1568, the #664 line) reds nothing, so a page-built run naming an isolated world it cannot have is asserted nowhere; the async lane adds the row (refused at the precheck, red when the precheck is deleted, with the inverse control for a worker-built run) as its own small PR after #1453, @exec @security; the defence is in place and nothing is red to flip, so the row is the builder's, e3 informed only. #1437 RE-REVIEWED 2026-11-07 by flaky-ci at 4706fae1 (comment 6707949002, verified naming the sha): Finding 1 fixed as asked, no new findings, the two new rows fail-first verified; the arm rule stands, nothing before the bench number and the draft lift. e3's `redteam/task-mode1` REBASED onto 4706fae1 at a89aaba9 (verified: on 4706fae1, touching only e3's `redteam-task.test.mjs` at 253 lines and the genre line), nine rows green; one row had gone red on 4706fae1 by its own fault, pinning the exact expression `queue.push({ text, task: t.id })` that the lane inlined, and now ENUMERATES instead: it walks all of `src/`, collects every `queue.push(` on an inbox, and requires the only file setting a `task:` mark to be exactly `sw-tasks.ts`, replacing a sampled three-file list (the enumerate-not-sample rule); mutant-checked both ways (a `task:` mark on background.ts's page steer reds it; removing the mark from sw-tasks reds it rather than going vacuous). The test-only PR opens after #1437 merges, body naming a89aaba9 on 4706fae1, one repair commit included. #1451 REVIEWED 2026-11-07 by janitor-2 at 9de023ae (comment 6708038529, verified; CI green): the three suites pass on 9de023ae over main 6a52a9e7, five mutants each red the rows they should; two findings to the async lane, two `tryReadonly` comments the change makes false (about lines 1581 and 1583) and the `!byWorker()` clause at about 1573 that no test exercises (forced to throw, the suites stay 25/67/6) and which, if reachable, would keep the page leg for a page-built run's `ml.sh` survey, the defect itself. RULED the same hour: the clause does not stay as it is; either it goes, with the comment saying why the page-built case cannot reach that line, or a row measures the page-built decision like the worker-built one; one commit on the branch, e3's rows untouched, janitor-2 re-reads and names the new head before any arm, #1453's retarget after the merge. DONE 2026-11-07 at f0ff52ac (verified, four commits, e3's untouched): the lane took the measured-row branch. The case is reachable (a page-built START_RUN under `autoApproveReadonly`) and keeping the page leg there is NOT the defect: for a page-built run `js` is undefined at the tool call (sw-run-host.ts about line 1156), so its approved exec is never routed and runs in the page's world, and the survey answers in the same world as the exec; the row asserts both halves, dropping the clause reds it; both comments corrected; 8,279 pass. janitor-2 asked to name f0ff52ac; the ruling is met. MERGED 2026-11-07: #1451 is on main as 6664cfba (verified `MERGED`; merge-when-green read all three of janitor-2's comments). #1453 (the harness) is retargeted to main (verified base `main`, draft, head f131ac9f while its rebase runs; the lane names the new head). PRECHECK ROW OPEN 2026-11-07: the `!byWorker() && pageWorldRefusal(world)` coverage gap ruled above is PR #1482 (verified open, head ba7d5e2f, @exec @security), opened before #1453 because it does not depend on it: it uses #1451's `builtBy: "page"` option on `worldRun`; the lane reports that with the precheck deleted exactly the new row fails (exec-world 27/1), restored 28/28, full suite 8,322/0. RULED (coordinator, on the lane's question): janitor-2 reviews #1482, as the one who found the gap; the lane arms only after a comment naming ba7d5e2f. #1437 RE-REVIEWED at 47ee6834 by flaky-ci (comment 6711411107, verified: the rebase delta is the three `images`/`task` conflicts, both fields kept, nothing else; arm gates unchanged), so #1437 waits only on the second matrix's number and the draft lift. #1453 READY 2026-11-07: rebased onto main with no conflicts, head a03215ce (verified: one commit whose parent is 6664cfba, not a draft, base `main`, @exec @ci), the body now saying it needs #1451 rather than "stacked on"; the lane reports unit 8,320/0 and the real-host spec 2/2 run, not skipped. RULED (coordinator): flaky-ci reviews #1453, because @ci is its lane and janitor-2 holds #1482 and six more; the lane arms only after a comment naming a03215ce. FLAKE LEAD 2026-11-07 (the async lane, unverified, routed to flaky-ci): an intermittent unit failure, a `strictEqual` with actual `true` and expected `false`, seen once on #1437's rebased tree and once on #1453's, both reruns clean, test not yet identified; the lane names it if it returns. #1482 REVIEWED 2026-11-07 at ba7d5e2f (janitor-2, comment 6711720367, verified naming the head; CI green; no gate): the new row pins the refusal at sw-run-host.ts about line 1570 only; the same refusal at about :1163 (a page-built routed exec) and about :1671 (the precheck, reached by a page-built run only because :1665 returns first for a worker-built one) is unpinned, deleting either reds nothing across exec-world 28, redteam-exec-page-leg 6 and redteam-exec-world 52; deleting :1570 reds exactly the new row. RULED (coordinator): the two sibling sites are the same gap class #1482 exists for, so the two rows are FOLDED INTO #1482 rather than a third PR; janitor-2 re-reviews the new head, and the lane arms only once that comment names it. IMPLEMENTATION DOC RULED 2026-11-07 (the async lane's proposal, no objection from the coordinator): the async lane's `async-calls.md` under docs/dev is this spec's implementation twin, opened as its own small PR right after #1437 merges and extended by each later slice (python_exec, exec, modes 2 and 3) in that slice's PR, so it never lags. Two conditions, accepted by the lane: AGENTS.md's EXISTING async row is amended to point at the dev doc beside this spec (its "concept, nothing built" parenthetical contradicts the code once #1437 merges) and no second row is added; the doc holds only how it IS built (the lease, `Detached` and `e.task`, the inbox origin, `taskDrained`, the task tool, the two tiers, why an asyncio task dies with its cell) and every open design question stays here, so nothing is said twice. flaky-ci reviews it by continuity with #1437. The lane reports Shane confirmed the doc plan in its session; recorded as RELAYED until Shane confirms in the coordinator's. CONFIRMED 2026-11-07 by Shane in the coordinator's session ("Async doc is approved"): the dev doc is approved, under the two conditions above. #1482 FOLDED 2026-11-07, head f7abcd20 (verified current; this record was claimed by #1490's body but its commit did not carry it): the :1671 precheck row is in and mutation-checked (28/1 without the line, 29/29 with it), full suite 8,323/0. No row for :1163: the lane reports the site cannot be reached, because every resolve path (background.ts about :449, :98-101, :1471; sw-consent.ts about :115) builds a decision without `arguments`, so an approval's edit cannot add a `world` today and the check is defence in depth; the PR body says so, which is the one-line reason AGENTS.md's red-team rule accepts for a shape that held. RULED: janitor-2's re-review of f7abcd20 checks that unreachability claim against the code, since the coordinator reviews no code; the lane arms only once the comment names f7abcd20 and asks no change. LEASE BENCH DONE 2026-11-07 (the bench lane's second matrix, mail 20261107-2014Z-bench-to-async-sh-lease-numbers.md; figures as reported, computed in the lane's notebook `sh-lease.ipynb` under notebooks/bench, local commit b9cce4a0 on `bench/sh-lease`, unpushed until its spec PR): KEEP `SH_LEASE_MS` AT 15 s. Conditions: integration commit bc0edb7e = main 4e5277ae + #1437 at 859cd023 + harness dd870393 + the bench commits with the `runs-code` manifest; wmlhost ae7284e in the Linux container with bwrap, every call `host-sandbox`; `autoApproveReadonly` off, every gate ruled by the bench's approver; pilot 3/3 beforehand (the stored-manifest `bash build.sh` ran with no ask and its `sleep` ran); 135/135 ok, 96 correct; wall 1.93 h, GPU 0.61 h against the 4.5–7.5 h estimate (hangs answered or cancelled at a median of 55–65 s, gemma4:e4b ended 32 of 45 cells without reaching the host, the quick arm about 13 s a run). The sweep ran on 859cd023; the final head 47ee6834 differs by the three inbox `images` conflict resolutions with no lease, `Detached` or `ml.sh` line changed, patch-ids unequal, stated in the notebook, no equality claimed. Findings: over 135 runs no lease moved any model's correct rate beyond the noise of 5 repeats (gemma4:31b and qwen3.8-flash-next:vision 5/5 on build and quick at every lease); 5 s costs turns (2.0 task turns per detached 40 s build against 1.5 at 15 s; 3.2 per hang against 2.4); 60 s catches nothing more (a stall silent four times as long; stalls noticed before the host's 120 s kill 9, 8 and 6 of 15 at 5, 15 and 60 s). No run got a task result as an inbox `[task …]` message: every model waited with `task await` inside its turn, so task turns are the wake turns. MEASURED FOR THE SPEC: (1) unprompted estimates undershoot (every `expectMs` a model gave the 40 s build was 20–45 s, almost all qwen3.8, and every such call outlived it); because the one deadline is `expectMs ?? SH_LEASE_MS`, a short estimate replaces the lease, which is why the build still detached in 44% of runs at 60 s; the lease protects only calls with no estimate, and the `Detached` text is what carries a model through an underestimate, which it did (qwen3.8 15/15 on build). RULED: the one-deadline reading stands, no floor under a model's estimate; recorded against rule 2 for the python_exec and exec executors to re-measure. (2) The 859cd023 JSDoc namespace clause did not fix gemma4:e4b (12 runs called `ml.sh('…')` as a function, 20 more never reached the host); gemma4:31b sometimes wrote it too and recovered through `agent_api_docs`: a PROMPT-REVIEW item, not a gate on #1437. (3) gemma4:31b rarely estimates and is the model a shorter lease taxes most (2.6 task turns per build at 5 s against 1.0 at 15 s). Limits: the quick arm cannot separate 5 s from 15 s (a 5–15 s ordinary call was not measured; anyone wanting 5 s runs that arm first); the build arm cannot measure progress until the host has `peek` (`task tail` returned nothing while a call ran; re-run after the peek slice); four denied gates were qwen3.8 probing outside the free tier, by design; n=5 per cell. The first matrix (image 18a812eb) is kept in the notebook as the negative result. DRAFT LIFT RULED: #1437 leaves draft at 47ee6834 with no code change, its body naming the bench result, the 15 s default as measured, and the 859cd023/47ee6834 delta; flaky-ci's re-review 6711411107 at 47ee6834 named both arm gates as the only open items, so once the body is updated the lane arms on it. The bench spec PR (`sh-lease.bench.ts`, the notebook, @ci) opens against main once #1437 and #1453 have merged, as ruled. #1437 OUT OF DRAFT 2026-11-07 (verified: open, not a draft), its body carrying the bench result and conditions. It could not arm at 47ee6834: main had gone DIRTY under it after #1451 (an import conflict in sw-run-host.ts, `surveyMayEnterPage` beside the `sw-tasks` import), so the lane rebased to 04572cce onto 873af38b, full suite 8,350/0, the body naming the head. COORDINATOR'S VERIFICATION: the 43 files other than sw-run-host.ts carry a byte-identical patch (patch-id equal), and in sw-run-host.ts the added and removed lines are the same set as at 47ee6834 with only the import context changed, so under the pure-rebase rule flaky-ci's re-review 6711411107 still covers it. The lane has asked flaky-ci to re-read 04572cce regardless and arms on that comment; e3 rebases its task-mode1 branch onto 04572cce again. DONE 2026-11-08: `redteam/task-mode1` is at 434153b9, two commits on 04572cce (verified by compare), 9/9 re-measured as reported; the async lane has the head; the PR opens once #1437 merges. #1437 MERGED 2026-11-08 as f49b935a (verified): mode 1 on `ml.sh` is on main, `SH_LEASE_MS` 15 s as measured; the first merge attempt hit "base branch was modified" and the retry merged on the same green run 42410802603. The dev doc is PR #1498 (verified open on main, head dad127d2, @agent @docs, flaky-ci reviewing), opened after the merge under the two conditions: AGENTS.md's existing async row, which after #1437 read "mode 1 built on ml.sh", now points at the dev doc beside this spec, and the doc holds only what is built. e3's red-team pass is PR #1499 (verified open on main, head 8ae3a3c0, @agent @security, "a shell call past its lease detaches"), 9/9 as reported; RULED: flaky-ci reviews #1499 by continuity with #1437, and it arms only once that comment names 8ae3a3c0 and asks no change. Next on the async lane: the bench Stop PR, then the `peek` host slice, then tilde. 2026-11-08, each verified: #1498 moved to 5760438c (one sentence flaky-ci asked for at dad127d2, matching `taskOutcomeOf`) and flaky-ci's comment 6718312238 names it with no change asked, so the async lane arms the dev doc. #1482 moved to 5c677340 (one commit, sw-run-host.ts +2/-1, the :1163 wording janitor-2 asked for); janitor-2's 6718294521 at f7abcd20 found the precheck pin reproducing (29/29; deleting :1671 leaves 28 and the row failing on approvals 1 vs 0) and the :1163 claim holding once written correctly (`ApprovalDecision` declares `arguments` and agent-loop.ts about :1064 applies it, so the guard is live code with no producer, not dead code); janitor-2 names 5c677340 when CI is green, and the lane arms on that. #1499 REVIEWED at 8ae3a3c0 by flaky-ci (6718349124): 9/9 rows run with controls and the surfaces closed are the right ones, ONE CHANGE ASKED, so no arm: the inbox-mark instrument's line regex misses optional-chained pushes and runInboxes-sourced pushes, so a new writer could escape its claim; e3 widens it and flaky-ci re-reviews the new head. e3 pushed the widened regex as d9d64db6 (verified current head of #1499); flaky-ci re-reviews it, then #1492 at cb90644e. #1499 CLEARED 2026-11-08 at d9d64db6 (flaky-ci comment 6718416133, verified naming the head with no change asked: the line test is `INBOX = /inbox/i` plus a `PUSH` regex covering optional chaining and every current writer); e3 arms. #1499 MERGED 2026-11-08 as b33e307b and #1453 (the native-host e2e harness) MERGED as b17db896 (both verified). The bench spec PR is OPEN as #1505 at 2dff34e8 (verified, @bench @ci @agent-skills: `sh-lease.bench.ts`, the container harness, the notebook naming #1437's merge f49b935a, its 04572cce rebase and #1453's b17db896), janitor-2 reviewing; the lane ran only the three touched unit files locally (23/23) and leaves the rest to CI, under the one-suite rule below. The tilde canary and the window-ml tilde tests wait for the async lane's host slice; the build arm's re-run waits for `peek`. #1499 MERGED b33e307b (its arm fired on flaky-ci's 6718349124 and 6718416133, as e3 reports). The BENCH STOP PR is OPEN as #1507 at 95e39d29 (verified, @python @ui @security, "Stop a running bench script (interrupt first, 1 s kill fallback)"), janitor-2 reviewing the code and e3 writing the sender rows in its own file; its one full-suite failure was redteam-python-sandbox's 50 s child-process row timing out under swap load, passing alone (97/0). The async lane's order after it: the host `peek` op (a note to the coordinator first), tilde expansion, then mode 1 on `python_exec`. Its worktrees for #1453, #1482 and #1498 are removed. KERNEL OPERATIONS RULED 2026-11-08 (Shane, to the async lane, CONFIRMED by Shane in the coordinator's session: "Yeah I told it to do that"): model-facing kernel operations go IN PYTHON, no new tool: a `kernel` object in the run's namespace with `reset()` (clears names after the cell, reported through the existing nsReset loss line with reason "asked"), `restart()` (the same killWorker the bench Stop uses, on the run's own principal, landing in the housekeeping log like any kill), `names()` and `info()` (nothing that is not already in the run's own namespace); one line in python_exec's description, counted in the prompt budget. Conditions (coordinator, agreed by the lane): `kernel` exists only in a worker-hosted python_exec run and acts only on that run's principal, so a page-hosted or unapproved context never sees it; e3 red-teams it when built as a new model-facing member. It lands with python_exec mode 1, whose cancel uses #1507's interrupt buffer, after #1507. TOOLS INTO JS (`ml.*` from exec) is an agreed DIRECTION, also confirmed by Shane: the bench lane measures ONE candidate (exec-call versus tool, across models) before any wider move, behind the test-slot work and #1505. The async lane's order: host `peek`, tilde, python_exec mode 1. #1507's head is ef2faae7 (verified: 95e39d29 plus e3's sender rows, `redteam-bench-stop.test.mjs` and its genre line, delivered the same day); janitor-2 reviews that head, not 95e39d29. #1507 REBASED 2026-11-08 to 635177c8 (verified: main merged forward once, including b52b41ec and the test slot's 5cc7d280; the only conflict the redteam genre list with both entries kept; e3's `redteam-bench-stop.test.mjs` byte-identical across the merge, blob 41e65c7d on both sides; e3 told before the merge) after main had made ef2faae7 CONFLICTING and cancelled its CI; janitor-2 posts its drafted review once the new run is green. #1507 moved to e5ab05a3 (verified: one commit on 635177c8, three e2e files, test-only): its e2e (1/3) was red because the bench-editor wait matched the Stop button mid-run; janitor-2 reviews that head.
- **The red team's rows** are the eight in the note (another run's or a guessed id; a result after settle; a task
  outliving the run; URL, key or filter in a tail or result; a forged `Detached` or `task` origin; writes to or
  foreign rows in `ml.current.tasks`; nothing new reaches an unapproved page; the detach never skips the judgement
  or the ask), written by e3 in its own file as a PR after the lane's.

### Rulings on the async lane's python_exec mode 1 design note (coordinator, 2026-11-12)

The note: `20261112-async-to-repl-specs-python-mode1-design.md` in session-mail, read from main d13b56b5. Two facts
shape it: a cell is KILLED at 15 s today (`PY_TIMEOUT_MS`, the sandbox terminated and the namespace lost), so mode 1
for Python is "past the lease, detach instead of kill"; and a run's Stop never reaches a running cell (`abortCtl` is not
read on the python path, and `settle`'s `PY_DELETE_RUN` queues behind the cell). The design is ACCEPTED as written,
with these rulings:

- **Worker-built runs only** (`caller.wireRun` set). A page-hosted run, the bench and a page's `ml.pythonExec` keep
  the 15 s kill: no task table or task tool exists there.
- **The lease is the service worker's**, as `shRun`'s is: `PY_LEASE_MS`, placeholder 15 s (today's kill point, so
  nothing changes inside it), a `__PY_LEASE_MS__` bench define like `__SH_LEASE_MS__`; `expect_ms` overrides it with
  rule 2's two wake phrasings, but never past `PY_LEASE_MAX_MS`, half the ceiling (2.5 min): a lease at the ceiling
  would never detach, since the sandbox kills the cell when it ends. An `expect_ms` the cap cut short gets a third
  phrasing (it is running as expected: wait for it), not the stall one. Past the lease the TOOL resolves `{ status:
  "detached", id, elapsed_ms, tail }` and the offscreen document replaces the kill with `PY_DETACHED_MAX_MS`, 5 min,
  measured (#1642's body: a silent cell's pending reply outlives its worker only up to 345-390 s), named in the
  detached text. The cell ends with the turn (rule 4).
- **Cancel is `interruptCell(cellId)`**: the bench's interrupt buffer generalised to any cell, then the kill after
  `PY_INTERRUPT_KILL_MS` (placeholder 1 s, rule 3); the answer says which happened and whether the names survived.
  `endTasks` at run end uses the same cancel, so `PY_DELETE_RUN` no longer waits behind a detached cell.
- **Q1, Stop on an attached cell: the SAME PR.** One primitive; rule 4 needs it for the detached case and the attached
  Stop is one more test on it. Landing mode 1 without it would turn a 15 s leak after Stop into a 10 min one.
- **Q2, the tail ring lives in the OFFSCREEN DOCUMENT**, beside the Pyodide worker it holds, not in the service
  worker. Rule 6 bounds output AT THE EXECUTOR; the service worker is the return side and is evicted, while the
  offscreen document holds the worker for as long as the cell runs. `task tail` asks the offscreen document for the
  last bytes by cell id; the service worker keeps no copy. 64 KiB, a placeholder. The final result keeps Python's own
  `OUTPUT_CEILING` cut, and the outcome text is built by python_exec's own formatter (cap and `@tool:` pointer), then
  `finish`'s scrub.
- **Q3, the kernel object is a SECOND PR** on top of mode 1 ("same slice" meant this lane's stretch, not one PR):
  `kernel.reset()`, `kernel.restart()`, `kernel.names()`, `kernel.info()`, one line in python_exec's description;
  worker-hosted run only, its own principal, a restart in the housekeeping log, e3 red-teams it, prompt budget
  counted. CONFIRMED 2026-11-12: Shane confirmed the 2026-11-08 agreement and these conditions in the coordinator's session
  ("I agreed on the kernel stuff"); the kernel PR opens after mode 1 merges.
- **Q4, a second `python_exec` while a cell is detached is REFUSED**, not queued: "busy: task <id> is still running
  in this run's Python; await or cancel it first". Queueing behind `runChain` would arm the queued cell's 120 s start
  bound and kill the worker with the detached cell in it. The read-only dialect's free cells go through the same
  check.
- **The keep and detach are independent**: a detached cell is a pending entry, so the idle reap never fires on it.
  Run log: `python`/`detached` with `{ seq, id, leaseMs, expectMs? }`; `task/*` as the shell's.
- **OPEN: a figure in a detached result.** The inbox line says "1 figure" and the image is stored as a value the model
  can show; whether it reaches the model's next call as an image block is not in this slice. RULED 2026-11-12 (the lane's finding: Python cannot mint a `@tool:` pointer outside a step): a late result in the mode 1 PR has no pointer; its text says the output was cut at the ceiling and no pointer exists for it, and a figure's line says "1 figure, not shown". The POINTER MINT for task results is the lane's next PR after mode 1, before the kernel object: it closes rule 6's full-output value and this figure item. Also RULED: `task` is offered to any run with `python_exec` (one builtin tool for every executor), on the condition that the PR measures a python run's prompt with and without the task description and writes both numbers in PROMPT_BUDGET.md, and that the wake's two phrasings get their panel measurement before the PR leaves draft. The lane reports 29 new test rows, mutation-checked, the full suite running before the PR opens.
- **Precondition for review: the service worker eviction row.** A 90 s cell that prints nothing, detached, then
  awaited, with the result in the PR body. If the worker is evicted, the offscreen document posts `PY_DONE` by cell id
  and a result with no task row is logged as orphaned, never dropped silently. MEASURED 2026-11-12 (the async lane, Chrome for Testing 151, headless=new, no CDP on the worker): a pending one-shot `sendMessage` reply keeps the service worker alive; the reply reached the same boot at 45, 90, 200 and 330 s of silence, past the 5-minute per-event cap, while an idle worker with nothing pending is evicted at about 65 s, and a fresh offscreen message wakes a new worker. RULED: `PY_DONE` by cell id is NOT built; the orphan log line stays as the only fallback, provided the 620 s point agrees, and all five points go in the PR body. THE 620 s POINT DISAGREES (2026-11-12, two runs): no reply received in either; the worker died between 330 s and 620 s, most likely at the 5-minute per-event cap, so a silent detached cell under a 10-minute ceiling can outlive the worker awaiting it. A bisect at 300/345/390/450/540 s is running. RULED 2026-11-12: (i) `PY_DETACHED_MAX_MS` comes down to the measured bound, the largest bisect point that survived in both runs minus a 30 s margin, rounded down to a whole minute; still a placeholder under rule 1 with a bench define, the detached text names the real figure, and the PR body carries the bisect table and states that the bound is the SILENT case's (a printing cell keeps the worker alive through its chunks). (ii) The orphan line IS built in the mode 1 PR: the offscreen document posts `PY_DONE` by cell id when its `sendResponse` target is gone and the new worker logs `python`/`orphaned` with the cell id and the result's size; recovering the task table is not built, since a dead worker takes the run with it. OPEN, after the PR: whether an `ml.sh` task awaiting the host's `done` over the native port has the same exposure under `TASK_AWAIT_MAX_MS` (10 min); the lane measures it the same way once mode 1 is in review, and if so the shell's ceiling follows the same ruling in its own PR. MEASURED 2026-11-12 (the async lane; same wall, Chrome for Testing 151.0.7922.34 headless, no attach to the worker; a fake native host whose manifest lives in each run's user-data-dir, the worker holding a connectNative port, the host silent N s before answering): all eight runs at 345, 390, 450 and 620 s got the reply on the ORIGINAL boot with no onDisconnect, so a HELD native port keeps the worker alive at least 620 s, unlike a pending one-shot sendMessage, which dies between 345 and 390 s. Control: a port the worker disconnects itself protects nothing (new boot at 635 s), and Chrome killed the host when its port closed. Not observed: Chrome killing the host when a worker dies with the port held, since no such worker died. RULED: `ml.sh` does not hit the wall; the shell's ceiling stays and no shell PR follows. UNMEASURED, for later and not the mode 1 PR: a long-lived runtime.connect port from python_exec to the offscreen document might escape the wall the same way and allow a longer `PY_DETACHED_MAX_MS`; a runtime port is not a native port, so it needs its own probe before anything relies on it. Raw data in the async lane's scratchpad (sw-evict-probe/out4/). BISECTED 2026-11-12 (two runs each, a reader pinging the worker before it reads): the reply reached the same boot at 300 and 345 s and was LOST at 390, 450, 540 and 620 s, so the kill lands between 345 and 390 s; `PY_DETACHED_MAX_MS` is 5 min (345 minus 30, rounded down), a placeholder with the `__PY_DETACHED_MAX_MS__` define, and the detached text says the sandbox ends it at 300 s. MODE 1 PR OPEN AS DRAFT 2026-11-12: #1642 at 5e55ae66 (verified; @python @agent @exec; sixteen files, among them tests/python-lease.test.mjs, tests/python-lease-offscreen.test.mjs, scripts/test.mjs, PROMPT_BUDGET.md). The orphan line is built as ruled (`PY_DONE` after every leased cell's reply; a worker holding the cell neither in flight nor among the last 64 settled logs `python`/`orphaned` with cell id, outcome and bytes), mutation-checked; the prompt delta of the task description in a python run is +245 tokens on gemma4:31b and +262 on qwen3.6:35b (PROMPT_BUDGET.md); the late text names the cut and the missing pointer, a figure reads "1 figure, not shown". It leaves draft after the lane's own panel on `pyDetachedText` and the two wake phrasings (the lane runs it, as the text's owner). LEFT DRAFT 2026-11-12 at 04e71d94 (seventeen files, mergeable, awaiting review; verified). PANEL (python-detach.interview.ts; DeepSeek v4 Pro, DeepSeek Flash, Gemini Flash, Kimi K3, MiniMax M3; two runs): on the default wake four of five await in both runs, Gemini cancels to rewrite the cell as a sieve, which counts as reasonable; on a missed estimate four of five cancel in run 1 and three of five cancel or tail in run 2, the misses (DeepSeek Pro, and MiniMax in run 2) awaiting longer; on a busy kernel four of five in run 1 (DeepSeek Pro routed around through exec JS) and five of five in run 2. One reword between the runs: two models asked whether a cancel ends the task, so "Until it ends" became "Until it is done or cancelled, another python_exec in this run is refused."; in run 2 all five quoted it and none asked. OPEN FOR THE NEXT PROMPT REVIEW: three models asked what "this turn" and "this run" span; the wording is shared with `ml.sh`'s detached text and the task tool, so it was not forked in #1642. Recorded in the PR body and PROMPT_BUDGET.md's task-delta section. Reviewer janitor-2 after #1634 (assigned). DIRTY 2026-11-12: 04e71d94 conflicts with main f4b337c4 on scripts/test.mjs alone (the genre line; #1636 made the redteam genre a glob), so janitor-2 names no head until main is merged in; it is pre-reading the seventeen files. MERGEABLE 2026-11-12 at 76c7b49a, a merge of main f4b337c4 (verified: nineteen files against main, awaiting review): the PR's python-host line adds python-lease.test.mjs and python-lease-offscreen.test.mjs, main's python line adds redteam-hard-python-cancel.test.mjs, each once. The lane's measurement on the merge, since main's new cancel row exercises the offscreen cancel path this PR changes: python-host 104 of 104, python 630 passed, 0 failed, 10 skipped, tsc clean. Janitor-2 reviews 76c7b49a after #1634 at 03fc6374; async arms only on a comment naming it. Resolution: main's test runner plus the PR's hook in it. Async sends the new head; janitor-2's review notes whether the python tail takes the same textValue path as `ml.sh`'s (the pointer gap, HELD_BACK.md row 16, closes in the pointer-mint PR). e3's red-team pass starts now on `PY_STARTED`/`PY_CANCEL`/`PY_TAIL`/`PY_DONE` and the `cell` field on `PY_RUN`; under rule 10 as amended by #1307 its rows land as a test-only PR after #1642 merges (reviewer janitor-3), findings before then as comments through the coordinator. The lane's next item: the `ml.sh` same-wall measurement.
- **Reviewer janitor-2** (code), after it names #1634. The red-team rows (a page cannot interrupt or tail another
  run's cell; `PYTHON_INTERRUPT` stays extension-only; a page-hosted run and the bench keep the kill) go to e3 through
  the coordinator once the PR exists, under rule 10 as amended by #1307.

## `ml.current.tasks`: the model's own view of its async work (Shane, 2026-11-07)

The model gets its async work the way it gets everything else about its run: as a member of `ml.current`, read from
the dialect, never from a tool that dumps (`CURRENT_CONTEXT.md`, rules 1 and 5). ROW LIST 2026-11-12 (e3, read off 04e71d94 and mode 1 rules 4 to 6; no finding that needs a comment before merge; no e2e row owed, since #1642 adds no page-started type and nothing a page can see changes): tests/redteam-python-lease.test.mjs, six rows with a positive control each and the guard each must red against post-merge, one mutation at a time. A: PY_STARTED, PY_CANCEL, PY_TAIL and PY_DONE are absent from HANDLE_MAP and PAGE_STARTED_TYPES, relay nothing bare or as _REQUEST, and from a tab sender are refused by isExtensionSender with nothing observable (mutation: the !sender.tab half of the gate on one type). B: a page's ml.pythonExec cannot lease; its PY_EXEC with cell, expect_ms and wire fields reaches the offscreen document as a PY_RUN with no cell, no PY_STARTED, a 20 s cell killed at 15 s, no task row (mutation: the caller.cell && caller.wireRun site admits a page caller). C: another run cannot cancel or tail a cell; foreign, made-up and the hostile id shapes of redteam-task.test.mjs read UnknownTask and nothing reaches the executor (mutation: the run key dropped from the task lookup, the sh row's twin). D: a cell printing the configured API key returns it through no Detached tail, task tail or late text, forModel and the finish scrub both running (mutation: the forModel call dropped from pyTailText's callers). E: a late result's pointer answers ValueMissing to another run and a page (mutation: the holders check in readStoredText, as #1648 row B). F: the turn's end sends PY_CANCEL for the cell still detached through endTasks, detachedCells is cleared so the run's next python_exec is not refused by pyKernelBusy, another run's python_exec is never refused by it, and the same run's second python_exec while detached is (mutation: the abort-to-cancel wiring in endTasks for python). ROW SET RULED 2026-11-12: FIVE rows (A, B, C, D, F), E folded into C. E's property (a late result's pointer answers ValueMissing to another run and a page) names readStoredText's holders check, which is #1648 row B's line, measured there with its mutation; the producer difference adds no reach, since the token is worker-minted and the task lookup answers UnknownTask before any pointer is reachable, which C pins; a second copy would need a value store wired into the mocked chrome plus python-tool's finish. E3's account of the drafted rows against 83e5f8f6: A is green with its control in e3's clone (the four messages unrelayable and inert from a tab sender, plus a generic runtime.sendMessage recorder and the python-host genre line the ratchet requires); B pins that a page's PY_EXEC naming a cell, expect_ms, wire and principal reaches the offscreen document as a PY_RUN with no cell, control a worker-built run's PY_RUN carries its cell (mutation: the caller.cell && caller.wireRun site admitting a page caller); C, a foreign run, a made-up id and ten hostile shapes read UnknownTask for await, cancel and tail with nothing sent to the executor, control the owner's cancel sends exactly one PY_CANCEL (mutation: the run key dropped from the task lookup); D, a cell that printed sk-test returns it through neither the Detached answer's tail nor the task tail, control the ring held it, python_exec's finish being a different formatter noted rather than stubbed (mutation: the forModel call dropped from the detached tail); F, the turn's end cancels the cell it left detached and a result landing after reaches no inbox and locks no kernel (mutation: the abort/cancel wiring in endTasks for python removed). Rows B to F wait for #1642's merge. Verified non-findings: every python worker gets the Int32Array interrupt flag in ensureWorker; the ceiling kill reports killed, never restarted; the asked tail matches main's taskAction path; offersTask(false, ["exec","python_exec"]) is true and pinned in python-lease.test.mjs, so a python-only run always has the task tool. One observation forwarded to async as e3's, no gate: PY_DONE's bytes is JSON.stringify(r) computed after the reply was sent, a full copy to carry a number; stdout?.length would do. Async takes it in the pointer-mint PR, not #1642, so janitor-2's review of 76c7b49a is not reset: bytes becomes a size taken without serialising the result, stdout plus the value's text length. REVIEWED 2026-11-12 (janitor-2, comment 6823540895 on 76c7b49a, CI green, two items outstanding, so #1642 is NOT armed): (1) an `expect_ms` at or above `PY_DETACHED_MAX_MS` never detaches, because sw-python-task.ts clamps the lease to the ceiling while the offscreen document armed a kill of the same duration first, so the cell is killed at 300 s attached and the model pays five minutes for no task; RULED: the lease is clamped to at most HALF the ceiling (the lane may pick a smaller constant), so a detached task keeps a usable window, `expect_ms`'s description states the maximum, a test row covers `expect_ms` at or over the ceiling, and async-calls.md's "the lease, not the cap, decides" stays true. (2) the `python`/`detached` record logs `detail: { id }` where this spec and the shell's twin carry `{ seq, id, leaseMs, expectMs? }`: log those, seq from the step's offset. Held on the review: the task offer resolves `python_exec` as `assembleRun` does, the late formatter's cut test matches `clipOut`'s marker, `interruptCell`'s verdict, and the asked tail takes `ml.sh`'s path (`storeText`, `{ text, value }`, `citable: false` mints no id: HELD_BACK row 16, closed by the pointer-mint PR, not held on #1642). Async pushes both changes to the same branch; the re-review is a head change to janitor-2; async arms only when its comment names the new head with nothing outstanding. The same comment stream named #1610 at 26ffa9fb with nothing outstanding (comment 6822828855): packages arms. PUSHED 2026-11-12: #1642 at 64b061f0 (verified: one commit over 76c7b49a, six files: docs/dev/async-calls.md, py-lease.ts, python-tool.ts, sw-python-task.ts, worker-tools.ts, tests/python-lease.test.mjs), the lane's account: the lease is clamped to `PY_LEASE_MAX_MS = floor(PY_DETACHED_MAX_MS / 2)` (150 s shipped, following the define), `expect_ms`'s description ends "At most 150 s: a longer one counts as that", rows for `expect_ms` at the ceiling and ten times it detaching at exactly the cap, a build-define row (150000 shipped, 30000 under a 60000 ceiling), a row that the description names the cap; the detached detail is `{ seq?, id, leaseMs, expectMs? }` with seq the step's (omitted only with no step), two rows; mutation-checked (the old clamp reds the ceiling row, `{ id }` reds three rows); full suite 9251 tests, 9230 pass, 0 fail. The head is DIRTY against main (dfe0d66c); the lane merges main and pushes again; janitor-2 gets that head as a head change and re-reviews; async arms only on its comment naming it with nothing outstanding. MERGED-MAIN 2026-11-12: #1642 is at 2e5726a6 (verified: a two-parent merge of origin/main dfe0d66c over 64b061f0; against main the diff is the branch's seventeen files plus scripts/test.mjs, where the one conflict sat). The lane's account: the python-host genre conflict was resolved as the union, main's pkg-verdict and pkg-pep rows beside the branch's python-lease and python-lease-offscreen rows, the about-string naming both; python-host 128/128; the full suite on the merged tree 9278 tests, 9257 pass, 0 fail, 18 todo, 3 skipped, the open todo being redteam-attach-pdf.test.mjs:170. No longer DIRTY; checks running. Head change to janitor-2 (a re-review, first in its queue, ahead of #1670's new head and the fresh #1676); async arms only on a comment naming 2e5726a6 with nothing outstanding. RE-REVIEWED 2026-11-12 (janitor-2, by message; it posts nothing on a head that is DIRTY, which 2e5726a6 became when #1670 landed on main as 7a59cebb with PROMPT_BUDGET.md:7 the only conflict): both items from comment 6823540895 hold at 2e5726a6 (lease Math.min(…, PY_LEASE_MAX_MS) at sw-python-task.ts:108, PY_LEASE_MAX_MS = floor(ceiling/2) at py-lease.ts:31 with the define rows, the description stating the cap and asserted against PY_LEASE_MAX_MS/1000, the record { seq, id, leaseMs, expectMs? } at :146 from pyCall.step.seq with a no-estimate row; scripts/test.mjs the union, every other file identical to 64b061f0). Two findings carry to the re-merged head and go in the same commit: (1) sw-python-task.ts:58-59 picks the wake text on expectMs !== null alone, so an expect_ms over the cap (300000 with a 150 s lease) reads "you expected ~300 s and it is still running: investigate the stall" when the cap detached a cell running as asked; add the leaseMs < expectMs case with its own phrasing and a row; (2) this file's rule-2 sentence that expect_ms overrides the lease with the two wake phrasings is falsified by the clamp and must state the half-ceiling cap. Async merges main once more (PROMPT_BUDGET.md:7 carries both statements), adds both, pushes; janitor-2 reviews that head; async arms only on a comment naming it with nothing outstanding. PUSHED 2026-11-12: 83e5f8f6, two commits over 2e5726a6 (verified with gh): 46481549 merges main 7a59cebb, so PROMPT_BUDGET.md:7 reads "Started 2026-10-08, updated 2026-11-12 (seven models read the agent prompt for contradictions; `task` offered with `python_exec`, measured)" (verified at that head); 83e5f8f6 answers janitor-2's two findings. The lane's account: pyDetachedText gains a third phrasing keyed on the cap (expectMs > PY_LEASE_MAX_MS: the estimate exceeds what a cell may run attached, so the run is as expected, wait or use `task`), keyed on the cap rather than leaseMs < expectMs because the (15 s lease, 45 s expect) input never occurs in the real flow, while an estimate at or under the cap that the lease ran out on still reads as a stall; rows for the capped text, the boundary (expect equal to the cap is a stall) and the end-to-end ceiling detach, mutation-checked (dropping the branch reds two rows, `>=` reds one); the rule-2 sentence states the half-ceiling cap and the third phrasing, and its stale "placeholder 10 min (equal to TASK_AWAIT_MAX_MS)" is corrected to the measured 5 min citing the PR body. RULED: the correction stands, since PY_LEASE_MAX_MS = floor(PY_DETACHED_MAX_MS / 2) = 150 s already implies it. Full suite 9281 tests, 9260 pass, 0 fail, 18 todo, 3 skipped (the lane's account). Sent to janitor-2 as a head change; async arms only on a comment naming 83e5f8f6 with nothing outstanding. DIRTY AGAIN 2026-11-12: 83e5f8f6 conflicts with main 544860d0 only in scripts/test.mjs, the genre union (janitor-2's merge-tree; verified DIRTY); janitor-2 reads the content as complete (the capped third phrasing with the boundary row, the half-ceiling and the measured 5 min in the rule-2 sentence, both statements at PROMPT_BUDGET.md:7) and posts on the re-merged head. Async merges main once more and pushes; head change to janitor-2. PUSHED 2026-11-12: df93e8bd (main 544860d0 merged in; the one conflict in scripts/test.mjs resolved as the genre union, pyodide-no-cdn.test.mjs from main in python, no genre file missing from either side, the lane's account; verified). Head change to janitor-2; async arms only on a comment naming df93e8bd. CLEARED 2026-11-12: janitor-2 comment 6826909385 names df93e8bd with nothing outstanding (CI 11 pass, 9 skipped; janitor-2 checked the genre union independently: 201 files, main's 199 plus python-lease.test.mjs and python-lease-offscreen.test.mjs, pyodide-no-cdn.test.mjs in python; verified CLEAN); async arms with --read. #1642 MERGED 2026-11-12 as ffbaf0d8 (verified; both runs green, no test lines removed, the lane's report): python_exec mode 1 is on main. Unblocked and told: e3 rebases its five lease rows onto ffbaf0d8 and opens the test-only PR (reviewer janitor-3); prompt-quality's PR B branches from main at or after ffbaf0d8; async's pointer-mint PR follows #1698's head. POINTER-MINT PR OPEN 2026-11-12: #1730 at 74486236 (verified; branch async/task-pointer-2 on main at ffbaf0d8; labels `@agent @python @exec @docs @security`; rule 6 here, HELD_BACK rows 4 and 16; files src/agent/agent-loop.ts and run-delegation.ts, contract-agent.ts and contract-messages.ts, ml-tool-factories.ts, offscreen.ts, python-tool.ts, sw-python-task.ts, sw-run-host.ts, sw-runs.ts, sw-shell-call.ts, sw-tasks.ts, task-tool.ts, tool-exec.ts, docs/dev/pointers.md and shell.md, six tests). The lane's account: rebuilt from the three pointer-mint commits cherry-picked onto main, the old branch having carried #1642's unsquashed commits; against the old branch it differs only in main's changes and tests/redteam-peek-tail.test.mjs:112, e3's file, whose comment (the loop mints no pointer for a task result, row 16) goes stale and is left to e3; 9298 tests, 0 fail. Sent to janitor-3 under the overflow rule (janitor-2 holds #1693, #1719, #1723, #1727); e3 pushes its inbox-value-path rows and the :112 comment update onto the branch before merge, its file reviewed by janitor-3; the lane arms only when janitor-3 names the head it ends on. The lane's next: rule 4a through a Sonnet subagent, then the fatal-error rows; the fatal-error change waits on Shane's word on the Jupyter-style restart. `ml.current.tasks` is one
`TableLike`, resolved up front with the rest of the facade, one row per detached call, subscription and join of THIS
run: `id`, `kind` (`call`, `subscription`, `join`), `tool`, `status` (`running`, `detached`, `done`, `cancelled`,
`orphan`, `expired`), `started`, `elapsed_ms`, `lease_ms`, `expect_ms` (null when the model gave none), `tail` (the
scrubbed, capped tail rule 6 allows and nothing more), `times` and `ttl` for a subscription, and `result` (an
`@tool:` pointer once the call is done, null before). A write to it lands on the script's own copy of the facade (the owned copy `adoptCurrent` hands a script) and the next snapshot is unchanged; nothing a script does reaches the run's table. CORRECTED 2026-11-07 on e3's red-team row (the sentence said the write throws; the code, as built in #1437, hands a copy; ruled to the code, the throw not required).

What this buys, and why it is a ruling rather than a convenience:

- **Mode 2's predicate is free.** Watches already evaluate a read-only expression over `ml.current`; "when task 7 is
  done" is `ml.current.tasks` in that evaluator, no second one.
- **The actions are not on `ml.current`.** `await`, `cancel` and `tail` act on a task, so they are the `task` tool and
  the `ml.tasks` members, with the handle's sender checks (rule 5): `ml.current` has no effects, and a row's `id` is
  what is passed to them.
- **The inbox pull sits beside it** (recommended, not yet Shane's word): rule 7's "pull is a read of the inbox as a
  `TableLike`" is `ml.current.inbox`, the events collected and not yet injected, so a muted policy is read from the
  same place.
- **Python parity by construction** (`CURRENT_CONTEXT.md`, "Python parity"): the same object in a cell, so a
  detached cell can read its sibling calls.
- **The prompt pays one line.** The table is never printed into the prompt; when it is non-empty the turn carries a
  count ("2 detached calls; `ml.current.tasks`"), per `PROMPT_BUDGET.md`.

What it must never carry: another run's rows (rule 5; the red-team row is a page reading `ml.current.tasks` of a run
it did not build), an unscrubbed or uncapped `tail`, a result value that the output cap would have handed to the
model as a pointer. It lands in mode 1's first PR with `ml.sh`, since the handle's state is what it reads; the async
lane's design note names the facade's module and how a row is kept current while the facade stays synchronous.

## What this changes for the people writing the pieces

- A new tool, `ml.*` member or page-started message type gets a RED-TEAM PASS before it lands (`AGENTS.md`): the
  handle, `await`, `cancel`, `join`, `subscribe` and the inbox read are all of those. The rows to expect: a page
  awaiting or cancelling another run's handle; a detached result arriving after the run ended; a subscription
  outliving its run or its TTL; a muted inbox hiding an overrun wake; a predicate with an effect or without a bound;
  a detached cell surviving the turn's end or its sandbox's kill; a handle crossing a navigation.
- The prompt text for the lease and the wake stays terse (`docs/dev/prompt-review.md`) and is measured on the
  panel before it ships: the wake's two phrasings are the part that matters.
- Each executor's detach is its own PR with its own doc paragraph: `ml.sh` first (its lifecycle exists; the work is
  the handle and the inbox return), `python_exec` second (its cancel and kill exist; the work is the lease and the
  turn-end rule beside the keep), `exec` last (no interruption; the honest limit is the whole of its design), fetches
  and the DOM tools after.

## Build order

Mode 1 first: it is the failure everyone hits. Mode 2 second, with the delivery policy in the same PR as the first
source, since a subscription without a policy is a poll. Mode 3 last, one flag. The order inside mode 1 is the
executor order above. Nothing here is assigned; a lane that takes it writes a design note to the coordinator before
the first PR, as every REPL lane does.

## Open questions

- RULED 2026-12-02 (c): `ml.current` in a Python cell. The facade has no `current` members today, so
  `ml.current.tasks` (and the rest of the facade) reaches Python only with the piece that gives the Python facade
  `ml.current`. Deferred, and out of the async lane.
- The lease's default per tool: a bench, as rule 1 says. The placeholder is seconds, not minutes. `python_exec`'s 15 s
  lease stays marked a placeholder; its bench runs after mode 1 on fetch, on Shane's yes.
- Whether the HUD and the sidebar show a detached call as a chip with its cancel, and whether the Run state panel's
  inbox view is the person's way to pull what a muted policy collected.
- How a page-hosted loop (no service worker spine) holds a detached call across the page's own navigation: today
  the `ml.agent()` promise dies with the navigated-away context while the run continues in the worker, and a handle
  the page holds dies with it; the worker's copy is the one that survives.
- Whether network inspection (the biggest win in the agent's own feedback) ships as a mode-2 source first or as a
  tool first.
- RULED 2026-11-12 (above): the ring is 64 KiB (a placeholder) in the offscreen document, and `tail` reads it live by
  cell id.

## Related

`AGENT_MAIL.md` (mail is a mode-2 source and the other reader of the inbox), `HEADLESS_AGENTS.md` (a spawned run's
handle is a detached call's), `SHELL.md` "One call" and `SHELL_INTERACTIVE.md` (the one executor that detaches
today, and a held process as a stateful value), `docs/dev/python-sandbox.md` "The idle reap" and "Where the cancel
runs" (the lifetime and cancel a detached cell inherits), `STATE_INSPECTOR.md` "Watches" (the predicate evaluator),
`docs/dev/agent-tools.md` (the delegate's third outcome, `delegateSend`), `docs/dev/architecture.md` (the run's
`AbortSignal`, `ABORT_TASK`).
