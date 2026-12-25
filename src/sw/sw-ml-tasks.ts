// sw-ml-tasks.ts — `ml.tasks.wait / cancel / tail`: one call from code on the run's detached tasks, the same for a Python cell (sw-ml-wire.ts) and an isolated exec (iso-channel.ts).

// docs/spec/ASYNC_CALLS.md "(b)", item 2. The rules (refused waits, claims, whose end ends a wait) are the task table's
// (sw-tasks.ts); this file checks what the code passed, and gives a stored whole its pointer. The run and the cell are
// the worker's own facts about the caller, never an argument.

import { awaitTask, cancelTask, nameTaskResult, tailTask } from "./sw-tasks";
import { TaskCallError, type CodeCell } from "./task-waits";
import { forPage } from "./sw-scrub";
import { toolToken } from "../util";
import type { TokenStore } from "../pointers/token-pipe";

/** The calls, by name: the whole list a wire may ask for. */
export const TASKS_CALLS = ["wait", "cancel", "tail"] as const;
/** The name of one `ml.tasks` call a wire serves: wait, cancel or tail. */
export type TasksCall = typeof TASKS_CALLS[number];

/** Who calls: all of it the worker's own. */
export interface TasksCallCtx {
    cell: CodeCell;
    /** The step that started the code, which a minted pointer is filed under. */
    step: { step: number; seq: number };
    /** The run's pointers now. */
    tokens: TokenStore;
}

/** The one option each call takes. */
const OPTION: Record<TasksCall, string | null> = { wait: "timeoutMs", tail: "lines", cancel: null };

/**
 * The call's option, checked: a plain object holding at most the option the call takes, a finite number above zero.
 * @param call the call
 * @param o what the code passed second
 */
function optionOf(call: TasksCall, o: unknown): number | undefined {
    if (o === undefined || o === null) return undefined;
    const name = OPTION[call];
    if (typeof o !== "object" || Array.isArray(o)) throw new TaskCallError("BadRequest", `ml.tasks.${call} takes a task id${name ? ` and { ${name} }` : ""}.`);
    for (const k of Object.keys(o)) if (k !== name) throw new TaskCallError("BadRequest", `ml.tasks.${call} takes ${name ? `only { ${name} } after the id` : "only a task id"}.`);
    const v = name && Object.hasOwn(o, name) ? (o as Record<string, unknown>)[name] : undefined;
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) throw new TaskCallError("BadRequest", `ml.tasks.${call}: ${name} is a number above 0.`);
    return v;
}

/**
 * One `ml.tasks` call from code.
 * @param ctx the caller, as the worker knows it
 * @param call which one
 * @param args what the code passed: the id, and the call's option
 * @returns plain data
 * @throws TaskCallError with the call's code, and the task still running for `StillRunning`
 */
export async function tasksCall(ctx: TasksCallCtx, call: TasksCall, args: readonly unknown[]): Promise<Record<string, unknown>> {
    if (args.length > 2) throw new TaskCallError("BadRequest", `ml.tasks.${call} takes a task id${OPTION[call] ? ` and { ${OPTION[call]} }` : ""}.`);
    const [id, o] = args, opt = optionOf(call, o);
    if (call === "cancel") return { ...await cancelTask(ctx.cell, id) };
    if (call === "tail") return { ...await tailTask(ctx.cell, id, opt) };
    const r = await awaitTask(ctx.cell, id, opt);
    let pointer = r.result;
    if (!pointer && r.value) {
        // Minted once and kept on the row, so the script's `value`, the cell's collected line and `ml.current.tasks` name the
        // same pointer. Its own seed, so it never collides with the loop's per-step ids.
        const token = toolToken(`${ctx.cell.runId}:task:${crypto.randomUUID()}`, ctx.step.seq);
        pointer = nameTaskResult(ctx.cell.runId, r.id, `@tool:${token}`);
        if (pointer === `@tool:${token}`) ctx.tokens.note({ id: token, tool: "ml.tasks", kind: r.kind === "json" ? "json" : "text", out: r.text, value: r.value, in: r.id, t: Date.now(), step: ctx.step.step, seq: ctx.step.seq });
    }
    return { id: r.id, status: r.status, text: r.text, ...(pointer ? { value: pointer } : {}) };
}

/**
 * `ml.tasks.tail` for the worker's read-only survey, the one call of `ml.tasks` a survey has: bound to its run, its error
 * scrubbed and carrying the call's code. The caller fakes the answer, as it does every other member's.
 * @param ctx the survey's step, as the worker knows it; its cell claims nothing, since a tail does not
 * @returns the member
 */
export function surveyTail(ctx: TasksCallCtx): (...a: unknown[]) => Promise<Record<string, unknown>> {
    return async (...a) => {
        try { return await tasksCall(ctx, "tail", a); }
        catch (e) {
            const error = (await forPage({ error: (e as Error)?.message || String(e) })).error;
            throw Object.assign(new Error(error), e instanceof TaskCallError ? { code: e.code } : {});
        }
    };
}
