# Spec (WIP): the session summary page

**Status: specified (2026-11-18), partly built.** Contents ruled by Shane (2026-11-18, ruling 50): the list below, open to
additions and cuts as they come up. Owners and order ruled by the coordinator (2026-11-18, "Owners and order" below). Built: the
page's shell and its summary tab (#2002, 8d004724), a fork's parent and the current page (#2003, 2185077b), the resources
tab (#2071, c7d02ab0), and the access tab's data on the worker side (`docs/spec/POLICIES.md`, "The effective view").
The rest is not.

## What it is for

One page that says what a session is and what it holds: its state, its model and runtime, what it may reach, its files
and its share of the machine. Today that is spread over the session row, the transcript's usage line, the resource
panel and DevTools' state dump, and part of it (the Python kernel, the policies in effect) reaches no surface at all.

The page READS. It edits nothing except what a tab's own spec allows (the access tab removes a policy, with its confirm;
`POLICIES.md`). It is not a settings page and not a second transcript.

## Where it opens

- From the session's "..." menu, always: the chat page's `RowMenu` on a row and `SessionMenu` in the header
  (`src/chat/row-menu.tsx`, `src/chat/chat-app.tsx`) gain a "Summary" item in `SessionActions`, beside Pin, Rename and
  Export. The sidebar has no per-session menu today (its `IconMore` is "More panels"), so the sidebar's detail view
  gains one in its header, holding the same `SessionActions` (ruled 2026-11-18; built in the shell PR). It and the
  "More panels" menu are now one ⋮, the header's last control: the session's rows, a divider, then the panels.
- The home tab is the summary. The other tabs are usage, resources, files, access and tasks, in that order. On a narrow card
  the tab strip scrolls sideways; it never wraps.
- On a phone it is the same page as a dismissable overlay over the session, with the address of its tab ("Tasks tab",
  "Its address"): dismissing it returns to the transcript where it was.
- Hovering a session row shows the SHORT FORM as a hover card (`src/sidebar/hover-card.tsx`): title, state, open asks,
  last activity, kind, model, the runtime (only when the list shows two or more runtimes) and the tab it is on now
  (title and site), each by the rules below. The row itself carries no page host and no agent marker (Shane,
  2026-12-16), on the web list and the phone's: the card and this page say both. The row's `Dot` and `Stamp` tips stay.
- The page closes with an X at the top right of its frame, and its hash has a copy button beside it (2026-12-16).

## What a missing value draws

A field with no source, or whose source answers "unknown" (`null`), draws NOTHING: its line is left out, not shown as
zero, "idle", "none" or a dash. Zero is drawn only when a source says zero. A tab whose every field is missing says
what it would hold and why it is empty ("No file store on this runtime"), in one line.

A field that only the extension's own runtime can answer ("local" below) reaches the page through one seam member,
`SessionHost.sessionDetails(key) -> {...} | null` (ruled 2026-11-18): `null` off the extension host, the shape of
`sessionPolicies`. It is never read from the state dump (`DUMP_RUN_STATE`), a debugging view whose shape the page must
not depend on. The object carries names and states only (a root's path, a package's name, an origin's level; never a
value, a file's content or a secret), and a field the worker cannot answer is ABSENT from it, never `null` or empty.
`sessionDetails` is page-reachable data, so it gets a red-team pass when built.

## The fields

Status is what the code on main answers today, at `ee67a765`:

- **have**: a source answers it for one session.
- **partial**: a source answers part of it, or only on some surfaces; the gap says what is missing.
- **need**: no source; the owning lane builds one.

Where a source is named, "host" means any `SessionHost` client (`ChatStore.index`, `ChatStore.runtimes`), "reducer"
the shared `sessionMap` `Session` (`src/sidebar/store.ts`), and "local" the `DUMP_RUN_STATE` message
(`src/sw/sw-run-state.ts`), which only extension pages send, off the worker's memory or storage.

### Summary tab

| Field | Status | Source today | Gap, and the lane that owns it |
| --- | --- | --- | --- |
| Title and hash | have | `SessionSummary.title`, `SessionSummary.id` (host) | — |
| State: running, waiting on an ask, finished | partial | `SessionSummary.status` (host); `Session.liveTurn`, `ended` (reducer) | No "paused" state exists; one, "held", is PROPOSED and not built ([`ASYNC_CALLS.md`](ASYNC_CALLS.md), "Stop, hold and archive", 2026-12-14). "Idle" is a finished status read as idle. The words are this page's mapping of `SessionStatus`; "paused" needs new data (session-store). |
| Python kernel loaded | need | `runNsVars` lives in the offscreen document only (`src/offscreen.ts`) | Reaches no surface; `DUMP_RUN_STATE` does not read the offscreen realm (python lane). |
| Time before the kernel is paused or killed | need | Rules only: `reapDelay`, `REAP_LIVE_MS`, `REAP_SETTLED_MS` (`src/python/py-reap.ts`), setting `pythonIdleMinutes` | No idle-since time or deadline is exposed (python lane). |
| Last activity | have | `SessionSummary.lastTs`, corrected by `RuntimeInfo.clockOffsetMs` (host) | Any activity, not only a message; the label says "last activity". |
| Context size against the model's window | partial | `sessionOccupancy`, `sessionContextLimit` (`src/sidebar/transcript/usage.tsx`, reducer) | The window is known only for a local runtime's loaded model; none over the hub, none for a cloud model (resource panel lane). |
| History size | partial | `StoredSessionRow` bytes and count (`session-store.ts`); `storage.stats` gives only the largest sessions | No per-session size command (session-store). |
| Agent run or chat | have | `SessionSummary.kind` (host) | — |
| Model | have | `SessionSummary.model` (host); a switched model in `run.model` (local) | — |
| Runtime | have | `SessionId.runtime` → `RuntimeInfo` name, kind, online (host) | — |
| Tab it is on now | partial | `SessionSummary.page.tabId` (host): set while a tab holds the session, cleared by a detach or a closed tab; `page` is rewritten by a move or a resume; `currentPage` (host, 2026-11-19) is where that tab has navigated since, from the browser's navigation report | The line ("Tab") names the tab by title and address, or says "No tab" (detached, closed, or started with none); a plain chat that never had a page draws none. After a navigation the report carries no title, so only the address shows, and how long it has been on the tab is not recorded (a later PR, its contract hunk first). Where the header's page chip may bring the tab forward (`tab.focus`), the line does too. A tab the person cannot see (`hidden`) has words reserved and no runtime reports one yet. |
| Capabilities | partial | `RuntimeInfo.capabilities` (host, per runtime); `run.init` (local, per run) | Nothing per session over the host (session-store). |
| Started at, and by whom | have | `SessionSummary.createdTs`, `startedBy` (host) | — |
| Open asks | have | `SessionSummary.pendingApprovals` (host); details in `run.approvals` (local) | — |
| Tokens and cost so far | partial | Tokens: `usageSamples` and the streaming call's `liveOutTokens` (`usage.tsx`, reducer), drawn as "Tokens" (`tokenTotalsWords`, `session-summary.tsx`), which the calm chat page draws nowhere else; no line for a session this page has not opened, or before a call reports. Sub-calls: `sessionSubcall`, on the Usage tab. Cost: `sessionCalls` priced through `services().priceCalls` (extension pages) | No cost on this tab; none at all on the web or hub chat page (session-store). |
| Fork parent | have | `SessionSummary.forkedFrom` (host, 2026-11-19): `fork()` in `ml-agent.ts` and `ml-chat.ts` sends `session.forkOf`, kept when the parent is on the same tab | Absent means not known: a parent on another tab, or one the runtime no longer holds, is not recorded. A worker-hosted chat (`sw-chat.ts`) has no `fork()`. |

### Usage tab

The session's model calls over time and their totals (ruled by Shane, 2026-11-19), at `summary/usage`. It was the lower
half of the resources tab until that tab was split in two. Built (`src/chat/session-resources.tsx`, `SessionUsage`). It
mounts no resource panel. The summary tab's "Tokens and cost so far" line is the short form of these totals.

It reads `sessionMap`, which the page fills only for a session it has OPENED (the chat store subscribes on open), keyed
`runtime:hash` on the chat page and by the bare hash in the sidebar's dialog. A session that is only in the list says
"This session's usage shows once the session is opened." A session whose calls reported no usage says so; it does not
draw an empty chart.

The usage chart's time axis folds idle time away (`src/chat/usage-axis.ts`): an interval over half an hour between two calls
(`GAP_MS`) ends a stretch, each stretch is as wide as it lasted, and each gap is a fixed hatched marker named by its idle length
("2d 4h idle"). A session with no gap is one stretch on a linear axis. This is the chart's own axis, not the resource panel's,
which stays linear in clock time. Drag across the plot selects a range, scrolling slides it, a pinch resizes it, Esc or the chip
clears it; the chart's selection is its own view (`createChartView`), and the totals below follow it ("This range"; the cost and
delegated sub-calls are per session and are left out of a range). There is no scrub strip: it is linear in time by design.

| Field | Status | Source today | Gap, and the lane that owns it |
| --- | --- | --- | --- |
| Tokens over time, and totals | built | `usageSamples`/`timedUsage` (`usage.tsx`, reducer): one `TokenUsage` per call, ordered by its step's or turn's `ts`; `promptTokens`, `completionTokens`, `cachedTokens`, `reasoningTokens` | — |
| Cost over time, and total, for an external model | partial | `sessionCalls` priced through `services().priceCalls` against each call's own snapshot (`TokenUsage.prices`, `src/spend/price-book.ts`) | Extension pages only; no cost on the web or hub chat page (session-store). An unpriced call is counted, not costed. |
| Energy for a local model, and its cost | partial | Measured on the box: the patched backend's `sample` frames carry GPU board watts and `compute.power_sources`, and the bench attributes them per session (`src/spend/energy.ts`, fed from the box log by `tests/e2e/bench/electricity.mjs`). Each call records the electricity price it ran under (`TokenUsage.electricity`) | The worker records each session's share while it holds the stream (`sw-energy.ts`, `session.energy`); the page does not draw it yet. Owner: bench (ruling 53); the design is "Energy and its cost" below. A figure from a rated wattage draws nothing. |

#### Energy and its cost

Ruled by Shane (2026-11-19): the usage tab (then part of the resources tab) shows what a local model drew for the session, and its cost. Owner:
bench. The attribution is `src/spend/energy.ts` (readings integrated per interval, each interval's energy split among
the generations running in it, per GPU by residency, priced at each moment's rate): ONE module beside `price-book.ts`,
moved there from the bench with `move-symbols`, that the bench and the page both import, never a second copy. Only
`runEnergy`, which reads the bench's SQLite box log, and the bench's sums per model and per sweep stay in
`tests/e2e/bench/electricity.mjs`.

Where the readings come from. Live, from frames the extension already receives: the patched Ollama's `sample` frames
carry `info.compute.supported_gpus[].power` and `info.compute.power_sources`. In this clone's box log (2026-10-15 to
2026-11-17), 27,603 of 34,117 sample frames carried them, about half under 0.5 s apart while busy and 15 s apart idle. The
box log (`box.sqlite`, written by `box-stream.mjs`) is the bench's own record and never reaches the extension.
`sw-events.ts` keeps frames verbatim, so the fields arrive today, but the pinned `src/proto/events.proto` (fork
`10b026a3`) predates both (`GPUInfo.power` = 20 and `ComputeInfo.power_sources` = 6 on `slop`): re-pin before `src/`
reads them, so their names are checked.

What the attribution needs per session, and whether the extension holds it:

| Input | Used for | Held today |
| --- | --- | --- |
| `hint.session` on every `gen.end`, ours and every other client's | which generations are this session's; another client's take their share of an interval | Yes, live: each request sends `hintSession(hash)` (`contract-run.ts`), and `gen.end` frames carry every client's hint. |
| Power readings (`sample` frames' `info.compute`) | the energy | Only while the stream is held: `sw-events.ts` connects while a resource panel subscribes or the energy hold (`sw-energy.ts`, below) holds it, and stops when neither does. The server's ring is 10 min (`RING_MS`); the sidebar keeps 45 min, in memory (`RESOURCE_RETENTION_MS`). |
| Residency per GPU (`sample` frames' `ps.models[].gpus`) | which card's draw a generation can take | As the readings: the same frames. |
| Rest baseline: each channel's median draw over readings at least 30 s after any generation, within 5 min of the session's generations | "above idle" and the 30 s tails | As the readings, and only when the stream was held around the session. |
| The electricity price (`usage.electricity`) | cost | Yes: each call records it (`price-book.ts`). |

So the extension can attribute only what it watched, and a past session's readings are gone with the stream. The page
reads a per-session share stored as it accrues, never the frames.

The hold (ruled by the coordinator, 2026-11-19). The worker holds the event stream while a local runtime generates for a
session and until that stretch closes (the 30 s tail and the 30 s rest after its last generation), with or without a
panel open, and only when the runtime's first `sample` frame carries a power field. It does not hold the stream while
nothing generates. A connection the worker opens with no frame seen asks for the server's whole ring
(`sinceFor(null, ...)` in `sw-events.ts`, `RING_MS`), so a stretch watched this way has the 10 min before it, as well as
the 30 s rest after it, to find its rest baseline in: each channel's median over readings at least 30 s after any
generation, every client's included. When neither part has such readings (the box was busy for the 10 min before, and
the next stretch opened inside the 30 s after), the rest is unknown: the stretch keeps its energy and draws no "above
idle", and its tails go unattributed, as `attribute` already does.

As built (`sw-energy.ts`): a call holds the stream only for a server whose stream has already been SEEN reporting power.
Every connection's first sample after its hello, a resource panel's or an earlier hold's, records whether its server
reports power, per origin (`ml_power_seen`). Probing on a call instead would have cost a cloud or stock backend two
requests on every model call (`/api/ps`, `/api/events`). The price: a box is first learned about while a resource panel
streams from it, so a session on a box no panel has shown draws no energy line.

What an evicted worker leaves. A stretch's readings are in worker memory, and the worker can die between the last
generation and the close. The worker re-runs the attribution over the stretch so far at each of its `gen.end` frames and
writes the share each time, so an eviction loses only what came after the last write: the tail and any later
generation's part. The record is `{ J, aboveJ, basis, ms, cost, currency, open, cut }`. It is written `open: true` until the close
writes `open: false`. On its next start, the worker marks every stretch still `open` as `cut: true`, and the page draws a
cut stretch's figure with the words "cut short: the browser stopped watching before the stretch ended". So a cut stretch
never reads as a complete one. The `defineState` declaration's description says this: "A session's local-model energy
and cost, one entry per stretch of generations, written at each generation's end; `cut` marks a stretch the worker
stopped inside, whose tail is missing." The test, a fixture of frames ending mid-stretch: "energy share: frames that
end mid-stretch leave a cut record, drawn as cut, never as complete".

Cost for one session in a page. The page reads one stored record per session. The attribution itself, measured on this
clone's box log (2026-11-19): `runEnergy` for the two busiest sessions (37 generations over 1.2 min, 27 over 2.8 min)
took 150 ms and 54 ms, SQLite reads and JSON parsing included, so per stretch in the worker it is noise. What would cost
is holding raw frames: a sample frame averages 4.8 KB (2.5 KB of it `info.compute`), about 1 MB a minute at the busy
cadence. The worker reduces each frame to its `reading()` on arrival and drops it once its stretch is attributed.

What draws when a reading is absent: nothing, by the rule above; never an estimate from rated wattage or token counts.
A session on a cloud model has no energy line. A local session whose box reported no power, or whose stretch was not
watched, has none either. A stretch with no rest baseline in reach shows the energy but no "above idle". The basis is
always drawn with the figure (`BASIS_WORDS`: "at the wall", "GPUs only", ...), because the scopes are not comparable.

Order of work, one PR each:

1. Re-pin `src/proto/events.proto` to the fork's commit that has `GPUInfo.power` and `ComputeInfo.power_sources`, and
   regenerate.
2. Move the attribution into `src/spend/` with `move-symbols`. The bench imports it from there. No behaviour change, and
   the bench's own tests are unchanged. To a janitor, through the coordinator.
3. The worker's hold and the stored share, with the cut record and its fixture test. To a janitor, through the
   coordinator.
4. The page's line in the usage tab.

### Files tab

**Status: built without `files.stats` (`session-files.tsx`).** The tab holds no file tree: the files panel is where files are
browsed. It holds numbers, the folders on disk by name, the largest files once asked for, and the way to the panel.

What it reads today, all of it what the files panel reads:

- The count from the root `files.list`; the sizes from a walk of `attached/` and `agent/` (`files-usage.ts`, at most
  `WALK_LISTINGS_MAX` listings, past which a sum reads `at least`). A folder on disk is never walked. Each attached file
  counts once per handle folder, so the same bytes attached twice count twice.
- The limit is the `filesQuotaMB` setting, known only to this browser's extension pages (`ChatExtras.filesQuota`, and the
  sidebar's own config). On the web build and for a hub runtime it reads `the limit is not known`, and no bar is drawn;
  where there is a bar, its fill is amber from 90% of the limit and red at it.
- No hidden count is drawn.

The rest of this section is the proposal the built tab started from. `files.stats` would replace the walk and carry the
limit to every client.

| Row | Shown when | Literal |
| --- | --- | --- |
| Count | always | `<n> files: <a> attached, <r> made by runs` (`1 file`; `1 attached` and `1 made by runs` stay as they are) |
| Run-made files against the quota | always, with a bar | `Files made by runs use <x> of <quota>` (`formatBytes`; the quota is `filesQuotaMB`) |
| Attachments' size | always | `Attached files use <y>` (`formatBytes`; this session's attachments, each distinct file once; no denominator, and no browser-wide figure) |
| Over the quota | used ≥ quota | `Runs can't write files until you delete some.` |
| Hidden | hidden > 0, on this browser only | `<h> hidden from the model` (`1 hidden from the model`) |
| Empty | no files | `No files yet.` |
| The way in | always | a button, `Open in Files`, which opens the files panel at `/files/` (ml-fs's go-to signal, `FILE_ATTACHMENTS.md`, "Opening a changed file from its edits row") |

What the archive leaves out by size (ruling 47) draws nothing until that ruling is built.

**`files.stats { session }`**, a new view-scope session-contract command, is the tab's one source. It answers
`{ attached: { count, bytes }, agent: { count, bytes }, quotaBytes, hidden? }` (`attached.bytes` counts each
distinct blob once): counts and bytes only, never a name,
a path or a file's own size. Attachments do not count against the quota (`FILE_ATTACHMENTS.md`, "Writes").

Who may send it, and what each gets:

- This browser's extension pages (`from.via === "this browser"`, the `ml-sessions` port): all fields.
- A hub device holding `view`: every field but `hidden`; a hub device never gets `hidden`. The hidden count stays on this browser
  because hiding rules match stored paths and a hub client is shown names only (`files.list`'s `detail`); a
  count is small, but it says a session holds something the person chose to keep from the model, which is theirs.
- A hub device without `view`: refused by the scope check, as every command is.
- No page, content script, model tool, `ml.fs` member or link reaches it; it is not in `HANDLE_MAP`.
- An unknown session, or one on another runtime: `not-found`, `no such session on this browser`, byte-identical to
  `files.list`'s answer, so the two commands cannot be told apart to probe which sessions exist.
- A session with no file store on its runtime: `unsupported`, `this runtime lists no files`, as `files.list` answers.

**Privacy mode** covers it no more than `files.list` and `files.thumbnail` (FILE_THUMBNAILS.md, Shane, 2026-12-14):
the numbers are about the person's own session files, with no tab and no run. A session whose row the switch covers
answers the same numbers, since they name no page.

**Red-team properties** (rows written by a red-team session, through the coordinator, before the build merges): no
name, path or per-file size in any answer, however the session's files are named; no `hidden` to a hub sender at any
scope; an unknown, archived-elsewhere and other-runtime session refused with the same bytes; no page-started message
or model call reaches it.

### Access tab

**Status: the policies are built, read-only (2026-12-26).** They come through `services().sessionPolicies(key)`
(`POLICIES.md`, "The route the Access tab reads through"). The other rows of the table follow it, and so does removing a
policy, with its confirm.

- **What is listed.** Every policy in effect for the session: its own first, then those for all sessions, then the built-in
  ones under one closed fold with their count. A session with none of its own says so and still lists the others.
- **What a row shows.** The policy's name; what it does (allows, asks, refuses, hides, shows); what it is about; "This session"
  or "All sessions"; why it is broken, if it is; and its code or path behind a fold. It does not draw `wins`: that says what
  decides a call two policies BOTH match, and whether they ever do is not known, so an "overridden" on every allow beside
  any refusal would read as a policy that does nothing.
- **One policy.** `openSessionPolicy(key, id)` opens the tab on one policy, drawn alone with its code open and "Show all
  policies" above it. The id is a filter over this session's rows and nothing else. One that is not among them (deleted
  since, or another session's) shows "This policy no longer exists." with the same button. Another tab or closing the page clears it.
- **Unknown is said.** "Not known. This session's policies could not be read." where there is no answer, never an empty list.
- **Privacy mode.** The tab has no gate of its own: a covered session's row is withheld from the session list, and the
  summary page closes when its session leaves the list.

| Field | Status | Source today | Gap |
| --- | --- | --- | --- |
| Policies in effect | built, read-only | `services().sessionPolicies` (#1975's worker read) | Removing one, and a remote runtime's. |
| `ml.sh` host attached, and its roots | partial | `shell.host` (local, browser-wide); `capabilities.shellHost`, `shellSandboxed` (host, booleans) | The contract leaves roots out of the host on purpose; roots are drawn local only. |
| Programs in `shellRevealsAllow` | need | Not in `src/` | The manifest lane's, #1977. |
| Hide and show entries | need | — | Ruling 34 (files-host). |
| Secret handles, by name only | need | No secret store; `SECRET_HANDLES.md` is an idea | Files-host's (ruling 18), after H16. |
| Whether the page's origin is approved | partial | `site.levels`, `run.env` (local); `blankStart.granted` (host, blank page only) | Local only. |
| Python network open or closed | need | Chosen per cell (`runPython` in `sw-python.ts`); no per-session flag | Ruling 37: closed by default. The gate is the packages lane's (Shane, 2026-11-19). |
| Installed Python packages | have (local) | `python.run-installs` (`sw-pkg-installs.ts`, lost on browser restart) | Local only. |

### Tasks tab

**Status: built (2026-12-02 on a fixture feed; the worker's feed 2026-12-14).** The fifth tab, after access: the
session's background tasks, one row each. The rows are the async lane's `TaskRow` (`ASYNC_CALLS.md`), declared in
`src/contract/contract-debug.ts` and answered by the worker's feed (`TASK_LIST`, `src/sw/sw-task-feed.ts`); this tab adds
no field and reads no other source. The web build's demo and the gallery still answer from a typed fixture feed
(`src/chat/task-fixture.ts`), whose Stop is a stub that records each call.

The tab reads `services().tasks()` (`{ rows, at }`) and keeps the rows whose `owner.session` is this session. A surface
whose services have no `tasks` member is a runtime that does not report tasks: the tab says "This runtime does not
report background tasks." in one line, under "What a missing value draws", and nothing polls. A runtime that reports
none says "No background tasks in this session." While the tab is visible it asks again every 2 s.

The composer's tasks pill opens this tab, and a row opens in place to show the task's output (decided 2026-12-20, not
built): `CHAT_PAGE.md`, "The tasks pill and a task's detail".

| Field | Status | Source | Gap |
| --- | --- | --- | --- |
| One row per task: summary, then its kind and state with the time it took, survives mark, waiting mark, Stop; id, run, step and start in its tip and its detail | partial | `TaskRow` via `services().tasks()`; a fixture on the web build | The feed (async lane, step 5). |

What a row draws, and from which field (the same component draws the `#/tasks` page's rows, `CHAT_PAGE.md`, "Background
tasks"):

- First the summary, as TEXT, never markup or a link: it is model-written. One line, cut by CSS where the row is narrow;
  the whole line is in the row's tip and in its detail, as text (a text node: a string tip is drawn as Markdown).
- Under it one grey line: the kind's word (`sh` → Shell, `python` → Python, `exec` → Script, `fetch` → Fetch), then the
  status in words: "running for 3m 3s", "done in 4.2s", "failed after 1m 1s, exit 2" (the code when `end.code` is a
  number; in red), "cancelled after 1m", and "not confirmed stopped" for `orphaned`, the one wording wherever a stop went
  unconfirmed, with no duration since the task may still run. A queued row says what it waits for instead
  (`CHAT_PAGE.md`). A task the host keeps after the browser closes (5b) is `running` with lifetime `survives`, never
  `orphaned`. The time is to `end.ms` once ended; while running, to now, ticking once a second, never negative.
- The status dot is the transcript's, with no new colours: running pulses, done is green, failed red, cancelled and not
  confirmed amber with their own tips.
- In the row's tip, and in the detail for a phone, which has no hover: the task's id, "run <run>, step <step>" (or "run
  <run>" with no step), when it started, moved onto this client's clock by the feed's `at`, and a note where its
  lifetime needs one: "Started in the background" (`background`), "Keeps running when the browser closes" (`survives`);
  `overran` has none.
  On the tasks page the session's heading opens the session; it never cancels.
- The survives mark, for `lifetime: "survives"`; the waiting mark, "result not read yet", while `waiting`.
- Stop, only while running. Its tip and `aria-description` say what it does, by `stopCost`: "Ends the process."
  (`kills-process`), "May reset Python: the run's Python names are lost." (`may-reset-python`), "Aborts the request."
  (`aborts-request`), "The run stops waiting; the call itself goes on." (`stops-waiting`). Only a `may-reset-python`
  Stop asks first, and its confirm names that cost; every other Stop goes at once. It calls
  `services().cancelTask(session, run, id)`; `{ confirmed: false }` shows the row as not confirmed stopped. No
  optimistic update.

**Its address.** Every tab of the page has one: `#/s/<runtime:hash>/summary` opens the session with its summary page on
the summary tab, and `#/s/<runtime:hash>/summary/<tab>` on that tab (`usage`, `resources`, `files`, `access`, `tasks`); a tab the
hash does not know is the summary tab. `…/summary/access/<policy id>` shows that one policy; a `window-ml:` link does not take the id. As a `window-ml:` link, the same address without `#/` (`LINKS.md`), where an
unknown tab is no link. Switching tabs and closing the page write the address back; on a phone the page is the session's
overlay. In the sidebar the tab exists and has no address. The key is ONE segment (`formatRoute` encodes it, so a key
holding `/` is written `%2F`), so a step's address stands beside the summary's (`s/<runtime:hash>/step/<n>`, `LINKS.md`,
open question 3).

**Not in this tab.** The Python kernel's row and stopping the kernel (the async lane's step 5); the link text
`prompts.ts` gives the model for a task; hub tasks. The task mark on the HUD card and on the chat page's session row
(`TaskMark`, #2082) does not open this tab yet: the row's mark sits inside the row's button, where a link is neither
valid markup nor reachable by keyboard, and the card is another surface, which reaches the chat page only through the
worker; the async lane owns it.

### Resources tab

The session's slice of the resource panel, by mounting the existing components (`VramPanel`, `BoxPanel`,
`src/sidebar/resource/`), no new data, and nothing else. Built (`src/chat/session-resources.tsx`, `ResourcesTab`). The
components take no session prop: they scope through `scopedHash()` (`store.ts`), which now answers `scopeOverride` FIRST
and the open detail view's hash second. `ChatExtras.resourcePanel(runtime, hash?)` takes the session key; `BoxPanel`
(`chat-ext.tsx`) holds the override with `holdScope(hash)` while it is mounted and releases it on unmount, which puts back
the previous holder (nested holders, and a stale release, are safe). The global `laneScoped` toggle still decides whether
the panel is scoped at all. While the tab is open the chat page's own resource pane, if open, is scoped to the same
session too.

What draws where:

| Surface | What the tab draws |
| --- | --- |
| Chat page, extension, local runtime | `BoxPanel`, scoped to the session. |
| Web build, hub runtime, extras absent | One line: "This runtime does not report its machine's memory and GPU." |
| Sidebar's summary dialog | One line pointing at the sidebar's own panel (it is not mounted a second time). |

## Owners and order

Ruled by the coordinator (2026-11-18):

1. This spec (small-fixes).
2. PR B, the access tab's policies row as a self-contained component on the ruled seam, in the gallery. Independent of
   this spec.
3. Gallery entries for the hover card and the summary tab against data that exists, then the shell (frame, header, tab
   strip, phone overlay, the "..." entry) with summary and access mounted (small-fixes).
4. The resources tab (small-fixes).
5. The files tab (calm-chat-motion; `files.stats`, proposed 2026-12-20).
6. Fields marked "need", each by its owning lane (session-store resumed 2026-11-19); until built they draw nothing.

## Ruled questions

1. Where the sidebar opens the page: a per-session "..." menu in the sidebar detail view's header, with the same
   `SessionActions`, built in the shell PR (2026-11-18).
2. How "local" fields reach the page: `SessionHost.sessionDetails(key)`, `null` off the extension host, never the state
   dump; names and states only, an unanswerable field absent; a red-team pass when built (2026-11-18).
