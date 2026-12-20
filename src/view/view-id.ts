// view-id.ts — the id a compiled view is known by: derived from where it was minted and what was compiled, never stored.

import { toolToken } from "../util";

/** Where a view is minted: the run's hash, the step's sequence number, and the call's place within the step's cell. */
export interface ViewMint {
    runHash: string;
    seq: number;
    /** The call's index within the cell, 0 for the first, so two calls in one cell differ; 0 for the tool. */
    n: number;
}

/**
 * The view id for a mint: deterministic from the run's hash, the step's seq, the call's index in the cell and the
 * compile's content (the template and the handle), under a salt of its own so it is never a pointer's id. The same
 * compile at the same place mints the same id, so a replay still resolves; a different template or handle there mints
 * a different one, so one id never names two views (short of a collision in the 6-hex id, a pointer id's risk too).
 * @param {ViewMint} m Where the view is minted.
 * @param {string} template The TSX text compiled.
 * @param {string} handle The handle as the run wrote it.
 * @returns {string} `@view:<id>`.
 */
export function viewId(m: ViewMint, template: string, handle: string): string {
    return `@view:${toolToken(`${m.runHash}:view:${m.seq}:${JSON.stringify([template, handle])}`, m.n)}`;
}
