// xlsx-mask.ts — turns the sheet the workbook worker read into the one a client may see: every string masked with the session's forms, then cut to what a cell shows and to the answer's size (XLSX_PREVIEW.md, "Mask, then cut").

import { fakeServedText, fakeStrings, servedPool, type FakedForm } from "../secret-fake";
import { FILE_PREVIEW_MAX, type SheetCell, type SheetPreview } from "./session-host";
import { XLSX_BOUNDS, type RawCell, type RawSheet } from "./xlsx-wire";

/** The strings of a cell that are masked: a formula with no result holds none. */
const stringsOf = (c: RawCell): string[] => c === null || "formula" in c ? [] : "text" in c ? [c.text] : [c.date, c.stored];

/** A text cut to `n` characters, never through a surrogate pair. */
const cutTo = (s: string, n: number): string => s.length <= n ? s : s.slice(0, /[\ud800-\udbff]/.test(s[n - 1]!) ? n - 1 : n);

/**
 * The sheet as it is answered. Each text still holds what the worker sent past the cell's bound, so a registered value that
 * crosses the bound is whole when it is masked; one written with JSON escapes can be longer than what was sent, so in a text the
 * reader cut the start of a value at the end is masked too. A date whose text or stored number the mask changed is shown as that one
 * masked text alone: each gives the other back.
 * @param raw the worker's sheet
 * @param forms the session's forms with their fakes, as a text preview's bytes are masked with
 */
export function maskedSheet(raw: RawSheet, forms: readonly FakedForm[]): SheetPreview {
    const names = raw.sheets.map((s) => s.name), before = names.concat(raw.rows.flatMap((r) => r.cells.flatMap(stringsOf)));
    const pool = servedPool(), after = fakeStrings(before, forms, fakeServedText, pool);
    let at = names.length;
    const cut = new Set(raw.cut), utf8 = new TextEncoder();
    const rows: SheetPreview["rows"] = [];
    let size = 0;
    for (const r of raw.rows) {
        let rowCut = false;
        const cells = r.cells.map((c): SheetCell => {
            if (c === null) return null;
            if ("formula" in c) return { formula: true };
            if ("text" in c) {
                const masked = after[at++]!, text = c.cut && c.text.includes("\\") ? fakeServedText(c.text, forms, true, pool) : masked, shown = cutTo(text, XLSX_BOUNDS.cell);
                if (c.cut || shown !== text) rowCut = true;
                return shown;
            }
            const date = after[at++]!, stored = after[at++]!;
            if (stored === c.stored && date === c.date) return { date, stored };
            const text = stored !== c.stored ? stored : date, shown = cutTo(text, XLSX_BOUNDS.cell);
            if (shown !== text) rowCut = true;
            return shown;
        });
        for (const c of cells) size += c === null ? 0 : typeof c === "string" ? utf8.encode(c).length : "date" in c ? c.date.length + c.stored.length : 0;
        if (size > FILE_PREVIEW_MAX) { cut.add("rows"); break; }
        if (rowCut) cut.add("cells");
        rows.push({ n: r.n, cells });
    }
    return {
        sheets: raw.sheets.map((s, i) => ({ name: after[i]!, ...(s.hidden ? { hidden: true as const } : {}) })),
        sheet: raw.sheet,
        rows,
        columns: rows.reduce((n, r) => Math.max(n, r.cells.length), 0),
        cut: (["sheets", "rows", "columns", "cells"] as const).filter((c) => cut.has(c)),
    };
}
