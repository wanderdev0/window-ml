// sw-step-names.ts — a detached python_exec cell's names record, sent to the step that is already final.

import { stepNames } from "../session/step-names";
import type { MlDebugEvent } from "../contract/contract-debug";
import { onTaskNames } from "./sw-tasks";
import { bgRuns, bufferReplay } from "./sw-runs";
import { relayDebugEvent, BY_WORKER } from "./sw-debug";
import { toPageUi } from "./sw-side-panel";
import { runCovered } from "./run-covered";
import { ingestSessionEvent, sessionServer, sessionStore, sessionsLoaded } from "./sw-sessions";

/** What this file reads of a stored step. */
type StoredStep = { arguments?: { code?: unknown }; names?: unknown };

/** The last finished python_exec step with this seq among a session's events. */
function finishedStep(events: readonly MlDebugEvent[], step: number): StoredStep | undefined {
    for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i];
        if (e.kind === "agent-step" && e.seq === step && e.tool === "python_exec" && !e.pending) return e as StoredStep;
    }
    return undefined;
}

/** That step as the session keeps it: from memory, else from the store. */
async function storedStep(hash: string, step: number): Promise<StoredStep | undefined> {
    return finishedStep(sessionServer.index.heldEvents(hash)?.events ?? [], step)
        ?? finishedStep(await sessionStore?.read(hash).catch(() => []) ?? [], step);
}

/**
 * Send a detached cell's record as `agent-step-names` (docs/spec/CELL_FACTS.md): once, checked against the source its step
 * stores. Nothing is sent for a run a privacy cover holds, a session that is gone, a step that is not a finished
 * python_exec, or one that has a record.
 * @param runId the run
 * @param step the step's stored seq
 * @param raw the record as the cell's result carried it
 */
export async function sendStepNames(runId: string, step: number, raw: unknown): Promise<void> {
    await sessionsLoaded;
    const tabId = bgRuns.get(runId)?.tabId;
    if (!sessionServer.index.get(runId) || await runCovered(runId, tabId)) return;
    const st = await storedStep(runId, step);
    const names = st && st.names === undefined ? stepNames(raw, st.arguments?.code) : undefined;
    // Read again after the waits: a session deleted or covered meanwhile is told nothing.
    if (!names || !sessionServer.index.get(runId) || await runCovered(runId, tabId)) return;
    const event = { kind: "agent-step-names", id: runId, ts: Date.now(), save: false, session: { hash: runId, turn: 0 }, step, names };
    if (typeof tabId === "number") {
        toPageUi(tabId, { type: "ML_DEBUG_TO_PAGE", event });
        relayDebugEvent(tabId, BY_WORKER, event);
        if (bgRuns.get(runId)?.p.crossPage !== false) bufferReplay(tabId, event);
    }
    // No tab and no hosting named: the row keeps its page and who hosts it.
    ingestSessionEvent(event, { trusted: true, hosts: false });
}

onTaskNames((runId, step, raw) => { void sendStepNames(runId, step, raw).catch(() => { /* the step has no record: unknown */ }); });
