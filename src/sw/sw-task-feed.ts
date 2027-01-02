// sw-task-feed.ts — the person's background-task list from the worker's side: every run's task table as `TaskRow`s (TASK_LIST), one task's output (TASK_TAIL) and the person's Stop (TASK_CANCEL), all for extension pages only.

import type { SessionServer } from "../session/session-server";
import type { TaskFeed, TaskRow, TaskTailAnswer, TaskStopAnswer } from "../contract/contract-debug";
import { hydrateTasks, stopTaskByPerson, summaryText, taskOutputOf, setTaskTitleReader, taskRowsOf, taskRunIds, type StoredTask, type TaskStopCost } from "./sw-tasks";
import { bgRuns } from "./sw-runs";
import { runCovered } from "./run-covered";
import { forRowText } from "./sw-scrub";

let server: SessionServer | undefined;   // state: plumbing — the session server whose index names each run's session, bound once at worker start
let localRuntimeId: () => string = () => "local";   // state: plumbing — this browser's runtime id, bound with the server
let isLocal: (id: unknown) => boolean = (id) => id === "local";   // state: plumbing — whether a runtime id names this browser, bound with the server

/** The task list's kind for a task's tool; a tool the list has no kind for passes through as it is (the UI draws "unknown tool"). */
const KIND: Record<string, TaskRow["kind"]> = { "ml.sh": "sh", python_exec: "python", exec: "exec", fetch_url: "fetch", fetch: "fetch" };

/**
 * A session's title as the task list sends it: the session row's egress scrub (`forRowText`, ruling 61), then the task
 * summary's own (`summaryText`: the server's key, the cut). The live index title and the stored row's title both pass here.
 * @param title the title, or null
 * @returns the title a client may read, or null when it is withheld or empty
 */
async function titleForFeed(title: string | null | undefined): Promise<string | null> {
    if (!title) return null;
    const row = forRowText(title);
    return row === undefined ? null : (await summaryText(row)) || null;
}

/** What Stop does to a task of each tool when its row does not say. */
const STOP_COST: Record<string, TaskStopCost> = { "ml.sh": "kills-process", python_exec: "may-reset-python", exec: "stops-waiting", fetch: "aborts-request" };

/**
 * What the feed says of what a task's tool and row: the kind and Stop's cost.
 * @param row the stored row
 */
export function stopCostOf(row: Pick<StoredTask, "tool" | "stopCost">): TaskStopCost {
    return row.stopCost ?? STOP_COST[row.tool] ?? "stops-waiting";
}

/**
 * Whether privacy mode covers the run (`runCovered`: its tab, or any page it is recorded at, its session row's included):
 * such a run's rows carry no summary and no title.
 * @param hash the run
 * @param page the session row's page, when the index has one
 */
async function covered(hash: string, page: { url?: string; tabId?: number } | undefined): Promise<boolean> {
    return runCovered(hash, bgRuns.get(hash)?.tabId ?? page?.tabId, [page?.url]);
}

/**
 * One stored row as the task list draws it. Never its text, result, tail, value or image: the list says what runs, not
 * what it said.
 * @param row the stored row
 * @param owner the session it belongs to
 * @param hidden privacy mode covers the run: no summary
 */
export function taskRowOf(row: StoredTask, owner: TaskRow["owner"], hidden: boolean): TaskRow {
    return {
        id: row.id,
        kind: KIND[row.tool] ?? (row.tool as TaskRow["kind"]),
        lifetime: "overran",
        summary: hidden ? "" : (row.summary ?? ""),
        status: row.status,
        startedMs: row.startedMs,
        ...(row.status === "running" && row.queuedBehind !== undefined ? { queuedBehind: row.queuedBehind } : {}),
        owner,
        ...(row.status !== "running" && typeof row.endedMs === "number" ? { end: { ms: row.endedMs, code: row.code ?? null } } : {}),
        waiting: row.status !== "running" && !row.delivered,
        stopCost: stopCostOf(row),
    };
}

/**
 * Every task this browser's worker holds, sorted by session then newest start first (CHAT_PAGE.md, "Background tasks").
 * @returns the feed and the worker's clock
 */
export async function taskFeed(): Promise<TaskFeed> {
    const runtime = localRuntimeId();
    const index = new Map((server?.index.list() ?? []).map((r) => [r.id.hash, r] as const));
    const rows: TaskRow[] = [];
    for (const hash of await taskRunIds()) {
        const entry = index.get(hash);
        const stored = taskRowsOf(hash);
        const hidden = await covered(hash, entry?.page);
        const kept = stored.find((r) => r.title)?.title ?? null;
        const title = hidden ? null : await titleForFeed(entry?.title ?? kept);
        for (const row of stored) {
            const owner = { session: `${entry?.id.runtime ?? runtime}:${hash}`, run: hash, step: row.step ?? null, gone: !entry, title };
            rows.push(taskRowOf(row, owner, hidden));
        }
    }
    rows.sort((a, b) => (a.owner.session < b.owner.session ? -1 : a.owner.session > b.owner.session ? 1 : b.startedMs - a.startedMs));
    return { rows, at: Date.now() };
}

/** The answer to a Stop that names no task this browser's worker holds. */
export const UNKNOWN_TASK = "UnknownTask";

/**
 * The person's Stop on one row (TASK_CANCEL). The session key is split on its LAST ':'; a runtime that is not this
 * browser's, a run that is not the session's, or an id the run does not hold stops nothing.
 *
 * `ifQueued` counts only when it is `true`. Absent (an older client) or anything else, the Stop is unconditional; an older
 * worker ignores it and never answers `owed`, so either side may be the newer one.
 * @param payload `{ session, run, id, ifQueued? }` as the list sent it
 * @returns whether the stop is confirmed, whether the confirm is still owed (`stopTaskByPerson`), or why nothing was stopped
 */
export async function personCancel(payload: unknown): Promise<TaskStopAnswer & { error?: string }> {
    const p = (payload ?? {}) as { session?: unknown; run?: unknown; id?: unknown; ifQueued?: unknown };
    if (typeof p.session !== "string" || typeof p.run !== "string" || typeof p.id !== "string") return { confirmed: false, error: "session, run and id must be strings" };
    const at = p.session.lastIndexOf(":");
    const runtime = p.session.slice(0, at), hash = p.session.slice(at + 1);
    if (at < 1 || !isLocal(runtime) || hash !== p.run) return { confirmed: false, error: UNKNOWN_TASK };
    const r = await stopTaskByPerson(hash, p.id, { ifQueued: p.ifQueued === true });
    return r ?? { confirmed: false, error: UNKNOWN_TASK };
}

/**
 * One task's output for the person's detail (TASK_TAIL), READ-ONLY (`taskOutputOf`). The triple must belong together,
 * split as Stop splits it: a session of another runtime, a run that is not the session's or an id the run does not hold
 * answers as UnknownTask, so another session's task is not readable by naming its id. A run privacy mode covers has no
 * output sent: its status stands, its text is withheld, as its summary is. Asked before the read and again after it, since
 * the switch can cover the run while the output is on its way.
 * @param payload `{ session, run, id, rev? }` as the list sent it
 * @returns the answer, or why there is none
 */
export async function personTail(payload: unknown): Promise<TaskTailAnswer | { error: string }> {
    const p = (payload ?? {}) as { session?: unknown; run?: unknown; id?: unknown; rev?: unknown };
    if (typeof p.session !== "string" || typeof p.run !== "string" || typeof p.id !== "string") return { error: "session, run and id must be strings" };
    const at = p.session.lastIndexOf(":");
    const runtime = p.session.slice(0, at), hash = p.session.slice(at + 1);
    if (at < 1 || !isLocal(runtime) || hash !== p.run) return { error: UNKNOWN_TASK };
    await hydrateTasks(hash);
    const row = taskRowsOf(hash).find((r) => r.id === p.id);
    if (!row) return { error: UNKNOWN_TASK };
    const hidden = () => covered(hash, server?.index.list().find((r) => r.id.hash === hash)?.page);
    if (await hidden()) return { status: row.status, text: null };
    const answer = await taskOutputOf(hash, p.id, p.rev);
    if (!answer) return { error: UNKNOWN_TASK };
    return await hidden() ? { status: answer.status, text: null } : answer;
}

/**
 * Wire the feed to the session server: the index names each run's session, and a task's title is read from it as the
 * task detaches. Called once, by the module that owns the server.
 * @param s the session server
 * @param runtimeId this browser's runtime id (local-runtime.ts `localRuntimeId`)
 * @param local whether an id names this browser, by either name (local-runtime.ts `isLocalRuntime`)
 */
export function bindTaskFeed(s: SessionServer, runtimeId: () => string, local: (id: unknown) => boolean): void {
    server = s;
    localRuntimeId = runtimeId;
    isLocal = local;
    setTaskTitleReader((hash) => s.index.list().find((r) => r.id.hash === hash)?.title);
}
