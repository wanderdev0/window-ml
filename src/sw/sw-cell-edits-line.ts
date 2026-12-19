// sw-cell-edits-line.ts — the line python_exec's result carries for the files a worker-hosted cell changed under
// `/files/agent/` (FILE_ATTACHMENTS.md, "A cell's edits as diffs"): each path quoted as the discard line quotes one.

import type { CellEdits } from "../session/cell-edits";

/**
 * The line the model reads for a cell's edits, or "" when it changed nothing it may be told of.
 * STUB: the red rows of slice 2 run against it.
 * @param edits what the cell changed, as the close built it
 */
export function cellEditsLine(edits: CellEdits | undefined): string {
    void edits;
    return "";
}
