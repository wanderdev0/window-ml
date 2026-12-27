// test-slot-place.mjs — where a waiting full unit suite should run: the estimated finish per handler, and the choice.
//
// Pure: no clock, no file and no request of its own. test-slot.mjs reads the queue and the box's counts, asks here, and
// holds or starts the run. Estimates decide only the place of a run; no verdict rests on them.

/**
 * What each handler costs before and after the run itself, in ms. `setup` is the box's fresh workspace; `poll` is half
 * its 15 s status interval, the mean delay before a finished run is seen. `run` is the duration used while the handler
 * has no record of that command shape.
 */
export const HANDLERS = Object.freeze({
    laptop: Object.freeze({ setup: 0, poll: 0, run: 1_500_000 }),
    box: Object.freeze({ setup: 20_000, poll: 7_500, run: 900_000 }),
});
/** A waiting run changes its handler only for a finish earlier by more than this. */
export const MOVE_MARGIN_MS = 120_000;
/** How many of a handler's last durations its estimate is the median of. */
export const DURATIONS_USED = 5;
/** The least a running job still counts for, as a share of its estimate, once it is past it. */
export const OVERRUN_SHARE = 0.1;

const median = (xs) => { const s = [...xs].sort((a, b) => a - b), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

/** How long a run takes on `handler`: the median of its last recorded `durations` (oldest first), else its default. */
export function durationOn(handler, durations = []) {
    const last = durations.filter((d) => Number.isFinite(d) && d > 0).slice(-DURATIONS_USED);
    return last.length ? median(last) : HANDLERS[handler].run;
}

/** What is left of a running job: its estimate less the time it has run, never under OVERRUN_SHARE of the estimate. */
export const remaining = (estimate, elapsed) => Math.max(estimate - elapsed, OVERRUN_SHARE * estimate);

/**
 * How long a new job waits for one of `slots`: `running` holds what is left of each running job, `ahead` the estimates
 * of the jobs waiting before it, first in first out. It counts slots only; a wait for the laptop's memory or workers is
 * added by the caller (test-slot.mjs `placeWaiting`).
 */
export function slotWait(slots, running = [], ahead = []) {
    const free = Array.from({ length: Math.max(1, slots) }, () => 0);
    const take = (ms) => { free.sort((a, b) => a - b); const at = free[0]; free[0] = at + ms; return at; };
    // More running jobs than slots (a run started past the limit) queue behind each other here.
    for (const ms of [...running].sort((a, b) => a - b)) take(ms);
    for (const ms of ahead) take(ms);
    return Math.min(...free);
}

/** The estimated time until a run's result is known on `handler`, in ms from now. */
export const finishOn = (handler, { wait = 0, durations = [] } = {}) =>
    wait + HANDLERS[handler].setup + durationOn(handler, durations) + HANDLERS[handler].poll;

/**
 * The handler for a waiting run. `estimates` maps each handler that may take it now to its finish (ms from now); a
 * handler that is off, silent or not allowed is absent. The run stays where it is (`current`, the laptop at first)
 * unless another handler beats that by more than the margin; if `current` is no longer offered, the earliest wins and a
 * tie goes to the laptop.
 */
export function choose(estimates, current = "laptop", margin = MOVE_MARGIN_MS) {
    const names = Object.keys(estimates).filter((n) => Number.isFinite(estimates[n]));
    if (!names.length) return "laptop";
    const best = names.reduce((a, b) => (estimates[b] < estimates[a] || (estimates[b] === estimates[a] && b === "laptop") ? b : a));
    if (!names.includes(current)) return best;
    return estimates[current] - estimates[best] > margin ? best : current;
}
