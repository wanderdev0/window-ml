// sub-tallies.ts — which of the sub-call tallies recorded on a run's steps to add up, each step holding the run's total so far.

// sub-tallies.ts — which of the sub-call tallies recorded on a run's steps to add up, each step holding the run's total so far.

/** A count read from stored data: a finite number >= 0, capped at MAX_SAFE_INTEGER, and 0 for anything else (never a string
 *  concatenated in). */
export const count = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) && x > 0 ? Math.min(x, Number.MAX_SAFE_INTEGER) : 0);

/** What a step records of the run's sub-call tally, as much of it as telling one tally from the next needs. */
export interface SubTally {
    prompt?: number;
    completion?: number;
    calls?: number;
    byModel?: readonly { prompt?: number; completion?: number; calls?: number }[];
    calls_?: readonly { ts?: number }[];
}

/** The three figures of a tally, read defensively. */
type Counts = { prompt: number; completion: number; calls: number };

/** A tally's figures as its aggregate states them. */
export const ownCounts = (u: SubTally): Counts => ({ prompt: count(u.prompt), completion: count(u.completion), calls: count(u.calls) });

/** A tally's figures, added up from `byModel` where the record states no aggregate at all. */
export function countsWithByModel(u: SubTally): Counts {
    if (u.prompt != null || u.completion != null || u.calls != null || !Array.isArray(u.byModel)) return ownCounts(u);
    const sum = (k: keyof Counts): number => u.byModel!.reduce((n, m) => n + count(m?.[k]), 0);
    return { prompt: sum("prompt"), completion: sum("completion"), calls: sum("calls") };
}

/** Whether `b` is the tally `a` gone on, and not one that started again: no count fell, and both list the same first call. */
function goesOn(a: SubTally, b: SubTally, countsOf: (u: SubTally) => Counts): boolean {
    const was = countsOf(a), is = countsOf(b);
    if (is.prompt < was.prompt || is.completion < was.completion || is.calls < was.calls) return false;
    const first = (u: SubTally): unknown => (Array.isArray(u.calls_) ? u.calls_[0]?.ts : undefined);
    const x = first(a), y = first(b);
    return x == null || y == null || x === y;
}

/**
 * The steps that carry a sub-call tally, in time order, cut where the tally started again. Each step carries the run's
 * tally SO FAR; it goes on across turns, resumes and worker restarts, and starts again only where the stored run had
 * none. Order is by time: of two calls that overlapped, the row with the lower number can be the later record.
 * @param steps the run's recorded steps
 * @param at when a step was recorded, in epoch ms
 * @param countsOf how a tally's figures are read; a step whose tally counts nothing is left out
 */
export function subStretches<S extends { subUsage?: SubTally | null }>(
    steps: readonly S[], at: (step: S) => number, countsOf: (u: SubTally) => Counts = ownCounts,
): S[][] {
    const had = steps.filter((st) => {
        if (!st.subUsage) return false;
        const c = countsOf(st.subUsage);
        return !!(c.calls || c.prompt || c.completion);
    });
    const out: S[][] = [];
    for (const st of had.sort((a, b) => at(a) - at(b) || countsOf(a.subUsage!).calls - countsOf(b.subUsage!).calls)) {
        const stretch = out[out.length - 1];
        if (stretch && goesOn(stretch[stretch.length - 1].subUsage!, st.subUsage!, countsOf)) stretch.push(st);
        else out.push([st]);
    }
    return out;
}

/**
 * The delegated spend a session's steps record, as the tallies to add up: the last tally of each stretch
 * ({@link subStretches}), since adding every step counts a call once for every step after it.
 * @param steps the run's recorded steps
 * @param at when a step was recorded, in epoch ms
 * @param countsOf how a tally's figures are read
 */
export function subTallies<S extends { subUsage?: SubTally | null }>(
    steps: readonly S[], at: (step: S) => number, countsOf: (u: SubTally) => Counts = ownCounts,
): NonNullable<S["subUsage"]>[] {
    return subStretches(steps, at, countsOf).map((stretch) => stretch[stretch.length - 1].subUsage as NonNullable<S["subUsage"]>);
}
