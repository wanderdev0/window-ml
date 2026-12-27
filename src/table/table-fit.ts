// table-fit.ts — a table from outside our own code held to a table's caps, and the check of the one a Python cell returned.

import type { PageAnswerCut } from "../sw/page-answer-caps";
import { PAGE_TABLE_CAPS } from "./page-table-caps";

type Cell = string | number | boolean | null | Record<string, unknown> | unknown[];

/** The marker a table view draws as "unrenderable <type>" (render-panel.tsx `dfCell`/`dfCellType`), the producer's own
 *  for a cell it could not represent (python-runtime.ts). */
const UNRENDERABLE = "__ml_unrenderable__";

/**
 * One table cell from a page within the cell cap, never made null: a value is a fact, and null reads as "missing".
 * A string over `PAGE_TABLE_CAPS.cell` is cut. An object or array (a python frame's dict or list cell) is kept as it
 * came while its JSON fits the cap, since that JSON is what the table view shows (`dfCell`); past the cap it becomes that
 * JSON cut to the cap. One with no JSON (a cycle, a throwing getter or `toJSON`) becomes the view's "unrenderable <type>" marker.
 * A non-finite number becomes its text, as the view prints it.
 * @param v the cell as the page sent it
 * @returns undefined when `v` is within the cap as it is, else the cell to keep and whether it was cut or converted
 */
export function capPageCell(v: unknown): { cell: Cell; kind: "cut" | "odd" } | undefined {
    const C = PAGE_TABLE_CAPS;
    if (v === null || typeof v === "boolean") return undefined;
    if (typeof v === "string") return v.length > C.cell ? { cell: v.slice(0, C.cell), kind: "cut" } : undefined;
    if (typeof v === "number") return Number.isFinite(v) ? undefined : { cell: String(v), kind: "odd" };
    if (typeof v === "object") {
        let j: string | undefined;
        try { j = JSON.stringify(v); } catch { j = undefined; }
        if (j === undefined) return { cell: { [UNRENDERABLE]: typeName(v) }, kind: "odd" };
        return j.length > C.cell ? { cell: j.slice(0, C.cell), kind: "cut" } : undefined;
    }
    // undefined, a function, a symbol, a bigint: nothing a message carries, named by its type.
    return { cell: { [UNRENDERABLE]: typeof v }, kind: "odd" };
}

/** A cell's type for the "unrenderable" marker, read so that nothing on the value can throw: its brand, never a getter. */
function typeName(v: object): string {
    try { return Array.isArray(v) ? "list" : Object.prototype.toString.call(v).slice(8, -1).toLowerCase() || "object"; } catch { return "object"; }
}

/**
 * A table from a page, within {@link PAGE_TABLE_CAPS}: at most `columns` columns and `rows` rows, rows kept from the top
 * while the cells fit `cells`, a cell held to `cell` characters by {@link capPageCell} (never made null; pageRead
 * refuses both). A table cut short keeps its SOURCE's row count in `rowCount`: the page's own when it is a whole
 * number no smaller than the rows it sent, else the rows it sent.
 * @param t the table's fields (`columns`, `rows`, `rowCount`)
 * @param note records a cut
 * @param maxColumns the most columns kept, a page's by default
 * @returns `t` itself when nothing was over, else a copy within the caps
 */
export function capPageTable<T extends { columns?: unknown; rows?: unknown; rowCount?: unknown }>(t: T, note: (field: string, what: PageAnswerCut["what"], from: number, to: number) => void, maxColumns: number = PAGE_TABLE_CAPS.columns): T {
    if (!t || typeof t !== "object" || !Array.isArray(t.rows)) return t;
    const C = PAGE_TABLE_CAPS;
    let changed = false;
    let columns = t.columns;
    if (Array.isArray(columns)) {
        const fixed = columns.slice(0, maxColumns).map((c) => (typeof c === "string" && c.length > C.cell ? c.slice(0, C.cell) : c));
        if (columns.length > maxColumns) { note("columns", "columns", columns.length, maxColumns); changed = true; }
        const longNames = fixed.filter((c, i) => c !== (columns as unknown[])[i]).length;
        if (longNames) { note("columns", "cell", longNames, C.cell); changed = true; }
        if (changed) columns = fixed;
    }
    const src = t.rows as unknown[];
    const rows: unknown[] = [];
    let cells = 0, longCells = 0, oddCells = 0;
    for (const row of src) {
        if (rows.length >= C.rows) break;
        const r = Array.isArray(row) ? row : [];
        if (cells + Math.min(r.length, maxColumns) > C.cells) break;
        let out: Cell[] | null = r.length > maxColumns ? (r.slice(0, maxColumns) as Cell[]) : null;
        const width = Math.min(r.length, maxColumns);
        for (let i = 0; i < width; i++) {
            const v = r[i];
            const w = capPageCell(v);
            if (!w) continue;
            if (w.kind === "cut") longCells++; else oddCells++;
            out ??= r.slice(0, width) as Cell[]; out[i] = w.cell;
        }
        if (!Array.isArray(row)) { oddCells++; out = []; }
        if (out) changed = true;
        rows.push(out ?? row);
        cells += width;
    }
    if (rows.length < src.length) { note("rows", "rows", src.length, rows.length); changed = true; }
    if (longCells) note("rows", "cell", longCells, C.cell);
    if (oddCells) note("rows", "cell-type", oddCells, 0);
    if (!changed) return t;
    const claimed = t.rowCount;
    const rowCount = typeof claimed === "number" && Number.isInteger(claimed) && claimed >= src.length ? claimed : src.length;
    // A table that already says its rows are only the first part, with no count: what it held is not the whole's size.
    const unknown = claimed === undefined && (t as { truncated?: unknown }).truncated === true;
    return { ...t, columns, rows, ...(!unknown && (rows.length < src.length || "rowCount" in t) ? { rowCount } : {}), ...((t as { type?: unknown }).type === "table" && rowCount > rows.length ? { truncated: true } : {}) } as T;
}

/** The rows of a returned DataFrame or Series that travel beside its text; the whole is stored past them (python-runtime.ts). */
export const PY_TABLE_ROWS = 200;

/** The fields python-runtime.ts writes into a returned table. {@link pythonTable} keeps these and no other. */
export const PY_TABLE_FIELDS = ["columns", "rows", "rowCount"] as const;

/** The table a Python cell returned, as every later reader may rely on it. */
export interface PythonTable { columns: string[]; rows: (string | number | boolean | null)[][]; rowCount?: number }

/** One cut {@link pythonTable} made, for the run's execution log. */
export type PythonTableCut = Omit<PageAnswerCut, "slot">;

/**
 * The table a Python cell returned, checked: the text it is parsed from is written in the cell's own interpreter.
 * Only {@link PY_TABLE_FIELDS} are read, so a stored value's key is never taken from it: whoever stored the whole adds that.
 * It holds at most {@link PY_TABLE_ROWS} rows, within the cells and cell length of `PAGE_TABLE_CAPS` ({@link capPageTable}).
 * It has no column limit of its own, as a real frame can be wider than a page's table: its columns are held to the cell limit.
 * @param got the parsed table
 * @param note records a cut to those limits; the preview's 200 rows are no cut, the row count says them
 * @returns the table, or undefined when `got` has not a table's shape: columns that are strings, rows as wide as they are,
 *  and a row count, when there is one, that is a whole number no smaller than the rows
 */
export function pythonTable(got: unknown, note: (cut: PythonTableCut) => void = () => {}): PythonTable | undefined {
    if (!got || typeof got !== "object") return undefined;
    const { columns, rows, rowCount } = got as { columns?: unknown; rows?: unknown; rowCount?: unknown };
    if (!Array.isArray(columns) || !Array.isArray(rows)) return undefined;
    // `for…of` and not `every`, which skips a hole.
    for (const c of columns) if (typeof c !== "string") return undefined;
    for (const r of rows) if (!Array.isArray(r) || r.length !== columns.length) return undefined;
    if (rowCount !== undefined && !(Number.isSafeInteger(rowCount) && (rowCount as number) >= rows.length)) return undefined;
    const count = (rowCount ?? (rows.length > PY_TABLE_ROWS ? rows.length : undefined)) as number | undefined;
    const fit = capPageTable({ columns, rows: rows.slice(0, PY_TABLE_ROWS), ...(count !== undefined ? { rowCount: count } : {}) }, (field, what, from, to) => note({ field, what, from, to }), PAGE_TABLE_CAPS.cells);
    return fit as PythonTable;
}
