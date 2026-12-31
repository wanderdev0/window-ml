// sub-tallies.ts — which of the sub-call tallies recorded on a run's steps to add up, each step holding the run's total so far.

import type { ExportStep } from "../export-schema";

/** A count read from stored data: a finite number >= 0, capped at MAX_SAFE_INTEGER, and 0 for anything else (never a string
 *  concatenated in). */
export const count = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) && x > 0 ? Math.min(x, Number.MAX_SAFE_INTEGER) : 0);

type SubTally = NonNullable<ExportStep["subUsage"]>;

/** Whether `b` is the tally `a` gone on, and not one that started again: no count fell, and both list the same first call. */
function goesOn(a: SubTally, b: SubTally): boolean {
    if (count(b.prompt) < count(a.prompt) || count(b.completion) < count(a.completion) || count(b.calls) < count(a.calls)) return false;
    const first = (u: SubTally): unknown => (Array.isArray(u.calls_) ? u.calls_[0]?.ts : undefined);
    const x = first(a), y = first(b);
    return x == null || y == null || x === y;
}

/**
 * The delegated spend a session's steps record, as the tallies to add up. Each step carries the run's tally SO FAR, so
 * the latest one is the total and adding the steps counts a call once for every step after it. The tally goes on across
 * turns, resumes and worker restarts; where it did start again (the stored run had none), the last tally of each stretch
 * is one entry. Latest is by time: of two calls that overlapped, the row with the lower number can be the later record.
 */
export function subTallies(steps: ExportStep[]): SubTally[] {
    const at = (st: ExportStep): number => { const t = Date.parse(st.at ?? ""); return Number.isFinite(t) ? t : 0; };
    const out: SubTally[] = [];
    const had = steps.filter((st) => st.subUsage && (count(st.subUsage.calls) || count(st.subUsage.prompt) || count(st.subUsage.completion)));
    for (const { subUsage } of had.sort((a, b) => at(a) - at(b) || count(a.subUsage!.calls) - count(b.subUsage!.calls))) {
        if (out.length && goesOn(out[out.length - 1], subUsage!)) out[out.length - 1] = subUsage!;
        else out.push(subUsage!);
    }
    return out;
}
