// sw-vars-life.ts — when a run's `ml.vars` go: deleted or archived with their session, cleared before a new run takes the
// same id, and swept when nothing holds the session any more (docs/spec/ONE_EXECUTOR.md, section 4).

// A run's end, its tab closing, Stop and an update of the extension all keep them: the session is still there, and its next
// turn reads what the last one set. So nothing here hangs off `releaseSessionTokens`, which each of those reaches.

import { defineState } from "../state-registry";
import { recordHousekeeping } from "./sw-housekeeping";
import { VALUE_SWEEP_ALARM, varsStore } from "./sw-values";

defineState({
    // `human`: a name is the model's own text and is listed here as it was set, before any fake or mask.
    id: "run.vars", scope: "session", realm: "worker", audience: "human", lostOn: [],
    describe: "The names this session's code set with ml.vars: kind, size, when each was set, and whether its value is still stored. Never a value. Deleted when the session is deleted or archived; kept when a run ends, is stopped or loses its tab.",
    read: async ({ runId }) => {
        if (!runId) return undefined;
        const got = await varsStore()?.list(runId).catch(() => null);
        if (!got || (!got.names.length && !got.restored)) return undefined;
        return { names: got.names.map((n) => ({ name: n.name, kind: n.kind, bytes: n.bytes, setAt: n.setAt, held: n.held })), restored: got.restored };
    },
});

/** Write one line to the housekeeping log: a session's id and counts, never a name. */
const failed = (session: string, step: string, e: unknown): void =>
    recordHousekeeping({ subsystem: "value-store", kind: "vars-failed", reason: step, key: session, detail: { error: String((e as Error)?.name ?? "Error") } });

/**
 * Delete every name a session's code set, with the values: the session was deleted or archived, or a new run is about to
 * start under its id. A failure is a housekeeping record, never thrown: the caller goes on, and the sweep tries again.
 * @param session the run's session hash
 */
export async function forgetVars(session: string): Promise<void> {
    try { await varsStore()?.forget(session); } catch (e) { failed(session, "forget", e); }
}

/**
 * Note that a session came back from the archive without its names, so a read of one says why it is not there.
 * @param session the session's hash
 */
export async function markVarsRestored(session: string): Promise<void> {
    try { await varsStore()?.markRestored(session); } catch (e) { failed(session, "mark", e); }
}

/**
 * One pass: the names of every session nothing holds, then the rows stored for a name that never landed.
 * @param held what holds a session now; it throws when that cannot be told, and then no session's names go
 * @param store the names (a test seam)
 */
export async function sweepVars(held: () => Promise<(session: string) => boolean>, store: ReturnType<typeof varsStore> = varsStore()): Promise<void> {
    if (!store) return;
    try {
        const runs = await store.runs();
        const live = runs.length ? await held() : () => true;
        // Asked at the moment of each delete, so a session that starts while this runs keeps what it sets.
        for (const run of runs) if (!live(run)) {
            const names = await store.forget(run);
            recordHousekeeping({ subsystem: "value-store", kind: "vars-dropped", reason: "no-session", key: run, detail: { names } });
        }
    } catch { /* cannot tell a live session from an ended one: its names stay */ }
    await store.sweep().catch(() => 0);
}

/**
 * Sweep when the worker starts and with the value store's hourly sweep, whose alarm it shares. Call once, at the worker's
 * top level.
 * @param held as in {@link sweepVars}
 */
export function startVarsSweep(held: () => Promise<(session: string) => boolean>): void {
    if (!varsStore()) return;
    void sweepVars(held);
    chrome.alarms?.onAlarm.addListener((a) => { if (a.name === VALUE_SWEEP_ALARM) void sweepVars(held); });
}
