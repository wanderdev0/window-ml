// redteam-set-approval-owner.test.mjs — who may answer a run's waiting task ask between the run's turns (WIRING #2549,
// async-wiring 8299ec5d). The repair is `senderHostsRunBetweenTurns` (sw-runs.ts) called only from the SET_APPROVAL
// branch of the real background router (background.ts: `between()`), so these rows send SET_APPROVAL through the
// worker's real onMessage listener: a tab that is not the run's own tab answers nothing; the run's tab may answer a
// task ask only (never a step gate, never a nested step ask), only for a key that names this run and exists, only
// while the ask waits. R7 (privacy-covered run tab) and R8 (tab navigated to another origin) pin ACCEPTED, per the
// coordinator's ruling: the repair reads the run record's tab id and nothing else.
//
// The real src/background.ts message listener, sw-asks.ts, sw-tasks.ts, sw-consent.ts and sw-runs.ts in one process,
// under a mocked `chrome` (a Proxy answers every API this file does not use).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mk = (name) => new Proxy(function () {}, {
    get: (t, k) => k in t ? t[k] : k === "then" ? undefined : k === "addListener" || k === "removeListener" || k === "hasListener" ? () => {} : mk(`${name}.${String(k)}`),
    apply: () => Promise.resolve([]),
});
const listeners = [];
let localStore = {};
let sessionStore = {};
const cloneVal = (v) => { try { return structuredClone(v); } catch { try { return JSON.parse(JSON.stringify(v)); } catch { return v; } } };
const pickArea = (getStore) => async (k) => {
    const store = getStore();
    const keys = k == null ? Object.keys(store) : Array.isArray(k) ? k : typeof k === "string" ? [k] : Object.keys(k);
    return Object.fromEntries(keys.filter((x) => x in store).map((x) => [x, cloneVal(store[x])]));
};
const area = (getStore) => ({
    get: pickArea(getStore),
    set: async (o) => { Object.assign(getStore(), cloneVal(o)); },
    remove: async (k) => { for (const x of [].concat(k)) delete getStore()[x]; },
    onChanged: { addListener() {} },
});
const tabRemoved = [];
const tabReplaced = [];
const TABS = new Map();
globalThis.chrome = mk("chrome");
chrome.runtime = { id: "test", getURL: (p) => `chrome-extension://test/${p}`, onMessage: { addListener: (f) => { listeners.push(f); } }, onConnect: { addListener() {} }, sendMessage: async () => ({}), getManifest: () => ({ version: "test" }) };
chrome.storage = { local: area(() => localStore), session: area(() => sessionStore), sync: area(() => ({})), onChanged: { addListener() {} } };
chrome.alarms = { create() {}, clear: async () => true, getAll: async () => [], onAlarm: { addListener() {} } };
chrome.tabs = {
    get: async (id) => { const t = TABS.get(id); if (!t) throw new Error("No tab with id"); return t; },
    query: async () => [...TABS.values()],
    sendMessage: async () => undefined,
    onRemoved: { addListener: (f) => tabRemoved.push(f) },
    onReplaced: { addListener: (f) => tabReplaced.push(f) },
    onCreated: { addListener() {} }, onUpdated: { addListener() {} }, onActivated: { addListener() {} },
};

await import("../src/background.ts");
const { hostAsks, hostTaskAsks, raiseAsk } = await import("../src/sw/sw-asks.ts");
const { detachTask, stopTaskByPerson, endTasks, cancelPageTasks } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runInboxes, bgRuns, releaseSessionTokens, rekeyRunInbox, retabRuns, hydratePersistedRuns, hydrationDone } = await import("../src/sw/sw-runs.ts");
const { NO_TAB } = await import("../src/sw/no-tab.ts");
const { makeWorkerRun } = await import("../src/sw/sw-runs.ts");
const { moveRun } = await import("../src/sw/move-run.ts");
const { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_RELAYED_EXTRA } = await import("../src/page-relay.ts");
const privacy = await import("../src/sw/sw-privacy.ts");
await hydrationDone;

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
const EXT = { id: "test", url: "chrome-extension://test/sidebar.html" };
const tabSender = (id, url = "https://site.example/") => ({ tab: { id, url }, frameId: 0, url });
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 0)); };
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
let n = 0;
const fresh = (tag) => `run-own-${tag}-${++n}`;

/** Delivers a message to the worker's real listener, as `sender`, and returns what was answered (if anything). */
function send(message, sender) {
    let answered;
    for (const f of listeners) if (f(message, sender, (r) => { answered = r; }) === true) break;
    return answered;
}

/** Puts the run's record on `tabId` the way the worker files a run between its turns. */
function holds(runId, tabId) { bgRuns.set(runId, { p: { runId, pageUrl: "https://site.example/" }, tabId, messages: [] }); }

/** A run hosting task asks, with its events recorded; `unhost` closes it and settles what waits. */
function hosted(runId, opts = {}) {
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: opts.routing ?? "ui", ...(opts.waitMs ? { waitMs: opts.waitMs } : {}), emit: (ev) => events.push(structuredClone(ev)) });
    return { events, unhost };
}

/** One running detached python_exec task of the run. */
function task(runId, { pageBound = false } = {}) {
    return detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4,
        exec: { pageBound, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
}

/** One task ask raised and waiting; `set` reads what its promise settled to. */
async function waitAsk(runId, taskId, facts = FACTS) {
    const box = { outcome: null, settled: false };
    const p = raiseAsk(runId, 4, { kind: "fetch", consumer: "fetch", facts, task: { id: taskId, arrivedAt: Date.now() } });
    p.then((o) => { box.outcome = o; box.settled = true; });
    // Wait on the ask itself: its facts are kept asynchronously (scrubbed) before the raise is recorded, and a fixed
    // count of ticks was occasionally too short on a loaded CI runner. A settled raise (none waiting) ends the wait too.
    const waiting = () => keysOf(runId).some((k) => k.startsWith(`${runId}:4#`));
    const deadline = Date.now() + 5000;
    while (!waiting() && !box.settled && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1));
    const keys = keysOf(runId).filter((k) => k.startsWith(`${runId}:4#`));
    assert.equal(keys.length, 1, "positive control: the task ask is waiting");
    const key = keys[0];
    const askId = key.slice(key.indexOf("#") + 1);
    assert.match(askId, /^a[0-9a-f]{24}$/, "positive control: its worker minted ask id");
    const payload = (extra = {}) => ({ runId, seq: 4, ask: askId, decision: true, ...extra });
    return { box, key, askId, payload };
}

/** Ends every trace of a row's run in this worker. */
async function cleanup(runId, unhost) {
    try { unhost?.(); } catch { /* closed */ }
    try { await endTasks(runId); } catch { /* none */ }
    bgRuns.delete(runId);
    runInboxes.delete(runId);
    for (const k of keysOf(runId)) pendingApprovals.delete(k);
}

// --- R1: another tab cannot answer the run's waiting task ask ---

test("R1: a sender on another tab naming the run's waiting task ask resolves nothing and the ask stays waiting; the run's own tab answers it", async () => {
    const runId = fresh("r1"); const T = 101, U = 102;
    holds(runId, T);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(U));
        await flush();
        assert.equal(a.box.settled, false, "another tab's answer resolved the task ask");
        assert.equal(keysOf(runId).length, 1, "the ask is still waiting");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, true, "positive control: the run's own tab answered it");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { await cleanup(runId, h.unhost); }
});

// --- R2: the old tab after MOVE_RUN ---

test("R2: after a settled run moves to another tab, the old tab cannot answer its waiting task ask and the new tab can", async () => {
    const runId = fresh("r2a"); const T = 103, U = 104;
    TABS.set(U, { id: U, url: "https://site.example/", title: "Site" });
    holds(runId, T);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        makeWorkerRun(runId);
        const moved = await moveRun(runId, U);
        assert.deepEqual(moved, { moved: true }, "positive control: the run moved to U");
        assert.equal(bgRuns.get(runId).tabId, U);
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, false, "the old tab's answer resolved the moved run's ask");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(U));
        await flush();
        assert.equal(a.box.settled, true, "the run's new tab answers it");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { await cleanup(runId, h.unhost); TABS.delete(U); }
});

test("R2: while a turn is live (an inbox names the run's tab), MOVE_RUN's new tab answers and the old tab does not", async () => {
    const runId = fresh("r2b"); const T = 105, U = 106;
    holds(runId, T);
    runInboxes.set(runId, { tabId: T, queue: [] });
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        rekeyRunInbox(runId, U);
        bgRuns.get(runId).tabId = U;
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, false, "the old tab answered a live turn's ask after the move");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(U));
        await flush();
        assert.equal(a.box.settled, true, "the inbox's new tab answers it");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { await cleanup(runId, h.unhost); }
});

// --- R3: between turns the tab answers a task ask only, never a step gate or a nested step ask ---

test("R3: between turns the run's own tab resolves neither a pending step gate nor a nested step ask (descriptor without task); it resolves a task ask with the same key shape", async () => {
    const runId = fresh("r3"); const T = 107;
    holds(runId, T);
    const h = hosted(runId);
    const gate = `${runId}:5`;
    const nestedAsk = `a${"k".repeat(24)}`.replace("k", "b");
    const nested = `${runId}:5#${nestedAsk}`;
    let gateGot = null, nestedGot = null;
    pendingApprovals.set(gate, { resolve: (d) => { gateGot = d; }, descriptor: { key: gate, runId, seq: 5, step: 5, tool: "exec", arguments: {}, ts: 0, routing: "ui" } });
    pendingApprovals.set(nested, { resolve: (d) => { nestedGot = d; }, descriptor: { key: nested, runId, seq: 5, step: 5, tool: "sh", arguments: {}, ts: 0, routing: "ui", askId: nestedAsk } });
    try {
        send({ type: "SET_APPROVAL", payload: { runId, seq: 5, decision: true } }, tabSender(T));
        send({ type: "SET_APPROVAL", payload: { runId, seq: 5, ask: nestedAsk, decision: true } }, tabSender(T));
        await flush();
        assert.equal(gateGot, null, "the run's tab resolved a step gate between turns");
        assert.equal(nestedGot, null, "the run's tab resolved a nested step ask between turns");
        assert.ok(pendingApprovals.has(gate) && pendingApprovals.has(nested), "both gates stay pending");
        const t = task(runId);
        const a = await waitAsk(runId, t);
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, true, "positive control: the same tab resolves a task ask");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { pendingApprovals.delete(gate); pendingApprovals.delete(nested); await cleanup(runId, h.unhost); }
});

// --- R4: another run's task key ---

test("R4: a tab holding one run's task ask cannot resolve another run's task ask by naming its key", async () => {
    const A = fresh("r4a"), B = fresh("r4b"); const T = 108, U = 109;
    holds(A, T); holds(B, U);
    const hA = hosted(A), hB = hosted(B);
    try {
        const tA = task(A), tB = task(B);
        const a = await waitAsk(A, tA);
        const b = await waitAsk(B, tB);
        send({ type: "SET_APPROVAL", payload: b.payload() }, tabSender(T));
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(U));
        await flush();
        assert.equal(a.box.settled, false, "tab U resolved run A's ask");
        assert.equal(b.box.settled, false, "tab T resolved run B's ask");
        assert.equal(keysOf(A).length, 1, "A's ask waits");
        assert.equal(keysOf(B).length, 1, "B's ask waits");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        send({ type: "SET_APPROVAL", payload: b.payload() }, tabSender(U));
        await flush();
        assert.deepEqual([a.box.outcome?.state, b.box.outcome?.state], ["allowed", "allowed"], "positive controls: each tab answers its own run's ask");
    } finally { await cleanup(A, hA.unhost); await cleanup(B, hB.unhost); }
});

// --- R5: a task ask named by the step's key or a malformed ask id ---

test("R5: the run's own tab naming a task ask without its ask id, or with a malformed one, resolves nothing; its real task key resolves it", async () => {
    const runId = fresh("r5"); const T = 110;
    holds(runId, T);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        for (const bad of [undefined, null, "", "a", a.askId.slice(0, -1), `${a.askId}0`, a.askId.toUpperCase(), 7, {}, [a.askId]]) {
            const payload = { runId, seq: 4, decision: true, ...(bad === undefined ? {} : { ask: bad }) };
            send({ type: "SET_APPROVAL", payload }, tabSender(T));
        }
        await flush();
        assert.equal(a.box.settled, false, "a step key or malformed ask id resolved the task ask");
        assert.equal(keysOf(runId).length, 1, "the task ask still waits");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, true, "positive control: the real task key resolves it");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { await cleanup(runId, h.unhost); }
});

// --- R6: an answer after the ask ended ---

test("R6: an answer from the run's tab after the task ended settles nothing and emits no second event", async () => {
    const runId = fresh("r6a"); const T = 111;
    holds(runId, T);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        await stopTaskByPerson(runId, t);
        await flush();
        assert.equal(a.box.settled, true, "positive control: ending the task settled its ask");
        assert.equal(a.box.outcome.state, "ended");
        const before = h.events.length;
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(keysOf(runId).length, 0, "no pending entry is back");
        assert.equal(h.events.length, before, "the late answer emitted a second event");
        assert.equal(a.box.outcome.state, "ended", "the late answer changed the outcome");
    } finally { await cleanup(runId, h.unhost); }
});

test("R6: an answer from the run's tab after the ask timed out settles nothing and emits no second event", async () => {
    const runId = fresh("r6b"); const T = 112;
    holds(runId, T);
    const h = hosted(runId, { waitMs: 20 });
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        for (let i = 0; i < 100 && !a.box.settled; i++) await new Promise((r) => setTimeout(r, 5));
        assert.equal(a.box.settled, true, "positive control: the ask timed out");
        assert.equal(a.box.outcome.state, "timeout");
        const before = h.events.length;
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(keysOf(runId).length, 0);
        assert.equal(h.events.length, before, "the late answer emitted a second event");
        assert.equal(a.box.outcome.state, "timeout");
    } finally { await cleanup(runId, h.unhost); }
});

// --- R7 (PIN ACCEPTED): a privacy-covered run tab is still the run's owner ---

test("R7: while privacy mode covers every tab, the run's own tab still answers its task ask and another covered tab does not", async () => {
    const runId = fresh("r7"); const T = 113, U = 114;
    holds(runId, T);
    const h = hosted(runId);
    localStore[privacy.PRIVACY_KEY] = { all: true };
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(U));
        await flush();
        assert.equal(a.box.settled, false, "another covered tab resolved the ask");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, true, "the run's own tab was refused while privacy mode covered it (pin: tab-id ownership only)");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { delete localStore[privacy.PRIVACY_KEY]; privacy.__resetPrivacyCopy?.(); await cleanup(runId, h.unhost); }
});

// --- R8 (PIN ACCEPTED): the run's tab after navigating to another origin ---

test("R8: the run record's tab still answers its waiting task ask after committing a document on another origin (tab-id ownership, no origin binding)", async () => {
    const runId = fresh("r8a"); const T = 115;
    holds(runId, T);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T, "https://other.example/"));
        await flush();
        assert.equal(a.box.settled, true, "the run record's tab was refused after navigating to another origin");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { await cleanup(runId, h.unhost); }
});

test("R8: when navigating away ends a page-bound task and its ask, a late answer from the run's tab settles nothing", async () => {
    const runId = fresh("r8b"); const T = 116;
    holds(runId, T);
    makeWorkerRun(runId);
    const h = hosted(runId);
    try {
        const t = task(runId, { pageBound: true });
        const a = await waitAsk(runId, t);
        await cancelPageTasks(runId);
        await flush();
        assert.equal(a.box.settled, true, "positive control: the navigation ended the page-bound task's ask");
        assert.equal(a.box.outcome.state, "ended");
        const before = h.events.length;
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T, "https://other.example/"));
        await flush();
        assert.equal(keysOf(runId).length, 0, "the late answer left a pending ask");
        assert.equal(h.events.length, before, "the late answer emitted an event");
        assert.equal(a.box.outcome.state, "ended");
    } finally { await cleanup(runId, h.unhost); }
});

// --- R9: a released run, and a task ask with no run record ---

test("R9: after session release ends the task ask, an answer from the old tab resolves nothing", async () => {
    const runId = fresh("r9a"); const T = 117;
    holds(runId, T);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        releaseSessionTokens(runId);
        await flush();
        assert.equal(a.box.settled, true, "positive control: the release ended the task ask");
        const before = h.events.length;
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(keysOf(runId).length, 0, "the late answer left a pending ask");
        assert.equal(h.events.length, before, "the late answer emitted an event");
    } finally { await cleanup(runId, h.unhost); }
});

test("R9: a waiting task ask whose run record is gone, or at NO_TAB, refuses every tab's answer", async () => {
    for (const mode of ["gone", "no-tab"]) {
        const runId = fresh(`r9b-${mode}`); const T = 118;
        if (mode === "no-tab") holds(runId, NO_TAB);
        const h = hosted(runId);
        try {
            const t = task(runId);
            const a = await waitAsk(runId, t);
            if (mode === "gone") bgRuns.delete(runId);
            send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
            send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T + 50));
            await flush();
            assert.equal(a.box.settled, false, `${mode}: a tab answered with no run record on it`);
            assert.equal(keysOf(runId).length, 1, `${mode}: the ask still waits`);
        } finally { await cleanup(runId, h.unhost); }
    }
});

// --- R10: a detached or closed tab ---

test("R10: detaching the run (DETACH_RUN) moves its record to NO_TAB; the old tab's answer is refused; after a move to U, U answers", async () => {
    const runId = fresh("r10"); const T = 119, U = 120;
    TABS.set(U, { id: U, url: "https://site.example/", title: "Site" });
    holds(runId, T);
    makeWorkerRun(runId);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        // DETACH_RUN from the extension's own surface in the run's tab, as the HUD sends it.
        await send({ type: "DETACH_RUN", payload: { runId } }, { id: "test", url: "chrome-extension://test/sidebar.html", tab: { id: T, url: "https://site.example/" }, frameId: 0 });
        await flush();
        assert.equal(bgRuns.get(runId).tabId, NO_TAB, "positive control: the record is at NO_TAB");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, false, "the tab the run detached from still answered its task ask");
        const moved = await moveRun(runId, U);
        assert.deepEqual(moved, { moved: true }, "positive control: the no-tab run moved to U");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(U));
        await flush();
        assert.equal(a.box.settled, true, "U answers after the move");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { await cleanup(runId, h.unhost); TABS.delete(U); }
});

// --- R11: a reused tab id after a browser restart ---

test("R11: a stored run snapshot from a fresh browser session restores at NO_TAB; a tab now holding the old id answers nothing; after a move to U, U answers", async () => {
    const runId = fresh("r11"); const T = 121, U = 122;
    TABS.set(U, { id: U, url: "https://site.example/", title: "Site" });
    localStore[`ml_bgrun_${runId}`] = { p: { runId, pageUrl: "https://site.example/" }, tabId: T, messages: [], version: "test", ts: Date.now(), browser: "oldbrowsersessiontoken0000000000" };
    await hydratePersistedRuns();
    const snap = bgRuns.get(runId);
    assert.ok(snap, "positive control: the snapshot hydrated");
    assert.equal(snap.tabId, NO_TAB, "positive control: the old tab id was voided");
    assert.equal(snap.restarted, true);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, false, "a tab now holding the old id answered the restarted run's ask");
        makeWorkerRun(runId);
        const moved = await moveRun(runId, U);
        assert.deepEqual(moved, { moved: true }, "positive control: moved to U");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, false, "the old id still answers after the move");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(U));
        await flush();
        assert.equal(a.box.settled, true, "U answers after the move");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { delete localStore[`ml_bgrun_${runId}`]; await cleanup(runId, h.unhost); TABS.delete(U); }
});

// --- R12: onReplaced ---

test("R12: when Chrome replaces the run's tab with a new id, the old id's answer is refused and the new id's answers", async () => {
    const runId = fresh("r12"); const T = 123, NEW = 124;
    holds(runId, T);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        assert.ok(tabReplaced.length > 0, "positive control: the worker listens for onReplaced");
        for (const f of tabReplaced) f(NEW, T);
        assert.equal(bgRuns.get(runId).tabId, NEW, "positive control: the record moved to the new id");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, false, "the replaced tab id still answered");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(NEW));
        await flush();
        assert.equal(a.box.settled, true, "the new tab id answers");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { await cleanup(runId, h.unhost); }
});

// --- R13: with an inbox present, today's check alone decides ---

test("R13: with an inbox on T (a first turn, no run record yet), T answers and U does not; a record naming U does not change that", async () => {
    const runId = fresh("r13"); const T = 125, U = 126;
    runInboxes.set(runId, { tabId: T, queue: [] });
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(U));
        assert.equal(bgRuns.has(runId), false, "positive control: no record exists on a first turn");
        await flush();
        assert.equal(a.box.settled, false, "another tab answered with an inbox present");
        holds(runId, U);
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(U));
        await flush();
        assert.equal(a.box.settled, false, "the planted record let U answer over the inbox");
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, true, "the inbox's tab answers");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { await cleanup(runId, h.unhost); }
});

// --- R14: no page-reachable route to SET_APPROVAL / SET_START_APPROVAL ---

test("R14: neither SET_APPROVAL nor SET_START_APPROVAL is in any page relay table or page-relay source", () => {
    for (const type of ["SET_APPROVAL", "SET_START_APPROVAL"]) {
        assert.equal(HANDLE_MAP[type], undefined, `${type} is a HANDLE_MAP page request type`);
        assert.equal(Object.values(HANDLE_MAP).some((e) => e?.type === type), false, `${type} is a HANDLE_MAP background type`);
        assert.equal(PAGE_STARTED_TYPES.has(type), false, `${type} is a page-started type`);
        assert.equal(PAGE_RELAYED_EXTRA.includes(type), false, `${type} is in PAGE_RELAYED_EXTRA`);
    }
    const relay = readFileSync(new URL("../src/page-relay.ts", import.meta.url), "utf8");
    assert.doesNotMatch(relay, /SET_(START_)?APPROVAL/, "page-relay.ts names an approval type");
    const content = readFileSync(new URL("../src/content.ts", import.meta.url), "utf8");
    assert.doesNotMatch(content, /SET_(START_)?APPROVAL/, "content.ts names an approval type");
});

test("R14: the overlay shell forwards an approval only from the app's private port (never from a window message); the DevTools host only for its own app frame", () => {
    const shell = readFileSync(new URL("../src/sidebar/shell.ts", import.meta.url), "utf8");
    assert.match(shell, /offered\.onmessage = \(m\) => \{\s*if \(hostPort === offered\) \{ fromApp\(m\.data\); return; \}/, "fromApp is reached only from the offered port's onmessage when it is the app's private port");
    assert.equal((shell.match(/fromApp\(m\.data\)/g) ?? []).length, 1, "fromApp is called from exactly one place (the private port's onmessage)");
    assert.doesNotMatch(shell, /addEventListener\(\s*["']message["']/, "the shell listens for window messages");
    const port = shell.indexOf("function openHostPort");
    assert.ok(port > 0, "positive control: openHostPort exists");
    const open = shell.slice(port, port + 900);
    assert.match(open, /sender\.id !== chrome\.runtime\.id/, "openHostPort checks the hello sender's extension id");
    assert.match(open, /sender\.url\?\.startsWith\(`\$\{chrome\.runtime\.getURL\(""\)\}sidebar\.html`\)/, "openHostPort checks the hello sender is sidebar.html");
    const panel = readFileSync(new URL("../src/sidebar/panel.ts", import.meta.url), "utf8");
    assert.match(panel, /if \(!d \|\| e\.source !== frame\.contentWindow\) return;[\s\S]{0,1600}relayAppToWorker\(d, tabId, "devtools"/, "panel.ts relays app messages only after the e.source check on its own app frame");
});

// --- R15: a task ask of one run, with another run's inbox on the same tab ---

test("R15: run A's task ask is refused from a tab carrying run B's live inbox; during its own live turn, A's ask is accepted from its inbox's tab and refused from another", async () => {
    const A = fresh("r15a"), B = fresh("r15b"); const T = 127, U = 128;
    holds(A, U);
    runInboxes.set(B, { tabId: T, queue: [] });
    const hA = hosted(A), hB = hosted(B);
    try {
        const tA = task(A);
        const a = await waitAsk(A, tA);
        send({ type: "SET_APPROVAL", payload: a.payload() }, tabSender(T));
        await flush();
        assert.equal(a.box.settled, false, "the tab hosting run B's inbox answered run A's ask");
    } finally { await cleanup(A, hA.unhost); await cleanup(B, hB.unhost); }
    const C = fresh("r15c"); const T2 = 129, U2 = 130;
    runInboxes.set(C, { tabId: T2, queue: [] });
    const hC = hosted(C);
    try {
        const tC = task(C);
        const c = await waitAsk(C, tC);
        send({ type: "SET_APPROVAL", payload: c.payload() }, tabSender(U2));
        await flush();
        assert.equal(c.box.settled, false, "another tab answered during the live turn");
        send({ type: "SET_APPROVAL", payload: c.payload() }, tabSender(T2));
        await flush();
        assert.equal(c.box.settled, true, "the inbox's tab answered during the live turn");
        assert.equal(c.box.outcome.state, "allowed");
    } finally { await cleanup(C, hC.unhost); }
});

// --- R16: answer value parity between the between-turns path and today's inbox path ---

test("R16: the decision values the between-turns path accepts resolve exactly as the live-turn path does (absent/falsy denies, any truthy approves)", async () => {
    const cases = [true, false, undefined, null, 0, 1, "", "yes", "false", {}, []];
    const seen = { between: [], live: [] };
    for (const decision of cases) {
        const [rb, rl] = [fresh("r16b"), fresh("r16l")];
        const T = 131;
        holds(rb, T);
        runInboxes.set(rl, { tabId: T, queue: [] });
        const hb = hosted(rb), hl = hosted(rl);
        try {
            const tb = task(rb), tl = task(rl);
            const ab = await waitAsk(rb, tb);
            const al = await waitAsk(rl, tl);
            const payload = (a) => ({ runId: a.payload().runId, seq: 4, ask: a.askId, ...(decision === undefined ? {} : { decision }) });
            send({ type: "SET_APPROVAL", payload: payload(ab) }, tabSender(T));
            send({ type: "SET_APPROVAL", payload: payload(al) }, tabSender(T));
            await flush();
            assert.equal(ab.box.settled, true, `between turns, decision ${JSON.stringify(decision)}: not resolved`);
            assert.equal(al.box.settled, true, `live turn, decision ${JSON.stringify(decision)}: not resolved`);
            seen.between.push(ab.box.outcome.state);
            seen.live.push(al.box.outcome.state);
        } finally { await cleanup(rb, hb.unhost); await cleanup(rl, hl.unhost); }
    }
    assert.deepEqual(seen.between, seen.live, "the between-turns path decided differently from the live-turn path");
    assert.deepEqual(seen.between, ["allowed", "denied", "denied", "denied", "denied", "allowed", "denied", "allowed", "allowed", "allowed", "allowed"],
        "pinned parity: truthy approves, absent/falsy denies, as SET_APPROVAL always did");
});

// --- R17: a tabless extension-page sender still answers between turns ---

test("R17: a tabless extension-page sender (chat page, DevTools panel) still answers a between-turns task ask; a bare or web sender does not", async () => {
    const runId = fresh("r17"); const T = 132;
    holds(runId, T);
    const h = hosted(runId);
    try {
        const t = task(runId);
        const a = await waitAsk(runId, t);
        send({ type: "SET_APPROVAL", payload: a.payload() }, {});
        send({ type: "SET_APPROVAL", payload: a.payload() }, { url: "https://evil.example/" });
        send({ type: "SET_APPROVAL", payload: a.payload() }, { id: "someone-else", url: "chrome-extension://other/sidebar.html" });
        await flush();
        assert.equal(a.box.settled, false, "a bare, web or foreign-extension sender resolved the ask");
        send({ type: "SET_APPROVAL", payload: a.payload() }, EXT);
        await flush();
        assert.equal(a.box.settled, true, "positive control: the extension page's answer resolved it");
        assert.equal(a.box.outcome.state, "allowed");
    } finally { await cleanup(runId, h.unhost); }
});

// --- E7 (W10): the __mlApprovals hook lists and answers only an externally-resolvable ask ---

test("E7: __mlApprovals leaves a ui-routed task ask off its list and refuses to resolve it; a both-routed one lists with its task and resolves through the hook", async () => {
    const hook = globalThis.__mlApprovals;
    assert.ok(hook && typeof hook.list === "function" && typeof hook.resolve === "function", "positive control: the hook is installed by background.ts");
    for (const routing of ["ui", "both"]) {
        const runId = fresh(`e7-${routing}`); const T = 133;
        holds(runId, T);
        const h = hosted(runId, { routing });
        try {
            const t = task(runId);
            const a = await waitAsk(runId, t);
            const listed = hook.list().filter((d) => d.runId === runId);
            if (routing === "ui") {
                assert.deepEqual(listed, [], "a ui-routed task ask is in the external list");
                assert.equal(hook.resolve(a.key, true), false, "the hook resolved a ui-routed task ask");
                await flush();
                assert.equal(a.box.settled, false, "the ask was settled through the hook");
                assert.deepEqual(keysOf(runId), [a.key], "the ask is still waiting");
            } else {
                assert.equal(listed.length, 1, "the both-routed task ask is listed externally");
                assert.equal(listed[0].key, a.key);
                assert.equal(listed[0].task?.id, t, "the listed descriptor carries the task id");
                assert.equal(hook.resolve(a.key, true), true, "positive control: the hook resolves an external task ask");
                await flush();
                assert.equal(a.box.settled, true);
                assert.equal(a.box.outcome.state, "allowed");
            }
        } finally { await cleanup(runId, h.unhost); }
    }
});
