// sw-cell-edits-line.ts — the line python_exec's result carries for the files a worker-hosted cell changed under
// `/files/agent/` (FILE_ATTACHMENTS.md, "A cell's edits as diffs"): each path quoted as the discard line quotes one.

import type { CellEdit, CellEdits, StatOnly } from "../session/cell-edits";
import { quotedPath } from "../python/files-reader";
import { BEFORE_CELL_MAX, BEFORE_FILE_MAX } from "../session/agent-files";
import { DIFF_MAX_LINES } from "../diff";
import { FILES_LOST_NAMED_MAX, FILES_LOST_PATH_MAX } from "./sw-files-lost";

const MIB = 1024 * 1024;

/** Why a file carries no line counts, as the model reads it; every figure comes from the constant that decides it. */
const NO_COUNTS_WHY: Record<Exclude<StatOnly, "shared">, string> = {
    large: `over ${BEFORE_FILE_MAX / MIB} MiB`,
    budget: `this cell's files, before and after, came to over ${BEFORE_CELL_MAX / MIB} MiB`,
    binary: "binary",
    lines: `over ${DIFF_MAX_LINES} changed lines`,
    nocopy: "no earlier copy",
};

/**
 * One entry of the line: what happened to a file, by precedence shared, new, deleted, then its stat or counts.
 * @param f one masked entry, its path already relative to `/files/`
 */
function entryText(f: CellEdit): string {
    const p = quotedPath(`/files/${f.path}`, FILES_LOST_PATH_MAX, "/files/".length + [...f.path].length);
    if (f.stat === "shared") return `changed ${p} (also changed outside this cell)`;
    if (f.change === "new") return `wrote ${p} (new)`;
    if (f.change === "deleted") return `deleted ${p}`;
    if (f.stat) return `changed ${p} (no line counts: ${NO_COUNTS_WHY[f.stat]})`;
    // A figure the model reads is true or absent: counts only when the close made them.
    const m = f.model;
    return m ? `edited ${p} (+${m.added} -${m.removed})` : `edited ${p}`;
}

/**
 * The line the model reads for a cell's edits, or "" when it changed nothing it may be told of.
 * Built only from the masked entries it is given: no real bytes, no hide list.
 * @param edits what the cell changed, as the close built it
 */
export function cellEditsLine(edits: CellEdits | undefined): string {
    const files = edits?.files ?? [];
    if (files.length === 0) return "";
    const named = files.slice(0, FILES_LOST_NAMED_MAX).map(entryText);
    const more = files.length - named.length;
    return `[files: ${named.join("; ")}${more > 0 ? `; and ${more} more` : ""}]`;
}
