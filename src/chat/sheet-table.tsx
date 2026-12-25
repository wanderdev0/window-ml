// sheet-table.tsx — a workbook sheet in the chat page's file overlay: the grid of its cell values, the row of sheet names, and the one line saying what is not drawn (XLSX_PREVIEW.md, "The overlay").

import type { SheetCell, SheetPreview } from "../session/session-host";
import { XLSX_BOUNDS } from "../session/xlsx-wire";
import { parseNumericCell } from "../table/table-data";
import { cursorTipPlain } from "../sidebar/ui-kit";

/** A column's letters from its 0-based place: A … Z, AA, AB, …. */
export function columnName(i: number): string {
    let name = "";
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    return name;
}

/**
 * The line a workbook's preview always shows: that only values are drawn, then one sentence for each bound that was met.
 * Built from the `cut` list, the row count and the bounds alone, so no text from the file can reach it.
 * @param table the answer's sheet; absent while another sheet loads
 */
export function sheetNotice(table?: Pick<SheetPreview, "rows" | "cut">): string {
    const out = ["Cell values only. Formatting, formulas and charts are not shown."];
    if (!table) return out[0]!;
    const n = (v: number) => v.toLocaleString("en-US");
    const has = (c: SheetPreview["cut"][number]) => table.cut.includes(c);
    if (has("rows")) out.push(table.rows.length === 1 ? "Showing the first row that holds a value." : `Showing the first ${n(table.rows.length)} rows that hold a value.`);
    if (has("columns")) out.push(`Columns past ${columnName(XLSX_BOUNDS.columns - 1)} are not shown.`);
    if (has("cells")) out.push(`Long cells are cut at ${n(XLSX_BOUNDS.cell)} characters.`);
    if (has("sheets")) out.push(`Only the first ${n(XLSX_BOUNDS.sheets)} sheets are listed.`);
    return out.join(" ");
}

/** One cell's content. Every string from the file is a text node, in an element of its own direction. */
function Cell({ cell }: { cell: SheetCell }) {
    if (cell === null) return null;
    if (typeof cell === "string") return <div class="chat-sheet-cell" dir="auto">{cell}</div>;
    if ("formula" in cell) return <div class="chat-sheet-cell chat-sheet-nocalc" {...cursorTipPlain("The file holds a formula here and no result for it.")}>not calculated</div>;
    return <div class="chat-sheet-cell chat-sheet-date" dir="auto" {...cursorTipPlain(`Stored in the file as ${cell.stored}`)}>{cell.date}</div>;
}

/** Whether a cell lines up to the right, as a number does in the CSV grid. */
const numeric = (c: SheetCell): boolean => c !== null && (typeof c === "string" ? parseNumericCell(c) != null : "date" in c);

/**
 * The grid of one sheet's cell values: column letters across the top, the sheet's own row numbers at the left, row 1 a row
 * like any other. With no row that holds a value it says so.
 *
 * @group chat
 * @gallery {"table": {"sheets": [{"name": "Sales"}], "sheet": 0, "columns": 3, "cut": [], "rows": [{"n": 1, "cells": ["region", "units", "closed"]}, {"n": 3, "cells": ["north", "12", {"date": "2026-12-24", "stored": "46380"}]}, {"n": 4, "cells": ["south", null, {"formula": true}]}]}}
 * @gallery empty {"table": {"sheets": [{"name": "Chart"}], "sheet": 0, "columns": 0, "cut": [], "rows": []}}
 */
export function SheetGrid({ table }: { table: SheetPreview }) {
    // values only past the last column drawn are not "none"
    if (!table.rows.length) return <p class="chat-preview-note">{table.cut.includes("columns") ? `No cell values up to column ${columnName(XLSX_BOUNDS.columns - 1)}.` : "No cell values in this sheet."}</p>;
    const columns = Array.from({ length: table.columns }, (_, i) => i);
    return (
        // focusable, so the keyboard can scroll it
        <div class="r-df-scroll" tabIndex={0} role="region" aria-label="Cell values">
            <table class="r-df-table chat-sheet-table">
                <thead><tr><th class="r-df-idx"></th>{columns.map((j) => <th key={j} scope="col">{columnName(j)}</th>)}</tr></thead>
                <tbody>{table.rows.map((r) => (
                    <tr key={r.n}>
                        <th class="r-df-idx" scope="row">{r.n}</th>
                        {columns.map((j) => { const c = r.cells[j] ?? null; return <td key={j} class={numeric(c) ? "r-td-num" : undefined}><Cell cell={c} /></td>; })}
                    </tr>
                ))}</tbody>
            </table>
        </div>
    );
}

/** Whether a name is drawn with its end cut off, so a tip is worth showing. */
const clipped = (el: Element): boolean => el.scrollWidth > el.clientWidth;

/**
 * The workbook's sheets as a row of pills that scrolls sideways: hidden ones marked, the current one filled and `aria-current`.
 *
 * @group chat
 * @gallery {"sheets": [{"name": "Sales"}, {"name": "Notes"}, {"name": "Scratch", "hidden": true}], "current": 0}
 */
export function SheetNames({ sheets, current, onPick }: { sheets: SheetPreview["sheets"]; current: number; onPick: (sheet: number) => void }) {
    return (
        <div class="chat-seg chat-sheet-names" role="group" aria-label="Sheets">
            {sheets.map((s, i) => (
                <button key={i} class={`chat-seg-opt${i === current ? " on" : ""}`} aria-current={i === current ? "true" : undefined} onClick={() => { if (i !== current) onPick(i); }}>
                    <span class="chat-sheet-name" dir="auto" {...cursorTipPlain(s.name, { onlyIf: clipped })}>{s.name}</span>
                    {s.hidden ? <span class="chat-sheet-hidden"> hidden</span> : null}
                </button>
            ))}
        </div>
    );
}
