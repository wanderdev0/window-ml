// js-left.ts — what the model reads of the work a no-tab JavaScript cell left running (docs/spec/JS_SANDBOX.md, "What a cell leaves running").

// Pure: the worker's task (sw-js-left.ts) supplies the facts, the rows read the sentences here.

/** After a script's value or error, when what it left runs on as a task. */
export const jsLeftText = (id: string): string => `Still running: work this cell started is task ${id}. It runs on after your answer. \`task\` can await or cancel it.`;

/**
 * The end of what a cell left: how many calls answered after its script settled, and of those that answered an error, how
 * many and the first by member and code, never its message.
 * @param end the counts, as the sandbox's worker kept them
 */
export function jsLeftDoneText(end: { answered: number; failed: number; first?: { member: string; code: string } }): string {
    const failed = end.failed ? ` ${end.failed} of them failed, the first: ${end.first?.member ?? "a call"}: ${end.first?.code ?? "Failed"}.` : "";
    return `Everything this cell left running has ended. Calls answered after it returned: ${end.answered}.${failed}`;
}

/** Ended at a bound of its own; `why` is that bound's sentence (`JS_BOUND_TEXT`). */
export const jsLeftBoundText = (why: string): string => `What this cell left running was ended. ${why}`;

/** Ended because the sandbox it shared with the run's other cells went. */
export const JS_LEFT_LOST = "What this cell left running was ended: the run's JavaScript sandbox had to be restarted.";

/** A cancel, the model's or the person's. What reads it puts "task <id>:" or "task <id> cancelled:" before it. */
export const JS_LEFT_CANCEL_TEXT = "the cell and everything it left running have stopped. Calls it had already made are not undone.";

/** Ended at the person's cap. */
export const jsLeftCapText = (capMs: number): string => `stopped: it reached the limit of ${Math.round(capMs / 60_000)} min`;

/** `task tail` before the cell has printed anything more. */
export const JS_LEFT_QUIET = "It has printed nothing since its script returned.";
