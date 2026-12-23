// revoke-approval-dropped.test.mjs — which start approval of a run stays stored while the cancel of its tasks is out
// (src/sw/sw-start-approval.ts `dropRevoked`; docs/spec/ASYNC_CALLS.md, "A site that loses the agent level").
//
// The real module under a mocked `chrome`, loaded with one stored approval. The router's hooks are the test's: each
// `cancelTasks` is a promise the row settles, so "while the cancel is out" is a state and not a delay.

import { test } from "node:test";
import assert from "node:assert/strict";

const T = { timeout: 20000 };
const ORIGIN = "https://site.example";
const RUN = "run-dropped";
const TAB = 7;
const area = (store) => ({
    get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? store); return structuredClone(Object.fromEntries(keys.filter((x) => x in store).map((x) => [x, store[x]]))); },
    set: async (o) => { Object.assign(store, structuredClone(o)); },
    remove: async (k) => { for (const x of [k].flat()) delete store[x]; },
});
const session = { ml_start_approved: { [RUN]: { runId: RUN, tabId: TAB, origin: ORIGIN, scope: "agent", budget: 8, pageTurns: { allowed: 4, used: 0 }, bound: { budget: 8, gated: [], tools: {} }, ts: 1 } } };
const local = { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" } };
const event = { addListener() {}, removeListener() {} };
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: event, getURL: (p) => `chrome-extension://ext-id/${p}`, sendMessage: async () => ({}) },
    storage: { local: area(local), session: area(session), sync: area({}), onChanged: event },
    tabs: { onRemoved: event, sendMessage: async () => undefined, get: async () => ({ id: TAB, url: `${ORIGIN}/` }) },
    webNavigation: { onCommitted: event, getFrame: async () => ({ documentId: "doc-7", frameId: 0, url: `${ORIGIN}/` }) },
};

const { approvalFor, approvalsReady, configureStartApproval, dropRevoked, gatePageTurn } = await import("../src/sw/sw-start-approval.ts");
const { editSiteAccess } = await import("../src/sw/sw-site-access.ts");
await approvalsReady;

/** Each `cancelTasks` the module asked for, in order: settle one to end that cancel. */
const cancels = [];
configureStartApproval({ cancelRun: () => {}, cancelTasks: () => new Promise((r) => { cancels.push(r); }) });

const stored = () => session.ml_start_approved?.[RUN];
const settled = () => new Promise((r) => setTimeout(r, 30));
const level = (l) => editSiteAccess({ op: "agents", origin: ORIGIN, level: l });
/** The person takes the agent level away, and the worker drops the approval. */
const drop = async () => { await level("off"); await dropRevoked(); };
/** The person gives the level back, and the site starts the run again: a new approval, for `budget` steps. */
async function approveAgain(budget) {
    await level("always");
    const v = await gatePageTurn({ type: "START_RUN", runId: RUN, tabId: TAB, origin: ORIGIN, text: "go", p: { tools: [], model: "m", systemPrompt: "", maxSteps: budget }, model: "m", pageHistory: false, known: false });
    assert.equal(v.error, undefined, JSON.stringify(v));
}

// --- the same run approved again while a cancel is out ---

test("a run approved again while its cancel is out: the stored approval is the new one, before and after the cancel ends", T, async () => {
    assert.equal(approvalFor(RUN)?.budget, 8, "control: the stored approval was read");
    await drop();
    assert.equal(cancels.length, 1, "control: one cancel is out");
    assert.equal(approvalFor(RUN), undefined, "control: the approval was dropped");
    assert.equal(stored()?.budget, 8, "control: and stays stored");
    await approveAgain(5);
    assert.equal(stored()?.budget, 5, "the new one is stored");
    cancels[0]();
    await settled();
    assert.equal(stored()?.budget, 5, "and stays when the old one's cancel ends");
    assert.equal(approvalFor(RUN)?.budget, 5);
});

test("an approval dropped a second time while the first cancel is out stays stored until the second cancel ends", T, async () => {
    cancels.length = 0;
    await drop();
    await approveAgain(3);
    await drop();
    assert.equal(cancels.length, 2, "control: two cancels are out");
    assert.equal(stored()?.budget, 3, "the approval dropped last is the one stored");
    cancels[0]();
    await settled();
    await dropRevoked();
    assert.equal(stored()?.budget, 3, "still stored after the first cancel ended");
    cancels[1]();
    await settled();
    assert.equal(stored(), undefined, "gone after the second");
});
