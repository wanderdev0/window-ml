// stopped-note.ts — how often a cell's sandbox says where the cell is stopped while a call of it waits: the newest
// position, at most one per STOPPED_NOTE_MS, and none once every call is answered.

/** The least time between two notes of one cell. A cell can stop thousands of times a second; the arrow is for a person. */
export const STOPPED_NOTE_MS = 250;

/**
 * The note channel of one cell. The first position goes at once; one that comes sooner than {@link STOPPED_NOTE_MS} after
 * the last note waits, and a newer one takes its place.
 * @param o `send` posts a position; `waiting` says whether a call of the cell still has no answer; `now` and `setTimer`
 *   are the clock
 * @returns what the cell's runtime calls with the position as JSON text
 */
export function stoppedNotes(o: { send: (at: unknown) => void; waiting: () => boolean; now: () => number; setTimer: (fn: () => void, ms: number) => void }): (json: string) => void {
    let last = -Infinity, next: string | undefined, timed = false;
    const flush = (): void => {
        timed = false;
        const json = next;
        next = undefined;
        if (json === undefined || !o.waiting()) return;
        last = o.now();
        try { o.send(JSON.parse(json)); } catch { /* not a position: the arrow stays as it was */ }
    };
    return (json) => {
        // Nothing waits, so nothing is drawn: an answered call's resume says nothing.
        if (!o.waiting()) { next = undefined; return; }
        next = String(json);
        const left = last + STOPPED_NOTE_MS - o.now();
        if (left <= 0) return flush();
        if (!timed) { timed = true; o.setTimer(flush, left); }
    };
}
