// sw-js-left.ts — the task a no-tab JavaScript cell becomes when its script settled with `ml` calls still open (docs/spec/JS_SANDBOX.md, "What a cell leaves running").

// The sandbox keeps the cell's runtime and sw-js-run.ts its handle; this makes the run's task of it, with the cell's own
// script, step and wire, so a later ask or approval of it names this cell and never a later one.

import { detachTask, firstLine, type TaskExecutor, type TaskOutcome } from "./sw-tasks";
import { moveStepAsks } from "./sw-asks";
import { markWireTask } from "./ml-wire-serve";
import { onAskOf } from "./sw-on-ask";
import { recordRunLog } from "./sw-run-log";
import { cutSnapshot } from "./sw-scrub";
import type { JsKeptCell, JsLeft } from "./sw-js-run";
import { ceilingNote, tailLines } from "../agent/output-clip";
import { jsLeftBoundText, jsLeftCapText, jsLeftDoneText, JS_LEFT_CANCEL_TEXT, JS_LEFT_LOST, JS_LEFT_QUIET } from "../agent/js-left";
import { OUTPUT_CAP } from "../contract";
import { clipOut } from "../dom/dom";

/** The cell a kept runtime belongs to. */
export interface JsLeftCell {
    runId: string;
    /** The script, as its card showed it. */
    code: string;
    /** The step's OFFSET seq. */
    seq?: number;
    /** When the cell was sent: its cap counts from here. */
    startedMs: number;
    /** The person's cap for a detached call, in ms. */
    capMs: number;
    /** The call's `on_ask`, as the model gave it. */
    onAsk?: unknown;
}

/**
 * Make a kept cell a task of its run. It runs on the runtime, so neither a page change nor the turn's end ends it; a cancel,
 * the cap and the session's end do. Synchronous: no wait stands between the caller's stop check and the task.
 * @param left the kept cell
 * @param c the cell it was
 * @returns the task's id
 */
export function detachJsLeft(left: JsKeptCell, c: JsLeftCell): string {
    let why: "asked" | "cap" | undefined, capTimer: ReturnType<typeof setTimeout> | undefined, cancelling: Promise<void> | undefined;
    let settle!: (o: TaskOutcome) => void;
    const settled = new Promise<TaskOutcome>((r) => { settle = r; });
    const cancelOnce = (w: "asked" | "cap"): Promise<void> => {
        if (!cancelling) {
            why = w;
            cancelling = left.cancel();
            recordRunLog(c.runId, { level: "warn", subsystem: "exec", kind: "cancelled", reason: w, ms: Date.now() - c.startedMs, detail: { id, left: true } });
        }
        return cancelling;
    };
    const exec: TaskExecutor = {
        pageBound: false,
        turnBound: false,
        cancel: async () => { await cancelOnce("asked"); return { confirmed: true, text: JS_LEFT_CANCEL_TEXT }; },
        tail: async (n) => {
            const lines = await left.lines();
            return lines?.length ? tailLines(lines.join("\n"), n, OUTPUT_CAP.exec.default, (await cutSnapshot()) ?? undefined).body : JS_LEFT_QUIET;
        },
        tailAbsent: JS_LEFT_QUIET,
        settled,
    };
    const id = detachTask(c.runId, { tool: "exec", startedMs: c.startedMs, leaseMs: Date.now() - c.startedMs, expectMs: null, onAsk: onAskOf(c.onAsk), what: firstLine(c.code) || "exec", cell: c.code, ...(c.seq !== undefined ? { step: c.seq } : {}), stopCost: "kills-process", exec });
    markWireTask(left.handle, id);
    // What the cell is waiting on the person for goes on waiting as the task's, before the step's DONE.
    if (c.seq !== undefined) moveStepAsks(c.runId, c.seq, id);
    capTimer = setTimeout(() => void cancelOnce("cap"), Math.max(0, c.capMs - (Date.now() - c.startedMs)));
    void left.ended.then(async (end) => {
        clearTimeout(capTimer);
        settle(await outcome(end, why, c.capMs));
    });
    recordRunLog(c.runId, { subsystem: "exec", kind: "detached", reason: "left-running", ms: Date.now() - c.startedMs, detail: { ...(c.seq !== undefined ? { seq: c.seq } : {}), id } });
    return id;
}

/** How a kept cell ended, as its task's outcome: the sentence, then what it printed since its script settled. */
async function outcome(end: JsLeft, why: "asked" | "cap" | undefined, capMs: number): Promise<TaskOutcome> {
    const head = end.ok ? jsLeftDoneText(end)
        // With nobody here asking, a cancel is the sandbox's own copy of the cap.
        : end.stop === "cancelled" ? (why === "asked" ? JS_LEFT_CANCEL_TEXT : jsLeftCapText(capMs))
            : end.stop === "lost" ? JS_LEFT_LOST : jsLeftBoundText(end.message);
    const status = end.ok ? "done" : end.stop === "cancelled" ? "cancelled" : "failed";
    const printed = end.logs.map((l) => l.text).join("\n");
    if (!printed && !end.droppedLogChars) return { status, text: head, result: null };
    const over = end.droppedLogChars ? `\n${ceilingNote(end.droppedLogChars)}` : "";
    const cut = (await cutSnapshot()) ?? undefined;
    return { status, text: `${head}\n\nconsole:\n${clipOut(printed, OUTPUT_CAP.exec.default, cut)}${over}`, result: null, whole: `${head}\n\nconsole:\n${printed}${over}` };
}
