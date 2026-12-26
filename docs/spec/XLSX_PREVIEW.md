# Spec: an `.xlsx` file in the file overlay, as a table of its cell values

**Status: design ACCEPTED by the coordinator (2026-12-24). Slices 1, 2 and 3 built.** Written from the code at
main b5133dac. It extends the file preview
([FILE_ATTACHMENTS.md](FILE_ATTACHMENTS.md), "The preview, as built" and "The overlay"); every rule there holds unless
this file says otherwise.

## What it is for

The overlay answers "Not a text file" and a size for a workbook. A person who opens one wants to see what is in it.
This draws the values of one sheet as a table, and says on screen that it is not the whole workbook.

**Scope.** `.xlsx` only, cell values only. Not drawn: formatting, colours, column widths, charts, images, comments,
pivot tables, conditional formats. Not opened: `.xls`, `.xlsb`, `.xlsm`, `.ods`, an encrypted workbook. They keep "Not
a text file", their size and whatever the overlay offers for any file. This is one format chosen on purpose and no
framework for others: a further format needs its own spec.

It is for the person. The model gains no tool, no text and no new read: it opens a workbook with Python, as now.

## No library

A workbook is a zip of XML parts. The candidates, measured 2026-12-24:

| | SheetJS 0.20.3 | A reader of our own |
| --- | --- | --- |
| Size added | 371 KB minified (123 KB gzipped) | a few hundred lines (estimate) |
| A 2.7 MB file whose sheet unpacks to 300 MB | accepted; about 600 MB of memory, with `sheetRows: 200` set | stops at the bound |
| Formats it parses | many, older binary Excel included | this one |
| Where it comes from | the vendor's CDN; the npm copy is 0.18.5 | this repo |

The second row decides it: the library's row limit cuts what it returns and not what it unpacks. The repo already
reads an untrusted zip under bounds (`src/zip-reader.ts`: end record, central directory, local header, a
byte-counted inflate), which the wheel check uses. That is the module both callers import, the wheel's behaviour
unchanged; the sheet needs one addition, an inflate that hands over pieces. It is the one JavaScript reader of a
workbook in the repo: any later use takes this module.

## Where each step runs

1. **Read.** The offscreen document reads the file through the preview's own ranged reader, so a hidden file is
   refused before a byte is read, as today. The reader's secret mask runs on these bytes too; "The mask on a zip's own
   bytes" says what that does.
2. **Parse.** A dedicated worker, one job at a time, gets the bytes, the sheet number, the bounds and one length (step
   3). It gets no session, no path and no registered value. It is killed at the deadline, and a crash fails that
   preview only (the shape `src/image-workers.ts` has).
3. **Mask, then cut.** The offscreen document masks every string that will be shown: sheet names, text, and the
   renderings of numbers, dates, booleans and errors. Each is masked as
   served text (`fakeServedText` in `src/secret-fake.ts`), JSON text in a cell per string literal, with the session's
   forms: a value reads as the session's stand-in of the same length, or `*`. The worker returns each
   string cut at the shown length PLUS the reader's own overlap (the larger of `fakeOverlap` and `maskOverlap`), so a
   value that crosses the cut is whole when it is masked; the document then cuts to the shown length. A value written
   with JSON escapes can be longer than that overlap, so in a string the worker cut, the start of a value at its end is
   masked with `*`.
4. **Answer.** Only masked strings leave the offscreen document. If the registered forms cannot be read, the answer is
   `unavailable`, never unmasked cells.

Nothing is stored, cached or logged at any step, and the overlay drops the table on close, as it does text.

**What the mask does not cover:** a value split across two cells, and a value Excel stored as a rounded number, whose
digits are then no longer the value. The first is also true of a CSV.

## The mask on a zip's own bytes

The ranged reader replaces each match of a registered form in the bytes it serves, in place and at the same length. It
does not know the file is a zip. A value inside a compressed part is not there as its own bytes, so it is not found:
step 3 is the mask that covers a workbook. Two cases remain where the replacement does change the zip:

- A part stored without compression holds its text as it is, so a registered value in it is replaced.
- A form can match compressed bytes, a header or the directory by chance. That is rare: a registry value has at least 8
  characters (`REGISTRY_MIN_VALUE`, `src/secret-registry.ts`), and a form made from the settings, such as the server's
  host, at least 4 (`src/secret-scrub.ts`).

Inflating does not notice such a change. Measured 2026-12-24 on one generated sheet (1.0 MB, 232 KB compressed), 4
bytes overwritten with `*` at a random place, 400 times: 18 gave an inflate error, 373 a wrong length, and 9 the right
length with wrong content. The size check `zip-reader.ts` makes would pass those 9, and the person would read wrong
figures.

So the reader checks the CRC-32 the directory declares for every part it reads, to the part's last byte, before
anything from that part is answered. A mismatch gives the binary answer. A changed header or directory gives the
binary answer through the checks under "The zip", or through that CRC. A workbook with a registered value in an
uncompressed part it reads is therefore not previewed.

## The command

`files.preview` gains one optional request field and one optional answer field. Nothing existing changes type or
meaning.

```ts
// request
sheet?: number;          // 0-based; absent = the first sheet that is not hidden. A safe integer >= 0, else `invalid`

// answer (FilePreview): present only for a workbook that was read; `text` is then absent
table?: {
    sheets: { name: string; hidden?: true }[];   // in the workbook's order, masked
    sheet: number;                               // which one `rows` is from
    rows: { n: number; cells: Cell[] }[];        // n: the row's own number in the sheet; empty rows are left out
    columns: number;                             // the widest row drawn, at most the column cap
    cut: ("rows" | "columns" | "cells" | "sheets")[];   // which bounds were met; empty = the whole sheet
};
type Cell = string
    | { date: string; stored: string }   // a number drawn as a date, and the number as stored; both masked
    | { formula: true }                  // no stored result
    | null;                              // an empty cell
```

- A workbook is tried when the extension is `.xlsx` and the bytes start as a zip. Any refusal by the reader (not a
  workbook, encrypted, malformed, over a bound that cannot be cut) gives today's answer for a binary file: size, no
  `text`, no `table`. The person sees "Not a text file", never a parser's message. There is one exception:
- An element the reader does not know among the rows is refused as `unsupported`, an error code the command already
  had, with one more fixed sentence of ours: "this sheet holds something the preview does not read". It repeats nothing
  from the file. It goes where the rest of the answer goes, to the extension page that asked, and to no model, log,
  export, run record or hub client.
- `sheet` past the last sheet listed, of another type, or sent for a file that is not a workbook, is `invalid` with a
  fixed sentence that repeats nothing from the file or the request. A file on a mount answers the same way (below, "A
  file in a folder on disk").
- A chart sheet is listed. Choosing it answers no rows, and its part is not read. With no `sheet`, the first worksheet
  not hidden is answered, or the first sheet when there is none.
- `max` bounds the text of a text file only.
- `read` is the bytes read and `stopped` is false: the whole file was read. `cut` says what was not drawn.
- The worker's relay rebuilds `table` field by field, as it does the rest of the answer
  (`src/sw/sw-files-preview.ts`).
- Who may ask is unchanged: an extension page of this browser. A hub client is refused before any lookup, and no
  page-started message leads here.

## Bounds

| Bound | Value | Past it |
| --- | --- | --- |
| The file | 16 MiB | binary answer |
| Entries in the zip | 2,000 | binary answer |
| Unpacked, `workbook.xml`, its rels, `styles.xml` | 2 MiB each | binary answer |
| Unpacked, `sharedStrings.xml` | 64 MiB, streamed | binary answer |
| Unpacked, the sheet | 64 MiB, streamed | binary answer |
| Sheets listed | 100 | `cut: sheets` |
| Characters in a sheet's name | 255 (`XLSX_BOUNDS.name`) | binary answer |
| Rows drawn | 500 | `cut: rows` |
| Columns drawn | 50 | `cut: columns` |
| Characters in a cell | 1,000 | `cut: cells` |
| Text in the answer | 256 KiB (`FILE_PREVIEW_MAX`), whole rows only | `cut: rows` |
| Time, read and parse together | 10 s (`PREVIEW_READ_TIMEOUT_MS`) | `unavailable`, the worker killed |

A preview of text reads 256 KiB of a file's start. A zip's directory is at its END, so a workbook has to be read
whole: that is why the file has its own, larger bound. For scale, a generated sheet of 20,000 rows by 10 columns is a
4.6 MB file, and one of 100,000 by 10 is 23 MB.

The sheet is read first, and `sharedStrings.xml` after it, keeping only the strings the drawn cells name. A large
strings part therefore costs time and not memory.

Meeting a cap stops what is kept, not the read: the rest of the sheet still goes through the CRC and the reference
checks below, and nothing is built from it. "The first 500 rows" is only true if no earlier row comes later.

The measurement in slice 2 left the values as they are. The deadline is tested with an injected clock: no test ends by
real time.

## The zip

The binary answer is given for:

- an entry with the encrypted flag, zip64, a multi-part archive, or a method other than stored or deflate;
- two entries with the name of a part that is read, letters in any case;
- an entry whose range (local header to the end of its data) overlaps another entry's or the directory;
- a local header whose name is not the directory's;
- a part whose unpacked size or CRC-32 is not what the directory declares.

`readEntries` already refuses the first group. The rest are the workbook reader's own checks, so the wheel's behaviour
does not change.

## Reading the XML

- A small scanner of our own over the inflated text: elements, attributes, text, CDATA, the five named entities and
  numeric references. No `DOMParser` (a worker has none).
- A part holding a `<!DOCTYPE` or any other entity is refused, so there is no entity expansion and no external
  reference.
- Part paths come from the package's and the workbook's rels and must name an entry of the same zip. A target is
  relative to the part's folder; one leading `/` means from the zip's root, which is how openpyxl writes a sheet's. The
  name must be the entry's own bytes: nothing is decoded, case-folded or normalised. For a part that is needed, a
  scheme, `//`, a backslash, a `.`, `..` or empty segment, or `TargetMode="External"` gives the binary answer, and so
  does a second entry of the name, letters in any case. Nothing is ever fetched.
- A part that is not UTF-8, is not whole and well formed, nests past 256 elements or holds a tag past 64 KiB is refused.
  Attributes are checked only on an element whose attributes are read: `<f a=b c>` is accepted, and nothing of it is
  used.
- An element the reader does not know among the rows, a row's cells, a cell's parts or a shared string refuses the
  workbook: leaving it out could leave out values without saying so. `extLst`, which holds no value, is passed over.
  This one refusal has its own fixed sentence, as `unsupported` ("The command").
- A malformed reference refuses the workbook (the binary answer) and is never drawn as an absent cell: a row number
  that repeats or descends, a cell reference that is outside its row, repeats or descends in it, or is past
  `XFD1048576`, and a drawn cell whose shared-string index is out of range. A row or cell with no reference, which the
  format allows, takes the next position.

## What a cell shows

A figure a person reads is true or absent.

| In the file | Shown |
| --- | --- |
| Text (shared, inline, or a formula's text result) | the text; a rich text's runs joined, its phonetic guide left out |
| A number | the digits as stored: 15% is `0.15`, a currency has no symbol |
| A number whose style is a date | `2026-12-24`, with the time when it has one |
| A date stored as ISO 8601 text (`t="d"`) | that text, as stored; the style is not consulted |
| A boolean, an error | `TRUE`, `#N/A` |
| A formula with a stored result | the result |
| A formula with NO stored result | the words "not calculated", muted, with a tip |

- **Dates.** A workbook stores a date as a day count, and only its style says it is a date; without `styles.xml` every
  date would read as a number such as 46380. Drawn as a date: the built-in formats 14 to 17 and 22, and a custom
  format with a `y` or `d` outside quotes, brackets and escapes. The workbook's 1904 flag is honoured. A count below
  61 in the 1900 system (where Excel has a day that did not exist), a negative one, one past the year 9999, and every
  time-only or elapsed format are drawn as the stored number. Only a format's first section is read, and a format that
  picks its section by a condition (`[>100]`) is not a date. A stored number longer than a cell shows is not one either:
  it is cut like any other text.
- **A date's tip is the number as stored.** The date is our reading of a style, so the number behind it can be seen.
  The tip is plain text (`cursorTipPlain`). When the mask changes the stored number, the cell shows that masked number
  and no date: the date would give the value back. When it changes the date's text, the cell shows the masked text and
  no stored number, for the same reason.
- **"Not calculated".** A formula has no stored result when its `<v>` is absent, or is empty in a cell not typed as
  text. An empty `<v>` in a cell typed `t="str"` is a result: the empty text. openpyxl 3.1.5 writes every formula with
  an empty, untyped `<v>` and never a result (read in its source, `openpyxl/cell/_writer.py`; no saved file inspected).
  So a workbook Excel had calculated, loaded with its formulas and saved by openpyxl, loses all its results, and the
  words will also show on files a person made and an agent edited. A blank cell or a 0 there would be false.
- **Merged cells** show their value in the first cell, the rest empty. **Hidden rows and columns are drawn**, and
  hidden sheets are listed and marked: this is the person's own file, and leaving them out silently would be false.

## The overlay

- The table is the grid the CSV view uses (`r-df-table`), with column letters as the header and the sheet's own row
  numbers at the left. Row 1 is a row like any other: a workbook does not say whether it is a header.
- More than one sheet: a row of sheet names under the bar. Choosing one sends `files.preview` again with `sheet`.
- One line is always there, without a click and also when nothing was cut: "Cell values only. Formatting, formulas and
  charts are not shown." When `cut` is not empty the same place adds one fixed sentence for each kind in it (rows,
  columns, sheets, long cells), its figure from the answer or the bound. No text from the workbook goes into this line.
- A sheet with no rows, a chart sheet included, says "No cell values in this sheet." One whose only values are past the
  last column drawn says "No cell values up to column AX." (the last column drawn, AX today: the letters are built from
  `XLSX_BOUNDS.columns`).
- No rendered/raw switch: there is no raw text to switch to.
- Every string from the file is drawn as a text node. None goes into a tooltip that renders markdown, a link or HTML;
  a hyperlink cell shows its text and is not clickable.
- A binary file is still never given to a file-type renderer. The runtime answers with a table and the overlay draws
  it; the renderer registry is not involved.

## Red-team rows

Written by a red-team session and not by the builder, before the build lands:

- a registered value in a shared string, an inline string, across two runs of one rich text, in a formula's stored
  result and in a sheet name never reaches the client; nor does one that crosses the cell's cut;
- the worker is sent no registered value, no path and no session;
- a sheet or strings part that unpacks past its bound, or past the size it declares, stops at the bound, and a part
  that never ends is ended by the deadline;
- a `<!DOCTYPE`, a custom entity, deep nesting, and each malformed reference under "Reading the XML" give the binary
  answer, never an absent cell or an unbounded allocation, also when the bad row comes after the last row drawn;
- each refusal under "The zip" gives the binary answer, and so does a part changed at the same length after its CRC
  was written;
- a registered all-digit value stored in a numeric cell does not reach the client, nor does it as a date or in a
  date's tip; a registered value in a hidden sheet's name is masked;
- a registered value equal to a date's drawn text, and one equal to its stored number: the cell shows the masked text
  alone, and there is no tip that gives the other back;
- the `table` reaches no model, no log, no export and no run record, and nor does the `unsupported` refusal;
- the `invalid` and `unsupported` sentences echo nothing from the file or the request;
- a rels target with one leading `/` is followed and reads the same sheet as the relative form (the control); a scheme,
  `//`, a backslash, a `..` segment, External on a part that is needed, a percent-encoded form and a second entry of the
  name each give the binary answer, and nothing is fetched in any of them;
- a hidden file is refused with no byte read, a hub client is refused, and a page cannot send `sheet`;
- a cell holding markup, a `javascript:` link or direction-changing characters is inert text.

## A file in a folder on disk

A workbook in a folder listed through the host opens as one in `/files/` does: the same reader, bounds, answer and
table. What differs is how its bytes are read and masked (`src/session/files-mounts.ts`, `src/sw/sw-mount-book.ts`,
`src/session/mount-book-serve.ts`).

- **Judged first, as any file there.** `.git`, the session's hide rules, the host's `secret` and `protected` marks and
  symlinks are refused before a byte is read, with a `sheet` or without. Each chunk is read against the file as it was
  judged. One that changes meanwhile is judged and read again once, and then refused: no table mixes two versions.
- **What is read.** For a name ending `.xlsx`, 4 bytes. If they start a zip of at most 16 MiB, the whole file is read;
  a larger one is the binary answer, and any other content is read as the text or binary file it is.
- **The bytes are pulled.** The parser runs in the offscreen document. A message from the service worker is delivered to
  every extension page that listens, so none holds the file's bytes. The worker sends a random ticket, and the offscreen
  document asks for one chunk of 512 KiB at a time. The worker answers only that document, only for a live ticket and
  only for the next offset. A wrong offset, a failed read, the last chunk, the deadline and the end of the request each
  end the ticket. A page cannot send either message.
- **Masked in the offscreen document,** by the code and the session's forms that mask a workbook in `/files/`, before
  the sheet is answered. When the forms cannot be read no chunk is asked for, and the answer is `unavailable`.
- **One at a time.** One workbook from disk is read at a time per runtime, and up to 8 wait. Past that the answer is
  `unavailable`, with no call to the host. The 10 s covers the wait, the host, the parse and the mask together, counted
  from the ask. Past it nothing more is read.

Two differences from other files that a person can see:

- **A masked value is drawn differently from a text file's in the same folder.** Text from a mount shows
  `[REDACTED:<NAME>]`; a workbook's cell shows the session's stand-in or `*`, as one in `/files/` does. A second masking
  path for one table was the other choice.
- **A registered value in a part the zip stores uncompressed.** In `/files/` the file's bytes are masked before the zip
  is read, so that part no longer matches its CRC, and the answer is "Not a text file". Bytes from a mount are not
  masked on their way to the parser, so the workbook is read and the value is masked in its cell. Neither shows the
  value.

## Slices

1. BUILT: the zip half of `pkg-archive.ts` moved to a shared module, `src/zip-reader.ts`. No behaviour change.
2. BUILT: the reader, its worker, the command's two fields and the overlay's table, for a file in `/files/`. One change:
   any part alone would be code only tests reach. The owner confirmed on 2026-12-24 that the preview is wanted now.
   The fields are new wire members, so the red-team rows are on the branch before it merges. Measured in the built
   extension on a laptop, from opening the file to the grid drawn, five opens each, 20,000 rows by 10 columns:
   314 to 336 ms with inline strings (openpyxl, 0.9 MB) and 317 to 330 ms with shared strings (xlsxwriter, 1.2 MB),
   against the 10 s bound. `XLSX_MEASURE=<file>` on `tests/e2e/xlsx-preview.spec.mjs` repeats it.
3. BUILT: the same for a file in a folder on disk, whose bytes come through the host ("A file in a folder on disk").
   Measured as slice 2 was, five opens each, with host 0.14.0, whole-second file times and no registered secret, median
   and longest: 247 and 314 ms for 20,000 rows by 10 columns (1.3 MB), and 956 and 1,000 ms for a 16.6 MB file just
   under the 16 MiB bound. The 10 s stays.

## Ruled (2026-12-24)

1. An own reader, no library.
2. Two optional fields on `files.preview`, not a command of its own: who may ask, the hide rule and the refusals are
   then the same code.
3. "Not calculated" for a formula with no stored result, the empty untyped `<v>` included. The formula is not shown.
4. The bounds as listed, 16 MiB for the file included, subject to slice 2's measurement.
