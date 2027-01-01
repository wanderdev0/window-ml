// sw-python-task.ts — a worker-hosted run's python_exec cell under its lease (docs/spec/ASYNC_CALLS.md, mode 1): attached
// until the lease, detached into a task past it, cancelled by its interrupt, and the run's kernel locked while it runs.

// The executor half of the task table (sw-tasks.ts) for Python, as sw-shell-call.ts is for `ml.sh`. The lease starts when
// the cell does (`PY_STARTED`), never while it waits for its runtime or its turn. Past it the tool call answers
// "detached" and the cell runs on in the offscreen document under the detached ceiling, its output kept there for `task
// tail`; when it ends, its result goes through python_exec's own formatter (the output cap, the pointer) and arrives as a
// task. A cancel is the cell's interrupt first and its sandbox's kill only when the interrupt does not land, and says
// which; a Stop of the run cancels an attached cell the same way.

import { moveStepAsks } from "./sw-asks";
import { onAskOf, onAskSentence } from "./sw-on-ask";
import { detachTask, firstLine, levelLossMark, notRunText, SIGN_IN_HINT, TASK_AWAIT_MAX_MS, TASK_NOT_STARTED, taskRowsOf, taskStarted, wakeLead, wakesOnFinish, type TaskRehydrator, type TaskOutcome, type TailAnswer, type TaskExecutor } from "./sw-tasks";
import { cancelPyCell, heldPyResult, onPyCellStarted, PY_RESULT_LOST, keptPyCell, tailPyCell } from "./sw-python";
import { plainPyOutcome } from "./sw-python-late";
import { recordRunLog } from "./sw-run-log";
import { TURN_STOPPED, turnSignal, type StopCheck } from "./sw-call-dispatch";
import { PERSON_TAIL_CHARS, type KeptRead } from "./task-person-read";
import { cutSnapshot, forModel } from "./sw-scrub";
import { shiftCuts, type RedactionCut } from "../secret-registry";
import { storeText } from "./sw-values";
import { clampDetachedMs, PY_DETACHED_MAX_MS, PY_INTERRUPT_KILL_MS, PY_LEASE_MAX_MS, PY_LEASE_MS, keptNamesText, type CellCancel, type CellCancelAnswer } from "../python/py-lease";
import { OUTPUT_CAP } from "../contract/contract-pointers";
import { tailLines } from "../agent/output-clip";
import type { RawCut } from "../dom/dom";
import { ASKED_TAIL_CHARS } from "../shell/sh-tail";

/** What the tool call answers once its cell has detached: the spec's tool shape (`{ status: "detached", id, elapsed_ms,
 *  tail }`), and the sentence the model reads. */
export interface PyDetached { detached: { id: string; elapsedMs: number; tail: string; text: string; redactions?: RedactionCut[] } }

/** The run's cell that is running detached, by run: the kernel is locked while it runs, into the next turns. */
const detachedCells = new Map<string, string>();   // state: plumbing — run id → the task id of its detached cell, until it ends (across turns)

/** The one cell of a run that waits for its kernel: attached to its call, or a task once `task` is set. */
interface WaitingCell { holder: string; task: string | null; freed: (why: string | null) => void; leave: () => void }

const waitingCells = new Map<string, WaitingCell>();   // state: plumbing — run id → the cell queued behind its detached one; gone with the worker (its stored row then ends "not run")

/** Forget which runs' kernels are locked and which cells wait: what a worker eviction does (the eviction test hook). */
export function dropPyTaskMemory(): void { for (const w of [...waitingCells.values()]) w.leave(); detachedCells.clear(); }

/**
 * The sentence a second python_exec reads while the run's detached cell still runs (the kernel lock), or null.
 * @param runId the run
 */
export function pyKernelBusy(runId: string): string | null {
    const id = detachedCells.get(runId);
    return id ? `busy: task ${id} is still running in this run's Python; await or cancel it first (the task tool).` : null;
}

/**
 * The sentence a python_exec reads when the run's kernel is held and another cell already waits for it, or null when it
 * may run or wait.
 * @param runId the run
 */
export function pyQueueFull(runId: string): string | null {
    const id = detachedCells.get(runId), next = waitingCells.get(runId);
    return id && next ? `busy: task ${id} is running in this run's Python and ${next.task ? `task ${next.task}` : "another cell"} is queued behind it; await or cancel one first (the task tool).` : null;
}

const secs = (ms: number): string => `${Math.round(ms / 1000)} s`;

/** The sentence for a cap, as the model reads it: whole minutes when it is, else seconds. */
const capText = (ms: number): string => (ms % 60_000 === 0 ? `${ms / 60_000} min` : secs(ms));

/** What a stop that had to end the run's Python adds. */
export const NAMES_LOST = "this run's names are lost.";

/**
 * What a cancel did, in words: a fact, never a promise. A kill names WHY the interrupt did not end the cell only when
 * the sandbox reported one (`CellCancelWhy`): the interpreter never looked at the interrupt (a C call held the thread),
 * the helper read it and the cell kept running (it caught KeyboardInterrupt, or handles SIGINT itself — the flag cannot
 * tell those apart), or there was no channel to write. A bare "killed" names no cause, because the sandbox said none.
 * @param a the sandbox's answer
 */
export function pyCancelText(a: CellCancel | CellCancelAnswer): string {
    const answer = typeof a === "string" ? { how: a } : a, { how, why } = answer;
    const kept = keptNamesText(answer);
    if (how === "unstarted") return TASK_NOT_STARTED;
    if (kept) return `interrupted (KeyboardInterrupt); ${kept}`;
    if (how !== "killed") return "it had already ended.";
    if (why === "unread") return `it did not stop within ${secs(PY_INTERRUPT_KILL_MS)} of its interrupt (the interpreter never reached it: a C call held the thread), so the sandbox was terminated; ${NAMES_LOST}`;
    if (why === "kept-running") return `it took the interrupt and kept running (the cell caught KeyboardInterrupt, or handles SIGINT itself), so the sandbox was terminated; ${NAMES_LOST}`;
    if (why === "no-channel") return `the sandbox has no way to interrupt a cell, so it was terminated; ${NAMES_LOST}`;
    return `it did not stop within ${secs(PY_INTERRUPT_KILL_MS)} of its interrupt, so the sandbox was terminated; ${NAMES_LOST}`;
}

/** A cell's cancel as its task's executor answers it: what it did, and what it left of the run's names unless the cell had already ended. */
function cancelDone(answer: CellCancelAnswer): { confirmed: true; text: string; names?: string } {
    const names = answer.how === "killed" ? NAMES_LOST : keptNamesText(answer);
    return { confirmed: true, text: pyCancelText(answer), ...(names ? { names } : {}) };
}

/**
 * An attached cell's result after a Stop interrupted it: its `KeyboardInterrupt` line says which names are left. Any
 * other result (the cell caught it and ended its own way, the sandbox was killed) is unchanged.
 * @param r the cell's result
 * @param answer what the cancel did
 */
export function withKeptNames<R>(r: R, answer: CellCancelAnswer): R {
    const names = keptNamesText(answer), error = (r as { error?: unknown } | null | undefined)?.error;
    if (!names || typeof error !== "string" || !/(^|\n)KeyboardInterrupt\s*$/.test(error)) return r;
    return { ...r, error: `${error.trimEnd()}; ${names}` };
}

/**
 * The text the tool call answers when its cell detaches: which of rule 2's two cases it was (or that the lease's cap,
 * not the estimate, detached it), the task's id and how its
 * result arrives, that it runs on after the answer, and the ceiling the sandbox holds it to.
 * @param id the task
 * @param leaseMs how long it ran attached
 * @param expectMs the model's own estimate, or null
 * @param tail its output so far, already cut and scrubbed ("" for none)
 * @param capMs the cap the sandbox holds it to: the person's `detachedTaskMaxMin`, as the offscreen document applies it (default the ceiling)
 * @param asks the sentence on what its calls that need approval do ({@link onAskSentence}); "" leaves it out
 * @param heldBy the tasks whose work kept it from starting, for a cell that has not
 */
export function pyDetachedText(id: string, leaseMs: number, expectMs: number | null, tail: string, capMs: number = PY_DETACHED_MAX_MS, wake = false, asks = "", heldBy: readonly string[] = []): string {
    const why = heldBy.length
        ? `It has not started: the work of task ${heldBy.join(" or ")} holds Python. Cancel that task to let it start, or`
        : expectMs === null
        ? `No expect_ms was given, so the ${secs(leaseMs)} default applied and it is still running: estimate (expect_ms), investigate, or`
        : expectMs > PY_LEASE_MAX_MS
            ? `You expected ~${secs(expectMs)}, and a cell runs attached for at most ${secs(PY_LEASE_MAX_MS)}, so it is running as expected: wait for it, or`
            : `You expected ~${secs(expectMs)} and it is still running: investigate the stall, or`;
    return `Detached: python_exec detached as task ${id} after ${secs(leaseMs)}. ${wakeLead(id, wake)} ${why} use the task tool (await, tail, cancel). An await waits at most ${secs(TASK_AWAIT_MAX_MS)}. `
        + `It runs on after your answer until it finishes or is cancelled, and the sandbox ends it at ${capText(capMs)}. Until it ends, one more python_exec in this run can wait behind it; any after that is refused. ${asks ? `${asks} ` : ""}${SIGN_IN_HINT}`
        + (tail ? `\nOutput so far:\n${tail}` : "");
}

/**
 * The last `lines` lines of a cell's kept output, cut to `cap` characters from the end, with a header that says so.
 * @param ring what the offscreen document kept
 * @param lines how many lines at most
 * @param cap characters at most
 * @param cut where the scrub after this may cut (sw-scrub.ts `cutSnapshot`)
 */
export function pyTailText(ring: string, lines: number, cap: number, cut?: RawCut): { text: string; whole: string; cut: boolean } {
    if (!ring) return { text: "stdout: nothing printed yet", whole: "stdout: nothing printed yet", cut: false };
    const t = tailLines(ring, lines, cap, cut);
    const head = `stdout (${t.total > t.kept ? `last ${t.kept} lines` : `${t.kept} lines`} so far)`;
    return { text: `${head}:\n${t.body}`, whole: `${head}:\n${t.whole}`, cut: t.capped };
}

/**
 * Lock the run's kernel for a detached cell until it settles (`pyKernelBusy`), then hand it to the cell that waits for it,
 * in the same step, so no other call finds it free in between.
 * @param runId the run
 * @param task the task's id
 * @param ended settles when the cell ends, with why the cell behind it may not run, or null when it may ({@link blocksNext})
 * @returns a function that frees the lock now, told the same
 */
function holdKernel(runId: string, task: string, ended: Promise<string | null>): (why: string | null) => void {
    detachedCells.set(runId, task);
    const release = (why: string | null) => {
        if (detachedCells.get(runId) !== task) return;
        detachedCells.delete(runId);
        const next = waitingCells.get(runId);
        if (next?.holder === task) next.freed(why);
    };
    void ended.then(release, () => release(`how task ${task} ended is not known`));
    return release;
}

/**
 * Why the cell queued behind a task may not run once that task has ended, or null: it was written for the names a cell that
 * is done, or was interrupted, leaves; after a failure, or with the names lost, it would run on something else.
 * @param task the task that ended
 * @param status how it ended
 * @param cancelled the sandbox's answer when it was cancelled, null when it was not
 */
export function blocksNext(task: string, status: TaskOutcome["status"], cancelled: CellCancelAnswer | null): string | null {
    if (cancelled?.how === "killed") return `task ${task} was cancelled and this run's names were lost with it`;
    if (cancelled || status === "done") return null;
    return status === "failed" ? `task ${task} failed` : `how task ${task} ended is not known`;
}

/**
 * A cell's `tail`, for its task: the offscreen document's kept output, cut like the cell's own and, when asked for and
 * cut, the whole of it stored for a pointer; a sentence when the document does not have the cell.
 * @param cell the cell's id
 * @param started whether the cell has started, for one that was sent and may not have; absent: it has
 */
function pyTail(cell: string, started: () => boolean = () => true): TaskExecutor["tail"] {
    return tailOf(() => tailPyCell(cell), () => (started() ? "It has just ended; its result arrives on its own." : "It has not started yet."), cell);
}

/**
 * A `tail` over output the offscreen document keeps.
 * @param read the output so far, null when the document has none of it
 * @param gone the sentence when it has none
 * @param name what the stored whole of a cut tail is called
 * @param quiet the sentence for an output that is empty; absent: ""
 */
export function tailOf(read: () => Promise<string | null>, gone: () => string, name: string, quiet?: string): TaskExecutor["tail"] {
    return async (n, asked): Promise<string | TailAnswer | null> => {
        const ring = await read();
        if (ring === null) return gone();
        if (!ring && quiet !== undefined) return quiet;
        // Cut where it splits no secret (`cutSnapshot`; none read, at the cap): the caller masks `text`, and `whole` below.
        const d = pyTailText(ring, n, asked ? ASKED_TAIL_CHARS : OUTPUT_CAP.exec.default, (await cutSnapshot()) ?? undefined);
        if (!asked || !ring) return d.text;
        if (!d.cut || asked === "code") return { text: d.text };
        const whole = (await forModel(d.whole)).text;
        const value = await storeText(whole, `task tail ${name}`).catch(() => undefined);
        return value ? { text: d.text, value, chars: whole.length } : { text: d.text };
    };
}

/** A sentence in place of a cell's output, for the person's detail. */
export const keptNotice = (notice: string): KeptRead => ({ rev: notice, parts: [{ notice }] });

/**
 * A cell's output for the person's detail: all the offscreen document keeps of it, with its line times, or a sentence
 * when it does not have the cell.
 * @param cell the cell's id
 * @param started whether the cell has started, for one that was sent and may not have; absent: it has
 */
function pyKept(cell: string, started: () => boolean = () => true): () => Promise<KeptRead> {
    return async () => {
        const k = await keptPyCell(cell);
        if (!k) return keptNotice(started() ? "It has just ended; its result arrives on its own." : "It has not started yet.");
        return { rev: String(k.total), parts: [{ ...k, label: "stdout", cap: PERSON_TAIL_CHARS }] };
    };
}

// A stored running row of a cell, read back by a worker started since it detached (sw-tasks.ts `hydrateTasks`, which imports this when it needs it): attached to
// the same cell by its id, the kernel locked again, and settled by the cell's own end message (sw-python.ts `pythonDone`).
export const rehydratePyTask: TaskRehydrator = (runId, row) => {
    if (row.ref?.kind !== "py") return null;
    const cell = row.ref.cell;
    let cancelled: CellCancelAnswer | null = null;
    let settle!: (o: TaskOutcome) => void;
    const settled = new Promise<TaskOutcome>((done) => {
        settle = (out) => done(cancelled ? { ...out, status: "cancelled", text: `${pyCancelText(cancelled)} ${out.text}` } : out);
    });
    const release = holdKernel(runId, row.id, settled.then((o) => blocksNext(row.id, o.status, cancelled)));
    return { settle, exec: {
        pageBound: false,   // runs in the offscreen document
        // The cell has ended once its cancel is answered, so the kernel is free even before its end message settles the row.
        cancel: async () => { const answer = await cancelPyCell(cell); if (answer.how !== "ended") cancelled = answer; release(cancelled ? blocksNext(row.id, "cancelled", cancelled) : `how task ${row.id} ended is not known`); return cancelDone(answer); },
        tail: pyTail(cell), kept: pyKept(cell), tailAbsent: "", settled,
    } };
};

/**
 * Whether a stored running cell outlived the gap, asked once before it is attached again: null while the offscreen document
 * still runs it, else its outcome. A cell that ended while no worker listened sent its `PY_DONE` to nobody, so nothing else
 * would settle the row. The tail is asked first: a cell that ends after it answers sends its `PY_DONE` to this worker.
 * @param cell the cell's id
 * @returns null (running), or the outcome: the held result formatted plainly, or (`lost`) a failure saying it is gone
 */
export async function probePyCell(cell: string): Promise<{ outcome: TaskOutcome; lost: boolean } | null> {
    if (await tailPyCell(cell) !== null) return null;
    const held = await heldPyResult(cell);
    return held === null ? { outcome: { status: "failed", result: null, text: PY_RESULT_LOST }, lost: true } : { outcome: plainPyOutcome(held, (await cutSnapshot()) ?? undefined), lost: false };
}

/** What runs one leased cell. */
export interface LeasedCell<R> {
    runId: string;
    /** The cell's id, as its PY_RUN carried it. */
    cell: string;
    /** The tool call's step seq, for the run log, when the run gave one. */
    seq?: number;
    /** The cell's code: its first non-blank line is what the person's task list says it runs. */
    code?: string;
    /** The model's own estimate (`expect_ms`), or null: it replaces the lease. */
    expectMs: number | null;
    /** The model's `on_ask`, as it gave it ({@link onAskOf} reads it): what the task's calls that need approval do. */
    onAsk?: unknown;
    /** The cap the cell's PY_RUN carried (the person's `detachedTaskMaxMin`, in ms), for the detached text. Absent: the ceiling. */
    detachedMaxMs?: number;
    /** The cell's run in the sandbox, already sent. */
    call: Promise<R>;
    /** Told the task's id once it has detached: stop live output reaching the step, and mark the cell's wire client. */
    onDetach?: (task: string) => void;
    /** The result as the task's outcome, through the tool's own formatter. */
    late: (r: R) => Promise<TaskOutcome>;
}

/**
 * Run a leased cell: its result while attached, or, past the lease, the detached answer, its result arriving later as a
 * task. A Stop of the run interrupts it while it is attached; once detached it is the task's to cancel (the `task` tool), and neither a Stop nor the turn's end does.
 * @param o the cell
 * @returns the result, or {@link PyDetached}
 */
export function leaseCell<R>(o: LeasedCell<R>): Promise<R | PyDetached> {
    // Never past half the cap: a lease at the cap would never detach, the sandbox kills the cell when the cap ends.
    const capMs = o.detachedMaxMs ?? PY_DETACHED_MAX_MS;
    const leaseMs = Math.min(o.expectMs ?? PY_LEASE_MS, PY_LEASE_MAX_MS, Math.floor(capMs / 2));
    return new Promise<R | PyDetached>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let settleTask: ((r: { ok: R } | { err: unknown }) => void) | undefined;
        let cancelled: CellCancelAnswer | null = null;
        const signal = turnSignal(o.runId, o.seq);
        // A Stop while the cell is attached: its interrupt (the tool call then answers with the KeyboardInterrupt). The
        // listener is removed when it detaches: a detached cell is the turn end's to cancel.
        let stopped: Promise<CellCancelAnswer> | undefined;
        const onAbort = () => { stopped = cancelPyCell(o.cell); };
        // Its turn is already stopped: the send refuses the cell (`PythonCaller.stopped`).
        if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort, { once: true });
        // Python is up when earlier cells left work running, and that work may never give the thread back: the lease then
        // counts from the send, and again from the start.
        const held = leftTasks(o.runId);
        let started = !held.length;
        if (!started) { const sentMs = Date.now(); timer = setTimeout(() => { if (!signal?.aborted) void detach(sentMs); }, leaseMs); }
        const forget = onPyCellStarted(o.cell, () => {
            started = true;
            if (settleTask) return;   // it detached before it started
            clearTimeout(timer);
            const startedMs = Date.now();
            // A stopped turn's cell is being cancelled: it never becomes a task.
            timer = setTimeout(() => { if (!signal?.aborted) void detach(startedMs); }, leaseMs);
        });
        const detach = async (startedMs: number) => {
            signal?.removeEventListener("abort", onAbort);
            const settled = new Promise<TaskOutcome>((done) => {
                settleTask = (x) => {
                    if ("err" in x) { done({ status: cancelled ? "cancelled" : "failed", text: `python_exec failed: ${(x.err as Error)?.message || String(x.err)}`, result: null }); return; }
                    o.late(x.ok).then((out) => done(cancelled ? { ...out, status: "cancelled", text: `${pyCancelText(cancelled)} ${out.text}` } : out),
                        (e) => done({ status: "failed", text: `python_exec failed: ${(e as Error)?.message || String(e)}`, result: null }));
                };
            });
            const task = detachTask(o.runId, { tool: "python_exec", startedMs, leaseMs, expectMs: o.expectMs, onAsk: onAskOf(o.onAsk), ...(o.code !== undefined ? { what: firstLine(o.code) } : {}), ...(o.seq !== undefined ? { step: o.seq } : {}), ...(o.code !== undefined ? { cell: o.code } : {}), ref: { kind: "py", cell: o.cell, capMs: clampDetachedMs(capMs) }, exec: {
                pageBound: false,   // runs in the offscreen document
                cancel: async () => { const answer = await cancelPyCell(o.cell); if (answer.how !== "ended") cancelled = answer; return cancelDone(answer); },
                tail: pyTail(o.cell, () => started), kept: pyKept(o.cell, () => started),
                tailAbsent: "", settled,
            } });
            // What the cell is waiting on the person for goes on waiting as the task's, before the step's DONE.
            if (o.seq !== undefined) moveStepAsks(o.runId, o.seq, task);
            holdKernel(o.runId, task, settled.then((out) => blocksNext(task, out.status, cancelled)));
            o.onDetach?.(task);
            recordRunLog(o.runId, { subsystem: "python", kind: "detached", reason: o.expectMs !== null ? "expected" : "default", ms: leaseMs, detail: { ...(o.seq !== undefined ? { seq: o.seq } : {}), id: task, leaseMs, ...(o.expectMs !== null ? { expectMs: o.expectMs } : {}) } });
            const ring = await tailPyCell(o.cell).catch(() => null);
            const scrubbed = ring ? await forModel(pyTailText(ring, 20, OUTPUT_CAP.exec.default, (await cutSnapshot()) ?? undefined).text) : null;
            const tail = scrubbed?.text ?? "";
            const text = pyDetachedText(task, leaseMs, o.expectMs, tail, capMs, await wakesOnFinish(o.runId), onAskSentence(o.runId, onAskOf(o.onAsk)), started ? [] : held.filter((id) => leftTasks(o.runId).includes(id)));
            // The tail ends the text, so its cuts move by what comes before it (SECRET_HANDLES.md, "Cuts made inside a tool").
            const redactions = shiftCuts(scrubbed?.cuts, text.length - tail.length);
            resolve({ detached: { id: task, elapsedMs: Date.now() - startedMs, tail, text, ...(redactions.length ? { redactions } : {}) } });
        };
        o.call.then((r) => ({ ok: r }), (err) => ({ err })).then((x) => {
            clearTimeout(timer);
            forget();
            signal?.removeEventListener("abort", onAbort);
            if (settleTask) { settleTask(x as { ok: R } | { err: unknown }); return; }
            if (!("ok" in x)) reject(x.err);
            else if (stopped) void stopped.then((answer) => resolve(withKeptNames(x.ok as R, answer)));
            else resolve(x.ok as R);
        });
    });
}

/** The tasks of work that returned cells of a run left running (sw-py-left.ts), read while no cell holds or waits for the kernel. */
const leftTasks = (runId: string): string[] => taskRowsOf(runId).filter((t) => t.tool === "python_exec" && t.status === "running").map((t) => t.id);

/** A cell that may have to wait for the run's kernel. */
export interface QueuedCell<R> {
    runId: string;
    /** The cell's id, as its PY_RUN will carry it. */
    cell: string;
    seq?: number;
    code: string;
    expectMs: number | null;
    /** The model's `on_ask`, as it gave it at the call. */
    onAsk?: unknown;
    /** The cap its PY_RUN will carry, in ms. Absent: the ceiling. */
    detachedMaxMs?: number;
    /** Judged again right before it starts as a task (its turn may be long over): null, or the whole sentence the model
     *  reads in place of a result when it may no longer run. */
    recheck: () => Promise<string | null>;
    /** Send it as the task's cell. `stopped` is read right before the send and refuses it; `error` is a refusal or a failure. */
    send: (o: { task: string; stopped: StopCheck }) => Promise<R & { error?: string }>;
    /** The result as the task's outcome, through the tool's own formatter. */
    late: (r: R) => Promise<TaskOutcome>;
    /** Told once the task it was queued as has ended, sent or not. */
    ended?: () => void;
}

/**
 * Take the run's kernel for a cell (ASYNC_CALLS.md, "The cell queue"). Free: at once. Held by a detached cell: wait attached
 * for up to {@link PY_LEASE_MS}; past it the call becomes a task that waits on, and starts detached when the kernel frees.
 * One cell waits per run. Nothing of a waiting cell is sent, so removing it leaves the running one alone.
 * @param o the cell
 * @returns null when the kernel is the caller's, which runs the cell attached; else the queued task's answer
 * @throws when another cell already waits, when the turn is stopped while this one waits attached, and when the cell it
 *   waited for ended in a way it may not follow
 */
export async function takeKernel<R>(o: QueuedCell<R>): Promise<null | PyDetached> {
    const holder = detachedCells.get(o.runId);
    if (!holder) return null;
    const full = pyQueueFull(o.runId);
    if (full) throw new Error(full);
    const lostAt = levelLossMark(o.runId);
    const queuedMs = Date.now();
    const signal = turnSignal(o.runId, o.seq);
    const task = await new Promise<string | null>((resolve, reject) => {
        const onAbort = () => { me.leave(); reject(new Error(TURN_STOPPED)); };
        const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(waitAsTask(o, me, lostAt)); }, PY_LEASE_MS);
        const me: WaitingCell = {
            holder, task: null,
            leave: () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); if (waitingCells.get(o.runId) === me) waitingCells.delete(o.runId); },
            freed: (why) => { me.leave(); if (why === null) resolve(null); else reject(new Error(notRunText(why))); },
        };
        waitingCells.set(o.runId, me);
        if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort, { once: true });
    });
    if (task === null) return null;
    const text = pyQueuedText(task, holder, await wakesOnFinish(o.runId), onAskSentence(o.runId, onAskOf(o.onAsk)));
    return { detached: { id: task, elapsedMs: Date.now() - queuedMs, tail: "", text } };
}

/**
 * The text a python_exec answers when it is queued as a task.
 * @param id its task
 * @param holder the task it waits for
 * @param wake whether its finish starts a turn
 * @param asks the sentence on what its calls that need approval do ({@link onAskSentence})
 */
export function pyQueuedText(id: string, holder: string, wake: boolean, asks: string): string {
    return `Queued: python_exec is task ${id}, waiting for task ${holder} to end. Nothing of it has run. It starts on its own when ${holder} is done or cancelled, with the names ${holder} leaves; if ${holder} fails, it is not run. `
        + `${wakeLead(id, wake)} The task tool awaits or cancels either one. ${asks}`.trimEnd();
}

/**
 * Turn a cell waiting attached into a task that waits, and run it when the kernel is handed to it.
 * @param o the cell
 * @param me its place in the queue
 * @param lostAt the run's level-loss mark when the call was made
 * @returns the task's id
 */
function waitAsTask<R>(o: QueuedCell<R>, me: WaitingCell, lostAt: number | undefined): string {
    const capMs = o.detachedMaxMs ?? PY_DETACHED_MAX_MS;
    let sent = false, dropped = false;
    // Sent is not running: the offscreen document may still be reading the run's installs, or be gone and sent the cell again.
    // `begun` settles when the cell starts, or with the answer of one that never did.
    let started = false, cancelAsked = false, begin!: () => void;
    const begun = new Promise<void>((done) => { begin = done; });
    let cancelled: CellCancelAnswer | null = null;
    let settle!: (out: TaskOutcome) => void;
    const settled = new Promise<TaskOutcome>((done) => { settle = done; });
    if (o.ended) void settled.then(o.ended);
    const log = (kind: string, reason: "not-run" | "kernel-held" | "kernel-free") => recordRunLog(o.runId, { subsystem: "python", kind, reason, detail: { ...(o.seq !== undefined ? { seq: o.seq } : {}), id: task, behind: me.holder } });
    const notRun = (text: string) => { log("queue-ended", "not-run"); settle({ status: "failed", text, result: null }); };
    const task: string = detachTask(o.runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: Math.min(o.expectMs ?? PY_LEASE_MS, PY_LEASE_MAX_MS), expectMs: o.expectMs, onAsk: onAskOf(o.onAsk), what: firstLine(o.code), queuedBehind: me.holder,
        ...(o.seq !== undefined ? { step: o.seq } : {}), cell: o.code, ref: { kind: "py", cell: o.cell, capMs: clampDetachedMs(capMs) }, exec: {
            pageBound: false,
            cancel: async () => {
                if (!sent) { dropped = true; me.leave(); settle({ status: "cancelled", text: TASK_NOT_STARTED, result: null }); return { confirmed: true, text: TASK_NOT_STARTED }; }
                cancelAsked = true;
                let answer = await cancelPyCell(o.cell);
                // The offscreen document does not have it yet: it is stopped as it starts.
                if (answer.how === "ended" && !started) { await begun; if (started) answer = await cancelPyCell(o.cell); else if (dropped) return { confirmed: true, text: TASK_NOT_STARTED }; }
                if (answer.how !== "ended") cancelled = answer;
                return cancelDone(answer);
            },
            tail: async (n, asked) => (sent ? pyTail(o.cell, () => started)(n, asked) : `It has not started: it is queued behind task ${me.holder}.`),
            kept: () => (sent ? pyKept(o.cell, () => started)() : keptNotice(`It has not started: it is queued behind task ${me.holder}.`)),
            tailAbsent: "", settled,
        } });
    // Cancelled as it was made (its site lost the agent level meanwhile): it is out of the queue already.
    if (dropped) return task;
    me.task = task;
    log("queued", "kernel-held");
    me.freed = (why) => {
        me.leave();
        if (why !== null) { notRun(notRunText(why)); return; }
        // The kernel is this task's before anything is awaited. One cancelled before its send touched no name.
        holdKernel(o.runId, task, settled.then((out) => (dropped ? null : blocksNext(task, out.status, cancelled))));
        void start().catch((e) => settle({ status: "failed", text: `python_exec failed: ${(e as Error)?.message || String(e)}`, result: null }));
    };
    const start = async (): Promise<void> => {
        const refused = await o.recheck();
        if (dropped) return;
        if (refused !== null) { notRun(refused); return; }
        // Read in the step that sends it: a cancel, or a level lost since the call, keeps it from being sent.
        const stopped: StopCheck = () => {
            if (dropped) return true;
            // Asked again before a second send of the same cell, which a cancel since the first one keeps back.
            if (sent) { dropped = cancelAsked; return dropped; }
            // The loss's own cancel ({@link cancelLevelLostTasks}) ends the task, with its words.
            if (levelLossMark(o.runId) !== lostAt) { dropped = true; return true; }
            sent = true;
            taskStarted(o.runId, task);
            log("queue-started", "kernel-free");
            return false;
        };
        const forget = onPyCellStarted(o.cell, () => { started = true; begin(); taskStarted(o.runId, task); });
        let r: R & { error?: string };
        try { r = await o.send({ task, stopped }); } finally { forget(); begin(); }
        if (sent && dropped) { settle({ status: "cancelled", text: TASK_NOT_STARTED, result: null }); return; }
        if (!sent) { if (!dropped) notRun(notRunText((r.error ?? "it could not be sent").replace(/\.$/, ""))); return; }
        const out = await o.late(r);
        settle(cancelled ? { ...out, status: "cancelled", text: `${pyCancelText(cancelled)} ${out.text}` } : out);
    };
    return task;
}
