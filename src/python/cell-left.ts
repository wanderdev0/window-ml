// cell-left.ts — the cells whose Python work runs on after their return: which may, whose a print is, and when each is over.

// docs/spec/ASYNC_CALLS.md "(b)", item 3. A cell is known by its number, which the loop's queue carries (spend-queue.ts). The
// harness in Python (lockdown.ts `_ml_make_left`) asks at the cell's end whether it may leave its Tasks (`keeping`), says
// when its last Task ended (`last`) and offers each print (`said`). What decides is the queue and the open `ml` calls: a cell
// is over when its last Task ended, or when nothing it queued is left and no call of it waits. Ending it drops what it
// queued and revokes what it handed to JavaScript, after which no code runs under its number.

import type { CellGate } from "./cell-gate";
import type { SpendQueue } from "./spend-queue";

/** How many cells of a run may leave work running at once. */
export const PY_LEFT_MAX = 4;

/** When a cancel asks a cell's Tasks to stop, in ms from the one before; past the last, what it still has queued is dropped. */
export const LEFT_CANCEL_ROUNDS = [0, 0, 10, 50, 100, 200, 300, 300] as const;

// The interrupt channel's slots, as the offscreen document makes it (`ensureWorker`). Only the first is the interpreter's.
/** 2: an interrupt is pending. */
export const INT_SIGNAL = 0;
/** 1: the cell it was meant for ended without taking it. */
export const INT_ENDED = 1;
/** The cell a pending interrupt is meant for, 0 for whichever runs. */
export const INT_AIM = 2;
/** The cell whose code runs now, 0 for nobody's. */
export const INT_RUNNING = 3;
/** Which cells may not start: the newest cell dropped before its start, or minus the newest that started. */
export const INT_START = 4;
/** How many slots there are. */
export const INT_SLOTS = 5;

/**
 * The worker's word that a cell starts, asked right before its own code. A cell's number only grows and a run has one cell
 * waiting at a time, so every cell up to a dropped one is over or dropped.
 * @returns false when the document dropped it first: nothing of it may run
 */
export function claimStart(slots: Int32Array, id: number): boolean {
    const was = Atomics.load(slots, INT_START);
    return was < id && Atomics.compareExchange(slots, INT_START, was, -id) === was;
}

/**
 * The document's word that a posted cell may not start. It needs no answer from the worker, whose thread another cell's
 * work may hold.
 * @returns false when the cell has started: it is interrupted instead
 */
export function dropUnstarted(slots: Int32Array, id: number): boolean {
    const was = Atomics.load(slots, INT_START);
    return was !== -id && Atomics.compareExchange(slots, INT_START, was, id) === was;
}

/** The longest error text a cell's end carries. */
const ERROR_MAX = 4000;

/** How a cell's work ended: how many of its Tasks still wait for something only a later cell can give, the first error nobody awaited, and whether it was cancelled. */
export interface LeftEnd { waiting: number; error: string; cancelled?: true }

/** What the worker supplies. */
export interface LeftHost {
    /** Whether an `ml` call of cell `n` waits for its answer. */
    waiting(n: number): boolean;
    /** Serve no more calls of cell `n`. */
    shut(n: number): void;
    /** Cell `n` printed this after its return. */
    said(n: number, text: string): void;
    /** Cell `n` is over. */
    over(n: number, end: LeftEnd): void;
    /** The cell an interrupt now pending is meant for, 0 for whichever runs. */
    aim(): number;
    /** The cell whose script runs, 0 between cells. */
    now(): number;
    /** The interrupt is dealt with: the cell it was meant for took it, or is over. */
    taken(): void;
    /** Another cell's code met the interrupt meant for cell `n`: it is set again. */
    again(n: number): void;
}

/** A Python function of the harness's, held as a proxy. */
type Held = ((...a: unknown[]) => any) & { destroy?: () => void };

/** One cell that runs on. */
interface Left { close?: Held; stop?: Held; last?: boolean; looking?: boolean; cancelled?: boolean; unasked?: boolean; ending?: Promise<void> }

/** The book of the cells that run on. */
export interface LeftCells {
    /** Who hears of them; without one no cell may leave anything. */
    serve(host: LeftHost): void;
    /** Cell `n` may leave its Tasks running when it returns. */
    allow(n: number): void;
    /** Cell `n` returned: whether its work was refused because the run keeps enough already. */
    settled(n: number): boolean;
    /** The harness's two calls into cell `n`, once its script returned. */
    hold(n: number, close: Held, stop: Held): void;
    /** End cell `n`: no call of it is served, its Tasks are asked to stop a counted number of times, and the rest is dropped. */
    cancel(n: number): Promise<void>;
    /** The cells that run on. */
    running(): number[];
    /** From Python: whether the running cell may leave its `tasks` unfinished Tasks (0: none of its own, but it woke one). */
    keeping(tasks: number): boolean;
    /** From Python: the running cell's last Task ended. */
    last(): void;
    /** From Python: a print; true when it was a cell's that runs on. */
    said(text: string): boolean;
    /** From Python: what the pending interrupt is to the code that runs: 0 another cell's, 1 its own, 2 its own and the code is
     *  work that runs on. With only the `loop`'s own code on the stack it is 0, and the interrupt is set again. */
    aimed(loop: boolean): 0 | 1 | 2;
}

/**
 * Build the book.
 * @param queue the loop's queue, which says whose code runs and what each cell has queued
 * @param gate what each cell handed to JavaScript
 * @param later runs a function as an event-loop task of its own
 */
export function makeLeftCells(queue: Pick<SpendQueue, "cell" | "enter" | "open" | "keep" | "drop">, gate: Pick<CellGate, "keep" | "drop">, later: (f: () => void, ms: number) => void): LeftCells {
    const cells = new Map<number, Left>();   // state: python.left-cells — the cells that run on; gone with the worker
    const allowed = new Set<number>();       // state: plumbing — the running cell, while it may leave something
    const many = new Set<number>();          // state: plumbing — the running cell, when the run kept enough already
    let host: LeftHost | null = null;

    const end = (n: number, c: Left): void => {
        if (cells.get(n) !== c || !c.close) return;
        let waiting = 0, error = "";
        host!.shut(n);
        try {
            const r = c.close();
            try { const [w, e] = r.toJs(); waiting = Number(w) || 0; error = String(e ?? "").slice(0, ERROR_MAX); } finally { r.destroy?.(); }
        } catch (e) { error = String((e as Error)?.message ?? e).slice(0, ERROR_MAX); }
        cells.delete(n);
        queue.drop(n);
        // Before the gate's revoke, which points every proxy of the cell's at a callable that does nothing.
        c.close.destroy?.();
        c.stop?.destroy?.();
        gate.drop(n);
        host!.over(n, { waiting, error, ...(c.cancelled ? { cancelled: true as const } : {}) });
    };
    // Never in the middle of a step: the queue calls this while another cell's code is about to run.
    const look = (n: number): void => {
        const c = cells.get(n);
        if (!c || c.looking || c.cancelled) return;
        c.looking = true;
        later(() => {
            c.looking = false;
            if (c.cancelled || !c.close) return;   // `hold` looks again
            if (c.last || (!queue.open(n) && !host!.waiting(n) && queue.cell() !== n)) end(n, c);
        }, 0);
    };
    const stopAll = async (n: number, c: Left): Promise<void> => {
        c.cancelled = true;
        host!.shut(n);
        for (const ms of LEFT_CANCEL_ROUNDS) {
            await new Promise<void>((r) => later(r, ms));
            queue.enter(n);   // what the cancel queues is the cell's
            let live = 1;
            try { live = Number(c.stop!()) || 0; } catch { /* asked again in the next round */ }
            if (!live) break;
        }
        end(n, c);
    };
    const book: LeftCells = {
        serve(h) { host = h; },
        allow(n) { allowed.add(n); },
        settled(n) {
            allowed.delete(n);
            // Its script never handed over the two calls, so nobody could end it: cut now.
            if (cells.has(n) && !cells.get(n)!.close) { cells.delete(n); queue.drop(n); gate.drop(n); }
            return many.delete(n);
        },
        hold(n, close, stop) {
            const c = cells.get(n);
            if (!c) { close.destroy?.(); stop.destroy?.(); return; }
            c.close = close;
            c.stop = stop;
            if (c.unasked) { void book.cancel(n); return; }
            look(n);
        },
        cancel(n) {
            const c = cells.get(n);
            if (!c) return Promise.resolve();
            if (!c.stop) { c.unasked = true; return Promise.resolve(); }   // its script has not returned yet: `hold` asks
            return c.ending ??= stopAll(n, c);
        },
        running: () => [...cells.keys()],
        keeping(tasks) {
            const n = queue.cell();
            if (!n || !host || !allowed.has(n)) return false;
            // Tasks that wait for nothing of the cell's own would end the row as it is made: they are cancelled with the cell.
            if (!queue.open(n) && !(tasks && host.waiting(n))) return false;
            if (cells.size >= PY_LEFT_MAX) { many.add(n); return false; }
            cells.set(n, {});
            queue.keep(n, () => look(n));
            gate.keep(n);
            return true;
        },
        last() {
            const n = queue.cell(), c = cells.get(n);
            if (!c) return;
            c.last = true;
            look(n);
        },
        said(text) {
            const n = queue.cell();
            if (!cells.has(n)) return false;
            host!.said(n, String(text));
            return true;
        },
        aimed(loop) {
            const at = host?.aim() ?? 0;
            // With nothing left running there is one cell, and its own code runs without a number here and there.
            if (!at) return 1;
            if (!cells.has(at) && at !== host!.now()) { host!.taken(); return 0; }   // it came as its cell ended
            if (!loop && !cells.size) return 1;
            if (!loop && at === queue.cell()) { host!.taken(); return cells.has(at) ? 2 : 1; }
            later(() => host!.again(at), 0);
            return 0;
        },
    };
    return book;
}

let current: LeftCells | null = null;   // state: plumbing — the realm's book; one interpreter per realm (per-principal workers)

/**
 * Build the realm's book, once. Called by the lockdown at boot, after the queue and the gate.
 * @returns the book
 */
export function installLeftCells(queue: SpendQueue, gate: CellGate): LeftCells {
    const after = setTimeout;
    return current ??= makeLeftCells(queue, gate, (f, ms) => { after(f, ms); });
}

/** The realm's book, null in a realm without the lockdown. */
export const leftCells = (): LeftCells | null => current;
