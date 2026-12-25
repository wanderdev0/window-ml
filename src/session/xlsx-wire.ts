// xlsx-wire.ts — what the workbook reader's two sides share: the bounds on an `.xlsx` preview, and the messages between the offscreen document and its worker (XLSX_PREVIEW.md).

import type { SheetCut } from "./session-host";

const MIB = 1024 * 1024;

/** The bounds of one workbook preview (XLSX_PREVIEW.md, "Bounds"). */
export const XLSX_BOUNDS = {
    /** the file's own bytes */
    file: 16 * MIB,
    /** entries in the zip */
    entries: 2_000,
    /** unpacked bytes of the workbook part, each rels part and the styles */
    part: 2 * MIB,
    /** unpacked bytes of the shared strings */
    strings: 64 * MIB,
    /** unpacked bytes of the sheet */
    sheet: 64 * MIB,
    /** sheets listed */
    sheets: 100,
    /** characters of a sheet's name; a longer one refuses the workbook */
    name: 255,
    /** rows drawn */
    rows: 500,
    /** columns drawn */
    columns: 50,
    /** characters of one cell */
    cell: 1_000,
} as const;

/** What the worker is asked: the file's bytes, which sheet, and how many characters past a cell's bound to send, so a
 *  registered value crossing the bound is whole when the document masks it. No session, path or registered value. */
export interface XlsxRequest { bytes: ArrayBuffer; sheet?: number; over: number }

/** A cell before the mask: `cut` says the text was longer than a cell shows. */
export type RawCell = { text: string; cut?: true } | { date: string; stored: string } | { formula: true } | null;

/** One sheet as the worker read it, before the mask. */
export interface RawSheet { sheets: { name: string; hidden?: true }[]; sheet: number; rows: { n: number; cells: RawCell[] }[]; cut: SheetCut[] }

/** The worker's answer: the sheet; `no-sheet` for a workbook without the sheet asked for; `unread` for a
 *  sheet holding an element the reader does not know among its rows; `refused` for anything else it does not read. Never a
 *  parser's message. */
export type XlsxReply = { table: RawSheet } | { none: "refused" | "no-sheet" | "unread" };
