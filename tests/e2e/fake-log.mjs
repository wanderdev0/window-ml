// fake-log.mjs — attaches the fake-LLM request log to the Playwright result of any test that fails or passes on retry.

import { test } from "@playwright/test";
import fs from "node:fs";

/** @typedef {{ calls: any[], requests: any[] }} FakeSnapshot */
/** @typedef {{ origin: string, snapshot: () => FakeSnapshot, isStopped?: () => boolean, mark?: { calls: number, requests: number } }} RegisteredFake */

/** Every fake started by this spec file and not yet stopped when a test began. @type {RegisteredFake[]} */
const fakes = [];

/**
 * Register a fake backend so its full request log (every chat request's body and arrival time, and every other
 * request's method, path and arrival time) is attached to the result of a test that fails or passes on retry.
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

// Only in a Playwright worker: the demos import fake-llm.mjs through plain node, where test.afterEach throws.
if (process.env.TEST_WORKER_INDEX !== undefined) {
    test.beforeEach(() => {
        for (let i = fakes.length - 1; i >= 0; i--) if (fakes[i].isStopped?.()) fakes.splice(i, 1);   // a previous test's fake
        for (const f of fakes) {
            const s = f.snapshot();
            f.mark = { calls: s.calls.length, requests: s.requests.length };
        }
    });
    test.afterEach(async ({}, testInfo) => {
        // A clean pass leaves no artifact. A failed attempt and a pass that needed a retry both carry the log.
        if (testInfo.status === testInfo.expectedStatus && testInfo.retry === 0) return;
        const p = testInfo.outputPath("fake-calls.json");
        fs.writeFileSync(p, JSON.stringify(buildFakeLog(fakes, testInfo), null, 1));
        await testInfo.attach("fake-calls", { path: p, contentType: "application/json" });
    });
}
