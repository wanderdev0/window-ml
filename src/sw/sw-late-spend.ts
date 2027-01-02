// sw-late-spend.ts — counting what a call's own model calls spent when it arrives after the call's turn has ended.

import type { SubcallUsage } from "../contract/contract-debug";
import { bgRuns } from "./sw-runs";
import { announce } from "./sw-run-start";
import { addSavedSpend } from "./sw-sessions";
import { sumSpent } from "./subcall-tally";

/**
 * Count a late spend: into the held run and the stored one when no turn of the run is live (a live turn's tally has it
 * already, and stores it as that turn ends), and tell every surface the run's new total.
 * @param runId the run
 * @param tabId the tab the ended turn was on, for a run that is held on none
 * @param spent what arrived
 * @param total the live turn's total with it, when the run has one
 */
export function lateSpend(runId: string, tabId: number, spent: SubcallUsage, total?: SubcallUsage): void {
    const held = bgRuns.get(runId);
    if (!total) {
        if (held) total = held.sub = sumSpent(held.sub, spent);
        void addSavedSpend(runId, spent).catch(() => { /* the store said why (its onError); the held run has the count */ });
    }
    if (!total) return;
    announce(held?.tabId ?? tabId, { kind: "agent-spend", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, subUsage: total });
}
