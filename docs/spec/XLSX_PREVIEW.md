# Spec: an `.xlsx` file in the file overlay, as a table of its cell values

**Status: PROPOSED (2026-12-24). Nothing built.** Written from the code at main b5133dac. It extends the file preview
([FILE_ATTACHMENTS.md](FILE_ATTACHMENTS.md), "The preview, as built" and "The overlay"); every rule there holds unless
this file says otherwise.

A rule marked **(proposed)** is this spec's choice, not yet ruled.

## What it is for

The overlay answers "Not a text file" and a size for a workbook. A person who opens one wants to see what is in it.
This draws the values of one sheet as a table, and says on screen that it is not the whole workbook.

**Scope.** `.xlsx` only, cell values only. Not drawn: formatting, colours, column widths, charts, images, comments,
pivot tables, conditional formats. Not opened: `.xls`, `.xlsb`, `.xlsm`, `.ods`, an encrypted workbook. They keep "Not
a text file", their size and whatever the overlay offers for any file. This is one format chosen on purpose and no
framework for others: a further format needs its own spec.

It is for the person. The model gains no tool, no text and no new read: it opens a workbook with Python, as now.

## No library (proposed)

A workbook is a zip of XML parts. The candidates, measured 2026-12-24:

| | SheetJS 0.20.3 | A reader of our own |
| --- | --- | --- |
| Size added | 371 KB minified (123 KB gzipped) | a few hundred lines (estimate) |
| A 2.7 MB file whose sheet unpacks to 300 MB | accepted; about 600 MB of memory, with `sheetRows: 200` set | stops at the bound |
| Formats it parses | many, older binary Excel included | this one |
| Where it comes from | the vendor's CDN; the npm copy is 0.18.5 | this repo |

The second row decides it: the library's row limit cuts what it returns and not what it unpacks. The repo already
reads an untrusted zip under bounds (`src/python/pkg-archive.ts`: end record, central directory, local header, a
byte-counted inflate). Its zip half moves to a module both callers import, with the wheel's behaviour and its tests
unchanged; the sheet needs one addition, an inflate that hands over pieces and can stop early.

## Where each step runs

1. **Read.** The offscreen document reads the file through the preview's own ranged reader, so the hide rule and the
   byte mask apply first, and a hidden file is refused before a byte is read, as today.
2. **Parse.** A dedicated worker, one job at a time, gets the bytes, the sheet number, the bounds and one length (step
   3). It gets no session, no path and no registered value. It is killed at the deadline, and a crash fails that
   preview only (the shape `src/image-workers.ts` has).
3. **Mask, then cut.** The offscreen document masks every string that will be shown: each cell and each sheet name.
   The byte mask cannot see into a compressed part, so this is the mask that covers a workbook. The worker returns
   each string cut at the shown length PLUS the longest registered form's overlap (`maskOverlap`), so a value that
   crosses the cut is whole when it is masked; the document then cuts to the shown length.
4. **Answer.** Only masked strings leave the offscreen document. If the registered forms cannot be read, the answer is
   `unavailable`, never unmasked cells.

Nothing is stored, cached or logged at any step, and the overlay drops the table on close, as it does text.

**What the mask does not cover:** a value split across two cells, and a value Excel stored as a rounded number, whose
digits are then no longer the value. The first is also true of a CSV.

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
type Cell = string | { formula: true } | null;   // null: an empty cell
```

- A workbook is tried when the extension is `.xlsx` and the bytes start as a zip. Any refusal by the reader (not a
  workbook, encrypted, malformed, over a bound that cannot be cut) gives today's answer for a binary file: size, no
  `text`, no `table`. The person sees "Not a text file", never a parser's message.
- `sheet` past the last sheet, or sent for a file that is not a workbook, is `invalid` with a fixed sentence.
- `read` is the bytes read and `stopped` is false: the whole file was read. `cut` says what was not drawn.
- The worker's relay rebuilds `table` field by field, as it does the rest of the answer
  (`src/sw/sw-files-preview.ts`).
- Who may ask is unchanged: an extension page of this browser. A hub client is refused before any lookup, and no
  page-started message leads here.

## Bounds (proposed)

| Bound | Value | Past it |
| --- | --- | --- |
| The file | 16 MiB | binary answer |
| Entries in the zip | 2,000 | binary answer |
| Unpacked, `workbook.xml`, its rels, `styles.xml` | 2 MiB each | binary answer |
| Unpacked, `sharedStrings.xml` | 64 MiB, streamed | binary answer |
| Unpacked, the sheet | 64 MiB, streamed; stops as soon as a cap below is met | binary answer |
| Sheets listed | 100 | `cut: sheets` |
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

## Reading the XML

- A small scanner of our own over the inflated text: elements, attributes, text, CDATA, the five named entities and
  numeric references. No `DOMParser` (a worker has none).
- A part holding a `<!DOCTYPE` or any other entity is refused, so there is no entity expansion and no external
  reference.
- Part paths come from the workbook's rels and must name an entry of the same zip. An external target is refused.
  Nothing is ever fetched.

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
  61 in the 1900 system (where Excel has a day that did not exist), a negative one, and every time-only or elapsed
  format are drawn as the stored number.
- **"Not calculated".** A formula has no stored result when its `<v>` is absent, or is empty in a cell not typed as text.
  An empty `<v>` in a cell typed `t="str"` is a result: the empty text. openpyxl 3.1.5 writes every formula with an
  empty, untyped `<v>` and never a result (read in its source, `openpyxl/cell/_writer.py`; no saved file inspected). So
  a workbook Excel had calculated, loaded with its formulas and saved by openpyxl, loses all its results, and the words
  will also show on files a person made and an agent edited. A blank cell or a 0 there would be false.
- **Merged cells** show their value in the first cell, the rest empty. **Hidden rows and columns are drawn**, and
  hidden sheets are listed and marked: this is the person's own file, and leaving them out silently would be false.

## The overlay

- The table is the grid the CSV view uses (`r-df-table`), with column letters as the header and the sheet's own row
  numbers at the left. Row 1 is a row like any other: a workbook does not say whether it is a header.
- More than one sheet: a row of sheet names under the bar. Choosing one sends `files.preview` again with `sheet`.
- One line is always there: "Cell values only. Formatting, formulas and charts are not shown." When `cut` is not
  empty, it adds what was cut from the answer's own fields, for example "Showing the first 500 rows."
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
- a `<!DOCTYPE`, a custom entity, deep nesting, a cell reference such as `XFD1048576`, a repeated or descending row
  number and a shared-string index out of range give the binary answer or an absent cell, never an unbounded
  allocation;
- a rels target that is external, absolute or climbs with `..` is not followed;
- a hidden file is refused with no byte read, a hub client is refused, and a page cannot send `sheet`;
- a cell holding markup, a `javascript:` link or direction-changing characters is inert text.

## Slices

1. The zip half of `pkg-archive.ts` moved to a shared module. No behaviour change.
2. The reader, its worker, the command's two fields and the overlay's table, for a file in `/files/`. One change: any
   part alone would be code only tests reach. Before it merges, 20,000 rows by 10 columns is measured against the 10 s
   bound twice: with shared strings, as Excel writes text, and with inline strings, as openpyxl does.
3. The same for a file in a folder on disk, whose bytes come through the host (`src/session/files-mounts.ts`). Until
   then it keeps "Not a text file".

## Questions for the ruling

1. Own reader, no library: agreed?
2. Two optional fields on `files.preview`, or a command of its own? Proposed: the fields, because who may ask, the
   hide rule and the refusals are then the same code.
3. "Not calculated" for a formula with no stored result. The alternative is to show the formula itself.
4. The bounds, the 16 MiB file above all.
