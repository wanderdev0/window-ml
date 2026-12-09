// crash-arm.mjs — what a bench task's `crashAt` needs from the harness: which tool calls count as PAGE calls, a watcher
// that fires the crash when the run's Nth page call starts, and the check that a build carries the arm it is run as.
//
// The design is notebooks/move-run/crash-arms/README.md (D5, rev 2). Pure but for `bundleHasHint` (reads one file), so
// the counting and the refusals are unit rows (tests/bench-crash.test.mjs) rather than trusted.

import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { builtinTools } from "../../../src/tools/tool-registry.ts";
import { CRASH_HINT } from "../../../src/sw/page-reachable.ts";

/**
 * The tools that act on the run's tab: every builtin of realm `page` but `chat_metadata` (the loop answers it, TABLESS_RUN
 * "As built, part 2"), plus `look` and `locate`, which are worker-realm but take their pixels from that tab. What
 * `crashAt` counts, and what the classifier's "page tool call" means.
 */
export const PAGE_TOOLS = new Set([...builtinTools().filter((d) => d.realm === "page" && d.name !== "chat_metadata").map((d) => d.name), "look", "locate"]);

/** The crash error's own words, as page-reachable.ts writes them: a tool result carrying it was answered by the crash. */
export const CRASH_ERROR_RE = /the page in this run's tab crashed: its renderer died/;

/** The arm B sentence (src/sw/page-reachable.ts), for the build check and the fixtures. */
export { CRASH_HINT };

/**
 * Whether `crashAt` is a value the harness can honour: a positive integer (the Nth page call, counted from 1).
 * @param {unknown} n
 */
export const validCrashAt = (n) => Number.isInteger(n) && /** @type {number} */ (n) >= 1;

/**
 * A watcher over a run's debug events: counts the page tool calls as they START (the loop's pending `agent-step`,
 * one per `seq`) and calls `fire` once, when the `crashAt`th starts, so the crash lands while that call is in flight
 * (rev 2: "when the run's 2nd page tool call reaches the page"; page-health.spec.mjs C2 is that path).
 * @param {number} crashAt
 * @param {(info: { seq: number, step: number, tool: string }) => void} fire
 * @returns {{ see: (ev: object) => void, fired: () => ({ seq: number, step: number, tool: string, at: number } | null), count: () => number }}
 */
export function crashWatcher(crashAt, fire) {
    const started = new Set();
    let firedAt = null;
    return {
        see(ev) {
            if (firedAt || ev?.kind !== "agent-step" || ev.pending !== true || !PAGE_TOOLS.has(ev.tool)) return;
            const key = ev.seq ?? `${ev.step}:${ev.tool}`;
            if (started.has(key)) return;   // the pending row is patched as output streams: one call, one count
            started.add(key);
            if (started.size === crashAt) {
                firedAt = { seq: ev.seq, step: ev.step, tool: ev.tool, at: Date.now() };
                fire(firedAt);
            }
        },
        fired: () => firedAt,
        count: () => started.size,
    };
}

/**
 * Whether the build in `dist` is arm B, read from the worker bundle that holds the crash error. Null when the bundle is
 * not there, does not hold the crash error, or does not show the folded flag (a build this check cannot judge).
 *
 * The sentence's own text is no sign of the arm: the core bundle is not minified, so `CRASH_HINT` stays in an arm A
 * build as an unused constant. What differs is the flag esbuild folds from the define, `var CRASH_HINT_ON = true;` or
 * `false;` (page-reachable.ts). A renamed or minified flag reads null, so the run is refused, never run as the wrong arm.
 * @param {string} dist
 * @returns {boolean | null}
 */
export function bundleHasHint(dist) {
    const file = path.join(dist, "background.js");
    if (!existsSync(file)) return null;
    const js = readFileSync(file, "utf8");
    if (!js.includes("its renderer died")) return null;
    // A line of its own: a dirty tree's build carries its diff as one escaped string (BUILD_DIFF), which can name the flag.
    const flags = [...js.matchAll(/^\s*var CRASH_HINT_ON = (true|false);$/gm)].map((m) => m[1]);
    if (flags.length !== 1) return null;
    return flags[0] === "true";
}

/**
 * Why a run with `crashAt` cannot be honoured, or null when it can: a console run (its loop lives in the page the crash
 * kills), a `crashAt` that is not a positive integer, an arm that is not stated, or a build that is not that arm.
 * @param {{ crashAt: unknown, crashHint: unknown, surface: string | null, dist: string }} cfg
 * @returns {string | null}
 */
export function crashRefusal({ crashAt, crashHint, surface, dist }) {
    if (!validCrashAt(crashAt)) return `\`crashAt\` must be a positive integer (the Nth page tool call), got ${JSON.stringify(crashAt)}`;
    if (!surface) return "`crashAt` needs a UI `surface`: a console run's loop lives in the page the crash kills";
    if (typeof crashHint !== "boolean") return "`crashAt` needs `crashHint` (true for arm B, false for arm A), so the build can be checked against the arm";
    const has = bundleHasHint(dist);
    if (has === null) return `the build in ${dist} has no crash error to check (no background.js, or one without page-reachable.ts's text)`;
    if (has !== crashHint) return `the build in ${dist} ${has ? "carries" : "lacks"} arm B's sentence, and the cell is arm ${crashHint ? "B" : "A"}: build it with --define __CRASH_ERROR_HINT__='"${crashHint ? "on" : "off"}"'`;
    return null;
}
