// js-host.ts — the offscreen document's side of the JS sandbox: one js-worker per run, a cell's kill when an interrupt
// did not land, and the cell's `ml` calls handed to the wire (docs/spec/JS_SANDBOX.md, "Where it runs" and "Bounds").
// Chrome-free: offscreen.ts gives it the worker, the wire and the timers, and the unit rows give it fakes.

import { JS_BOUND_TEXT, JS_CELL_MS, JS_KILL_MS } from "./limits";
import type { CellOutcome } from "./js-cell";

/** What the host needs of a worker: the slice of `Worker` it uses. */
export interface JsWorkerLike {
    postMessage(m: unknown, transfer?: Transferable[]): void;
    terminate(): void;
    onmessage: ((e: { data: unknown }) => void) | null;
    onerror: ((e: { message?: string }) => void) | null;
}

/** A cell's `ml` wire, as the service worker opened it for the running step: the handle stays in the offscreen
 *  document and is stamped on each call there; the worker is told only that the cell has a wire. */
export interface JsWire { client: string; run: string }

/** One `ml` call a cell made, as the worker posts it. */
export interface JsMlCall { seq: number; call: string; args: unknown[] }

/** What the offscreen document gives the host. */
export interface JsHostDeps {
    /** Start a js-worker. */
    newWorker(): JsWorkerLike;
    /** The cell's wire is open: answers posted through `post` reach the cell (offscreen.ts keeps this in `wireByClient`,
     *  so `ML_ANSWER` and `postWireAnswer` serve the JS worker as they serve Python's). `false`: the handle is already
     *  bound (to a Python cell or another JS cell), and the cell runs with no wire, so no answer meant for that handle can
     *  reach it and none of its calls goes out on it. */
    bindWire(wire: JsWire, post: (m: unknown, transfer?: Transferable[]) => void, cellId: number): boolean;
    /** The cell ended: its wire handle answers nothing more. Drops the binding only if it is still this cell's. */
    unbindWire(wire: JsWire, cellId: number): void;
    /** Send one call over the wire (`ML_CALL`, stamped with the wire's client and run). Its answer comes back through
     *  the `post` given to `bindWire`, or, for an error before the wire answered, as `failed`. */
    relay(wire: JsWire, call: JsMlCall, failed: (message: string) => void): void;
    setTimer(fn: () => void, ms: number): unknown;
    clearTimer(t: unknown): void;
    now(): number;
}

/** What a cell reads when the post that hands its code to the sandbox's worker threw: both sandboxes answer with this one sentence, never the browser's own error text. */
export const CELL_NOT_SENT = "Not run: this cell could not be sent to the sandbox. Nothing of it ran; the next cell runs as usual.";

/** How long a run's worker is kept after its last cell: the engine's load is worth keeping across a run's steps. */
export const JS_IDLE_MS = 60_000;

/** A cell's answer: how it ended, `kill` added for a worker the host ended. */
export type JsHostAnswer = CellOutcome | { ok: false; stop: "kill"; message: string; logs: []; droppedLogChars: 0; broken: true };

type Cell = { id: number; run: string; wire?: JsWire; done: (a: JsHostAnswer) => void; left: number; runningSince: number | null; kill: unknown };
type RunWorker = { w: JsWorkerLike; cell: Cell | null; queue: Array<(rw: RunWorker) => void>; idle: unknown };

/**
 * The JS sandbox's host. Each run gets a worker of its own, and its cells run one at a time, in order. A cell's running
 * time is counted from the worker's `engine` marks (`run` while QuickJS executes, `wait` while it waits on an `ml`
 * answer); past `JS_CELL_MS + JS_KILL_MS` of it, the engine's interrupt has not landed, and the worker is ended.
 */
export class JsHost {
    private readonly runs = new Map<string, RunWorker>();   // state: plumbing — one js-worker per run, gone with the offscreen document
    private seq = 0;   // state: plumbing

    constructor(private readonly deps: JsHostDeps, private readonly bounds = { cellMs: JS_CELL_MS, killMs: JS_KILL_MS, idleMs: JS_IDLE_MS }) {}

    /** Run one approved script for `run`, with `wire` its step's `ml` (none: the script's `ml` refuses every call). */
    runCell(run: string, script: string, wire?: JsWire): Promise<JsHostAnswer> {
        return new Promise((done) => {
            const start = (rw: RunWorker): void => {
                const cell: Cell = { id: ++this.seq, run, wire, done, left: this.bounds.cellMs + this.bounds.killMs, runningSince: null, kill: null };
                rw.cell = cell;
                if (wire && !this.deps.bindWire(wire, (m, t) => { if (rw.cell === cell) rw.w.postMessage(m, t); }, cell.id)) cell.wire = undefined;
                this.resume(rw, cell);
                try { rw.w.postMessage({ id: cell.id, script, wire: !!cell.wire }); }
                catch {
                    // The worker never got the cell: answer it now (pausing its kill, unbinding its wire, starting the next queued
                    // cell) and leave the worker alone: its engine and the run's other cells are untouched.
                    this.finish(rw, cell, { ok: false, stop: "crashed", message: CELL_NOT_SENT, logs: [], droppedLogChars: 0, broken: false });
                }
            };
            const rw = this.worker(run);
            if (rw.cell) rw.queue.push(start); else start(rw);
        });
    }

    /** End every worker the run holds (its run ended): a cell in flight is answered as killed. */
    endRun(run: string): void {
        const rw = this.runs.get(run);
        if (rw) this.end(rw, "kill");
    }

    private worker(run: string): RunWorker {
        const have = this.runs.get(run);
        if (have) { if (have.idle != null) { this.deps.clearTimer(have.idle); have.idle = null; } return have; }
        const w = this.deps.newWorker();
        const rw: RunWorker = { w, cell: null, queue: [], idle: null };
        w.onmessage = (e) => this.onMessage(rw, e.data);
        w.onerror = () => this.end(rw, "crashed");
        this.runs.set(run, rw);
        return rw;
    }

    private onMessage(rw: RunWorker, data: unknown): void {
        const m = data as { id?: unknown; engine?: unknown; mlCall?: JsMlCall } & Partial<CellOutcome>;
        const cell = rw.cell;
        if (!cell || m?.id !== cell.id) return;   // a stale cell's word, or none: never another cell's
        if (m.engine === "run") { this.resume(rw, cell); return; }
        if (m.engine === "wait") { this.pause(cell); return; }
        if (m.mlCall) {
            const { seq, call, args } = m.mlCall;
            if (!cell.wire) { rw.w.postMessage({ id: cell.id, mlAnswer: { seq, answer: { seq, error: { code: "Refused", message: "this cell has no ml wire" } } } }); return; }
            this.deps.relay(cell.wire, { seq, call: String(call), args: Array.isArray(args) ? args : [] },
                (message) => { if (rw.cell === cell) rw.w.postMessage({ id: cell.id, mlAnswer: { seq, answer: { seq, error: { code: "Failed", message } } } }); });
            return;
        }
        if (typeof m.ok !== "boolean") return;
        const { id: _id, engine: _e, mlCall: _c, ...outcome } = m;
        this.finish(rw, cell, outcome as CellOutcome);
        if (outcome.broken) this.end(rw, null);
    }

    /** The engine runs: arm the kill for what is left of the cell's running time. */
    private resume(rw: RunWorker, cell: Cell): void {
        if (cell.runningSince != null) return;
        cell.runningSince = this.deps.now();
        cell.kill = this.deps.setTimer(() => { if (rw.cell === cell) this.end(rw, "kill"); }, Math.max(0, cell.left));
    }

    /** The engine waits on an `ml` answer: that time is not the cell's. */
    private pause(cell: Cell): void {
        if (cell.runningSince == null) return;
        cell.left -= this.deps.now() - cell.runningSince;
        cell.runningSince = null;
        if (cell.kill != null) { this.deps.clearTimer(cell.kill); cell.kill = null; }
    }

    private finish(rw: RunWorker, cell: Cell, answer: JsHostAnswer): void {
        if (rw.cell !== cell) return;
        this.pause(cell);
        rw.cell = null;
        if (cell.wire) this.deps.unbindWire(cell.wire, cell.id);
        cell.done(answer);
        const next = rw.queue.shift();
        if (next) next(rw);
        else if (this.runs.get(cell.run) === rw) rw.idle = this.deps.setTimer(() => { if (!rw.cell && !rw.queue.length) this.end(rw, null); }, this.bounds.idleMs);
    }

    /** End a worker. A cell in flight is answered by `why` (none: it was already answered); a queued one starts on a
     *  fresh worker. */
    private end(rw: RunWorker, why: "kill" | "crashed" | null): void {
        const run = [...this.runs].find(([, v]) => v === rw)?.[0];
        if (run !== undefined) this.runs.delete(run);
        try { rw.w.terminate(); } catch { /* already gone */ }
        if (rw.idle != null) { this.deps.clearTimer(rw.idle); rw.idle = null; }
        const cell = rw.cell, queue = rw.queue.splice(0);
        if (cell && why) {
            const answer: JsHostAnswer = why === "kill"
                ? { ok: false, stop: "kill", message: JS_BOUND_TEXT.kill, logs: [], droppedLogChars: 0, broken: true }
                : { ok: false, stop: "crashed", message: JS_BOUND_TEXT.crashed, logs: [], droppedLogChars: 0, broken: true };
            this.finish(rw, cell, answer);
        }
        // Cells queued behind a killed one run on a fresh worker: the kill was the killed cell's, not theirs.
        if (run !== undefined && queue.length) {
            const fresh = this.worker(run);
            fresh.queue.push(...queue);
            if (!fresh.cell) fresh.queue.shift()!(fresh);
        }
    }
}

/** What a JS cell reads for an `ml.table` answer whose rows are bytes: this sandbox has no Arrow or Parquet reader. */
export const JS_TABLE_BYTES = "ml.table over a stored table or a /files/ file answers bytes this sandbox cannot read; use ml.dereference";

/**
 * A JS cell's `ml.table` answer, refused BEFORE its bytes are read: a stored table (`data.kind` "value") or a `/files/`
 * file ("file") answers as `Absent`, so the offscreen document reads no store, no file and no secret forms for it.
 * @param answer the wire's final answer to a `table` call
 * @returns the refusal to post instead, or null when the answer carries no bytes and passes as it is
 */
export function jsTableRefusal(answer: unknown): { seq: unknown; error: { code: "Absent"; message: string } } | null {
    const a = answer as { seq?: unknown; value?: { data?: { kind?: unknown } } } | null;
    const kind = a?.value?.data?.kind;
    return kind === "value" || kind === "file" ? { seq: a!.seq, error: { code: "Absent", message: JS_TABLE_BYTES } } : null;
}
