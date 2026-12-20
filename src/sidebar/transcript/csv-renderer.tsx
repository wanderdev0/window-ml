// csv-renderer.tsx — the CSV and TSV file-type renderer (FILE_ATTACHMENTS.md, "The first renderer: CSV and TSV"): an
// entry's masked rows as a grid of removed, added and replaced records under the stored header, or nothing (the line
// rows) whenever the rows cannot be drawn truthfully.

import type { VNode } from "preact";
import type { DiffRow } from "../../diff";
import type { FileRenderer, RendererInput } from "./file-renderers";

/**
 * The `rows` form: a grid of an entry's records under `head`, or null (the line rows) when there is no header, a row's
 * column count differs from the header's, or a record spans lines. NOT BUILT YET: returns null.
 * @param rows the entry's masked, collapsed rows
 * @param head the stored first line, or the rows' own line 1; absent gives null
 */
export function csvRowsView(rows: readonly DiffRow[], head: string | undefined): VNode | null {
    void rows; void head;
    return null;
}

/** CSV and TSV: the `rows` form now; the `whole text` form is built with the preview command. */
export const CSV_RENDERER: FileRenderer = {
    exts: ["csv", "tsv"],
    forms: ["rows"],
    takesCut: true,
    render: (input: RendererInput) => (input.form === "rows" ? csvRowsView(input.rows, input.head) : null),
};
