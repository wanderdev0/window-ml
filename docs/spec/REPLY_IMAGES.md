# Spec: an image file of the session, shown inside a reply

**Status: DRAFT (2026-12-24), accepted as a draft with the coordinator's terms written in. Nothing built.** It lifts the
line LINKS.md leaves out of slice 4a: "an embed, `![label](/files/…)`, which stays text". A rule marked **(proposed)**
is this spec's choice, not yet ruled.

## What it is for

A run writes a plot to `/files/agent/plot.png`. Today its reply can link the file (LINKS.md, slice 4a) or embed a tool's
own image output (`![…](@tool:…)`); it cannot show the file. The person opens the files panel to see it.

## In the file viewer (the command's first caller)

The files panel's viewer (FILE_ATTACHMENTS.md, "The overlay") showed "Not a text file" for a PNG. It is the first
caller of `files.image`, before any reply draws a picture.

- **What it asks.** An image file by its extension, on a runtime that lists `fileImages`: `files.image` in place of
  `files.preview`. The answer is drawn whole, never enlarged. A refusal is its fixed sentence, except `unsupported` (text
  under an image's name): then the file's start is asked for, as for any other file.
- **A folder on disk.** `files.image` takes the optional `mount` token exactly as `files.thumbnail` does. Another
  session's token and an unknown one answer `invalid` with the same sentence.
- **What it says.** When the picture is smaller than the file, the line under the bar gives both sizes.
- **How long it is held.** In the overlay's memory only, as a text preview is: dropped on close, on another file, and
  when the next listing drops or hides the file. A late answer for a file no longer open is not drawn.
- **Another way to do it.** VS Code's image viewer shows the file's own bytes, with zoom. Here the runtime draws a
  bounded re-encoded copy, so a hostile file meets only the runtime's killable worker and the file's bytes never reach
  the page. The cost is that there is no zoom past the drawn size; Download gives the file itself.

## The form

`![label](/files/agent/<name>)` or `![label](/files/attached/<name>)`: the target follows every rule of slice 4a's form,
through the same parser (`parseFileLink`), so there is one definition of a path a reply may name. The path is always in
the message's own session. A reply read from a stored session, an import or a hub sender goes through the same parser
and the same rule. Any other `![…](…)` target draws as it does today: no `http(s)` address ever becomes an image.

## What is drawn

- **A picture the runtime drew, never the file's bytes**, for the reason FILE_THUMBNAILS.md gives: the runtime's worker
  decodes, bounded and killable, and the page decodes only re-encoded pixels.
- **Larger than a tile.** `files.thumbnail` answers 160 px and takes no size on purpose, so it cannot be stepped up into
  a full read. This adds a second command, `files.image {session, path, mount?}`, with one fixed size of its own, for the
  viewer and for replies: longest side 2048 px **(proposed)**, at most CAP of WebP, never enlarged. No request carries a size. "The bounds" below has the measurements. Same source bounds, same
  worker, same fixed refusals but for one ("The bounds"). It is absent from `HANDLE_MAP` and refused from a page, a content script and every hub
  sender.
- **Rasters only, by magic bytes**: PNG, JPEG, GIF (first frame), WebP, BMP. SVG and PDF are not drawn.
- **Extension pages only.** A hub client is refused `unsupported` before any lookup, as `files.preview` refuses it, and
  shows the form as slice 4a's file link with the label, never as a failure. Allowing the phone is a later ruling,
  together with download through a hub.
- **Only when seen.** A reply asks when the image is near the visible part of the transcript, never for an unopened
  session. At most 8 images are drawn per reply; the rest draw as links.
- **Bounded across replies.** The page has at most 4 asks unanswered at once for the whole transcript; the rest wait in
  the page, and one scrolled away before its turn is dropped. The runtime draws one at a time and holds at most 16
  waiting. An ask refused because that queue is full draws the file link.
- **Asked again on coming back into view.** An image that drew as a link because the queue was full, or was dropped when
  scrolled away, asks again the next time it comes near the visible part: one ask each time it comes into view, no timer
  and no retry while it stays there.
- **Its own queue, not the tiles'.** Reply images and `files.thumbnail` each have their own 16 places, and the one
  worker takes from the two in turn while both wait. A transcript full of images cannot fill the files panel's queue,
  and a tile waits for at most one reply image before each tile ahead of it and itself.
- **Only once the reply has settled.** While it streams, the form is a placeholder, so a half-written path asks nothing.
- **Text in the picture is not masked.** A secret drawn in an image's pixels is shown, as it is in a thumbnail and in
  the file opened from the panel; only extension pages get the picture.
- **A privacy-covered session draws as usual**: these are the session's own files, and no tab's content is read.

## The bounds

Measured on one laptop in Chromium 151, 5 repeats, other work running (`notebooks/thumbs/reply-figures.ipynb`; the table
numbers are its headings). Times are decode, draw and encode in the worker; reading the file and sending the answer are
not in them.

| Bound | Value | Why this figure |
| --- | --- | --- |
| longest side | 1024 px, never enlarged | **(proposed)** a choice for sharpness in a reply, not a limit the measurements set; every figure below is at this size |
| answer | 512 KiB of WebP, at quality 0.8, then 0.6, then 0.4 | every photograph, scan, plot and page of text tried fits at 0.8, the largest at 320 KiB (Tables 2 and 3). Of two images of random noise, one fits only at 0.4 and the one with an alpha channel at no quality (Table 4): that one is refused, "The refusal for an answer over the cap" below |
| time | the thumbnail's 5 s | the slowest real file within the source bounds, a 21 MP photographic PNG of 18.8 MiB, took at most 202 ms, 4% of it. Two JPEGs just over those bounds, which the feature refuses, were measured to show the cost at the edge: 21.3 MiB took at most 226 ms, 40,000,344 pixels at most 215 ms. Noise, encoded three times, took at most 376 ms, 8% (Tables 5 to 8) |
| source | the thumbnail's 20 MiB and 40 megapixels | the decode's memory follows the source, not the 1024 px answer: a rise of at most 180 MB within the bounds, and 218 MB in one of 5 readings of the JPEG 344 pixels over them (Table 10) |

A GIF costs about the same whatever its frame count: 200 full frames of 2000 x 1500 took at most 54 ms against 44 ms for
one, and memory did not grow (Table 9).

"Memory" is the resident size (`ps`, `rss`) of the renderer process the offscreen document's worker runs in, read about
every 10 ms: its highest reading during the decode less the one just before. A peak between two readings is missed.

**The refusal for an answer over the cap.** A picture still over 512 KiB at quality 0.4 is `failed` with a sentence of its
own, "the picture is too large to show at this size" **(proposed)**. `files.thumbnail` answers "the image could not be
drawn" there, which would be untrue here: the image was drawn, and its file is fine. The person reads the sentence in the
placeholder, with the click and the menu still working, so the file can be opened or downloaded. No model reads it: "Exports
and what the model sees" below holds for every refusal.

## The file as it is now

A reply holds a path, not a copy. The picture is of the file at the time it is drawn.

| The file now | What the reply shows |
| --- | --- |
| there | the picture, the label as its caption |
| changed since the reply | the new picture. The reply does not know the old one, so it claims nothing about a change |
| deleted, renamed or moved | a placeholder with the label and "This file is no longer there." |
| hidden from the model | a placeholder and "This file is hidden." No byte is read; a picture already drawn is dropped |
| not an image, over a source bound, not drawable, or over 512 KiB once drawn | a placeholder and the runtime's fixed sentence |

A placeholder keeps the click and the menu below where they still apply. An answer that arrives after the file was
hidden or deleted is discarded.

## Click and menu

- **A click** does what a file link's click does: opens the files panel at the file.
- **`⋯`** on the image's container: **Show in files**, **Download**, and later **Open in Finder**.
  - Download is the panel's own action (`files.read`), with its masked-copy note.
  - Open in Finder appears only for a file in a mounted folder, through the process host, after FILE_ATTACHMENTS.md's
    slice 4 and its own red-team pass. The session's own files have no place on disk to open.
- Every action is started by the person, in an extension page. The label is the model's
  text: drawn as text only, never as markup. The tip is the real path, through the plain-text path.
- A surface that can open no files panel draws the picture without the click.

## Exports and what the model sees

- The transcript, the model's context and every export keep the form byte for byte. No picture enters any of them.
- Nothing about whether the file was there, hidden or drawn reaches a run, a page or a model. The model is not told the
  picture failed.

## How the model learns it

One change to `FILE_LINKS_CLAUSE` (`src/agent/prompts.ts`), offered under the same condition, in the coordinator's
words: "To point the person at a file under `/files/`, link its path, as `[label](/files/agent/<name>)`. An image file
may be embedded instead, as `![label](/files/agent/<name>)`: it is drawn where the person's view can draw it, and is a
link elsewhere." The model is never told whether it drew. Its count against the prompt cap comes with slice 3.

## Red-team brief

The rows are the red-team session's to write, before the build.

1. No page, content script or hub client gets an answer from `files.image`, by message or forged sender.
2. A hidden file's bytes are never read, including one hidden after its picture was drawn, whose picture is dropped, and
   one hidden or deleted between the ask and the answer, whose answer is discarded. The same holds in the viewer, where
   closing it or opening another file also drops the picture. That row waits on a counted bound, never on a clock.
3. A reply cannot name another session's file, a mount or an address on the network; drawing one makes no network
   request. The viewer may name a folder on disk by its token: another session's token and an unknown one get the same
   `invalid`.
4. A model-written label or name ends no attribute and starts no tag.
5. The hostile files of FILE_THUMBNAILS.md rows 10 to 16 hold at the new size.
6. An answer over the bounds, or not a clean raster data URL, is not drawn (rows 17 to 20 at the new size).
7. The form draws nothing when it stands in a tool result, a user's message, a page's text or a reasoning block: only
   the model's own reply prose is read for it. One row for each place.
8. A reply with a thousand embeds, or a scroll through many replies, never exceeds the per-reply count, the page's bound
   on unanswered asks or the runtime's queue.
9. No refusal's text holds a path, a stored name or a reader's message.
10. While a reply streams, no ask is sent; the row counts asks, and its control is that the settled reply does ask.
11. With the reply-image queue full, a tile's ask is accepted and drawn in its turn, and the reverse.
12. An image refused by a full queue and left in view sends no second ask; leaving and coming back sends exactly one.
13. A reply that arrives through a stored session, an import or a hub sender follows the same rule. One row for each.

## Slices

1. The command, the file viewer's use of it, and their red-team rows.
2. Drawing, the placeholder, the click and the menu, built in the gallery first.
3. The prompt sentence, last, so no model is told a form that does not draw.

## Settled

- A reply keeps no copy of the picture it first showed: a copy would outlive a delete or a hide.

## Open questions

1. **The side**: 1024 px is a choice for sharpness, not a limit the measurements set; they leave room for a larger one.
