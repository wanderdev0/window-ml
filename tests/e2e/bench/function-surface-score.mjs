// function-surface-score.mjs — how the function-surface bench (specs/function-surface.bench.ts) reads an answer: a name or
// code as written, a number that is not part of a longer one, and the run's own token count at each point it could be read.

/** Whether the answer holds one of the texts, in any case. @param {string} answer @param {...string} any */
export const says = (answer, ...any) => any.some((t) => String(answer).toLowerCase().includes(t.toLowerCase()));

/**
 * Whether the answer states exactly `n`: its digits, with or without grouping, never inside a longer number or a decimal.
 * @param {string} answer
 * @param {number} n
 */
export function saysNumber(answer, n) {
    const found = String(answer).match(/\d+(?:[,.\u202f\u00a0' ]\d{3})*(?:[.,]\d+)?/g) ?? [];
    return found.some((x) => x === String(n) || (/^\d{1,3}(?:[,.\u202f\u00a0' ]\d{3})+$/.test(x) && x.replace(/\D/g, "") === String(n)));
}

/**
 * The tokens the run had generated after each of its model calls: the figure is right when it is one of these, since the
 * model reads it between two calls. Empty when a call reported no count: the true figure is then not known.
 * @param {{ kind?: string, usage?: { completionTokens?: number } }[]} events the run's debug events
 * @returns {number[]}
 */
export function generatedSoFar(events) {
    let sum = 0;
    const out = [];
    for (const u of events.filter((e) => e.kind === "agent-step" && e.usage).map((e) => e.usage)) {
        if (!Number.isFinite(u?.completionTokens)) return [];
        out.push(sum += /** @type {number} */ (u?.completionTokens));
    }
    return out;
}

/** The tasks outside the headline rate: the stated loss, and the two controls. */
export const NOT_HEADLINE = ["closed-shadow", "sales-total", "find-out"];

/** How far apart, in percentage points, one model's two arms may be and still be called close. */
export const CLOSE_POINTS = 15;

/**
 * Whether ONE model gets the second five repeats: its arms' right-answer rates over the headline tasks, all runs of an arm
 * pooled, are at most {@link CLOSE_POINTS} apart. Fixed before any run; no other measure is looked at for this.
 * @param {{ functionSurface: string, task: string, succeeded: boolean | null }[]} runs the model's finished first half
 * @returns {{ gap: number, more: boolean }} the gap in points, on minus off
 * @throws {Error} when an arm has no run, or a run is not scored: rerun those first
 */
export function secondHalf(runs) {
    const counted = runs.filter((r) => !NOT_HEADLINE.includes(r.task));
    if (counted.some((r) => typeof r.succeeded !== "boolean")) throw new Error("secondHalf: a run is not scored; run the sweep again first");
    const rate = (/** @type {string} */ arm) => {
        const of = counted.filter((r) => r.functionSurface === arm);
        if (!of.length) throw new Error(`secondHalf: no scored run of the "${arm}" arm`);
        return (100 * of.filter((r) => r.succeeded).length) / of.length;
    };
    const gap = rate("on") - rate("off");
    return { gap, more: Math.abs(gap) <= CLOSE_POINTS + 1e-9 };
}
