// replay.mjs — what makes two harness runs send the model the SAME prompt: a fixed time for its `Now:` line and a fixed
// port for the test site's URL (`runOnce`'s `replay`, observe's REPLAY).
//
// Only `new Date()` with no argument is fixed, which is how the page context reads the time. `Date.now()` stays real:
// every deadline, poll and timing in the extension and the pages is measured with it, and a stopped one never ends.

/** The time a replayed run is told, unless it names its own. */
export const REPLAY_NOW = "2026-01-15T12:00:00.000Z";

/** The test site's two ports in a replayed run. One replay at a time on a machine: a second finds them taken and is refused. */
export const REPLAY_PORTS = Object.freeze({ port: 45871, crossPort: 45872 });

/**
 * The fixed time `runOnce`'s `replay` asks for.
 * @param {boolean | string | null | undefined} replay true for {@link REPLAY_NOW}, or an ISO time; nothing or false for a live run
 * @returns {number | null} milliseconds since the epoch, or null for a live run
 */
export function replayTime(replay) {
    if (replay == null || replay === false) return null;
    const iso = replay === true ? REPLAY_NOW : replay;
    // With its zone: a time without one is read in the machine's own, so two machines would replay two times.
    const ms = typeof iso === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(iso) ? Date.parse(iso) : NaN;
    if (!Number.isFinite(ms)) throw new Error(`replay must be true or an ISO time with its zone (${REPLAY_NOW}), got ${JSON.stringify(replay)}`);
    return ms;
}

/**
 * REPLAY as `runOnce` takes it: unset, empty or 0 is a live run, 1 the default time, anything else the time itself.
 * @param {Record<string, string | undefined>} [env] the environment
 * @returns {boolean | string | null} the `replay` value, already checked
 */
export function replayFromEnv(env = process.env) {
    const raw = env.REPLAY;
    if (!raw || raw === "0") return null;
    const replay = raw === "1" ? true : raw;
    replayTime(replay);
    return replay;
}

/**
 * Make `new Date()` and `Date()` in this realm give one fixed time; `Date.now()` and `new Date(value)` are untouched.
 * Self-contained, since it is serialised into the page and the worker.
 * @param {number} ms the time
 */
export function fixNewDate(ms) {
    const Real = Date;
    globalThis.Date = new Proxy(Real, {
        construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [ms], newTarget),
        apply: () => new Real(ms).toString(),
    });
}

/**
 * Fix the time in a run's worker, now and after each restart, and in every document opened from here on.
 * @param {{ context: any, sw: any }} ext a launched extension
 * @param {number} ms the time
 */
export async function fixClock(ext, ms) {
    ext.context.on("serviceworker", (/** @type {any} */ sw) => { sw.evaluate(fixNewDate, ms).catch(() => {}); });
    await ext.sw.evaluate(fixNewDate, ms);
    await ext.context.addInitScript(fixNewDate, ms);
}
