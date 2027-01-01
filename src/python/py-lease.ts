// py-lease.ts — how long a worker-hosted run's python_exec cell runs attached before it detaches into a task, how long a
// detached cell may run, and how long an interrupt is given before the sandbox is killed (docs/spec/ASYNC_CALLS.md, mode 1).

// Every number here is a PLACEHOLDER under the spec's rule 1: the lease's value is a bench question, so a bench cell sets
// it with the build define `__PY_LEASE_MS__`, as `__SH_LEASE_MS__` does the shell's. The 15 s default is the point where a
// cell used to be killed, so nothing changes for a cell that ends inside it. Pure: the offscreen document and the service
// worker both import it.

/** The lease a bench cell builds in (build.mjs `--define __PY_LEASE_MS__=…`); undefined when nothing defined it. */
declare const __PY_LEASE_MS__: number | undefined;

/** How long a worker-hosted run's cell runs attached, from the moment it starts, before it detaches into a task. A
 *  placeholder (rule 1); the bench varies it per cell through `__PY_LEASE_MS__`. */
export const PY_LEASE_MS = typeof __PY_LEASE_MS__ === "number" ? __PY_LEASE_MS__ : 15_000;   // state: fixed

/** The ceiling a bench cell builds in (build.mjs `--define __PY_DETACHED_MAX_MS__=…`); undefined when nothing defined it. */
declare const __PY_DETACHED_MAX_MS__: number | undefined;

/**
 * The CEILING on how long a detached cell may run before the sandbox kills it: 60 minutes. The person's cap
 * (`detachedTaskMaxMin`, DevTools Settings, 1..60) is what the worker sends with a leased cell, and the offscreen document
 * clamps it to this. The old 5 minute bound came from the service worker that waits on the cell's pending reply being
 * killed somewhere between 345 s and 390 s after the cell was sent (docs/spec/ASYNC_CALLS.md has the table); the result no
 * longer depends on that reply, since the offscreen document tells the cell's end by its own message (`PY_DONE`) and keeps
 * the result for a worker that was evicted meanwhile to fetch (`PY_RESULT`). A placeholder under rule 1.
 */
export const PY_DETACHED_MAX_MS = typeof __PY_DETACHED_MAX_MS__ === "number" ? __PY_DETACHED_MAX_MS__ : 60 * 60_000;   // state: fixed

/**
 * The cap a detached task runs under, in ms, from the worker's word: a finite number in (0, PY_DETACHED_MAX_MS], else the
 * ceiling. The offscreen document applies it to what a message carried.
 * @param v what the message (or the setting, in minutes times 60 000) said
 */
export function clampDetachedMs(v: unknown): number {
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), PY_DETACHED_MAX_MS) : PY_DETACHED_MAX_MS;
}

/** The longest a cell runs attached, whatever its `expect_ms`: 150 s. It was half the detached ceiling when that was 5
 *  minutes; the ceiling is now 60, and a lease that long would hold the call (and the service worker's pending reply) open
 *  for as long, so it stays where it was. Never past half the ceiling a bench build defines: a lease at the ceiling would
 *  never detach, the sandbox kills the cell when the ceiling ends. */
export const PY_LEASE_MAX_MS = Math.min(150_000, Math.floor(PY_DETACHED_MAX_MS / 2));   // state: fixed

/** How long a cancelled or stopped cell is given to answer its interrupt (`KeyboardInterrupt`) before its sandbox is
 *  killed: a Python loop answers in about 3 ms, a call inside C not until it returns. A placeholder, as the bench's
 *  Stop bound is (offscreen.ts `BENCH_STOP_KILL_MS`). */
export const PY_INTERRUPT_KILL_MS = 1000;

/**
 * The grace the bench's Stop waits before it restarts the worker: `defaultMs`, LENGTHENED only.
 *
 * The override is a TEST seam (`offscreen.ts` reads `ml_bench_stop_grace_ms` from `chrome.storage.session`, which a page
 * cannot write): a CI shard can starve the worker for longer than a second, and an interrupt that would land at once on
 * a person's machine takes longer than the shipped bound there. It never SHORTENS the grace, so no value can make the
 * bench give up sooner than the product does, and a value that is not a number is ignored.
 * @param defaultMs the shipped bound (`offscreen.ts` `BENCH_STOP_KILL_MS`)
 * @param override what the test seam holds, if anything
 */
export const benchStopGraceMs = (defaultMs: number, override: unknown): number =>
    (typeof override === "number" && Number.isFinite(override) && override > defaultMs ? override : defaultMs);

/** The most output a detached cell keeps for `task tail`, in characters: the last of it, never all of it. A placeholder. */
export const PY_TAIL_RING_CHARS = 64 * 1024;

/**
 * Append a chunk to a bounded tail, keeping only its last `max` characters (cut at a line start when one is near).
 * @param ring the tail so far
 * @param chunk what was printed
 * @param max the bound
 */
export function ringAppend(ring: string, chunk: string, max = PY_TAIL_RING_CHARS): string {
    const s = ring + chunk;
    if (s.length <= max) return s;
    const cut = s.slice(s.length - max);
    const nl = cut.indexOf("\n");
    return nl >= 0 && nl < 200 ? cut.slice(nl + 1) : cut;
}

/** What the cell's sandbox says a cancel did: the interrupt landed and the names are kept, or the sandbox was killed
 *  and they are lost, or the cell had already ended, or it had not started and now never does. */
export type CellCancel = "interrupted" | "killed" | "ended" | "unstarted";

/** The error of a cell cancelled before its own code ran. */
export const CELL_DROPPED = "Cancelled before it started: nothing of it ran.";

/** Why a kill happened, as the offscreen document could read it from the interrupt channel AT KILL TIME: the
 *  interpreter never looked at the interrupt (a C call held the thread — the flag still held 2), it looked and the cell
 *  KEPT RUNNING (the flag had been read to 0: the KeyboardInterrupt was raised and caught by the cell's own `except`,
 *  or the script's SIGINT handling is SIG_IGN/default/a handler that returns without raising, signalmodule.c:1898 — the
 *  flag cannot tell those two apart), or there was no channel to look at (a world without SharedArrayBuffer, where the
 *  kill is the only cancel there is). */
export type CellCancelWhy = "unread" | "kept-running" | "no-channel";

/** The sandbox's whole answer to a cancel: how it ended, and, for a kill, why. `why` is absent only when the
 *  sandbox did not say (an older answer, a test stand-in, or a cancel that was not a kill). */
export type CellCancelAnswer = { how: CellCancel; why?: CellCancelWhy; kept?: KeptNames };

/** Which of the run's names an interrupted cell left: `all`, its own included (an approved cell writes the run's names as
 *  it goes, and a cell that still finished handed its own over), or `earlier` (a cell run unasked works on a copy, handed
 *  over only when it finishes). Absent when the sandbox did not say. */
export type KeptNames = "all" | "earlier";

/** What an interrupted cell left of the run's names, as the model reads it wherever a stop is reported. */
const KEPT_NAMES: Record<KeptNames | "unknown", string> = {
    all: "this run's names are kept, including those this cell had set.",
    earlier: "this run's earlier names are kept, not those this cell set.",
    unknown: "this run's earlier names are kept; those this cell set may not be.",
};

/**
 * The sentence on names for a cancel whose interrupt landed, or null for any other end (each has its own words).
 * @param a the sandbox's answer
 */
export function keptNamesText(a: CellCancelAnswer): string | null {
    return a.how === "interrupted" ? KEPT_NAMES[a.kept ?? "unknown"] : null;
}

/**
 * The knob's value as minutes: a finite number from 1 to 60, rounded down, else the ceiling.
 * @param v what the setting holds
 */
export function capMinutes(v: unknown): number {
    const n = typeof v === "number" ? Math.floor(v) : NaN;
    return Number.isFinite(n) && n >= 1 && n <= 60 ? n : 60;
}

// Hard wall-clock cap. A runaway SYNCHRONOUS run (an infinite loop, an accidental O(n³) over a
// big image) can't be interrupted cooperatively — a tight Python/WASM loop never yields to a
// message. The worker migration makes the kill trivial and total: terminate() nukes the whole
// WASM instance, then the next call respawns a fresh one. Rare enough that paying re-init on the
// next run is fine.
export const PY_TIMEOUT_MS = 15000;   // state: fixed

/**
 * How long after it starts the offscreen document kills a cell: a leased cell at the person's cap as `clampDetachedMs`
 * reads it, any other at {@link PY_TIMEOUT_MS}, and a bench cell that asked for no timeout never.
 * @param leased whether the cell is a worker-hosted run's leased cell
 * @param detachedMaxMs the cap the worker sent with a leased cell
 * @param noTimeout the bench's own run with no watchdog
 * @returns the limit in ms, or undefined when nothing kills it on a clock
 */
export function cellLimitMs(leased: boolean, detachedMaxMs: unknown, noTimeout: boolean): number | undefined {
    return noTimeout ? undefined : leased ? clampDetachedMs(detachedMaxMs) : PY_TIMEOUT_MS;
}
