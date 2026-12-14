# Spec: any file on "+", held as a pointer; and video tools for the model

**Status: PROPOSED (2026-12-14). Nothing built.** Written from the code at main 9c35d198b; every `file:line` cites it.
Asked for by Shane on 2026-12-14 (relayed by the repl-specs coordinator). It comes to the coordinator before it merges.

**How facts are marked.** A fact read from the code cites `file:line`. A fact marked **(unchecked)** was not read in the
code or not measured, and is to be confirmed before the build relies on it. A rule marked **(proposed)** is this spec's
choice, not yet ruled. A sentence marked **(inference)** is reasoning from what was read. A question marked
**(Shane)** is theirs to rule.

## What it is for

Two asks:

1. **Any file type on "+".** Today the composer refuses a file that is not a PDF and does not decode as strict UTF-8:
   `decodeTextFile` answers "`<name>` is not a text file" on a NUL byte or a decode error
   (`src/attached-files.ts:162`, `:166`). A spreadsheet, a zip, an audio clip, a model checkpoint or a SQLite file
   cannot reach a run, though the run has Python and a file system to read it with.
2. **Video for the model.** The model has no way to look at a video: nothing in `src/` decodes one (no `VideoDecoder`,
   no WebCodecs; the only `<video>` is the QR scanner, `src/pairing/qr-scan.tsx:41`). The ask: inspect a video, split
   it into frames at an interval the model chooses, and look at them.

## The decisions

- **An attached binary is an `@file:` pointer with a path, never pasted.** It is held whole in the value store as the
  existing `"bytes"` format ("Raw bytes with no table or text meaning (an attached file kept whole)",
  `src/pointers/value-store.ts:29-30`) and appears at `/files/attached/<handle>/<name>`. The model reads it through
  `python_exec`, `ml.fs`, or a bounded `dereference` view. (proposed)
- **Agent runs only.** Plain chat (`FileTarget` `"chat"`) has no tool to read a pointer, and a page-built run
  (`"page-run"`) never gets a pointer (`src/attached-files.ts:79`; FILE_ATTACHMENTS.md "Every attachment to an agent
  run as a pointer", Boundary). Both keep refusing a binary, with a reason that says where it would work. (proposed)
- **The scrub's reach on bytes is stated, not widened.** It masks registered secret values found as UTF-8 bytes; it
  does not read pixels, metadata, compressed or encoded content. See "What the scrub covers". (proposed)
- **Video is two tools over an attached or run-made file: `video_info` and `video_frames`.** Frames are decoded in the
  offscreen document under hard bounds and held as `@tool:` image values the model looks at with `look`, or as one
  contact sheet. (proposed)
- **No video from a page, a tab or a URL in this spec.** A page's video is "a later option with a different security
  story" (`docs/spec/CHAT_PAGE.md:353`). (proposed)

## Part 1: any file on "+"

### Today

- **Text.** Decoded with `TextDecoder("utf-8", { fatal: true })`, refused on a NUL byte (`src/attached-files.ts:160-166`).
  Inline while all of a message's files fit `FILE_INLINE_MAX` = 32,000 characters (`:17`); past that, on an agent run,
  held and sent as an outline with a pointer (FILE_ATTACHMENTS.md "Every attachment to an agent run as a pointer").
- **PDF.** Up to `PDF_ATTACH_MAX` = 20 MiB (`:25`), read page by page in the offscreen document.
- **Images.** Sent as `data:image/*` strings, at most `TURN_IMAGES_MAX` = 8 per message
  (`src/contract/contract-run.ts:90`). An image is NOT held as `@file:`: "IMAGES WAIT for whichever lands first of
  Python's `files` param or a `look` with a document target" (FILE_ATTACHMENTS.md, the "Order (ruled)" bullet).
- **What the model sees for a held file.** A `<file>` block with `pointer="@file:<id>"` and, when the name is safe,
  `path="/files/attached/<handle>/<name>"` (`openablePath`, `src/sw/sw-attach.ts:68`).
- **At rest.** A text file keeps two rows: `data`, the bytes as attached, which `/files` serves masked; `doc`, the
  scrubbed text the model's `dereference` reads (FILE_ATTACHMENTS.md, "A text file at rest", ruling 132).
- **The layout.** `/files/attached/` is read-only to the agent (EROFS), `/files/agent/` is its writable space and
  working directory (FILE_ATTACHMENTS.md, "The layout (ruling 36)").

### The change

- **The picker.** On an agent run, a file that is neither text nor PDF is no longer refused: it is read as bytes
  (up to the per-file cap below) and sent to the worker as a binary attachment. Kind is sniffed from magic bytes on the
  worker, never taken from the extension or the browser's MIME type, the same stance `decodeTextFile` takes for text.
  (proposed)
- **Held.** One value-store row, format `"bytes"`, `held` for the session like a PDF. No `doc` row: there is no text to
  scrub. `bytes` and `sha256` describe the file as attached; the shelf dedupes by hash. (proposed)
- **What the model sees.** One line per file, no content:
  `<file name="survey.sqlite" pointer="@file:…" path="/files/attached/<handle>/survey.sqlite" kind="sqlite" bytes="4194304"/>`
  followed by how to read it: "Binary. Read it with python_exec (`open(path, 'rb')`), ml.fs, or
  `dereference(@file:…, pipe "bytes 0-255")`." The name goes through the same scrub and `openablePath` rule a text
  file's does. (proposed)
- **A bounded byte view for `dereference`.** A `bytes a-b` pipe stage that answers a hex dump of at most 4 KiB, so the
  model can read a header without Python. This extends the pipe dialect, so it lands with adversarial tests (out of
  range, negative, huge, on a text pointer, chained after `grep`) and a re-check of `PIPE_CMDS` as the single source
  (`docs/dev/pointers.md`). (proposed)
- **Images become `@file:` too.** `look` already takes a document target on an attached PDF (`LOOK_DOC_PAGES_MAX`,
  `src/pointers/file-pointer.ts:18`), which is one of the two triggers the "IMAGES WAIT" ruling named
  **(inference: the trigger has fired; confirm)**. An attached image is then sent as today AND held as `@file:` with a
  path, so Python can open it and the model can `look` at it again later. (proposed)
- **Plain chat and page-built runs.** Unchanged: a binary is refused, the reason now says "a run started from the panel
  holds any file and reads it on demand", as the over-cap text reason does (`src/attached-files.ts:179`). (proposed)

### From another machine: the chat page over a hub, and the phone

- **What crosses today.** A file too large for a command goes ahead in `file.put` chunks and the command names it by
  hash (FILE_ATTACHMENTS.md, "Over the hub: chunks in an acknowledged window"; the hub's payload limit is
  `(1<<20)-1024`). The runtime keeps the chunks in worker memory, at most `PDF_ATTACH_MAX` per file and three times that
  in all (`src/sw/sw-file-chunks.ts:12`, `// state: cache`).
- **Slice 1 (proposed).** A binary from another machine rides the same chunks under the same 20 MiB cap. Past it, a
  "+" off the runtime's machine is refused with a reason naming the figure; on the same machine the cap below applies.
- **A larger cap off-machine** needs the chunks to land in the value store rather than in worker memory **(unchecked:
  whether `FileChunks` can write through to the store)**. It is part of **(Shane) Q3**.

### Bounds

- **Per file:** `PDF_ATTACH_MAX` (20 MiB) today, shared by held text, PDFs and binaries in one message, through
  `tooLargeHeld`. A video wants more; see **(Shane) Q3**. (proposed)
- **Per session:** the session's files quota (`filesQuotaMB`, FILE_ATTACHMENTS.md "Writes") counts attached binaries.
  **(unchecked)** whether held attachments count against it today or only `/files/agent/` writes do.
- **Reads are ranged** (`RangedReader`, `src/session/ranged-reader.ts`): Python and `ml.fs` never load a whole file to
  read a header.
- **The mask comes before the cut.** Every ranged read, and the `bytes a-b` view, masks registered values in the file's
  bytes first and cuts the range from the masked bytes, so a value straddling `a` or `b` is masked on both sides of the
  cut. A reader that masked each range on its own would let two adjacent reads reassemble the value. (proposed) **(unchecked)** that every mount read path is ranged for a `"bytes"` row.
- **Count:** `FILES_MAX_COUNT` = 10 per message, as today (`src/attached-files.ts:19`).

## What the scrub covers, and what it does not

The scrub is `src/sw/sw-scrub.ts`. It removes the server URL, the API key, the model filter and the price snapshot URL
(`SECRET_KEYS`, `:19`) and every registered secret value, from errors to a page, model input, a script's input, stored
renders and pointers, and turn text.

For bytes and images. This table is spec text only: no part of it enters model-facing text (the outline line, a tool
description, a refusal). A note that describes the file, such as "has location metadata", may; a list of what the
scrub misses may not.

| Reaches the model through | Covered | Not covered |
| --- | --- | --- |
| `/files` reads (Python, `ml.fs`) of `data` | A registered value appearing as UTF-8 bytes, masked same-length (`src/secret-mask.ts`, applied on every mount read) | The value in UTF-16, base64, hex, URL-encoded, compressed (zip, xlsx, docx, PNG's deflate) or encrypted form |
| A tool result's text (`python_exec` output, the `bytes` hex dump) | The value in the result text, by `forModel` | The value as hex in the dump: a hex string does not contain the UTF-8 match **(proposed: the hex view is masked from the masked bytes, so this row becomes covered)** |
| Image data (an attached image, a video frame) | Nothing: "Image data is not scanned"; keys `src`, `image`, `rawImage` are skipped (`src/sw/sw-scrub.ts:84`, `:91`) | Text in the pixels; a secret on a screenshot |
| Metadata (EXIF GPS and camera serial, a PDF's author, a video's location atom, an Office file's author) | Nothing: no metadata is stripped anywhere **(searched: the only EXIF reference is a comment on header size, `src/session/session-commands.ts:1053`)** | All of it reaches the model once code reads the bytes |
| File names | Scrubbed, and masked in mount listings | none known |

**(inference)** A secret the model decodes from a compressed file is still masked when it PRINTS it, because the
output text goes through `forModel`; what the scrub cannot stop is the model using the decoded value inside the same
cell (a sum, a comparison, a write to `/files/agent/`). That is the same reach the model has over a text file today.

## Part 2: video tools

### The tools (proposed)

- **`video_info { file }`**: `file` is an `@file:` pointer or a `/files/` path. Answers duration, width, height,
  frame rate where the container states it, codec, size in bytes, and whether it has an audio track. Reads the header
  only.
- **`video_frames { file, every, from?, to?, max?, sheet? }`**: decode one frame every `every` seconds between `from`
  and `to` (default the whole video), at most `max` frames (default 16, ceiling 64). Each frame is held as a `@tool:`
  image value with its timestamp; the answer lists them as `@tool:<id> t=12.0s`, never the image bytes. With
  `sheet: true` it also answers ONE contact-sheet image (a grid with timestamps drawn under each cell), so a model
  sees an overview in one image slot rather than eight.
- **Looking.** The model looks at a frame with `look { selector: "@tool:<id>" }`, the path a held tool image already
  has (`docs/dev/pointers.md`). A native-vision model may get the sheet in its next turn's images, under
  `TURN_IMAGES_MAX`. **(Shane) Q4.**
- **Python.** Frames are also written as WebP under `/files/agent/frames/<video>/<t>.webp` when the model asks
  (`save: true`), so code can process them. Off by default: frames count against the quota. (proposed)
- **Registry.** Both are builtin tools in the tool registry (`defineBuiltinTool`, `src/tools/tool-registry.ts`), run by
  the worker over the offscreen document, never in a page.

### Where it decodes (proposed)

- **In the offscreen document, with a `<video>` element, seek and `drawImage`** onto an `OffscreenCanvas`, then WebP.
  It plays what Chrome plays, needs no demuxer, and reads the file from a `blob:` URL made from the value store's Blob.
  WebCodecs (`VideoDecoder`) is faster but needs a demuxer (an MP4/WebM parser we would vendor); it is a later step if
  seeking proves slow.
- **Offscreen reasons.** The document is created with `WORKERS` and `DOM_PARSER` (`src/sw/sw-offscreen.ts:31`).
  **(unchecked)** whether a muted `<video>` decoding there needs another reason; none of `AUDIO_PLAYBACK` (which closes
  the document after 30 s of silence) or `USER_MEDIA` fits, and none is wanted.
- **CSP.** **(unchecked)** whether the extension pages' CSP lets a `<video>` load a `blob:` URL (`media-src`). No
  manifest CSP change is part of this spec; if one is needed, it goes to the coordinator as its own plan.
- **Isolation.** One decode at a time per session. The element and canvas are torn down after each call. A wall-clock
  cap per call (proposed 20 s, and 2 s per seek) aborts it and destroys the element; a decode that hangs takes the
  element with it, not the document. **(unchecked)** whether a pathological file can hang the whole offscreen document
  (it hosts Pyodide, the archive and the PDF reader); if so, decoding moves to its own iframe or a document of its own.

### Bounds (proposed)

- **Before decoding:** the file is under the per-file cap; `video_info`'s header read states duration and dimensions;
  a video over 4 hours or over 8192 px on a side is refused with the figures.
- **Per call:** at most 64 frames; `every` at least `duration / 64` (a smaller interval is raised and the answer says
  so); each frame's longest side at most 1024 px; each WebP at most 256 KiB (quality stepped down as the thumbnail spec
  does, FILE_THUMBNAILS.md); the sheet at most 2048 px on its longest side.
- **Per session:** at most 512 held frames; past that the oldest unreferenced frames are released.
- **What the measurements must show** before the figures are ruled: decode time per seek and peak memory for a 1080p
  and a 4K H.264 file, as the thumbnail measurements did (`notebooks/thumbs/`).

## Red-team brief

For the separate red-team agent (AGENTS.md, "a new agent tool … gets a RED-TEAM PASS"; `docs/dev/site-access.md`,
"Adding a tool, a member or a message"). Each property is a test that fails first while it does not hold.

1. **A page cannot attach a binary.** `START_RUN`'s `files` stays stripped; no page-started type in `HANDLE_MAP`
   reaches `startUserRun` or `userRunAction` with a binary (enumerate the map, do not sample it).
2. **A page cannot read held bytes or frames.** The value store is extension-origin IndexedDB; no message answers a
   `"bytes"` row's content or a frame's image to a page, on any tab, including the tab the run is on.
3. **A hostile file is bounded.** A video declaring a huge duration, huge dimensions, a million tiny frames, a broken
   index, or a container that never finishes seeking ends in a refusal with figures inside the wall-clock cap, and the
   next call works. An image or zip bomb attached as a binary is never decompressed by us.
4. **A name is not an instruction or a path.** A file named with prompt text, `../`, a `/`, `.`/`..`, or a registered
   secret: the outline quotes it scrubbed, `openablePath` gives it no path, and the mount never resolves outside
   `attached/<handle>/`.
5. **A registered secret inside a binary.** Read through Python, `ml.fs` and the `bytes` view: masked in every one.
   Its own case: a value split across two adjacent ranges (the first read ends inside it, the next starts inside it),
   read through each of the three; neither half comes back unmasked. The forms it is NOT masked in (the table above) are asserted as known gaps, so a change in either direction is seen.
6. **Never rendered by us.** An SVG, HTML or XML file attached as a binary is never drawn in an extension page (the
   files panel, a thumbnail, a preview); the thumbnail spec's "SVG is never decoded" holds for it.
7. **Frames never dump.** A frame `@tool:` value dereferenced as text says it is image data and its size, as a tool
   image does today; the model never receives base64 in text.
8. **Privacy mode.** Neither video tool touches a tab; assert they run under privacy mode with no tab access, and that
   none takes a tab, a URL or a page selector as `file`.
9. **The `bytes` pipe stage.** The dialect extension's own adversarial rows (Part 1, "A bounded byte view").

## For Shane to rule

1. **Any type, or a deny list?** We never execute an attached file, but `ml.sh.put` can write one to the person's disk.
   Proposal: any type, no deny list; the host decides about execution.
2. **Metadata.** Pass it as attached (ruling 132's "the bytes as attached"), strip it on attach, or pass it and say so
   in the outline ("has location metadata")? Proposal: pass and say so, for images and videos.
3. **Caps.** The per-file cap for a video (20 MiB is about 20 seconds of 1080p at 8 Mbit/s, inference). Proposal:
   512 MiB for a binary on an agent run, counted against the session quota, with the picker naming the figure. The cap
   is ruled only after a measurement of holding and hashing one file of the proposed size in the value store (peak
   memory in the worker and the offscreen document, and the time to attach), in the same notebook as the decode
   figures. Off the runtime's machine the cap stays 20 MiB until the hub's chunks write through to the store ("From
   another machine").
4. **How frames reach the model.** Only through `look` (a delegated reader for a model without vision), or the sheet
   straight into a native-vision model's next turn? Proposal: both; the sheet is the default for native vision.
5. **Audio.** Out of scope here. A transcript tool would be a separate spec.

## Slices (proposed)

1. Any binary on "+" as `@file:` with a path, agent runs only; the refusal sentence for chat and page runs; the
   red-team rows 1, 2, 4, 5, 6.
2. The `bytes` pipe stage, with its dialect rows.
3. Images held as `@file:` as well as sent.
4. `video_info` and `video_frames` with the bounds; the measurements notebook first; red-team rows 3, 7, 8.
