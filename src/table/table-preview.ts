// table-preview.ts — the rows of one `ml.table` read as the python_exec log's input table holds them, shared by the page's pythonExec and the worker's.

/** A table's cells, as a read hands them over. */
type Rows = (string | number | boolean | null)[][];

/**
 * The rows part of a python_exec input table's `TablePreview`, from one `ml.table` read: the rows it holds, and whether
 * they are the whole source. A stored table's rows are its preview, sized by `rowCount` when the source's count is known;
 * `truncated` marks rows that are only the first part where no count is given.
 * @param l the read
 * @returns the preview's fields beside its name and source
 */
export function previewRows(l: { data: { kind: "rows"; columns: string[]; rows: Rows } | { kind: "value"; columns: string[] } | { kind: "file"; path: string } | { kind: "html" }; preview?: Rows; rowCount?: number; truncated?: boolean }) {
    const d = l.data;
    if (d.kind === "rows") return { columns: d.columns, rows: d.rows, ...(l.truncated ? { truncated: true } : {}) };
    if (d.kind === "value") return { columns: d.columns, rows: l.preview ?? [], ...(l.rowCount != null ? { rowCount: l.rowCount } : { truncated: true }) };
    return d.kind === "file" ? { path: d.path } : { html: true };
}
