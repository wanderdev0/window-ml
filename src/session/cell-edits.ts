// cell-edits.ts — what one Python cell changed under `/files/agent/`, as the model and the person are shown it
// (FILE_ATTACHMENTS.md, "A cell's edits as diffs"): built from the store's before and after sides, each masked WHOLE first.

import type { DiffRow } from "../diff";
import type { FakedForm } from "../secret-fake";

/** One side's bytes as the close read them, or why they were not read. */
export interface EditSide { existed: boolean; size: number; bytes?: Uint8Array; why?: "large" | "budget" }

/** One touched file, as the close hands it over: its path relative to `agent/`, both sides, and whether another writer touched it. */
export interface EditInput { path: string; before: EditSide; after: EditSide; shared: boolean }

/** Why a file shows its sizes only. */
export type StatOnly = "shared" | "binary" | "large" | "lines" | "budget";

/** One file a cell changed. `path` is relative to `/files/` (`agent/a.py`), its names masked as `/files` shows them. */
export interface CellEdit {
    path: string;
    change: "new" | "edited" | "deleted";
    /** Sizes in bytes, of the side that exists. */
    before?: number;
    after?: number;
    /** Why there is no diff; absent when there is one. */
    stat?: StatOnly;
    /** The model's counts, from the form its own read returns (the session's fakes). */
    model?: { added: number; removed: number };
    /** The person's rows, from the masked form (`*`), collapsed. */
    rows?: DiffRow[];
}

/** What a cell changed, in path order. */
export interface CellEdits { files: CellEdit[] }

/**
 * A cell's edits from what its close read. A hidden path is left out whole: no name, size or diff. Before and after are
 * each masked whole, then diffed; a binary side, or one over `DIFF_MAX_LINES` lines, gives sizes only. STUB.
 * @param inputs the touched files
 * @param o the session's forms with their fakes, and the hide rule over paths relative to `/files/`
 */
export function cellEdits(inputs: readonly EditInput[], o: { forms: readonly FakedForm[]; hidden: (path: string) => boolean }): CellEdits {
    void inputs; void o;
    return { files: [] };
}
