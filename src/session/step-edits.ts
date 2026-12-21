// step-edits.ts — the person's rows of a cell's edits as a python_exec step stores them (FILE_ATTACHMENTS.md, "A cell's
// edits as diffs"): the cut the close's entries take once, when the step is stored, into the step's `edits` field, and the
// strip for every reader that gets none of it (a hub's wire, a page's dump, the archive's search text).

import type { DiffRow } from "../diff";
import type { CellEdit, CellEdits, StatOnly } from "./cell-edits";

/** The most bytes a step's rows take in all, counted as the UTF-8 of each file's rows as JSON. A file whose rows would
 *  cross it shows its sizes only ("long"); a later file that fits still keeps its rows. */
export const STEP_EDITS_ROWS_MAX_BYTES = 128 * 1024;
/** The most files of one step that keep their rows; the next file with rows shows its sizes only ("many"). */
export const STEP_EDITS_ROW_FILES_MAX = 10;
/** The most rows a step keeps in all; the file that would cross it shows its sizes only ("long"). */
export const STEP_EDITS_ROWS_MAX = 2000;
/** The most entries a step stores; the rest are a count (`more`). */
export const STEP_EDITS_ENTRIES_MAX = 100;
/** The most bytes (UTF-8) a stored `head` takes; a longer first line gives none. Counted in {@link STEP_EDITS_ROWS_MAX_BYTES}. */
export const STEP_EDITS_HEAD_MAX_BYTES = 4 * 1024;
/** The extensions whose entries store a `head`: the ones a renderer reads it for (CSV and TSV). A fixed list here, not the
 *  sidebar's registry, so the store never imports a view; a type with no renderer stores none. */
export const STEP_EDITS_HEAD_EXTENSIONS: readonly string[] = ["csv", "tsv"];

/** Why a stored entry shows its sizes only: the close's reasons, and the store's own two ("long": past the step's byte or
 *  row bound; "many": past {@link STEP_EDITS_ROW_FILES_MAX} files with rows). */
export type StepStatOnly = StatOnly | "long" | "many";

/** One stored entry: the close's entry without the model's counts (the person's row counts its own rows). */
export interface StepEdit {
    /** Relative to `/files/` (`agent/a.py`), its names masked as `/files` shows them. */
    path: string;
    change: CellEdit["change"];
    /** Sizes in bytes, of the side that exists. */
    before?: number;
    after?: number;
    /** Why there is no diff; absent when there is one. */
    stat?: StepStatOnly;
    /** The person's rows, from the masked form, collapsed. */
    rows?: DiffRow[];
    /** The file's first line, masked as the rows are, for a renderer that needs a header (CSV/TSV only); absent when the
     *  rows already hold line 1, the file has no line 1, the type has no renderer that reads it, or it is over the bound. */
    head?: string;
}

/** A python_exec step's `edits` field: the entries in masked-path order, and how many more the cell changed. */
export interface StepEdits { files: StepEdit[]; more?: number }

const enc = new TextEncoder();

/**
 * The step's `edits` field from what the cell's close gave, or undefined when the cell changed nothing it may be shown.
 * The cut is made here, once: every bound is checked against the constants above, in the entries' order.
 * @param edits the close's edits, or undefined
 * @returns the stored field, or undefined (no field)
 */
export function stepEdits(edits: CellEdits | undefined): StepEdits | undefined {
    if (!edits?.files?.length) return undefined;
    const kept = edits.files.slice(0, STEP_EDITS_ENTRIES_MAX);
    let bytes = 0, rows = 0, rowFiles = 0;
    const files = kept.map((f): StepEdit => {
        const { model: _m, rows: r, head: h, ...rest } = f;
        if (!r) return rest;
        // An entry with rows has no `stat` of its own (the close sets one only where there is no diff).
        if (rowFiles >= STEP_EDITS_ROW_FILES_MAX) return { ...rest, stat: "many" };
        // A head rides only with its rows, bounded, and its bytes count with theirs; a cut entry keeps neither.
        const head = h !== undefined && enc.encode(h).length <= STEP_EDITS_HEAD_MAX_BYTES ? h : undefined;
        const b = enc.encode(JSON.stringify(r)).length + (head !== undefined ? enc.encode(head).length : 0);
        if (bytes + b > STEP_EDITS_ROWS_MAX_BYTES || rows + r.length > STEP_EDITS_ROWS_MAX) return { ...rest, stat: "long" };
        bytes += b; rows += r.length; rowFiles++;
        return head !== undefined ? { ...rest, rows: r, head } : { ...rest, rows: r };
    });
    const more = edits.files.length - kept.length;
    return more > 0 ? { files, more } : { files };
}

/**
 * An event without a step's `edits`: what a hub's wire (live and backfill) and a page's dump carry. The rows are the
 * person's view of their own files and stay in this browser's store, archive, backup and sync folder; the model read
 * the `[files:]` line in the result, which stays. A copy when the key is there; the event itself is untouched.
 * @param ev any event
 */
export function withoutStepEdits<T>(ev: T): T {
    if (!ev || typeof ev !== "object" || !("edits" in ev)) return ev;
    const { edits: _e, ...rest } = ev as T & { edits?: unknown };
    return rest as T;
}
