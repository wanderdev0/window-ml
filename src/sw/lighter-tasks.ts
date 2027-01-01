// lighter-tasks.ts — the smaller copies of a run's stored task table, tried in turn when storage refuses the whole one.
//
// A refused write used to leave the older table in storage, which a worker started later reads as current: a finished task
// as running, a read result as unread. A smaller table that says what it lost is true, and it fits. Pure: `persist`
// (sw-tasks.ts) writes the copies; memory's rows are never changed. docs/spec/ASYNC_CALLS.md, the `ml_tasks` paragraph.

import { imageLeftOut } from "../step-images";
import type { StoredTask } from "./sw-tasks";

/** What a row's text becomes in a copy that leaves its output out. The model reads it, once a later worker has read the copy back. */
export const OUTPUT_NOT_KEPT = "its output was not kept: the browser's storage was full.";
/** Added to {@link OUTPUT_NOT_KEPT} when the row still names its whole result in the value store. */
export const WHOLE_AT_POINTER = " The whole result is still at its pointer.";
/** Added to a row's text in a copy that leaves its image out. */
export const IMAGE_NOT_KEPT = "Its image was not kept: the browser's storage was full.";
/** Added to a row's text when its image was stored outside the row and could not be read back. */
export const IMAGE_GONE = "Its image is no longer kept.";
/** Every sentence a row's text can end with about an image the row does not have. */
const IMAGE_SENTENCES = [IMAGE_NOT_KEPT, IMAGE_GONE, imageLeftOut("type"), imageLeftOut("size")];
/** The one of {@link IMAGE_SENTENCES} a row's text ends with, or none. A row never has two. */
const imageSaid = (text: string): string | undefined => IMAGE_SENTENCES.find((s) => text.endsWith(` ${s}`));
/** A row's text with a sentence about its image after it. */
export const withImageSaid = (text: string | null, said: string): string => (text ? `${text} ${said}` : said);

/** One smaller copy of the table, and the `persist-failed` reason logged when it is the one that was stored. */
export interface LighterTable { reason: "quota-cells-dropped" | "quota-images-dropped" | "quota-results-dropped"; rows: unknown[] }

/** A stored row this version wrote and that has ended: the only kind whose text or image is left out. */
function endedRow(r: unknown): StoredTask | null {
    const row = r as Partial<StoredTask> | null;
    return row && typeof row === "object" && row.v === 1 && typeof row.status === "string" && row.status !== "running" ? row as StoredTask : null;
}

function withoutCell(r: unknown): unknown {
    if (!r || typeof r !== "object" || !("cell" in r)) return r;
    const { cell: _cell, ...rest } = r as Record<string, unknown>;
    return rest;
}

/**
 * The row without its image, and without its text when `text` says so. Its status, times, `delivered`, `result` and `value`
 * stay. A text no longer than the sentence that would replace it is kept, a sentence about its image not counted; a text that is
 * left out keeps that sentence.
 */
function withoutOutput(r: unknown, text: (row: StoredTask) => boolean): unknown {
    const row = endedRow(r);
    if (!row) return r;
    const { image, cuts, ...rest } = row;
    const said = OUTPUT_NOT_KEPT + (row.value ? WHOLE_AT_POINTER : "");
    const lost = typeof row.text === "string" ? imageSaid(row.text) : undefined;
    const own = (row.text?.length ?? 0) - (lost ? lost.length + 1 : 0);
    const drop = own > said.length && text(row);
    if (!drop && !image) return r;
    const kept = drop ? (lost ? withImageSaid(said, lost) : said) : row.text;
    return { ...rest, text: image ? withImageSaid(kept, IMAGE_NOT_KEPT) : kept, ...(cuts && !drop ? { cuts } : {}) };
}

/**
 * The smaller copies of a table to try after storage refused it, largest first: without the running cells' code; also without
 * images and the text of results the model has read; also without the text of those it has not. A copy that would leave
 * nothing more out than the one before it is not listed.
 * @param rows the rows as they were to be stored
 */
export function lighterTables(rows: readonly unknown[]): LighterTable[] {
    // Each copy is made from the same rows, never from the copy before it: a sentence that one added is not output to the next.
    const bare = rows.map(withoutCell);
    const copies: LighterTable[] = [
        { reason: "quota-cells-dropped", rows: bare },
        { reason: "quota-images-dropped", rows: bare.map((r) => withoutOutput(r, (row) => row.delivered === true)) },
        { reason: "quota-results-dropped", rows: bare.map((r) => withoutOutput(r, () => true)) },
    ];
    const out: LighterTable[] = [];
    let last: readonly unknown[] = rows;
    for (const c of copies) {
        if (c.rows.some((r, i) => r !== last[i] && JSON.stringify(r) !== JSON.stringify(last[i]))) out.push(c);
        last = c.rows;
    }
    return out;
}
