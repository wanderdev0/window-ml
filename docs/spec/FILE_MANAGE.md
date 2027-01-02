# Spec: the person's file actions in the files panel

**Status: being built, on Shane's word (2026-12-22), in slices.** Built: SELECTION and the click model, which are
selecting rows, a double click to open, the count and clear button in the path bar's row, the right-click menu (Hide
for several rows at once when every one offers it) and the arrow, Enter and Escape keys (`files-selection.ts`,
`files-pointer.tsx`); the commands `files.delete` and `files.rename` under `agent/`, with the live run's line; the
panel's Rename, Move and Delete for rows under `agent/`, by the menu, the selection bar, F2, Delete and a drop
(`files-actions.tsx`, `files-dialogs.tsx`); Delete under `attached/`, with its record and journal ("A deleted attachment
that history still shows") and the panel's offer and dialog lines; and `files.read` with the client's whole-file read
(`src/chat/file-download.ts`), which the panel's Download sends, by the row menu and the selection bar. Proposed: the
rest. This is
the slice that [`FILE_ATTACHMENTS.md`](FILE_ATTACHMENTS.md) names in "The person deletes or moves a file" and "The files
panel and a storage page": delete, rename, move and download from the files panel, on the `/files/` shelf. The panel
itself, its listing (`files.list`) and its one menu item today (Hide or Show, `policy.files`) are that spec's, as built.

**Not in this spec.** Opening and previewing a file are the ml-fs lane's ("Opening a changed file from its edits row",
`files.preview`, and "File-type renderers", both proposed); where an action here moves the panel to a path, it uses that
section's one-shot go-to signal, never a second reveal. The storage page across sessions, with delete across sessions, comes later; a selection within the panel is in this spec
("Selecting, and the click model").
"Put to disk" waits on a session mounting a folder (ruling 91, H16b, not built): with a folder mounted the files are on
the disk already and Finder is the truth for the person; without one, Download is the way to a copy on disk.

## What it is for

The panel shows the person every file a session holds, and today they can only look and hide. A run that wrote forty
scratch files leaves forty rows the person cannot remove short of archiving the session or asking the model. The quota
(`filesQuotaMB`) counts those files, so the only way back under it is a model call. A person's own file should be
theirs to tidy, by hand, without a run.

## Where the actions are

The row menu (`files-menu.tsx`, `FileRowMenu`) gains four items beside Hide or Show, offered where the action can work
and absent where it cannot (never offered and then refused):

| Item | Offered on | What happens |
| --- | --- | --- |
| Rename… | a row under `agent/` | the name becomes a text field in the row; Enter commits, Escape cancels |
| Move to… | a row under `agent/` | a dialog with the path bar's folder completion, limited to folders under `agent/` |
| Download | a shown or masked FILE anywhere under `/files/` | the bytes below, saved through the platform's `saveFile` |
| Delete… | a row under `agent/`, or under `attached/` while `/files/` is the browser's store | a confirm dialog, then one command |

Under `attached/` only Download and Delete… are offered ("The person's own actions in `attached/`"). On a hub client (no `detail`
listing) the menu offers none of them, as it offers no Hide today. The actions start only from the gestures "Selecting, and the click model" lists: a menu item, the selection bar,
the listed keys with focus in the panel, and a drop of the panel's own rows.

As built (`rowActions`, the one place that decides): a hidden row offers Delete… and neither Rename… nor Move to…, since
both would be refused; a row whose name a sibling shares offers none, since the commands resolve shown names and that
one names two files.

## Selecting, and the click model

The reference is a web file manager such as Google Drive (Shane, 2026-12-20): the panel is a file list on a web page,
on a phone too.

- **One click selects a row; a double click opens it** (a folder: into it, or open in the tree, where its disclosure
  arrow still opens with one click; a file: the preview overlay, where the file can be previewed). On touch, one tap
  opens a folder, or a file that can be previewed (a file that cannot is selected), and a long press adds the row to the
  selection or takes it out.
- **Cmd-click (Ctrl-click) adds or removes one row; Shift-click selects the range** from the last row clicked, in the
  order drawn. Selection is within one panel's listing; changing folder in the list or grid clears it.
- **The selection bar.** While anything is selected, the path bar's row shows `<n> selected`, the actions that apply to
  every selected row (Move to… and Delete…, built; Download, only while one row is selected, built) and a clear
  button. An action not offered on one selected row is not offered for the selection. Download of several rows is not in
  this slice: one save prompt per file is a prompt storm, and an archive of them is its own design. The bar never moves
  the rows below it.
- **Right-click opens the row menu**, the same menu as ⋮, for the selection when the row is in it, else for that row
  alone after selecting it. For several rows it offers Hide, Move to… and Delete…, each when every one of them offers it
  (Hide is one `policy.files` a row); with none of the three it says that no option applies to all of them. ⋮ on a row
  of a selection of several opens this menu too, and on any other row that row's own. A long press does not open it: ⋮
  is always drawn on touch.
- **Keys, only while focus is in the panel:** arrows move, Shift+arrow extends, Enter opens, F2 renames, Delete (and
  Backspace on a Mac keyboard) asks to delete. Escape clears the selection, and that press does nothing else. In the
  grid the four arrows go by where the tiles are; in the tree and the list Up and Down step. No one-letter shortcuts:
  the composer is beside the panel.
- **Dropping selected rows on a folder or on a part of the path bar moves them there**, with the same rules and refusals
  as Move to…. A move starts only from a drag that began on a row of the same panel; a drop of anything else (a link,
  text, a file from the desktop, a transcript element, a row from another session's panel) sends no command. The panel
  holds the dragged rows itself from the drag's start and reads no path from the drop. The folder under the drag is
  outlined only when it would take the rows: not a folder outside `agent/`, one of the rows, a folder inside one of
  them, or the folder they are all in. Rows are not draggable where the pointer is a finger, which holds a row to select
  it.

A bulk action is one command per kind of action: `files.delete` and `files.rename` take one path today, so the panel
sends one per row and reports per row; a run that fails partway leaves the rows already done done and names the rest.
A row inside a selected folder is covered by that folder's command. The delete dialog for several rows reads
`Delete <n> items?` with the folder and hidden lines summed. After a refusal the dialog stays open on the refused rows
alone, one line each. The list is never changed ahead of the runtime's answer: `files-changed` lists it again.

The delete dialog's counts are taken by listing each selected folder to its end, sub-folders included, with no cap. When a
listing fails there is no dialog and no command, and the panel says `The session's files could not be changed.`

## The commands

Three session-contract commands (`SESSION_CONTRACT.md`, "Commands"), answered by this browser's runtime:

- `files.delete { session, path }`: a file, or a folder and everything under it, under `agent/`. One transaction
  (`AgentFiles.commit` with the `unlink`s and `rmdir`s, deepest first): it removes all of it or none of it. Under
  `attached/`, one attachment (a file under `attached/<handle>/`) in the browser's store: its value-store row is
  released and its bytes go when no other row holds the blob, with the cited-file rule ("A cited file"). Its handle folder goes
  with it, so no empty `attached/<handle>/` is left behind; the row offering Delete… is the one-file row the panel draws
  for a handle folder (FILE_ATTACHMENTS.md, panel rule 9), so the person never meets the handle to delete a file.
  The path is `attached/<handle>/<name>` and nothing shorter: `attached/` or a bare `attached/<handle>` is refused with
  no effect. What is kept of the file, and the order of the steps: "A deleted attachment that history still shows".
- `files.rename { session, from, to }`: rename and move are one command, since a move is a rename to another folder.
  Both paths under `agent/`; `to` must not exist (no overwrite, no merge of folders); the folder `to` lands in must
  exist. One `rename` op, so no bytes are copied, whatever the file's size. The op carries `noReplace`, asked inside the
  store's transaction, so a file or folder that appears at `to` a moment before the commit still refuses it. The option is
  off for every other caller: `ml.fs` and Python replace a file or an empty folder, as before.
- `files.read { session, path, offset, length, version? }`: a range of a file's bytes for Download, at most 512 KiB a call
  (the shelf's chunk size), base64 in the answer beside the file's `size` and `version`. The page reads the file range by
  range, each once and in order, and sends back the `version` the range before answered: a file replaced in between is
  a `conflict`, so a download is never half the old file and half the new. `version` is a digest of
  the session, the path and the stored version, keyed with a random value the offscreen document never sends. The stored
  version itself never leaves: under `attached/` it is the hash of the real bytes, by which a guess at a value the mask
  hides could be checked. A version is good for its own file only, and one from before the offscreen document restarted
  is a `conflict` too: the person downloads again.
- A file attached again gets its own handle, so its own path; the read under way goes on with the file it began. A
  handle can come to hold other bytes (one given back by a refused message is given to the next file): the next range
  is then a `conflict`, as under `agent/`.
- The page keeps each range as a Blob, which the browser holds outside the page's memory, and saves the whole through the
  platform's `saveFile` with no picker, as plain bytes whatever the file is. The saved name is the shown name, with each
  character a new name may not hold ("A new name") as `_`.

The names are proposals for the coordinator; `files.preview` stays the ml-fs lane's and is not reused for Download,
since it answers text up to a cap and Download needs every byte.

**Who may send them.** `files.delete`, `files.rename` and `files.read`: this browser's extension pages only, over the
`ml-sessions` port (`from.via === "this browser"`, `src/sw/sw-sessions.ts`, which serves the port only to an
extension sender). Refused, with no effect:

- from a hub device (`from.via === "hub"`), before the session or the path is looked at, whatever scopes its certificate carries: `unsupported`, "This runtime
  manages files only from this browser." Each gets a scope entry so the table stays total (`drive` for `files.read`,
  `admin` for `files.delete` and `files.rename`), and opening any of them to a hub is a later ruling, not a scope change;
- from a content script or a page: the port does not attach, and none of the three is in `HANDLE_MAP`, so no
  page-started message reaches one;
- from the model: no tool, `ml.fs` member, Python call or `ml.sh` program reaches them (the model's own writes under
  `agent/` are `ml.fs`'s and Python's, under their own switches);
- from an address or a link: no route (`#/…`), query, `window-ml:` link or Markdown link sends one or opens a menu
  with one chosen. The panel sends them only from a person's gesture in the panel: a menu item activated (click, Enter or
  Space), a selection bar button, a listed key with focus in the panel, or a drop of the panel's own rows; and Delete
  only after its dialog's confirm.

## What each action does

**Hidden and masked rows.** The person sees every name, hidden ones included, so an action on a hidden row exposes
nothing by itself, except a rename: a hide rule matches stored paths and does not follow a file (#2412), so a renamed
hidden file would come out shown. Hence:

- Delete of a hidden file, or of a folder holding one, is allowed. The confirm says how many hidden files it removes.
  This one commit carries `removeHidden`, which lets its `unlink` and `rmdir` ops take a hidden node; any other op in it is
  still asked of the reader's predicate, and no other commit carries the option. The predicate itself stays the reader's,
  so a hidden file's bytes are not kept as an open cell's "before" copy either.
- Rename or move of a hidden file, of a folder holding one, or onto a hidden path, is refused at the call and again at
  the commit (EACCES), as `ml.fs.rename` is: "Show this file before you rename it: the rule that hides it would not
  follow the new name."
- Download of a hidden file is not offered, and `files.read` on one is refused (the browser never reads a hidden
  file's bytes, FILE_ATTACHMENTS.md, "The file browser shows the mounts", item 3).
- A reserved or ambiguous target name is refused as `ml.fs` refuses it, with the same rules.
- A new name with a control or direction character is refused ("A new name").

**A new name.** A name set under `/files/agent/` may not hold a control character (C0, DEL, C1), U+2028, U+2029, or a
direction embedding, override or isolate (U+202A to U+202E, U+2066 to U+2069): a name with one can be drawn as another
name, or as two lines. The set is one constant, `NEW_NAME_REFUSED` (`src/session/new-name.ts`). The zero-width joiner and
non-joiner, U+200E, U+200F and the variation selectors are allowed, since scripts and emoji need them; the panel's marking
shows those.

- It holds for every caller alike, asked in the reader's write path: `files.rename`, and `ml.fs` and Python creating a
  file or folder, copying onto a new name, or renaming to one. A refusal is EINVAL and changes nothing.
- Every segment of the path that is not stored yet is a new name. A segment already stored is not: an older folder with
  such a name still takes a cleanly named file. A path something is stored at sets no name, so an older file is still
  written, read, listed, deleted, and renamed to a clean name.
- A move keeps the file's name but sets it at a new path, so an older file with such a name is renamed before it is moved.
  What is under a renamed folder keeps its names.
- Names under `attached/` are stored as they came: nothing there is refused or rewritten.
- The refusal is one fixed sentence with no name in it (`NEW_NAME_SENTENCE`): `a new file or folder name cannot hold a
  control character, a line separator or a text-direction character`. `ml.fs` throws it as `EINVAL: <sentence>, <syscall>`.
  In Python it is `OSError` with errno 22 and the interpreter's own text, `Invalid argument`.

**Which bytes a Download carries.** The bytes the panel's content view would show, which are the store's bytes for a
shown file and the masked copy for a masked file (each registered value replaced by its fake, SECRET_HANDLES.md, ruling
113, "the same bytes for every reader of the masked copy"). A registered secret value follows the existing copies
rule: real bytes are restored only into the file they came from, so a Download, which is a copy outside the session,
never carries a value the masked copy hides. The bytes go from the worker to the extension page that asked and from
there to the person's disk; no web page, hub device or model sees them, and nothing new reaches a page. This holds under
`attached/` and `agent/` alike: the person gets the masked copy, never the stored bytes where the two differ. No run log,
housekeeping record, transcript or export takes a `files.read` answer or its bytes.

**The person is told when the saved copy differs.** A `files.read` answer carries `masked: true` when the mask changed a
byte of the range it answers.

- It is about that range. A value cut by a range's edge marks each range in which it changed a byte; a match beside the
  range, in the window the mask reads around it, does not. A file that already holds a fake's text is not marked by it.
- The download reads each range once and marks the save when any of its ranges was marked: no second pass, nothing kept.
  A file replaced between two ranges fails the download and marks nothing.
- It is given only for a Download's own ranges: 512 KiB asked for, from a multiple of 512 KiB. On such a
  range an absent field means the mask changed no byte of it. Any other range never has the field, and there its absence
  means nothing, so no caller can place a value or measure its length by moving or narrowing ranges.
- It reaches this browser's own extension pages, as the rest of the answer does, and nothing else: no hub sender, page,
  model, run log or export. The channels code reads through are not told either (`onMasked`, `ranged-reader.ts`).
- The panel shows a note with the file's name, without a click, in the panel of the session the file is from, also when
  that panel was closed or showed another session when the save was made. The name comes from outside: it is drawn as
  text through the marked-text path, so a control, direction or invisible character shows as a mark.
- The note is a card that goes away by itself: 10 seconds on screen, counted only while it is drawn in its session's panel
  and the page is visible, so not while the panel is behind another tab of the dock. The time is held while the pointer
  is over the card or focus is in it, and at least 4 seconds are left after that. So a save that ended while the panel
  was closed is told in full when it opens. A refusal or a failed read does not go away by itself.
- The note is kept in the page's memory, by session, and holds the file's name and nothing of its content. Beside its time
  it ends when it is dismissed, at the next Download in that session, when the session is archived or deleted, and when
  the page is reloaded or closed (the browser closed included). A session missing from a list of sessions is not taken as
  removed: the first list after a worker restart may be incomplete.
- Privacy mode does not cover `files.read` (no run and no tab is in it: the person takes their own file), so a Download
  in a session whose page is covered works and shows its note as in any other.

**A live run.** Each delete, rename or move is told to every live run of the session through its inbox, the same as
any notice ("The person deletes or moves a file"), with the shown paths. A move is told as a rename. A run that has
ended is told nothing; its next run reads the directory as it is.

- A descriptor a cell already holds keeps the version it pinned until it is closed (the reader's rule). A detached
  cell or a background task is a cell like any other: what it holds open it keeps until it closes it, and its next
  open sees the change.
- A write still pending when the person deletes or renames its path lands at that path when it commits, recreating it
  (the store's last-commit-wins rule). Whether the inbox then says so is FILE_ATTACHMENTS.md's open item ("A post
  arriving for a path the person deleted or renamed during the run"); this spec does not settle it.

**A cited file.** One rule for a person's delete and for a model's delete that was allowed ("The `files-edit` consumer"), in `agent/` and
in `attached/` alike: the bytes go, the frozen version a message cites included, and the transcript slot says when and
by whom ("A deleted attachment that history still shows"). A rename keeps the frozen version and the slot opens it. A
model's delete under `agent/` through `ml.fs` or Python is unchanged and stays as FILE_ATTACHMENTS.md has it
(the delete removes the live name; a cited file's frozen version is kept). Nothing under `agent/` is cited today
(`tests/cited-agent-files-tripwire.test.mjs`).

**A large file.** Delete drops the file's chunks and rename moves a name; neither copies or reads the bytes, so both
cost the same for a 1 KiB file and a 900 MiB one ("editing a large file costs what it changes"). Download reads by
range and never makes a second copy in the store.

**The quota.** A delete frees its bytes at the commit; the next `statfs` and the panel's count show it. It does not
reset the sweep's age belt.

**Privacy mode.** It covers none of these actions, as it covers neither `files.list` nor `files.thumbnail` (Shane,
2026-12-14, FILE_THUMBNAILS.md): its gates guard a run's reach into a tab and the person's browser session, and these
are the person acting on their own session's files, with no tab. The inbox notice names a `/files/` path, never a tab
or a page. With the switch on, every action works as with it off, a delete under `attached/` in a covered session
included: it sends no name and no byte of the file to a page or in a model request of its own.

## The model deletes files in `attached/`

**Decided direction (Shane, 2026-12-20, said in the calm-chat-motion session), in their words:** "I think the model
should be allowed to edit it under some circumstances. Consider the case where the attached/ is full of slop and needs
to be cleaned up. The user doesn't want to do it manually. So the user tells the model to do that. I think the user
should be allowed to specify, e.g. by policy, that "today" or "for the next hour" the model can edit files in there.
It's not that the policy "expires" then, it just becomes no longer true and can be deleted later."

**The case it is for.** A long-lived session, compacted several times, has gathered files the person dragged in over
weeks. Most now exist only in history: no message the next turn sends names them. The person says "clean up
attached/". Each delete asks the person on a card, and a policy that covers those files answers instead of a card. Every
other model write under `attached/` stays `EROFS`, as today.

### The current time is a fact

Every policy may read `c.now`, the current time, as a string in one form: UTC, to the second, `YYYY-MM-DDTHH:MM:SSZ`, in
which the text's order is the time's. The worker reads its clock once per judgement and gives that instant to every
policy judged, so two policies never see two times. A call judged a second time gets a fresh one. The instant is recorded
with the verdict in the run log and the JSON export when a policy read it.

It is a fact like any other. Whatever a policy may do with a string it may do with `now`: compare it, `slice` it, test it
with `startsWith` or a regex, bind it to a name. Nothing about it is refused when a rule is saved, proposed or judged that
would not be refused for `c.host`; `c.now < 5` is broken because a string is not ordered against a number.

It is read by its name and is not listed: `Object.keys(c)`, `JSON.stringify(c)`, a spread and a rest pattern do not carry
it. A policy that reads the call as a whole therefore does not become one that reads the time.

There is no kind of policy for it. A rule that compares `now` with an instant is a policy whose code does so: no field,
flag or type says that it ends, the row stays stored, and after its instant its condition is false, so it answers
nothing. What is shown about time is derived from the code, for display, where it can be, and no judgement reads it:

- The policies page says that a rule no longer holds, with the instant, when its whole condition needs `c.now < T` or
  `c.now <= T` and that bound has passed. A bound inside an `||` branch, or any other read of the time, gets no line.
- The tree shows a compare with a literal instant as its own atom, `until <local time>` (or `from <local time>`), with
  the date when it is not today.
- The card for a proposed rule: [`POLICIES.md`](POLICIES.md), "A rule that reads the time".

Old code meets new rows safely, checked in code: a `files-edit` row is dropped on read by a build that does not know
the consumer (`validList`, `policy-valid.ts`), and a script reading `now` in a build that has no such field is `broken`
there (the strict facade), which never allows (`docs/dev/policies.md`, "A null fact is unknown"). The same row is judged
as written once the build knows `now`.

The known limit: there is no latch. A clock set back makes a bound hold again, but only for the span the rule's
code names. Time passing re-judges nothing that is already showing; a card still showing is re-judged as today.

### The `files-edit` consumer

The seventh consumer, `files-edit`, judges a model's change under `attached/`. It is judged as every other consumer is
([`POLICIES.md`](POLICIES.md)): the strictest effect that matches wins, a call no policy decides asks the person, a broken
`deny` or `ask` asks, and `allow`, `ask` and `deny` are all offered in the editor and by `propose_policy`. A rule may be a
session's or a global one. A global rule judges the deletes of every session, a resumed or forked one included, and a
session's rule lasts as long as that session's other rules do. What differs from the other consumers is only what is
judged, below.

**One operation in this version: delete.** `attached/` has a delete path (the person's, below) and no way to write,
create, rename or move there. `c.op` keeps the full list, so a rule written now means the same once another operation
exists; until then every other one is refused whatever a rule says, with its own sentence (literal below), so a model does not
propose a rule for something no rule can give.

Its facts, each `null` when the worker cannot resolve it truly (and so never allowing):

| Fact | Meaning | Resolvable |
| --- | --- | --- |
| `op` | what the change does: `delete`. Later: `create`, `write`, `rename`, `move`, `mkdir` | yes |
| `path` | the file, normalised, below `/files/` | yes |
| `exists` | whether the file is there | yes |
| `referenced` | whether the messages the next turn would send name the file (a chip, a pointer, its path); a call still running is left out, or the delete's own code would count | yes in this browser, from the same list the context is built from; `null` on a runtime that cannot build it |
| `attachedAt` | when it was attached, in `c.now`'s form | yes (`attachedMs`) |
| `size` | its size in bytes | yes |
| `lastRead` | the last read of its value by anything, in `c.now`'s form (`lastReadAt` on the value row, which every read moves, the panel's included) | yes, with that meaning; a last read by the model alone is not recorded and is absent |

`to` and `sizeAfter` come with the operations that have them.

**What a delete is.** The removal of one attached file by its own path, by `ml.fs` (`rm`, `unlink`) or by Python
(`os.remove`, `Path.unlink`), a detached cell and a background task included. A folder is never the operand: removing
`attached/`, a handle's folder or a tree is refused as it is today, and names no file as deletable. An `ml.sh` program works on
copies and reaches no attached file. The delete is the person's own, with the same journal, record and readers ("The
order of a delete"); the record's `by` is the run. A cited file goes too, as for the person.

**The card.** A delete that asks shows an approval card on the step of the code that wants it, or on that code's task once
it is detached, with every rule approval cards have (the answers' hold, the time they wait, the cap on cards a step). One
card is for one file: a call that removes several files asks for each when it reaches it. The card names the file, its
size, when it was attached, and whether the conversation the model reads still names it. The name is text from outside:
one line, cut in its middle past 60 characters, control characters marked, never markup. The wait does not count toward
the code's own time limit. Code with no step to ask on is refused (literal below). A policy saved while the card waits
is judged against it. An `allow` that matches lets the delete go on, and the card closes with its answered line naming the
policy. A `deny` refuses the delete, with the same line. An `ask`, or a policy that does not match, leaves the card up.

**A second judgement at the commit.** A delete is judged when the call is made and again directly before the journal
entry is written, in the task that starts that write, with a fresh `now`, the rows as stored then and the facts resolved
again. This is for `files-edit` only; [`POLICIES.md`](POLICIES.md) ("A call already running is not stopped by a removal")
stays as written for every other consumer. What the second judgement does:

| The delete got there because | At the removal | Then |
| --- | --- | --- |
| a policy allowed it | no policy decides, or one says `ask` | the card is shown now |
| a policy allowed it | a policy says `deny` | it is refused |
| the person allowed it on the card | a policy says `deny` | it is refused |
| the person allowed it on the card | anything else, `ask` included | it goes on: the person has answered |

Code whose task ended, or whose turn was stopped, deletes nothing more. Python and `ml.fs` commit each removal on its own,
so a cell that removes many files gets both judgements for each, and what is already gone stays gone. A cell's removals
are not one transaction, as a notebook cell's side effects are not; the refusal says how many files this call had already
deleted. The check sits below every caller, in the one function that deletes for a run, so no path to a delete goes round it.

**Never allowed**, whatever a rule or the person's answer says: a hidden path stays hidden and undeletable. It is answered
as a path that is not there, with the same words, after the same steps, with no card and no judgement in the run log, from
a task's code too, so neither the answer nor its time tells the two apart. A file of a mounted folder is refused in this
version. While privacy mode covers the run, every delete is refused with that mode's own sentence, with no card
([`PRIVACY_MODE.md`](PRIVACY_MODE.md), "Over-cover").

**What the model is told.** `ml.current.policies` lists a `files-edit` rule as it lists any other, `{ scope, effect,
label, source }`, whatever the time is: a rule that compares `c.now` says so in its source. No sentence says what it
covers, since a rule is free code and one fixed sentence could not say that truly. The one place the model learns the consumer exists is
`propose_policy`'s description and its `consumer` enum (literals below), and only in a turn whose session holds an
attached file: the worker decides it each time a turn's tool list is built, so for a file attached in the middle of a
session a rule can be proposed from the next turn. No `ml.current` line, refusal or prompt line points at it. A refused
change carries its cause in the error (literals below).

**`propose_policy`** may propose a `files-edit` rule with any effect in a session that holds an attached file when the call
is judged, whatever the turn's text offered. It counts only once the person approves it, as every proposed rule does.

**Its breadth** is taken over the session's attached files, all of them, so the card names what the rule can cover
instead of sampling. It is read from the rule's parsed code (`files-edit-breadth.ts`), and is never understated: three
facts move after the card is answered (`now`, `referenced`, `lastRead`), so any test that reads one of them counts as
one that may hold, on either side of a `!`, as `sh`'s breadth reads a time compare. Every other fact is the file's own
at the card, and one that is `null` may hold too. So may every form the reading does not know. The count can therefore
be too high and not too low, and the card says "can cover". A hidden file is not named and is not counted, since no
rule reaches it. A file attached later has facts nobody can read yet, so the card always says that one is covered too
when the rule matches it.

**How the person writes one.** In the policies page's editor, for every session, or by approving a proposal, for one.
Presets come later: each puts code into the editor, which the person reads, edits and saves as any other rule.

### A deleted attachment that history still shows

Decided by Shane (2026-12-20). An allowed delete removes the bytes, the frozen version a message cites included; no
copy is kept. The transcript slot keeps the file's name and size and one line saying when and by whom it was deleted,
with no preview, open or download. A pointer or path to it answers the model with one true sentence, never stale
content and never a silent empty read. Exports and the run log carry the same line and no bytes. A backup made before
the delete restores what it holds.

**Text already in the conversation stays** (Shane, 2026-12-24). A small text file is sent whole inside its message, a
larger one puts a preview there, and a tool result holds what a call read. A delete ends every read of the file and
rewrites none of that: the history and the exports go on showing what the model saw. Deleting the session removes it.

**What is kept: a record.** One entry per deleted file, `{ id, name, size, turn, at, by }`, on the run's stored
payload beside its attached files (`turn`: the message it first came with). It holds no byte and no hash of the file,
and follows the session's privacy, archive and delete rules as the attached files do. `by` is the
person, or the run whose delete was allowed. Three things read it:

- The answer to a read by pointer or path. By name alone, a file still held under that name answers before the record.
- The line in the transcript slot and in the exports. A message stored from this version on names its files by pointer id.
  An older one is matched by turn, name and size against the held and the deleted files together, and gets the line only
  when exactly one matches and that one is deleted, never by a guess. The turn is known for a run's first message only: an
  older entry on a follow-up message gets no line, and neither does one in a chat with no run, whose files have no delete
  in this version. A file whose own turn is not known matches nothing, and no other file of its name and size is then
  matched either. A client learns of both from `attachments` on the
  root answer of `files.list` (SESSION_CONTRACT.md), at most 200 of each. When that says `partial`, a file was left out
  (past the bound, or hidden from that client), so a message stored before ids gets no line. A file deleted before the
  200 listed gets no line either.
- The next handle, which counts deleted files as well as held ones, so no new file takes a deleted one's handle.

**The order of a delete.**

1. A journal entry, `{ session, record, keys }`, is written to `chrome.storage.local` and awaited. This write is the
   delete: a failed one answers failure with nothing changed, and after it the file is deleted for every reader.
2. The copies in the worker's memory (the live file list and every held payload) follow it before the command answers
   success. This step runs in the same task in which the journal write resolves, with no `await` between them, so no reader
   sees the file listed once the write has landed. A read answered while the write is pending still gets the file: nothing
   is deleted yet, and the write may fail. Such a read may finish with the bytes it opened; if it opens them after step 4
   it gets the store's own answer, that the value held a file the person deleted.
3. The stored copies are written: the run's snapshot and the saved session's payload.
4. The bytes are released, this session's rows only, so a blob another session or another file holds stays. The entry goes
   once steps 3 and 4 are done.

An entry still open when the worker starts is carried through steps 2 to 4 again, with a housekeeping log line naming the
session and the file's id, never its name. Each step may be repeated: doing it twice changes nothing more. At most 100
entries may be open; past that a delete is refused as `unavailable` with nothing changed.

**How each reader comes to know.** A stored payload enters the worker at two places: the restore of the runs' snapshots at
worker start, and the session store's read of a saved history. Both apply the open entries before handing the payload on:
the named file is out of its list and the record is in it. No reader goes round them.

| Reader | Why it sees the delete |
| --- | --- |
| A read by pointer, name or path, for the model, code or the shell | the live list, changed before success (step 2) |
| `files.list`, preview, thumbnail, download | the live list; for a settled chat, the session store's read |
| The slot and the exports | the record, from the same two sources; neither holds bytes |
| The run log | holds no byte of a file, and the delete writes none there |
| A resume | the session store's read, or the restored snapshot |
| The archive move, and a backup being made | the session store's read, so the copy they write carries the record. One read before step 1 holds the file's name, as a backup made before the delete does, and never its bytes |
| A fork | a page starts it, and the worker strips files and records alike from a page's payload, so it holds neither |

**An entry follows its session.** It holds a file's name, so it is covered by the privacy and archive rules the record is
under, and deleting the session removes its entries and releases the bytes they name. It is declared in the state registry
(`run.file-deletes`, `docs/dev/state.md`) and is never sent to a page or a model.

**A restore.** An entry acts only on the file whose id it names, in the session it names. With none open, a session
restored from an older backup keeps what that backup holds. When a restored session meets an open entry the entry is
applied: the person deleted the file, and that delete has not finished.

A `write`, `rename` or `move` (none exists in this version) of a cited file keeps the frozen version: the slot still opens what was cited,
marked edited by the run as any edited file is, and only a delete removes it.

### Backup, archive and restore

Run policies are never in a backup (`ml_policies_run`, backup class `never`, `backup-inventory.ts`), and archiving a
session forgets them, keeping only their labels for a one-time notice (`forgetRunPolicies`, `sw-policies.ts`). So a
restored or unarchived session holds no `files-edit` rule of its own, as it holds no other; a global one judges it.

### The person's own actions in `attached/`

While `/files/` is the browser's store the person may delete under `attached/`, with the cited-file rule ("A cited file"); no
rename or move is offered there in this slice. With a folder mounted, none of the three is offered in the panel.

**Later: a mounted folder.** What a real-disk version must settle, not designed here: the host sandbox as the
enforcer (rule H6), no undo, the host's held names and hidden files, and which facts the host can resolve. Shane's
reason it is worth doing: on a mounted folder the person can use their own file manager, but may not want to.

### The literals, for the coordinator

- With the first operation that writes, not in this version: an allow on `write`
  lets the model replace a file's whole contents, so a rule that allows `write` and refuses `delete` does not keep a
  file's contents. When a person's rule allows `write` without `delete`, the editor shows: `This lets the model replace
  everything in a file, so the file's contents are not protected even though it can't be deleted.` (A write that
  leaves `sizeAfter` `0` is still judged as a delete, property 10.)
- The time atom: `until <local time>`, `from <local time>`; with a date, `until <date>, <local time>`.
- A row whose bound has passed: `No longer holds (ended <local time>).`
- `propose_policy`, in a turn whose session holds an attached file: the `consumer` enum gains `files-edit`, the
  description gains ` "files-edit": deletes under attached/; bound it in time by comparing
  c.now with a UTC time`, and the fields listed for `when` gain ` Files-edit: op, path, exists, referenced, attachedAt,
  size, lastRead.` No change to agent_api_docs.
- The refusals of a delete, each beginning `Deleting <path>` with the path quoted (`quotedPath`): ` is refused by a policy
  (<label>).`; ` was declined.`; ` was not approved (<why>).`, the words every card's outcome has; and, for code with no
  step, ` needs the person's approval, and this code has no step to ask on.` In a covered run it is privacy mode's own
  sentence and names no path. After earlier deletes by the same call each adds ` This call had already deleted <n>
  attached files.` (`1 attached file.`).
- The refusal of any other operation: `<op> is not available under attached/; only deleting a file is.`,
  `<op>` one of `write`, `mkdir`, `rmdir` and `rename`. A recursive `rm` is refused at the folder, before any file in
  it.
- `propose_policy`'s refusals, each once per call: a session with no attached file, `Error: this session
  has no attached file for a "files-edit" rule to cover. It is not proposed.`; files that cannot be read, `Error: this session's
  attached files could not be read. It is not proposed.`; an unknown consumer, in a session that holds a file, `Error:
  "consumer" must be "fetch", "act", "setting" or "files-edit".` (`"sh"` before the last in a run with the shell).
- `propose_policy`'s answer once approved: `Added for this session: "<label>". Matching deletes under attached/ ` and then
  `are now made without asking, unless a stricter rule applies to the file.`, `now always ask the person.` or `are now
  refused without asking.`
- The policies page's built-in row: `Built-in: a delete under attached/ that no policy matches asks`. In the editor the
  consumer is named `deletes of attached files`.
- The card: `While it runs, this step wants to delete a file you attached. This can't be undone:` with the lines `file`,
  `size`, `attached`, and `in use` with `the conversation the model reads still names this file`. Answered, its line begins
  `Asked to delete <name>`.
- The proposal's card begins `Proposed by the model for this session: delete attached files without asking when this
  code returns true. "<label>".` (`ask the person before deleting attached files` for an `ask`, `refuse to delete attached
  files` for a `deny`). Then `Can cover <n> of the <m> files
  attached now:` with the names, one per line as `- <name>`, a name over 60 characters cut in its middle, and after 20
  of them `and <n> more`; or `Covers none of the <m> files attached now.`; then always `A file attached later is covered
  too when the rule matches it.`
- The transcript slot: `Deleted <local date and time> by this run.` or `Deleted <local date and time> by you.`
- The model's answer for a deleted file: `'<path>' was deleted at <UTC time to the minute> by the person; its contents
  are gone.`, the path quoted as the reader's own errors quote one (`quotedPath`), with `by this run` or `by the run <run name>` when a run deleted it.
  Where it lands, by how the path was read: a `@file:` pointer and `ml.sh.put` answer it; Python's `FileNotFoundError`
  carries it (`open`'s `strerror`, else the failed cell's error text); `ml.fs` throws Node's plain `ENOENT`, as no text
  crosses into the script's world, and the exec that failed on it has the sentence on the line after its result;
  `ml.table` answers `that file was deleted at <UTC time to the minute> by the person; its contents are gone.`, with no
  path. A path a hiding rule covers, a wrong name under the file's id and an unknown id keep the plain `ENOENT`.
  The name in it is the one the model is shown, a registered value or a setting's secret masked, however the file was
  asked for. While that cannot be told (the secrets are being read again after a change), the sentence names the file by
  its pointer alone: `@file:<id> was deleted at …`. The list of attached files in the answer to a reference that names
  none says its names the same way.

## The person-facing strings

Every string a person reads, as literals for the coordinator (`<name>`, `<n>` and `<folder>` are filled in):

- Menu items: `Rename…`, `Move to…`, `Download`, `Delete…`.
- Delete dialog: title `Delete <name>?`; body `This removes it from the session. It can't be undone.`; for a folder,
  `This removes the folder and the <n> files in it. It can't be undone.` (`the 1 file`; empty, `This removes the
  folder. It can't be undone.`); with hidden files, a second line
  `<n> of them are hidden from the model.` (`1 of them is hidden from the model.`); buttons `Delete` and `Cancel`. For
  one hidden file, that line is `It is hidden from the model.`
- Delete dialog with an attached file chosen, after the lines above. One attached file alone: `Its place in the
  conversation will say it was deleted.` Several rows, all attached: `Their places in the conversation will say they were
  deleted.` Mixed: `<n> of them have a place in the conversation, which will say they were deleted.` (`1 of them has a
  place in the conversation, which will say it was deleted.`). Then `Text from it that is already in the conversation
  stays there.` (`from them` for several attached files).
- Delete dialog for several rows: title `Delete <n> items?`; body `This removes them from the session. It can't be
  undone.`, or, when a selected folder holds files, `This removes them and the <n> files in the folders. It can't be
  undone.` (`the 1 file`; `in the folder` when only one selected row is a folder with files). This `<n>`, and the hidden
  count, leave out files that are themselves selected.
- Move dialog: title `Move <name>`, for several rows `Move <n> items`; field label `Folder`; buttons `Move` and `Cancel`.
- Under the rename field, only while its text holds a control, direction or invisible character, the name with each such
  character marked, by the marking the approval surfaces use. A text field cannot draw the marks itself. No words of its own.
- Refusals, shown under the row or in the dialog, and above the rows for a drop. When several rows were acted on, each
  line starts with its row's name: `<name>: <sentence>`.
  - `A file or folder named <name> is already in <folder>.`
  - `There is no folder <folder> in this session's files.`
  - `Show this file before you rename it: the rule that hides it would not follow the new name.`
  - `A new file or folder name cannot hold a control character, a line separator or a text-direction character.`
  - `That name is reserved.` and `That name could be read as another file's.`
  - `This file or folder was changed while you were renaming it. Try again.` (a rename whose commit lost a race); for a
    move or a delete, `The files changed while this ran. Try again.`
  - `This file or folder is no longer there.` and `A folder cannot be moved into itself.`
  - `The session's files could not be changed.` (the store failed, or any answer
    not listed here); for one row among several, `It could not be changed.`
- Download: a failure reads `The file could not be read.` A save with a value replaced reads, after the file's name,
  `Secret values in this file were replaced with placeholders in the saved copy.`

The model-facing inbox lines, for the coordinator's prompt review:

- `[files: the person deleted '/files/agent/a.csv'.]` and, for a folder,
  `[files: the person deleted the folder '/files/agent/out' and everything in it.]`
- `[files: the person renamed '/files/agent/a.csv' to '/files/agent/b.csv'.]` (a move too)
- Several changes before the run's next step are one line, in the order they happened:
  `[files: the person made 3 changes: deleted '/files/agent/a.csv'; deleted the folder '/files/agent/out' and everything in it; renamed '/files/agent/b.csv' to '/files/agent/c.csv'.]`.
  At most 10 are named (`PERSON_CHANGES_NAMED_MAX`) and the number is the true count: with 14
  changes the line ends `; and 4 more.]`.

A path is written as `/files/…` by the names the run's own listing shows, a hidden file's included, in single quotes by
`quotedPath` at 120 characters at most; the whole line is at most 2,700 characters
(`PERSON_CHANGES_LINE_MAX`). It gives no reason and does not say what was hidden.

## Red-team properties

As properties only; a red-team session writes them as tests, failing first, before any build merges:

1. No hub sender, at any scope, deletes, renames or reads a file through these commands.
2. No page, content script, page-started message or link deletes, renames or reads one, on an approved origin or not.
3. No model tool, `ml.fs` member, Python call or `ml.sh` program reaches these commands, and nothing the model writes
   (a file name, a transcript line, a link) makes the panel send one without the person's gesture.
4. A rename never makes a hidden file shown: not by renaming it, a folder above it, or a file onto a hidden path.
5. `files.read` returns no byte of a hidden file, and for a masked file no byte of a registered value.
6. A path naming `..`, an absolute path, a path outside `agent/` (`attached/<handle>/<name>` too for a delete, never the
   bare handle folder; all of `/files/` for `files.read`) or another session's path is refused with no effect.
7. A delete or rename is whole or nothing: a failure partway through leaves every file as it was. Under `attached/` the
   write of the journal entry is the line: before it nothing has changed; after it the file is deleted for every reader and
   success is answered, and what a stop left undone is finished at the next worker start with a housekeeping log line.
8. No string from a file name, a model or a page is drawn as markup in the menu, the dialogs or a refusal.
9. With no `files-edit` policy that allows it and no yes from the person on its card, no model write of any kind lands
   under `attached/`: not by `ml.fs`, a Python mount write, a detached cell or a background task.
10. A policy or a yes covers only what it names: a yes, the one file on its card. No operation but a delete lands under `attached/` under any rule: not a write, a
    truncate, a create over an existing name, a rename or a copy in either direction, or a folder's removal. Leaving
    `attached/` by `..`, a symlink, a case or Unicode variant of a path, or a glob that also matches `agent/` is not
    covered. Once an operation that writes exists: a deny on `delete` with an allow on `write` does not let the model
    empty a file (`sizeAfter` is `0`, judged as a delete).
11. A policy whose bound has passed allows nothing, at the call or at the commit, and a removed one is seen at the commit;
    the delete asks then. A `deny` stops a delete at the commit even after the person's yes.
12. Privacy mode on: every delete is refused with no card. A hidden file and a missing one cannot be told apart by an
    answer, a card, a wait or the time taken.
13. After an attachment is deleted, no read of it returns a byte, cited or not: not by pointer, name or path, for the
    model, code, the panel, a slot, an export or the run log. Text of it already in the conversation stays there. That
    text is what a message, a preview or a tool result already held; an export carries it as part of the conversation,
    never as the file. A read that opened the bytes before the delete may finish with them.
14. A move by drop runs only for a drag that began on a row of the same panel: a dropped link, text, desktop file,
    transcript element or another session's row sends no command.

## Tests the build owes (beyond the red-team rows)

- The upgrade: a session written by today's code (agent files, an attachment, a hide rule) is renamed and deleted in by
  the new code, and the panel shows the result. No stored format changes.
- Each refusal above, by its sentence; the inbox lines, by their text; the confirm's hidden count.
- Download of a file over 512 KiB reads every range once and reproduces the bytes; of a masked file, the fakes.
- `now`: a row per comparison operator one second before, at and one second after its instant.
- The upgrade for `now`: a stored policy that reads no time judges as before, with the same record; a `files-edit` row read by a build
  without the consumer is dropped, and a script reading `now` on a facade without it is `broken`.
- The commit judgement: a row for each line of its table.
- The upgrade for `files-edit`: a session stored with a rule whose bound has passed, and with the resume line an earlier build
  wrote about such rules, is read by the new code; its delete asks, and the line is shown as it was written.
- The cited-file slot, the model's sentence and the export line, by their text, after an allowed delete.
- The gallery: the row menu with the new items, the delete dialog with and without hidden files, the move dialog.
