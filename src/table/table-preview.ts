// table-preview.ts — the rows of one `ml.table` read as the python_exec log's input table holds them, shared by the page's pythonExec and the worker's.

/** A table's cells, as a read hands them over. */
type Rows = (string | number | boolean | null)[][];

/** The most rows and cells of one read the log keeps. A cell reads a table of any size `ml.table` takes, but the log's
 *  copy is held by the step: in the worker, in the stored session and in every panel that draws it. */
export const LOG_TABLE_ROWS = 5_000, LOG_TABLE_CELLS = 1_000_000;

/**
 * One `ml.table` read as the log keeps it: its first rows and the source's row count, so the whole table is let go once
 * the cell has it. A stored table's rows are its preview, which is as long as the fetch cache's parse.
 * @param l the read
 * @returns the same read, its rows or preview cut to {@link LOG_TABLE_ROWS} and {@link LOG_TABLE_CELLS}; `l` itself when they fit
 */
export function logRead<T extends { data: { kind: string; columns?: string[]; rows?: Rows }; preview?: Rows; rowCount?: number; truncated?: boolean }>(l: T): T {
    const d = l.data;
    const most = Math.min(LOG_TABLE_ROWS, Math.max(1, Math.floor(LOG_TABLE_CELLS / Math.max(1, d.columns?.length ?? 1))));
    if (d.kind === "value" && l.preview && l.preview.length > most) return { ...l, preview: l.preview.slice(0, most) };
    if (d.kind !== "rows" || !d.rows) return l;
    if (d.rows.length <= most) return l;
    return { ...l, data: { ...d, rows: d.rows.slice(0, most) }, ...(l.truncated ? {} : { rowCount: l.rowCount ?? d.rows.length }) };
}

/**
 * The rows part of a python_exec input table's `TablePreview`, from one `ml.table` read: the rows it holds, and whether
 * they are the whole source. A stored table's rows are its preview, sized by `rowCount` when the source's count is known;
 * `truncated` marks rows that are only the first part where no count is given.
 * @param l the read
 * @returns the preview's fields beside its name and source
 */
export function previewRows(l: { data: { kind: "rows"; columns: string[]; rows: Rows } | { kind: "value"; columns: string[] } | { kind: "file"; path: string } | { kind: "html" }; preview?: Rows; rowCount?: number; truncated?: boolean }) {
    const d = l.data;
    if (d.kind === "rows") return { columns: d.columns, rows: d.rows, ...(l.rowCount != null ? { rowCount: l.rowCount } : {}), ...(l.truncated ? { truncated: true } : {}) };
    if (d.kind === "value") return { columns: d.columns, rows: l.preview ?? [], ...(l.rowCount != null ? { rowCount: l.rowCount } : { truncated: true }) };
    return d.kind === "file" ? { path: d.path } : { html: true };
}

/**
 * An input table's size as its label prints it: the source's rows by its columns, or "first N" where the rows held are
 * only the source's first part and its count is not known.
 * @param t the preview
 * @returns `50,000 × 3`, or `first 200 × 3`
 */
export function previewSize(t: { columns?: string[]; rows: Rows; rowCount?: number; truncated?: boolean }): string {
    const n = Math.max(t.rowCount ?? 0, t.rows.length).toLocaleString("en-US");
    return `${t.rowCount == null && t.truncated === true ? "first " : ""}${n} × ${t.columns?.length || t.rows[0]?.length || 0}`;
}
