// spend-queue.ts — the asyncio loop's JS queue, cut at the cancel's deadline so callbacks a cell queued cannot outlast its spend.

// Pyodide's loop (`pyodide.webloop`) gives every `call_soon`/`call_later` its own JS callback through
// `scheduleCallback`, in one FIFO, and with stack switching (JSPI) the Python behind each one is queued a second time
// (`callPyObjectMaybePromising` waits one `API.scheduleCallback` turn before it runs Python). The cancel's wakeup waits
// behind everything the cell queued, and a callback that is a builtin raises no line event, so the spend's trace
// deadline never sees it (PYTHON_CANCEL_GAPS.md pins 15 to 17). The lockdown puts this queue in both places: once the
// spend's deadline has passed, every entry queued before it is dropped in JS without entering Python. Entries queued
// after it run, and so does the cancel's own chain: its one-shot (`turn`), the wakeup that one-shot queues, and that
// wakeup's second turn. Each link is the FIRST entry queued while the one before it runs, never anything after it: a
// cell that gets code run inside the one-shot (a callback it added to the cancel's Future) only queues behind the wakeup. When the cancel returns (`done`) everything still queued is cut the same way: the cancel has
// cancelled every Handle by then, so a cut entry would only cost a trip into Python. What was cut still holds the cell's
// Python objects alive, so it is released in batches after the cancel (`sweep`), never on the spend's path.
//
// WHOSE WORK IT IS (docs/spec/ASYNC_CALLS.md "(b)", item 3): every step of the loop passes through here, so the queue also
// carries the cell's number. What is queued while cell N's code runs runs as cell N; a host answer runs its caller as the
// cell that made the call (`enter`). The number lives in this closure alone: approved code can rewrite whatever Python
// keeps, so nothing Python says is asked. With stack switching the Python behind an entry starts a few microtasks after
// the entry returned, so the number is not taken back at the return: it is cleared `CLEAR_TURNS` microtasks later, by
// when that Python has run to its next wait. Code that runs later than that with nobody saying whose it is has no number.
//
// WHAT A CELL LEFT (the same item): a cell whose Tasks outlive it is KEPT (`keep`), and a later cell's cancel cuts
// everything but what kept cells queued. A kept cell is over when nothing it queued is left and its code has stopped
// running (`quiet`); `drop` cuts what it queued, after which no code runs under its number again.

/** A webloop callback: a once-callable PyProxy wrapper, destroyed after it runs or when it is swept. */
type Callback = ((...a: unknown[]) => unknown) & { destroy?: () => void };

/** A queued entry: a webloop callback, or the second turn of a Python call holding a reference to `ptr`. */
type Entry = { run: () => void; cell: number; destroy?: () => void; ptr?: number; cb?: Callback };

/** The loop's queue under the lockdown, and the cancel's three calls into it. */
export type SpendQueue = {
    /** `webloop.scheduleCallback`'s replacement: queue `cb` after `ms` (0 = as soon as possible). */
    schedule(cb: Callback, ms?: number): void;
    /** `API.scheduleCallback`'s replacement: Pyodide's own turn before a Python call (`ptr` while one is starting). */
    hop(cb: () => void, ms?: number): void;
    /** Run `call` while the Python object `ptr` is being called: a turn it queues holds a reference to `ptr`. */
    calling<T>(ptr: number, call: () => T): T;
    /** The spend started: entries queued before `budgetS` seconds from now are cut once that time has passed. */
    mark(budgetS: number): void;
    /** Call `fn` (the cancel's one-shot, a PyProxy) after what is queued; what its call queues is never cut. */
    turn(fn: Callback): void;
    /** The cancel returned: cut everything still queued, and say how many entries the deadline cut (0 with no mark). */
    done(): number;
    /** Release what was cut, in batches off the spend's path; resolves when nothing is left. */
    sweep(): Promise<void>;
    /** How many cut entries are not released yet. */
    doomed(): number;
    /** Whether `fn` is a webloop callback the queue cut: it never runs, and the sweep destroys it. */
    isDoomed(fn: object): boolean;
    /** The code about to run, and what it queues, is cell `n`'s. */
    enter(n: number): void;
    /** The cell whose code runs now; 0 when nobody said whose it is. */
    cell(): number;
    /** Hear whose code runs now, each time it changes (0: nobody's). */
    telling(tell: (n: number) => void): void;
    /** How many entries cell `n` has queued and not yet run, its timers included. */
    open(n: number): number;
    /** Cell `n` goes on after its return: no cancel but its own cuts what it queued. `quiet` is called each time its code stopped with nothing queued. */
    keep(n: number, quiet: () => void): void;
    /** Cell `n` is over: cut what it still has queued, and say how many entries that was. */
    drop(n: number): number;
};

/** How many microtasks after an entry its cell's number is cleared. Pyodide takes up to 4 to start the Python behind one
 *  (a `run_sync` that resumes), measured on the pinned core. */
export const CLEAR_TURNS = 32;

/** How many cut entries one batch of the sweep releases before it yields. */
export const SWEEP_BATCH = 5000;

/**
 * Build the queue over Pyodide's own scheduler, captured at boot so no cell can reach it.
 * @param raw Pyodide's `scheduleCallback` (`py._api.scheduleCallback`)
 * @param decRef Pyodide's `_Py_DecRef`: releases the reference a cut second turn held
 * @param now the clock the deadline is read on, in ms
 * @param soon queues a microtask, captured at boot as `raw` is
 * @returns the queue
 */
export function makeSpendQueue(raw: (cb: () => void, ms?: number) => void, decRef: (ptr: number) => void, now: () => number = () => performance.now(), soon: (cb: () => void) => void = queueMicrotask): SpendQueue {
    let seq = 0;
    let pending = new Map<number, Entry>();   // state: plumbing — queued and not yet run, by sequence (ascending)
    const doomed: Map<number, Entry>[] = [];   // state: plumbing — what each cut took, waiting for the sweep
    let doomedN = 0;                           // how many entries `doomed` holds
    // Each webloop callback's sequence while it is queued, written when it is queued (on the cell's time, not the
    // spend's), so the cut stays one swap and the gate's revoke can still tell a cut callback: it has a sequence nothing holds.
    const queuedAt = new WeakMap<object, number>();   // state: plumbing — keyed by the callback, gone when it runs
    let deadline = 0;             // the running spend's deadline (ms on `now`); 0 when none is running
    let lateCut = -1;             // how many entries the running spend's deadline cut; -1 until it has
    let turning = false;          // while the cancel's one-shot runs and has queued nothing yet: what it queues next is the cancel's wakeup
    let waking = false;           // while that wakeup runs and has queued nothing yet: the second turn it queues next is the wakeup's own
    let callingPtr = 0;           // the Python object a call is starting for, while it queues its second turn
    let sweeping: Promise<void> | null = null;
    let owner = 0;                // the cell whose code runs now; 0 when nobody said
    let entered = 0;              // counts the entries, so an earlier one's clearing never takes a later one's number
    let tell: (n: number) => void = () => {};
    const kept = new Map<number, () => void>();   // state: plumbing — the cells that go on after their return, with who hears one fall quiet
    const counts = new Map<number, number>();     // state: plumbing — how many of `pending` are each cell's

    const count = (n: number, by: number): void => {
        const c = (counts.get(n) ?? 0) + by;
        if (c > 0) counts.set(n, c); else counts.delete(n);
    };
    // Cell `n`'s code has run to its next wait: a kept cell with nothing queued is said to be quiet.
    const left = (n: number): void => { if (n && n !== owner && !counts.has(n)) kept.get(n)?.(); };

    const enter = (n: number): void => {
        const before = owner;
        owner = n;
        if (n !== before) tell(n);
        const mine = ++entered;
        left(before);
        if (!n) return;
        let turns = CLEAR_TURNS;
        const turn = (): void => {
            if (mine !== entered) return;
            if (--turns > 0) { soon(turn); return; }
            owner = 0;
            tell(0);
            left(n);
        };
        soon(turn);
    };

    // Move to the sweep every queued entry `goes` names; they never run.
    const cutWhere = (goes: (cell: number) => boolean): number => {
        const taken = new Map<number, Entry>();
        for (const [s, e] of pending) if (goes(e.cell)) { taken.set(s, e); pending.delete(s); count(e.cell, -1); }
        if (taken.size) { doomed.push(taken); doomedN += taken.size; }
        return taken.size;
    };
    // The running cell's cancel: everything but what kept cells queued. With none kept it is one swap, whatever the flood.
    const cut = (): number => {
        if (kept.size) return cutWhere((c) => !kept.has(c));
        const n = pending.size;
        if (n) { doomed.push(pending); doomedN += n; pending = new Map(); counts.clear(); }
        return n;
    };
    const cutIfLate = () => {
        if (deadline && lateCut < 0 && now() > deadline) lateCut = cut();
    };
    // An entry of the cancel's own chain goes straight to Pyodide's queue, where no cut reaches it. Each link is
    // recognised only by the one before it, as the first thing it queues, never by anything the entry says about itself.
    const enqueue = (given: Omit<Entry, "cell">, ms: number, kind: "schedule" | "hop") => {
        const e: Entry = { ...given, cell: owner };
        if (kind === "schedule" && turning) {
            turning = false;
            raw(() => { enter(e.cell); waking = true; try { e.run(); } finally { waking = false; } }, ms);
            return;
        }
        if (kind === "hop" && waking) { waking = false; raw(() => { enter(e.cell); e.run(); }, ms); return; }
        cutIfLate();   // the cut takes what was queued before the deadline, never this entry
        const s = ++seq;
        pending.set(s, e);
        count(e.cell, 1);
        if (e.cb) queuedAt.set(e.cb, s);
        raw(() => {
            cutIfLate();
            const it = pending.get(s);
            if (it === undefined) return;
            pending.delete(s);
            count(it.cell, -1);
            if (it.cb) queuedAt.delete(it.cb);
            enter(it.cell);
            it.run();
        }, ms);
    };

    return {
        schedule(cb, ms = 0) {
            enqueue({ run: cb, destroy: () => cb.destroy?.(), cb }, ms, "schedule");
        },
        hop(cb, ms = 0) {
            enqueue(callingPtr ? { run: cb, ptr: callingPtr } : { run: cb }, ms, "hop");
        },
        calling(ptr, call) {
            const outer = callingPtr;
            callingPtr = ptr;
            try { return call(); } finally { callingPtr = outer; }
        },
        mark(budgetS) {
            deadline = now() + budgetS * 1000;
            lateCut = -1;
        },
        turn(fn) {
            const cell = owner;
            raw(() => {
                enter(cell);
                turning = true;
                try { fn(); } finally { turning = false; fn.destroy?.(); }
            }, 0);
        },
        done() {
            cutIfLate();
            const n = Math.max(lateCut, 0);
            deadline = 0;
            lateCut = -1;
            cut();
            return n;
        },
        sweep() {
            sweeping ??= new Promise<void>((resolve) => {
                const batch = () => {
                    let left = SWEEP_BATCH;
                    while (left > 0 && doomed.length) {
                        const m = doomed[0];
                        for (const [s, e] of m) {
                            if (left-- <= 0) break;
                            m.delete(s);
                            doomedN--;
                            try { if (e.ptr) decRef(e.ptr); else e.destroy?.(); } catch { /* released already */ }
                        }
                        if (!m.size) doomed.shift();
                    }
                    if (doomed.length) { raw(batch, 0); return; }
                    sweeping = null;
                    resolve();
                };
                raw(batch, 0);
            });
            return sweeping;
        },
        doomed: () => doomedN,
        isDoomed: (fn) => { const s = queuedAt.get(fn); return s !== undefined && !pending.has(s); },
        enter,
        cell: () => owner,
        telling(f) { tell = f; },
        open: (n) => counts.get(n) ?? 0,
        keep(n, quiet) { kept.set(n, quiet); },
        drop(n) {
            kept.delete(n);
            return cutWhere((c) => c === n);
        },
    };
}

let current: SpendQueue | null = null;   // state: plumbing — the realm's queue; one interpreter per realm (per-principal workers)

/**
 * Put the spend queue in both of Pyodide's scheduling places, once per realm. Called by the lockdown at boot, before
 * the cell gate (which wraps the same call entry points, outside this) and before any cell: the scheduler it wraps is
 * captured here, and nothing a cell can reach holds it after (`webloop` bound it at import, and the lockdown seals
 * `pyodide_js`).
 * @param py the booted Pyodide interpreter
 * @returns the queue
 */
export function installSpendQueue(py: any): SpendQueue {
    if (current) return current;
    const api = py._api;
    const M = py._module;
    const raw = api?.scheduleCallback;
    if (typeof raw !== "function" || typeof M?.callPyObjectMaybePromising !== "function" || typeof M?._Py_DecRef !== "function") {
        throw new Error("spend queue: this Pyodide lacks _api.scheduleCallback, callPyObjectMaybePromising or _Py_DecRef");
    }
    const q = makeSpendQueue(raw, (ptr) => M._Py_DecRef(ptr), undefined, queueMicrotask.bind(globalThis));
    py.globals.set("_ml_spend_schedule", q.schedule);
    py.runPython("import pyodide.webloop as _ml_w\n_ml_w.scheduleCallback = globals().pop('_ml_spend_schedule')\ndel _ml_w");
    api.scheduleCallback = q.hop;
    const call = M.callPyObjectMaybePromising;
    M.callPyObjectMaybePromising = function (this: unknown, ptr: number, args: unknown[]) { return q.calling(ptr, () => call.call(this, ptr, args)); };
    current = q;
    return q;
}

/**
 * Release what the last spend cut; a no-op without the queue. The worker awaits it before the next cell runs: until it
 * is done, what was cut keeps the cell's contexts where `gc.get_objects()` finds them.
 * @returns whether there was anything to release, once it is released
 */
export async function spendSweep(): Promise<boolean> {
    if (!current?.doomed()) return false;
    await current.sweep();
    return true;
}

/**
 * Say that the code about to run is cell `n`'s: right before a cell's script starts, or a call is handed its answer. A no-op without the queue.
 * @param n the cell's number, the id of the message that asked for it
 */
export function enterCell(n: number): void {
    current?.enter(n);
}

/**
 * The cell whose code runs now.
 * @returns its number, 0 when nobody said whose the code is, null in a realm without the queue
 */
export function cellNow(): number | null {
    return current ? current.cell() : null;
}

/**
 * Hear whose code runs, each time it changes. A no-op without the queue.
 * @param tell is given the cell's number, 0 when it is nobody's
 */
export function tellCell(tell: (n: number) => void): void {
    current?.telling(tell);
}
