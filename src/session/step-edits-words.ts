// step-edits-words.ts — what the person reads of a python_exec step's stored `edits` (step-edits.ts): the row's one line,
// each file's sizes and why it has no diff. The sidebar's row and the Markdown export both say these words.

import { DIFF_MAX_LINES } from "../diff";
import { formatBytes } from "../resource/resource-model";
import { BEFORE_FILE_MAX, BEFORE_CELL_MAX } from "./agent-files";
import { STEP_EDITS_ROW_FILES_MAX, type StepStatOnly, type StepEdits, type StepEdit } from "./step-edits";

const MIB = 1024 * 1024;

/** Why a stored file shows its sizes only, as the person reads it; every figure comes from the constant that decides it.
 *  `shared` says what the model's line says. */
export const STEP_STAT_WHY: Record<StepStatOnly, string> = {
    shared: "also changed outside this cell",
    binary: "binary, no diff",
    large: `over ${BEFORE_FILE_MAX / MIB} MiB, no diff`,
    budget: `this cell's files came to over ${BEFORE_CELL_MAX / MIB} MiB, no diff`,
    lines: `over ${DIFF_MAX_LINES} changed lines, no diff`,
    nocopy: "no earlier copy, no diff",
    long: "diff too long to keep",
    many: `diff not kept: a step keeps the diffs of ${STEP_EDITS_ROW_FILES_MAX} files`,
};

/** How many files a step's cell changed: the stored entries and the count past them. */
export const stepEditsCount = (e: StepEdits): number => e.files.length + (e.more ?? 0);

/** The row's one line: "edited N files". */
export const stepEditsLabel = (e: StepEdits): string => { const n = stepEditsCount(e); return `edited ${n} file${n === 1 ? "" : "s"}`; };

/** One file's sizes, by its change: "new, 3 B", "deleted, was 5 B", "5 B → 6 B". */
export function stepEditSizes(f: StepEdit): string {
    if (f.change === "new") return `new${f.after != null ? `, ${formatBytes(f.after)}` : ""}`;
    if (f.change === "deleted") return `deleted${f.before != null ? `, was ${formatBytes(f.before)}` : ""}`;
    return `${formatBytes(f.before)} → ${formatBytes(f.after)}`;
}

/** One file's line: its sizes and, when it has no diff, why. */
export const stepEditNote = (f: StepEdit): string => f.stat ? `${stepEditSizes(f)} · ${STEP_STAT_WHY[f.stat] ?? "no diff"}` : stepEditSizes(f);
