// task-ask-queue.test.mjs — a detached task has at most one waiting ask; a second ask from the same task waits behind it,
// and its five minutes (ASK_WAIT_MS) count from its CALL's arrival, not from when it shows (docs/spec/ASYNC_CALLS.md,
// "Asks from a detached cell"; the coordinator's ruling of 2026-12-18, option (a)). A queued ask shows with what is
// left; with none left it settles once, "nobody answered in time", with no card and no second event. Deny the rest
// still settles a queued ask at once.
//
// The real sw-asks.ts and sw-tasks.ts under a mocked `chrome`. The task asks' surface is `hostTaskAsks` (one per run,
// outliving the turn), which emits `{ kind: "agent-task-ask", ask }`. The clock is mocked, not waited out.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async () => ({}), set: async () => {}, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { hostTaskAsks, raiseAsk, ASK_WAIT_MS, ASK_DEADLINE_MARGIN_MS, deadlineNote } = await import("../src/sw/sw-asks.ts");
const { detachTask } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
let n = 0;

/**
 * A run with one running detached python_exec task made at step `seq`, and its task-ask surface.
 * @returns the run id, the task id, the step's seq, the events the surface got, and an undo
 */
function detachedCell(seq = 4) {
    const runId = `run-q-${++n}`;
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: seq,
        exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)) });
    return { runId, id, seq, events, unhost };
}

/** The pending-approval keys of a run: the cards that can be answered now. */
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
/** The agent-task-ask events for one ask id, in emit order. */
const eventsFor = (events, askId) => events.filter((e) => e.kind === "agent-task-ask" && e.ask?.id === askId);
/** A gated call from the cell, arriving now. */
const call = (c, url) => raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: { ...FACTS, url }, task: { id: c.id, arrivedAt: Date.now() } });
/** Let queued microtasks run (the clock is mocked; promises are not). */
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

// --- two gated calls from one detached cell: one card at a time ---

test("two gated calls from one detached cell: the first shows, the second waits behind it unseen", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let c;
    try {
        c = detachedCell();
        const first = call(c, "https://api.example/1");
        const second = call(c, "https://api.example/2");
        await flush();
        assert.equal(keysOf(c.runId).length, 1, "one waiting ask per task: one card can be answered");
        const shown = c.events.filter((e) => e.kind === "agent-task-ask");
        assert.equal(new Set(shown.map((e) => e.ask.id)).size, 1, "only the first is on any surface");
        assert.equal(shown[0].ask.state, "pending");
        assert.equal(shown[0].ask.task.id, c.id, "the event names its task");
        assert.equal(shown[0].ask.facts.url, "https://api.example/1");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        assert.equal((await first).allowed, true);
        await flush();
        assert.equal(keysOf(c.runId).length, 1, "the second shows once the first settled");
        resolveApproval(keysOf(c.runId)[0], { approved: false, source: "user" });
        assert.deepEqual([(await second).allowed, (await second).state], [false, "denied"]);
    } finally { c?.unhost(); mock.timers.reset(); }
});

// --- a queued ask's five minutes count from its call's arrival ---

test("the second shows after the first settles with the time that is left, and times out at its call's arrival plus ASK_WAIT_MS", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let c;
    try {
        c = detachedCell();
        const arrived = Date.now();
        const first = call(c, "https://api.example/1");
        const second = call(c, "https://api.example/2");
        await flush();
        mock.timers.tick(60_000);
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        await first;
        await flush();
        assert.equal(keysOf(c.runId).length, 1, "the second is showing");
        mock.timers.tick(ASK_WAIT_MS - 60_000 - 1);
        await flush();
        assert.equal(keysOf(c.runId).length, 1, "still waiting one millisecond before its arrival plus ASK_WAIT_MS");
        mock.timers.tick(1);
        const o = await second;
        assert.deepEqual([o.allowed, o.state, o.note], [false, "timeout", "nobody answered in time"]);
        assert.equal(Date.now() - arrived, ASK_WAIT_MS, "the wait counted from the call's arrival, not from when it showed");
        assert.equal(keysOf(c.runId).length, 0);
    } finally { c?.unhost(); mock.timers.reset(); }
});

test("a queued ask with no time left settles once, \"nobody answered in time\", with no card and no second event", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let c;
    try {
        c = detachedCell();
        const first = call(c, "https://api.example/1");
        const second = call(c, "https://api.example/2");
        await flush();
        const firstKey = keysOf(c.runId)[0];
        mock.timers.tick(ASK_WAIT_MS);
        assert.equal((await first).state, "timeout", "nobody answered the first");
        const o = await second;
        await flush();
        assert.deepEqual([o.allowed, o.state, o.note], [false, "timeout", "nobody answered in time"], "the existing wording");
        assert.deepEqual(keysOf(c.runId), [], "no card was registered for it");
        assert.ok(!pendingApprovals.has(firstKey));
        const mine = eventsFor(c.events, o.askId);
        assert.equal(mine.length, 1, "one event for it: settled, never pending");
        assert.equal(mine[0].ask.state, "timeout");
        assert.equal(mine[0].ask.note, "nobody answered in time");
        assert.equal(mine[0].ask.task.id, c.id);
    } finally { c?.unhost(); mock.timers.reset(); }
});

// --- Deny the rest reaches the queue ---

test("Deny the rest on the showing ask settles the queued one at once, refused for the rest, never shown", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let c;
    try {
        c = detachedCell();
        const first = call(c, "https://api.example/1");
        const second = call(c, "https://api.example/2");
        await flush();
        resolveApproval(keysOf(c.runId)[0], { approved: false, rest: true, source: "user" });
        const a = await first;
        assert.deepEqual([a.allowed, a.state], [false, "denied"]);
        assert.equal(eventsFor(c.events, a.askId).at(-1).ask.rest, true, "the showing ask settles with rest");
        const b = await second;
        assert.deepEqual([b.allowed, b.state, b.note], [false, "denied", "refused: the person denied this task's remaining calls that need approval"]);
        await flush();
        assert.deepEqual(keysOf(c.runId), [], "the queued ask never became a card");
        const mine = eventsFor(c.events, b.askId);
        assert.equal(mine.length, 1, "one born-settled record");
        assert.equal(mine[0].ask.state, "denied");
        assert.equal(mine[0].ask.refused, "rest");
    } finally { c?.unhost(); mock.timers.reset(); }
});

// --- a queued ask whose call's deadline has no room left when its turn comes ---

test("a queued ask whose call's own deadline leaves no room when its turn comes settles timeout once, with the deadline's note and no card", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let c;
    try {
        c = detachedCell();
        const p1 = call(c, "https://api.example/1");
        await flush();
        const limitMs = 70_000;
        const p2 = raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: { ...FACTS, url: "https://api.example/2" }, task: { id: c.id, arrivedAt: Date.now() }, deadline: { at: Date.now() + limitMs, limitMs } });
        await flush();
        mock.timers.tick(limitMs - ASK_DEADLINE_MARGIN_MS + 1);
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        await p1;
        const o = await p2;
        assert.deepEqual([o.state, o.note], ["timeout", deadlineNote(limitMs, false)]);
        const mine = eventsFor(c.events, o.askId);
        assert.deepEqual(mine.map((e) => e.ask.state), ["timeout"], "born settled: it never showed");
        assert.deepEqual(keysOf(c.runId), []);
    } finally { c?.unhost(); mock.timers.reset(); }
});
