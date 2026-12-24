// stop.mjs — what a sweep does when it is told to stop (SIGTERM, SIGHUP or SIGINT): end, soon, without recording the
// runs it cut short.
//
// Playwright answers SIGTERM and SIGHUP by closing every browser it launched and does NOT exit, and its listener also
// takes away Node's default exit. So without this a signalled sweep lost its running cells' browsers, saved those runs
// as failures of the model, and went on to the next cell. Its SIGINT listener does exit, before the report is written, so
// the bench's launches turn that one off (`handleSIGINT: false`).

import os from "node:os";

/** How long the running cells get to unwind after the signal; what has not ended by then is left behind. */
export const SETTLE_MS = 3_000;

/** The whole stop, signal to exit. Under the test queue's 30 s between SIGTERM and SIGKILL (KILL_GRACE_MS). */
export const STOP_DEADLINE_MS = 20_000;

/** The exit status a shell gives a process ended by `signal` (143 for SIGTERM). */
export const stopExit = (/** @type {NodeJS.Signals} */ signal) => 128 + os.constants.signals[signal];

/**
 * Listen for a stop signal. Install it BEFORE the first browser launches: listeners run in order, so `stopped()` is then
 * already set when Playwright closes the browsers and the cut runs come back as errors.
 *
 * `stopped()` is the signal's name, or null; `onStop` is called once with it. `race(work)` resolves with `work`, or
 * SETTLE_MS after the signal when `work` has not ended by then. A second signal, or the deadline, exits at once.
 * @param {{ onStop?: (signal: string) => void, proc?: NodeJS.EventEmitter, exit?: (code: number) => void, settleMs?: number, deadlineMs?: number }} [opts]
 */
export function listenForStop({ onStop, proc = process, exit = (code) => process.exit(code), settleMs = SETTLE_MS, deadlineMs = STOP_DEADLINE_MS } = {}) {
    /** @type {NodeJS.Signals | null} */
    let signal = null;
    /** @type {(v?: unknown) => void} */
    let settled = () => {};
    const cut = new Promise((resolve) => { settled = resolve; });
    const heard = (/** @type {NodeJS.Signals} */ s) => {
        if (signal) { exit(stopExit(s)); return; }
        signal = s;
        setTimeout(settled, settleMs).unref?.();
        setTimeout(() => exit(stopExit(s)), deadlineMs).unref?.();
        onStop?.(s);
    };
    for (const s of /** @type {const} */ (["SIGTERM", "SIGHUP", "SIGINT"])) proc.on(s, () => heard(s));
    return { stopped: () => signal, race: (/** @type {Promise<unknown>} */ work) => Promise.race([work, cut]) };
}
