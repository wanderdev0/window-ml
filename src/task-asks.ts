// task-asks.ts — a detached task's asks as every reader holds and draws them: the sidebar, the chat page and both exports.

import type { AskState, StepAsk } from "./contract";

/** A task ask as a reader holds it: `task` is always set. */
export type HeldTaskAsk = StepAsk & { task: NonNullable<StepAsk["task"]> };

/** What a reader draws for a task ask: `waiting` offers the buttons; `lost` is a waiting ask no answer can reach (past
 *  its `expiresAt`, or its run not live) and offers none; `settled` has its own line; `ended` is an ask ended for a
 *  reason this reader does not know, drawn as ended with no invented wording. */
export type TaskAskLook = "waiting" | "lost" | "settled" | "ended";

/** The `taskEnd` values this reader has words for (`StepAsk.taskEnd`); another value reads as `ended`. */
export const KNOWN_TASK_ENDS: ReadonlySet<string> = new Set<NonNullable<StepAsk["taskEnd"]>>(["finished", "cancelled", "run-ended", "page-left", "restart", "ask-lost"]);

const ASK_STATES: ReadonlySet<string> = new Set<AskState>(["pending", "allowed", "denied", "cancelled", "timeout", "unattended", "ended", "limit"]);

/**
 * Fold one `agent-task-ask` event's ask into what a reader holds: one entry per ask id, the latest in stream order, a
 * settled one never reverting to waiting (docs/spec/ASYNC_CALLS.md, "Where a task ask is stored"). An entry keeps the
 * place of its id's first arrival. A record that is not a task ask (no string id, no `task` with a string id and a
 * whole non-negative `step`, a state outside `AskState`) is not held. The held copy is the reader's own.
 * @param held the reader's asks by id, changed in place
 * @param ask the event's `ask`, untrusted in shape
 * @returns true when what is held changed
 */
export function foldTaskAsk(held: Map<string, HeldTaskAsk>, ask: unknown): boolean {
    if (!isTaskAsk(ask)) return false;
    const prev = held.get(ask.id);
    if (prev && prev.state !== "pending" && ask.state === "pending") return false;
    held.set(ask.id, structuredClone(ask));
    return true;
}

/**
 * The asks whose task was detached from step `step` (the cumulative step number), in arrival order: the mark at that
 * step, derived when read and never written on the step.
 * @param held the reader's asks by id
 * @param step the cumulative step number
 * @returns the asks marked at that step
 */
export function taskAsksAt(held: ReadonlyMap<string, HeldTaskAsk>, step: number): HeldTaskAsk[] {
    return [...held.values()].filter((a) => a.task.step === step);
}

/**
 * What a reader draws for a task ask. A waiting ask is `lost` once its stored `expiresAt` has passed or its run is not
 * live: the worker's sweep closes only asks whose task row it can read, so a reader without it (the archive, a restored
 * backup, an export opened later) must not offer Approve on a question nothing waits for. Reads, never writes: no
 * `taskEnd` is invented in the stored data.
 * @param ask the held ask
 * @param at whether its run is live in this reader, and the time to judge `expiresAt` by (epoch ms)
 * @returns what to draw
 */
export function taskAskLook(ask: HeldTaskAsk, at: { live: boolean; now: number }): TaskAskLook {
    if (ask.state === "pending") {
        if (!at.live) return "lost";
        if (ask.expiresAt === undefined) return "waiting";
        return typeof ask.expiresAt === "number" && Number.isFinite(ask.expiresAt) && at.now < ask.expiresAt ? "waiting" : "lost";
    }
    if (ask.state === "ended") return typeof ask.taskEnd === "string" && KNOWN_TASK_ENDS.has(ask.taskEnd) ? "settled" : "ended";
    return "settled";
}

/** Whether an event's `ask` is a task ask a reader may hold. */
function isTaskAsk(a: unknown): a is HeldTaskAsk {
    if (!a || typeof a !== "object") return false;
    const r = a as Record<string, unknown>;
    if (typeof r.id !== "string" || !r.id || typeof r.state !== "string" || !ASK_STATES.has(r.state)) return false;
    const t = r.task as Record<string, unknown> | null | undefined;
    return !!t && typeof t === "object" && typeof t.id === "string" && !!t.id && Number.isSafeInteger(t.step) && (t.step as number) >= 0;
}
