// task-asks.ts — a detached task's asks as every reader holds and draws them: the sidebar, the chat page and both exports.

import type { AskState, StepAsk } from "./contract";

/** A task ask as a reader holds it: `task` is always set. */
export type HeldTaskAsk = StepAsk & { task: NonNullable<StepAsk["task"]> };

/** What a reader draws for a task ask: `waiting` offers the buttons; `lost` is a waiting ask no answer can reach (past
 *  its `expiresAt`, or its run not live) and offers none; `settled` has its own line; `ended` is an ask ended for a
 *  reason this reader does not know, or in a state it does not know, drawn as ended with no invented wording. */
export type TaskAskLook = "waiting" | "lost" | "settled" | "ended";

/** The `taskEnd` values this reader has words for (`StepAsk.taskEnd`); another value reads as `ended`. */
export const KNOWN_TASK_ENDS: ReadonlySet<string> = new Set<NonNullable<StepAsk["taskEnd"]>>(["finished", "cancelled", "run-ended", "page-left", "restart", "ask-lost"]);

const ASK_STATES: ReadonlySet<string> = new Set<AskState>(["pending", "allowed", "denied", "cancelled", "timeout", "unattended", "ended", "limit"]);

/**
 * Fold one `agent-task-ask` event's ask into what a reader holds: one entry per ask id, the latest in stream order, a
 * settled one never reverting to waiting (docs/spec/ASYNC_CALLS.md, "Where a task ask is stored"). An entry keeps the
 * place of its id's first arrival. A record that is not a task ask (no string id, no `task` with a string id and a
 * whole non-negative `step`, no state, or a state named like an `Object.prototype` member) is not held. A state outside
 * `AskState` is held: a newer runtime may add one, and it reads `ended` ({@link taskAskLook}). The held copy is the
 * reader's own.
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
 * `taskEnd` is invented in the stored data. A state this reader does not know reads `ended`, never with buttons.
 * @param ask the held ask
 * @param at whether its run is live in this reader, and the time to judge `expiresAt` by (epoch ms)
 * @returns what to draw
 */
export function taskAskLook(ask: HeldTaskAsk, at: { live: boolean; now: number }): TaskAskLook {
    if (!ASK_STATES.has(ask.state)) return "ended";
    if (ask.state === "pending") {
        if (!at.live) return "lost";
        if (ask.expiresAt === undefined) return "waiting";
        return typeof ask.expiresAt === "number" && Number.isFinite(ask.expiresAt) && at.now < ask.expiresAt ? "waiting" : "lost";
    }
    if (ask.state === "ended") return typeof ask.taskEnd === "string" && KNOWN_TASK_ENDS.has(ask.taskEnd) ? "settled" : "ended";
    return "settled";
}

/** What a reader says of a waiting task ask that no answer can reach (`lost`). */
export const TASK_ASK_LOST = "This question can no longer be answered.";

/** What a task ask that ended for a reason this reader does not know says (`ended`): nothing more is invented. */
export const TASK_ASK_ENDED = "Ended.";

/** The settled line for each known `taskEnd` (docs/spec/ASYNC_CALLS.md, "The card"). */
const TASK_END_LINE: Record<NonNullable<StepAsk["taskEnd"]>, string> = {
    finished: "The cell ended before you answered: it finished.",
    cancelled: "The cell ended before you answered: it was cancelled.",
    "run-ended": "The cell ended before you answered: it stopped with the run.",
    "page-left": "The cell ended before you answered: it was stopped when the run left the page it was using.",
    restart: "The extension restarted, and this cell's task did not survive it.",
    "ask-lost": "The extension restarted while this waited, and the question was lost. The cell kept running; this call was refused.",
};

/**
 * The policy that answered an ask, when one did: a settled `allowed` or `denied` ask whose `by` is an object with a string
 * `policy` (`StepAsk.by`). Any other `by`, a record written before `by` existed included, names none, and the ask reads
 * as it did without it. The same for an attached ask and a task ask, on the card and in the exports.
 * @param ask the ask, as held or stored
 * @returns the policy's label, or undefined
 */
export function answeredByPolicy(ask: Pick<StepAsk, "state" | "by">): string | undefined {
    if (ask.state !== "allowed" && ask.state !== "denied") return undefined;
    const by = ask.by as unknown;
    if (!by || typeof by !== "object") return undefined;
    const policy = (by as { policy?: unknown }).policy;
    return typeof policy === "string" ? policy : undefined;
}

/**
 * The line a task ask is drawn with, the same on its card and in the Markdown export (docs/spec/ASYNC_CALLS.md, "The
 * card"). A waiting ask has none: its card draws the buttons. A state the spec gives no task-ask line (`unattended`,
 * `cancelled`, `limit`) has none either, and the caller uses its own words for a nested ask. A call refused without a
 * card is the caller's to word: its `note` is the reason the cell received.
 * @param ask the held ask
 * @param look what {@link taskAskLook} decided for it
 * @returns the line, or null
 */
export function taskAskLine(ask: HeldTaskAsk, look: TaskAskLook): string | null {
    if (look === "waiting") return null;
    if (look === "lost") return TASK_ASK_LOST;
    if (look === "ended") return TASK_ASK_ENDED;
    const policy = answeredByPolicy(ask);
    if (policy !== undefined) return `Answered by a policy: the policy "${policy}" ${ask.state === "allowed" ? "allows" : "refuses"} it.`;
    if (ask.state === "allowed") return "Approved.";
    if (ask.state === "denied") return ask.rest ? "You denied this cell's remaining asks. Calls your policies allow were not affected." : "Denied.";
    if (ask.state === "timeout") return "No one answered in time: denied.";
    if (ask.state === "ended") return Object.hasOwn(TASK_END_LINE, ask.taskEnd ?? "") ? TASK_END_LINE[ask.taskEnd!] : TASK_ASK_ENDED;
    return null;
}

/** Whether an event's `ask` is a task ask a reader may hold. */
function isTaskAsk(a: unknown): a is HeldTaskAsk {
    if (!a || typeof a !== "object") return false;
    const r = a as Record<string, unknown>;
    // A state outside AskState is kept (a newer runtime's); one named like a prototype member is not a state at all.
    if (typeof r.id !== "string" || !r.id || typeof r.state !== "string" || !r.state || r.state in Object.prototype) return false;
    const t = r.task as Record<string, unknown> | null | undefined;
    return !!t && typeof t === "object" && typeof t.id === "string" && !!t.id && Number.isSafeInteger(t.step) && (t.step as number) >= 0;
}
