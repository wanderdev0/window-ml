// result-key.ts — what makes two agent-results one turn's end told twice (the page caller's and the worker's copy), shared by the session index and the panel's reducer so the two admit the same one.

import type { MlDebugEvent } from "../contract";

/** What makes two results the same result: the other copy of one turn's end, not the next turn's. Each field is one
 *  both copies carry alike: a page's copy has its error scrubbed (sw-scrub.ts `forPage`), so the worker scrubs its own
 *  the same way before it fans one for a page-started turn (sw-run-host.ts, `callerGone`). */
export function resultKey(ev: Extract<MlDebugEvent, { kind: "agent-result" }>): string {
    return JSON.stringify([ev.session?.turn, ev.steps, !!ev.hitCap, !!ev.cancelled, ev.error || "", ev.summary]);
}

/**
 * Whether an event starts what a later result belongs to, so the last admitted result's key no longer stands: a start
 * (a run resurrected after an eviction fans one), a step that is not a live output delta, the person's message, a
 * site's message, or a finished task's result read into a turn. The session index and the panel's reducer both reset on
 * exactly these and drop a result by its key alone, so a later turn's identical answer is admitted by both or neither.
 * Neither copy of one turn's end is separated by one: a live stream or a delta between them is not.
 * @param ev the event folded in
 * @returns true when the last result key is cleared
 */
export function resetsResultKey(ev: { kind: string; streamOutput?: unknown; tool?: unknown; stoppedMidCall?: unknown; approval?: unknown }): boolean {
    // How a call ended that Stop landed on belongs to the turn that ended with it, and can arrive between the two copies.
    if (ev.kind === "agent-step" && (ev.stoppedMidCall || ev.approval === "cancelled")) return false;
    if (ev.kind === "agent-step") return !(ev.streamOutput != null && ev.tool == null);
    return ev.kind === "agent" || ev.kind === "agent-say" || ev.kind === "agent-site-say" || ev.kind === "agent-task-say";
}
