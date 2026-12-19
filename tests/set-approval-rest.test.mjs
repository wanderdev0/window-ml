// set-approval-rest.test.mjs — the person's "Deny the rest" answer to a detached task's ask reaches the worker on the
// existing SET_APPROVAL decision object (docs/spec/ASYNC_CALLS.md, "The contract"): `{ approved: false, rest: true }`.
// The real src/background.ts message listener, sw-asks.ts, sw-tasks.ts and sw-consent.ts in one process, under a mocked
// `chrome` (a Proxy answers every API this file does not use).

import { test } from "node:test";
import assert from "node:assert/strict";

const mk = (name) => new Proxy(function () {}, {
    get: (t, k) => k in t ? t[k] : k === "then" ? undefined : k === "addListener" || k === "removeListener" || k === "hasListener" ? () => {} : mk(`${name}.${String(k)}`),
    apply: () => Promise.resolve([]),
});
const listeners = [];
const store = () => ({ get: async () => ({}), set: async () => {}, remove: async () => {}, onChanged: { addListener() {} } });
globalThis.chrome = mk("chrome");
chrome.runtime = { id: "test", getURL: (p) => `chrome-extension://test/${p}`, onMessage: { addListener: (f) => { listeners.push(f); } }, onConnect: { addListener() {} }, sendMessage: async () => ({}), getManifest: () => ({ version: "1" }) };
chrome.storage = { local: store(), session: store(), sync: store(), onChanged: { addListener() {} } };
chrome.alarms = { create() {}, clear: async () => true, getAll: async () => [], onAlarm: { addListener() {} } };

await import("../src/background.ts");
const { hostAsks, hostTaskAsks, raiseAsk, REST_REFUSED } = await import("../src/sw/sw-asks.ts");
const { detachTask } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { approvalPayload, approvalKey } = await import("../src/approval-key.ts");
const { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_RELAYED_EXTRA } = await import("../src/page-relay.ts");

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
const OWN = { id: "test", url: "chrome-extension://test/sidebar.html" };
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
let n = 0;

/** Sends a message to the worker's real listener, as `sender`. */
function send(message, sender = OWN) {
    for (const f of listeners) if (f(message, sender, () => {}) === true) break;
}
/** One running detached task of a fresh run, and the run's task-ask surface; `call` raises a task ask. */
function detached(routing = "ui") {
    const runId = `run-rest-${++n}`;
    const unhost = hostTaskAsks({ runId, routing, emit: () => {} });
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4,
        exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const call = () => raiseAsk(runId, 4, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id, arrivedAt: Date.now() } });
    return { runId, id, unhost, call };
}
/** The payload the surfaces send for the waiting ask of `t`. */
const answer = (t, extra) => { const [key] = keysOf(t.runId); return { runId: t.runId, seq: 4, ask: key.slice(key.indexOf("#") + 1), ...extra }; };
/** Whether the task's NEXT call is asked of the person (true) or refused at once (false); the ask it raises is denied. */
async function asksNext(t) {
    const p = t.call();
    await flush();
    const keys = keysOf(t.runId);
    for (const k of keys) resolveApproval(k, { approved: false, source: "user" });
    const o = await p;
    return { asked: keys.length > 0, o };
}

// --- Deny the rest on SET_APPROVAL (ASYNC_CALLS.md, the contract) ---

test("a: SET_APPROVAL with decision false and rest true gives the pending approval a decision carrying rest: true and source user", async () => {
    let got = null;
    pendingApprovals.set("run-rest-a:3", { resolve: (d) => { got = d; }, descriptor: { key: "run-rest-a:3", runId: "run-rest-a", seq: 3, step: 3, tool: "exec", arguments: {}, ts: 0, routing: "ui" } });
    send({ type: "SET_APPROVAL", payload: { runId: "run-rest-a", seq: 3, decision: false, rest: true, feedback: "no" } });
    assert.ok(got, "the decision reached the resolver");
    assert.equal(got.rest, true);
    assert.deepEqual([got.approved, got.source, got.feedback], [false, "user", "no"]);
});

test("a: on a real task ask, the person's Deny the rest refuses the task's later would-ask call with cause rest", async () => {
    const t = detached();
    try {
        const p = t.call();
        await flush();
        send({ type: "SET_APPROVAL", payload: answer(t, { decision: false, rest: true }) });
        assert.equal((await p).state, "denied");
        const { asked, o } = await asksNext(t);
        assert.equal(asked, false, "the next call is not asked of the person");
        assert.deepEqual([o.state, o.note], ["denied", REST_REFUSED]);
    } finally { t.unhost(); }
});

test("a: a plain deny of a task ask is not Deny the rest: the next call asks again", async () => {
    const t = detached();
    try {
        const p = t.call();
        await flush();
        send({ type: "SET_APPROVAL", payload: answer(t, { decision: false }) });
        await p;
        assert.equal((await asksNext(t)).asked, true);
    } finally { t.unhost(); }
});

test("a: a deny whose rest is not the boolean true (\"true\", 1, {}) is a plain deny: the worker sets no Deny the rest and the next call asks again", async () => {
    for (const rest of ["true", 1, {}]) {
        const t = detached();
        try {
            const p = t.call();
            await flush();
            send({ type: "SET_APPROVAL", payload: answer(t, { decision: false, rest }) });
            assert.equal((await p).state, "denied", JSON.stringify(rest));
            assert.equal((await asksNext(t)).asked, true, `rest ${JSON.stringify(rest)} set no Deny the rest`);
        } finally { t.unhost(); }
    }
});

test("b: rest on an approve is dropped: the decision has no rest key, and the task asks again", async () => {
    let got = null;
    pendingApprovals.set("run-rest-b:3", { resolve: (d) => { got = d; }, descriptor: { key: "run-rest-b:3", runId: "run-rest-b", seq: 3, step: 3, tool: "exec", arguments: {}, ts: 0, routing: "ui" } });
    send({ type: "SET_APPROVAL", payload: { runId: "run-rest-b", seq: 3, decision: true, rest: true } });
    assert.ok(got);
    assert.equal(got.approved, true);
    assert.equal("rest" in got, false);
    const t = detached();
    try {
        const p = t.call();
        await flush();
        send({ type: "SET_APPROVAL", payload: answer(t, { decision: true, rest: true }) });
        assert.equal((await p).state, "allowed");
        assert.equal((await asksNext(t)).asked, true, "an approve with rest set no Deny the rest");
    } finally { t.unhost(); }
});

test("c: rest on an attached nested ask settles as an ordinary deny and the step may ask again", async () => {
    const runId = `run-rest-c${++n}`;
    const ctl = new AbortController();
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, emit: () => {}, stepOf: () => 4, running: () => true });
    try {
        const p = raiseAsk(runId, 4, { kind: "sh", facts: { argv: ["ls"] } });
        await flush();
        const [key] = keysOf(runId);
        send({ type: "SET_APPROVAL", payload: { runId, seq: 4, ask: key.slice(key.indexOf("#") + 1), decision: false, rest: true, feedback: "x" } });
        const o = await p;
        assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", "x"]);
        const p2 = raiseAsk(runId, 4, { kind: "sh", facts: { argv: ["ls"] } });
        await flush();
        assert.equal(keysOf(runId).length, 1, "the next ask is asked of the person, not refused");
        resolveApproval(keysOf(runId)[0], { approved: true, source: "user" });
        assert.equal((await p2).state, "allowed");
    } finally { unhost(); }
});

test("d: SET_APPROVAL is in no page relay table", () => {
    assert.equal(HANDLE_MAP.SET_APPROVAL, undefined);
    assert.equal(PAGE_STARTED_TYPES.has("SET_APPROVAL"), false);
    assert.equal(PAGE_RELAYED_EXTRA.includes("SET_APPROVAL"), false);
});

test("d: a SET_APPROVAL carrying rest from a tab that does not host the run leaves the task ask pending", async () => {
    const t = detached();
    runInboxes.set(t.runId, { tabId: 7, queue: [] });
    try {
        const p = t.call();
        await flush();
        const payload = answer(t, { decision: false, rest: true });
        send({ type: "SET_APPROVAL", payload }, { tab: { id: 9 }, url: "https://evil.example/" });
        send({ type: "SET_APPROVAL", payload }, { url: "https://evil.example/" });
        await flush();
        assert.equal(keysOf(t.runId).length, 1, "still pending");
        send({ type: "SET_APPROVAL", payload }, { tab: { id: 7 }, url: "https://site.example/" });
        assert.equal((await p).state, "denied", "positive control: the run's own tab answers");
        assert.equal((await asksNext(t)).asked, false, "and its rest stands");
    } finally { runInboxes.delete(t.runId); t.unhost(); }
});

test("f: a deny carrying rest whose source is not user is a plain deny and sets no Deny the rest", async () => {
    for (const source of ["external", "policy", "worker"]) {
        const t = detached();
        try {
            const p = t.call();
            await flush();
            resolveApproval(keysOf(t.runId)[0], { approved: false, rest: true, source });
            assert.equal((await p).state, "denied");
            assert.equal((await asksNext(t)).asked, true, `source ${source}`);
        } finally { t.unhost(); }
    }
});

test("f: __mlApprovals.resolve with rest set sets no Deny the rest", async () => {
    const t = detached("both");
    try {
        const p = t.call();
        await flush();
        assert.equal(globalThis.__mlApprovals.resolve(keysOf(t.runId)[0], { approved: false, rest: true }), true);
        assert.equal((await p).state, "denied");
        assert.equal((await asksNext(t)).asked, true);
    } finally { t.unhost(); }
});

// --- approvalPayload: rest passes only as true ---

test("e: approvalPayload passes rest only as the boolean true", () => {
    const base = { hash: "h", seq: 2, decision: false };
    assert.equal(approvalPayload({ ...base, rest: true }).rest, true);
    for (const rest of ["true", 1, false, null, undefined, {}, [true]]) assert.equal("rest" in approvalPayload({ ...base, rest }), false, JSON.stringify(rest));
    assert.equal("rest" in approvalPayload(base), false);
    assert.equal(approvalKey("h", 2, approvalPayload({ ...base, rest: true }).ask), "h:2");
});
