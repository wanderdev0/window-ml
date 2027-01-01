// js-host.ts — the offscreen document's side of the JS sandbox: one js-worker per run, a cell's kill when an interrupt
// did not land, and the cell's `ml` calls handed to the wire (docs/spec/JS_SANDBOX.md, "Where it runs" and "Bounds").
// Chrome-free: offscreen.ts gives it the worker, the wire and the timers, and the unit rows give it fakes.

import { JS_BOUND_TEXT, JS_CELL_MS, JS_KILL_MS } from "./limits";
import type { CellLog, CellOutcome, LeftEnd } from "./js-cell";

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

/** A cell's answer: how its script ended, `kill` added for a worker the host ended. `kept`: what it left runs on, and its
 *  {@link JsLeft} is told later. */
export type JsHostAnswer = (CellOutcome | { ok: false; stop: "kill"; message: string; logs: []; droppedLogChars: 0; broken: true }) & { kept?: true };

/** How what a cell left running ended: as the worker said (js-cell.ts), `kill` when the host ended the worker for it, `lost` when the worker
 *  went for another reason (another cell of the run, a crash). */
export type JsLeft = LeftEnd | { ok: false; stop: "kill" | "lost"; message: string; logs: CellLog[]; droppedLogChars: number; broken: true };

/** What a cell may leave running, and who is told (absent: nothing of it is ever kept). */
export interface JsKeep {
    /** The longest the cell may live, in ms from now. The service worker ends it at its cap; this is for one that is gone. */
    capMs: number;
    /** When the service worker that sent it started: a later one's cell drops what an earlier one's left. */
    from: number;
    /** Told once how what it left ended, a cancel included. */
    onLeft: (left: JsLeft) => void;
}

type Cell = { id: number; run: string; wire?: JsWire; keep?: JsKeep; bornAt: number; done: (a: JsHostAnswer) => void; left: number; runningSince: number | null; kill: unknown; cap: unknown; late: CellLog[] };
/** `kept`: the cells whose script settled and whose runtime lives. `ending`: the cancelled ones the worker has not let go of
 *  yet, with who waits for that. `over`: the run's turn ended, so the worker goes with its last kept cell. */
type RunWorker = { w: JsWorkerLike; cell: Cell | null; kept: Map<number, Cell>; ending: Map<number, { cell: Cell; gone: () => void }>; queue: Array<(rw: RunWorker) => void>; idle: unknown; over: boolean };

/**
 * The JS sandbox's host. Each run gets a worker of its own, and its scripts run one at a time, in order; a script that
 * settled with `ml` calls open stays there as a kept cell beside the next one. A cell's running time is counted from the
 * worker's `engine` marks (`run` while QuickJS executes it, `wait` while it waits on an `ml` answer); past
 * `JS_CELL_MS + JS_KILL_MS` of it, the engine's interrupt has not landed, and the worker is ended.
 */
export class JsHost {
    private readonly runs = new Map<string, RunWorker>();   // state: plumbing — one js-worker per run, gone with the offscreen document
    private seq = 0;   // state: plumbing
    private newest = 0;   // state: plumbing — when the latest service worker that sent a cell started

    constructor(private readonly deps: JsHostDeps, private readonly bounds = { cellMs: JS_CELL_MS, killMs: JS_KILL_MS, idleMs: JS_IDLE_MS }) {}

    /** Run one approved script for `run`, with `wire` its step's `ml` (none: the script's `ml` refuses every call) and
     *  `keep` what it may leave running. */
    runCell(run: string, script: string, wire?: JsWire, keep?: JsKeep): Promise<JsHostAnswer> {
        if (keep) this.dropOlder(keep.from);
        return new Promise((done) => {
            const start = (rw: RunWorker): void => {
                const cell: Cell = { id: ++this.seq, run, wire, keep, bornAt: this.deps.now(), done, left: this.bounds.cellMs + this.bounds.killMs, runningSince: null, kill: null, cap: null, late: [] };
                rw.cell = cell;
                if (wire && !this.deps.bindWire(wire, (m, t) => { if (this.holds(rw, cell)) rw.w.postMessage(m, t); }, cell.id)) cell.wire = undefined;
                // Alone in the worker its time starts now, the engine's load included. Beside a kept cell, which may hold the
                // thread, it starts when the worker says so.
                const beside = rw.kept.size > 0 || rw.ending.size > 0;
                if (!beside) this.resume(rw, cell);
                try { rw.w.postMessage({ id: cell.id, script, wire: !!cell.wire, ...(beside ? { mark: true } : {}) }); }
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

    /** The run's turn ended, or was stopped: a cell in flight is answered as killed, and its worker ended. The run's kept
     *  cells run on: with any, only the cell in flight is ended, and the worker goes with the last of them. */
    endRun(run: string): void {
        const rw = this.runs.get(run);
        if (!rw) return;
        if (!rw.kept.size) { this.end(rw, "kill"); return; }
        rw.over = true;
        const cell = rw.cell;
        if (!cell) return;
        this.letGo(rw, cell);
        this.finish(rw, cell, { ok: false, stop: "kill", message: JS_BOUND_TEXT.kill, logs: [], droppedLogChars: 0, broken: true });
    }

    /**
     * Cancel one kept cell, by its wire. Its wire is closed first, so nothing of it reaches anything from here on.
     * @param client the wire's client handle
     * @returns once nothing of it runs (at once when it only waits); false when no cell is kept under that handle
     */
    cancelKept(client: string): Promise<boolean> {
        for (const rw of this.runs.values()) for (const cell of rw.kept.values()) if (cell.wire?.client === client) return this.cancel(rw, cell).then(() => true);
        return Promise.resolve(false);
    }

    /** What a kept cell printed since its script settled, one entry a console call; null when none is kept under that handle. */
    lateLines(client: string): string[] | null {
        for (const rw of this.runs.values()) for (const cell of rw.kept.values()) if (cell.wire?.client === client) return cell.late.map((l) => l.text);
        return null;
    }

    /** A service worker that started at `from` sent a cell: what an earlier one's cells left ends, for nobody can read or cancel
     *  it any more. An earlier start than the latest drops nothing. */
    private dropOlder(from: number): void {
        if (from <= this.newest) return;
        this.newest = from;
        for (const rw of [...this.runs.values()]) for (const cell of [...rw.kept.values()]) if (cell.keep!.from < from) void this.cancel(rw, cell);
    }

    private worker(run: string): RunWorker {
        const have = this.runs.get(run);
        if (have) { have.over = false; if (have.idle != null) { this.deps.clearTimer(have.idle); have.idle = null; } return have; }
        const w = this.deps.newWorker();
        const rw: RunWorker = { w, cell: null, kept: new Map(), ending: new Map(), queue: [], idle: null, over: false };
        w.onmessage = (e) => this.onMessage(rw, e.data);
        w.onerror = () => this.end(rw, "crashed");
        this.runs.set(run, rw);
        return rw;
    }

    /** Whether the cell may still be spoken to: attached, or kept. */
    private holds(rw: RunWorker, cell: Cell): boolean { return rw.cell === cell || rw.kept.get(cell.id) === cell; }

    private onMessage(rw: RunWorker, data: unknown): void {
        const m = data as { id?: unknown; engine?: unknown; mlCall?: JsMlCall; kept?: unknown; late?: CellLog; left?: LeftEnd } & Partial<CellOutcome>;
        const id = m?.id as number;
        const ending = rw.ending.get(id);
        const cell = rw.cell?.id === id ? rw.cell : rw.kept.get(id) ?? ending?.cell;
        if (!cell) return;   // a stale cell's word, or none: never another cell's
        if (m.engine === "run") { this.resume(rw, cell); return; }
        if (m.engine === "wait") { this.pause(cell); return; }
        if (ending) {
            // A cancelled cell is heard for one thing: that the worker let it go.
            const over = m.left ?? (typeof m.ok === "boolean" && m.kept !== true ? m : undefined);
            if (!over) return;
            this.pause(cell);
            rw.ending.delete(id);
            ending.gone();
            if (over.broken) this.end(rw, "crashed"); else this.rest(rw, cell.run);
            return;
        }
        if (m.mlCall) {
            const { seq, call, args } = m.mlCall;
            if (!cell.wire) { rw.w.postMessage({ id: cell.id, mlAnswer: { seq, answer: { seq, error: { code: "Refused", message: "this cell has no ml wire" } } } }); return; }
            this.deps.relay(cell.wire, { seq, call: String(call), args: Array.isArray(args) ? args : [] },
                (message) => {
                    if (rw.cell === cell) rw.w.postMessage({ id: cell.id, mlAnswer: { seq, answer: { seq, error: { code: "Failed", message } } } });
                    else if (rw.kept.get(cell.id) === cell) void this.cancel(rw, cell);   // no service worker had it: its task is nobody's now
                });
            return;
        }
        if (rw.cell !== cell) {
            if (m.late) { cell.late.push(m.late); return; }
            if (!m.left) return;
            this.pause(cell);
            this.drop(rw, cell, m.left);
            if (m.left.broken) this.end(rw, "crashed"); else this.rest(rw, cell.run);
            return;
        }
        if (typeof m.ok !== "boolean") return;
        const { id: _id, engine: _e, mlCall: _c, late: _l, left: _f, kept, ...outcome } = m;
        if (kept === true && cell.keep) { this.keepOn(rw, cell, outcome as CellOutcome); return; }
        if (!outcome.broken) { this.finish(rw, cell, outcome as CellOutcome); return; }
        // The worker goes: a queued cell must not start on it, so the queue is set aside until it ends.
        const queue = rw.queue.splice(0);
        this.finish(rw, cell, outcome as CellOutcome);
        rw.queue.push(...queue);
        this.end(rw, "crashed");
    }

    /** The cell's script settled and its runtime lives: answer the script's step, and let the next script start beside it. */
    private keepOn(rw: RunWorker, cell: Cell, outcome: CellOutcome): void {
        const keep = cell.keep!;
        rw.cell = null;
        rw.kept.set(cell.id, cell);
        cell.cap = this.deps.setTimer(() => { if (rw.kept.get(cell.id) === cell) void this.cancel(rw, cell); }, Math.max(0, keep.capMs - (this.deps.now() - cell.bornAt)));
        cell.done({ ...outcome, kept: true });
        // Sent by a service worker that is gone by now: nobody holds its task.
        if (keep.from < this.newest) void this.cancel(rw, cell);
        rw.queue.shift()?.(rw);
    }

    /** A kept cell is over: its wire and its cap go, and its caller is told how it ended. */
    private drop(rw: RunWorker, cell: Cell, left: JsLeft): void {
        rw.kept.delete(cell.id);
        if (cell.cap != null) { this.deps.clearTimer(cell.cap); cell.cap = null; }
        if (cell.wire) this.deps.unbindWire(cell.wire, cell.id);
        cell.keep!.onLeft(left);
    }

    /** End a kept cell; resolves once nothing of it runs. Alone in the worker, the worker ends with it. */
    private cancel(rw: RunWorker, cell: Cell): Promise<void> {
        this.drop(rw, cell, { ok: false, stop: "cancelled", message: "", logs: cell.late, droppedLogChars: 0, broken: false });
        if (!rw.cell && !rw.kept.size && !rw.ending.size && !rw.queue.length) { this.pause(cell); this.end(rw, null); return Promise.resolve(); }
        return this.letGo(rw, cell);
    }

    /** Ask the worker to throw a cell's runtime away, its kill still armed; resolves when its engine stands still. */
    private letGo(rw: RunWorker, cell: Cell): Promise<void> {
        const waits = cell.runningSince == null && rw.cell !== cell;
        const gone = new Promise<void>((r) => rw.ending.set(cell.id, { cell, gone: r }));
        try { rw.w.postMessage({ id: cell.id, cancel: true }); } catch { /* the worker is gone: its end resolves it */ }
        return waits ? Promise.resolve() : gone;
    }

    /** The engine runs the cell: arm the kill for what is left of its running time. */
    private resume(rw: RunWorker, cell: Cell): void {
        if (cell.runningSince != null) return;
        cell.runningSince = this.deps.now();
        cell.kill = this.deps.setTimer(() => { if (this.holds(rw, cell) || rw.ending.has(cell.id)) this.end(rw, "kill", cell); }, Math.max(0, cell.left));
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
        if (!rw.ending.has(cell.id)) this.pause(cell);   // one being cancelled keeps its kill until the worker let it go
        rw.cell = null;
        if (cell.wire) this.deps.unbindWire(cell.wire, cell.id);
        cell.done(answer);
        const next = rw.queue.shift();
        if (next) next(rw);
        else this.rest(rw, cell.run);
    }

    /** With nothing left in the worker: it goes when its run's turn is over, and after `JS_IDLE_MS` otherwise. */
    private rest(rw: RunWorker, run: string): void {
        const empty = (): boolean => !rw.cell && !rw.queue.length && !rw.kept.size && !rw.ending.size;
        if (!empty() || rw.idle != null || this.runs.get(run) !== rw) return;
        if (rw.over) { this.end(rw, null); return; }
        rw.idle = this.deps.setTimer(() => { rw.idle = null; if (empty()) this.end(rw, null); }, this.bounds.idleMs);
    }

    /** End a worker. A cell in flight is answered by `why` (none: it was already answered), and every kept one is over; a
     *  queued cell starts on a fresh worker. `culprit`: the cell whose running time ended it (absent: the one in flight). */
    private end(rw: RunWorker, why: "kill" | "crashed" | null, culprit: Cell | null = rw.cell): void {
        const run = [...this.runs].find(([, v]) => v === rw)?.[0];
        if (run !== undefined) this.runs.delete(run);
        try { rw.w.terminate(); } catch { /* already gone */ }
        if (rw.idle != null) { this.deps.clearTimer(rw.idle); rw.idle = null; }
        const cell = rw.cell, queue = rw.queue.splice(0);
        for (const kept of [...rw.kept.values()]) {
            this.pause(kept);
            this.drop(rw, kept, why === "kill" && kept === culprit
                ? { ok: false, stop: "kill", message: JS_BOUND_TEXT.kill, logs: kept.late, droppedLogChars: 0, broken: true }
                : { ok: false, stop: "lost", message: "", logs: kept.late, droppedLogChars: 0, broken: true });
        }
        for (const e of [...rw.ending.values()]) { this.pause(e.cell); e.gone(); }
        rw.ending.clear();
        if (cell && why) {
            const answer: JsHostAnswer = why === "kill" && culprit === cell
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
