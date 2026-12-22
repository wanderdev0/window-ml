// crash-arm.mjs — what a bench task's `crashAt` needs from the harness: which tool calls count as PAGE calls, the arm that
// crashes the tab AT THE PAGE on its Nth page call (holding that call there), a watcher that counts page calls from the
// run's events, and the check that a build carries the arm it is run as.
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
 * one per `seq`) and calls `fire` once, when the `crashAt`th starts. It does not crash the tab: the events reach the
 * harness late and in batches (through the page, at times after the run's last call), so a crash fired from them lands
 * after the call, or never. `armPageCrash` crashes at the page; run-once keeps this count beside the page's (`eventCalls`).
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
 * The listener the harness adds beside the content script's own, in each of the run's isolated worlds (CDP
 * `Runtime.evaluate`). It sees every worker→page message after the content script has relayed it to the main world, and
 * reports each `RUN_TOOL_IN_PAGE` through the `__crashArmSeen` binding. On the request that is the run's `at`th page call
 * it stops at `debugger;` in the next task: the page cannot answer that call while the harness crashes the renderer. Source text, not a
 * function, because it runs in the page.
 * @param {number} at the page call to crash on
 * @param {number} seen page calls already counted (in the documents before this one)
 * @param {boolean} record report every request's shape, not only the counted ones (the probe that fixed `pageCallCounter`)
 */
export const pageCrashListener = (at, seen, record) => `(() => {
    if (globalThis.__crashArm) return "already";
    const arm = globalThis.__crashArm = { at: ${Number(at)}, n: ${Number(seen)}, held: false };
    const counted = (${pageCallCounter.toString()})(${JSON.stringify([...PAGE_TOOLS])});
    chrome.runtime.onMessage.addListener((m) => {
        if (!m || m.type !== "RUN_TOOL_IN_PAGE") return;
        const p = m.payload || {};
        const count = counted(p);
        if (count) arm.n += 1;
        if (count || ${record ? "true" : "false"}) globalThis.__crashArmSeen(JSON.stringify({ n: count ? arm.n : null, name: p.name ?? null, keys: Object.keys(p).filter((k) => p[k] !== undefined && p[k] !== false).sort() }));
        // Held in the NEXT task, not in this dispatch: the content script has handed the call to the page and the worker's
        // send waits for its answer, which comes back as a later task than this pause, so it never arrives.
        if (count && arm.n === arm.at && !arm.held) { arm.held = true; setTimeout(() => { debugger; }, 0); }
    });
    return "armed";
})()`;

/**
 * A counter over the `RUN_TOOL_IN_PAGE` requests a tab receives, in arrival order: each call returns true when that
 * request STARTS a page tool call, the thing `crashAt` counts. What one call sends was read off the built extension (a
 * fake run calling every page tool, the fixtures in tests/bench-crash.test.mjs):
 *  - most tools: a preview (`renderOnly`), for click and type a `precheck`, then the call itself, which is counted;
 *  - exec: a read-only try (`readonlyTry`), which IS the call when the script is read-only and is counted; a script that
 *    is not sends the call itself next, the same call, not counted again;
 *  - look and locate: a preview, then `geometry` requests with no tool name: the first is counted, the rest are the same call;
 *  - never counted: a preview, a pre-check, a verify, a worker tool's read of the page (`pageRead`, `answerSelect`), the
 *    turn's `finish`. A call refused before it reaches the page (a pre-check that fails) sends nothing to count.
 * Self-contained: it is also sent into the page as source.
 * @param {string[]} tools the page tools (`PAGE_TOOLS`)
 * @returns {(p: Record<string, any>) => boolean}
 */
export function pageCallCounter(tools) {
    let after = null;   // "try": an exec read-only try was the last request; "geometry": a geometry request was
    return (p) => {
        const prev = after;
        after = null;
        if (!p) return false;
        if (p.geometry && p.name == null) { after = "geometry"; return prev !== "geometry"; }
        if (typeof p.name !== "string" || !tools.includes(p.name)) return false;
        if (p.renderOnly || p.precheck || p.finish || p.verifyAt || p.verifyViewport || p.verifyText || p.verifyPipe || p.verifyElement || p.verifyFocus || p.pageRead || p.answerSelect) return false;
        if (p.name === "exec" && p.readonlyTry) { after = "try"; return true; }
        if (p.name === "exec" && prev === "try") return false;
        return true;
    };
}

/**
 * Crash the run's tab on its `crashAt`th page tool call, at the page: the call is held there until `Page.crash` settles,
 * so the crash point is the call index alone, whatever the model's or the event stream's timing. The worker's send of
 * that call then loses its channel, which is the crash error's path (delegate-send.ts `crashedAfter`).
 *
 * A crash that does not take (the `Page.crash` send fails, or the page has not crashed 5 s after it) is a HARNESS
 * fault: `fault()` says why, the held call is released, and the run's record must fail rather than read as a run that
 * never met the crash.
 * @param {import("playwright").Page} page the run's tab
 * @param {{ crashAt: number, log?: (s: string) => void, record?: boolean, crash?: (cdp: any) => Promise<unknown> }} opts
 *   `crash` replaces the `Page.crash` send (the fault row); `record` reports every request's shape
 */
export async function armPageCrash(page, { crashAt, log = () => {}, record = false, crash = (cdp) => cdp.send("Page.crash") }) {
    const cdp = await page.context().newCDPSession(page);
    const seen = [];
    let calls = 0;
    let firedAt = null;
    let fault = null;
    const armed = new Set();
    cdp.on("Runtime.bindingCalled", (e) => {
        if (e.name !== "__crashArmSeen") return;
        try {
            const s = JSON.parse(e.payload);
            seen.push(s);
            if (s.n != null) calls = Math.max(calls, s.n);
        } catch { /* not ours */ }
    });
    const install = async (ctx) => {
        // The content script's world in the TOP frame only: a send with no frame id reaches every frame's listeners.
        if (!ctx.origin?.startsWith("chrome-extension://") || ctx.auxData?.type !== "isolated" || armed.has(ctx.id)) return;
        const top = await cdp.send("Page.getFrameTree").then((t) => t.frameTree.frame.id, () => null);
        if (top && ctx.auxData.frameId !== top) return;
        armed.add(ctx.id);
        await cdp.send("Runtime.addBinding", { name: "__crashArmSeen", executionContextName: ctx.name }).catch(() => {});
        const r = await cdp.send("Runtime.evaluate", { expression: pageCrashListener(crashAt, calls, record), contextId: ctx.id, returnByValue: true }).catch((e) => ({ error: e }));
        if (r?.error || r?.exceptionDetails) log(`  crash arm: not installed in ${ctx.name} (${r.error?.message ?? r.exceptionDetails?.text})`);
    };
    cdp.on("Runtime.executionContextCreated", (e) => { void install(e.context); });
    cdp.on("Debugger.paused", async (e) => {
        if (firedAt || e.reason !== "other") { await cdp.send("Debugger.resume").catch(() => {}); return; }
        firedAt = { call: crashAt, at: Date.now() };
        log(`  crashing the run's tab at page call ${crashAt}, held at the page`);
        // The crash took when Playwright reports the page crashed, within 5 s of the send. Anything else is a fault: the
        // send failing (other than the session going down with the renderer), or no crash after it.
        const crashed = new Promise((ok) => page.once("crash", () => ok(true)));
        const sent = crash(cdp).then(() => null, (err) => String(err?.message || err));
        const took = await Promise.race([crashed, new Promise((ok) => setTimeout(() => ok(false), 5000))]);
        if (!took) {
            const why = await Promise.race([sent, Promise.resolve(null)]);
            fault = why && !/Target closed|Session closed|detached/i.test(why) ? `Page.crash failed: ${why.slice(0, 200)}` : "the page did not crash within 5 s of Page.crash";
        }
        if (fault) {
            log(`  crash arm: HARNESS FAULT, ${fault}`);
            await cdp.send("Debugger.resume").catch(() => {});
        } else {
            log(`  crash arm: the tab crashed at page call ${crashAt} (${Date.now() - firedAt.at} ms)`);
            await cdp.detach().catch(() => {});
        }
    });
    await cdp.send("Debugger.enable");
    await cdp.send("Runtime.enable");
    return {
        /** Where the crash was fired: `{ call, at }`, or null while it has not been. */
        fired: () => firedAt,
        /** Why the crash did not take, or null. A non-null fault fails the run's record. */
        fault: () => fault,
        /** Page calls counted at the page so far. */
        count: () => calls,
        /** Every request reported (with `record`, all of them; else the counted ones). */
        seen: () => seen.slice(),
        stop: () => cdp.detach().catch(() => {}),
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
