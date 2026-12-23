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
/** What the module does when a tab closes. */
const closed = [];
const event = { addListener() {}, removeListener() {} };
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: event, getURL: (p) => `chrome-extension://ext-id/${p}`, sendMessage: async () => ({}) },
    storage: { local: area(local), session: area(session), sync: area({}), onChanged: event },
    tabs: { onRemoved: { addListener: (f) => { closed.push(f); } }, sendMessage: async () => undefined, get: async () => ({ id: TAB, url: `${ORIGIN}/` }) },
    webNavigation: { onCommitted: event, getFrame: async () => ({ documentId: "doc-7", frameId: 0, url: `${ORIGIN}/` }) },
};

const { approvalFor, approvalsReady, configureStartApproval, dropRevoked, gatePageTurn, pendingStarts, releaseRunSite, resolveStart } = await import("../src/sw/sw-start-approval.ts");
const { editSiteAccess } = await import("../src/sw/sw-site-access.ts");
const { pageInject } = await import("../src/sw/sw-page-turn.ts");
const { runOriginOf } = await import("../src/sw/sw-sessions.ts");
await approvalsReady;

/** Each `cancelTasks` the module asked for, in order: settle one to end that cancel. */
const cancels = [];
/** Whether the run still has a turn, a task or an unread result; null: it cannot be read. */
let open = true;
configureStartApproval({ cancelRun: () => {}, cancelTasks: () => new Promise((r) => { cancels.push(r); }), runOpen: async () => { if (open === null) throw new Error("not readable"); return open; } });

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

// --- the site kept after the approval's tab closed: it approves nothing ---

const site = () => session.ml_run_sites?.[RUN];
const closeTab = async () => { for (const f of closed) f(TAB, {}); await settled(); };
/** An approved run whose tab has just closed. */
async function closedRun({ stays = true } = {}) {
    open = stays;
    await approveAgain(8);
    await closeTab();
    assert.equal(stored(), undefined, "control: the approval went with its tab");
}
const pageTurn = (type) => gatePageTurn({ type, runId: RUN, tabId: TAB, origin: ORIGIN, text: "more", p: { tools: [], model: "m", systemPrompt: "", maxSteps: 8 }, model: "m", pageHistory: false, known: true });

test("a run with work left keeps its site when its tab closes; one with none keeps nothing", T, async () => {
    await closedRun();
    assert.equal(site(), ORIGIN);
    open = false;
    await releaseRunSite(RUN);
    assert.equal(site(), undefined, "gone when its work ended");
    await closedRun({ stays: false });
    assert.equal(site(), undefined);
});

test("whether a run has work left cannot be read: its site stays, at its tab's close and at a later release", T, async () => {
    await closedRun({ stays: null });
    assert.equal(site(), ORIGIN);
    await releaseRunSite(RUN);
    assert.equal(site(), ORIGIN);
    open = false;
    await releaseRunSite(RUN);
    assert.equal(site(), undefined, "control: gone once it is read, with nothing left");
});

for (const type of ["START_RUN", "RESUME_RUN", "INJECT_MESSAGE"]) {
    test(`a kept site lets no page turn through: ${type} at "ask" raises a start card`, T, async () => {
        await closedRun();
        await level("ask");
        const verdict = pageTurn(type);
        await settled();
        assert.deepEqual(pendingStarts().map((a) => a.kind), ["start"]);
        resolveStart(pendingStarts()[0].requestId, "deny");
        assert.ok((await verdict).error);
        assert.equal(site(), ORIGIN, "a refused start leaves the site named");
    });
}

test("a kept site is no approval to any other reader: the lookup, a page's wait for the person, the run's origin", T, async () => {
    await closedRun();
    assert.equal(approvalFor(RUN), undefined);
    assert.deepEqual(await pageInject({ runId: RUN, waitForPerson: "?" }, { tab: { id: TAB, url: `${ORIGIN}/` }, url: `${ORIGIN}/`, origin: ORIGIN, frameId: 0 }), { data: false });
    assert.equal(runOriginOf(RUN), undefined);
});

test("a new approval of the run takes the kept site's place", T, async () => {
    await closedRun();
    assert.equal(site(), ORIGIN);
    await approveAgain(4);
    assert.equal(site(), undefined);
    assert.equal(stored()?.budget, 4);
});

test("a site dropped a second time while the first cancel is out stays stored until the second cancel ends", T, async () => {
    cancels.length = 0;
    await closedRun();
    await drop();
    await closedRun();
    await drop();
    assert.equal(cancels.length, 2, "control: two cancels are out");
    cancels[0]();
    await settled();
    await dropRevoked();
    assert.equal(cancels.length, 2, "no third cancel");
    assert.equal(site(), ORIGIN);
    cancels[1]();
    await settled();
    assert.equal(site(), undefined);
});
