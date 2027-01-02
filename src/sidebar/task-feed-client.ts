// task-feed-client.ts — the extension pages' side of the person's background-task list: the worker's feed (TASK_LIST), one task's output (TASK_TAIL) and the person's Stop (TASK_CANCEL), as the `tasks`/`taskTail`/`cancelTask` services members.

import type { TaskFeed, TaskStopAnswer, TaskTailAnswer } from "../contract/contract-debug";
import { saysMade } from "./made";

/** The runtime the extension pages' task list answers for: this browser, by the name every page knows it by ("local" stays
 *  an alias for whatever this browser's id is, local-runtime.ts `isLocalRuntime`). */
export const THIS_BROWSER_RUNTIME = "local";

/**
 * Every task this browser's worker holds. An answer that is not a feed reads as an empty one at the time asked.
 * @returns the feed
 */
export function listTasks(): Promise<TaskFeed> {
    return new Promise((resolve) => {
        const empty = (): void => resolve({ rows: [], at: Date.now() });
        try {
            chrome.runtime.sendMessage({ type: "TASK_LIST" }, (resp: { data?: TaskFeed } | undefined) => {
                if (chrome.runtime.lastError) { empty(); return; }
                const d = resp?.data;
                if (d && Array.isArray(d.rows) && typeof d.at === "number") resolve(d); else empty();
            });
        } catch { empty(); }
    });
}

/**
 * The person's Stop on one task: only a click calls this (task-list.tsx).
 * @param session the row's session key
 * @param run the row's run
 * @param id the task
 * @param o `ifQueued`: sent only when the confirm was skipped because the row showed the task queued. An older worker
 *   ignores it and stops the task as it stands
 * @returns whether the worker confirmed the stop, and `owed` when it stopped nothing because the task had started
 */
export function cancelTask(session: string, run: string, id: string, o?: { ifQueued?: boolean }): Promise<TaskStopAnswer> {
    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage({ type: "TASK_CANCEL", payload: { session, run, id, ...(o?.ifQueued ? { ifQueued: true } : {}) }, ...saysMade() }, (resp: { data?: { confirmed?: unknown; owed?: unknown } } | undefined) => {
                if (chrome.runtime.lastError) { resolve({ confirmed: false }); return; }
                resolve({ confirmed: resp?.data?.confirmed === true, ...(resp?.data?.owed === "may-reset-python" ? { owed: "may-reset-python" as const } : {}) });
            });
        } catch { resolve({ confirmed: false }); }
    });
}

/**
 * One task's output for its detail: a running task's tail or an ended task's stored result, read-only. Rejects when the
 * worker did not answer or refused, so the detail can say so.
 * @param session the row's session key
 * @param run the row's run
 * @param id the task
 * @param rev the revision of the output the asker holds, if any
 * @returns the status and output, or `same` when `rev` is still what there is
 */
export function taskTail(session: string, run: string, id: string, rev?: string): Promise<TaskTailAnswer> {
    return new Promise((resolve, reject) => {
        try {
            chrome.runtime.sendMessage({ type: "TASK_TAIL", payload: { session, run, id, ...(rev !== undefined ? { rev } : {}) } }, (resp: { data?: TaskTailAnswer; error?: string } | undefined) => {
                const d = resp?.data;
                if (chrome.runtime.lastError || !d || typeof d.status !== "string" || !(d.same === true || typeof d.text === "string" || d.text === null)) { reject(new Error(resp?.error || chrome.runtime.lastError?.message || "no answer")); return; }
                resolve(d);
            });
        } catch (e) { reject(e); }
    });
}
