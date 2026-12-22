// set-approval-between-turns.test.mjs — which tab may answer a run's task ask between its turns
// (`senderHostsRunBetweenTurns`, sw-runs.ts): the tab the run's record is on, only while no inbox names a tab.
//
// The real sw-runs module under a mocked `chrome`. The run's inbox and record are set directly, as the worker sets them,
// including the one state the worker never reaches today (an inbox on another tab than the record's) to pin what the
// predicate decides there.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();

globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://ext-id/${p}`, sendMessage: async () => ({}) },
    permissions: { contains: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
    },
    tabs: {},
};

const { senderHostsRunBetweenTurns, senderOwnsRun, runInboxes, bgRuns } = await import("../src/sw/sw-runs.ts");
const { NO_TAB } = await import("../src/sw/no-tab.ts");

const T = { timeout: 20000 };
const tab = (id) => ({ tab: { id, url: "https://site.example/" }, frameId: 0, url: "https://site.example/" });
const PANEL = { id: "ext-id", url: "chrome-extension://ext-id/sidebar.html" };
let n = 0;
/** A run whose record is on `tabId`, with an inbox on `inboxTab` when given. */
function run(tabId, inboxTab) {
    const runId = `run-sabt-${++n}`;
    bgRuns.set(runId, { p: {}, tabId, messages: [] });
    if (inboxTab !== undefined) runInboxes.set(runId, { tabId: inboxTab, queue: [] });
    return runId;
}

// --- the tab that may answer between turns ---

test("between turns the tab the run's record is on may answer, and no other tab, no tab, and no run the worker does not hold", T, () => {
    const r = run(7);
    assert.equal(senderHostsRunBetweenTurns(tab(7), r), true, "the record's tab");
    assert.equal(senderOwnsRun(tab(7), r), false, "positive control: with no inbox, senderOwnsRun refuses that tab");
    assert.equal(senderHostsRunBetweenTurns(tab(8), r), false, "another tab");
    assert.equal(senderHostsRunBetweenTurns(PANEL, r), false, "a sender with no tab: the panel is answered by senderOwnsRun alone");
    assert.equal(senderHostsRunBetweenTurns(tab(7), "run-sabt-none"), false, "a run with no record");
    for (const bad of [undefined, null, 7, { toString: () => r }]) assert.equal(senderHostsRunBetweenTurns(tab(7), bad), false, `a run id that is not a string (${String(bad)})`);
});

test("a run filed under NO_TAB (a browser restart, a closed tab) is answered by no tab between turns", T, () => {
    const r = run(NO_TAB);
    assert.equal(senderHostsRunBetweenTurns(tab(NO_TAB), r), false, "a sender naming the NO_TAB id");
    assert.equal(senderHostsRunBetweenTurns(tab(7), r), false, "any real tab");
});

test("while an inbox exists the predicate answers for no tab, even one the record names and the inbox does not", T, () => {
    const r = run(7, 9);
    assert.equal(senderHostsRunBetweenTurns(tab(7), r), false, "the record's tab while the inbox is on another");
    assert.equal(senderHostsRunBetweenTurns(tab(9), r), false, "the inbox's tab: senderOwnsRun answers for it");
    assert.equal(senderOwnsRun(tab(9), r), true, "positive control: senderOwnsRun accepts the inbox's tab");
    runInboxes.delete(r);
    assert.equal(senderHostsRunBetweenTurns(tab(7), r), true, "positive control: once the inbox closes, the record's tab");
});

test("after a move the old tab is refused and the new one accepted", T, () => {
    const r = run(7);
    bgRuns.get(r).tabId = 11;
    assert.equal(senderHostsRunBetweenTurns(tab(7), r), false, "the tab the run left");
    assert.equal(senderHostsRunBetweenTurns(tab(11), r), true, "the tab it is on");
    bgRuns.delete(r);
    assert.equal(senderHostsRunBetweenTurns(tab(11), r), false, "a released run: no record");
});
