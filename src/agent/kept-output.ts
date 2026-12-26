// kept-output.ts — the last part of a running call's output, with the time each piece was printed and whether its front is gone.

// Pure. A Python cell's buffer (offscreen.ts) and an exec's (sw-exec-task.ts) are the same thing with a different rule
// for where the front is cut, so the rule is handed in and the bookkeeping is here once. The kept TEXT is exactly what
// that rule leaves; the times beside it are read by the person's task detail only (docs/spec/CHAT_PAGE.md, "The data:
// TASK_TAIL"), never by the model.

/** The most line times kept beside an output: past it the oldest go, and the text before the first one has none. */
export const KEPT_MARKS_MAX = 2000;

/** `[offset, time]`: from this UTF-16 offset of the text on, it was printed at this epoch time in ms. */
export type TimeMark = [number, number];

/** What is kept of an output: its last part, the times, whether output before it is gone, and how much was ever printed. */
export interface KeptText { text: string; marks: TimeMark[]; dropped: boolean; total: number }

/** A bounded buffer of a running call's output: {@link KeptText}, a chunk at a time. */
export class KeptOutput {
    private kept: KeptText = { text: "", marks: [], dropped: false, total: 0 };
    /**
     * @param bound the kept text after a chunk: a suffix of `text + chunk`, cut where the caller's rule says
     */
    constructor(private readonly bound: (text: string, chunk: string) => string) {}

    /**
     * Keep one chunk. A chunk with no finite time drops the marks before it, so its lines have no time instead of an
     * earlier line's.
     * @param chunk what was printed
     * @param ts when, in epoch ms
     */
    push(chunk: string, ts?: unknown): void {
        if (!chunk) return;
        const k = this.kept, at = k.text.length;
        const text = this.bound(k.text, chunk), gone = at + chunk.length - text.length;
        let marks = k.marks;
        if (typeof ts !== "number" || !Number.isFinite(ts)) marks = [];
        else if (marks[marks.length - 1]?.[1] !== ts) marks.push([at, ts]);
        this.kept = { text, marks: gone ? shiftMarks(marks, -gone, text.length) : marks, dropped: k.dropped || gone > 0, total: k.total + chunk.length };
        if (this.kept.marks.length > KEPT_MARKS_MAX) this.kept.marks = this.kept.marks.slice(-KEPT_MARKS_MAX);
    }

    /** The kept text. */
    get text(): string { return this.kept.text; }

    /** A copy of all of it, so a later chunk changes nothing the reader holds. */
    read(): KeptText { return { ...this.kept, marks: this.kept.marks.map(([o, t]) => [o, t]) }; }
}

/**
 * The marks of a text whose front was cut (`by` negative) or which now stands after a heading (`by` positive). The mark
 * in force at a cut holds from the new start; one at or past the end describes nothing and goes.
 * @param marks ascending by offset
 * @param by how far every offset moves
 * @param length the new text's length
 */
export function shiftMarks(marks: readonly TimeMark[], by: number, length: number): TimeMark[] {
    const out: TimeMark[] = [];
    for (const [o, t] of marks) {
        const at = Math.max(0, o + by);
        if (at >= length) continue;
        if (out.length && out[out.length - 1][0] === at) out.pop();
        out.push([at, t]);
    }
    return out;
}

/**
 * The marks an answer carries, or null when it has none that can be used: every entry must be a pair of finite numbers,
 * the offsets whole, ascending and inside the text. One bad entry refuses them all; none is ever moved to fit.
 * @param marks what the answer said
 * @param text the text they describe
 */
export function readMarks(marks: unknown, text: string): TimeMark[] | null {
    if (!Array.isArray(marks) || !marks.length) return null;
    let last = -1;
    for (const m of marks) {
        if (!Array.isArray(m) || m.length !== 2 || !Number.isInteger(m[0]) || !Number.isFinite(m[1])) return null;
        if (m[0] <= last || m[0] >= text.length) return null;
        last = m[0];
    }
    return marks as TimeMark[];
}
