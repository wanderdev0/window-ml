// subcall-tally.ts — what a run's own sub-calls (vision, a reader model) have spent, kept across its turns.
//
// Each turn of a run counts into a tally of its own, seeded from the stored run's. A call can answer after its turn has
// ended, when the tally it was counted into is in no snapshot any more, so a settled tally passes such a spend on.

import type { CallSpend, SubcallUsage } from "../contract/contract-debug";

/** One turn's count of what the run's sub-calls have spent, the earlier turns included. */
export interface SubcallTally {
    /** Count one call's spend. Nothing when it made no model call. */
    add(spent: SubcallUsage | undefined): void;
    /** Count a spend that is in no step's report (a detached call's), and pass it on with the new total. */
    addLate(spent: SubcallUsage): void;
    /** How many sub-calls the run has made. */
    calls(): number;
    /** The total as plain data, sharing nothing with the tally. */
    snap(): SubcallUsage;
    /** The turn's total has been stored: a spend that comes from now on is passed on. */
    settle(): void;
}

const live = new Map<string, SubcallTally>();   // state: plumbing — the tally of each run's live turn, gone as the turn's total is stored

/**
 * Two totals as one.
 * @param a a total, or none yet
 * @param b what is added to it
 * @returns the sum, per model and call by call, sharing nothing with either
 */
export function sumSpent(a: SubcallUsage | undefined, b: SubcallUsage): SubcallUsage {
    const byModel = new Map<string, { prompt: number; completion: number; calls: number }>();
    for (const row of [...(a?.byModel ?? []), ...(b.byModel ?? [])]) {
        const cur = byModel.get(row.model) ?? { prompt: 0, completion: 0, calls: 0 };
        byModel.set(row.model, { prompt: cur.prompt + row.prompt, completion: cur.completion + row.completion, calls: cur.calls + row.calls });
    }
    const calls_ = [...(a?.calls_ ?? []), ...(b.calls_ ?? [])].map((c) => ({ ...c }));
    return {
        prompt: (a?.prompt ?? 0) + b.prompt, completion: (a?.completion ?? 0) + b.completion, calls: (a?.calls ?? 0) + b.calls,
        ...(byModel.size ? { byModel: [...byModel].map(([model, u]) => ({ model, ...u })) } : {}),
        ...(calls_.length ? { calls_ } : {}),
    };
}

/**
 * The tally of a turn that starts, which is the run's live one until it settles.
 * @param runId the run
 * @param prior what the run had spent before this turn
 * @param late told of a spend no step reports, or that came after the turn settled: `total` is the live turn's new total when the run has one,
 *   and is absent when it has none, so the held run is to be counted up
 */
export function openTally(runId: string, prior: SubcallUsage | undefined, late: (spent: SubcallUsage, total?: SubcallUsage) => void): SubcallTally {
    let sum = sumSpent(prior, { prompt: 0, completion: 0, calls: 0 }), settled = false;
    const tally: SubcallTally = {
        add(spent) {
            if (!spent?.calls) return;
            if (!settled) { sum = sumSpent(sum, spent); return; }
            const now = live.get(runId);
            now?.add(spent);
            late(spent, now?.snap());
        },
        addLate(spent) {
            tally.add(spent);
            if (!settled) late(spent, tally.snap());
        },
        calls: () => sum.calls,
        snap: () => sumSpent(sum, { prompt: 0, completion: 0, calls: 0 }),
        settle() { settled = true; if (live.get(runId) === tally) live.delete(runId); },
    };
    live.set(runId, tally);
    return tally;
}

/** One tool call's own count, with the report its step carries. */
export interface ReportedSpend extends CallSpend {
    /** What the call has spent, for its step. What it spends from now on goes to `late`. */
    report(): SubcallUsage | undefined;
}

/**
 * A count for one tool call, so its report never holds what another call spent.
 * @param late takes each spend counted after the call has reported (it had detached)
 */
export function callSpend(late?: (spent: SubcallUsage) => void): ReportedSpend {
    let sum: SubcallUsage | undefined, reported = false;
    return {
        count(one) {
            const spent = { prompt: one.prompt, completion: one.completion, calls: 1, byModel: [{ model: one.model, prompt: one.prompt, completion: one.completion, calls: 1 }], calls_: [one] };
            sum = sumSpent(sum, spent);
            if (reported) late?.(spent);
        },
        total: () => sum && sumSpent(undefined, sum),
        report() { reported = true; return sum && sumSpent(undefined, sum); },
    };
}
