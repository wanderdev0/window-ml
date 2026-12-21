# Spec: image thumbnails in the files panel's grid

**Status: PROPOSED (2026-12-10). Nothing built.** Written from the code at main 757516463 (window.ml) and
window-ml-hub's working tree on 2026-12-09; "The hub" and slice 0 brought up to main 86d84478 (#2341 and #2344 merged);
every other `file:line` cites 757516463. It lifts the one item "The files panel" left waiting
([`FILE_ATTACHMENTS.md`](FILE_ATTACHMENTS.md), "The files panel", the grid bullet: "Grid THUMBNAILS (of an image or a
PDF page) wait on a command that reads a file's bytes, which the panel does not have").

**How facts are marked.** A fact read from the code cites `file:line`. A fact marked **(unchecked)** was not read in the
code or not measured, and is to be confirmed before the build relies on it. A rule marked **(proposed)** is this spec's
choice, not yet ruled. A sentence marked **(inference)** is reasoning from what was read, not a fact read.

## What it is for

The grid view draws one tile per entry: a large icon for the kind guessed from the extension, and the name under it
(`GridView`, `src/chat/files-views.tsx:142`; `fileKindOf`, `src/chat/files-kinds.tsx:18`). Both files say why there is
no picture: "a thumbnail would need the file's bytes, which the panel has no command for" (`files-views.tsx:4-5`,
`files-kinds.tsx:4-5`). A folder of plots a run made, or of photos the person attached, is a column of identical hill
icons. This spec adds the command and the drawing.

## The decisions

- **One new session command, `files.thumbnail`**, answering a small image the RUNTIME drew, never the file's bytes.
  (proposed)
- **Scope `view`, capability `fileThumbnails`**, the same reach as `files.list`. (proposed)
- **Rasters only, decided by magic bytes on the runtime.** PNG, JPEG, GIF (first frame), WebP and BMP in slice 1; SVG is
  never decoded, drawn or sent; a PDF's first page is slice 3. (proposed)
- **Decoded in a dedicated worker the offscreen document starts**, under a byte bound, a pixel bound read from the
  header BEFORE decoding, and a wall-clock cap that terminates the worker. (proposed)
- **The answer is at most 48 KiB of image bytes** (64 KiB as a data URL), a WebP whose longest side is at most 160 px.
  (proposed)
- **The chat page asks only for visible grid tiles of raster kinds, four at a time per runtime, caches per session by
  path, size and mtime, and drops the cache with the folder.** The kind icon draws until a picture arrives and stays on
  any failure. (proposed)
- **window-ml-hub needs no change; no `@hub-compat`.** Evidence in "The hub". One window.ml-side guard is proposed there
  (slice 0), because a command RESULT is not measured before it is sealed.

## The command

### Raw bytes or a picture drawn on the runtime

A picture drawn on the runtime (proposed). The alternatives, with what each costs:

| | Raw bytes to the client | A thumbnail drawn on the runtime |
| --- | --- | --- |
| Bytes over the hub for one 3 MB phone photo | 3 MB, and more than one sealed message (below) | under 48 KiB (the cap); measured 1.8 to 9.5 KB at quality 0.8 for 14 public-domain photographs and scans (colour photographs 1.8 to 4.6 KB) and 1.6 to 3.6 KB for 6 plots, so the step below 0.8 never ran (`notebooks/thumbs/thumb-figures.ipynb`) |
| A grid of 30 such photos on a phone on cellular | about 90 MB | at most 1.4 MiB |
| Fits one `COMMAND_RESULT` | no: one message is at most 1 MiB less 1 KiB (window-ml-hub `crates/relay/src/limits.rs:53`) and the runtime-to-client direction has no chunked path (`file.put` goes client to runtime only, `docs/dev/hub-client.md`, "A PDF, or a text file that will not go whole") | yes, by twenty times |
| Whose decoder meets a hostile file | the chat page's (a phone's WebView, any browser) | the runtime's, in a worker that is killed on overrun; the client decodes only pixels the runtime re-encoded |
| CPU | on the client | on the runtime: one decode and one small encode per file asked for |
| Becomes a general byte reader | yes: a "thumbnail" of any file is its bytes | no: the answer is a picture at most 160 px on a side, whatever was asked |

The last row decides it as much as the first: a command that returns bytes is a file download, a different feature with
different consent (FILE_ATTACHMENTS.md item 3 already says the browser never reads a hidden file's bytes "to preview,
size or anything else"). A thumbnail command must not be one in disguise.

### Request and answer

```ts
// session-host.ts, in Command (proposed)
| { type: "files.thumbnail"; session: SessionId; path: string; mount?: string }

// in CommandResults (proposed)
"files.thumbnail": FileThumbnail;

/** A small picture of one image file under a session's `/files/`, drawn by the runtime. */
export interface FileThumbnail {
    /** `data:image/webp;base64,…`, at most THUMB_MAX_BYTES of image bytes; longest side at most THUMB_SIDE px */
    image: string;
    width: number;
    height: number;
    /** the file as it was read: its pixel size from its header, and the format its magic bytes name */
    source: { width: number; height: number; format: "png" | "jpeg" | "gif" | "webp" | "bmp" };
    /** the file's stat at the read, so a client keys its cache by what it was drawn from, not by what the listing said */
    size: number;
    mtimeMs: number;
}
```

- **`path` is a shown path, as `files.list` takes one** (`session-host.ts:693`; SESSION_CONTRACT.md, `files.list` row):
  no leading slash, no empty, `.` or `..` segment, no NUL, at most 4,096 characters, checked by the same rule
  (`inMount`, `src/session/files-list-serve.ts:50`). A path through a shown name two stored entries share is refused
  `invalid`, as `files.list` refuses it. `mount` defaults to `files`; any other is `unsupported` until the mounts slice
  (FILE_ATTACHMENTS.md, item 8) lists them.
- **No size parameter.** The runtime draws at `THUMB_SIDE` (160 px, the grid tile's 88 px minimum width at about 2x;
  `.fp-grid`, `src/chat/chat.css:2528`). A client cannot ask for a larger picture, so the command cannot be stepped up
  into a full-resolution read. (proposed)
- **One file per command.** One refusal is one answer, one cache entry, one abort. A batched form is an open question.
  (proposed)
- **The answer carries no name, no stored path and no detail field**, to this browser and a hub device alike: nothing in
  it depends on the sender, unlike `files.list`'s `detail` (`src/session/session-commands.ts:912-914`).

### Declared, and an older runtime

- **`RuntimeCapabilities.fileThumbnails?: boolean`** (proposed), set by this browser beside `listFiles`
  (`src/sw/sw-sessions.ts:158`). Absent means the client asks nothing and draws the kind icon, which says nothing about
  the file: an older runtime's grid looks exactly as today's. Whether the runtime COULD draw one is never guessed from
  its version (SESSION_CONTRACT.md, "Versioning": "Features are discovered by capability, never by version").
- **A runtime that does not know the type answers `unsupported`** (`src/hub/runtime/hub-runtime.ts:274` over the hub;
  the local handler's table otherwise). A client that sent one anyway draws the icon, never an error.
- **Additive, no bump of `SESSION_CONTRACT_VERSION`** (`session-host.ts:17-21`): a command type and a capability.
- **`COMMAND_SCOPE["files.thumbnail"] = "view"`**, which the compiler forces once the type is in `Command`
  (`session-host.ts:755`, `{ readonly [T in CommandType]: Scope }`).

### Failures, and their text

Every failure is a `CommandResult` with one of the contract's codes (`session-host.ts:1037`) and a FIXED sentence. The
reader's own errors carry the path (`EACCES: '<path>' is hidden`, `src/session/ranged-reader.ts:437`), so the server
maps codes to sentences, as `files.list`'s `refusal` does (`files-list-serve.ts:56-65`), and never passes a reader
message on. The sentences name no path, no stored name and nothing of the runtime's settings; a size or pixel figure is
about the file itself, which the listing already shows.

| Case | Code | Sentence (proposed) |
| --- | --- | --- |
| no runtime support, or another mount | `unsupported` | "this runtime draws no thumbnails" / "the only mount with thumbnails is files" |
| bad path, a directory, a shared shown name | `invalid` | "path is a file under /files/, written without a leading slash" / "not a file" / "this file cannot be read: its name is shared by two entries" |
| hidden file, or under a hidden folder | `forbidden` | "this file is hidden" |
| no such file | `not-found` | "no such file" |
| not a raster this runtime decodes (SVG, PDF in slice 1, HEIC, TIFF, AVIF, ICO, text named `.png`) | `unsupported` | "no thumbnail for this kind of file" |
| over the byte bound | `invalid` | "too large to preview: 31.2 MB; previews are read up to 20 MB" |
| over the pixel bound, or a header that names no size | `invalid` | "too large to preview: 96 megapixels; previews are drawn up to 40" / "the image's size could not be read" |
| decode failed, or the encode stayed over the cap | `failed` | "the image could not be drawn" |
| past the wall-clock cap | `failed` | "the preview took too long" |
| the offscreen document gave no usable answer | `unavailable` | "the session's files could not be read" (as `files.list`, `session-commands.ts:916`) |

`hidden` answers `forbidden` rather than `invalid` (proposed): it is the one refusal where trying again with another
path is not the fix. Whether a client may tell "hidden" apart at all is not new: the listing already marks the entry
hidden.

## Where the drawing happens, and its bounds

### The path through the runtime

1. **The worker's handler** (`session-commands.ts`, beside `files.list` at `:903`): the session check (`session(c)`,
   `:299`), the mount and path shape, then a message to the offscreen document, `FILES_THUMB { session, path }`, as
   `listSessionFiles` sends `FILES_LIST` (`src/sw/sw-files-list.ts:55`). The session is the handler's word, never the
   offscreen answer's.
2. **The offscreen server** (a new `src/session/<files-thumb-serve>.ts`, beside `files-list-serve.ts`): a fresh channel
   on the one ranged reader (`filesReader.openChannel("files", …)`, as `src/offscreen.ts:111-115` opens one for each
   listing), `setSession`, `stat` (a directory or hidden entry is refused here, before any byte), `open`, then:
   - read the first 256 KiB (`read` moves at most `FILES_CHUNK`, 512 KiB, `src/python/files-reader.ts:70,91`), name the
     format by magic bytes (`imageMime`, `src/sw/body-read.ts:108`, which returns null for SVG and any text), and read
     the pixel size from the header. `imageSize` (`session-commands.ts:1015`) does PNG and JPEG from a data URL and
     reads up to 256 KiB "a JPEG's frame header can sit behind large EXIF blocks"; it is generalised to bytes and given
     GIF, WebP and BMP (proposed; moved with `move-symbols` if it leaves `session-commands.ts`);
   - refuse past the byte or pixel bound, still holding only the header;
   - read the rest in `FILES_CHUNK` pieces, and close the descriptor and dispose of the channel whatever happens, as
     `files-list-serve.ts` does (`finally`, its last lines).
   Every byte is read through the reader, so the hidden rule, the session pin and the shown-name rule are the reader's
   own; there is no second reader (FILE_ATTACHMENTS.md item 1: "through the same ranged reader as every other front
   end").
3. **The decode and the encode** in a dedicated worker the offscreen document starts, handed the bytes as a transferred
   `ArrayBuffer`: `createImageBitmap(new Blob([bytes]), { resizeWidth, resizeHeight, resizeQuality: "medium" })` at the
   size that fits `THUMB_SIDE`, drawn to an `OffscreenCanvas`, `convertToBlob({ type: "image/webp", quality: 0.8 })`,
   stepped to 0.6 then 0.4 while over `THUMB_MAX_BYTES`, then `failed`. This is `raster.ts`'s worker half
   (`workerRaster`, `src/raster.ts:60`) without its data-URL round trip.

**Which worker** (proposed): the existing image worker (`image-worker.ts`, started lazily and stopped when idle,
`src/offscreen.ts:840-860`), with a `thumb` request beside its WebP compaction, and the host discipline of `pdf-host.ts`
(one request at a time, a wall-clock cap that `terminate()`s the worker, a fresh worker for the next request;
`docs/dev/pdf.md`, "Why it runs where it runs"). Not the offscreen document's own thread: it hosts the ranged reader
that Python's mount calls synchronously, and a long decode there would stall it **(inference)**. Whether a thumbnail
should wait behind a compaction batch is an open question.

### The bounds (proposed, first figures)

| Bound | Value | Why this figure |
| --- | --- | --- |
| `THUMB_SOURCE_MAX` | 20 MiB of file | the runtime's own file cap for a PDF and the hub's file chunks (`docs/dev/hub-client.md:118`, "the runtime's 20 MiB") |
| `THUMB_PIXELS_MAX` | 40 megapixels, from the header | 160 MB of RGBA, and the decoder does materialise the full image: with `resizeWidth` the renderer's peak rise is the same as without it, about 1.07 times the RGBA (205 MB at 48 MP, 461 MB at 108 MP, measured in the offscreen document's worker, Chromium 151, `notebooks/thumbs/thumb-figures.ipynb`), so `resizeWidth` does not allow a larger bound; covers a 12 to 24 MP phone photo with room, refuses a 48 MP or larger one |
| `THUMB_SIDE` | 160 px longest side | the tile, at about 2x |
| `THUMB_MAX_BYTES` | 48 KiB of image bytes | 64 KiB as base64: one sixteenth of the hub's message |
| `THUMB_TIMEOUT_MS` | 5 s for decode and encode | a 21 MiB JPEG (24 MP) decodes and encodes in at most 146 ms, a 40 MP one in at most 143 ms, about 3% of the bound (`notebooks/thumbs/thumb-figures.ipynb`); past it the worker is terminated |
| queue on the runtime | 16 waiting; past it `unavailable`, "busy drawing previews, try again" | four in flight from each of a few clients |

Exported constants in one file, so a changed value moves its boundary test with it, as `docs/dev/pdf.md` "The bounds"
does.

## Who may ask, and what is refused

- **The person's own clients only, scope `view`.** Locally, session commands arrive on the `ml-sessions` port, which
  refuses every sender that is not an extension page (`serveSessionsPort`, `src/sw/sw-sessions.ts:1309-1318`: "A content
  script's sender URL is its page's, so this refuses every page"). Over the hub, the runtime refuses a command sealed
  under any scope but `COMMAND_SCOPE[type]` and one the allowlist has narrowed away (`hub-runtime.ts:275-287`), and the
  client refuses locally a command its own leaf cannot seal (`docs/dev/hub-client.md`, "A command whose scope our own
  leaf does not grant is refused HERE").
- **Why `view` and not more** (proposed): a `view` device already reads the session's whole transcript, images included,
  through `session.backfill` (`view`, `session-host.ts:773`) and lists its files (`files.list`, `view`). A 160 px
  picture of a file the session holds says less than either. A new scope would also be missing from every certificate
  already issued (the reason `file.put` reuses `drive`, `session-host.ts:775-777`).
- **No model tool, no `ml.fs` member, no page-started message** reaches it, as for `files.list` (FILE_ATTACHMENTS.md
  item 4). The model gains nothing: `ml.fs` and Python's mount already read the same bytes under the same hidden rule.
- **Privacy mode does not cover thumbnails, and there is no gate** (decided by Shane, 2026-12-14; the reason is the
  last item of "Open").

### Red-team properties: the brief for the red-team session

AGENTS.md requires the pass for a new page-started message type; this command is not one, but a remote device reaches it
over the hub, so it is held to the same rule as `MOVE_RUN_HUB.md` held its sealed types. The pass is done by a separate
red-team session, not by whoever writes slice 1: the properties below are its BRIEF, and the rows (tests that fail
before slice 1 and pass with it) are its to write. It may add properties this list misses.

Against a hostile PAGE:

1. A page's main world and a content script cannot send `files.thumbnail`: a port named `ml-sessions` from a content
   script is disconnected (`tests/redteam.test.js`), and no `HANDLE_MAP` entry names it (`page-relay.ts`).
2. `FILES_THUMB` to the offscreen document from a tab sender gets no answer (the offscreen listener drops `sender.tab`,
   `src/offscreen.ts:117`); the same for a message with another extension's id.

Against a hostile or confused CLIENT (a device with `view`, or this browser's page sending junk):

3. A path with `..`, a leading `/`, `~`, `\`, NUL, an empty segment, or past 4,096 characters is `invalid` and opens no
   channel (a spy on `open`).
4. A hidden file, a file under a hidden folder, and a file whose hidden rule came from a default: `forbidden`, and the
   reader's `open` and `read` are never called on it (the spy again). FILE_ATTACHMENTS.md item 3 as a test.
5. Another session's file through a path or a session id this device does not hold: `not-found`, nothing read.
6. A directory, a shared shown name, a masked shown name (`[REDACTED:X]` segment) that resolves to no stored file:
   refused, nothing read.
7. No refusal's text contains the path, the stored name, the session hash or a reader message (every refusal of 3 to 6,
   and the decode failures, matched against the inputs).
8. Sealed under `drive` instead of `view`: `forbidden` before the handler (`hub-runtime.ts:276`). Under `view` from a
   device the allowlist narrowed to nothing: `forbidden`.
9. The answer to a hub sender and to this browser are byte-identical for one file (no `detail` path exists).

Against a hostile FILE (a run wrote it, or the person attached it):

10. SVG, named `.svg`, named `.png`, or served with an XML prolog before `<svg`: `unsupported`, never decoded, never
    rasterised (no `createImageBitmap` call: a spy in the worker host).
11. HTML or JavaScript named `.png` or `.jpg`: `unsupported` by magic bytes.
12. A PNG whose IHDR claims 100,000 x 100,000 in a 2 KB file (a decompression bomb): refused on the header, the rest of
    the file not read, no worker started. The same for JPEG SOF, GIF logical screen, WebP VP8/VP8L/VP8X and BMP headers.
13. A header that claims a small size over a body that decodes larger, or a truncated body: refused or drawn at most
    `THUMB_SIDE`, never an answer over `THUMB_MAX_BYTES` (the decoded size is checked again after `createImageBitmap`).
14. A file that never finishes decoding (the fake worker never answers): `failed` at the cap, the worker terminated, the
    next request served by a fresh one.
15. A 21 MiB file: refused on its stat, no byte read.
16. An animated GIF of 10,000 frames: the first frame only, within the cap.

Against a hostile RUNTIME (the chat page's side; a runtime is untrusted input, SESSION_CONTRACT.md "Security"):

17. An `image` that is not `data:image/(webp|jpeg|png);base64,` followed by clean base64 (an `svg+xml` URL, an `http(s)`
    URL, `javascript:`, a `"` or `<` in it, whitespace) is not drawn: the tile keeps its icon. The rule is
    `dataImageFrom`'s (`src/sidebar/transcript/answer-render.tsx:78`) less GIF, not a second invented regex.
18. An `image` past 64 KiB of characters is not drawn.
19. An image whose header (PNG IHDR, JPEG SOF, WebP) claims more than `THUMB_SIDE` on a side is not drawn, whatever
    `width` and `height` in the answer say. A 64 KiB PNG can still inflate to about 66 MB of pixels (deflate's limit is
    about 1032:1) **(inference)**; the header check keeps the client from decoding it.
20. The picture is drawn only as `<img src>` with `alt=""`, `decoding="async"`, never through `innerHTML`, a CSS `url()`
    or an `<object>`; the tile's name stays the listing's name, as escaped text.
21. An answer for a command this client never sent cannot land on a tile: an answer is matched by its command's nonce
    over the hub (`docs/dev/hub-client.md`) and by the awaited call locally, and the cache is keyed by the answer's own
    `size` and `mtimeMs` together with the requested path.

## The chat page

- **When.** Only in the GRID view, only for a file entry whose kind by extension is `image` and whose extension is one
  the runtime may decode (`png`, `jpg`, `jpeg`, `gif`, `webp`, `bmp`; not `svg`, `heic`, `tif`, `tiff`, `avif`, `ico`),
  only when it is not `hidden`, and only when the runtime lists `fileThumbnails`. The extension decides only whether to
  ASK; the runtime decides by magic bytes whether to draw. The list and the tree draw no thumbnails in this spec.
- **Lazily.** A tile asks when it comes within one row of the visible part of the grid (an `IntersectionObserver` on the
  tile, rooted at the grid's scroll box) **(proposed)**. Requests that have not been sent are dropped when their tile
  leaves view; one already sent is let finish and fills the cache, unless its path is no longer in the listing or
  is now marked hidden or masked there, when its answer is discarded and never cached ("What the panel may ask for",
  below).
- **Four at a time per runtime** (proposed), the figure `file.put` sends unanswered (`FILE_PUT_WINDOW`,
  `src/hub/file-frame.ts:14`). Over the hub every command waits up to `COMMAND_TIMEOUT_MS`, 30 s
  (`src/chat/hub-connection.ts:28`); a timed-out tile keeps its icon and is not asked again until the folder is opened
  again.
- **Cached per session**, keyed by `path`, `size` and `mtimeMs`, holding the picture or the refusal (so a refused file
  is not asked again on every scroll). Dropped when the folder closes, as the panel drops a closed folder's listing
  (`files-panel.tsx:8-9`: "dropped when they close it"), and when the session or the runtime changes. A `files-changed`
  hint lists the folder again; an entry whose size or time moved misses the cache and asks again. An answer whose own
  `size` or `mtimeMs` is not the listing's is not drawn, and is held as a refusal for the version listed, so that
  version is not asked again until the listing moves. Bounded at 200 entries
  or 8 MiB of data URLs, least recently drawn first **(proposed figures)**. Marked `// state: cache` (AGENTS.md, the
  state registry rule; `docs/dev/state.md`), a fourth copy of nothing: no other cache of file pictures exists (`node
  scripts/index.mjs 'thumb'` finds only the composer's attached-image strip, `ThumbStrip`,
  `src/sidebar/transcript/composer.tsx:181`, which holds the person's own pasted images, not a session's files).
- **What draws.** Every tile's icon box is 64 px, whatever the tile's state (a folder, a file never asked for, a
  thumbnail drawn, pending, refused or failed), with the 40 px kind icon centred in it, so names line up across a row
  (at 40 px the pictures were too small to tell apart). The icon draws first and stays until a picture
  decodes in the page; then the picture takes the box (`object-fit: contain`, the tile's size unchanged, so the grid
  does not shift). On any failure, refusal,
  timeout or an answer refused by rows 17 to 19, the icon stays and nothing says why: a tile is never an error. The
  hidden, read-only and "the model sees this as" marks (`RowNotes`) are unchanged. The tile's tip may add the source's
  pixel size ("4032 x 3024") through `cursorTipPlain`, never `title` (AGENTS.md, the tooltip rule) (proposed).
- **The gallery.** `GridView` gets an `@gallery` example with a thumbnail (a small data URL fixture) and one with a
  refused tile, so the component gallery shows both.
- **The local host and the hub host send the identical command**; nothing in `src/chat/` reaches `chrome.*` (AGENTS.md,
  Chat page trap). `fake-host.ts` answers it for `test:chat` and the `chat-web` skill.
- **The phone.** The phone app embeds only the transcript (`SessionPane`, `native-embed.tsx`) and has never drawn this
  panel (FILE_ATTACHMENTS.md, "Narrow screens"), so nothing in `mobile/` changes. The web build at phone width gets the
  full-screen panel and the same thumbnails; a phone on cellular pays at most 48 KiB a tile, only for tiles it shows.

### What the panel may ask for, and a file that is hidden or gone (slice 2, 2026-12-20)

Written for slice 2 against the person's file actions ([`FILE_MANAGE.md`](FILE_MANAGE.md)), so the cache never shows
what the listing no longer allows.

- **What the panel asks for.** Only a path the CURRENT listing of an open folder shows as a file entry, in the grid,
  with the conditions in "The chat page" above (an `image` kind by extension, not `hidden`, the runtime listing
  `fileThumbnails`). Never a path from a transcript, a link, a model's text or a previous listing; never a folder; never
  a path under another session.
- **A file hidden after its picture was drawn.** The next listing marks it hidden; the tile drops the picture and the
  cache entry at once and draws the kind icon, before any request. A picture is never drawn for an entry the listing
  marks hidden, whatever the cache holds.
- **A file deleted, by the person or by a granted run.** The listing no longer has it, so its tile is gone and its cache
  entry is dropped with it. A request already sent for it answers `not-found` (the runtime holds no bytes for it), and
  that answer is not drawn: the tile is gone. A deleted attachment's transcript slot draws no thumbnail
  (FILE_MANAGE.md, "A deleted attachment that history still shows").
- **A file renamed or moved.** The key holds the path, so the new path misses the cache and asks again; the old entry is
  dropped when its folder is listed again without it.
- **A masked file.** The panel does not ask for an entry the listing marks masked; the kind icon stays.
- **A late answer.** An answer that arrives for a path the listing no longer shows, or now marks hidden or masked, is
  discarded and never cached.
- **The person's own action.** A hide, rename or delete the person makes in the panel drops that path's picture and
  cache entry on the action's answer, not at the next listing.
- **Red-team properties added for slice 2:** (a) no request names a path absent from the current listing or marked
  hidden or masked there; (b) no picture is drawn on a tile whose entry is hidden, after a hide made while the panel was open;
  (c) after a delete, no picture of that file is drawn anywhere in the panel or the transcript; (d) a
  request in flight when its file is hidden or deleted draws nothing and leaves nothing in the cache.

## The hub

**window-ml-hub needs no change, and the PR carries no `@hub-compat` label.** The evidence:

- **The relay reads no command.** It checks an envelope's payload length and its coalesce key, then routes `Command`,
  `CommandResult` and `Bulk` to a principal of the account (window-ml-hub `crates/relay/src/lib.rs:473-479` and `:499`).
  The command's type, path and answer are JSON inside the seal, parsed by the runtime after it opens it
  (`src/hub/runtime/hub-runtime.ts:268`). A new type passes as opaque bytes, as `files.list` did (FILE_ATTACHMENTS.md
  item 6).
- **The answer fits one message by a wide margin.** `max_payload_bytes` is 1 MiB less 1 KiB
  (`crates/relay/src/limits.rs:53`). The answer is at most 64 KiB of data URL plus a few fields of JSON plus the
  result's seal, and the runtime measures every result SEALED against the hub's limit before it sends it
  (`HubClient.result`, `ResultTooLarge`, since #2341).
- **The account's rate holds a grid.** 8 MiB a second with a 32 MiB burst (`limits.rs:66-67`): thirty visible tiles at
  the cap are under 2 MiB. Bytes queued for one connection may reach 16 MiB before it is cut as a slow consumer
  (`limits.rs:65`); four answers in flight are 256 KiB.
- **Nothing is retained.** `COMMAND` and `COMMAND_RESULT` are not kept in a ring (window-ml-hub's `PROTOCOL.md:49-50`),
  so no picture of a person's file waits on the hub. The hub sees each answer's size and timing, as it sees every
  message's.
- **`BULK` is not needed.** It exists for "chunks of a large object (a screenshot)" (window-ml-hub's `PROTOCOL.md:51`),
  and window.ml sends none today (only the generated `hub.gen.ts` names `KIND_BULK`). A thumbnail is small by
  construction.

**Slice 0, the result guard: landed** (#2341, main 8d351089). The relay closes the whole connection on a payload over
its limit (`lib.rs:473-475`), so `HubClient.result` measures the sealed answer and throws `ResultTooLarge`, and the
runtime then answers `{ ok: false, error: { code: "failed", message: "The answer was too large to send through the hub,
so it was not sent." } }` in its place (`answerCommand`, `hub-runtime.ts`). A remote `tab.screenshot`'s `maxBytes` is
clamped to what fits. Session events and backfill pages are fitted to the same limit since #2344.

## Slices

Each lands on its own, through a PR with the labels named.

0. **The result guard**: landed in #2341 (main 8d351089), before this spec. A prerequisite here, not part of this
   feature.
1. **The contract and the runtime command, with the red-team pass** (`@api`, `@security`, `@hub`). `session-host.ts`
   (type, answer, capability, `COMMAND_SCOPE`), SESSION_CONTRACT.md (a row in "Commands"; the "Security, as it binds a
   client" bullet that today allows only "a `data:image/*` screenshot the client asked for" gains "and a thumbnail it
   asked for"), the handler, `FILES_THUMB`, `files-thumb-serve.ts`, the header reader, the worker request, the bounds.
   FILE_ATTACHMENTS.md's grid bullet points here. Tests:
   - node (two new files, `tests/<files-thumb-serve>.test.mjs` and `tests/<files-thumb-command>.test.mjs`, under
     sections): the shape checks, every refusal and its fixed text, the header reader over a fixture per format and per
     bomb, the bounds at their edges, the reader spies of rows 3 to 6 and 15, the queue;
   - red-team rows for properties 1 to 16, written by the red-team session from the brief above (`tests/redteam.test.js`
     for 1 and 2; the rest beside the server's tests), failing first, before the slice lands;
   - the decode and encode need `OffscreenCanvas`, which node lacks (`docs/dev/pdf.md`, "Not coverable in node"), so one
     e2e spec draws each format's fixture in the real offscreen document and checks the answer's size and side;
   - the upgrade (AGENTS.md rule): a `RuntimeInfo` fixture from before the capability has no `fileThumbnails`, and a
     client built from this slice asks nothing of it.
2. **The chat page draws them** (`@chat-page`, `@ui`). The grid's lazy asks, the window of four, the cache and its
   drops, the image check of rows 17 to 21, `fake-host.ts`, the gallery examples. Tests: pure cache and queue logic in a
   fast `*.test.mjs` (a key moved by size or time misses; a closed folder empties; a refusal is cached); rows 17 to 21
   against the component; `test:chat` over the fake host for a grid that scrolls (asks only near the view, never more
   than four at once); the upgrade: an old runtime (no capability) and a runtime that answers `unsupported` both leave
   every icon in place with no notice.
3. **A PDF's first page** (`@chat-page`, `@api`). The same command for a file whose magic bytes are `%PDF-`: the
   offscreen document's existing `PDF_RENDER` path (`renderPage`, `src/pdf/pdf-read.ts:215`, at a scale that fits
   `THUMB_SIDE`, under `pdf-host.ts`'s own cap), then the same encode and cap; `source.format` gains `pdf`. Tests: a
   fixture PDF drawn, an encrypted one refused, a 200-page one renders page 1 only; the grid asks for `pdf` kinds once
   the runtime lists a second flag, `filePdfThumbnails` (proposed), so a slice-1 runtime is never asked for one.

The mounts slice (FILE_ATTACHMENTS.md item 8) extends `mount` when it lists `ml.sh` roots; nothing here waits on it.

## A file in a folder on disk

A thumbnail of a file in a host root the panel lists is drawn by the same worker under the same bounds, from bytes the
runtime fetched from the host, and only for this browser's own clients: FILE_ATTACHMENTS.md, "The browser over a folder
on disk (item 8's slice)" (PROPOSED 2026-12-21).

## Open

- **(open) The pixel bound.** Chromium does not decode a JPEG at a reduced scale when `createImageBitmap` is given
  `resizeWidth` (measured, "The bounds"), so a decode costs about 4.3 bytes a pixel whatever the thumbnail's size, and
  the bound is a memory budget: 40 MP is about 170 MB. Whether that budget is right for the offscreen document, and so
  whether a 48 MP or 108 MP phone photo is refused or drawn, is still open.
- **(open) Which worker.** The image worker is idle most of the time, but a compaction batch (`sw-image-compact.ts`)
  queues there; a grid's thumbnails behind a batch would wait. A second small worker, or a priority in the one worker.
- **(open) One file per command, or a batch.** On a phone over cellular each command is a round trip with a sealed
  certificate chain; a batch of up to eight paths with a 256 KiB answer would cut round trips by eight. One per command
  is simpler and is what this draft proposes; measure a 40-tile folder over the real hub before deciding.
- **(open) A cache on the runtime.** Each request decodes again. An attachment's version is its SHA-256
  (`files-volume.ts:17`), so a runtime-side cache keyed by version is cheap to key; it would be state, with an
  eviction, under the state registry. Not in slice 1.
- **(open) Per-session grants.** `Grant.sessions` (`started` or a list) narrows a grant to some sessions
  (`session-host.ts:76-83`), but nothing on the wire carries it yet: a certificate holds `scopes` and no session
  restriction, so every device is effectively `"all"` (`session-relay.ts`, `grantees`). `files.thumbnail` does what
  `files.list` and `session.backfill` do (scope and session existence, `session-commands.ts:299-303`); when a
  certificate can name sessions, it narrows with them. Not an open question for this command.
- **(decided, Shane, 2026-12-14) Privacy mode does not cover thumbnails; there is no gate.** Its gates guard a run's
  reach into a tab and the browser session ([`PRIVACY_MODE.md`](PRIVACY_MODE.md), "The switch"), and a thumbnail is
  the person viewing their own session's files with no run and no tab involved; `files.list`, which already shows the
  same files' names and sizes, is not covered either.
- **The screenshot finding** (in "The hub"): taken up by the result-guard PR (slice 0, #2341), merged.
