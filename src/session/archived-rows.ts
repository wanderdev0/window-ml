// archived-rows.ts — what an ARCHIVED session's row may show while privacy mode covers a page: a list or a search of the
// archive judged by the switch as it stands when read, with nothing stored rewritten (PRIVACY_MODE.md, "Session rows").

import type { SessionSummary } from "./session-host";
import { closedRow } from "./rows-latch";

/** One archived row as the archive answers a list or a search: its summary, and on a search the matched text. */
export interface ArchivedListed { summary: SessionSummary; snippet?: string }

/** At most this many reads of the archive for one page, so a page of covered matches cannot keep the list reading. */
export const ARCHIVE_LIST_ROUNDS = 25;

/**
 * Archived rows as they may leave: a row whose page the switch covers names no page (the shape a withheld live row
 * has, no field added), and on a SEARCH it is left out whole, row and snippet, since a session found by a word says what
 * it read as plainly as its page would.
 * @param rows the rows as the archive answered them
 * @param searched whether they answer a query
 * @param covered whether a row names a page the switch covers
 * @returns the rows to send
 */
export async function archivedRowsShown(rows: readonly ArchivedListed[], searched: boolean, covered: (row: SessionSummary) => Promise<boolean>): Promise<ArchivedListed[]> {
    const out: ArchivedListed[] = [];
    for (const r of rows) {
        if (!(await covered(r.summary))) { out.push(r); continue; }
        if (searched) continue;
        out.push({ summary: closedRow(r.summary) });
    }
    return out;
}

/**
 * One page of the archive, newest activity first, judged by {@link archivedRowsShown}. A search that leaves covered rows
 * out reads on past them, so a page is as full as the archive allows and the caller's "more" stays true. When the switch
 * changes while the page is being judged (`epoch` moved), it is judged again; moved twice, the page fails closed: a
 * list names no page, a search finds nothing.
 * @param o the list's arguments: before (exclusive), limit, query
 * @param deps the archive's read, the judge, and the latch's count of passes begun
 * @returns at most `limit` rows
 */
export async function archivedPage(o: { before?: number; limit?: number; query?: string }, deps: {
    read: (o: { before?: number; limit: number; query?: string }) => Promise<ArchivedListed[]>;
    covered: (row: SessionSummary) => Promise<boolean>;
    epoch: () => number;
}): Promise<ArchivedListed[]> {
    const want = Math.min(Math.max(1, Math.floor(o.limit ?? 40)), 200);
    const searched = !!o.query;
    let raw: ArchivedListed[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
        const begun = deps.epoch();
        const out: ArchivedListed[] = [];
        raw = [];
        let before = o.before;
        for (let round = 0; round < ARCHIVE_LIST_ROUNDS && out.length < want; round++) {
            const rows = await deps.read({ ...o, ...(before != null ? { before } : {}), limit: want });
            raw.push(...rows);
            out.push(...await archivedRowsShown(rows, searched, deps.covered));
            if (rows.length < want) break;
            before = rows[rows.length - 1].summary.lastTs;
        }
        if (deps.epoch() === begun) return out.slice(0, want);
    }
    return searched ? [] : raw.slice(0, want).map((r) => ({ summary: closedRow(r.summary) }));
}
