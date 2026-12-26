// sw-files-preview.ts — the worker's side of the shelf's `files.preview` command: the start of one file of a session's `/files/`, read by the offscreen document (files-preview-serve.ts) under the session the command handler resolved.

// The session is the handler's, checked against this runtime's index (session-commands.ts), never a field a client or
// the offscreen answer chose. The answer is rebuilt field by field; a refusal keeps only a sentence the command may
// carry (`previewRefusal`), so nothing else the offscreen document could say reaches a client.

import { ensureOffscreen } from "./sw-offscreen";
import type { FilePreview, SheetCell, SheetPreview } from "../session/session-host";
import { XLSX_BOUNDS } from "../session/xlsx-wire";
import { PREVIEW_SENTENCE } from "../session/files-preview";
import { previewRefusal, type FilesPreviewAnswer } from "../session/files-preview-serve";

/** How the worker reaches the offscreen document; replaced in tests. */
export interface PreviewRelayDeps { send: (msg: unknown) => Promise<unknown> }

const defaultDeps: PreviewRelayDeps = { send: async (msg) => { await ensureOffscreen(); return chrome.runtime.sendMessage(msg); } };

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

const CUTS = ["rows", "columns", "cells", "sheets"] as const;

/** One cell rebuilt from the offscreen document's answer; undefined when it is no cell. */
function cellOf(v: unknown): SheetCell | undefined {
    if (v === null || typeof v === "string") return v;
    const c = v as { date?: unknown; stored?: unknown; formula?: unknown };
    if (typeof v !== "object") return undefined;
    if (c.formula === true) return { formula: true };
    return typeof c.date === "string" && typeof c.stored === "string" ? { date: c.date, stored: c.stored } : undefined;
}

/** A workbook's sheet rebuilt field by field and within its bounds; null when any part is off its shape. */
export function sheetOf(v: unknown): SheetPreview | null {
    const t = v as SheetPreview;
    if (!t || typeof t !== "object" || !Array.isArray(t.sheets) || !Array.isArray(t.rows) || !Array.isArray(t.cut)) return null;
    if (t.sheets.length > XLSX_BOUNDS.sheets || t.rows.length > XLSX_BOUNDS.rows || !count(t.sheet) || t.sheet >= t.sheets.length || !count(t.columns) || t.columns > XLSX_BOUNDS.columns) return null;
    if (!t.sheets.every((s) => typeof s?.name === "string") || !t.cut.every((c) => CUTS.includes(c))) return null;
    const rows: SheetPreview["rows"] = [];
    for (const r of t.rows) {
        if (!count(r?.n) || !Array.isArray(r.cells) || r.cells.length > t.columns) return null;
        const cells = r.cells.map(cellOf);
        if (cells.includes(undefined)) return null;
        rows.push({ n: r.n, cells: cells as SheetCell[] });
    }
    return { sheets: t.sheets.map((s) => ({ name: s.name, ...(s.hidden === true ? { hidden: true as const } : {}) })), sheet: t.sheet, rows, columns: t.columns, cut: CUTS.filter((c) => t.cut.includes(c)) };
}

/** Is `v` an answer of the server's shape: every field of its type, `text` a string or absent. */
function isPreview(v: unknown): v is FilePreview {
    const p = v as FilePreview;
    return !!p && typeof p === "object" && count(p.size) && count(p.read) && typeof p.stopped === "boolean"
        && (p.text === undefined || typeof p.text === "string");
}

/**
 * The start of one file of a session.
 * @param hash the session, as the command handler resolved it
 * @param path the file, session-relative, its shape checked by the handler
 * @param max the most bytes to read, already clamped by the handler
 * @param deps how to reach the offscreen document
 * @param sheet which sheet of a workbook, from 0, its shape checked by the handler
 * @returns the preview or the command's refusal; a throw when the offscreen document gave no usable answer
 */
export async function previewSessionFile(hash: string, path: string, max: number, deps: PreviewRelayDeps = defaultDeps, sheet?: number): Promise<FilesPreviewAnswer> {
    const r = await deps.send({ type: "FILES_PREVIEW", session: hash, path, max, ...(sheet === undefined ? {} : { sheet }) }) as { ok?: unknown; fail?: unknown; message?: unknown } | null | undefined;
    if (r && typeof r === "object" && isPreview(r.ok)) {
        const { size, text, read, stopped } = r.ok;
        if (r.ok.table !== undefined) {
            const table = text === undefined ? sheetOf(r.ok.table) : null;
            return table ? { ok: { size, read, stopped, table } } : { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable };
        }
        return { ok: text === undefined ? { size, read, stopped } : { size, text, read, stopped } };
    }
    if (r && typeof r === "object" && "ok" in r) return { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable };
    if (r && typeof r === "object" && typeof r.fail === "string") return previewRefusal(r.fail, r.message);
    throw new Error("the offscreen document gave no preview");
}
