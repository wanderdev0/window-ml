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
const { hostTaskAsks, raiseAsk, ASK_WAIT_MS } = await import("../src/sw/sw-asks.ts");
const { detachTask, stopTaskByPerson, endTurnTasks, endTasks, taskAction, cancelPageTasks, onTaskEnd, taskRowsOf, dropAllTaskMemory, hydrateTasks } = await import("../src/sw/sw-tasks.ts");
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
/** A run hosting its task asks; `keep` is the stored scrub. */
function run({ keep } = {}) {
    const runId = `run-e-${++n}`;
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)), ...(keep ? { keep } : {}) });
    return { runId, seq: 4, events, unhost };
}
/** One running detached task whose cancel stays pending until `release()`. */
function stuckTask(runId, { turnBound = false } = {}) {
    let end, release;
    const settled = new Promise((r) => { end = r; });
    const gate = new Promise((r) => { release = r; });
    const id = detachTask(runId, { tool: turnBound ? "exec" : "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4,
        exec: { pageBound: false, turnBound, cancel: async () => { await gate; end({ status: "cancelled", text: "cancelled", result: null }); return { confirmed: true, text: "cancelled" }; }, tail: () => "", tailAbsent: "", settled } });
    return { id, end, release };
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

// --- the run's end with an ask queued (the review of bb1d9690, finding 1) ---

test("the run ends with an ask queued behind a showing one: both settle as the showing one does, and no card shows after", async () => {
    const c = run();
    const t = task(c.runId);
    const p1 = call(c, t.id);
    const p2 = call(c, t.id, "https://api.example/2");
    await flush();
    assert.equal(keysOf(c.runId).length, 1);
    c.unhost();
    const o1 = await settledNow(p1);
    const o2 = await settledNow(p2);
    await flush();
    assert.deepEqual(keysOf(c.runId), [], "no card after the run's end");
    assert.ok(!c.events.some((e) => e.kind === "agent-task-ask" && e.ask.id === o2.askId && e.ask.state === "pending"), "the queued one never showed");
    const last = (o) => eventsFor(c.events, o.askId).at(-1).ask;
    assert.deepEqual([o1.state, o1.note, last(o1).taskEnd], ["ended", "the run is not running here", undefined]);
    assert.deepEqual([o2.state, o2.note, last(o2).taskEnd], ["ended", "the run is not running here", undefined], "the queued one's record carries what the showing one's does: no taskEnd");
    assert.equal(eventsFor(c.events, o2.askId).length, 1, "one record, born settled");
    await endTasks(c.runId);
});

test("the run's end leaves no timer and no state: the five minutes pass with no event, and a run hosted again under its id starts clean", async () => {
    const c = run();
    const t = task(c.runId);
    const q = call(c, t.id, "https://api.example/2");
    const other = task(c.runId);
    const r = call(c, other.id, "https://api.example/3");
    await flush();
    assert.equal(keysOf(c.runId).length, 2);
    c.unhost();
    await settledNow(r);
    await settledNow(q);
    const before = c.events.length;
    mock.timers.tick(ASK_WAIT_MS + 1);
    await flush();
    assert.equal(c.events.length, before, "no timer fired after the run's end");
    const again = hostTaskAsks({ runId: c.runId, routing: "ui", emit: (ev) => c.events.push(structuredClone(ev)) });
    try {
        const p2 = call(c, t.id, "https://api.example/4");
        await flush();
        assert.equal(keysOf(c.runId).length, 1, "nothing of the ended run's asks is left: the task asks again");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        assert.equal((await p2).state, "allowed");
    } finally { again(); await endTasks(c.runId); }
});

// --- an end decided while its cancel is in flight, before the task's first ask (finding 2) ---

for (const [what, start] of [
    ["the person's Stop", (c, t) => stopTaskByPerson(c.runId, t.id)],
    ["the turn's end", (c, t) => endTurnTasks(c.runId)],
]) {
    test(`a call made while ${what}'s cancel is in flight, with no ask before it, settles ended at once: no card`, async () => {
        const c = run();
        const t = stuckTask(c.runId, { turnBound: what === "the turn's end" });
        try {
            const ending = start(c, t);
            await flush();
            assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "running", "the cancel has not answered");
            const before = c.events.length;
            const o = await settledNow(call(c, t.id));
            assert.deepEqual([o.allowed, o.state, o.note], [false, "ended", "the run is not running here"]);
            assert.deepEqual(keysOf(c.runId), [], "no card");
            assert.equal(c.events.length, before, "as a call from a task already ended: no record");
            t.release();
            await ending;
        } finally { t.release(); c.unhost(); await endTasks(c.runId); }
    });
}

test("a call made while the cell's result is being scrubbed, with no ask before it, settles ended at once: no card", async () => {
    const c = run();
    const t = task(c.runId);
    const sync = chrome.storage.sync.get, local = chrome.storage.local.get;
    let open;
    const held = new Promise((r) => { open = r; });
    try {
        chrome.storage.sync.get = async (d) => { await held; return sync(d); };
        chrome.storage.local.get = async (d) => { await held; return local(d); };
        t.end({ status: "done", text: "ok", result: null });
        await flush();
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "running", "the scrub has not finished");
        chrome.storage.sync.get = sync; chrome.storage.local.get = local;
        const o = await settledNow(call(c, t.id));
        assert.deepEqual([o.allowed, o.state], [false, "ended"]);
        assert.deepEqual(keysOf(c.runId), []);
    } finally { chrome.storage.sync.get = sync; chrome.storage.local.get = local; open(); c.unhost(); await endTasks(c.runId); }
});

// --- two ends, and another listener ---

test("the first end wins: a queued ask settles with the first end's taskEnd when a second end follows before its turn", async () => {
    let hold = null;
    const c = run({ keep: async (v) => { if (hold) await hold; return v; } });
    const t = stuckTask(c.runId);
    try {
        const p1 = call(c, t.id);
        await flush();
        const p2 = call(c, t.id, "https://api.example/2");
        await flush();
        assert.equal(keysOf(c.runId).length, 1);
        let open;
        hold = new Promise((r) => { open = r; });
        const stopping = stopTaskByPerson(c.runId, t.id);
        await flush();
        const ending = endTasks(c.runId);
        hold = null; open();
        const o1 = await p1, o2 = await p2;
        assert.equal(eventsFor(c.events, o1.askId).at(-1).ask.taskEnd, "cancelled");
        assert.equal(eventsFor(c.events, o2.askId).at(-1).ask.taskEnd, "cancelled", "the queued one carries the first end");
        t.release();
        await stopping; await ending;
    } finally { c.unhost(); }
});

test("the task's own end wins over the run's end: a task stopped while its showing ask's note is being kept, then the run ends, leaves both asks with taskEnd \"cancelled\"", async () => {
    let hold = null;
    const c = run({ keep: async (v) => { if (hold) await hold; return v; } });
    const t = stuckTask(c.runId);
    try {
        const p1 = call(c, t.id);
        await flush();
        const p2 = call(c, t.id, "https://api.example/2");
        await flush();
        assert.equal(keysOf(c.runId).length, 1);
        let open;
        hold = new Promise((r) => { open = r; });
        const stopping = stopTaskByPerson(c.runId, t.id);
        await flush();
        c.unhost();
        hold = null; open();
        const o1 = await settledNow(p1), o2 = await settledNow(p2);
        assert.deepEqual([o1.askId, o2.askId].map((id) => eventsFor(c.events, id).at(-1).ask.taskEnd), ["cancelled", "cancelled"], "the task ended before its run did");
        assert.deepEqual(keysOf(c.runId), []);
        t.release();
        await stopping;
    } finally { t.release(); await endTasks(c.runId); }
});

test("a task whose end is decided while its run is not hosted, its cancel still in flight, asks nothing once the run is hosted again", async () => {
    const c = run();
    const t = stuckTask(c.runId);
    c.unhost();
    const stopping = stopTaskByPerson(c.runId, t.id);
    await flush();
    const again = hostTaskAsks({ runId: c.runId, routing: "ui", emit: (ev) => c.events.push(structuredClone(ev)) });
    try {
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "running", "the cancel has not answered");
        const o = await settledNow(call(c, t.id));
        assert.deepEqual([o.allowed, o.state], [false, "ended"]);
        assert.deepEqual(keysOf(c.runId), [], "no card");
    } finally { t.release(); await stopping; again(); await endTasks(c.runId); }
});

test("a task stopped while its run is hosted, its cancel still in flight, asks nothing after the run is unhosted and hosted again", async () => {
    const c = run();
    const t = stuckTask(c.runId);
    const stopping = stopTaskByPerson(c.runId, t.id);
    await flush();
    c.unhost();
    const again = hostTaskAsks({ runId: c.runId, routing: "ui", emit: (ev) => c.events.push(structuredClone(ev)) });
    try {
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "running", "the cancel has not answered");
        const o = await settledNow(call(c, t.id));
        assert.deepEqual([o.allowed, o.state], [false, "ended"]);
        assert.deepEqual(keysOf(c.runId), [], "no card");
    } finally { t.release(); await stopping; again(); await endTasks(c.runId); }
});

test("a task whose run's tasks were ended, its cancel still in flight, asks nothing: its row is gone from the table", async () => {
    const c = run();
    const t = stuckTask(c.runId);
    const ending = endTasks(c.runId);
    await flush();
    try {
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id), undefined, "the row is gone");
        const o = await settledNow(call(c, t.id));
        assert.deepEqual([o.allowed, o.state], [false, "ended"]);
        assert.deepEqual(keysOf(c.runId), [], "no card");
    } finally { t.release(); await ending; c.unhost(); }
});

test("a task the person stopped, the worker dying with its cancel in flight, asks nothing when its row is read back with the cell still running", async () => {
    const store = {};
    const session = chrome.storage.session, send = chrome.runtime.sendMessage;
    chrome.storage.session = {
        get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(store); return structuredClone(Object.fromEntries(keys.filter((x) => x in store).map((x) => [x, store[x]]))); },
        set: async (o) => { Object.assign(store, structuredClone(o)); },
        remove: async (k) => { for (const x of [k].flat()) delete store[x]; },
    };
    chrome.runtime.sendMessage = async (m) => (m.type === "PY_TAIL" ? { running: true, text: "" } : m.type === "PY_RESULT" ? { result: null } : {});
    const runId = `run-e-${++n}`;
    let release;
    const gate = new Promise((r) => { release = r; });
    let unhost = () => {};
    try {
        const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, ref: { kind: "py", cell: `cell-e-${n}`, capMs: 3_600_000 },
            exec: { pageBound: false, cancel: async () => { await gate; return { confirmed: false, text: "" }; }, tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
        await flush();
        void stopTaskByPerson(runId, id);
        await flush();
        dropAllTaskMemory();   // the worker dies with the Stop's cancel in flight
        await hydrateTasks(runId);
        assert.equal(taskRowsOf(runId).find((r) => r.id === id)?.status, "cancelled", "read back with the cell still running, the stored Stop is sent again (task-readback-stop.test.mjs) and ends it");
        unhost = hostTaskAsks({ runId, routing: "ui", emit: () => {} });
        const o = await settledNow(raiseAsk(runId, 4, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id, arrivedAt: Date.now() } }));
        assert.deepEqual([o.allowed, o.state], [false, "ended"]);
        assert.deepEqual(keysOf(runId), [], "no card");
    } finally { release(); unhost(); chrome.storage.session = session; chrome.runtime.sendMessage = send; await endTasks(runId); }
});

test("a throwing task-end listener does not stop the end: the ask still settles and the task's end is written", async () => {
    const c = run();
    const t = task(c.runId);
    onTaskEnd((runId, id) => { if (id === t.id) throw new Error("a listener's failure"); });
    try {
        const p = call(c, t.id);
        await flush();
        t.end({ status: "done", text: "ok", result: null });
        endedWith(c, await settledNow(p), "finished");
        for (let i = 0; i < 4; i++) await flush();
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "done");
    } finally { c.unhost(); }
});
