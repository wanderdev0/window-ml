# Spec: privacy mode, a switch that keeps every run off the person's pages

**Status: confirmed (2026-12-03); the state and gates 1 to 9 built, no control or badge yet.** Asked for by Shane on
2026-12-03. The three rulings, the opener rule and what a covered page reads (gate 9) were confirmed by Shane in the
coordinator's session on 2026-12-03. The restart rule ("Lifetime") was measured and confirmed by Shane on 2026-12-03.
Written from an inventory of every path a run takes to a tab, read at main 8726ded0c and re-checked by name at
a6005a17.

## The problem

A run can now be woken with nobody at the screen: an event, a detached call's answer, a message from the hub or the
chat page ([`ASYNC_CALLS.md`](ASYNC_CALLS.md)). Its next step may read or act on any tab it is placed on. Someone who
opens their bank, a medical record or a private conversation has no way to say "not now" short of stopping every run.

## The switch

Three positions, set by the person:

- **Off.**
- **This tab.** No run sees or acts on the tab it was set on.
- **All tabs.** No run sees or acts on any tab, and no run uses the person's browser session: no rendered fetch (it
  opens a tab), no credentialed fetch, no Sheets read with the person's cookies. A fetch without credentials, sandboxed
  Python and `ml.sh` still run.

It is enforced in the WORKER, at the choke points below, never in the agent loop: a page-hosted loop is the page's
own code, and a worker-driven loop is woken by things the person does not see.

## Rulings (Shane, 2026-12-03, confirmed)

1. A covered call is **refused at once**. The model reads one fixed text ("The fixed text") with no URL, title or tab
   id. The run goes on with what needs no page, or ends. The call does not wait for the switch, and the run is not
   paused.
2. "All tabs" also covers **the person's session**, as above.
3. The switch lasts **until it is turned off**: across the worker's eviction and across a browser restart (it fails
   closed). "This tab" follows the TAB through its navigations, and ends when the tab closes.

## State

- One `chrome.storage.local` key, `privacyMode: { all: boolean, tabs: number[], urls: { [tabId]: hash }, pending:
  hash[] }`, declared with `defineState`, with its salt in `privacyModeSalt` and the browser-session marker in
  `chrome.storage.session` (`privacyModeSession`). No key means off. The hashes and `pending` are the restart rule
  below.
- The gate reads a copy kept current by `storage.onChanged`. On a cold worker it waits for the first read before it
  answers any gated call. A gate that answers "open" while the copy loads is the bug this switch exists to prevent.
- It has two more forms, both closed by one queue. The worker's own writes (a closed tab, a swapped id, a tab opened
  from a covered tab, a URL change, a restored tab matched by URL) are queued in the tab event's listener, before
  anything is awaited, and every gate waits for the queue before it reads the copy: a gate asked after the event that
  covers a tab answers covered, never "open" for as long as the write takes. And a queued write on a cold worker runs
  the restart match first, so an event that arrives before any gate cannot fill the copy from storage and skip the
  match. A listener queues nothing when the copy is loaded and covers no tab and matches no URL, so with the switch
  off a tab event reads no storage.
- Turning the gates on changes no ordering on a run's path while the switch is off or the tab is not covered. A gate
  waits on the queue only while a write is in it; with none, it settles in the turns of the read alone, the same turns
  as before the queue existed. A run's start and end are ordered in microtasks (the send that arrives as a turn ends
  answers "busy", `run-start.test.mjs`), and a gate that waited on an empty queue moved that send past the turn's end,
  where it started a new turn instead. Row: `privacy-mode.test.mjs`, "with no write queued a gate settles in the turns
  of the read alone". The ordering rests on that turn count. With a write IN the queue as a turn ends (the person
  covers another tab just then) the order holds too: the person's message (`USER_RUN_ACTION`, not page-started) meets
  no gate before its busy check, and the gates that wait for the write are on the run's side, which keeps the turn open
  longer, never shorter. Row: `privacy-run-order.test.mjs`, the write held in the queue across the message.
- A bad value fails closed. A `privacyMode` that is present but not the switch's shape (`parsePrivacy`, sw-privacy.ts)
  reads as "all tabs", and the worker never rewrites it: it stays so until the person sets the switch. A read of
  storage that fails reads as covered, for every tab, until a read succeeds. A path that cannot wait (a stream's chunk)
  reads the copy, and before the first read it answers covered.
- `tabs.onRemoved` drops a closed tab's id.
- `tabs.onReplaced` moves an entry from `removedTabId` to `addedTabId`. Chrome swaps a tab's id when it puts in a
  prerendered page or one restored from a discard; without this the cover would end at that swap, though the tab is
  the same tab to the person.
- Only the worker writes it. An extension surface (`sender.tab` null, our own origin) sends the person's choice to the
  worker, and the worker makes each change whole, one after another. No page-started type reads or writes it.

### Lifetime

- **A browser restart.** Tab ids do not survive one (measured in 14 restarts, clean and crash: no id after a restart
  equalled one from before; each browser session's ids start from a new base, not from the last one), so a "this tab"
  entry would cover nothing afterwards, and dropping it would uncover the page it was set for when session restore
  reopens it under a new id. Turning every entry into "all tabs" was considered and rejected by Shane (2026-12-03): it
  covers far more than the person chose. The rule, measured and confirmed by Shane (2026-12-03), matches the restored
  tab by its URL:
  1. Each "this tab" entry keeps a salted SHA-256 hash of the tab's LAST COMMITTED URL, refreshed on every URL change
     of that tab (`tabs.onUpdated` with `url`), not only when the cover is set: session restore brings a tab back at
     the URL it last committed, not the one it was opened on (measured: a tab opened on a redirecting page came back
     at the redirect's target). The salt is its own `chrome.storage.local` key; the URL is never stored in the clear.
  2. A NEW BROWSER SESSION is told by a marker in `chrome.storage.session`, which lives in memory and is empty after a
     restart. With no marker the worker runs the restart match; with one that says the match is stored, it is a worker
     eviction or a second start in the same browser session and nothing is matched. A read of the marker that fails
     counts as a new browser session (the coordinator, 2026-12-05): skipping the match would leave a restored tab
     uncovered. A match after a failed read also keeps the entries already pending, so a session that was not new loses nothing (every entry whose id is open
     is kept, point 5); at worst a pending entry lasts one browser session longer.
  3. The match: ONE `tabs.query` at worker start, then `tabs.onCreated` (`pendingUrl`, else `url`) and
     `tabs.onUpdated` (`url`). Every tab whose URL hashes to an entry's is covered under its id, and the entry is
     bound to it as before. Two tabs with the same URL are both covered. Measured: at a startup restore every restored
     tab is already listed at worker start with `tab.url` holding the restored URL, background tabs still `unloaded`,
     so the match comes before the page runs; a tab brought back later by `chrome.sessions.restore` arrives at
     `tabs.onCreated` with the URL in `url` and in `pendingUrl` when it loads at once.
  4. An entry with no match at the query stays PENDING for the rest of that browser session, so a late restore (the
     crash bubble, "restore window", History) is still caught. At the next new browser session a pending entry from
     the one before is dropped: a pending entry lasts one browser session.
  5. An entry whose tab id is still open at that query is kept on its id, not made pending: an extension reload or
     update also empties `chrome.storage.session` while every tab keeps its id. An entry kept on its id takes no part
     in the match of point 3, so a reload covers exactly what was covered before it: another tab on the same URL that
     was not covered stays uncovered. A kept tab that shows no address yet stays covered, and so does a tab listed in
     this browser session that the query does not name. It rests on tab ids not recurring across a restart: each
     browser session's ids start from a new base (measured above; 14 restarts with none recurring would by count alone
     only bound the rate near 20 % a restart). If one did recur, this is the rule's one fail-open case: the entry would stay on that id and cover whatever tab now
     holds it, and the restored page it was set for would be uncovered. Re-matching an entry whose id is open but
     whose URL hash differs was not taken: the cover follows its tab through navigations, and one made while the
     worker was down (during the reload) leaves the stored hash stale, so a differing hash does not mean a different
     tab, and re-matching would move the cover off the tab the person chose.
  6. The cold-start gate waits for this query and match as it waits for the first read. A change of the switch that
     arrives before they have ended does not stand in for them, also when it is what woke the worker: the match is made
     from the changed value, and is stored only over the value it was made from. A match that the switch keeps changing
     under is given up after a few tries; until the next one, every tab reads as covered. A browser session counts as
     matched only once its match is stored: a worker that starts before that makes the match again, and keeps the
     entries already pending.
  7. A LOST SALT (`privacyModeSalt` absent, shorter than 32 characters, not a string, or its read failing) while the
     switch holds a hash, bound or pending, covers every tab until the switch is reset, as a value that cannot be read
     does; nothing is rewritten. A new salt would match none of the hashes made with the lost one, so a salt is made
     only while no hash is held (the first cover). The session does not count as matched then, so a worker after
     an eviction matches again and stays closed rather than trusting last session's tab ids. Mid-session, a navigation
     or a new cover makes no salt over held hashes: the tab-id cover holds, and pending entries stop matching for that
     session. Turning the switch off writes a value with no hash, and the next cover makes a fresh salt; until the
     control ships (build order, step 3) the person has no way to do that.

  The two costs, accepted by Shane (2026-12-03): every tab on the covered URL is covered, since two restored tabs on
  one URL cannot be told apart (no API ties a restored tab to its old one: `tab.sessionId` is absent on live tabs,
  `chrome.sessions` gives closed entries with a URL and a title only, and Chrome has no `setTabValue`); and while an
  entry is pending, a tab the person opens on that URL themselves is covered as if it had been restored, because
  `tabs.onCreated` does not say which it is. A page-readable marker (`sessionStorage`, which a clean restore keeps)
  was ruled out: the page can read and delete it, it is per origin, and it was lost on `chrome.sessions.restore`.

  Not measured: when `runtime.onStartup` fires against the restored tabs for an INSTALLED extension (the probe loads
  it unpacked, which is a fresh install at every launch, so only the worker's first line was timed, about 0.5 s
  after the first restored page loaded); the crash bubble itself (native UI; after a SIGKILL nothing was restored
  without it, in Chrome for Testing 151); the `restore_on_startup` setting. The match does not lean on the first:
  the query at worker start plus the two tab events catch a restored tab whenever it appears.
- **A tab opened from a covered tab** (`openerTabId`): it inherits the cover. A link opened from the bank's page is the
  bank's page.

## The choke points

Every path a run takes to a tab's content or identity ends in one of nine places. Gates 1 to 5 cut a run off from the
tab; 6 to 8 close what is left (its URL and title, where a run is placed, the person's session); 9 is the router.

| Gate | Where | What it covers |
| --- | --- | --- |
| 1 | `delegateSend` (`src/sw/delegate-send.ts`) | The one `RUN_TOOL_IN_PAGE` send: every page tool through `sendTool`, `worker-page-read` (python_exec's page tables, a session render's live HTML), `worker-vision-host` (geometry), `adoptOnTab`. In `sendTool` a covered tab takes the shape of the existing no-tab branch and answers with the fixed text. `look` is refused in every form while the run is covered, with a tab or without, an image pointer and an attached document's pages included, and asked again after the reader's call (`whileUncovered`). |
| 2 | `ensureDebuggerAttached` (`src/sw/sw-cdp.ts`) | Every CDP click, type, eval, screenshot and shadow resolve, and the CDP isolated world. Turning the switch on detaches the debugger from covered tabs. |
| 3 | `captureOwnTab` (`src/sw/sw-capture.ts`), and `CAPTURE_TAB` in `background.ts` | Pixels without the debugger. `CAPTURE_TAB` with no sender tab calls `chrome.tabs.captureVisibleTab`, which shoots whatever the window shows: it is gated too (`captureShowingTab`, the tab in front, checked before and after the shot). The check is the first line of each, before the tab's `active` is read: a refusal after it would say whether the covered tab is in front. `captureRunTab` and `workerShot` (`worker-vision.ts`) check first as well, so a refusal is never folded into "the debugger failed and the tab is not showing", and the shell of a covered tab is not sent `SHOT_RECTS` (a send of its own, outside gate 1). |
| 4 | `runIsolatedExec` (`src/sw/sw-isolated-exec.ts`) | The userScripts world, and the CDP world. An exec already running when its tab is covered: see "In flight". |
| 5 | `injectRunTools`, `injectForRun`, `injectPageScripts` (`src/sw/sw-presence.ts`), `restoreContentScripts` (`src/sw/sw-page-restore.ts`) | Putting a run's scripts into a tab. Nothing is read here, but it is how a run reaches a page it has not reached yet. `PAGE_PORT_ARM` is sent inside `injectPageScripts`, after the check; `showInOpenTabs`' `PRESENCE_*` sends are about the page's own `window.ml` (the router refuses a covered page's every call, gate 9), and its injection goes through `injectPageScripts`. |
| 6 | `currentEnv` (`src/sw/sw-current-env.ts`), `workerPageContext` (`src/agent/site-instructions.ts`), `execRoute` and the `tabPageUrl` reads that reach a prompt or a result | A covered tab's URL and title, where the MODEL would read them: it reads as no page (`shownUrl`, `src/sw/run-covered.ts`). That covers the turn's page context, `ml.current.env`, the URL a relative `fetch_url` resolves against (`tabUrlNow`, so neither the resolved URL in a result nor a free same-origin fetch of the covered page), the `ml` of a worker survey and of the worker's tools (`workerReadonlyMl`, `workerMl`, `buildWorkerTools`), and the arrival judge (`nav-arrival.ts`, whose text names the page). The "user focus" line (`sw-focus.ts`): with a covered tab in front, the browser's focus reads as unknown, so there is no line, as when the browser will not say, the person is on the run's own tab, or the setting is off; a covered tab cannot be told from no information. `execRoute` reads the URL to route an exec only, and a covered tab's exec is refused by gates 1, 2 and 4. A wake payload carries nothing of a tab's URL or title, and no tool, prompt or result hands a model a list of tabs (both read, below). The person's own tab picker (`listTabsForPicker`) keeps them. A session resumed with no tab is told the page it last ran on (`resumeDetached`, sw-sessions.ts, the no-tab note): there is no live tab for `shownUrl` to key on, so the URL is judged by its hash (`urlCovered`: "all tabs", or the hash bound or pending; it fails closed), and a covered one reads as no page (the note's no-URL form). The tab a run LEFT (a detach, a move) is named in its note through that tab's `shownUrl` (move-run.ts). A run with NO live tab (detached, restarted, its tab closed) reads its stored URL through `pageUrlShown` (page-url-shown.ts): with privacy off, the URL as stored; otherwise `runCoveredNow` (run-covered.ts), by the answers `storedUrlCheck` (sw-privacy.ts) filled by each URL's hash, awaited before each model request and at a move from no tab, and none until it is filled. No answer is kept while a covered tab has no hash yet (that tab may be on the URL), nor from a fill that began before a change of the switch. Its answers are memory only, keyed by the exact URL, at most 64, and cleared at every change of the switch, at a covered tab's navigation, and when a listed tab that was not open is seen open. That covers the worker tools' `tabUrl` (`buildWorkerTools`, sw-run-start.ts), so a detached run's relative `fetch_url` is refused as having no page, nothing is requested, and no policy judges it against the covered page (`tabUrlNow`, sw-run-host.ts). Not changed, with Shane: a move's replay carries the run's start event (`pageUrl`, `pageTitle`) to the destination tab's card, the person's own surface; and a covered tab that closes ends "this tab" with it (`privacyTabClosed` drops its id and its hash), so nothing covers its URL afterwards. Rows: `privacy-mode.test.mjs`, the `urlCovered:`, `urlCoveredNow` and `storedUrlCheck` rows; `privacy-run-now.test.mjs`; `no-tab-run.test.mjs`, "privacy: a session resumed with no tab whose last page privacy mode covers…" and the section "privacy mode: the page a run left, or has with no tab, reads as none when covered". |
| 7 | `startUserRun` (`src/sw/sw-run-start.ts`), moving a run (`moveRun`, `bringHere`), `navigateFromNoTab` (`src/sw/no-tab-nav.ts`) | No run is placed on a covered tab. A run the person starts on one is refused with a visible "Privacy mode is on for this tab". In "all tabs" no run opens a tab. |
| 8 | `fetchUrlFor` (`src/sw/sw-fetch-url.ts`), `fetchSheetCsv` (`src/sw/sw-fetch.ts`), the Sheets title read in `background.ts` | "All tabs" only. A `rendered` or `credentials` fetch answers the fixed text as its error, and nothing is fetched; a plain fetch still runs. A Sheets read (`fetchSheetCsv`) fails with the fixed text. The Sheets title read (`FETCH_SHEET_TITLE`, extension pages only, for the approval card) makes no request and answers null, so the card names the sheet "Google Sheet", as it does when the title cannot be read. |
| 9 | The router (`HANDLE_MAP`, `src/page-relay.ts`; `pageRefusal`, sw-site-access.ts) | Every page-started type from a covered tab is refused by `sender.tab.id`. The page gets the refusal an unapproved origin gets, byte for byte, never the fixed text, which is written for a model and would tell the page the switch is on. A page-hosted loop reads its own DOM without the worker; the worker can only refuse to carry anything for it. Enumerated as the origin gate is, so `tests/redteam.test.js` covers a new type without an edit. This also covers `ML_SESSION_REMOTE`: the person's message for a page-hosted loop is not handed to a covered tab, where it would set the loop reading the page again. |

The two paths left unclassified were read (2026-12-03):

- python_exec's image media (`worker-media.ts`) ends at gates 1 to 3: geometry and page tables go through `delegateSend`,
  pixels through `workerShot` (gates 2 and 3, and its own check before `SHOT_RECTS`). `worker-page-read.ts` checks before
  it compares the tab's URL with the one a read expects, whose refusal ("the tab is not on that page any more") would
  otherwise say whether a covered tab is on a given URL.
- The isolated world's `serve` callbacks (`iso-channel.ts`: `pipe`, `cols`, `sh`, `fs`) reach the run's stored values,
  the host's process through `ml.sh`'s own gate, and the session's files; never a tab or the person's session. Each is
  bound to one call's tab, frame, document and nonce, and is gone when the call ends, so none can be invoked for a
  covered tab except by a world already running there ("In flight").

The person's message for a run a PAGE hosts (`ML_SESSION_TO_PAGE`) is gated with the router (gate 9) on both of its
paths: the DevTools composer (`ML_SESSION_REMOTE`, background.ts) and the session commands' `toPage` (sw-sessions.ts,
through `askPage`), which the chat page, the phone and the hub all reach. Only a person's surface can start either; no
model and no run can. A covered tab is sent nothing, and the person is told privacy mode is on for that tab; a CANCEL
still goes, since stopping the loop is the safe direction.

Paths that read or write a tab for the PERSON, never for a run, need no gate: the state inspector's read of a
page-held run (`DUMP_RUN_STATE`, extension pages only), a right-click's element (`ML_ELEMENT_CONTEXT`), and a cancel
sent to a page tool.

Wake payloads and tab lists, read (2026-12-03). A turn a finished task starts (`sw-tasks.ts`) is told "Turn started by
task <id> (<status> after <time>)" and the task's own result, and a prompt's origin (`PromptOrigin`) carries a surface,
scopes and UI names: none carries a tab's URL or title. What the woken turn reads of its page is `ml.current.env` and
the turn's page context, both behind gate 6. No tool, prompt or result hands a model a list of tabs: `chrome.tabs.query`
is called only for the person's picker (`listTabsForPicker`), the badge, presence, redirects, session housekeeping,
the screenshot of the tab in front (gate 3) and this switch's own restart match.

What a covered page can still infer: an origin that was approved and is now refused. It cannot tell the switch from
the person taking the approval away, and a page that is not covered sees nothing change.

## What it does not do

It covers a TAB, not a site, in "this tab": another tab on the same site is not covered, and a rendered or credentialed
fetch of that site's URL is decided by the fetch gate as today. Only "all tabs" closes the person's session.

It stops NEW reads. What a run already read stays readable: a `@tool:` pointer, the transcript, an export.
A name an earlier `exec` left is stricter than a pointer: while the switch covers the run (its tab, or a page it is recorded
at) no script reads one, and it is as it was once the run is no longer covered.

It does not stop a script already running in a user-scripts world on the tab when the switch covers it. Until that
script ends (it has no time bound of its own; a navigation or closing the tab ends it), it can still click, type,
submit and send requests from the covered page. The bound: it was approved before the switch, it is served nothing from
that moment (no `ml.sh`, no `ml.fs`, no pointer read), its stream is dropped, and its result is replaced by the fixed
text, so the run learns nothing of what it did. No cheap stop exists. `chrome.userScripts.execute` has no cancel, and
unregistering a script affects only later injections. Reloading or navigating the tab would end it, but it would also
throw away the page the person covered (a half-filled form, the very page they are protecting), so it is not done. A
script in the CDP world ends when gate 2 lets go of the debugger.

A run that is on a covered tab stays there (detaching it is the person's choice, [`TABLESS_RUN.md`](TABLESS_RUN.md));
each page call it makes is refused.

It does not hide that a covered session has background work. Its count (`SessionSummary.background`) and its rows in the
task list, drawn blank (no summary, no title), reach the person's own surfaces, and a finished task is counted in the
lock-screen line "N background tasks finished" ([`NOTIFICATIONS.md`](NOTIFICATIONS.md)); no text of the task does. A
stated limit (the coordinator, 2026-12-15): covered work leaving no count off-screen would be a change to the row and the
list together.

## A run's tab id and its pages

The cover is kept by tab id, but a run can hold a tab id the switch no longer lists: one from before a browser restart,
a rebind the restart match missed, or a close the worker slept through (the red team's #2387). Two rules close it.

1. A run's stored tab id belongs to the browser session that wrote it. A run's snapshot (`ml_bgrun_*`) is stamped with
   a token kept in `chrome.storage.session` (`ml_browser_token`, made once per browser session, compared for equality
   only; never in a log line, an export, a value a model reads, a hub message or anything a page can read). A session
   row's tab id counts only while `ml_row_tabs` (`storage.session`, a session hash and a tab id per row) says this
   browser session gave the row that tab. It holds no URL and follows the same rules. An id with another stamp or entry,
   or with none (what the code before this wrote), is void: the run or the row has no tab, and every reader takes its
   no-tab path. Neither key is backed up.
2. Whether privacy mode covers a RUN is judged by the run, not by its tab alone (`runCovered`, `run-covered.ts`): its
   tab is covered, or ANY page URL recorded for the run is one the switch holds, bound to a tab or pending. The recorded
   URLs are where the run started or was last moved (`p.pageUrl`), its session row's page and current page, and what its
   tab last showed. It is read at gate 6 (`ml.current.env`), at gate 4 (an approved exec in an isolated world: before it
   runs, at each call it makes to the worker, and on its result), at gate 1 (a page tool's call, and the send itself in
   `delegateSend`: the call, its answer, a verify, the turn's finish), at the state inspector's page read and its
   `site.levels`, in the task list, at the adopt (`ADOPT_RUN_NOW`, `adoptOnTab`, at each send and on its answer) and at
   a navigate from no tab. A turn start refused at the adopt tells the person why with the placement sentence, and the
   model is sent nothing.
3. A move the person starts is judged by where it goes: its adopt reads the destination tab and that tab's live URL
   alone, so a run moved off a covered page onto an uncovered tab runs there (a move with `MOVE_RUN` from the
   extension's own surface, or a resume onto a tab of a held run or a saved session, whose recorded page becomes that
   tab's), and a move onto a covered tab is refused, as before. The judge is chosen by the worker's own caller, never by
   a message field. A move the MODEL starts (a navigate from no tab) is judged by the run, before a tab is opened and
   again at the move. A move in a run's first turn updates its session row at once, so the page it left stops being
   recorded for it.

The limits, stated:

- **Over-cover.** A run on an UNCOVERED tab is covered when any page URL recorded for it equals a held URL, bound hashes
  included: a run that started on a page another tab covers, or that left a page the person then covered, reads as
  covered until a move replaces its recorded pages or the switch stops holding that URL (the cover turned off, or a
  pending entry dropped at the next browser session). Fail-closed, accepted by the coordinator (2026-12-15).
- **"This tab".** A turn start refused under the over-cover is told the placement sentence, which says privacy mode is
  on for this tab, though the cover may come from a page recorded for the run rather than the tab the person is on. No
  other sentence is said.
- **A navigate from no tab.** A run with no tab whose recorded page the switch holds cannot open a tab by its own
  navigate (the model reads the fixed text) until the person moves it, the cover is turned off, or the held URL is
  dropped. The over-cover's consequence; fail-closed.

## Session rows

A session's row (`SessionSummary`) never names a page a covered tab is on: it goes to the chat page, the phone and a hub
client, and the saved row is stored. Judged by the worker's own switch at the moment, never by anything in a message.

- **A navigation of a covered tab** (`webNavigation`, `sessionPageMoved` in sw-sessions.ts) is reported to the index with
  no address: the row of a worker-hosted run on that tab names no current page, and reads "address not known", as a move
  onto a covered tab already does (`onTab` with an empty page). A switch that cannot be read counts as covered.
- **A tab that becomes covered** (each change of the switch, `onPrivacyChange`): every session on it, worker-hosted or
  page-hosted, by its row's tab or the tab the index binds it to, is sent with no `page.url`, `page.title` or
  `currentPage` in every row that leaves the worker, for as long as the switch covers it (`RowsMask`, rows-latch.ts);
  the row keeps its tab. Every row is sent again at once, so every client's copy, a hub client's included, is
  replaced. With "this tab", so is a row whose page or current page is a URL the switch holds (by hash), whatever tab
  it names. With "all tabs", so is every row, on a tab or not. Nothing stored changes: the index and the saved row keep
  the page, so the run's own judge (`runCovered`, above, rule 2) still reads where the run was.
- **A page's event that is indexed after its tab was covered names no page.** The worker reads its switch again where it
  indexes the event and drops it, as the router drops a covered tab's. A run a page started before its tab was covered
  still starts; its row names no page, and what it does on the tab meets the cover like any run's. Its
  own start names no page either, in the tab's panels and in the history a new document's card is sent.
- **A note about a covered tab names no site.**
- **When the cover ends**, every row is sent again naming its page. A page a covered tab moved to while covered was
  never recorded (above), and a row an older version of the extension rewrote stays with no page.
- **A restarted worker** lists no row naming a page until its start pass has judged the switch over the rows it
  restored. Nothing stored is rewritten. A switch that cannot be read counts as "all tabs", so every row is sent with no page.
- **While a pass is running, no row names a page** (`rows-latch.ts`): from each change of the switch, and from a worker's
  start, until the pass begun last has judged the covered rows, every row that leaves the worker (a panel's snapshot,
  a push, the hub's list and its publisher, `sessions.list`, bring-here, a resume note, an archive move) has the shape a
  hidden row has, and setting the latch sends every row again so. A pass that fails leaves it so until a later trigger's
  pass ends well. A person sees every row as "address not known" for that time, about one frame at the index's 300 rows.
- **An archived row** (the session archive, `archived-rows.ts`) is judged by the switch as it stands each time it is
  read, as a row with no tab is: with "this tab", a row whose page or current page is a URL the switch holds (by hash)
  is listed naming no page, and a search leaves it out, row and snippet, so no word it holds finds it. With "all tabs",
  so is every archived row that names a page. A session brought back from the archive (an unarchive, a resume of an
  archived session) is judged by a pass before its row is sent. The archive's own record is not rewritten. A stated
  limit: an archived row is judged by the URL it names, so a row hidden only because its tab was covered, naming a page
  the switch does not hold, names that page once archived, after the next pass.
- **Not changed, a stated limit:** a saved session's events keep its start event (`pageUrl`, `pageTitle`), and a held
  run's snapshot (`ml_bgrun_*`) keeps `p.pageUrl`. These were recorded before the cover; when the tab is covered while
  still on that page (the one the run started on, or the one a held run last moved to), they name the covered page, in
  the clear. These records are left as they are (Shane, 2026-12-16): they are the person's own record of what happened
  before the switch was turned on.
- **Not changed, a stated limit:** a resumed session's model reads the session's history as it was recorded, whatever
  the switch covers now (Shane, 2026-12-20).

Rows: `privacy-session-rows.test.mjs`, `privacy-session-rows-sw.test.mjs`; `stale-tab-run-covered.test.mjs`, "with the
real index"; the latch: `rows-latch.test.mjs`, `privacy-rows-latch-sw.test.mjs`, `privacy-rows-latch-start.test.mjs`; the archive:
`archived-rows.test.mjs`, `privacy-archived-rows-sw.test.mjs`.

## In flight when it turns on

- A page call already sent: its answer is dropped and the model reads the fixed text. The check runs again when the
  answer arrives, in `delegateSend` and on the CDP path.
- A request the covered tab's own page made: its answer is withheld, and the page gets the refusal an unapproved site
  gets, never the fixed text. A stream stops reaching it at the next frame (`docs/dev/site-access.md`, "Asked again at
  the answer"). A run's turn it started is kept for the person: what the run already read stays readable on the
  extension's own surfaces, as "What it does not do" says.
- The debugger is detached from covered tabs. An approval card held on a covered tab stays up, but approving it sends
  nothing to the page.
- An isolated exec already running on the tab: its RESULT IS DROPPED, and the model reads the fixed text. An isolated
  exec whose run is covered at any moment while it runs gives no result, also when the cover has ended first. A
  cover that begins and ends after the last change the worker was told of before the result was decided is not seen. From
  the moment the switch covers the tab, the world is served nothing more (no pointer read, no `ml.sh`, no `ml.fs`) and its
  streamed output is dropped. The script is not stopped: a user-scripts world cannot be stopped from outside (the CDP
  world ends when gate 2 lets go of the debugger), but nothing it reads reaches the run.
  A cover that begins while a Stop's own commands are already under way does not recall them.
- A screenshot is refused when privacy mode covered its run at any time while it was taken, also when the cover has ended
  first and also when the capture failed: a run's own (`workerShot`, every capture of `look`, `locate`, `verify`, an
  answer's images and a python image), and a device's `tab.screenshot`, in front or behind (`uncoveredShot`). A full-page
  picture counts as one from its first tile to its last. A page's own screenshot (`CAPTURE_TAB`) is judged by its tab,
  and the page gets the refusal an unapproved site gets. A picture a page composes from several such requests is judged
  request by request. A capture an extension page asks for with no tab belongs to no run and is checked before and after
  it (gate 3). A cover that begins and ends after the last change the worker was told of before the picture was decided is
  not seen.
- A detached call or a pending wake is not cancelled. Its next page call is refused like any other.

## The fixed text

The model reads, for every call refused by gates 1 to 8, whatever the gate:

> Privacy mode is on: the person has paused your access to this. Do not retry it or reach it another way. Continue
> without it, or finish and say what you could not do.

It names no tab, URL, title or gate, so it says nothing about which pages are open or which one is covered. "Do not
retry" is there because a refused page call otherwise reads as a failure worth retrying, or worth routing round
through another tool. No line is added to the system prompt: the text is a tool result, paid for only in a run that
meets it, and it explains itself ([`PROMPT_BUDGET.md`](PROMPT_BUDGET.md)).

The run log records each refusal (`subsystem: "privacy"`, `kind: "refused"`) with the tab id and the gate, never the
URL; the transcript shows the step as refused by privacy mode.

A refusal decided after the call left (the answer arrived once the tab was covered) is the fixed text ALONE, never
wrapped as "could not reach the page": that reads as a passing fault and invites the retry the text forbids.

What the PERSON reads is their own switch, named (`placementRefusal`, sw-privacy.ts): "Privacy mode is on for this
tab: no run can use it until it is turned off." or "Privacy mode is on for all tabs: no run can use a tab until it is
turned off." The sentence names the switch as it was at the refusal: one said after the person has turned it off
again still reads "is on" (`placementText`). Every surface that refuses on their behalf says it, with its own type (`PlacementRefused`,
privacy-placement.ts) so no catch turns it into a reachability failure:

- a message from the composer or the HUD to a run on a covered tab: not sent, and the sentence is noted in the run's
  step list as a refused turn (and answered as `refused` to the shell, so it is not handed to the page);
- a session command (the chat page, the phone, the hub): `forbidden`, with the sentence, never "not reachable";
- a finished task whose wake is refused: no turn, the model is told nothing, and the person's step list reads
  "task <id> <status>; it did not start a turn. <the sentence> Its result is read at your next message." The run log
  records `{ subsystem: "task", kind: "not-started", reason: "privacy" }`.

None of these reaches a page or names a URL.

## Surfaces

- **The popup:** a three-way control at the top (off / this tab / all tabs). "This tab" is the tab the popup opened
  over.
- **DevTools Settings:** the same control (every flag is there, AGENTS.md).
- **The toolbar badge**, while it is on: on every tab for "all tabs", on that tab for "this tab". Its state is never
  hidden.
- A keyboard command (`commands`) toggling "all tabs": proposed.
- Later, not in this build: the phone turning it ON from the chat page (the safe direction only).

## Rows (the red-team pass, each failing first)

- For each of gates 1 to 8: a woken run, with nobody present, that reaches a covered tab is refused, and its result
  carries no URL, title or tab id.
- "This tab": a run on another tab works; a navigation inside the covered tab stays covered; closing the tab clears
  it; a `tabs.onReplaced` swap (prerender, a discarded tab restored) keeps it covered under the new id.
- A page's answer that arrives after the switch is dropped, on the `delegateSend` path and on the CDP path.
- An isolated exec running when its tab is covered: its result is the fixed text; an `ml.sh` call, an `ml.fs` read and
  a pointer read it asks for from that moment are each refused; and its stream after that point reaches nothing.
- A bad value: a malformed `privacyMode` covers every tab and is never rewritten by the worker; a storage read that
  fails covers every tab.
- A lost salt, each way (absent, short, not a string, its read failing), with a bound and with a pending entry: after
  a restart every tab is covered, nothing is written, and an eviction keeps it so; mid-session a navigation or a new
  cover makes no salt and the worker's copy stays as stored. A salt is made at the first cover, and at a restart whose
  switch holds no hash yet.
- "All tabs": a rendered or a credentialed `fetch_url` and a Sheets read answer the fixed text; the Sheets title read
  makes no request and answers null; a plain fetch runs.
- The focus line with a covered tab in front: no line, the same as unknown focus.
- `ML_SESSION_TO_PAGE` to a covered tab, from the DevTools composer and from a session command: not sent, the person
  told; a cancel is sent.
- A woken turn on a covered tab, and the wake payload that starts it, carry no URL or title of it.
- A covered tab is not sent `SHOT_RECTS`, and a page read that expects a URL is refused before the URL is compared.
- A relative `fetch_url` from a run on a covered tab is not resolved against the covered page.
- Gate 9: every `HANDLE_MAP` type from a covered tab, enumerated; each answer is byte-equal to the unapproved-origin
  answer for that type.
- A page cannot read or change the switch: every page-started type, through the router's enumeration in
  `tests/redteam.test.js`.
- A cold worker: the first gated call after an eviction, with the switch on, is refused.
- The upgrade: a profile with no key reads as off, and nothing changes for it.
- A restart: a restored tab is covered under its new id; two restored tabs with the same URL are both covered; a
  pending entry is caught by a late restore; an entry still unmatched is gone after the next new browser session; an
  entry whose tab is still open after an extension reload stays on its id, and an uncovered tab on the same URL stays
  uncovered; a covered tab's hash follows its navigations; the switch's own state (the `privacyMode` key and what it
  stores) holds no covered URL in the clear. A run's start event and its `ml_bgrun_*` snapshot are the stated limit in
  "Session rows".

## Build order (the coordinator, 2026-12-03)

1. This spec, docs only.
2. The state and gates 1 to 9, with NO control that sets the switch. The two unclassified paths are read and closed.
3. LAST: the popup and DevTools Settings control and the badge. The control sends the choice to the worker; it writes
   nothing itself. A switch that covers five of nine paths is not
   shipped.

The red-team rows are written on the build branch by a red-team session the coordinator assigns when the first build
PR opens. Labels: `@security @ui @agent`. With step 2, since the gates exist from its merge: a line in
`docs/dev/site-access.md` ("Adding a tool, a member or a message") and a security invariant in AGENTS.md, so a path to
a tab added before step 3 does not land without a gate.
