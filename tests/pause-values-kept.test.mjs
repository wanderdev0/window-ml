// pause-values-kept.test.mjs — the values a cell reported for its asking call, from the request to the ask: read as plain
// data beside the site, masked and then cut in the worker (src/sw/sw-ask-values.ts), held to the call's own names, on the
// ask from its first event, and never in what a page reads. DISPLAY ONLY: the facts are what is approved.
//
// The real sw-asks.ts and sw-ask-values.ts under a mocked `chrome`, with a registered value and a real privacy switch.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

let L = {}, S = {}, sync = {};
const pick = (m, k) => (k == null ? { ...m } : Object.fromEntries((Array.isArray(k) ? k : typeof k === "string" ? [k] : Object.keys(k)).filter((x) => x in m).map((x) => [x, structuredClone(m[x])])));
const area = (get) => ({
    get: async (k) => pick(get(), k),
    set: async (o) => { Object.assign(get(), structuredClone(o)); },
    remove: async (k) => { for (const x of [k].flat()) delete get()[x]; },
});
const ev = () => ({ addListener() {} });
globalThis.chrome = {
    runtime: { id: "x", onMessage: ev(), getManifest: () => ({ version: "0" }), getURL: (p) => `chrome-extension://x/${p}`, sendMessage: async (m) => (m.type === "PY_TAIL" ? { running: true, text: "" } : {}) },
    offscreen: { hasDocument: async () => true },
    storage: { local: area(() => L), session: area(() => S), sync: { get: async (d) => ({ ...(d ?? {}), ...sync }), set: async () => {} }, onChanged: ev() },
    permissions: { contains: async () => true },
    windows: { getLastFocused: async () => ({ focused: true, incognito: false, tabs: [] }) },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: { query: async () => [], get: async () => { throw new Error("No tab with id"); }, sendMessage: async () => undefined, onRemoved: ev(), onReplaced: ev(), onCreated: ev(), onUpdated: ev() },
};

const { ASK_VALUE_SENT_MAX, sentSiteOf } = await import("../src/ask-values.ts");
const { ASK_VALUE_SHOWN_MAX, keptAskValues } = await import("../src/sw/sw-ask-values.ts");
const { hostAsks, hostTaskAsks, moveStepAsks, raiseAsk } = await import("../src/sw/sw-asks.ts");
const { detachTask, endTasks, hydrateTasks, dropAllTaskMemory } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { serveWireCall } = await import("../src/sw/ml-wire-serve.ts");
const { withoutAskValues, withoutPageWhy } = await import("../src/event-admission.ts");
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const P = await import("../src/sw/sw-privacy.ts");

const VALUE = "correct-horse-battery-staple-0042";
/** Every piece of {@link VALUE} of eight characters. */
const PIECES = Array.from({ length: VALUE.length - 7 }, (_, i) => VALUE.slice(i, i + 8));
const holdsPiece = (text) => PIECES.some((p) => text.includes(p));
const CODE = "urls = [1]\ni = 0\nr = ml.fetch(urls[i])";
const SITE = { line: 3, col: 4, endLine: 3, endCol: 21 };
const FACTS = { url: "https://api.example/1", effects: { reads: ["network"] } };
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
let n = 0;

beforeEach(() => {
    L = {}; S = { [P.PRIVACY_SESSION_KEY]: true }; sync = {};
    P.__resetPrivacyCopy();
    _setRegistryForTest([{ name: "vault", value: VALUE }]);
});
const cover = (tab) => { L = { [P.PRIVACY_KEY]: { all: false, tabs: [tab], urls: {}, pending: [] } }; P.__resetPrivacyCopy(); };
const one = async (text, name = "urls") => (await keptAskValues("run", 7, [{ name, text }]))?.[0]?.text;

/** A running step that hosts asks, its events, and one ask raised from it. */
function step(values, { hook = (sent) => keptAskValues("run", 7, sent), code = CODE } = {}) {
    const runId = `run-values-${++n}`, ctl = new AbortController(), events = [];
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: (_seq, asks, live) => events.push(structuredClone({ asks, live })), stepOf: () => 1, running: () => true, code: () => code, ...(hook ? { values: hook } : {}) });
    const p = raiseAsk(runId, 4, { kind: "fetch", consumer: "fetch", facts: FACTS, site: { ...SITE, call: "ml.fetch", ...(values ? { values } : {}) } });
    const key = () => [...pendingApprovals.keys()].find((k) => k.startsWith(`${runId}:`));
    const end = async () => { resolveApproval(key(), { approved: false, source: "user" }); await p; unhost(); };
    return { runId, events, p, key, end, unhost };
}

// --- the request: the values ride inside the site ---

test("a site keeps its good values, and loses only bad ones", () => {
    assert.deepEqual(sentSiteOf({ ...SITE, values: [{ name: "i", text: "3" }], more: 1 }), { ...SITE, values: [{ name: "i", text: "3" }] });
    for (const values of [undefined, [], "x", [{ name: "i" }], [{ name: "i", text: 3 }]]) assert.deepEqual(sentSiteOf({ ...SITE, values }), SITE);
    assert.equal(sentSiteOf({ values: [{ name: "i", text: "3" }] }), undefined, "values with no span are nothing");
});

test("the wire hands the member the checked values with the site, and never as an argument", async () => {
    const seen = [];
    const member = { run: () => 1, at: (site, ...a) => { seen.push([site, a]); return 2; } };
    await serveWireCall({ seq: 1, call: "m", args: ["x"], run: null, site: { ...SITE, values: [{ name: "i", text: "3", more: 1 }] } }, { run: null, members: { m: member }, later: () => {}, isOpen: () => true, scrub: async (s) => s });
    assert.deepEqual(seen, [[{ ...SITE, values: [{ name: "i", text: "3" }] }, ["x"]]]);
});

// --- masked, then cut ---

test("a registered value is masked wherever it stands, and no piece of it is left at the cut", async () => {
    for (let at = 0; at <= ASK_VALUE_SHOWN_MAX + 5; at++) {
        const text = await one(`${"a".repeat(at)}${VALUE}${"b".repeat(100)}`);
        assert.equal(holdsPiece(text), false, `at ${at}: ${text}`);
        assert.ok(text.length <= ASK_VALUE_SHOWN_MAX + 1, `at ${at}`);
        assert.ok(text.endsWith("…"), `at ${at}`);
    }
});

test("a value the sandbox's own limit cut leaves no piece", async () => {
    const long = `${VALUE}${"/".repeat(500)}${VALUE}`;
    _setRegistryForTest([{ name: "vault", value: long }]);
    for (const at of [0, 1, 40, 79]) assert.equal(holdsPiece(await one(`${"a".repeat(at)}${long}`.slice(0, ASK_VALUE_SENT_MAX))), false, `at ${at}`);
    assert.equal(holdsPiece(await one(`"${long}`.slice(0, ASK_VALUE_SENT_MAX - 1))), false, "a unit short, where a character of two units stood");
});

test("a value written with JSON's escapes is masked in that form", async () => {
    _setRegistryForTest([{ name: "vault", value: 'quote"line\nend-of-it' }]);
    assert.equal((await one(JSON.stringify('x quote"line\nend-of-it'))).includes("line"), false);
});

test("a short value is as it was sent; a long one is 80 characters and a mark", async () => {
    assert.equal(await one("3"), "3");
    assert.equal(await one("x".repeat(80)), "x".repeat(80));
    assert.equal(await one("x".repeat(81)), `${"x".repeat(80)}…`);
});

test("a name that holds a registered value goes, with its value", async () => {
    _setRegistryForTest([{ name: "vault", value: "hunter2_hunter2" }]);
    assert.deepEqual(await keptAskValues("run", 7, [{ name: "hunter2_hunter2", text: "1" }, { name: "i", text: "2" }]), [{ name: "i", text: "2" }]);
});

test("secrets that cannot be read keep no value", async () => {
    const get = globalThis.chrome.storage.sync.get;
    globalThis.chrome.storage.sync.get = async () => { throw new Error("no"); };
    try { assert.equal(await keptAskValues("run", 7, [{ name: "i", text: "3" }]), undefined); } finally { globalThis.chrome.storage.sync.get = get; }
});

// --- a covered run ---

test("a run privacy mode covers keeps no value, and its ask is raised without one", async () => {
    cover(7);
    assert.equal(await keptAskValues("run", 7, [{ name: "i", text: "3" }]), undefined);
    assert.deepEqual(await keptAskValues("run", 8, [{ name: "i", text: "3" }]), [{ name: "i", text: "3" }], "control: another tab");
    const s = step([{ name: "i", text: "3" }]);
    await flush();
    assert.equal(s.events[0].asks[0].state, "pending");
    assert.equal(JSON.stringify(s.events).includes('"values"'), false);
    await s.end();
});

// --- on the ask, with the card ---

test("the FIRST event of an ask has its values, in the call's order, and only for the call's names", async () => {
    const s = step([{ name: "i", text: "3" }, { name: "other", text: "9" }, { name: "urls", text: `["${VALUE}"]` }]);
    await flush();
    assert.equal(s.events.length, 1, "nothing was drawn before them");
    for (const a of [s.events[0].asks[0], s.events[0].live[0]]) {
        assert.deepEqual(a.values.map((v) => v.name), ["urls", "i"]);
        assert.equal(holdsPiece(JSON.stringify(a.values)), false);
    }
    await s.end();
    assert.deepEqual(s.events.at(-1).asks[0].values, s.events[0].asks[0].values, "the settled ask keeps them");
});

test("a value never changes a fact, nor what the gate holds", async () => {
    const s = step([{ name: "urls", text: '["https://elsewhere.example/"]' }]);
    await flush();
    assert.deepEqual(s.events[0].live[0].facts, FACTS);
    assert.deepEqual(s.events[0].live[0].values, [{ name: "urls", text: '["https://elsewhere.example/"]' }]);
    assert.equal(JSON.stringify(pendingApprovals.get(s.key()).descriptor).includes("elsewhere"), false);
    await s.end();
});

test("no site, no values: a call whose span is not the member's shows none", async () => {
    const s = step([{ name: "i", text: "3" }], { code: "x = 1" });
    await flush();
    assert.equal("site" in s.events[0].asks[0] || "values" in s.events[0].asks[0], false);
    await s.end();
});

test("a host with no rule for values, or one whose rule fails, asks with none", async () => {
    for (const hook of [null, async () => { throw new Error("no"); }]) {
        const s = step([{ name: "i", text: "3" }], { hook });
        await flush();
        assert.equal(s.events[0].asks[0].state, "pending");
        assert.equal("values" in s.events[0].asks[0], false);
        await s.end();
    }
});

// --- a detached cell ---

test("a task's ask has its values, its stored row keeps them, and a stored row with bad ones shows none", async () => {
    const runId = `run-values-${++n}`, events = [];
    const host = () => hostTaskAsks({ runId, routing: "ui", emit: (e) => events.push(structuredClone(e)), values: (sent) => keptAskValues(runId, 7, sent) });
    let unhost = host();
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, what: "x", cell: CODE, ref: { kind: "py", cell: `cell-${n}`, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: () => "", settled: new Promise(() => {}) } });
    void raiseAsk(runId, 4, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id, arrivedAt: Date.now() }, site: { ...SITE, call: "ml.fetch", values: [{ name: "i", text: "3" }] } });
    await flush();
    const want = [{ name: "i", text: "3" }];
    assert.deepEqual(events[0].ask.values, want);
    const key = `ml_tasks:${runId}`, row = () => S[key].find((r) => r.id === id);
    assert.deepEqual(row().askWaiting.values, want);
    const stored = structuredClone(S);
    for (const [values, kept] of [[want, want], [[{ name: "i", text: 3 }], undefined], ["x", undefined], [undefined, undefined]]) {
        for (const k of [...pendingApprovals.keys()]) pendingApprovals.delete(k);
        unhost(); dropAllTaskMemory();
        S = structuredClone(stored);
        row().askWaiting.values = values;
        const W = await import(`../src/sw/sw-asks.ts?worker=values${++n}`);
        const seen = [];
        unhost = W.hostTaskAsks({ runId, routing: "ui", emit: (e) => seen.push(structuredClone(e)) });
        await hydrateTasks(runId);
        await W.sweepTaskAsks(runId);
        assert.equal(seen.at(-1).ask.state, "ended");
        assert.deepEqual(seen.at(-1).ask.values, kept, JSON.stringify(values));
    }
    unhost();
    await endTasks(runId);
});

test("an ask that moves with its cell to a task keeps its values", async () => {
    const s = step([{ name: "i", text: "3" }]), events = [];
    await flush();
    const unhost = hostTaskAsks({ runId: s.runId, routing: "ui", emit: (e) => events.push(structuredClone(e)) });
    const id = detachTask(s.runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, what: "x", cell: CODE, ref: { kind: "py", cell: `cell-${n}`, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: () => "", settled: new Promise(() => {}) } });
    moveStepAsks(s.runId, 4, id);
    await flush();
    assert.deepEqual(events.at(-1).ask.values, [{ name: "i", text: "3" }]);
    await s.end(); unhost();
    await endTasks(s.runId);
});

// --- a page ---

test("a page's dump of an event, and an event a page adds, hold no value of an ask", () => {
    const ask = { id: "a1", kind: "fetch", facts: FACTS, state: "pending", site: SITE, values: [{ name: "i", text: "3" }] };
    const { values: _v, ...bare } = ask;
    for (const strip of [withoutAskValues, withoutPageWhy]) assert.deepEqual(strip({ kind: "agent-step", step: 1, asks: [ask, bare] }), { kind: "agent-step", step: 1, asks: [bare, bare] });
    assert.deepEqual(withoutAskValues({ kind: "agent-task-ask", ask }), { kind: "agent-task-ask", ask: bare });
    const none = { kind: "agent-step", asks: [bare] };
    assert.equal(withoutAskValues(none), none);
});
