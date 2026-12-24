// sh-calls.ts — the ml.sh calls each run had judged, kept in the worker only, so a proposed "sh" rule's card can say how many of them it matches (#2512).

import type { TreeFacts } from "../readonly-exec/policy-tree";
import { defineState } from "../state-registry";

/** Calls kept per run, the latest; as many as the act record keeps. */
export const SH_CALLS_PER_RUN = 100;

/** Runs kept, the one that called longest ago dropped first. */
const RUNS_MAX = 32;   // state: fixed

/** A run's judged calls, oldest first, and what a count over them may claim. */
export interface ShCallRecord {
    calls: readonly TreeFacts[];
    /** The record began with the run, in this worker. False for a run an earlier worker started: its first calls are not here. */
    whole: boolean;
    /** Calls past {@link SH_CALLS_PER_RUN} were dropped. */
    dropped: boolean;
}

const shCallsByRun = new Map<string, { calls: TreeFacts[]; whole: boolean; dropped: boolean }>();   // state: run.shCalls
// "never", so it may have no `read`: neither the model, the state inspector nor a page's answer can be given it. The
// card is its one reader, and takes counts (sh-card.ts).
defineState({
    id: "run.shCalls", scope: "run", realm: "worker", audience: "never", lostOn: ["worker-eviction", "browser-restart"],
    describe: "The facts of each ml.sh call this run had judged, whether it ran or not: read only to count how many of them a proposed sh rule matches.",
});

/** Put a run's entry last, making it when there is none, and drop the runs past the cap. */
function entryOf(runId: string, whole: boolean): { calls: TreeFacts[]; whole: boolean; dropped: boolean } {
    const e = shCallsByRun.get(runId) ?? { calls: [], whole, dropped: false };
    shCallsByRun.delete(runId);
    shCallsByRun.set(runId, e);
    while (shCallsByRun.size > RUNS_MAX) shCallsByRun.delete(shCallsByRun.keys().next().value!);
    return e;
}

/** Begin a run's record where the run is made, so its card may count over the whole run. */
export function openShCalls(runId: string): void { entryOf(runId, true); }

/**
 * Keep one judged call's facts, as a copy.
 * @param runId the run that made it
 * @param facts what the judge was given
 */
export function noteShCall(runId: string, facts: TreeFacts): void {
    const e = entryOf(runId, false);
    e.calls.push(structuredClone(facts));
    if (e.calls.length > SH_CALLS_PER_RUN) { e.calls.splice(0, e.calls.length - SH_CALLS_PER_RUN); e.dropped = true; }
}

/** A run's record; an empty one that is not whole when this worker holds none. */
export function shCallsOf(runId: string): ShCallRecord {
    const e = shCallsByRun.get(runId);
    return e ? { calls: e.calls, whole: e.whole, dropped: e.dropped } : { calls: [], whole: false, dropped: false };
}
