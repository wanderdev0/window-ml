// csv-renderer.tsx — the CSV and TSV file-type renderer (FILE_ATTACHMENTS.md, "The first renderer: CSV and TSV"): an
// entry's masked rows as a grid of removed, added and replaced records under the stored header, and a preview's whole
// text as a plain grid under line 1, or nothing (the line rows, the text view) whenever the input cannot be drawn
// truthfully.

import type { VNode } from "preact";
import type { DiffRow } from "../../diff";
import { parseDelimited, parseNumericCell, sniffDelimiter } from "../../table/table-data";
import { cursorTipOn } from "../ui-kit";
import type { FileRenderer, RendererInput } from "./file-renderers";

/** A record row of the grid: its kind, its line number in the file, its cells, and, for a replaced pair, which of its
 *  cells differ from the other side's. */
type GridRow =
    | { kind: "same" | "del" | "add"; line: number; cells: string[]; replaced?: boolean; diff?: Set<number> }
    | { kind: "gap"; skipped: number };

/** One line's cells, or null when the line cannot be one record by itself: an odd count of quotes (a quoted field that
 *  holds a line break, or a stray quote), or not exactly one parsed row. A CRLF file's trailing `\r` is the line end. */
function cellsOf(line: string, delimiter: string): string[] | null {
    const text = line.endsWith("\r") ? line.slice(0, -1) : line;
    if ((text.match(/"/g)?.length ?? 0) % 2 !== 0) return null;
    const { rows } = parseDelimited(text, delimiter);
    return rows.length === 1 ? rows[0]! : null;
}

/** The header line and the record rows, or null when the rows give no header the grid may draw under. A stored `head`
 *  is the header, and every row is a record (the close stores one only when line 1 is not in the rows). Without one, line 1 must be in the rows as a context row, or as the
 *  first added row of a file that only gains lines (new), or the first removed row of one that only loses them
 *  (deleted). Line 1 that was itself replaced gives null: the grid has one header. */
function splitHeader(rows: readonly DiffRow[], head: string | undefined): { header: string; records: DiffRow[] } | null {
    const isLine1 = (r: DiffRow) => r.kind === "same" ? r.a === 1 || r.b === 1 : r.kind === "del" ? r.a === 1 : r.kind === "add" ? r.b === 1 : false;
    if (head !== undefined) return { header: head, records: [...rows] };
    const first = rows.filter(isLine1);
    if (first.length !== 1) return null;
    const h = first[0]!;
    if (h.kind === "gap") return null;
    const kinds = new Set(rows.filter((r) => r !== h && r.kind !== "gap").map((r) => r.kind));
    if (h.kind === "add" && (kinds.has("del") || kinds.has("same"))) return null;
    if (h.kind === "del" && (kinds.has("add") || kinds.has("same"))) return null;
    return { header: h.text, records: rows.filter((r) => r !== h) };
}

/** Mark k removed rows followed directly by k added rows as k replaced pairs, by position, with their differing cells. */
function pairReplaced(out: GridRow[]): void {
    for (let i = 0; i < out.length;) {
        if (out[i]!.kind !== "del") { i++; continue; }
        let j = i; while (j < out.length && out[j]!.kind === "del") j++;
        let k = j; while (k < out.length && out[k]!.kind === "add") k++;
        if (k - j === j - i) {
            for (let n = 0; n < j - i; n++) {
                const d = out[i + n] as Extract<GridRow, { cells: string[] }>, a = out[j + n] as Extract<GridRow, { cells: string[] }>;
                const diff = new Set<number>();
                d.cells.forEach((c, c2) => { if (c !== a.cells[c2]) diff.add(c2); });
                d.replaced = a.replaced = true;
                d.diff = a.diff = diff;
            }
        }
        i = k;
    }
}

/**
 * The `rows` form: a grid of an entry's records under its header, or null (the line rows) when there is no header, the
 * delimiter cannot be found, a record's column count differs from the header's, a record spans lines, or a removed or
 * added line is empty. A context row whose text is "" (the file's final newline) is not a record and is skipped. Nothing
 * is computed over the rows; every cell is a stored, masked one.
 * @param rows the entry's masked, collapsed rows
 * @param head the stored first line; absent, the rows' own line 1 is the header, or there is none
 */
export function csvRowsView(rows: readonly DiffRow[], head: string | undefined): VNode | null {
    if (rows.some((r) => (r.kind === "del" || r.kind === "add") && r.text === "")) return null;
    const kept = rows.filter((r) => !(r.kind === "same" && r.text === ""));
    const split = splitHeader(kept, head);
    if (!split) return null;
    const lines = [split.header, ...split.records.flatMap((r) => (r.kind === "gap" ? [] : [r.text]))];
    if (lines.length < 2) return null;
    const delimiter = sniffDelimiter(lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l)).join("\n"));
    if (!delimiter) return null;
    const header = cellsOf(split.header, delimiter);
    if (!header || header.length < 2) return null;
    const out: GridRow[] = [];
    for (const [i, r] of split.records.entries()) {
        if (r.kind === "gap") {
            // Under a stored head the rows do not hold line 1, so a leading gap covers it: the header is not a record.
            const skipped = head !== undefined && i === 0 ? r.skipped - 1 : r.skipped;
            if (skipped > 0) out.push({ kind: "gap", skipped });
            continue;
        }
        const cells = cellsOf(r.text, delimiter);
        if (!cells || cells.length !== header.length) return null;
        out.push({ kind: r.kind, line: r.kind === "add" ? r.b : r.a, cells });
    }
    if (!out.some((r) => r.kind === "del" || r.kind === "add")) return null;
    pairReplaced(out);
    const sign = (r: Extract<GridRow, { cells: string[] }>) => (r.kind === "del" ? "−" : r.kind === "add" ? "+" : "");
    const tip = (r: Extract<GridRow, { cells: string[] }>) => r.replaced
        ? (r.kind === "del" ? cursorTipOn("Replaced: the record before, at this line of the file before.") : cursorTipOn("Replaced: the record after, at this line of the file after."))
        : r.kind === "del" ? cursorTipOn("Removed, at this line of the file before.") : r.kind === "add" ? cursorTipOn("Added, at this line of the file after.") : cursorTipOn("Unchanged context.");
    return (
        <div class="r-df-scroll">
            <table class="r-df-table csvr">
                <thead><tr><th class="r-df-idx"></th>{header.map((c, j) => <th key={j}>{c}</th>)}</tr></thead>
                <tbody>{out.map((r, i) => r.kind === "gap"
                    ? <tr key={i} class="csvr-gap"><td colSpan={header.length + 1}>{`⋮ ${r.skipped} unchanged record${r.skipped === 1 ? "" : "s"}`}</td></tr>
                    : <tr key={i} class={`csvr-${r.kind}${r.replaced ? " csvr-rep" : ""}`}>
                        <td class="r-df-idx" {...tip(r)}>{sign(r)}{r.line}</td>
                        {r.cells.map((c, j) => <td key={j} class={[parseNumericCell(c) != null ? "r-td-num" : "", r.diff?.has(j) ? "csvr-cell-diff" : ""].filter(Boolean).join(" ") || undefined}>{c}</td>)}
                    </tr>)}
                </tbody>
            </table>
        </div>
    );
}

/**
 * The `whole text` form: a grid of the preview's text, line 1 as the header and each line after it as one record, with
 * nothing marked and no count; or null (the text view) when the text is not a string, the delimiter cannot be found,
 * the header has fewer than two columns, there is no record, a line is empty or cannot be one record by itself (a
 * quoted field that holds a line break, an unterminated or stray quote), or a record's column count differs from the
 * header's. The file's final newline ends the last record; it is not one. A `cut` text that does not end at a line
 * break drops its last line, which may be part of a record, and is null when that line holds an odd count of quotes (the
 * cut fell inside a quoted field). The index column is the line's number in the file.
 * @param text the masked text from the preview's reader
 * @param cut whether the reader stopped at its bound before the end of the file
 */
export function csvWholeView(text: unknown, cut: boolean): VNode | null {
    if (typeof text !== "string") return null;
    const lines = text.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    else if (cut && ((lines.pop()!.match(/"/g)?.length ?? 0) % 2 !== 0)) return null;
    if (lines.length < 2 || lines.some((l) => l === "" || l === "\r")) return null;
    const delimiter = sniffDelimiter(lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l)).join("\n"));
    if (!delimiter) return null;
    const header = cellsOf(lines[0]!, delimiter);
    if (!header || header.length < 2) return null;
    const records: string[][] = [];
    for (const line of lines.slice(1)) {
        const cells = cellsOf(line, delimiter);
        if (!cells || cells.length !== header.length) return null;
        records.push(cells);
    }
    return (
        <div class="r-df-scroll">
            <table class="r-df-table csvr">
                <thead><tr><th class="r-df-idx"></th>{header.map((c, j) => <th key={j}>{c}</th>)}</tr></thead>
                <tbody>{records.map((cells, i) => (
                    <tr key={i}>
                        <td class="r-df-idx">{i + 2}</td>
                        {cells.map((c, j) => <td key={j} class={parseNumericCell(c) != null ? "r-td-num" : undefined}>{c}</td>)}
                    </tr>
                ))}</tbody>
            </table>
        </div>
    );
}

/** CSV and TSV: an entry's `rows`, and the preview's `whole text`, cut or not. */
export const CSV_RENDERER: FileRenderer = {
    exts: ["csv", "tsv"],
    forms: ["rows", "whole text"],
    takesCut: true,
    render: (input: RendererInput) => (input.form === "rows" ? csvRowsView(input.rows, input.head) : csvWholeView(input.text, input.cut)),
};
