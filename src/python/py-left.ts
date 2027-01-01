// py-left.ts — what the model reads of the work an approved Python cell left running (docs/spec/ASYNC_CALLS.md "(b)", item 3).

// Pure: the worker's task (sw-py-left.ts) supplies the facts, the rows read the sentences here.

import { PY_LEFT_MAX } from "./cell-left";

/** After a cell's value or error, when what it left runs on as a task. */
export const pyLeftText = (id: string): string => `Still running: work this cell started is task ${id}. It runs on after your answer. \`task\` can await or cancel it.`;

/** After a cell's value or error, when the run already keeps as many cells as it may. */
export const PY_LEFT_MANY = `Its unfinished asyncio tasks were cancelled: this run already keeps ${PY_LEFT_MAX} cells running in the background.`;

/** After the result of a cell that was still running when the service worker restarted. */
export const PY_LEFT_RESTARTED = "Its unfinished asyncio tasks were cancelled: the extension restarted while the cell ran.";

/**
 * The end of what a cell left. The count is Python's own: it informs, and decides nothing.
 * @param waiting how many of its Tasks wait for something only a later cell can give
 */
export function pyLeftDoneText(waiting: number): string {
    const still = waiting === 1 ? " 1 of its asyncio tasks still waits for something only a later cell can give."
        : waiting > 1 ? ` ${waiting} of its asyncio tasks still wait for something only a later cell can give.` : "";
    return `Nothing this cell left is running any more.${still}`;
}

/** Its end when one of its tasks raised and nothing awaited it; `error` is `<type>: <message>`. */
export const pyLeftErrorText = (error: string): string => `A task this cell left running raised: ${error.replace(/\.$/, "")}.`;

/** A cancel, the model's or the person's. What reads it puts "task <id>:" or "task <id> cancelled:" before it. */
export const PY_LEFT_CANCELLED = "the cell and its unfinished asyncio tasks have stopped. Calls it had already made are not undone.";

/** A cancel that had to end the run's Python. */
export const PY_LEFT_KILLED = "stopped by restarting this run's Python: its variables are gone, and so is anything else it had running.";

/** Ended because the run's Python went for another reason. */
export const PY_LEFT_LOST = "What this cell left running was ended: this run's Python had to be restarted, and its variables are gone.";

/** Ended at the person's cap. */
export const pyLeftCapText = (capMs: number): string => `stopped: it reached the limit of ${Math.round(capMs / 60_000)} min`;

/** `task tail` before the cell has printed anything more. */
export const PY_LEFT_QUIET = "It has printed nothing since its script returned.";
