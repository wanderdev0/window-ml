// sw-js-names.ts — the worker's record of the names each run's execs left, kept in session storage per run.

// One key per run (`ml_js_names:<runId>`), so an evicted worker still knows what the isolated world holds: the live values
// are in the page's process and outlive the worker (docs/spec/ONE_EXECUTOR.md section 9, "The record"). No value is held
// here. A caller judges privacy first (`runCovered`): a covered run's record is not read for it.

import { defineState } from "../state-registry";
import { onSessionRelease } from "./sw-runs";
import { emptyRecord, readRecord, type NamesRecord } from "./js-names-plan";

const records = new Map<string, NamesRecord>();   // state: cache — read back from `ml_js_names:<runId>` when absent
const chains = new Map<string, Promise<unknown>>();   // state: plumbing — one read-change-write at a time per run
defineState({
    id: "run.jsNames", scope: "run", realm: "worker", audience: "human", lostOn: ["browser-restart"],
    describe: "The top-level names the run's JavaScript execs left for later ones: each one's kind and the step that last wrote it, the isolated world they live in, and the names that went, with why. No values. Kept in session storage (`ml_js_names:<runId>`).",
    read: ({ runId }) => (runId ? records.get(runId) : undefined),
});
const KEY = (runId: string): string => `ml_js_names:${runId}`;

/** The run's record: memory, else the stored one, else a record of nothing. */
export async function jsNames(runId: string): Promise<NamesRecord> {
    const mem = records.get(runId);
    if (mem) return mem;
    let stored: unknown;
    try { stored = (await chrome.storage.session.get(KEY(runId)))?.[KEY(runId)]; } catch { return emptyRecord(); }
    const now = records.get(runId);
    if (now) return now;
    const r = readRecord(stored);
    if (stored !== undefined) records.set(runId, r);
    return r;
}

/**
 * Change a run's record, after every change asked for before it.
 * @param runId the run
 * @param change the new record from the current one; the same object writes nothing
 */
export function changeJsNames(runId: string, change: (r: NamesRecord) => NamesRecord): Promise<NamesRecord> {
    const next = (chains.get(runId) ?? Promise.resolve()).then(async () => {
        const before = await jsNames(runId), after = change(before);
        if (after === before) return before;
        records.set(runId, after);
        // Memory still holds it when the write fails.
        await Promise.resolve(chrome.storage.session.set({ [KEY(runId)]: after })).catch(() => {});
        return after;
    });
    const settled = next.catch(() => {}).finally(() => { if (chains.get(runId) === settled) chains.delete(runId); });
    chains.set(runId, settled);
    return next;
}

/** Forget a run's names: it was released or deleted. After every change asked for before. */
export function dropJsNames(runId: string): Promise<void> {
    const next = (chains.get(runId) ?? Promise.resolve()).then(async () => {
        records.delete(runId);
        await Promise.resolve(chrome.storage.session.remove(KEY(runId))).catch(() => {});
    });
    const settled = next.catch(() => {}).finally(() => { if (chains.get(runId) === settled) chains.delete(runId); });
    chains.set(runId, settled);
    return next;
}

onSessionRelease((runId) => { void dropJsNames(runId); });
