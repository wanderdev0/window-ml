# Where state lives

Everything in the extension that outlives a single call: what it holds, how long it lives, where it is kept, and
whether the state inspector shows it ([`../spec/STATE_INSPECTOR.md`](../spec/STATE_INSPECTOR.md)). Read it before adding a
new store, so it lands in a scope that already exists and does not become a fourth copy of something.

Built from a survey of the code on 2026-10-08 (raw reports in `tmp/state-survey/`, not committed). Line numbers drift,
so names are the reference. UI state (what is open, hovered, scrolled: about 150 signals) and device preferences
(about 55) are counted, not listed: they are not a run's state.

**Adding state?** Declare it where it lives with `defineState` (`src/state-registry.ts`): its scope, realm, audience,
what loses it, and a `read` that returns plain data for one run. The inspector lists what is declared. A member two
realms can hold for the same run (`run.answer`: the page's set for a page-built run, the worker's for one it built)
is declared `heldOnly` in the realm that holds it only sometimes: that realm lists it only for a run whose read holds
something (`membersFor`), so the other realm's row shows instead of an empty one. State that is not
a run's (a cache, UI, in-flight plumbing, a lookup table) gets a `// state: cache|ui|plumbing|fixed|test` marker instead.
`node scripts/check-state.mjs` asks about every store a change adds (`working-in-the-repo.md`). A store with no
declaration yet still gets a row here.

## Where a value can live, and what kills it

| Place | Survives | Lost on |
| --- | --- | --- |
| service-worker memory (`src/sw/`, `src/agent/` run closures) | nothing | an MV3 worker eviction (idle ~30 s), an extension reload |
| page memory (`injected.ts`, `src/ml/`, `src/tools/`) | nothing | navigation, reload, tab close |
| offscreen memory (Pyodide, the archive worker) | nothing | the offscreen document closing, a watchdog kill |
| `chrome.storage.session` | worker eviction | browser restart |
| `chrome.storage.local` | restarts | uninstall, explicit removal |
| `chrome.storage.sync` | restarts; syncs across the person's browsers | uninstall |
| IndexedDB (extension origin, and the chat page's origin): `ml-drafts` (a composer's attached images by session key, and the images of a send in flight, written through from the in-memory Maps in `drafts.ts`; capped at 50 MB of data URL, least recently saved key first; read back on load, a save made before that wins), `ml-values`, `ml-agent-files` (a session's run-made files, `agent-files.ts`), `ml-saved-sessions`, `ml-hub-keyring`, `ml-archive-folder` (the picked folder's handle under `dir`, and under `pin` the key id this install expects its months under, set by the Settings page only and dropped by a `saveFolder` of any entry but the stored one (`isSameEntry`; a re-pick of the same folder keeps it), `archive-folder.ts`), `ml-pkg-mirror` (python_install's approved wheels by sha256, `sw-pkg-mirror.ts`; never evicted yet), `ml-backup-keyring` (the backup data key: a non-extractable `CryptoKey`, its two wrapped copies, and the non-extractable keys of any earlier data key this install retired when it adopted another's (each with the time it was retired, and forgotten by hand in Settings), `backup-keyring.ts`), `ml-secret-vault` (the key stored secrets are encrypted under, one non-extractable `CryptoKey` per purpose, never in a backup, `secret-vault.ts`; the registered secrets in `ml_secret_registry` are records under its `registry` key, which survives restarts: without it they cannot be read) | restarts | budget and retention eviction (a held row, a file the person attached: its session's end, pointers.md), uninstall |
| OPFS: the session archive (`archive.sqlite`) | restarts | uninstall |
| `localStorage` (extension pages, chat page) | restarts | clearing site data |

## Run state

What one run carries. "Host" is where the agent loop runs: the worker for a background-hosted run, the page for a
page-hosted one. Several stores exist once per host.

| State | Where | Persisted | Inspector member |
| --- | --- | --- | --- |
| Start payload: task, system prompt, tools, model, max steps, auto-approve flags | `bgRuns[runId].p` (`sw-runs.ts`); page: `toolCtx`, `AgentControl` | `ml_bgrun_<runId>` while live (deleted when the run settles); session store `history` if saved | `init`, `input` |
| The live context (`messages`) and per-message `meta` | the loop's closure (`agent-loop.ts`) | per-step checkpoint into `bgRuns` / `ml_bgrun_*`, without meta | `messages` / `meta`. **The background host does not pass `contextSink`, so a background run's context cannot be snapshotted yet** |
| `@tool:` values | `tokensByRun` TokenStore (`sw-runs.ts`, memory, 200 per session); page-hosted: `control.tokens` | no | `pointers` |
| The `ml.sh` calls that ran, as the host resolved them, and what an undescribed one did to its operands (what a `propose_manifest` card reads and its evidence run re-runs and checks) | `ranByRun` (`sw-shell-call.ts`, memory, 64 per run, 32 runs); declared `shell.ran` | no: an eviction loses them, and a draft then has no evidence | `shell.ran` |
| The facts of each `ml.sh` call the run had judged, whether it ran or not (what a proposed `sh` rule's card counts its matches over, as counts only) | `shCallsByRun` (`sh-calls.ts`, memory, the latest 100 per run, 32 runs); declared `run.shCalls` with audience `never` and no `read`, so no inspector, model read, export or page gets it | no: an eviction loses them, and the card then says it counts the calls since the extension last restarted | none, by its audience |
| Large stored values (fetched tables) | `ml-values` IndexedDB (`ValueStore`): a row per value, claimed per session, over a blob kept once per SHA-256 | yes | `pointers` (the join reads both stores) |
| The files a session's runs wrote under `/files/agent/`, and the writes discarded unwritten | `ml-agent-files` IndexedDB (`AgentFiles`, `agent-files.ts`): a node per file and folder, a blob per file, the newest 50 discard notes per session; written by the offscreen document's reader at each commit, deleted by the worker with the session (`sw-agent-files.ts`), kept when archived | yes | `session.files` |
| The writes discarded unsaved that the model has not yet been told of | `ml_files_lost:<runId>` (session storage; `sw-files-lost.ts`): the newest 50 entries per run, written by the worker at each discard, read at a turn's start and removed once the run's snapshot or saved history holds the line; deleted with the session | yes, until the browser restarts | `run.filesLost` (worker realm; audience model) |
| The attached files the person deleted whose delete is not finished | `ml_file_deletes` (local storage; `sw-file-deletes.ts`): at most 100 entries, each the session, the record that stays and the value rows to release; applied to every payload read from storage while open, and carried on with at the next worker start; deleted with the session. The record itself is in the run's payload (`deletedFiles`) | yes | `run.file-deletes` (worker realm; audience human) |
| `@pt` / `@box` tokens | `pointRegistry`, `boxRegistry` (`util.ts`, page) | no; die on navigation, unannounced | `page.points`, `page.boxes` (page realm) |
| The point each `@pt` stands for in a trusted click or type | `points` (`run-points.ts`, worker): the newest 200 per run, each with its tab and document; dropped with the run's worker tools | no; the model locates again | `run.points` (worker realm) |
| The answer set (what the run hands the person) | page-hosted run: `answerSets` (`tool-exec.ts`, page), reset each turn; worker-built run: `sets` (`worker-answer.ts`, worker), reset each turn | worker-built: `ml_answer:<runId>` (session storage) | `run.answer` (page realm for a page-hosted run, worker realm for a worker-built one) |
| Queued steering messages (the mailbox) | background: `runInboxes` (live turn only); page: `AgentControl.inbox` | no | `mailbox` |
| How many registered values the scrub took out of what crossed into a step's script, per name, until the step's tool returns (`innerCutsByStep`, sw-shell-call.ts), then on the step as `strippedInside` | a module Map keyed `runId:seq` beside the step's `ml.sh` spans, drained by `withShCalls`; capped at 256 steps like the spans | no: worker memory until the step returns, then with the step | none (it is in the step once taken) |
| Where the scrub cut a registered secret out of a step's result (`redactions`) and out of a turn's shown words (`display.cuts`), the only places a redaction pill is drawn | on the step and the turn themselves: the `agent-step` event and `AgentStep` (`store.ts`), a turn's `PromptDisplay`; no store of their own, written only by the worker and removed from a page's event (`withoutPageCuts`, event-admission.ts) | yes, with the step or turn in the session store; relayed with it to the chat page, the phone and a hub client | none (they are in the step) |
| Open approval gates | `pendingApprovals` (`sw-consent.ts`); client mirrors `AgentStep.awaitingApproval`, `SessionSummary.pendingApprovals` | no | `approvals` (new) |
| Model switched mid-run | `runModels` | `ml_run_models` (LRU 200) | `run.model` |
| The run's current tab and URL | `activeRuns`, `tabPageUrl` | `ml_pinned_tabs` (pinned tabs only) | `run` |
| Interrupted / auto-resumed | `hydratedRuns`, `resurrectedRuns` | derived from `ml_bgrun_*` | `run` |
| The note a resume with no tab last gave the model (`noTabTold`), so a later one that reads the same is not given after each eviction | `bgRuns[runId].p.noTabTold` (set by `resumeDetached`, `sw-sessions.ts`; removed by every way onto a tab, `offNoTab`, `no-tab.ts`) | with the payload: `ml_bgrun_<runId>` while live, the session store's `runmeta` if saved | `run.noTabTold` |
| The `at` of the last Python namespace loss the model was told (`nsToldAt`), so a stored drop record is told once | `bgRuns[runId].p.nsToldAt` (set by `resumeDetached` and by a cell whose result carries `nsResetAt`, `sw-sessions.ts`) | with the payload: `ml_bgrun_<runId>` while live, the session store's `runmeta` if saved | `run.nsToldAt` |
| The call a run is on (`inFlight`: its tool's name, never its arguments, and the step and seq its START was emitted under), so a resume after a cut there writes that call the resume's result (architecture.md, "The cut call") | the snapshot only: `ml_bgrun_<runId>`, written as a call starts to run, past its gate (the `checkpoint` dep from agent-host.ts's `runTool`, `sw-run-host.ts`): a call waiting at its gate, refused there or answered by the read-only try has none, and gone from the next write, the one after the call's result; `bgRuns[runId].inFlight` once hydrated. The tool name is the one the history's call carries, unscrubbed as the snapshot's messages are, so the resume's match compares like with like | `ml_bgrun_<runId>` while live; not the session store's history (a saved session resumed after its snapshot is gone has no mark, and its unanswered calls are only left out). A snapshot written before the field existed has none | `run.in-flight` |
| Who started the run (`startedBy: "person"`), what `runStartedBy` reads and a session's own folder is gated on | `bgRuns[runId].p.startedBy`, written once where the worker mints the id (`startMinted`, `sw-run-start.ts`); never by a hand-over, a resume, an adoption or a restore, and stripped from a page's START_RUN (`PAGE_STRIPPED_KEYS`). Not `builtBy` (a hand-over rewrites it) and not the hand-over list (a resume adds to it, and an entry can be lost) | with the payload: `ml_bgrun_<runId>` while live, the session store's `runmeta` if saved, and an archive's copy of it. Lost with the payload: an unsaved run's snapshot when it settles. A payload stored before the field existed has none and reads `"page"`; nothing infers it. A row a backup or the archive folder restores is read as stored, the person's own file | `run.started-by` |
| Delegated sub-call spend | `subTally` / `bgRuns.sub`; page: `subUsage` (`bus.ts`); a worker-built run's worker tools: `runs[runId].spent` (`worker-tools.ts`), reported per call as the envelope's `subUsage` | in `history.sub` if saved | `run` (the model sees it via `chat_metadata`) |
| What a worker-built run's worker-side `fetch_url` and `python_exec` were approved for (URL consent, one-time as-you reads, the running call's sheets and code outside the Python dialect) | `runs[runId].consented`, `.credOnce`, `.pyCall` (`worker-tools.ts`, worker memory), which a cell takes at its call and carries on its wire client (`WireClient.grant`) until it ends; never the tab's | no; lost on an eviction, and a call then asks again | maybe |
| What a worker-built run's `fetch_url` read (the read-only survey's free re-reads) | `runs[runId].cache` (`worker-tools.ts`, worker memory, frozen copies); page-hosted and approved exec: `mlFetchCache` (`injected.ts`, page) | no; the worker's goes with an eviction (a re-read then asks again) | maybe |
| Execution log | `runLog` (`sw-run-log.ts`) | `ml_run_log` (session storage) | `run.log`, read by the model as `ml.current.log` (no `key`/`tab`/`origin`) |
| Who sent each user message (the channel, the verified scopes; PROPOSED, `CURRENT_CONTEXT.md`) | nowhere yet: the hub drops the sender after checking it, and a steer carries no origin | with `meta` | `client` |
| Environment: debugger attached, tab pinned, navigation barrier, hub devices granted this session | `attachedDebuggees`, `ml_pinned_tabs`, `navBarrier`, `SessionPublisher.granted` | partly | `run` (new) |
| Docs already shown to the model | `docsMemories` (`tool-exec.ts`, page; a worker-built run's: worker) | no | maybe |
| An isolated exec's `state` | `globalThis.__mlState` in the run's world (`wml-<runId>`, `sw-isolated-exec.ts`), user-script or CDP: both persist for the run on a document, and the worker judges each call's requests (`iso-channel.ts`) | no | no |
| Crops already seen (vision) | `VisionMemory`, made FRESH on every re-adopt | no | maybe |
| Process-wide run flags: closed-shadow piercing, CDP clicks | `pierceClosed` (`dom.ts`), `cdpEnabled` (page module variables; the last run to start wins) | no | `init` can disagree with what is in effect |

## Grants: what may happen without asking

| Grant | Where | Lifetime |
| --- | --- | --- |
| Cross-origin navigations approved, which also make fetches to those origins free | `consentedOrigins` (`sw-run-host.ts` closure) | ONE TURN; a turn starts from the start origin and the run's origin grants |
| Origins the person approved a navigate or an arrival to: as-you for `fetch_url` there, and navigable, in every later turn | `RunCtx.origins` (`grantRunOrigin`, `worker-tools.ts`) | the session (dropped with its local tools); worker memory |
| A run held on the page its tab arrived on (a policy denies it, or asks and nobody answered) | `holds` (`nav-arrival.ts`) | the session, until the tab is judged again or the person answers; worker memory, judged again on resurrection |
| Sheets approved for `python_exec` | `approvedSheets` (`sw-run-host.ts` closure); page: `approvedSheets` (`ml-agent-run.ts`, page-wide) | one turn; page-hosted: the page |
| Sub-operations of an approved call: sheets, Python code, server-tool calls, fetches inside an approved `exec` | `pendingGrants` (`sw-consent.ts`), per tab and per CALL; checks read their union (`tabGrants`) | ONE DELEGATED CALL. `delegateTool`'s `finally` drops only its own call's grants (`dropCallGrants`), so two runs on one tab keep theirs |
| Repeat `ml.fetch` of an approved URL | `fetchConsent` | the tab, until it closes (memory) |
| URLs remembered with "Approve + remember", and any policy | run and global policies: `policies.run`, `policies.global` (`sw-policies.ts`), `chrome.storage.local`; never the tab's `fetchConsent` | run: the session, survives a resume; global: until removed. `docs/dev/policies.md` |
| Program manifests the person registered: what makes a program's calls describable (a description, never a permission) | `ml_manifests_global`, `ml_manifests_workspace` (local, by root realpath); declared `manifests.global`, `manifests.workspace` (`sw-manifests.ts`) | until removed. `docs/dev/shell.md` |
| Tier 3 Python libraries the person approved: an import for the read-only dialect (never a permission), each the approved source pinned by its sha256 | `ml_libraries_global` (local, up to 64 KiB each, at most 50); declared `libraries.global` (`sw-libraries.ts`) | until removed; a remove restarts the Python workers that loaded one. `docs/dev/python-sandbox.md` |
| A restart the Python sandboxes still owe a removed library | `ml_libraries_restart_owed` (local, written in one write with the removal); declared `libraries.restart-owed` (`sw-libraries.ts`) | the sandboxes' answer, or no offscreen document; otherwise it survives an eviction and a restart. Sent before the next cell, which does not run until it is answered, and at the next worker start |
| One credentialed fetch | `credFetchGrants` | one use |
| Remembered `confirm()` decisions | `approveOnce.remembered` (`ml-agent-handle.ts`, page) | the gate |
| `window.ml` on an origin | `ml_site_always` / `ml_site_denied` (local), `ml_site_session` (session storage); declared `site.levels` (`sw-site-access.ts`) | persistent / browser session |
| Starting agents, per origin (`ask`, `always`, `denied`), enforced on every page START_RUN, RESUME_RUN and INJECT_MESSAGE | `ml_site_agents`: local, or session storage for an origin allowed only this session | persistent / browser session |
| A site's agent the person allowed on its start card: the run's tab, origin, step budget, page turns used, and what it is bound to | `ml_start_approved` (session storage); declared `run.startApproval` (`sw-start-approval.ts`). Dropped when the site or its level is revoked, and when the tab closes | the browser session |
| The site that started a run whose allowed tab closed, so a lost agent level still reaches the run | `ml_run_sites` (session storage); declared `run.startedBySite` (`sw-start-approval.ts`). Approves nothing. Dropped when the run has no turn, running task or unread result left, when it is approved again, and when the site loses the level or window.ml | the browser session |
| A start card waiting for the person | `pending` (`sw-start-approval.ts`); declared `run.startAsk`. An eviction loses it, which refuses the start | until answered, or 3 minutes |
| The toolbar badge per tab, derived from the start cards waiting | `drawn` (`sw-badge.ts`, ui): the tabs this worker drew on, so a settled ask clears its own; every tab cleared at worker start | the worker |
| A site's declined or unanswered starts, which quiet it at three | `ml_start_denials` (session storage); declared `site.startDenials` | the browser session, or until its level changes |
| The pages and tabs a running agent opened, each with the run that opened it (Q17) | `ml_agent_opened` (session storage); declared `site.agentOpened` (`sw-start-approval.ts`) | the browser session, or until the tab closes |
| A message the person sent a page-built run, waiting for the page to relay it as the person's turn | `personTurns` (`sw-start-approval.ts`); declared `run.personTurn` | two minutes, or one use (memory) |
| Approving its own actions (implies window.ml and agents `always`) | `ml_site_selfapprove` (local, origins), read by `selfApproves` (`levelsFor`): `senderTrust`, `pageApprovalAllowed`, the gate. Migrated once from the old sync `pageApprovalDomains` (`ml_site_schema: 2`) | persistent |
| Auto-approve settings | `MlConfig` (sync) | persistent |

## Session state

| State | Where | Persisted |
| --- | --- | --- |
| The session index: summary (title, pinned, status, start model, start page, current page, fork parent, lineage), event ring, gates, owner tab | `SessionIndex` (`session-index.ts`), `SessionSummary` (`session-host.ts`). Read back once at each worker start (`sessionsLoaded`, then `hydrationDone` for runs); until then commands and subscriptions wait (`readback.ts`), because an index not yet filled would answer "no such session" | summaries and events of SAVED sessions in `ml-saved-sessions` |
| A finished run's history (messages, payload, sub spend) | session store: one record per message in the `history` store (`[hash, pos]`), the payload and sub spend in `runmeta` (`[hash]`); a row written before version 2 carries it as `history` until `SessionStore.migrate` moves it (`session.history` in the inspector). The writer's memory of its last write (`written`) is a cache: lost, the next write is a whole one | `ml-saved-sessions` (version 2) if saved; otherwise only `bgRuns` (memory) |
| Chats: `createChat` histories | page `sessionRegistry`; worker-hosted `chats` (`sw-chat.ts`, cap 32) | `ml_session_<hash>` and store `history` when `save: true` |
| A worker-hosted chat's PDFs (`chat.files`) | `BgChat.files` (`sw-chat.ts`): name, pages, pages sent, two row keys | the list in `ml_session_<hash>` (`StoredSession.files`); the bytes as held `ml-values` rows, released with the chat's session |
| Page registries of runs and handles | `agentRegistry`, `handleRegistry` (`bus.ts`) | no; they never shrink, so finished runs stay resumable for the page's life |
| Reader-triggered model calls (titles, summaries, annotations) | `asides` (`store.ts`), client-side | no |
| The title | owned by the worker (`titleSession`, `sw-sessions.ts`): kept in the session index, asked of the utility model once; every surface asks it (`SESSION_TITLE`, or `side.call` with purpose `title`) | in `ml-saved-sessions` if saved. A rename on the chat page does not yet reach a sidebar that already shows the old one |
| Whether a worker has already started in this browser session (an eviction) or not (a restart, a disable and enable) | `browserSession` (`browser-session.ts`): one promise per worker, read by hydrate (`sw-runs.ts`) and the session index's restore (`tabsOfThisBrowser`, `sw-sessions.ts`) | `ml_sessions_browser_seen` in `chrome.storage.session`, set at every worker start; survives a worker eviction, not a browser restart, which is what it tells apart; a failed read answers "new". Privacy mode's `privacyModeSession` is a separate mark on purpose: privacy reads its own lazily at its first gate and this one is read at every worker start, so one shared mark would read "seen" to privacy after a worker that never ran its restart match |
| Who built a page-built run or chat: its tab and that tab's top-frame origin (`run.builder`) | `ml_pagebuilt` in `chrome.storage.session` (`page-route.ts`), written once from the browser's stamp at the page's START_RUN or first session event | survives a worker eviction, not a browser restart; dropped when its tab closes, when the session is forgotten, and oldest first past 500 |
| The Python packages a run installed (`python.run-installs`) | `ml_pkginstalls` in `chrome.storage.session` (`sw-pkg-installs.ts`), appended when an install's candidate passes; every cell of the run carries it to the run's worker | survives a worker eviction, not a browser restart; dropped with the run's namespace (`deletePythonRun`) |
| Which sessions' file trees to hint when a hiding rule changes, and what their rules were when last listed | `ml_files_listed` in `chrome.storage.session` (`sw-files-hide.ts`): `[hash, fingerprint]` pairs, a 53-bit hash of each session's resolved rules, never a rule's source; written at every `files.list` and compared at every policy change | survives a worker eviction, not a browser restart; the 256 most recently listed, oldest dropped |
| The idempotency keys of the sends and starts each sender made (`commands.dedupe`): per principal, the key, the command type, the session and the first answer, never the message | `createSendDedupe` (`send-dedupe.ts`), wrapping the worker's `runCommand` (`sw-sessions.ts`); the commands running in this worker in its `running` map | `ml_send_dedupe` in `chrome.storage.session`, written before each keyed command runs and again with its answer; survives a worker eviction, not a browser restart; fifteen minutes and 64 keys per principal (DRAFTS.md G6) |
| Which runs' HUD cards the person dismissed (the ✕) | `cardDismissedSet` (`card-state.ts`), in the card's iframe | `ml_card_dismissed` in `chrome.storage.session`, read by the card's frame at load (no run's card shows until it has) and written by `dismissCardRun`/`undismissCardRun`; survives navigation and a worker eviction, not a browser restart; oldest dropped past 200. Written only from the extension frame, never by the page or the worker; a new run has a new hash and shows. The popup's Show clears it | none |
| A run's detached tasks (`run.tasks`): each row's tool, status, timing, result text and whether the model read it, for a python_exec cell still waiting for the kernel the task it waits for (`queuedBehind`, removed as it starts; the queue itself, `waitingCells` in `sw-python-task.ts`, is memory only), and for a cell the id that finds it again and, up to 64 KiB (UTF-16 units), its code (`cell`: what a task ask's display-only call site is checked against; never in `ml.current.tasks` or any model view; stored only while the task runs and only when it holds no registered value (a cold registry stores none), and dropped from the stored table when storage refuses the write, which `persist` retries once without the cells, so an ask raised after a read-back of that table shows no site) | `tasks` (`sw-tasks.ts`) | `ml_tasks:<runId>` in `chrome.storage.session`, written through (`persist`) and read back by `hydrateTasks` before a turn opens; survives a worker eviction, not a browser restart; removed by `endTasks`. The executor, a waiter and the ending flag are never stored. A large image is in the value store under the run; the row holds its key (`imageKey`). A session's row shows its counts (`SessionSummary.background`), computed from this table and never saved | `run.tasks` (`ml.current.tasks`) |
| What a run's code set with `ml.vars` (`run.vars`): names, kinds, sizes, and the values | nothing: `VarsStore` (`vars-store.ts`) reads the database each time; a read-only script's or cell's unfinished changes wait in its `VarsBuffer` in the worker, lost with it and then named to the cell by the offscreen document (`cell-vars.ts`) | the `names` and `runs` stores beside the value store's rows (IndexedDB), written by the worker, and a table's bytes by the offscreen document; survives a worker eviction and a browser restart; gone when the session is deleted or archived, when a new run takes the id, or in the hourly sweep once nothing holds the session (`sw-vars-life.ts`) | `run.vars` (the inspector only) |
| How many turns finished tasks started for a run in a row, with no message from the person between (`run.taskChain`): the cap is the `taskTurnChainMax` setting | `chains` (`sw-tasks.ts`), a cache of the stored key | `ml_task_chain:<runId>` in `chrome.storage.session`, written when a task starts a turn and removed by the person's next word (`resetTaskChain`) and by `endTasks`; absent reads as 0, so a table from before it reads as a fresh chain; survives a worker eviction, not a browser restart | `run.taskChain` (the inspector only) |
| When a run whose tab closed will be released (`run.releaseDue`): its Python names, `@tool:` values and tasks, `closedRunGraceMin` minutes after the close | nothing: `sw-release.ts` reads the key each time | `ml_release_due:<runId>` in `chrome.storage.session` as `{ due, closedAt }` (`due` null while a task still runs), and one alarm `ml-release` at the earliest `due`; written by `armRelease`, removed by `cancelRelease` (a turn start, a move, a resume) and by the release itself; survives a worker eviction, not a browser restart; a stale entry is dropped at release time, which asks again (the run on no tab, `runHasNoTab`, or else `chrome.tabs.get`) | `run.releaseDue` (the inspector only) |
| A session's local-model energy and cost (`session.energy`): one record per stretch of generations, `{ J, aboveJ, basis, ms, cost, currency, open, cut }` | `ml_energy_<hint.session>` in `chrome.storage.local` (`sw-energy.ts`), written at each of the session's generations' ends while the worker holds the event stream; the readings it is worked out from are worker memory and dropped at the stretch's close | survives a worker eviction and a browser restart; a stretch the worker died inside keeps its last write and is marked `cut` at the next start (`cutOpenStretches`). Not yet removed when the session is deleted | the inspector only |
| The key the per-session fakes in `/files` bytes are derived under (`secrets.fake-key`), and each session's forms with their fakes | the key in `ml_fake_key` (`chrome.storage.local`, `sw-fake-key.ts`), 64 hex digits, made at the first read; the forms in `bySession` (worker memory), dropped on any change of the registry or a secret setting | the key survives an eviction and a restart; it is never synced or backed up (inventory `never`), so a new profile, a restore or cleared extension storage makes a new one, and every fake read before then restores nothing. The forms are a cache | the inspector only, and never the key |

The builder record is what lets a person's message to a page-built session reach a page at all
(`pageRouteFor`): without one the message is refused, so losing it fails closed. A browser restart loses it along
with the pages it named.

### A page's sessions: its origin's namespace

A page names its sessions itself (`ml.createChat({ save: true })`, `ml.resumeChat(hash)`, a chat's events), and a name
is only a string: two sites can pick the same one, and a site can pick the person's. So nothing a page names is stored
under that name. The worker files a page's own session under `pg_` + base64url(SHA-256(origin + "\n" + hash))
(`pageSessionKey`, `page-session-key.ts`), the origin read from the browser's `sender` by the origin gate at every
message, never cached for a tab. `shortHash` mints lowercase hex, so no worker-made id is ever a `pg_` key. The row
records `origin` and the page's own `rawHash`; `rawHash` never leaves in a row (`rowForEgress`), and `origin` does,
since the row's `page.url` names it already.

The stores a page can reach by a session hash, and how each is reached:

| Store | How a page reaches it |
| --- | --- |
| `ml_session_<hash>` | `SAVE_SESSION` and `GET_SESSION`: the hash is checked against `HASH_RE` first, then mapped |
| the session store's `sessions`, `events`, `history`, `runmeta` | through the index (a mapped event) and `saveChatSession` (a mapped key) |
| the session index | `ML_SESSION_EVENT` and `ML_DEBUG_EVENT`, mapped when the worker has no claim on the session (`indexPageEvent`); a sub-frame or an opaque origin has no namespace, and its events are not indexed |
| `ml_session_folder:<hash>`, agent files, `@tool:` values, the inbox, the archive | only under a RUN id, which a page names raw at `START_RUN`; `pageMayClaim` refuses one that a row on another origin, a row with no origin, the store or (while it is on) the archive already holds, and a `pg_` key, with the one answer `WORKER_RUN_REFUSED` |

Left raw, and why: the panel relay (`relayDebugEvent`) shows the tab's own page its own events; `hint.session` is the
worker's id for a run; the worker-made id handed to a page for tool plumbing (`ADOPT_RUN_NOW`, `RUN_READOPTED`,
`PAGE_TOOL_STREAM`, `VALUE_COLUMNS`) is unchanged, since it names a run the worker holds and the page cannot claim
(`isWorkerRun`). A run a page built that the worker hosts keeps the page's id too, and its row carries the site's origin.
The page announces such a run (`agent`) before its `START_RUN` arrives, so that event is first filed under the page's
key; the run's start moves what the sender origin's own key holds into the run's row (`refilePageStart`, in the tab's
event order), and an event mapped after the worker took the hash goes to the run only when the run is the sender
origin's (`runOriginOf`). Without both, the chat list showed the run twice, once stuck in flight.

Going back to a page: `ML_SESSION_TO_PAGE` (from the worker and from the DevTools composer) and the Run state panel's
`RUN_STATE_IN_PAGE` for a run the page hosts name a session only to a tab on the row's origin, and then by `rawHash`
(`pageHashFor`, `page-session-map.ts`); a row with no origin, which is a session the person started or one written
before the field, is never named.

The chat page's address for a page's session is its key (`#/s/local:pg_…`). A session from before keeps the raw hash
it was filed under, so an address, pin or link kept from then opens it as before. A page that builds a chat-page link
from its own hash points at nothing: the page never learns its key.

**One refusal.** Every refusal of a run id whose holder is not the caller's own origin is the one literal: `WORKER_RUN_REFUSED` for
`START_RUN` and `RESUME_RUN`, `{ data: false }` for a steer or a wait for the person. An unknown id answers the same
way. A run of the caller's own origin may answer with the older per-case text. The origin is the sender's, never a
payload's; the boundary is the origin.
`pageMayClaim` (the index row), the START path's per-tab check (a run still live after the index dropped its unsaved
row, which a page can force by filling the index with its own sessions), `gatePageTurn` (the approval record, which
outlives an unsaved run's row across a worker restart) and `pageInject` (both branches) each give it, so no answer tells another origin whether an id exists or where
its run is. The cost: a page whose own unsaved run was evicted (no row left) reads the refusal, not "no resumable run … start a
new run", since without a row the worker cannot tell its id from an unknown one.

**Upgrade.** A page's record written before this (`ml_session_<raw>`, a row with no `origin`) stays in the person's list
and is no longer reachable from the page: `ml.resumeChat` of that hash reads the page's own key, which is empty. A
worker-hosted run a page built before this has a row with no `origin`, so its next turn from the page is refused
(`WORKER_RUN_REFUSED`); there is no adoption path. `tests/page-session-upgrade.test.mjs` holds both.

**Limit.** While the archive is off, a page's `START_RUN` does not open it: a page that already knows an archived
session's 32-hex id can start a run under it. Unarchiving that session later moves nothing while a live session holds
the id: the archived record stays whole in the archive and the person is told (`UNARCHIVE_ID_LIVE`). A page's run ids
are themselves still one namespace across origins (the run a page builds keeps its id raw), so a site that picks a
predictable id can have it claimed first by another approved site: known, and not repaired here (#2309).

**Export and backup.** An export carries the session's id as the surface that made it holds it: the tab's own panel
names the page's raw hash, the chat page the `pg_` key; neither carries `rawHash`. A backup keeps the row whole,
`origin` and `rawHash` included, so a restore on another browser gives the page its session back: the key is a pure
function of the origin and the hash.

## Page state (one document, every run in the tab)

| State | Where | Note |
| --- | --- | --- |
| `ml.state` | `agentState` (`util.ts`) | shared by EVERY run in the tab; exec's description promises it persists, and a cross-page run silently gets `{}` |
| The `ml.fetch` cache and its `evicted` set | `mlFetchCache` (~64 MB LRU) | lost on navigation; afterwards `python_exec` tables by URL fail with "hasn't been fetched in this run", which is untrue for a run that fetched on the previous page |
| The debug ring | `debugRing` (`bus.ts`, 200) | replayed to a late sidebar |

## Python (offscreen)

One interpreter for every run, serial (`runChain`). `python_exec` runs in the main namespace: the script is the body of
`_user()`, so its names are locals, and `RESET` wipes non-underscore globals before and after each call. The bench
keeps one namespace per mode (`benchNs`), promoting the script's names to globals (`symtable`); its id changes when the
namespace is recreated, which is how a loss is noticed (`benchLost`).

- **Leaks between calls today:** `_`-prefixed globals (a model's own `global _x`) and module state.
- **The tool description** said "Each call is STATELESS" beside "a live Jupyter notebook"; it now says a run's names
  persist (`python-tool.ts`).
- **Loss:** a watchdog kill (15 s script, 120 s start), a worker crash, the offscreen document closing, an extension
  reload. The housekeeping log records pyodide kills and cold starts with a time and a reason.

- **The keep's ended-run record** (`endedRuns`, declared `python.ended-runs`): the run ids `PY_END_TURN` or `PY_DELETE_RUN` ended, so a keep that
  arrives afterwards without the service worker's `turnLive` stamp arms nothing. The stamp itself is stored nowhere: the
  service worker derives it at every send from `runControllers`. **Loss:** the offscreen document closing empties the
  record (and every worker with it), so the one case left is the retry after `forgetOffscreen` re-posting a keep into a
  FRESH document; the service worker's own recheck at send (no live controller, no `keep`) is what stops it there. A
  worker eviction loses `runControllers` too, so a cell sent after it is stamped only if its run is hosted again; an
  unhosted run's `keep` is dropped and the sandbox goes on the between-turns clock (`pythonIdleMinutes`, default 10 min), its names told as lost.

- **The Python namespace** (`python.run-namespace`, offscreen; `python-worker.ts` `runs` holds the dict): lifetime = the RUN, across its turns. **Lost** at session release, archive or delete (`PY_DELETE_RUN`), at the idle reap (30 min in a turn, `pythonIdleMinutes` between turns; told on the next cell and in the transcript), when its worker dies (kill, crash), and when the offscreen document closes. A turn's end does NOT lose it (`PY_END_TURN`); it drops only the shared `full` worker's dict for the run. A `keep` is turn-bound. With `pythonSaveState` on, the idle reap saves it as `system/python-state` (`python.snapshot`) and the run's next worker is given it, a browser restart between them included; the key that signs it and its age mark are in the offscreen document's own database (python-sandbox.md, "A run's state saved on idle").

- **The names comparison** (`last` in `name-record.ts`, in the Python worker): each kept namespace's names and object ids as its last
  cell left them, for `unsure`. Lifetime = the namespace; **lost** with it and with the worker, after which the next
  cell simply compares nothing. It holds numbers, so it keeps no value alive.
- **A cell's name record** (CELL_FACTS.md, "The names a cell set"): kept with the session, on the step's DONE event or, for a
  detached cell, in its own `agent-step-names` event; lifetime = the session's history. The place it carries comes from
  `cellPlaces` (offscreen, per worker and run), **lost** with the worker or the run's namespace, after which the next cell
  starts a new `ns`. A detached cell's record waits in no table: one whose service worker died comes with the held result.

The questions for persisting per run are in the spec's "Python state persists per run".

## A run's tab id: where it comes back, and who reads it

A run's tab id outlives the worker in two stores, and comes back from each only for the browser session that gave it
(PRIVACY_MODE.md, "A run's tab id and its pages"): a run's snapshot (`ml_bgrun_<runId>`, stamped with the
`storage.session` token `ml_browser_token`; `hydratePersistedRuns` voids an id with another stamp, none, or in a new
browser session, and drops its `leftTabs`), and a session row's `page.tabId` (IndexedDB, kept on restore only when
`ml_row_tabs` in `storage.session` names that id for that row, and the tab is open; an unarchived row's entry is
cleared). Past that, a positive id a reader finds is the run's own tab in this browser session. Every reader, as of
#2387, with how it judges privacy mode: **run** is `runCovered` (the tab, or any page URL recorded for the run), **id**
is the tab alone, **URL** is the stored URL of a run with no tab, **none** reads no page content or acts on no page,
**unchecked** acts on the tab with no privacy check.

| Reader | What it does with the tab | Privacy |
| --- | --- | --- |
| `currentEnv` (`sw-current-env.ts`), gate 6 | the tab's URL and its approval, to the model | run |
| `sendTool` gate 1 (`sw-run-host.ts`) and `delegateSend`'s send (`delegate-send.ts`) | a page tool's call, answer, verify, the turn's finish | run |
| `delegateSend` for any other message (`ADOPT_RUN_NOW`, `adoptOnTab`) | registers the run's toolset in the page | id (a stated limit) |
| `snapshot` / `askPage` (`sw-run-state.ts`) | asks the page for its state; a covered run reads as one with no tab | run |
| `site.levels` (`sw-site-access.ts`) | the tab's origin and its levels; none for a closed tab | run, through `snapshot` |
| the task list's `covered` (`sw-task-feed.ts`) | hides a run's task summaries | run |
| `tabUrlNow` (`page-url-shown.ts`), `workerReadonlyMl` (`sw-run-host.ts`) | the URL tools resolve against and the read-only survey reads | id; URL with no tab |
| `toPage`, `tab.screenshot` (`sw-sessions.ts`, `session-commands.ts`) | asks or captures the page for a session command | id |
| `userRunAction` (`sw-run-start.ts`), `sw-tasks.ts` turn start | adopt and host a turn on the tab | id (`placementRefusal`) |
| `moveRun`, `applyLiveMove` (`move-run.ts`) | the page a run leaves, in its note | id; URL with no tab |
| `resumeDetached` (`sw-sessions.ts`) | the note of the page a run resumed with no tab was on | URL |
| `execRoute` (`sw-run-host.ts`) | the tab's URL, for where an approved exec runs | unchecked |
| `run.page` state (`sw-runs.ts`) | the tab and its URL, to the inspector | unchecked |
| `page.highlight` (`session-commands.ts` → `sw-sessions.ts`) | a message to the page | unchecked |
| `tellStop` (`sw-run-host.ts`) | `CANCEL_TOOL_IN_PAGE` | unchecked |
| `noteRunLine`, `noteRefusedTurn` (`sw-run-start.ts`), `announceTasks` (`sw-task-rows.ts`) | a note to the tab's card | unchecked |
| `SHELL_LISTENING` replay, `CONTENT_READY` re-adopt (`background.ts`) | the run's history to, and its tools into, the tab that asks | unchecked; id at the inject |
| `handOverOnRevoke` (`nav-handover.ts`) | the tab's top-frame URL, at startup | unchecked |
| owner checks: `DETACH_RUN`, cancel, `PAGE_TURN` (`background.ts`, `sw-page-turn.ts`), the start's owner check (`sw-run-host.ts`), `moveRun`'s live checks | compares the id with the sender's tab; acts on no page | none |
| `runLacksTab` (`sw-release.ts`), `hasTab` (`sw-task-rows.ts`), `runHasNoTab`, `stateKeyFor` (`sw-runs.ts`) | whether the tab exists, or which tab a state read is for | none |
| `canPeek` (`native/snapshot.ts`), `chat/grants.ts`, `chat/host-services.ts` | UI flags from a row's `page.tabId` | none |

The "unchecked" rows are a probe list for the red team, not a finding: with the two stores above, their id is the run's
own tab. No check enforces this table. A grep ratchet was weighed and not built: it would see `bgRuns.get(…).tabId` and
its kin, but not an alias (`const snap = bgRuns.get(id)`, about forty of them) nor a tab id passed as a parameter (the
turn's `tabId` in `sw-run-host.ts`), so it would read as coverage it does not give. Only the compiler (property access
on the run snapshot's, the inbox's and `SessionSummary.page`'s types) could make it complete. A new reader of a run's
tab id gets a row here.

## Copies that can disagree

- **Run history, three:** `bgRuns`, `ml_bgrun_<id>`, the session store's `history`. The step and seq bases reach `bgRuns`
  only at turn end; every mid-turn write of the other two carries the bases past the steps emitted so far (`reachedP`),
  so a run resurrected from one numbers its steps after the cut turn's.
- **Run model, four:** `runModels`, `bgRuns.p.model`, the snapshot's `p.model`, `SessionSummary.model` (keeps the start
  model).
- **The event stream, five:** `runReplayBuffer`, the DevTools `debugBuffer`, the session index ring, the session store,
  the hub publication. Each has its own cap and clearing rule. A session the person deletes leaves all of them
  (`forgetReplay`, `forgetInRings`); a page's own events stay readable by that page's `ml.__events()` alone.
- **Approvals:** the real gates (`pendingApprovals`) against the derived `Indexed.gates` and
  `SessionSummary.pendingApprovals`, which diverge after a worker eviction.
- **Page:** `tabPageUrl` against `p.pageUrl` against `SessionSummary.page`.
- **Which tab a session is on, two:** the snapshot's `tabId` (`bgRuns`) and the index's owner binding (`Indexed.owner`,
  with `SessionSummary.page.tabId`). The index moves the owner on a run event from a new tab, and on a move by the
  person through `onTab`, which `placeOnTab` (move-run.ts) calls at the one place a snapshot gets a real tab: a move
  between turns emits no event, and before `onTab` the row kept naming the tab it left. A late worker event from that
  tab does not move it back (`leftOwner`). `tabOf` (session-commands.ts) prefers the binding and reads the snapshot only
  when the binding names no tab, so the binding is the copy a chat page's send goes by. A covered destination's row
  names the tab and no URL or title. A stored row an older build wrote after a move still names the tab it left,
  until the session's next move or turn.
- **Value claims:** a `ml-values` row's `sessions` (persistent) against `tokensByRun` (memory): after an eviction a row
  stays claimed by a session whose pointers are gone, until release or the idle sweep. An attached file's rows are
  the exception: its pointer is in the run's payload (`run.files`), so a new store puts it back.
- **The title**: one owner now, but the sidebar keeps the copy it was handed and hears of no rename.

## Lost on a worker eviction

Open approval gates (the loop awaiting them is orphaned); every grant held in memory (`consentedOrigins`,
`approvedSheets`, `pendingGrants`, `fetchConsent`, `credFetchGrants`); `tokensByRun`, so pointers in a resumed context
DANGLE; queued steering (`runInboxes`); completed runs' `bgRuns` entries (a follow-up fails unless the session was
saved); `tabPageUrl`; unsaved sessions' index rows; ephemeral worker chats; the unflushed tail of the logs; the answer
to "a new browser session?" (`browserSession`, read again from its mark).

The unit tests play an eviction with `__mlEvictForTest` (background.ts), which drops the worker's memory in place and
hydrates again. **Per-worker memory added to the worker is dropped by that hook in the same PR**, or the hook stops being
an eviction: the browser-session memo it did not drop made an eviction read as a restart (`__resetBrowserSessionForTest`,
whose only caller is that hook).

## Never shown

`apiKey`, `chatUrl` (it can carry a token), `modelFilter`, the self-approval list and the old `pageApprovalDomains` (show `publicConfig()` only); the hub
keyring (`ml-hub-keyring`: private keys, the channel key, the account root) beyond what `membershipOf` returns; a
pairing offer's code; the archive folder handle (its name and state only); values in a Python cell's namespace that is outside the dialect (it can
hold live network handles: neither shown nor evaluated).

## The registry

Each realm's bundle has its own registry (`src/state-registry.ts`); a snapshot asks the realm that holds the run.
Declared so far, in the worker: `run.init`, `run.sub`, `run.usages`, `run.model`, `run.interrupted`, `run.mailbox`, `run.pointers`,
`run.page`, `run.messages`, `run.input`, `run.files`, `grants.turn` (`sw-runs.ts`), `run.file-deletes` (`sw-file-deletes.ts`), `run.values` (`sw-values.ts`), `run.vars` (`sw-vars-life.ts`), `run.approvals`, `grants.call`, `grants.fetch`, `grants.credentialedFetch` (`sw-consent.ts`),
`run.log` (`sw-run-log.ts`), `session.title` (`sw-sessions.ts`), `site.levels` (`sw-site-access.ts`: the site in the run's tab, its three levels, read for a `tabId`), `run.startAsk`, `run.startApproval`, `run.startedBySite`, `run.personTurn`, `site.startDenials`, `site.agentOpened`, `site.notStarted` (`sw-start-approval.ts`), `run.meta`, `run.current` and `run.in-flight` (`sw-runs.ts`), `policies.global` and `policies.run` (`sw-policies.ts`), `manifests.global` and `manifests.workspace` (`sw-manifests.ts`), `libraries.global` (`sw-libraries.ts`), `session.energy` (`sw-energy.ts`), `run.filesLost` (`sw-files-lost.ts`). In the worker also `run.answer` (`worker-answer.ts`) for a run it built, declared `heldOnly` so the panel lists it only for a run whose set it holds, and a page-built run's row is the page's. In the page: `run.answer` (`run-delegation.ts`),
`page.points`, `page.boxes` (`util.ts`), and for a page-hosted run `run.messages`, `run.pointers`, `run.mailbox`
(`page-run-state.ts`), asked of the run's tab with `RUN_STATE_IN_PAGE` (`sw-run-state.ts`). An id is unique per realm,
not overall: both hosts declare the same member of a run. Each realm
answers only for the declarations whose `realm` is its own, since a module both bundles load declares in each. A page's
answer is the page's word: the worker sanitizes it (`pageStateFrom`), forces its realm, and takes it for a member id
the worker declares only for a run the session index says the page hosts, where the worker holds nothing
(`withPageState`). `node scripts/check-state.mjs` with no arguments lists the stores that predate the ratchet
and are neither declared nor marked (134 when it was written). This file shrinks to the scopes, the places and the
hazards as the declarations take over its rows.

## Traps

- **State in worker memory dies with the worker** (an MV3 eviction, ~30 s idle): open gates, in-memory grants and
  every `@tool:` value (`tokensByRun`) go silently. The full list: "Lost on a worker eviction".
- **An undeclared store is invisible**: the Run state panel and `ml.current` read the registry. Declare it with
  `defineState`: scope, realm (`worker`/`page`/`offscreen`), audience (`model`, `human`, or `never` for a secret),
  what loses it, and a `read` returning plain data for one run ("Adding state?" above).
