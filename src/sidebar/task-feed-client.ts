// task-feed-client.ts — the extension pages' side of the person's background-task list: the worker's feed (TASK_LIST) and the person's Stop (TASK_CANCEL), as the `tasks`/`cancelTask` services members.

import type { TaskFeed } from "../contract/contract-debug";

/** The runtime the extension pages' task list answers for: this browser, by the name every page knows it by ("local" stays
 *  an alias for whatever this browser's id is, sw-sessions.ts `isLocalRuntime`). */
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
 * @returns whether the worker confirmed the stop
 */
export function cancelTask(session: string, run: string, id: string): Promise<{ confirmed: boolean }> {
    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage({ type: "TASK_CANCEL", payload: { session, run, id } }, (resp: { data?: { confirmed?: unknown } } | undefined) => {
                if (chrome.runtime.lastError) { resolve({ confirmed: false }); return; }
                resolve({ confirmed: resp?.data?.confirmed === true });
            });
        } catch { resolve({ confirmed: false }); }
    });
}
