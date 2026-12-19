// fake-log-fixture.mjs — the Playwright `test` every e2e spec imports, so each spec file gets the fake-log hook.

import { test as base, expect, chromium } from "@playwright/test";
import { beginTestFakes, drainTestFakes, shouldAttachFakeLog, attachFakeLog } from "./fake-log.mjs";

/**
 * Playwright's `test` extended with one automatic fixture: it marks the test's window before the body runs, drains
 * its fake traffic and extension runs at teardown (a late call fails the test that left it), and attaches the
 * registered fakes' log when the outcome was not a clean first-try pass. A fixture runs
 * for every spec file that imports this module; module-scope `test.beforeEach`/`afterEach` in a shared module
 * would bind only to the first spec file a worker loads.
 */
export const test = base.extend({
    _fakeLog: [async ({}, use, testInfo) => {
        beginTestFakes();
        await use();
        let drainErr = null;
        try { await drainTestFakes(testInfo.title); } catch (e) { drainErr = e; }
        if (shouldAttachFakeLog(testInfo) || drainErr) await attachFakeLog(testInfo);
        if (drainErr) throw drainErr;
    }, { auto: true }],
});

export { expect, chromium };
