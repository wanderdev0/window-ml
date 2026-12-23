// fake-log.mjs — the fake-LLM request log and per-test fake window: what a test leaves for a result that did not
// pass cleanly, and the drain that fails a test which leaves a run calling the fake after it ended.

import fs from "node:fs";

/** @typedef {{ calls: any[], requests: any[] }} FakeSnapshot */
/** @typedef {{ origin: string, snapshot: () => FakeSnapshot, inFlight?: () => number, isStopped?: () => boolean, mark?: { calls: number, requests: number } }} RegisteredFake */
/** @typedef {{ label?: string, runState: () => Promise<{ active: number, pendingApprovals?: number } | null> }} RegisteredExtension */

/** Every fake started by this worker and not yet stopped when a test began. @type {RegisteredFake[]} */
const fakes = [];
/** Every extension launched by this worker (harness.mjs / clean-browser.mjs), so a test's end can wait for its runs. @type {RegisteredExtension[]} */
const extensions = [];

/**
 * Register a fake backend so its full request log (every chat request's body and arrival time, and every other
 * request's method, path and arrival time) is attached to the result of a test that failed or passed on retry.
 * @param {RegisteredFake} fake the fake to register; its `snapshot()` returns the log so far
 */
export function registerFake(fake) {
    fakes.push(fake);
}

/**
 * Register an extension's run state for the per-test drain: at a test's end the fixture waits until its runs and
 * in-flight requests are idle, so a late call fails the test that left it rather than the next one.
 * @param {RegisteredExtension} ext `runState()` answers `{ active, pendingApprovals }`, or null when closed
 */
export function registerExtension(ext) {
    extensions.push(ext);
}

/**
 * The object attached as `fake-calls.json`: the test's outcome, and for each registered fake its whole log plus
 * the index window of the calls and requests that arrived during this test.
 * @param {RegisteredFake[]} list the registered fakes
 * @param {{ title: string, status?: string, expectedStatus: string, retry: number }} info the Playwright test outcome
 * @returns {{ test: string, status?: string, expected: string, retry: number, fakes: { origin: string, window: { calls: number[], requests: number[] }, calls: any[], requests: any[] }[] }}
 */
export function buildFakeLog(list, info) {
    return {
        test: info.title,
        status: info.status,
        expected: info.expectedStatus,
        retry: info.retry,
        fakes: list.map((f) => {
            const s = f.snapshot();
            const mark = f.mark || { calls: 0, requests: 0 };
            return { origin: f.origin, window: { calls: [mark.calls, s.calls.length], requests: [mark.requests, s.requests.length] }, calls: s.calls, requests: s.requests };
        }),
    };
}

/**
 * Whether a test result carries the fake's log: any attempt whose status differs from the status the test expected
 * (a failure, timeout, interruption, or a skip), or any retry, including one that passed. A clean first-try pass
 * and an expected failure (test.fail) on its first try write nothing.
 * @param {{ status?: string, expectedStatus: string, retry: number }} info the Playwright test outcome
 * @returns {boolean} true when the result should attach `fake-calls.json`
 */
export function shouldAttachFakeLog(info) {
    return info.status !== info.expectedStatus || info.retry !== 0;
}

/** Start a test's window in the fake log: drop fakes a previous test stopped, and mark where this test's calls begin. */
export function beginTestFakes() {
    for (let i = fakes.length - 1; i >= 0; i--) if (fakes[i].isStopped?.()) fakes.splice(i, 1);   // a previous test's fake
    for (const f of fakes) {
        const s = f.snapshot();
        f.mark = { calls: s.calls.length, requests: s.requests.length };
    }
}

/** A drain that is still waiting on live runs after this long names what it is waiting on instead of hanging. */
const DRAIN_DEADLINE_MS = 15_000;

/** Sentinel a runState call's deadline timer rejects with (distinct from any error a closed worker throws). */
const RUN_STATE_TIMEOUT = Symbol("runState timeout");

/**
 * Wait for a test's fake traffic to settle: every registered extension idle (no active run, no pending approval
 * gate) and every fake's in-flight replies answered. A model CALL that arrives on any live fake after this call
 * starts is a LEAK and throws, naming the test and the late call — never swallowed, never blamed on the next test.
 * Non-chat probes (a config restore triggers the sidebar's /api/models health check) are not run traffic.
 * The whole wait, including a runState evaluate that never answers, is bounded by `deadlineMs`; on timeout it
 * throws `left work running after it ended: N active run(s), M in-flight fake request(s)` (naming the extension
 * whose runState did not answer when that is what hung).
 * @param {RegisteredFake[]} live the fakes live when teardown began
 * @param {RegisteredExtension[]} exts the extensions launched in this worker
 * @param {string} title the ending test's title
 * @param {number} [deadlineMs] how long to wait before the timeout error; defaults to the drain's 15 s
 */
export async function drainTestWindow(live, exts, title, deadlineMs = DRAIN_DEADLINE_MS) {
    // Captured synchronously, before the first await: anything counted after this is traffic from after the test.
    const base = live.map((f) => {
        const s = f.snapshot();
        return { f, calls: s.calls.length };
    });
    const closed = new Set();
    const started = Date.now();
    let active = 0, inflight = 0;
    /** @returns {Error | null} */
    const lateError = () => {
        for (const b of base) {
            const s = b.f.snapshot();
            const newCalls = s.calls.slice(b.calls);
            if (!newCalls.length) continue;
            const call = newCalls[0];
            return new Error(`test "${title}" left a late model call after it ended: ${newCalls.length} chat call(s) on ${b.f.origin} ` +
                `(first call: ${call.path}, scriptIndex=${call.scriptIndex}, side=${!!call.side})`);
        }
        return null;
    };
    /** @param {string} [hung] the extension whose runState stalled, when that is why the deadline hit */
    const timeoutError = (hung) => new Error(`test "${title}" left work running after it ended: ${active} active run(s), ${inflight} in-flight fake request(s)` +
        (hung ? ` (${hung} runState did not answer within ${deadlineMs} ms)` : ""));
    const remaining = () => Math.max(0, deadlineMs - (Date.now() - started));
    for (;;) {
        const late = lateError();
        if (late) throw late;
        inflight = 0;
        for (const f of live) if (!f.isStopped?.()) inflight += f.inFlight?.() || 0;
        if (remaining() <= 0) throw timeoutError();
        let pending = 0;
        active = 0;
        for (const e of exts) {
            if (closed.has(e)) continue;
            const left = remaining();
            if (left <= 0) throw timeoutError();
            let timer;
            let st;
            try {
                st = await Promise.race([
                    e.runState(),
                    new Promise((_, reject) => { timer = setTimeout(() => reject(RUN_STATE_TIMEOUT), left); }),
                ]);
            } catch (err) {
                if (err === RUN_STATE_TIMEOUT) throw timeoutError(e.label || "extension");
                closed.add(e);
                continue;
            } finally { clearTimeout(timer); }
            if (!st) { closed.add(e); continue; }
            active += st.active || 0;
            pending += st.pendingApprovals || 0;
        }
        // Re-check after the awaits: a request that landed while we were asking the extension cannot be missed
        // just because the last look said idle.
        const lateAfter = lateError();
        if (lateAfter) throw lateAfter;
        if (pending > 0) {
            throw new Error(`test "${title}" left a run parked at an approval gate (${pending} pending gate(s), ${active} active run(s))`);
        }
        if (active === 0 && inflight === 0) return;
        const left = remaining();
        if (left <= 0) throw timeoutError();
        await new Promise((r) => setTimeout(r, Math.min(20, left)));
    }
}

/**
 * Drain the worker's current fakes and extensions at the end of a test.
 * @param {string} title the ending test's title
 */
export async function drainTestFakes(title) {
    const live = fakes.filter((f) => !f.isStopped?.());
    if (!live.length && !extensions.length) return;
    await drainTestWindow(live, extensions, title);
}

/**
 * Write `fake-calls.json` for this test and attach it to the result.
 * @param {import("@playwright/test").TestInfo} testInfo the Playwright test info
 */
export async function attachFakeLog(testInfo) {
    const p = testInfo.outputPath("fake-calls.json");
    fs.writeFileSync(p, JSON.stringify(buildFakeLog(fakes, testInfo), null, 1));
    await testInfo.attach("fake-calls", { path: p, contentType: "application/json" });
}
