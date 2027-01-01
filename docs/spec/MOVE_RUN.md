# Moving a run to another tab

**Status: shape (a) built in the worker (`move-run.ts`), with its two callers; shape (b) in two slices, both built: the turn's tab cell, then moving a running turn (2026-11-22).** Written 2026-11-12 by the async lane, assigned by the coordinator as the lane
closest to it. Shane confirmed the decisions below in the coordinator's session on 2026-11-12 (a move, not a fork; the
same runtime only; started only by the person). The build is the `[window-ml move-run]` lane's, started after this note
and the page-health change land; the chat page's "move to tab…" entry is the Chat Page lane's afterwards. Revised the
same day on the move-run lane's findings against main b7153df8 (the two shapes of a move, per-run re-keying, the grants
that stay behind, a page-built run, the point tokens, the origin consent), and again on its second read (the arrival
watcher, the start-origin rule, what `settle` already released, the sender check).

## Why

Two cases, both Shane's:

1. **From the HUD or the sidebar.** A person is talking to a run about one page, opens another tab themselves and finds
   a document, a paper or a page they want the model to see.
2. **From the chat page.** The model is on some page; the person opens a new page in another tab and wants the run to
   be on that one instead.

Today the only way is to tell the model "go to this page yourself". That is a round trip the person did not need, the
model has to be given the URL, and a page the person reached by scrolling, searching or filling a form is not the page
that URL opens. The person has already done the navigating: the run should follow them there.

## The decisions

- **A move, not a fork.** The use case is the same as asking the model to open the site, minus the round trip; the run
  keeps its id and its transcript, and leaves the old tab. A fork onto the new page (the original staying where it
  was) was considered and rejected for this: it answers a different question.
- **The same runtime only, at first.** A move re-homes a run between tabs of the browser that hosts it. Moving a run to
  a tab of another runtime (another browser, through the hub) is out of scope until this one exists.
- **Started only by the person**, from one of two surfaces they own:
  - **The HUD on the destination page** (the off-mode card and its composer, `hud-card.tsx`): "bring a session here",
    listing this browser's stopped and finished sessions (shape (a) below): all of them, this tab's site's first
    (Shane, 2026-11-12).
  - **The chat page**: a session's "move to tab…", picking from the runtime's open tabs (`tab-tree.ts`).

  Never by the model (no tool moves a run), and never by a page.

## Two shapes of a move, and which ships first

`hostRun` (`sw-run-host.ts`) binds the run's `tabId` ONCE PER TURN: every page send (`toPage`, `delegateSend`), the
run's inbox (`runInboxes.set`), and the turn's `settle` (`untrackRun`, `releaseDebugger`, `watchBetweenTurns`) close
over it, about a hundred uses. Re-keying a map does not redirect a turn that is running. And `settle`, at the end of
EVERY turn, deletes the run's inbox, lets go of its tasks (`closeTurnTasks`: a detached task runs on, and its result waits
for the next turn, `ASYNC_CALLS.md` rule 4b) and ends the turn's Python state (`endPythonTurn`; the run's own namespace
stays, it lives per run). So:

- **(a) A move BETWEEN TURNS. Ships first.** The run is stopped or finished; its in-memory `bgRuns` entry's tab is re-homed, and
  its next turn is hosted on the new tab from the start. It is cheap, and it covers both headline cases. It covers the
  crash case once the turn has ended: on a crashed tab a page tool fails at once (`PageUnreachable`, "crashed") and the
  run goes on, so the turn ends when the model stops calling page tools or the person stops the run, and the person
  then brings the session to a live tab.
- **(b) A move BETWEEN STEPS of a running turn.** Needs `hostRun`'s tab to become a mutable cell that every send reads
  at the moment it sends, and the inbox re-keyed. Two slices, in this order:
  1. **The tab cell, built.** `hostTurn` registers a setter for the turn (`turnTabCells`, `sw-runs.ts`) that re-points
     the turn's `tabId` binding, which every send in the turn reads as it sends, and moves what held the old tab by
     value: the arrival judge (`watchArrivals`), the CDP attach (`releaseDebugger` on the old tab), python_exec's media
     (`pyMediaFor` reads the tab at each call). A run the WORKER built registered its worker tools once, at its start,
     and a turn finds them there: `retabWorkerRun` (`worker-tools.ts`) points them at the turn's tab at each turn's start
     (a move between turns) and from the cell. `rekeyRunInbox` is the cell's one caller: it moves the inbox and calls the
     cell. Its first flow is a replaced tab (`retabRuns`, below).
  2. **Moving a running turn, built.** `moveRun` on a run with a live turn moves nothing at once: a call of the
     current step may be out on the old page, or waiting at a gate there. It checks the destination, QUEUES the move
     (a later ask replaces it; asking for the tab the run is on cancels it) and answers so ("it moves to this tab when
     its current step ends", `MOVE_QUEUED`). The turn takes it at its next step BOUNDARY, at the start of its next model
     request (`applyLiveMove`, called from `hostTurn`'s `callModel`): every call of the previous step has answered and
     the next has not been asked for. There, for the one run: the destination page is adopted (`adoptOnTab`); then
     the tracking entry and pin, the replay ring, `rekeyRunInbox` (the inbox and the tab cell), the old page's hold
     dropped (`clearArrival`), the start origin and the turn's own page fields and consent (step 4 below, for the
     turn), the tabs it left (`leftTabs`; in a first turn, `firstTurnLeftTabs` until its end), the old page told to end
     the run's registration and its card told it moved (step 5), the page-bound tasks cancelled (rule 4a), and a
     `tab`/`moved` record with `live: true`. The model is told in a SYSTEM message before that request, the between-turns
     note with the new page's context as an arrival gives it. A destination that is no longer an ordinary page, or whose
     page does not take the run's tools, DROPS the move (`tab`/`move-dropped`, with the reason) and the turn goes on
     where it was. A turn that ends before its next boundary (its last step, a stop) makes the move after `settle`,
     as a move between turns (`moveAfterTurn`). Refused while a turn is STARTING, for a run a page script built (its
     page waits on the turn's result) and for a run started not to leave its page (`navigate: false`: nothing
     rebuilds its tools elsewhere). `session.resume` of a run whose turn is running is refused as a `conflict` before
     it adopts anything: a running run is moved, not resumed.

## What a move carries

For shape (a), the turn has already settled, so most of what a turn holds is gone before any move, and the move takes
nothing away from it:

| Carried to the new tab | Already ended by the turn's `settle`, move or not | Stays behind with the old tab |
| --- | --- | --- |
| the transcript and the run's messages (its snapshot) | the run's inbox (`runInboxes`) | whatever the model made in the old page's world: `exec` variables, DOM edits, form input it filled |
| the `@tool:` pointers and values of a worker-held run (`tokensByRun`, memory, as a follow-up keeps them) | the turn's hold on its tasks (`closeTurnTasks`) | the per-TAB grants: `fetchConsent` and `credFetchGrants` are consent for the old tab's page and do NOT follow the run (`@security`) |
| `ml.current` | the turn's Python state (`endPythonTurn`) | a CDP attach (already released at `settle`, `releaseDebugger`) |
| its detached tasks, filed by run and still running (`ASYNC_CALLS.md`, rule 4b; none is page-bound yet, rule 4a) | its tracking entry and the tab's pin (`untrackRun`; the tab is unpinned and `tab`/`released` logged when it was the tab's last run) | |
| the run's Python namespace (it lives per run) | | point and box tokens: see below |

For shape (b) the middle column is live, so a move between steps also carries the inbox and the tracking entry, and
cancels the page-bound tasks (`ASYNC_CALLS.md`, rule 4a; none exists yet, so the cancel is the scaffolding's).

**Point and box tokens.** A page-world `@pt`/`@box` token lives in that page's `pointRegistry` (`util.ts`); on another
tab it does not exist and fails as "Unknown point token … may be stale" (`builtin-tools.ts`). A worker-held shot is
stamped with its `documentId` (`worker-tools.ts`, `imageDocument`; `python-tool.ts`'s `mintVia` pins it). Either way a
token from the old page fails on the new one and never resolves against it.

**A page-built run.** Its `@tool:` values sit under `pageValueSession(tabId)` (`"page:<tabId>"`, `sw-runs.ts`), keyed by
the tab. A move first hands such a run to the worker (`makeWorkerRun`, as `nav-handover.ts` does at a navigation onto a
site that may not use window.ml), then moves it as a worker-held run. Its custom function tools do not survive, as on a
cross-page navigation: only the BUILTIN toolset is rebuilt (`_rebuildToolset`).

## How it would work (shape (a))

The re-keying is PER RUN, between two LIVE tabs. `chrome.tabs.onReplaced` is not a template for it: it is per TAB
(`retabRuns` in `sw-runs.ts` moves every run under the tab, with the replay ring, `readoptPageInfo` and `tabPageUrl`;
`background.ts` moves `fetchConsent`, `credFetchGrants` and `debugBuffer`; `moveTabKey` in `tab-replaced.ts` OVERWRITES
the destination's entry), and it also calls `sessionServer.pageGone` and `navBarrier.forget`, which are wrong for an old
tab that stays open. A move needs its own per-run function, `moveRun` (`move-run.ts`). It has two callers, and both run the same checks and
write the same record: the HUD's `MOVE_RUN`, and `session.resume` (`session-commands.ts` → `adoptSession` in
`sw-sessions.ts`) when this worker holds the run on ANOTHER tab, which before this hosted it on the new tab with none of
the bookkeeping below. A resume of a held run on the tab it is already on stays a resume, not a move:

1. **Re-home one run.** Between turns a move changes exactly these, and nothing else filed under the old tab moves or
   is overwritten under the new one:
   - the `tabId` of its in-memory `bgRuns` entry (`sw-runs.ts`): `settle`'s `deleteRun` already dropped the durable
     copy (`ml_bgrun_<runId>`), so between turns that entry is the only one, and rewriting what `persistRun` wrote
     changes nothing;
   - the run's replay ring (`runReplayBuffer`), which is kept between turns only while the tab still holds a
     background run (`tabHasBgRun`);
   - the between-turn ARRIVAL WATCHER: `settle` arms `watchBetweenTurns(tabId, runId)` (`nav-arrival.ts`) on the old
     tab, whose commits would otherwise go on holding or clearing the run, and the next turn's start judges
     `holdStands(tabId, runId)` against that tab's URL. The move re-arms the watcher on the new tab and DROPS any hold
     the old tab's page set;
   - a page-built run's `@tool:` values, through `makeWorkerRun` (above).

   There is no tracking entry to move: `untrackRun` removed the run at `settle`. The per-tab grants stay where they are.
2. **The model is told** in the next turn's messages, since a settled run has no inbox: a SYSTEM message, once, before
   the turn's first step, as the archive's notice is (`takeArchiveNotice`), so it never reads as the person's words:
   `[the person moved this run from the tab at <old url> to the tab at <url>; the previous page's state is not
   carried]`. Without it the model acts on a page it thinks it is still on. Each tab is named by its URL only, never its
   title: a title is the page's own words, and inside a note in the worker's words a page could write text the model
   reads as ours, or close the bracket and open its own (a defect until 2026-12-01). The URL is the browser's, its `[`,
   `]`, `(` and `)` percent-encoded so it ends neither the note nor a `(…)` the note puts it in, cut to 300 characters
   with the cut said ("…(N more characters)", never inside an escape; `noteUrl`, `no-tab.ts`), since a query string is
   the page's words too. "Never its title" is about the note: after a move the destination's title still reaches the
   model in the turn's page context, as `Title: …` cut to 80 characters (`workerPageContext`, `site-instructions.ts`),
   on its own line labelled as the page's, as on any turn on a tab. A stated limit, not a repair (Shane, 2026-12-01): a note's URL is the
   browser's, whole up to the cap, so a code in a query or a token in a fragment reaches the model
   (`tests/redteam-signin-chain.test.mjs`, the two STATED LIMIT rows). The same holds for every note that names a tab: a navigate's from no
   tab and the no-tab resume line (TABLESS_RUN.md). The person's surfaces carry no title either: the leave note on the old tab
   names no site, and the resume divider carries URLs only and is never sent to the model.
3. **The destination need not be approved for `window.ml`.** A run the person starts works on any page; the
   worker-hosted path the hand-over already uses (`nav-handover.ts`) covers a site that may not use it, with the
   isolated-world routing `exec` already has (`exec-routing.ts`).
4. **The person choosing the tab is the consent the cross-domain gate asks for** (docs/dev/agent-tools.md, "Variant B").
   `consentedOrigins` is turn-local, seeded from `runOrigins(runId)` and the run's stored `pageOrigin`; the move
   calls `grantRunOrigin(runId, <destination origin>)` (`worker-tools.ts`), which outlives the turn, and REWRITES the
   stored `pageOrigin`, with the stored `pageUrl` and `pageTitle` (`run-assembly.ts`), to the destination. That also
   moves the START-ORIGIN read rule (`startLeftWhy`/`startOriginRead`, `sw-run-host.ts`): after the move the
   destination is the origin whose uncredentialed reads ask once the tab leaves it, and the old origin stops counting
   as the start. An origin the run was granted by an earlier consent stays granted, as it does today. A run that did not opt in with `crossOrigin` is
   moved anyway: the gate exists to stop a PAGE sending the run elsewhere, not the person. (`@security`)
5. **The old tab is left as it is.** Its page is not reloaded or closed. The move does not re-pin it and sends no
   `pageGone` for it; its pin was already released at `settle` if this was its last run. The next turn's `trackRun`
   pins the new tab. Its card and panel still show the session, so they are told once that it moved (an `agent-note`
   naming no site, sent to that tab's surfaces only, never its replay ring, which its page can read back), and a
   follow-up typed there is refused with that sentence (`RunMoved`, `page-route.ts`) instead of "the page that started
   this conversation is no longer open", said on that tab and never into the run's own history. The bgRuns entry keeps
   the tabs it left (`leftTabs`); a run brought back to one is that tab's again. Every rewrite of the entry keeps
   them (`keptOnRebuild`: the turn's snapshot, the durable checkpoint, a resume onto the run's own tab). A saved
   session's history does not carry them: once the worker no longer holds the run, a message from a tab it left is
   refused as before ("no longer open").
6. **The run log records the move** (a `tab` record naming both tab ids and the run), so the person sees where the run
   went and when.

## A message on its way, and a move

A person's message to a settled run waits on reads (its files, the session's record) before its turn is hosted. For
that time the send HOLDS the run (`holdForSend`, `sw-runs.ts`), so a message is read by the model once or is refused,
and is never sent to a tab the run has left.

- A move or detach asked while the run is held is refused, as during a starting turn. One queued earlier, by a turn that
  ended, waits: the turn the message starts makes it at its first step boundary, before its first model call, or the end
  of the last hold makes it (`makeWaiting`). It meets the checks of a move when it is made, not only when it was asked.
- A newer move or detach, once accepted, replaces every older one that waits or is still being made: the older one is not
  made, and nothing is said of it. An older one made before that stays made, and the newer one moves the run on from
  there. Asking for the tab the run is on keeps it there. A move is never left half made: the run is wholly on one tab or
  wholly on the other (the rows "a newer move to a third tab, asked …, is the one made" in
  `tests/send-during-move.test.mjs`).
- A queued move put back in the queue keeps every field.
- It waits at most 60 s from the first time it was held back; later messages do not extend that. Then it is dropped,
  recorded (`tab/move-dropped`, reason `held`) and said on the run's tab. A move the run's own navigate queued has no
  such limit, since the model was told of it. The clock does not stop while a
  turn runs, but reaching 60 s then drops nothing: the turn makes the move itself, so a long turn cannot lose it. A turn
  that ends with the move still queued makes it then; held back again, it waits a new 60 s.
- The send asks again where the run is before it starts and before it hosts (`stillHere`, `sw-run-start.ts`). A tab the
  browser replaced under a new id is followed; any other change refuses the message with its reason.
- The hold and the queue are worker memory. The call that took the hold ends with the worker, so no run comes back held.
- A Stop takes back the messages on their way. "Stop all" takes back every message whose turn has not started yet, and a
  Stop on one session takes back that session's. Each is answered as a refused send: "Your message was not sent: you
  stopped all runs." or "Your message was not sent: you stopped this session." The typed text stays in the composer, the
  message is in no model request and no export as sent, and the run stays as the Stop left it. A message sent after the
  Stop is delivered as usual. Continue counts as a message here: "The run was not continued: you stopped …". A move
  queued behind such a message is still made. A page's cancel of its own run takes back no message.

What the person reads, and when:

| Text | Case |
| --- | --- |
| This session changed tabs while your message was being sent, so the message was not sent. Send it again. | the chat page: the run went to another tab, or to none, while the message was on its way |
| This session changed tabs before it could go on. Press Continue again. | the chat page's Continue, for the same reason |
| This session was moved to another tab, so this message was not sent. Continue it there, or bring it back here with "Bring a session here". | the HUD on the tab the run left for another one |
| This session left this tab and has no tab now, so this message was not sent. Continue it on the chat page, or bring it back here with "Bring a session here". | the HUD on the tab the run left for none |
| Your message was not sent: `<reason>` | the line in the step list of the tab the message was typed on, with the refusal's sentence as the reason |
| This session was not moved: messages were still being sent to it. Move it again. | the line on the run's tab when a held-back move reached its 60 s |
| That session is starting: wait for its turn to begin or end, then move it. | a move or detach asked while a message is on its way and no older one waits |

## `onReplaced` during a live turn (the tab cell's first flow)

A `chrome.tabs.onReplaced` while a turn runs left the turn sending to the removed tab id, since `hostRun` closed over
it, so its next page call was refused rather than sent to the restored tab. `retabRuns` now moves each live turn on
the tab through `rekeyRunInbox`: the inbox, so the person's answer to a gate (SET_APPROVAL) and their steer
(INJECT_MESSAGE) from the restored tab reach the run (`background.ts` checks both against it), and the turn's tab cell,
so its next page call, its events and its settle go to the restored tab. `tests/move-run.test.mjs` pins all of it.

## A crash ends the turn

Decided (Shane, 2026-12-19) on the crash pilot ([`crash-arms.ipynb`](../../notebooks/move-run/crash-arms/crash-arms.ipynb)):
with one more sentence in the crash error telling the model to stop and tell the person (arm B), gemma4:31b still
clearly failed act-form, as it did with today's error (arm A), so no wording of the error is relied on. The worker ends
the turn at the first crash error and offers the person the move. This holds for a run whose loop the worker hosts; a
loop the page hosts ends with its page, and is unchanged.

- **The first crash error** is the first `PageUnreachable` of state `crashed` (`page-reachable.ts`) a turn's page call
  meets, from whichever of its three places raises it: the refusal before a send (`refuseIfCrashed`), a send whose
  channel went with a tab that reads unloaded (`delegateSend`), and the watch over a call in flight
  (`watchWhileWaiting`). The turn ends however the tool surfaces that error, a tool that catches it and answers with
  its own failure included (the worker's vision host answers `fail(e.message)`, `worker-vision-host.ts`); the build
  plan lists every catch site. A crash of the Python or JavaScript sandbox is not one: no page is lost, and it keeps
  its own handling.
- **What the model is told.** The call that met the crash is answered with the crash error as today
  (`reachabilityNote`), and that is the last thing the turn adds to the model's history: the loop asks the model for no
  further step. The next turn adds nothing about the crash. If the person moved the run, the move's note (step 2 above)
  is the only new line; if they reloaded the tab, the page context of that turn is the reloaded page's.
- **A call already in flight.** Calls of the same step that were already sent settle as they would have: a page call on
  the crashed tab meets the crash error itself, at once, and a call that never reaches the page (a fetch, a Python
  cell) runs to its end and its answer is kept. A call of that step not yet sent is not sent; it is answered with one
  fixed sentence saying the turn ended because the page crashed. The build PR names the row that pins that sentence.
- **What the person sees.** The turn ends with the crash said and two actions: reload the tab, and move the run to
  another tab (the move above, from the same picker). Reloading does not start a turn; the run waits for the person's
  next message, on the reloaded tab or wherever they moved it. The crashed tab shows the browser's own crash page, and
  its in-page sidebar goes with it and draws nothing: it is a content-script shell in that tab's document
  (`src/sidebar/shell.ts`, lines 1-3). Decided (coordinator, 2026-12-19), where the offer is drawn:
  - **the chat page**, always;
  - **the DevTools panel or the side panel**, when one already shows the session. The DevTools panel is an extension
    page fed by the worker on a port keyed on the inspected tab (`src/sidebar/panel.ts`, lines 1-3); whether it stays
    attached to a crashed tab is not measured, and the build plan measures it before code. The side panel
    (`src/sidebar/sidepanel.ts`) is an extension document outside the page, enabled today only for a tab whose page may
    not show our card (SITE_PRESENCE.md, step 4). Measured (#2495): the panel stays attached to a crashed tab; the
    line is drawn only when the crash names the surface's own tab;
  - **after a reload, the tab's in-page card**: it shows the ended turn, with the crash said and the move still
    offered;
  - **the phone and any other remote device**: the crash is said, with the move action, since the move is a command
    a remote device already reaches (`session.resume` in scope `drive`, `session-host.ts` line 815; with a tab target
    it reaches `adoptSession`, `session-commands.ts` lines 667-671, which moves a held run through `moveRun`,
    `sw-sessions.ts` line 518). The reload action is not drawn there: no command reloads a tab from a remote device,
    and bringing one there is a separate plan, with a red-team pass;
  - **no notification.**
- **A next turn on a tab still crashed.** If the person sends a message without reloading or moving, the turn's first
  page call meets the crash error, and the turn ends again the same way, with the same offer.
- **A run with no tab** has no page to crash and is unchanged. A detached task of a run whose page crashed is the
  build plan's to state before code.

## Security

- **A page can never start a move.** Not a page that wants a run's context pulled onto itself, and not one that wants a
  run pushed off it. The move is a message only the person's own surfaces (the HUD, the chat page) send, decided in the
  worker from the sender, never from anything a page says. The HUD runs `sidebar-app` in an EXTENSION iframe
  (`services-ext.ts`), so the worker proves the sender by `isExtensionSender` (an extension-origin `sender.url`,
  `sw-site-access.ts`), as `SET_START_APPROVAL` does;
  and the move's message type is never listed in `HANDLE_MAP` (`page-relay.ts`), so no page's message is relayed to it.
  Those two are what make this hold. The red-team row is e3's: a page's message that names a run and a tab moves
  nothing and is answered with nothing. It lands in the feature PR as e3's own commit on the move-run branch,
  touching only e3's file, before that PR merges (AGENTS.md: the change lands with its red-team tests passing).
- **Only the person's own surfaces reload a crashed tab.** `RELOAD_CRASHED { session }` reloads only the tab the
  session row's `crashed` field names (`sw-crash-reload.ts`). That field is the worker's own record, written at the
  settle of the turn the crash ended; a tab named in the message is ignored. The worker serves the message only when
  `sender.id` is this extension's and the exact pathname of `sender.url` is either `/chat.html`, as the top document
  (frame 0) of one of our own tabs, or `/sidebar.html` with no tab, which is where the DevTools panel and the side
  panel frame it. Every other sender is refused, the in-page overlay's `sidebar.html` included. The type is not listed
  in `HANDLE_MAP` and is not a hub command. The overlay cannot reload, and needs no way to: it is a shell in the
  crashed tab's own document, so it is gone before the offer exists.
- **A session goes only to the site its person asked for it on.** The worker reads that origin from the message's sender as
  it arrives (for a resume onto a tab picked elsewhere, from the tab as it is picked; for a resume that opens its own
  tab, from the address it opens, whose https form on the same host and default ports counts as that site). A move whose
  tab is on another origin when it is made, or once its page has taken the run's tools, writes nothing of the run: no grant, no stored
  page, no tab. It is logged (`move-dropped`, reason `other-site`), a page that took the tools is told to let them go,
  and the person is told. One compare (`onAskedSite`, `adopt-run.ts`) serves a settled run, a queued move and a saved session.
- **The toolbar popup is the second source of a destination** (`popup-bring.ts`). It sits in no tab, so the worker picks
  one: the active tab of the last focused window of type `normal`, read when the list is asked for and again when the
  move is. The sender is the popup only when `sender.id` is this extension's, it has no tab, and the exact pathname of
  its address is `/popup.html`. Every other sender is refused this route: a popup.html opened in a tab, and the chat
  page, the side panel and the DevTools panel, included. The list carries a token and is held in worker memory with its
  tab and that tab's site. The next `MOVE_RUN` brings the token back, and it is refused ("The tab changed, so no
  session was brought here. Choose again.") when the token is not the last list's, was used by a move that was made or queued, or
  the tab picked now is another or shows another site. That site goes with the move, as the HUD's does. A tab named in
  the message is not read. A covered tab and a page that is not http or https get no list and no token.
  A list refused for either reason ends the one before it, token included. A worker that restarted holds no list, so the
  move is refused and the person chooses again.
  A popup.html inside another of the extension's pages could not be told apart, since the browser gives a frame's id only
  for a sender in a tab; no page of the extension frames it, and no site can, since it is not web-accessible. A private
  window counts as any other: the browser hands the worker one only where the person allowed the extension there.
- **Three moves the person may make.** Onto a tab the browser discarded: the worker rebuilds the tab, and the session is
  placed only if it then shows the site the person asked for. A session the person started, onto a site they denied: a
  denial says what that site's page may do, and a run the person starts works on any page. A session a page built, moved by
  the person onto a site they denied: the denial stands, and that site's page can still start nothing and use nothing of
  `window.ml`.
- **A session's tools go to one document.** A move or a resume reads the tab's document and its site together, as the
  tab is picked (a move queued behind a running step, as it is made), and every message and script of the placement, the
  card's replay included, names that document (`adoptOnTab`, `placedDocument`). A document that was not the one read gets
  no message and no script: a tab that loads another page before the session is placed, one of the same
  site included, is not given it. A discarded tab the worker rebuilds is read again, and held to the same site. Until the
  placement is done, a document that loads in the tab is told nothing of the session (`markArriving`). A Stop pressed
  during it ends the turn, and nothing more is sent to the tab.
- **Limit: the tab a run's own `navigate` opened from no tab is not held to one document**, since a site that redirects
  itself after it loads would drop every such move; the arrival judge decides each page it lands on
  (`docs/spec/TABLESS_RUN.md`), and nothing of the run is sent to a page it holds.
- **A placement gives the page's code the worker's form of the run**, whoever built it: no model name, no vision fact, and
  no tool name but the extension's own, read from the tool registry (`pageRebuild`). A tool the old page's site declared
  stays behind; a call to it is answered as a tool the page does not have. The card's own events, which the page's code
  cannot read, still name the model for the person.
- **The per-tab grants stay behind** (step 1), and the old origin is not carried as the run's start (step 4).
- **Moving a run to a page discloses the run to nothing.** The destination page learns no more than it does when a run
  the person started there runs on it: the presence rules (`docs/dev/site-access.md`, "Presence") hold unchanged.
- **The model's text never names the old tab's URL to the new page.** The note to the model is model-facing only.

## Open

- ~~Whether a crash ends the turn, or offers a move~~ **Decided** (2026-12-19): both, the turn ends and the move is
  offered ([A crash ends the turn](#a-crash-ends-the-turn)); built (#2501 the turn's end, #2534 the offer).
- A move between runtimes (another browser through the hub), after this exists.
- ~~A move from NO tab~~ **Built** (2026-11-25; [`TABLESS_RUN.md`](TABLESS_RUN.md), §As built, part 3): from the sentinel
  `NO_TAB` a move, between turns or between steps, skips the source tab's three steps (the leave note to its card and
  DevTools, the old page's `finish`, a `leftTabs` entry) and takes the run's own replay ring (`noTabReplay`). A first
  turn's live move is queued as any other (`bringHere` no longer sends it to `session.resume`).
