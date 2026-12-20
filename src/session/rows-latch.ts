// rows-latch.ts — privacy mode's latch over the session rows that leave the worker: while a pass that takes covered pages
// out of the rows has not completed for the switch as it stands, every row leaves naming no page (PRIVACY_MODE.md,
// "Session rows").

import type { SessionSummary } from "./session-host";

/**
 * A row as it leaves while the latch is set: the shape `SessionIndex.withholdPages` gives a covered row, for every row
 * that names a page. `page` keeps only its `tabId` (an empty `url`, no `title`) and `currentPage` goes. The row gains no
 * field, so a reader cannot tell a closed row from a withheld one.
 * @param row the row as the index holds it
 * @returns the row with no page, or the same row when it names none
 */
export function closedRow<T extends SessionSummary>(row: T): T {
    if (!row.page && !row.currentPage) return row;
    const { currentPage: _gone, page, ...rest } = row;
    return { ...rest, ...(page ? { page: { url: "", ...(page.tabId != null ? { tabId: page.tabId } : {}) } } : {}) } as T;
}

/**
 * Whether the rows may name their pages: closed from the moment the latch is made (a worker's start) and at every change
 * of the switch, open only when the pass begun LAST has completed. A pass begun earlier that finishes later opens
 * nothing, since it judged a switch that is no longer the one in force; a pass that fails leaves it closed.
 */
export class RowsLatch {
    private begun = 0;
    private opened = -1;
    private wasClosedOut = false;

    /** Whether rows leave closed now. */
    closed(): boolean {
        return this.opened !== this.begun;
    }

    /** How many passes have begun: a reader that judged rows by the switch compares it before and after, and judges
     *  again when a pass began meanwhile. */
    epoch(): number {
        return this.begun;
    }

    /** Close the rows for a pass about to judge the switch as it stands; synchronous, before anything is awaited.
     *  @returns the pass's number, for {@link complete} */
    begin(): number {
        return ++this.begun;
    }

    /**
     * A pass ended with every covered row withheld: the rows open when it is the pass begun last.
     * @param pass its number from {@link begin}
     * @returns whether rows were sent closed meanwhile and must be sent again (true only when this opened the latch)
     */
    complete(pass: number): boolean {
        if (pass !== this.begun) return false;
        this.opened = pass;
        const resend = this.wasClosedOut;
        this.wasClosedOut = false;
        return resend;
    }

    /**
     * A row on its way out: closed while the latch is, and as it is otherwise.
     * @param row the row
     * @returns the row to send
     */
    shown<T extends SessionSummary>(row: T): T {
        if (!this.closed()) return row;
        const out = closedRow(row);
        if (out !== row) this.wasClosedOut = true;
        return out;
    }
}

/**
 * The row an archive move stores (its summary leaves the worker's memory for good): never one naming a page the latch is
 * holding back, and never a wait that does not end. While the latch is closed the move waits for the pass in flight, at
 * most `boundMs`; still closed then, the row is stored closed. Open, the row takes its page from the index's copy, which
 * the pass has withheld when it covers it.
 * @param summary the row the store is moving
 * @param deps the latch, the pass in flight (or a new one), the index's copy, and the bound
 * @returns the summary to store
 */
export async function archivedSummary(summary: SessionSummary, deps: {
    latch: RowsLatch;
    settled: () => Promise<unknown>;
    held: (hash: string) => SessionSummary | undefined;
    boundMs: number;
}): Promise<SessionSummary> {
    if (deps.latch.closed()) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
            deps.settled().catch(() => undefined),
            new Promise<void>((r) => { timer = setTimeout(r, deps.boundMs); }),
        ]);
        clearTimeout(timer);
    }
    if (deps.latch.closed()) return closedRow(summary);
    const held = deps.held(summary.id.hash);
    if (!held) return summary;
    const { currentPage: _was, page: _p, ...rest } = summary;
    return { ...rest, ...(held.page ? { page: held.page } : {}), ...(held.currentPage ? { currentPage: held.currentPage } : {}) };
}
