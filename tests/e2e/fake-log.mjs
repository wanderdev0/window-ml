// fake-log.mjs — the fake-LLM request log: what a test leaves for a result that did not pass cleanly.

import fs from "node:fs";

/** @typedef {{ calls: any[], requests: any[] }} FakeSnapshot */
/** @typedef {{ origin: string, snapshot: () => FakeSnapshot, isStopped?: () => boolean, mark?: { calls: number, requests: number } }} RegisteredFake */

/** Every fake started by this worker and not yet stopped when a test began. @type {RegisteredFake[]} */
const fakes = [];

/**
 * Register a fake backend so its full request log (every chat request's body and arrival time, and every other
 * request's method, path and arrival time) is attached to the result of a test that failed or passed on retry.
 * @param {RegisteredFake} fake the fake to register; its `snapshot()` returns the log so far
 */
export function registerFake(fake) {
    fakes.push(fake);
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

/**
 * Write `fake-calls.json` for this test and attach it to the result.
 * @param {import("@playwright/test").TestInfo} testInfo the Playwright test info
 */
export async function attachFakeLog(testInfo) {
    const p = testInfo.outputPath("fake-calls.json");
    fs.writeFileSync(p, JSON.stringify(buildFakeLog(fakes, testInfo), null, 1));
    await testInfo.attach("fake-calls", { path: p, contentType: "application/json" });
}
