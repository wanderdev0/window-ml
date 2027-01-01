// sw-py-left.ts — the task an approved Python cell becomes when it returned with work still running (docs/spec/ASYNC_CALLS.md "(b)", item 3).

// The offscreen document keeps the cell's row (left-rows.ts) and sw-python.ts its handle; this makes the run's task of it,
// with the cell's own code, step and wire, so a later ask or approval of it names this cell and never a later one.

import { detachTask, firstLine, type TaskExecutor, type TaskOutcome } from "./sw-tasks";
import { moveStepAsks } from "./sw-asks";
import { markWireTask } from "./ml-wire-serve";
import { onAskOf } from "./sw-on-ask";
import { recordRunLog } from "./sw-run-log";
import { cutSnapshot } from "./sw-scrub";
import { PERSON_TAIL_CHARS } from "./task-person-read";
import { keptNotice, NAMES_LOST, tailOf } from "./sw-python-task";
import type { PyKeptCell } from "./sw-python";
import type { PyLeft } from "../python/left-rows";
import { ceilingNote } from "../agent/output-clip";
import { pyLeftCapText, pyLeftDoneText, pyLeftErrorText, PY_LEFT_CANCELLED, PY_LEFT_KILLED, PY_LEFT_LOST, PY_LEFT_QUIET } from "../python/py-left";
import { OUTPUT_CAP } from "../contract/contract-pointers";
import { clipOut } from "../dom/dom";

/** The cell that returned. */
export interface PyLeftCell {
    runId: string;
    code: string;
    /** The step's OFFSET seq. */
    seq?: number;
    /** When the cell was sent. */
    startedMs: number;
    /** The cap its PY_RUN carried, in ms: the offscreen document ends it there. */
    capMs: number;
    /** The call's `on_ask`, as the model gave it. */
    onAsk?: unknown;
    /** The task it had detached as before it returned. */
    was?: string;
    /** The views it made since its return, read at its end. */
    views?: () => Promise<NonNullable<TaskOutcome["views"]>>;
}

const ENDED = "It has just ended; its result arrives on its own.";

/**
 * Make what a cell left running a task of its run. It runs on the runtime, so neither a page change nor the turn's end ends
 * it; a cancel, the cap and the session's end do. Synchronous: no wait stands between the caller's stop check and the task.
 * @param left the cell's handle
 * @param c the cell
 * @returns the task's id
 */
export function detachPyLeft(left: PyKeptCell, c: PyLeftCell): string {
    let asked = false;
    const exec: TaskExecutor = {
        pageBound: false,
        turnBound: false,
        cancel: async () => {
            if (!asked) recordRunLog(c.runId, { level: "warn", subsystem: "python", kind: "cancelled", reason: "asked", ms: Date.now() - c.startedMs, detail: { id, left: true } });
            asked = true;
            await left.cancel();
            return (await left.ended).how === "killed" ? { confirmed: true, text: PY_LEFT_KILLED, names: NAMES_LOST } : { confirmed: true, text: PY_LEFT_CANCELLED };
        },
        tail: tailOf(async () => (await left.output())?.text ?? null, () => ENDED, "left", PY_LEFT_QUIET),
        kept: async () => {
            const k = await left.output();
            return k ? { rev: String(k.total), parts: [{ ...k, label: "stdout", cap: PERSON_TAIL_CHARS }] } : keptNotice(ENDED);
        },
        tailAbsent: PY_LEFT_QUIET,
        settled: left.ended.then(async (end) => {
            const views = end.how === "done" ? await c.views?.().catch(() => []) : undefined;
            return { ...await outcome(end, asked, c.capMs), ...(views?.length ? { views } : {}) };
        }),
    };
    const id: string = detachTask(c.runId, { tool: "python_exec", startedMs: c.startedMs, leaseMs: Date.now() - c.startedMs, expectMs: null, onAsk: onAskOf(c.onAsk), what: firstLine(c.code), cell: c.code, ...(c.seq !== undefined ? { step: c.seq } : {}), stopCost: "may-reset-python", exec });
    markWireTask(left.handle, id, c.was);
    // What an attached cell is waiting on the person for goes on waiting as the task's, before the step's DONE.
    if (c.was === undefined && c.seq !== undefined) moveStepAsks(c.runId, c.seq, id);
    recordRunLog(c.runId, { subsystem: "python", kind: "detached", reason: "left-running", ms: Date.now() - c.startedMs, detail: { ...(c.seq !== undefined ? { seq: c.seq } : {}), id, ...(c.was !== undefined ? { was: c.was } : {}) } });
    return id;
}

/** How a cell's work ended, as its task's outcome: the sentence, then what it printed since its return. */
async function outcome(end: PyLeft, asked: boolean, capMs: number): Promise<TaskOutcome> {
    // With nobody here asking, a cancel is the document's own: the cap.
    const cap = asked ? "" : `${pyLeftCapText(capMs)}.`;
    const head = end.how === "lost" ? PY_LEFT_LOST
        : end.how === "killed" ? `${PY_LEFT_KILLED}${cap && ` It had reached the limit of ${Math.round(capMs / 60_000)} min.`}`
            : end.how === "cancelled" ? cap || PY_LEFT_CANCELLED
                : end.error ? pyLeftErrorText(end.error) : pyLeftDoneText(end.waiting);
    const status = end.how === "lost" || (end.how === "done" && end.error) ? "failed" : end.how === "done" ? "done" : "cancelled";
    if (!end.text && !end.dropped) return { status, text: head, result: null };
    const over = end.dropped ? `\n${ceilingNote(end.dropped)}` : "";
    const cut = (await cutSnapshot()) ?? undefined;
    return { status, text: `${head}\n\nstdout:\n${clipOut(end.text, OUTPUT_CAP.python_exec.default, cut)}${over}`, result: null, whole: `${head}\n\nstdout:\n${end.text}${over}` };
}
