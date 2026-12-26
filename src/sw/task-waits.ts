// task-waits.ts — a wait on a detached task made from CODE (`ml.tasks.wait`): which waits could never end, and what a cell that read a result says about it.

// docs/spec/ASYNC_CALLS.md "(b)", item 2. Pure: the task table (sw-tasks.ts) owns the rows and passes in what it holds.
// The nodes of the graph are the run's cells and tasks. A cell that is still attached has no task id, so its waits are
// kept by the cell itself and are found under its task id from the moment it detaches ({@link CodeCell.task}).

/** One running cell or script as a waiter: opened by the worker when it starts the code, never named by the code. */
export interface CodeCell {
    /** The run the worker opened it for. */
    readonly runId: string;
    /** What a claim is filed under while the cell is attached; after the detach its task id is used. */
    readonly key: string;
    /** Its task id, once it has detached. */
    task?: string;
    /** Aborted when the cell ends or is cancelled: what ends its waits. */
    readonly signal: AbortSignal;
}

/** One open wait: `cell` waits for the task `awaited`. */
export interface CodeWait { readonly cell: CodeCell; readonly awaited: string }

/** A refused or run-out `ml.tasks` call, which each wire turns into the error its code reads. */
export class TaskCallError extends Error {
    /** `task`: the task still running, for `StillRunning`. */
    constructor(readonly code: "UnknownTask" | "StillRunning" | "BadRequest" | "Aborted", message: string, readonly task?: string) { super(message); }
}

/** The refusal of a cell that waits for its own task. */
export const AWAITS_ITSELF = "a cell cannot wait for itself.";

/** The refusal of a cell that cancels its own task. */
export const CANCELS_ITSELF = "a cell cannot cancel itself. Return instead.";

/**
 * The refusal of a wait on a task that is itself waiting, directly or through others, for the caller.
 * @param id the awaited task
 */
export const awaitsCaller = (id: string): string => `task ${id} is waiting for this cell, so neither would end. Return, or cancel it.`;

/**
 * The refusal of a wait on the cell queued behind the caller.
 * @param id the awaited task
 */
export const queuedBehindCaller = (id: string): string => `task ${id} is queued behind this cell and starts when this cell ends. Return, and read it in a later cell.`;

/**
 * Why a wait could never end, or null when it can: the awaited task already reaches the caller, over the open waits and
 * the queue. Call it only for an id the run holds, so an unknown id never reads one of these sentences.
 * @param cell the caller
 * @param awaited the task it wants to await
 * @param waits the run's open waits from code
 * @param queuedBehind the task a queued one waits for, or undefined for one that has started
 * @returns the refusal, or null
 */
export function waitRefusal(cell: CodeCell, awaited: string, waits: Iterable<CodeWait>, queuedBehind: (id: string) => string | undefined): string | null {
    // Only a task can be awaited or queued behind, so nothing reaches a cell that has not detached.
    if (cell.task === undefined) return null;
    if (awaited === cell.task) return AWAITS_ITSELF;
    if (queuedBehind(awaited) === cell.task) return queuedBehindCaller(awaited);
    const next = new Map<string, string[]>();
    for (const w of waits) {
        if (w.cell.task === undefined) continue;
        const to = next.get(w.cell.task);
        if (to) to.push(w.awaited); else next.set(w.cell.task, [w.awaited]);
    }
    const seen = new Set<string>([awaited]);
    for (const id of seen) {   // a Set's iteration also visits what is added during it
        if (id === cell.task) return awaitsCaller(awaited);
        for (const to of next.get(id) ?? []) seen.add(to);
        const behind = queuedBehind(id);
        if (behind !== undefined) seen.add(behind);
    }
    return null;
}

/**
 * What a claim of this cell is filed under: its task id once it has one, so a stored claim still names the cell after a
 * worker restart.
 * @param cell the cell
 */
export const claimKey = (cell: Pick<CodeCell, "key" | "task">): string => cell.task ?? cell.key;

/**
 * The lines that end a cell's result for the tasks whose results it read, in the order given (the table's). There is no
 * cap: the result does not go to the inbox, so a line left out would hide it.
 * @param rows the collected tasks: id, status, and the pointer to the result when there is one
 * @returns the lines, "" for none
 */
export function collectedLines(rows: readonly { id: string; status: string; result: string | null }[]): string {
    return rows.map((r) => `collected task ${r.id}: ${r.status}${r.result ? `, ${r.result}` : ""}`).join("\n");
}
