// xlsx-read.ts — reads one sheet's cell values out of an untrusted `.xlsx` under bounds: the zip's own checks, the parts the workbook's rels name, and the cells, each refused rather than guessed (XLSX_PREVIEW.md). Pure: no `chrome`, no network, no session; it runs in xlsx-worker.ts.

import { inflatePieces, readEntries, type ZipEntry } from "../zip-reader";
import { crc32Update } from "../crc32";
import { XmlRefusal, xmlScanner, type XmlAttrs, type XmlEvents } from "./xlsx-xml";
import { dateOf, isDateFormat } from "./xlsx-dates";
import { XLSX_BOUNDS, type RawCell, type RawSheet, type XlsxReply } from "./xlsx-wire";
import { FILE_PREVIEW_MAX } from "./session-host";

/** Thrown for a workbook this reader does not read. */
class Refused extends Error {}
/** Thrown for an element among the rows that this reader does not know: leaving it out could leave out values. */
class Unread extends Error {}

/** Rows and columns a sheet can have (`XFD1048576`). */
const ROW_LAST = 1_048_576, COLUMN_LAST = 16_384;

/** Whether two byte ranges hold the same bytes. */
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * The zip's entries, with what `readEntries` leaves to its caller checked: the entry count, each local header's name
 * against the directory's, and no two ranges (local header to the data's end) over each other or the directory.
 * @param b the file
 */
function entriesOf(b: Uint8Array): ZipEntry[] {
    const entries = readEntries(b);
    if (!Array.isArray(entries) || entries.length > XLSX_BOUNDS.entries) throw new Refused();
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), utf8 = new TextEncoder();
    const ranges = entries.map((e): [number, number] => {
        if (dv.getUint32(e.offset, true) !== 0x04034b50) throw new Refused();
        const nameLen = dv.getUint16(e.offset + 26, true), data = e.offset + 30 + nameLen + dv.getUint16(e.offset + 28, true);
        if (!same(b.subarray(e.offset + 30, e.offset + 30 + nameLen), utf8.encode(e.name))) throw new Refused();
        return [e.offset, data + e.csize];
    }).sort((x, y) => x[0] - y[0]);
    // the directory starts at the end record's offset field; readEntries found that record, the last one in the file
    let end = b.length - 22;
    while (dv.getUint32(end, true) !== 0x06054b50 || end + 22 + dv.getUint16(end + 20, true) > b.length) end--;
    ranges.push([dv.getUint32(end + 16, true), 0]);
    for (let i = 1; i < ranges.length; i++) if (ranges[i - 1]![1] > ranges[i]![0]) throw new Refused();
    return entries;
}

/** The one entry of a part's name, byte for byte; none, or a second whose name differs only in case, refuses. */
function entryOf(entries: readonly ZipEntry[], name: string): ZipEntry {
    const low = name.toLowerCase(), like = entries.filter((e) => e.name.toLowerCase() === low);
    if (like.length !== 1 || like[0]!.name !== name || like[0]!.dir) throw new Refused();
    return like[0]!;
}

/** Read one part through the scanner, piece by piece, to its last byte, its CRC-32 checked against the directory's. */
async function scan(b: Uint8Array, e: ZipEntry, max: number, on: XmlEvents): Promise<void> {
    const xml = xmlScanner(on);
    let crc = 0;
    const no = await inflatePieces(b, e, max, (piece) => { crc = crc32Update(crc, piece); xml.write(piece); });
    if (no || crc !== e.crc) throw new Refused();
    xml.end();
}

/** Whether `path` is these elements from the root. */
const at = (path: readonly string[], ...names: string[]): boolean => path.length === names.length && names.every((n, i) => path[i] === n);

/** A whole number at least 0 as an attribute writes it, or null. */
const whole = (s: string | undefined): number | null => s !== undefined && /^\d{1,10}$/.test(s) ? Number(s) : null;

/** One relationship of a part: what kind (its type's last word) and the entry it names, null when it may not be followed. */
interface Rel { kind: string; target: string | null }

/**
 * The entry a relationship's target names: relative to the part's folder, or from the zip's root with one leading `/`
 * (as openpyxl writes it). Null for a URL, `//`, a backslash or a `.`, `..` or empty segment. Nothing is decoded: the name
 * must be the entry's own bytes.
 * @param target as written
 * @param folder the folder of the part the rels belong to, `""` or ending in `/`
 */
function targetOf(target: string, folder: string): string | null {
    const from = target.startsWith("/") ? target.slice(1) : folder + target;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) || target.includes("\\")) return null;
    return from.split("/").some((s) => s === "" || s === "." || s === "..") ? null : from;
}

/** The relationships of the part `name`, by id. */
async function relsOf(b: Uint8Array, entries: readonly ZipEntry[], name: string): Promise<Map<string, Rel>> {
    const folder = name.slice(0, name.lastIndexOf("/") + 1), out = new Map<string, Rel>();
    await scan(b, entryOf(entries, `${folder}_rels/${name.slice(folder.length)}.rels`), XLSX_BOUNDS.part, { open(path, attrs) {
        if (path.length === 1 && path[0] !== "Relationships") throw new Refused();
        if (!at(path, "Relationships", "Relationship")) return;
        const a = attrs(), id = a.get("Id"), type = a.get("Type"), target = a.get("Target");
        if (id === undefined || type === undefined || target === undefined || out.has(id)) throw new Refused();
        out.set(id, { kind: type.slice(type.lastIndexOf("/") + 1), target: (a.get("TargetMode") ?? "Internal") === "Internal" ? targetOf(target, folder) : null });
    } });
    return out;
}

/** The entry a relationship names, refused when it may not be followed. */
const followed = (r: Rel | undefined): string => { if (!r?.target) throw new Refused(); return r.target; };
/** The one relationship of a kind, or undefined. */
function only(rels: ReadonlyMap<string, Rel>, kind: string): Rel | undefined {
    const all = [...rels.values()].filter((r) => r.kind === kind);
    if (all.length > 1) throw new Refused();
    return all[0];
}

/** What the workbook part says: its sheets, how many there are past the ones kept, and the 1904 flag. */
interface Book { sheets: { name: string; hidden: boolean; rel: string }[]; more: boolean; from1904: boolean }

/** Read the workbook part. */
async function bookOf(b: Uint8Array, e: ZipEntry): Promise<Book> {
    const book: Book = { sheets: [], more: false, from1904: false };
    await scan(b, e, XLSX_BOUNDS.part, { open(path, attrs) {
        if (path.length === 1 && path[0] !== "workbook") throw new Refused();
        if (at(path, "workbook", "workbookPr")) book.from1904 = /^(?:1|true)$/.test(attrs().get("date1904") ?? "");
        if (!at(path, "workbook", "sheets", "sheet")) return;
        if (book.sheets.length === XLSX_BOUNDS.sheets) { book.more = true; return; }
        const a = attrs(), name = a.get("name");
        const rel = [...a].find(([k]) => k.endsWith(":id"))?.[1];
        if (!name || name.length > XLSX_BOUNDS.name || rel === undefined) throw new Refused();
        book.sheets.push({ name, hidden: (a.get("state") ?? "visible") !== "visible", rel });
    } });
    if (!book.sheets.length) throw new Refused();
    return book;
}

/** For each cell style, whether it draws a number as a date. */
async function datesOf(b: Uint8Array, e: ZipEntry): Promise<boolean[]> {
    const codes = new Map<number, string>(), styles: number[] = [];
    await scan(b, e, XLSX_BOUNDS.part, { open(path, attrs) {
        if (path.length === 1 && path[0] !== "styleSheet") throw new Refused();
        if (at(path, "styleSheet", "numFmts", "numFmt")) {
            const a = attrs(), id = whole(a.get("numFmtId")), code = a.get("formatCode");
            if (id !== null && code !== undefined) codes.set(id, code);
        } else if (at(path, "styleSheet", "cellXfs", "xf")) styles.push(whole(attrs().get("numFmtId")) ?? 0);
    } });
    return styles.map((id) => isDateFormat(id, codes.get(id)));
}

/** A string part's text: `_x000D_` is how the format writes a character XML cannot hold. */
const xstring = (s: string): string => s.replace(/\r\n?/g, "\n").replace(/_x([0-9A-Fa-f]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/** A text kept to `max` characters as it comes, so one cell of a hostile part holds no more than a cell can show. */
class Kept {
    text = "";
    constructor(private readonly max: number) {}
    add(s: string): void { if (this.text.length < this.max) this.text += s.length > this.max ? s.slice(0, this.max) : s; }
}

/** A cell as the sheet writes it, before the shared strings and the styles are read. */
interface Cell { type: string; style: number; formula: boolean; value: string | null; inline: string | null }

/** One row that is drawn: its number, and its cells by column from 0. */
interface Row { n: number; cells: (Cell | undefined)[] }

/** What the sheet part held under the caps. */
interface Sheet { rows: Row[]; moreRows: boolean; moreColumns: boolean }

/** The kinds of cell the format has. */
const TYPES = new Set(["n", "s", "str", "inlineStr", "b", "e", "d"]);
/** What may stand in each element among the rows. `extLst` holds no value of a cell. */
const KNOWN: ReadonlyMap<string, readonly string[]> = new Map([["sheetData", ["row", "extLst"]], ["row", ["c", "extLst"]], ["c", ["f", "v", "is", "extLst"]], ["is", ["t", "r", "rPh", "phoneticPr"]], ["r", ["t", "rPr"]]]);   // a Map: a file may name an element `toString`

/** A cell reference's column from 1 and row, or a refusal. */
function refOf(ref: string): [number, number] {
    const m = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
    if (!m) throw new Refused();
    let col = 0;
    for (const c of m[1]!) col = col * 26 + c.charCodeAt(0) - 64;
    return [col, Number(m[2])];
}

/** Whether a cell holds anything a person would see: a value, a text or a formula. A shared string with an empty index
 *  counts, so it is refused as one that is not there and not drawn as an empty cell. */
const holds = (c: Cell): boolean => c.formula || c.inline !== null || (c.value !== null && (c.value !== "" || c.type === "str" || c.type === "s"));

/**
 * Read the sheet part to its last byte: the cells under the caps are kept, and every reference is checked past them too.
 * @param b the file
 * @param e the sheet's entry
 * @param keep the characters of one text to hold
 */
async function sheetOf(b: Uint8Array, e: ZipEntry, keep: number): Promise<Sheet> {
    const out: Sheet = { rows: [], moreRows: false, moreColumns: false };
    let data = 0, lastRow = 0, lastCol = 0, row: Row | null = null, cell: Cell | null = null, col = 0, text: Kept | null = null, seen = "";
    const openRow = (attrs: XmlAttrs): void => {
        const r = attrs().get("r"), n = r === undefined ? lastRow + 1 : whole(r);
        if (n === null || n <= lastRow || n > ROW_LAST) throw new Refused();
        lastRow = n; lastCol = 0;
        row = { n, cells: [] };
    };
    const openCell = (attrs: XmlAttrs): void => {
        const a = attrs(), r = a.get("r");
        if (r === undefined) col = lastCol + 1;
        else { const [c, n] = refOf(r); if (n !== lastRow) throw new Refused(); col = c; }
        if (col <= lastCol || col > COLUMN_LAST) throw new Refused();
        lastCol = col;
        const type = a.get("t") ?? "n";
        if (!TYPES.has(type)) throw new Refused();
        cell = { type, style: whole(a.get("s")) ?? 0, formula: false, value: null, inline: null };
        seen = "";
    };
    const closeCell = (): void => {
        if (!holds(cell!)) { cell = null; return; }
        if (out.rows.length === XLSX_BOUNDS.rows) out.moreRows = true;
        else if (col > XLSX_BOUNDS.columns) out.moreColumns = true;
        else row!.cells[col - 1] = cell!;
        cell = null;
    };
    await scan(b, e, XLSX_BOUNDS.sheet, {
        open(path, attrs) {
            const d = path.length, name = path[d - 1]!;
            if (d === 1) { if (name !== "worksheet") throw new Refused(); return; }
            if (path[1] !== "sheetData") return;
            if (d === 2) { if (data++) throw new Refused(); return; }
            if (path.includes("extLst")) return;
            const known = KNOWN.get(path[d - 2]!);
            if (known ? !known.includes(name) : path[d - 2] === "v" || path[d - 2] === "t") throw new Unread();
            if (d === 3 && name === "row") openRow(attrs);
            else if (d === 4 && name === "c") openCell(attrs);
            else if (d === 5) {
                if (name !== "extLst" && seen.includes(`${name} `)) throw new Refused();
                seen += `${name} `;
                if (name === "f") cell!.formula = true;
                if (name === "v" || name === "is") text = new Kept(keep);
            }
        },
        text(path, s) {
            const d = path.length, name = path[d - 1];
            if (!text || path[1] !== "sheetData") return;
            if (d === 5 ? name === "v" : path[4] === "is" && (d === 6 || (d === 7 && path[5] === "r")) && name === "t") text.add(s);
        },
        close(path) {
            if (path[1] !== "sheetData" || path.includes("extLst")) return;
            const d = path.length, name = path[d - 1];
            if (d === 5 && text && name === "v") { cell!.value = text.text; text = null; }
            else if (d === 5 && text && name === "is") { cell!.inline = text.text; text = null; }
            else if (d === 4 && name === "c") closeCell();
            else if (d === 3 && name === "row") { if (row!.cells.length) out.rows.push(row!); row = null; }
        },
    });
    if (!data) throw new Refused();
    return out;
}

/** The shared strings that are wanted, by index; an index past the last refuses. */
async function stringsOf(b: Uint8Array, e: ZipEntry, wanted: ReadonlySet<number>, keep: number): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    let n = -1, text: Kept | null = null;
    await scan(b, e, XLSX_BOUNDS.strings, {
        open(path) {
            const d = path.length, name = path[d - 1]!;
            if (d === 1) { if (name !== "sst") throw new Refused(); return; }
            if (path[1] !== "si") return;
            if (d === 2) { n++; text = wanted.has(n) ? new Kept(keep) : null; return; }
            if (path.includes("rPh") || path.includes("rPr") || path.includes("extLst")) return;
            if (d === 3 ? !KNOWN.get("is")!.includes(name) && name !== "extLst" : !KNOWN.get(path[d - 2]!)?.includes(name)) throw new Unread();
        },
        text(path, s) {
            const d = path.length;
            if (text && path[1] === "si" && path[d - 1] === "t" && (d === 3 || (d === 4 && path[2] === "r"))) text.add(s);
        },
        close(path) { if (at(path, "sst", "si") && text) { out.set(n, text.text); text = null; } },
    });
    for (const i of wanted) if (i > n) throw new Refused();
    return out;
}

/**
 * One sheet of a workbook as its cell values, unmasked: each text cut `over` characters past what a cell shows.
 * @param b the file's bytes
 * @param sheet the sheet's place from 0; absent, the first worksheet that is not hidden
 * @param over the characters to keep past the cell's bound, for the mask
 * @returns the sheet, or why there is none; never throws for what the file holds
 */
export async function readWorkbook(b: Uint8Array, sheet: number | undefined, over: number): Promise<XlsxReply> {
    try {
        const entries = entriesOf(b);
        const main = followed(only(await relsOf(b, entries, ""), "officeDocument"));
        const book = await bookOf(b, entryOf(entries, main)), rels = await relsOf(b, entries, main);
        const isGrid = (s: { rel: string }): boolean => rels.get(s.rel)?.kind === "worksheet";
        if (sheet !== undefined && sheet >= book.sheets.length) return { none: "no-sheet" };
        const shown = book.sheets.findIndex((s) => !s.hidden && isGrid(s));
        const index = sheet ?? Math.max(shown, 0), picked = book.sheets[index]!;
        const table: RawSheet = { sheets: book.sheets.map((s) => ({ name: xstring(s.name), ...(s.hidden ? { hidden: true as const } : {}) })), sheet: index, rows: [], cut: book.more ? ["sheets"] : [] };
        // a chart sheet, or another kind with no cells, has nothing to show; its part is not read
        if (!rels.has(picked.rel)) throw new Refused();
        if (!isGrid(picked)) return { table };

        const shows = XLSX_BOUNDS.cell + over;
        // an escape writes one character as seven, so this much holds every character kept after it is read
        const keep = 7 * (shows + 1);
        /** A value that is no text, without the white space round it; refused when that space is so long that what follows was not all kept. */
        const plain = (v: string): string => { const t = v.trim(); if (v.length >= keep && t.length <= XLSX_BOUNDS.cell) throw new Refused(); return t; };
        const grid = await sheetOf(b, entryOf(entries, followed(rels.get(picked.rel))), keep);
        const cells = grid.rows.flatMap((r) => r.cells.filter((c): c is Cell => c !== undefined));
        const wanted = new Set<number>();
        for (const c of cells) if (c.type === "s" && !(c.formula && !c.value) && !(c.value === null && c.inline !== null)) {
            const i = whole(plain(c.value ?? ""));
            if (i === null) throw new Refused();
            wanted.add(i);
        }
        const strings = wanted.size ? await stringsOf(b, entryOf(entries, followed(only(rels, "sharedStrings"))), wanted, keep) : new Map<number, string>();
        const styles = only(rels, "styles");
        const dates = styles && cells.some((c) => c.type === "n" && c.value) ? await datesOf(b, entryOf(entries, followed(styles))) : [];

        const clip = (s: string): RawCell => s.length > XLSX_BOUNDS.cell ? { text: s.slice(0, shows), cut: true } : { text: s };
        const cellOf = (c: Cell | undefined): RawCell => {
            if (!c) return null;
            if (c.formula && (c.value === null || (c.value === "" && c.type !== "str")) && c.inline === null) return { formula: true };
            const v = c.value ?? "";
            if (c.value === null && c.inline !== null) return clip(xstring(c.inline));   // whatever type it says
            switch (c.type) {
                case "s": return clip(xstring(strings.get(Number(v.trim()))!));
                case "inlineStr": return clip(xstring(c.inline ?? v));
                case "str": return clip(xstring(v));
                case "b": { const t = plain(v); return clip(t === "1" || t === "true" ? "TRUE" : t === "0" || t === "false" ? "FALSE" : t); }
                case "n": {
                    // a number longer than a cell shows is no date: it is cut like any other text
                    const stored = plain(v), date = dates[c.style] && stored.length <= XLSX_BOUNDS.cell ? dateOf(stored, book.from1904) : null;
                    return date === null ? clip(stored) : { date, stored };
                }
                default: return clip(plain(v));
            }
        };
        // What is sent stops once the shown text alone is over the answer's bound: the document cuts to that bound itself.
        let size = 0, more = grid.moreRows;
        for (const r of grid.rows) {
            if (size > FILE_PREVIEW_MAX) { more = true; break; }
            const row = { n: r.n, cells: Array.from(r.cells, cellOf) };
            for (const c of row.cells) if (c) size += "text" in c ? Math.min(c.text.length, XLSX_BOUNDS.cell) : "date" in c ? c.date.length + c.stored.length : 0;
            table.rows.push(row);
        }
        if (more) table.cut.push("rows");
        if (grid.moreColumns) table.cut.push("columns");
        return { table };
    } catch (e) {
        if (e instanceof Unread) return { none: "unread" };
        if (e instanceof Refused || e instanceof XmlRefusal) return { none: "refused" };
        throw e;
    }
}
