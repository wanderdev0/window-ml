# Spec (proposed): links to a setting or a chat page view

**Status: proposed 2026-11-13; slice 1 built 2026-11-13** (the panel's addresses in the sidebar and the DevTools
panel: the place table, `data-setting` rows, the renderer, `openAddress`; `docs/dev/sidebar.md`, "Links to a setting
in model text"), on the extension's chat page (the panel's addresses from its hash and from a link in a reply), and
on the HUD card, through the worker's `OPEN_CHAT_PAGE`. Not built: session, search and attention addresses, the web
and phone chat pages and the exports' text. **Slice 2 proposed 2026-12-20** (Shane, calm-chat-motion): a session
link that opens from the sidebar, and a link to the tab a session is on ("Slice 2" below).
From Shane's words in the calm-chat-motion session (2026-11-13), handed to the settings-specs lane by the
policies/python/desktop/manifests coordinator. Ruled by the coordinator on
2026-11-13, pending Shane: a spec of its own, one parser for hashes and links, a button and never an `<a href>`, and
an address in the grammar for the DevTools panel's tabs with no URL of its own; the rest is open. A companion to
docs/spec/MODEL_SETTINGS.md (proposed in #1793, the same lane), which a link does not depend on.

Shane: "being able to provide the user with a clickable link to a setting or to the Chat UI page, since those have a
canonical URL."

**Why a spec of its own, not a section of [`CHAT_PAGE.md`](CHAT_PAGE.md).** A link is written by the model once and
drawn on every surface a transcript is drawn on: the overlay sidebar, the DevTools panel, the chat page in the
extension, the chat page's web and phone builds, and the exports. The chat page's routes are one of its inputs, and the
changes to them proposed here are the chat-page lane's to make (`src/chat/route.ts`, "Owners" below).

## What exists today

- **The chat page has hash routes**, parsed and written in `src/chat/route.ts`: `#/s/<runtime:hash>`,
  `#/s/<runtime:hash>/summary[/<tab>]` (the session's summary page on a tab), `#/s/<runtime:hash>/step/<n>` (the session
  at one step; a page address only, never a link's), `#/search`, `#/attention`,
  `#/tasks[/<status>]` (the background-task page, one status preset), `#/settings`, `#/settings/<tab>` for the tabs `page | runtimes | devices | extension |
  housekeeping`, and one anchor, `#/settings/extension/backup` (`src/chat/settings-page.tsx`). Anything the parser does
  not know opens the list, never an error. The popup's `openChat(hash)` (`src/popup/settings.tsx`) opens or focuses the page at
  a hash.
- **The DevTools Settings panel has no address.** Its view is an in-memory signal (`view` in `src/sidebar/store.ts`),
  its tabs (`connection | models | appearance | advanced | permissions`, `SETTINGS_TABS` in
  `src/sidebar/settings/settings.tsx`) and collapsible sections (`Section({ id })`, ids unique across tabs) are
  signals too; nothing in `src/sidebar/` reads or writes `location.hash`. What it has is
  `showSettingsSection(tab, section, targetId?)`, which the chat page's `backup` anchor calls.
- **No setting row has an address.** No control in the panel has a DOM id; the one scroll target is the Backup block
  (`set-backup`, `BACKUP_BLOCK_ID`).
- **A "find this setting" service already exists on every surface**: `services().findSetting(query)`
  (`src/sidebar/services.ts`), implemented for the sidebar and the DevTools panel (`src/sidebar/services-ext.ts`:
  Settings, filtered by the query) and for the chat page (`src/chat-ext.tsx`: Settings → Extension, filtered, and
  through `ChatExtras.findSetting(runtime, query)` for a named runtime). The spend chip and the attention list use it.
- **The transcript links only `http(s)` destinations.** `markdown()` (`src/sidebar/format.ts`) turns
  `[text](https://…)` into a link with its destination as the tip, and leaves every other destination as text. A
  `chrome-extension://<id>/chat.html#/…` link would show as text, and the model cannot know the install's id anyway.
- **The model's in-run link form already exists for pointers**: `[label](@tool:<id>)` becomes a button that goes to the
  step (`src/sidebar/transcript/prose.tsx`, `splitProse`), and an unresolved one renders as its label.

## The rule

1. **A link opens a view for the person. It never acts.** The grammar has no verb: no address starts, resumes, steers
   or cancels a run, changes a setting, answers a card, or fills in a field. There are no query parameters.
2. **A link never targets a run on a page we own** (AGENTS.md: "A run never starts on a page WE own"). Opening a
   session's view shows its transcript; it does not resume the session, and sending from there is the person's act on
   that view, as it is today.
3. **The model writes one form, and the surface resolves it.** The model never writes a `chrome-extension://` URL, an
   extension id or a hash of its own surface.
4. **A link is never an `<a href>`.** It renders as an inline element with the button role that calls the surface's
   service, so no destination a model or a page wrote reaches the browser as a navigation. It carries no `href`, no
   `target` and no attribute a browser navigates by, and it sits inside no `<a>`. The built form is
   `<span role="button" tabindex="0">`: not a `<button>`, because a browser lays one out as a single box and a long label
   would not wrap with its sentence. Enter and Space do what a click does, at the moments a native button acts: Enter as
   the key goes down, Space as it comes up, and only if it went down on the same link and the focus stayed there. Space
   does not scroll the page. A key held down acts once.

## The form the model writes

A Markdown link whose destination starts `window-ml:`, followed by an address:

```text
[Backup and restore](window-ml:settings/extension/backup)
[Programs (ml.sh)](window-ml:settings/extension/advanced/shell)
[Auto-approve read-only surveys](window-ml:setting/autoApproveReadonly)
[this session in the chat page](window-ml:s/local:3fa91c2e)
[the search page](window-ml:search)
```

`window-ml:` is a marker, not a URL scheme: nothing registers it, and the renderer is the only thing that reads it. It
is told apart from an `@tool:` pointer by shape, as the pointer forms are from each other (`docs/dev/pointers.md`).

## Addresses

| Address | Opens | Today |
| --- | --- | --- |
| `s/<runtime:hash>` | the session's view | the chat page's `#/s/…` |
| `s/<runtime:hash>/summary[/<tab>]` | the session's view with its summary page open on a tab (`usage`, `resources`, `files`, `access`, `tasks`; none is the summary tab). A stored or shared `…/summary/resources` from before the usage tab was split out still opens Resources, the machine's panel; the usage chart it also held is at `…/summary/usage` | the chat page's `#/s/…/summary/…`; `parseViewAddress` (`src/link-address.ts`), where an unknown tab is no link; no click resolves it yet |
| `s/<runtime:hash>/tab` | switches to the browser tab that session is on now (slice 2) | not parsed yet |
| `search`, `attention` | the search page, the attention list | the chat page's routes |
| `tasks[/<status>]` | the background-task page (CHAT_PAGE.md, "Background tasks"), with one status filter preset (`running`, `done`, `failed`, `cancelled`, `orphaned`) | `#/tasks`; `parseViewAddress`, where an unknown status is no link; no click resolves it yet |
| `settings` | Settings | `#/settings` |
| `settings/<tab>` | a tab of the chat page's Settings (`page`, `runtimes`, `devices`, `extension`, `housekeeping`) | `#/settings/<tab>` |
| `settings/extension/backup` | Backup and restore | the one anchor |
| `settings/extension/<panelTab>` | a tab of the extension's settings view (`connection`, `models`, `appearance`, `advanced`, `permissions`) | parsed (`route.ts`) |
| `settings/extension/<panelTab>/<section>` | that tab with the section open and scrolled to (`advanced/shell`, `permissions/policies`) | parsed (`route.ts`, from `PANEL_LAYOUT`); `showSettingsSection` exists |
| `setting/<key>` | the row of one setting, by its config key: its tab, its section open, the row scrolled to and marked | parsed (`route.ts`), a key with a row (`SETTING_PLACES`) |

The address grammar is the chat page's, minus the leading `#/`, plus the two new forms. One parser serves both:
`parseRoute` grows the panel tab and section, and a `window-ml:` destination is parsed by the same function, so a hash
and a link cannot disagree about what an address means. `backup` stays an alias of `appearance/storage` with the
Backup block as its target, so the existing link keeps working; no panel tab is named `backup`, so the third part is
unambiguous.

**The DevTools panel's tabs get an address in the grammar, not a URL of the panel's own** (the coordinator's "may need
an address", answered as a proposal). The panel's URL is never seen by the person and is not something they can
bookmark or share; what a link needs is a name the renderer can resolve, which the grammar gives. On the chat page in
the extension the same address is also a real hash (`#/settings/extension/advanced/shell`), because the chat page's
Extension tab draws the same settings view.

**A setting's address is its config key**, the name the model already reads (`ml.settings()` in
MODEL_SETTINGS.md, #1793, or `ml.config()`). To resolve it, each row of the panel carries
`data-setting="<key>"`, and a table beside `DEFAULT_CONFIG` names each key's tab and section. A test enumerates
`DEFAULT_CONFIG` and fails on a key with a panel control and no place, or a place whose row does not carry the key
(AGENTS.md: enumerate, do not sample). A key with no control (today `ocrNumCtx`) has no place, so no address, and
its link renders as text: the parser accepts exactly the keys with a place (`SETTING_PLACES`). A link to a secret's
row (`setting/apiKey`) is allowed: it opens the row, never reads the value, and "set your API key here" is exactly the
help Shane asked for.

## What a click does, by surface

Each surface implements one new service, `services().openAddress(route)`, beside `findSetting`; the transcript code
calls only the service (the sidebar trap: session views call `services()`, never `chrome.*`).

| Surface | A settings address | A session, search or attention address |
| --- | --- | --- |
| Overlay sidebar, DevTools panel | the panel's own Settings view, through `showSettingsSection`; a setting's row scrolled to and marked | opens the chat page, or focuses it where it is open, at the hash: the popup's `openChat`, moved to where the sidebar can call it through the worker (an extension-page message, never in `HANDLE_MAP`) |
| HUD card (the Commander's) | opens the chat page, or focuses it, at the address's hash (Shane, 2026-11-13: the chat page's Settings, not the sidebar), through the worker's `OPEN_CHAT_PAGE` | the same |
| Chat page, in the extension | the hash, set in place; the page reads it on `hashchange` as today | the hash, in place |
| Chat page, web and phone builds | the session's runtime's settings, through `ChatExtras.findSetting`'s runtime argument, where that runtime reports `localSettings` and this device can draw them; otherwise the link renders as text with a tip naming where it lives | the hash, in place |
| Exports (Markdown, PDF, JSON) | text: the label and where it is (`Backup and restore (Settings → Storage)`); the raw link in the raw view | text: the label |

A setting link in a session belongs to the RUNTIME the session runs on: on a phone, `setting/cdp` in a session of the
browser at home names that browser's setting, not the phone's. A device that cannot draw that runtime's settings
renders it as text.

**An address that does not resolve renders as its label**, plainly, as an unresolved `@tool:` pointer does: the model
naming a section that is not there is shown as what it wrote, not as a link to the list. (A typed or old HASH still
opens the list, as today; the difference is that a hash is a place the person went to, a link is a claim the model
made.)

**The tip says where it goes**, from the resolved address, never from the label: `Opens Settings → Advanced → Programs
(ml.sh)`, `Opens this session in the chat page`. Link text and destination are the two things Markdown lets disagree
(`linkTip`'s reason), and here the destination is a view, so the tip names the view.

## How the model learns the form

The `agent_api_docs` tool gets a `links` topic: the form, the address table, and one line per setting key with its
label and place, generated from the table the class test checks. The system prompt adds one sentence naming the form
(`LINKS_CLAUSE`, after the self-introspection clause, only where `agent_api_docs` is in the toolset): "To point the
person at one of the extension's settings, link it as `[label](window-ml:setting/<key>)`; `agent_api_docs` lists the
keys." Every token there is paid on every turn (`docs/spec/PROMPT_BUDGET.md`), so whether it earns its cost was open
question 1; measured, it does (below), and it ships on (Shane, 2026-11-13).

## Threat model

Who writes the link is the model, and what the model writes can come from a page it read. What a link can do is open a
view; so the questions are what opening can cost, and whether the form leaks into anything that acts.

1. **A page making the model link somewhere.** The worst a link does is open Settings at a section or a session's view:
   it changes nothing, and the tip names the place. A link to Permissions → "Sites that approve their own actions" is
   a social-engineering aid, no more than the model's own text saying "go to Settings → Permissions" is today. A link
   to the API key's row (`setting/apiKey`) is the same aid as the text "paste your key in Settings" and no more: the
   row shows the person a field and reads nothing back to the model.
2. **A link that acts.** Ruled out by the grammar (rule 1): the parser accepts only the addresses above and returns a
   `Route`, which has no field that acts.
3. **A destination reaching the browser.** A `window-ml:` link has the button role and is never an `<a href>` (rule 4); a destination
   that is not `http(s)` or `window-ml:` stays text, as today (`javascript:`, `data:`, `chrome-extension:`,
   `chrome:`).
4. **A page using the form itself.** A link is drawn only in the extension's own transcript views, from the model's
   text; a page's DOM never gets one. The extension-page message the HUD card uses to open the chat page
   (`OPEN_CHAT_PAGE`) is not page-started and is not in `HANDLE_MAP`, and the worker refuses it from anything but an
   extension page, so a page cannot open the chat page or Settings through it. Its URL is `chat.html` and the hash of
   an address a link resolves, never one the sender sends.
   The reverse holds too: page text enters the transcript through tool results (a fetched page, a DOM read, a Python
   `print`) and through the model quoting it, so **a `window-ml:` link is resolved only in the model's own prose**. In
   a tool result, an output cell, a quoted block, a code span or fence, or anything else that came from a tool or a
   page, it stays text. The renderer that draws tool output never calls the link resolver; only `Prose`, over the
   model's reply, does, and a `>` quote inside that reply is text too.
5. **Another session's view.** `s/<runtime:hash>` opens only a session the viewing surface already lists; one it does
   not renders as text. This covers the summary form too (`s/<runtime:hash>/summary[/<tab>]`): a session the surface
   does not list opens no summary. The link reveals nothing the model did not already write. The key is ONE segment
   of the address (a key holding a `/` is written `%2F`, as `formatRoute` writes it), and whatever splits it into
   runtime and hash splits on the LAST `:` (AGENTS.md, the sidebar trap), since a runtime id may itself contain one.
   A link to the tasks page or a summary tab opens a view only: neither cancels a task.

**Red-team rows**: a `window-ml:` destination
yielding an `<a href>` anywhere in the transcript, the sidebar, the chat page or an export; any address with a query or
a fragment parsing to anything but text; a page reaching the open-the-chat-page message; an address starting,
resuming or sending in a session; a tool result, an output cell or a quote containing `[x](window-ml:setting/apiKey)`
rendering as anything but text. Ruled by the coordinator (pending Shane): no separate red-team pass for this spec,
since a link adds no agent tool, no `ml.*` member and no page-started message. These rows are the builder's
checklist, landing in the builder's PR as its own file (rule 10).

## Slice 2: a session link from the sidebar, and the tab a session is on

**Status: proposed 2026-12-20, not built.** From Shane in the calm-chat-motion session: the model already links a
website and a setting; it should also link the person's own sessions, and the tab it is on.

**Session links open from the sidebar and the DevTools panel.** The table above already gives the click (the chat
page at the session's hash, through `OPEN_CHAT_PAGE`); this slice builds it, for `s/<runtime:hash>` and its summary
form. Rule 5 holds unchanged: a session the surface does not list renders as its label.

**A tab is addressed through its session, never by a tab id.** `s/<runtime:hash>/tab` means "the tab that session is
on", looked up when the person clicks. Chrome's tab ids start again at every browser start, so an id written into a
transcript would, after a restart, name some unrelated tab; a session outlives that, and so does its address. The model
needs no tab id, and none reaches the transcript.

A click asks the worker, through an extension-page message (never in `HANDLE_MAP`, refused from anything but an
extension page), to switch to the tab the session is bound to, with its window: the existing `focusTab`. It is the
same act as the person clicking the tab in the tab strip, and nothing else: no navigation, no reload of our own, no
run started or resumed. A discarded tab reloads when switched to, as it does for the person's own click; that is
Chrome's, not ours.

The link renders as its label, plainly, when:

- the surface does not list the session (rule 5);
- the session runs on another runtime: the tab is in that browser, not this one (on the phone every `/tab` link is
  text, with the tip naming the runtime it lives on);
- the session has no tab (a run with no tab), or its tab has closed;
- the tab is hidden from the person: in no window of theirs (the offscreen document, a tab the extension holds out of
  sight). What else counts as hidden is open question 4.

The resolution is at click time as well as at render time: a tab that closed after the link was drawn makes the click
do nothing but say so, in the tip's place ("That tab is closed").

**The tip names the place, never the page:** "Switches to the tab this session is on". It carries no title and no
URL, so it cannot show a page privacy mode covers (`docs/spec/PRIVACY_MODE.md`), and it carries no page text, so
`cursorTipPlain` is not needed for it. A click on a session whose tab privacy mode covers still switches to it: the
tab is the person's, and switching shows them their own tab, which reaches neither the model nor a hub.

**How the model learns its session's address.** The `links` topic of `agent_api_docs` names the run's own session
address and its `/tab` form, filled in per call. It names no other session. Linking to the person's OTHER sessions
needs the model to read a list of them, a separate primitive with its own spec and red-team pass: a page the model
reads could ask it to repeat other sessions' titles. Until then, the model links only a session whose address it was
given (its own, a fork it made).

**Red-team rows** (the builder's checklist, as above): a `/tab` link to a session the surface does not list renders
as text; a tip that contains a title or a URL; a click that navigates, reloads or starts anything; the switch message
answered for a page; `[x](window-ml:s/local:<hash>/tab)` in a tool result, an output cell or a quote rendering as
anything but text; an address with a tab id in it (`s/<key>/tab/123`) parsing to anything.

**Tests**: `parseRoute`/`formatRoute` round-trip the `/tab` form; each text case above, with its fixture; the click
asks for the session's tab, not a remembered id (the session rebound to another tab between render and click switches
to the new one); the upgrade: an older build shows a `/tab` link as its label.

## Opening the chat page at a file (a click, not an address)

**Built 2026-12-22** (Shane: a Cmd-click on a file from DevTools or the overlay sidebar opens the chat page at the
file). The DevTools panel and the overlay sidebar have no files panel, so the gesture on an edits row's file name
opens the chat page at that session, with its files panel at that file. On the chat page the same gesture opens the
panel in place, as before.

**It is not an address.** The grammar above gains nothing: `s/<runtime:hash>/file/<path>` in a reply stays a plain
label, and typed by hand it opens the session only. A model can write a link that names a file of its own session
(slice 4a). Only a person's click opens it, and it opens only what the person's own files panel opens.

**The path is never in a URL.** The worker opens or focuses the chat page at `#/s/<runtime:hash>` and holds
`{ hash, path }` in memory, keyed by the tab it opened. It sends one `file` frame on that tab's `ml-sessions` port:
at once if the port is attached (a chat page already open at that session gets it with its address unchanged),
otherwise when it attaches. The target is dropped once sent, or when the tab closes. If the worker is evicted before
that, the page opens at the session with no file and no error.

- **Who asks**: `OPEN_CHAT_PAGE` with `file: { hash, path }`, from an extension page only; it is not in `HANDLE_MAP`.
  The worker refuses a malformed `file`, a hash its session index does not hold, and `file` together with `address`.
  A refusal opens nothing, not even the bare chat page. One case is refused for now: a chat a page built is listed
  under its origin's own key, and the sidebar in that tab knows it by the page's name for it, which is not a session
  this browser lists. The click then does nothing.
- **Who sends the frame**: only the worker, only to the chat page's own port in the tab it opened. Another tab, the
  sidebar and the DevTools panel get none, and their ports do not use the target up. No hub and no web-build host
  sends the frame. The client takes it only where the chat page's extension entry asked for it, and ignores it
  anywhere else, or when it is malformed.
- **What the frame does**: what the same click does on the chat page. The path is plain data, looked up in the
  session's own file list: the file's row is marked and its preview opens. Nothing is downloaded, and nothing is
  returned to a page, a run or a model.
- **Where no preview opens**, the panel says why, in the words `GO_TO_SENTENCE` holds (`src/chat/files-rows.tsx`). The
  person sees hidden names in their own panel, so a hidden file and a missing one differ:
  - hidden from the model: its row is marked, with the hidden mark, whose tip is `Hidden from the model`; nothing of
    the file is read;
  - not there: `No file named <name> is listed here.`;
  - a name two entries of the folder share: `Two files share the name <name>; open the folder to choose.`
- **A click from a tab privacy mode covers is not refused** (the coordinator's ruling, 2026-12-22, Shane may
  override). The worker reads nothing of the sender's tab for it: no URL, title or tab id reaches the opened address
  or a stored record.

## Slice 3: a link to an earlier answer in the same session

**Status: proposed and accepted 2026-12-21 (the coordinator, from Shane's request in the calm-chat-motion session);
built in the PR that adds this section.** Not part of the `window-ml:` grammar: it names no view, and it means nothing
outside the transcript it is written in.

**The form.** `[label](msg:-N)`, where N is a whole number from 1 to 999 written without a leading zero, the target
matching `^msg:-([1-9][0-9]{0,2})$` whole. Anything else (`msg:-0`, `msg:-01`, `msg:-1000`, `msg:1`, `msg:-1x`, a
session hash in front of the count) is not the form and stays the text it was written as. The message keeps the text
exactly as the model wrote it: nothing is minted, stored or rewritten.

**What N counts.** `msg:-N` is the Nth FINAL MESSAGE before the linking message's own position in its own session's
log. A final message is a chat reply, or the answer that ends an agent turn (an entry of the run's answers). A turn
that ended with no final message (failed, cancelled, stopped at its step cap, ended by a page crash) contributes
nothing, and neither does a steer. Positions are the
session's history positions (SESSION_CONTRACT.md, "session.backfill"), one numbering in the live store, the archive
and a hub's backfill, so a session counts the same events wherever it is read.

**A drawn link's target never changes.** The count runs back from the linking message's own position, which later
events do not move, so a reply that is still streaming and a reply read a year later name the same answer. While a
reply streams, the form is text until its closing `)` arrives.

**Where it is drawn.** Only in an assistant's free message (a chat reply or an agent's answer) inside the transcript
body of that message's own session: the renderer is given the option only there, as it is given the `window-ml:` one
(threat 4 above). Prose beside an agent's steps keeps the form as text, as it does a `window-ml:` link. In a `>` quote inside that message, in inline code, and everywhere else a message's
text is drawn (a user message, a page's text, a tool's arguments or output, a session list's preview, a title, a
notification, the task feed, the event lane, a tooltip), it stays the text it was written as. The label is drawn as
text: no link, `window-ml:` link or image inside it.

**When the target is missing.** A count that reaches the start of the session's log (position 0, which in a fork is
the fork's own first event: a fork's log does not hold its parent's answers) before N final messages draws as text.
The one exception is history not loaded yet: when the count reaches the oldest loaded event and the transcript can
still page back (a long session drawn from its end, an archived or relayed one), the link is drawn and resolved on
click, and it may end in the "gone" notice when paging back finds no such answer.

**What a click does.** It scrolls the transcript to the answer, through `reveal`, and nothing else. It loads only what
the transcript's own paging would load, never leaves the session, and under privacy mode shows nothing the transcript
hides. `msg:` reaches no URL handling: no click, middle-click or modifier-click on it navigates or opens anything, on
any surface, with or without the option.

**Exports** (Markdown and JSON) keep `[label](msg:-N)` byte for byte.

**How the model learns it.** `MSG_LINKS_CLAUSE` (`src/agent/prompts.ts`), its own sentence after the settings-link
one, in every agent run's default prompt (not gated on `agent_api_docs`: it names no keys), on unless a bench build
defines `__ML_MSG_LINKS_SENTENCE__` as `"off"`. The wording is the coordinator's (PROMPT_BUDGET.md lists its cost).

**Known limits, in plain words.**

- After a compaction, or in a fork, the model may count answers it remembers that this log does not hold. The link
  then draws as text, or lands on a different answer than the one it meant.
- Chat models are not told the form in this slice: a chat has no system prompt of ours. A chat reply that writes the
  form anyway is drawn the same way.
- An older reply that happens to contain the form is drawn as a link by a build with this slice.
- While a run streams, its prose and its answer share one bubble, so a form in mid-run prose can draw as a link and
  become text when the step settles. A click on it in that window only scrolls.

## Slice 4a: a link to a file of the same session

**Status: built (`src/sidebar/transcript/file-links.ts`); accepted 2026-12-22 (the coordinator).** Like `msg:-N` it is not
part of the `window-ml:` grammar: it names no view, and it means nothing outside the session it is written in.

**The form.** `[label](/files/agent/<name>)` or `[label](/files/attached/<name>)`, with folders between if there are any.
The path is always in the message's own session: the form has no place for a session, a runtime or a folder on disk. A
target that breaks any rule below is not the form, and stays the text it was written as.

- **As written**: it starts with exactly `/files/agent/` or `/files/attached/`, those characters unescaped. It holds no
  whitespace and no `(` or `)`; a name with one writes it as `%20`, `%28` or `%29`. Every other character the rules
  below do not refuse is an ordinary character of a name, written raw or escaped: `?`, `#`, `"`, `'`, `<`, `>` and `&`
  among them. Drawing escapes the path, so none of them can end an attribute or start a tag. A reply's code spans and
  math are read before its links, so a target one is drawn inside (a pair of backticks or of `$`) stays text: `%60`, `%24`.
- **Length**: at most 4096 UTF-16 code units (a JavaScript string's `length`, so an astral character counts as two). It
  is counted on the whole target as written, prefix included, before any escape is decoded.
- **Escapes**: the target is split at its `/` characters first, then each segment is percent-decoded once, as UTF-8. A
  malformed escape is not the form. So an escape never makes a separator: `%2F` decodes to a `/` inside a segment, which
  is refused, and `%252F` decodes to the three characters `%2F`, which name a file called exactly that.
- **Each decoded segment**: not empty, not `.` or `..`, with no whitespace (what JavaScript's `trim` removes) at its own
  start or end, and holding no `/`, backslash, control character, line or paragraph separator, or character that draws nothing or changes the
  direction of the text around it (`INVISIBLE`, `src/agent/security.ts`). So `a%20b.txt` is a name, and `%20x` and `x%20`
  are not the form in any segment, a folder's included: in the tip they would look like `x`. A target that ends in `/`
  names a folder and is not the form.

**Where it is drawn.** Exactly where a `msg:-N` link is, and with the same label rules. It has the button role (rule 4) and
is never an `<a>`, and it is text until its closing `)` arrives. A surface that can open no files panel draws the label alone. Drawing asks
for nothing: whether the file exists is not looked up, and the link looks the same either way.

**The tip** is the decoded path that opens, `/files/` included, set as text. The label is the model's and can name a
different file. With a pointer the tip shows the real path first; on touch the real name is seen only after the tap, on
the marked row and in the preview.

**What a click does.** What opening that file's own row does in the files panel (a double click, or a tap on touch), and
never more: on the chat page the panel opens at the file, and in the DevTools panel and the sidebar the chat page opens
at it ("Opening the chat page at a file", above, a tab privacy mode covers included). It marks the row and never selects
it, since the panel's actions act on the selection. It never downloads, renames, moves or deletes, and never opens a menu
with one of those chosen. It opens the file as it is now, not as it was when the message was
written. Nothing about the click, or about whether the file is there or hidden, reaches a page, the run or a model.

- **Hidden from the model**: the row is marked with its hidden mark, and there is no preview.
- **Not there**: the nearest folder that exists is listed, with `No file named <name> is listed here.`
- **A folder segment that is a file** (`agent/report.csv/x.txt`), at any depth: the panel says
  `“report.csv” is a file, not a folder`, naming that segment, stays at the folder it was showing and marks nothing. The
  folders before the segment are read to find it, so in the tree they are open afterwards.

**Exports** keep the form byte for byte.

**How the model learns it.** `FILE_LINKS_CLAUSE` (`src/agent/prompts.ts`), one sentence in the default prompt, only where the run's code can name a `/files/` path: a
run with `python_exec`, or an attended run with `exec`. An unattended `exec` runs only the read-only dialect, which has no
`ml.fs`. A run the page hosts has no `/files/` and is not told. The wording is the coordinator's.

**Not in this slice**: an embed, `![label](/files/…)`, which stays text.
[REPLY_IMAGES.md](REPLY_IMAGES.md) is the draft for it.

## Tests

- `parseRoute` over every address in the table, each round-tripping through `formatRoute`; the alias `backup`; an
  unknown tab, section or key returning nothing a link resolves; `s/<runtime:hash>` with a runtime id that itself
  contains a colon (`hub:box-2:3fa91c2e` names runtime `hub:box-2`, hash `3fa91c2e`).
- The setting-place table against `DEFAULT_CONFIG` (above).
- The renderer: a `window-ml:` destination has the button role and the resolved tip; an unresolved one is its label; every
  other non-`http(s)` destination is text.
- **The upgrade**: a transcript written before this has no `window-ml:` links, so nothing changes for it; a transcript
  with one, read by an older build, shows the literal `[label](window-ml:…)` as text, which is what an old build does
  with any destination it does not know. A fixture of each.

## Open questions

1. ~~A sentence in the system prompt, or `agent_api_docs` only (above).~~ **Answered 2026-11-13: add the sentence.**
   The `links-prompt` sweep (five models, four tasks that a link answers plus a control, four repeats, both arms; notebook
   `notebooks/bench/links-prompt.ipynb`) found that a link to the right place rises from 41/80 runs with `agent_api_docs`
   alone to 55/80 with the sentence (Fisher two-sided p = 0.036). The gain is in the models that can link at all but do
   not look for the form: DeepSeek Flash 9 → 15 of 16, GPT-6 Luna 8 → 14 (the API key's question 0 → 4 of 4), Gemma 4
   31B 9 → 12. Qwen 3.8 Flash already links from the docs (14 → 13) and Gemma 4 E4B links in neither arm (1 and 1). No
   run in either arm put a link in the control's answer. The control failed 5 of 20 times with the sentence and 0 of
   20 without (Gemma 4 E4B answering `[]` or the code in lower case, Qwen writing an en dash or `CROSSPACE`); run again,
   it failed 2 of 20 in each arm, every one Gemma 4 E4B answering off the task, and still no link: chance and E4B's
   noise, not the sentence. The cost is 36 to 40 prompt tokens a call by each model's
   tokenizer, about 150 to 180 a run on these tasks. Three links in the sentence's arm, none in the other, mixed the two
   forms (`setting/advanced/shell`) and render as their label: the sentence's `setting/<key>` reads to some models as a
   path. Without the sentence, a run that linked had read `agent_api_docs` first (41 of 41), and 22 of 80 never read it.
   **Measured twice more after #1867 shortened the self-description the sentence follows; kept on (Shane, 2026-11-17).**
   The second sweep (same spec) found 43/79 → 49/79 (p = 0.42), with DeepSeek Flash reversing. Stratified by model
   (Mantel-Haenszel, analysed after the data was seen), the two sweeps' odds ratios, 2.9 and 1.6, do not differ (ratio
   1.8, 95% CI 0.6 to 5.6), and without GPT-6 Luna neither shows an effect. A third sweep with the test fixed and
   committed before it ran (Gemma 4 12B in place of E4B, at Shane's word) gives an odds ratio of 3.41 (95% CI 1.39 to
   8.32, p = 0.010; 43/80 → 54/76), the models agreeing (Breslow-Day p = 0.37); without GPT-6 Luna 2.56 (0.95 to 6.94),
   and 2.44 (1.08 to 5.54) with its four errored runs counted as misses. GPT-6 Luna gains in all three sweeps.
2. Whether the chat page's web and phone builds should offer "open on that browser" for a setting of a runtime they
   cannot draw, through the hub; out of scope here.
3. ~~Whether a step of a session (`s/<runtime:hash>/step/<n>`) is an address.~~ Settled: it is an address of the chat
   page, which a row of the tasks list opens, and never a `window-ml:` link. `parseViewAddress` refuses it, so one a model
   writes renders as its label; the `@tool:` pointer already links a step inside the run. `n` is the step's stored `seq`,
   0 to 999999 in plain decimal; any other form opens the session alone. The page takes it as an instruction: it replaces
   the address by the session's as it reads it, then scrolls once the transcript can be asked.
4. What else counts as a "hidden" tab for `/tab` (slice 2): a tab in a minimised window, one in a window a run opened
   for itself. The lean is that both are the person's and switch; open until the builder sees how runs open windows.

## Owners

`src/chat/route.ts`, the chat page's hashes and its service: the chat-page lane (calm-chat-motion), told before anyone
changes them. The panel's rows, the place table and `showSettingsSection`: the settings panel's owner. The renderer
(`prose.tsx`, `format.ts`): the sidebar's transcript owner. This text: the settings-specs lane.
