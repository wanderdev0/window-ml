// task-ask-ends.test.mjs — a detached task's waiting ask when the task ends first (docs/spec/ASYNC_CALLS.md, "Asks from a
// detached cell", "When the task, the run or the worker ends first"): the cell finishes or fails (`finished`), a person or
// the model cancels it (`cancelled`), its turn ends or its run is released (`run-ended`). The ask settles `ended` with that
// `taskEnd`, its card is gone, an asks queued behind it settle the same way with no card, and another task's ask waits on.
// The worker-restart ends (`restart`, `ask-lost`) need the durable row and have their own rows.
//
// The real sw-asks.ts and sw-tasks.ts under a mocked `chrome`; the clock is mocked.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { hostTaskAsks, raiseAsk } = await import("../src/sw/sw-asks.ts");
const { detachTask, stopTaskByPerson, endTurnTasks, endTasks, taskAction, cancelPageTasks } = await import("../src/sw/sw-tasks.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");

// No real timer: an ask left waiting fails its row instead of holding the run for minutes.
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
let n = 0;

/** One running detached task of `runId` whose end the row decides: `end(o)` settles it as the executor would. */
function task(runId, { turnBound = false } = {}) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool: turnBound ? "exec" : "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4,
        exec: { pageBound: false, turnBound, cancel: async () => { end({ status: "cancelled", text: "cancelled", result: null }); return { confirmed: true, text: "cancelled" }; }, tail: () => "", tailAbsent: "", settled } });
    return { id, end };
}
/** A run hosting its task asks. */
function run() {
    const runId = `run-e-${++n}`;
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)) });
    return { runId, seq: 4, events, unhost };
}
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
const eventsFor = (events, askId) => events.filter((e) => e.kind === "agent-task-ask" && e.ask?.id === askId);
/** A gated call from task `id` of the run, arriving now. */
const call = (c, id, url = "https://api.example/1") => raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: { ...FACTS, url }, task: { id, arrivedAt: Date.now() } });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
/** The call's outcome once the end has run, or a failed row when it is still waiting. */
async function settledNow(p) {
    const r = await Promise.race([p, flush().then(() => "still waiting")]);
    assert.notEqual(r, "still waiting", "settled by the task's end, not left waiting");
    return r;
}
/** The ask settled `ended` with `taskEnd`, its last event says so, and its card is gone. */
function endedWith(c, o, taskEnd) {
    assert.deepEqual([o.allowed, o.state], [false, "ended"]);
    const last = eventsFor(c.events, o.askId).at(-1);
    assert.deepEqual([last.ask.state, last.ask.taskEnd], ["ended", taskEnd]);
    assert.deepEqual(keysOf(c.runId), [], "no card left");
}
/** A task with one ask showing. */
async function waiting(c, opts) {
    const t = task(c.runId, opts);
    const p = call(c, t.id);
    await flush();
    assert.equal(keysOf(c.runId).length, 1, "its card shows");
    return { ...t, p };
}

// --- the task's own end ---

test("the cell finishes while its ask waits: the ask settles ended, taskEnd \"finished\", and its card is gone", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        t.end({ status: "done", text: "ok", result: null });
        endedWith(c, await settledNow(t.p), "finished");
    } finally { c.unhost(); }
});

test("the cell fails while its ask waits: taskEnd \"finished\" too", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        t.end({ status: "failed", text: "boom", result: null });
        endedWith(c, await settledNow(t.p), "finished");
    } finally { c.unhost(); }
});

// --- a cancel ---

test("the person stops the task from the task list while its ask waits: taskEnd \"cancelled\"", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        await stopTaskByPerson(c.runId, t.id);
        endedWith(c, await settledNow(t.p), "cancelled");
    } finally { c.unhost(); }
});

test("the model cancels the task with the task tool while its ask waits: taskEnd \"cancelled\"", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        await taskAction(c.runId, { op: "cancel", id: t.id });
        endedWith(c, await settledNow(t.p), "cancelled");
    } finally { c.unhost(); }
});

// --- the run's end ---

test("a turn-bound task's turn ends while its ask waits: taskEnd \"run-ended\"", async () => {
    const c = run();
    try {
        const t = await waiting(c, { turnBound: true });
        await endTurnTasks(c.runId);
        endedWith(c, await settledNow(t.p), "run-ended");
    } finally { c.unhost(); }
});

test("the run is released while a task's ask waits: taskEnd \"run-ended\", never \"cancelled\" from the cancel it makes", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        await endTasks(c.runId);
        const o = await settledNow(t.p);
        endedWith(c, o, "run-ended");
        assert.ok(eventsFor(c.events, o.askId).every((e) => e.ask.taskEnd !== "cancelled"));
    } finally { c.unhost(); }
});

// --- the run's page changes ---

/** A page-bound task of the run with one ask showing, whose cancel is confirmed or not. */
async function pageTask(c, confirmed) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(c.runId, { tool: "exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4,
        exec: { pageBound: true, turnBound: false, cancel: async () => ({ confirmed, text: "" }), tail: () => "", tailAbsent: "", settled } });
    const p = call(c, id);
    await flush();
    assert.equal(keysOf(c.runId).length, 1, "its card shows");
    return { id, p, end };
}

for (const [confirmed, status, line] of [[true, "cancelled", "it ran in the page this run left"], [false, "orphaned", "it ran in the page this run left, and its cancel was not confirmed"]]) {
    test(`the run's page changes while a page-bound task's ask waits, its cancel ${confirmed ? "confirmed" : "not confirmed"}: taskEnd "page-left", and the model reads today's line byte for byte`, async () => {
        const c = run();
        runInboxes.set(c.runId, { tabId: 1, queue: [] });
        try {
            const t = await pageTask(c, confirmed);
            await cancelPageTasks(c.runId);
            endedWith(c, await settledNow(t.p), "page-left");
            assert.deepEqual(runInboxes.get(c.runId).queue.map((q) => q.text), [`[task ${t.id} ${status}: ${line}]`], "the model's text is today's, no new string");
        } finally { c.unhost(); runInboxes.delete(c.runId); }
    });
}

// --- what else the end touches ---

test("an ask queued behind the waiting one settles ended with the same taskEnd, one event, never a card", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        const queued = call(c, t.id, "https://api.example/2");
        await flush();
        assert.equal(keysOf(c.runId).length, 1, "still one card");
        t.end({ status: "done", text: "ok", result: null });
        endedWith(c, await settledNow(t.p), "finished");
        const q = await settledNow(queued);
        endedWith(c, q, "finished");
        const mine = eventsFor(c.events, q.askId);
        assert.equal(mine.length, 1, "born settled");
    } finally { c.unhost(); }
});

test("another task's ask keeps waiting when one task ends", async () => {
    const c = run();
    try {
        const a = await waiting(c);
        const b = task(c.runId);
        const pb = call(c, b.id, "https://api.example/b");
        await flush();
        assert.equal(keysOf(c.runId).length, 2);
        a.end({ status: "done", text: "ok", result: null });
        await settledNow(a.p);
        assert.equal(keysOf(c.runId).length, 1, "the other card stays");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        assert.equal((await pb).state, "allowed");
    } finally { c.unhost(); }
});

test("an Approve that arrives after the task ended runs nothing: the ask stays ended", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        const key = keysOf(c.runId)[0];
        t.end({ status: "done", text: "ok", result: null });
        const o = await settledNow(t.p);
        resolveApproval(key, { approved: true, source: "user" });
        await flush();
        assert.equal(eventsFor(c.events, o.askId).at(-1).ask.state, "ended");
    } finally { c.unhost(); }
});

test("an ask answered before the task ended keeps its answer and carries no taskEnd", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        resolveApproval(keysOf(c.runId)[0], { approved: false, source: "user" });
        const o = await t.p;
        t.end({ status: "done", text: "ok", result: null });
        await flush();
        const last = eventsFor(c.events, o.askId).at(-1);
        assert.deepEqual([last.ask.state, last.ask.taskEnd], ["denied", undefined]);
    } finally { c.unhost(); }
});
