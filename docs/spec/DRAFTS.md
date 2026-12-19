# Drafts: what you typed survives, and the list says where it is

Status: accepted by the coordinator as the plan, 2026-12-18, with six edits folded in. Backlog item 9 (Shane, 2026-12-18).

Two asks from Shane:

1. The chat page's session list (wide sidebar and narrow list) and the phone app's list show which session holds a
   saved, unsent message.
2. The phone APP, not only the browser, keeps what was typed and gives it back after the app crashes at any point,
   and after the server or the runtime fails during a send.

Most of (2) exists: `src/sidebar/drafts.ts` (web) and `mobile/src/drafts.ts` (phone) already save per keystroke, hold a
sent message until its answer, and put back a send that a dead page or app left unconfirmed. This spec fixes the gaps
an audit found (G1 to G7 below) and writes down, in one place, what a draft is allowed to be.

## What a draft stores, and where

A draft is the composer's content for one key: a session key (`<runtime>:<hash>`), `start` for the new-session page, or
`hud:new:<sha256>` for the HUD composer on a page (the HUD_DRAFT_KEY ruling, #2379, unchanged: the key is the worker's
SHA-256 of the tab's origin and path, and no key at all while privacy mode covers the tab). A HELD send is a message
that left the box and has no answer yet.

| Surface | Text | Images, files | Held sends |
| --- | --- | --- | --- |
| Chat page (web build), extension pages | `localStorage` `wml-draft:<key>` of that origin | IndexedDB `ml-drafts` (`img:<key>`, `file:<key>`), 50 MB cap, least recently saved key first | `localStorage` `wml-sending:<key>` (id, text, and from this spec `idem`); images and files under `held:<id>`, `heldfile:<id>` |
| Phone app (native composer) | AsyncStorage `wml-draft:<key>` | today memory only (G2); from this spec files under `drafts/` in a directory no OS backup copies (see "OS backups"), same cap rule | AsyncStorage `wml-sending:<key>` (id, text, `idem`); images as above under `drafts/held/<id>/` |
| Phone WebView | none: it has no composer (`native-embed.tsx`) | none | none |

Each origin and each app install has its own copy. Two browsers, or the browser and the phone, never see each other's
drafts; the same session typed into on two devices has two independent drafts.

## A draft never leaves the device

Stated as a rule, with the coordinator's default:

- A draft (text, images, files, held sends) is stored only on the device that typed it. It is never sent to a runtime,
  the hub, another device, presence, a notification, a backup, the archive folder, sync, telemetry or anything a model
  reads, until the person presses send. Sending is the one way out, and then it is a message, not a draft.
- The draft MARKER is computed on the device from that device's own store. No "has a draft" bit is sent anywhere, so
  another device's list never shows this device's drafts. This is the same per-device rule as session groups
  (SESSION_GROUPS.md).
- The idempotency key added below is random, carries nothing from the text, and travels only inside the sealed
  command the person sent. It is in no export, no run log and no model-read value, on the device or at the runtime.
- Our backup: `backup-inventory.ts` lists neither `wml-draft:*`/`wml-sending:*` nor `ml-drafts`, and this spec keeps it
  that way. `tests/backup-run.test.mjs` builds a plain backup while a draft, a held send and an `ml-drafts` entry
  exist (in the page's storage, and under the same names in the storage areas the backup reads) and asserts none of
  them is in the file, with a control that a carried setting is.
- The OS's backup: see "OS backups" below; each store has a row and a check.

## OS backups

What happens today, read from the installed libraries (async-storage 2.2.0, expo-secure-store's config plugin):

| Store | Android Auto Backup and device transfer | iCloud backup |
| --- | --- | --- |
| AsyncStorage (draft text, held sends) | excluded: AsyncStorage is the `RKStorage` SQLite database (domain `database`), and the rules expo-secure-store's plugin installs (`fullBackupContent`, `dataExtractionRules`) include only `sharedpref`, which backs up ONLY what they name | excluded: `RNCAsyncStorage.mm` marks its directory `NSURLIsExcludedFromBackupKey` unless Info.plist sets `RCTAsyncStorageExcludeFromBackup` to false; app.json sets nothing, so the default (excluded) holds |
| The app's documents directory | excluded (domain `file`, not named) | INCLUDED: documents are backed up, and expo-file-system cannot set the exclusion flag (`archive.ts:23`) |
| The app's cache directory | excluded | excluded (Library/Caches is never backed up) |

Rulings:

- Text stays in AsyncStorage. PR 1 pins both exclusions: app.json sets `ios.infoPlist.RCTAsyncStorageExcludeFromBackup: true`
  explicitly (today's default, written down so a library change cannot flip it), and a unit test asserts that key, that
  `expo-secure-store` is in app.json's plugins, and that its shipped backup and data-extraction rules include only
  `sharedpref`. A change to any of the three fails the test.
- Photos (PR 3) go in the cache directory, `Paths.cache/drafts/`, on both platforms, since documents would reach iCloud.
  The cost: an OS may clear an app's cache under low storage, so that is added to "What loses a draft" for images only.
  PR 3 adds a test that the drafts photo store's root is the cache path. If an exclusion flag on a documents path
  becomes available (a native module), the store may move there; it moves with its own row.

## What loses a draft

| Event | Loses |
| --- | --- |
| A send that the runtime answered `ok` | that send's held copy (it arrived; the transcript has it) |
| The person clears the box | the draft |
| A private window, or site data blocked | everything at the page's end (storage throws; the box lasts the page, as now) |
| Clearing the site's data, uninstalling the extension or the app | everything |
| Images and files past the 50 MB cap | the least recently saved key's images and files; never text |
| Privacy mode covering a tab | the HUD draft is never written (no key) |
| The phone OS clearing the app's cache under low storage (from PR 3) | the phone's draft photos; never text |
| Session deleted on this device | its draft (`forgetDraft`, beside `dropPin` on the page and after the phone's delete) |
| Session deleted before the marker shipped | nothing: its orphaned `wml-draft:`/`wml-sending:` records stay in storage, marked nowhere. A stated limit: they are never swept, because the list cannot tell a deleted session from one whose runtime is not listed yet |

Nothing else loses a draft: not a reload, a crash, a kill, the worker being evicted, the hub or the runtime being
unreachable, a timeout, or an error answer.

## The marker (G1)

A row whose session holds a draft shows a small pencil mark (the "draft" glyph, `--fg-faint`) before the time, with a
panel tooltip "Unsent draft". It shows when the key has non-blank text, an image, a file, or a held send. A folded
group's header SAYS it in its name ("1 draft") but draws no mark: beside the count, the chevron and the `⋮` a pencil
was one glyph too many (Shane, 2026-12-19). The `start` draft marks the New button the same way.

Implementation: both stores have `draftKeys(): ReadonlySet<string>` (the same set until a mark flips, so it is
compared by identity) and `onDraftsChanged(cb)`, fired only when a key's has-a-draft value flips: a save, a held send
written or answered, a restore, the page's `storage` event from another tab, and `forgetDraft`. The page's list reads
it through `useDraftKeys` (`draft-marks.ts`) in `session-list.tsx` (`IndexRow`, `GroupSection`) and `StartMenu`; the
phone's in `ListScreen.tsx`. In the page's calm view the row's time is not drawn, so the pencil stands alone at the
row's end. The New button's mark is a small faint dot on its corner (the button is already a pencil). The phone has
no session groups yet, so it has no group count.

A row's accessible name carries "unsent draft" (the phone's row label; the page's pencil is an image named "Unsent
draft"), so a screen reader hears it without the tooltip.

## The phone app's recovery (G2 to G5)

- **G2, photos survive a kill.** An attached image is written to `drafts/<keyhash>/<n>.jpg` as it is attached (already
  shrunk, so at most about 1 MiB in total per message), removed on send success or when the person removes it, and
  read back at start with the text. A held send's images move to `drafts/held/<id>/` and come back with its text.
  Default yes (Shane has not answered yet; the store is cheap to drop if the answer is no).
- **G3, a storage failure never blanks the app.** `App.tsx` starts after `loadDrafts` settles either way; a throw
  makes the drafts store memory-only for this run, with one line in the list ("Drafts are not being saved: <reason>").
  The reason is a text node, never markup, clamped to one line (240 characters, then an ellipsis).
  Today a throw leaves the app rendering nothing.
- **G4, writes in order.** Every AsyncStorage and file write for a key goes through one queue per key, awaited in
  order, with a catch; the last save wins. Today `persist` is fire-and-forget, so a `removeItem` can land after a later
  `setItem`.
- **G5, held before emptied.** The held record is written first; only when that write succeeds is the box emptied.
  If it fails, the send still goes, and the box keeps the text until the answer (a failure cannot lose it).

## Sends whose outcome is unknown (G6)

Today a send that times out (web 30 s, `COMMAND_TIMEOUT_MS`; phone bridge 60 s, `embed.tsx`) is a failure: its text goes
back into the box. But `unavailable` after a timeout and `aborted` mean "may have been delivered" (SESSION_CONTRACT.md,
"Retrying is safe with an idempotencyKey"), so sending it again can deliver it twice, or start a second session from
the start page.

The rule:

1. Every held send gets an `idem` key (16 random bytes, base64url) when it is held, stored with it, and sent as the
   command's `idempotencyKey` on `session.send`, `chat.start` and `agent.start`.
2. An answer that says the message did NOT arrive (`invalid`, `forbidden`, `not-found`, `unsupported`, `conflict`,
   `failed`) puts the text back in the box as today. On the runtime, `unavailable` is either: given BEFORE the command
   was handed on (no tab, the tab closed, the secret store unreadable, too many keyed commands in flight) it did not
   arrive; given AFTER (the page did not answer, the hand-off threw) it may have. The runtime tells them apart by where
   the answer was given, never by the code (item 5). The limit: a throw inside the hand-off before the send (the tab
   gone while its origin is read) is counted as handed on, so a repeat under the same key gets the remembered
   `unavailable` and a new send under a new key runs (tests/send-dedupe-sent.test.mjs, "a throw inside the hand-off
   before the send").
3. An answer that says it MAY have arrived (a timeout, `unavailable` after the command was sent, `aborted`), or a held
   send found after a crash, is NOT merged into the box. It stays as a held chip above the composer: "Not confirmed",
   with Send again (same `idem`), Edit (moves the text into the box; a new send gets a new key) and Discard.
4. The chip goes away by itself when the session's transcript shows it arrived, decided by the transcript's own order and
   never by comparing the device's clock with the runtime's: when the send is held, the device records the last event it
   had seen in that session (its sequence), and the send counted as arrived is a user message with the same text that
   comes AFTER that event. Each arrival clears at most one held send, oldest first, so the same text sent twice on
   purpose (two held sends) needs two such messages; a row tests it.
5. The runtime de-duplicates `session.send`, `chat.start` and `agent.start` by (principal, `idempotencyKey`) for at
   least ten minutes and answers a repeat with the first result. The contract already says so (SESSION_CONTRACT.md,
   "Retrying is safe"); the runtime does not do it yet. This implements the existing contract, not a wire change. The
   table:
   - lives where it survives a worker eviction (`chrome.storage.session`, declared with `defineState`);
   - holds per entry the key, the principal, the command type, the session (none for a start) and the first RESULT
     only, never the message's text, images or files;
   - never reaches a log line, an export, a model-read value, a hub message or a page;
   - has an IN-FLIGHT entry, written before the command runs: a repeat that arrives while the first is still running
     waits for the first's result and does not run a second time;
   - is capped PER PRINCIPAL (count and age), so one principal's keys never evict another's; an entry is never
     evicted before it has a result: with the cap's worth of a principal's entries all in flight, its next keyed command
     is refused `unavailable` (not run, nothing stored), and other principals are unaffected;
   - binds a key to its command type and session: the same key on another type (a `session.send` key on `agent.start`)
     or into another session is a new command, run as such;
   - remembers an answer by whether the command was handed on, not by its code: for the deduped commands only, the
     handler marks each answer it gives after the hand-off (`handedOn`, an internal mark that is not on the wire and not stored), and a marked answer is
     kept, so a repeat under the key gets the same answer and the handler does not run; an unmarked `unavailable` is
     forgotten and a retry runs. `aborted` stays the caller's own signal (SESSION_CONTRACT.md), never this.
   Each of these is a row. The red-team pass for PR 4 is by window-ml-redteam-e4, its row list to the coordinator
   first, the rows live before the merge; this lane does not write them.

Shane decides the chip's words and look; this is the one new piece of UI beside the marker.

## Upgrade

- A `wml-sending:` record written before this spec has no `idem`: it is read as today, put back in the box (no chip),
  since nothing can de-duplicate it. Fixture test.
- A phone with drafts in AsyncStorage and no `drafts/` directory reads its text as today and has no images. Fixture test.
- A runtime without the dedupe table ignores the key, as now; the chip's Send again is then no worse than today's
  retype and send.

## Tests (G7)

Unit (`node:test`, through test-slot): the OS-backup pins (above); storage throws at each call (load, save, held write, held clear) on both stores;
out-of-order completion of writes; G3's reason rendered as a clamped text node (a reason holding markup shows as
text); the outcome table (each error kind to box or chip); arrival by transcript order, including the same text sent
twice on purpose; the marker flipping on each
event in "What loses a draft"; dedupe by principal and key, expiry, a different principal. E2E (chat page against the
fake host): a send the fake never answers, the timeout, the chip, Send again delivered once. Phone: a Maestro flow
that types, attaches a photo, kills the app and relaunches (run:android-flows, on the coordinator's arm line).

## PRs, in order

1. Phone robustness G3, G4, G5, the OS-backup pins for the text, and their tests; this spec lands with it. No new
   stored shape. run:android-flows. Sonnet-able.
2. The marker (G1), both lists, after Shane picks the look.
3. Phone photos (G2), after Shane's answer, in the cache directory (see "OS backups"). run:android-flows.
4. G6, in two halves, by the coordinator's ruling of 2026-12-19:
   - 4a. The runtime's dedupe table (`send-dedupe.ts`), with e4's red-team rows. Runtime only, and inert until 4b: no
     client sends `idempotencyKey` before it. May open before 2 and 3, since it shares no code with them.
   - 4b. The clients' keys, the outcome table, arrival by transcript order, and the chip, on the chat page and the
     phone. After 2 and 3. run:android-flows.

Every PR that changes what the phone does carries `run:android-flows`; one PR open at a time, in this order (4a excepted).

## Out of scope

Syncing drafts between devices (it would put typed text on the hub, which rule one forbids). Drafts in the extension's
own panel lists (they have no session list to mark). The HUD draft's key and privacy rule.
