// step-limit.ts — the figure beside a running step's time: how long it may run before it moves to the background, and the sentence that says so.

import type { AgentStep, Session } from "./store";
import type { TaskRow } from "../contract/contract-debug";
import { detachLimit } from "../agent/detach-limit";
import { fmtAge } from "./timestamps";
import { services } from "./services";

/** A running step's limit as drawn. */
export interface StepLimit { ms: number; tip: string }

/**
 * The limit while the time beside it has not passed it, else null. The time counts from the step's start and a python
 * cell's limit from the cell's, after its sandbox has loaded: past it, the figure would name a move that has not come.
 * @param limit the step's limit
 * @param ms the time drawn beside it
 */
export const limitAt = (limit: StepLimit | null | undefined, ms: number): StepLimit | null => limit && ms <= limit.ms ? limit : null;

/**
 * The tooltip on the figure.
 * @param ms when the call moves to the background
 * @param expected the model's own `expect_ms`, or null
 */
export function limitTip(ms: number, expected: number | null): string {
    if (expected === null) return `No expected time was given. Past ${fmtAge(ms)}, it moves to the background.`;
    if (expected > ms) return `The model expected about ${fmtAge(expected)}. It moves to the background after ${fmtAge(ms)}, the longest a call can block the run.`;
    return `The model expected about ${fmtAge(expected)}. Past that, it moves to the background.`;
}

/**
 * The limit on a step that is running now, or null wherever the figure or the time beside it could be wrong:
 * another runtime's session; a tool that offers this run no `expect_ms` (a run its page drives); a gate or a nested ask
 * (the step's clock is restamped by them); approvals answered outside the panel (nothing restamps the step when one is
 * given); and a python cell that may be queued behind a background one, whose clock starts when it does.
 * @param s the step's session
 * @param st the step, pending and not waiting on anyone
 * @param tasks the session's background tasks: whether it has any sign of one, and the run's feed rows once read
 */
export function stepLimit(s: Session | undefined, st: AgentStep, tasks: { sign: boolean; run: TaskRow[] | null }): StepLimit | null {
    if (!s || !st.pending || st.awaitingApproval || st.asks?.length || s.agentConfig?.approvalRouting === "external") return null;
    const clock = services().detachClock?.(s.hash);
    if (!clock) return null;
    const offered = s.agentConfig?.tools?.find((t) => t.name === st.tool)?.parameters as { properties?: Record<string, unknown> } | undefined;
    if (!offered?.properties?.expect_ms) return null;
    if (st.tool === "python_exec" && tasks.sign && (!tasks.run || tasks.run.some((r) => r.kind === "python" && (r.status === "running" || (r.end?.ms ?? 0) > (st.ts ?? 0))))) return null;
    const limit = detachLimit(st.tool, st.arguments?.expect_ms, clock.capMin);
    return limit ? { ms: limit.ms, tip: limitTip(limit.ms, limit.expected) } : null;
}
