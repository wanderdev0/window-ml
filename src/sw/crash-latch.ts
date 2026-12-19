// crash-latch.ts — the page crash a run's turn met, recorded where the crash is raised so the loop ends the turn however the tool surfaced the error (MOVE_RUN.md, "A crash ends the turn").

import { defineState } from "../state-registry";

/** The runs whose page tool calls met a crashed renderer this turn: the tab that crashed, by run. Worker memory: an
 *  eviction loses it, and the next turn's first page call meets the crash again and records it again. */
const crashedRuns = new Map<string, number>();
defineState({
    id: "run.crashedThisTurn", scope: "run", realm: "worker", audience: "human", lostOn: ["worker-eviction"],
    describe: "The tab whose renderer crashed under one of this turn's page tool calls, which ends the turn after that step. Cleared at the next turn's start.",
    read: ({ runId }) => (runId ? crashedRuns.get(runId) : undefined),
});

/**
 * Whether a delegated message is one of a turn's page calls, so a crash under it ends the turn: a tool call (a `name`),
 * a worker look's or locate's geometry request, a worker page read, or the answer tool's selection. A run's `finish` is
 * not: it is sent after the turn and its failure is ignored.
 * @param msg the message delegateSend was asked to send (`{ payload }` for refuseIfCrashed)
 * @returns the run id the call is for, or undefined when the message is not a page call of a run
 */
export function pageCallRun(msg: unknown): string | undefined {
    const p = (msg as { payload?: Record<string, unknown> } | null)?.payload;
    if (!p || typeof p !== "object" || p.finish) return undefined;
    const runId = typeof p.runId === "string" && p.runId ? p.runId : undefined;
    if (!runId) return undefined;
    return (typeof p.name === "string" && p.name) || p.geometry || p.pageRead || p.answerSelect ? runId : undefined;
}

/**
 * Record that a page call of a run met a crashed renderer on its tab.
 * @param msg the delegated message (a page call, by {@link pageCallRun}; anything else is ignored)
 * @param tabId the tab that crashed
 */
export function noteCrash(msg: unknown, tabId: number): void {
    const runId = pageCallRun(msg);
    if (runId) crashedRuns.set(runId, tabId);
}

/**
 * The tab whose renderer crashed under one of this turn's page calls, if one did.
 * @param runId the run
 * @returns the tab id, or undefined
 */
export const crashedThisTurn = (runId: string): number | undefined => crashedRuns.get(runId);

/**
 * Forget a run's crash, at its next turn's start.
 * @param runId the run
 */
export const clearCrash = (runId: string): void => { crashedRuns.delete(runId); };
