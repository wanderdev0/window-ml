// task-ask-step.test.mjs — the step a detached task's ask names (docs/spec/ASYNC_CALLS.md, "The contract"): the ask is
// keyed and answered under the seq its task row keeps (`task.seq`, `${runId}:${seq}#${askId}`), and draws the step its
// task was detached from by the numbers that step's own event carries: `task.step` the cumulative one (the reveal key),
// `task.localStep` the per-turn one. Both are stamped on the row at detach from the turn's step lookup (`stepsByRun`,
// which the run host sets); tests/fetch-lease-host.test.mjs pins that lookup against a real run's step events, and
// tests/task-ask-restart.test.mjs a row stored before the fields.
//
// The real sw-asks.ts and sw-tasks.ts under a mocked `chrome`; the run host's lookup is set by hand. The clock is mocked.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

// Session storage keeps the execution log's one key and nothing else, so its records read back and no task row does.
const RUN_LOG = "ml_run_log";
const logStore = new Map();
globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} }, session: { get: async (k) => (logStore.has(RUN_LOG) && [k].flat().includes(RUN_LOG) ? { [RUN_LOG]: structuredClone(logStore.get(RUN_LOG)) } : {}), set: async (o) => { if (RUN_LOG in o) logStore.set(RUN_LOG, structuredClone(o[RUN_LOG])); }, remove: async () => {} }, sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} } },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { hostTaskAsks, raiseAsk, MAX_ASKS_PER_STEP } = await import("../src/sw/sw-asks.ts");
const { detachTask, taskRowsOf } = await import("../src/sw/sw-tasks.ts");
const { stepsByRun } = await import("../src/sw/sw-runs.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
let n = 0;

/** A turn whose step event for offset seq 6 says step 11, local step 1 (a continued turn: stepBase 10, seqBase 5). */
const TURN = (seq) => (seq === 6 ? { step: 11, localStep: 1 } : undefined);

/**
 * A run with one running detached python_exec task made at offset seq `seq`, the turn's step lookup `steps` set while it
 * detaches (null: none), and its task-ask surface.
 */
function detachedCell({ seq = 6, steps = TURN, onAsk } = {}) {
    const runId = `run-st-${++n}`;
    if (steps) stepsByRun.set(runId, steps);
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: seq, ...(onAsk ? { onAsk } : {}),
        exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const events = [];
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)) });
    return { runId, id, seq, events, unhost: () => { unhost(); stepsByRun.delete(runId); } };
}
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
const lastAsk = (c) => c.events.filter((e) => e.kind === "agent-task-ask").at(-1)?.ask;
/** A gated call from the cell, made under the caller's `seq` (absent: the cell's own). */
const call = (c, seq = c.seq) => raiseAsk(c.runId, seq, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id: c.id, arrivedAt: Date.now() } });
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
/** The run's `consent` records of `kind`, as the execution log reads them back. */
const consentLog = async (runId, kind) => (await globalThis.__mlRunLog.all()).filter((e) => e.run === runId && e.subsystem === "consent" && e.kind === kind);

// --- the numbers the ask draws: the detaching step's, as its step event carries them ---

test("a task ask names its detaching step as the turn's step event does: seq 6, cumulative step 11, local step 1", async () => {
    const c = detachedCell();
    try {
        const row = taskRowsOf(c.runId).find((r) => r.id === c.id);
        assert.deepEqual([row.step, row.stepNo, row.localStep], [6, 11, 1], "the row is stamped at detach");
        const p = call(c);
        await flush();
        const a = lastAsk(c);
        assert.deepEqual([a.task.seq, a.task.step, a.task.localStep], [6, 11, 1], "seq keys it, step is the reveal key, localStep is shown");
        assert.notEqual(a.task.step, a.task.localStep, "positive control: the turn is a continued one, so the two numbers differ");
        assert.deepEqual(keysOf(c.runId), [`${c.runId}:6#${a.id}`], "the card is keyed under task.seq");
        resolveApproval(`${c.runId}:${a.task.seq}#${a.id}`, { approved: true, source: "user" });
        assert.equal((await p).state, "allowed", "an answer keyed on task.seq reaches the ask");
    } finally { c.unhost(); }
});

test("the stamp is read at detach: a later turn's lookup, or none, does not move the step the ask names", async () => {
    const c = detachedCell();
    try {
        stepsByRun.set(c.runId, () => ({ step: 40, localStep: 3 }));
        void call(c);
        await flush();
        assert.deepEqual([lastAsk(c).task.step, lastAsk(c).task.localStep], [11, 1], "the detaching turn's numbers stand");
        stepsByRun.delete(c.runId);
        void call(c);
        await flush();
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === c.id).stepNo, 11, "the row keeps its stamp with no lookup");
    } finally { c.unhost(); }
});

test("a call detached under a seq the turn's lookup does not know is stamped with nothing: its ask names the seq for all three", async () => {
    for (const steps of [null, () => undefined]) {
        const c = detachedCell({ steps });
        try {
            const row = taskRowsOf(c.runId).find((r) => r.id === c.id);
            assert.deepEqual(["stepNo" in row, "localStep" in row], [false, false], "nothing stamped");
            void call(c);
            await flush();
            const a = lastAsk(c);
            assert.deepEqual([a.task.seq, a.task.step, a.task.localStep], [6, 6, 6], "today's numbers: the row's seq");
        } finally { c.unhost(); }
    }
});

// --- the key follows the row ---

test("a caller's seq that disagrees with the row's is not the key: the ask is keyed, named and answered under the row's seq", async () => {
    const c = detachedCell();
    try {
        const p = call(c, 9);
        await flush();
        const a = lastAsk(c);
        assert.equal(a.task.seq, 6, "the row's seq, not the caller's 9");
        assert.deepEqual(keysOf(c.runId), [`${c.runId}:6#${a.id}`], "keyed under the row's seq");
        assert.equal(pendingApprovals.has(`${c.runId}:9#${a.id}`), false, "nothing waits under the caller's seq");
        assert.equal(pendingApprovals.get(`${c.runId}:6#${a.id}`).descriptor.seq, 6, "the card's descriptor names the same seq");
        resolveApproval(`${c.runId}:6#${a.id}`, { approved: true, source: "user" });
        assert.equal((await p).state, "allowed");
        assert.deepEqual((await consentLog(c.runId, "task-ask")).map((e) => [e.reason, e.detail.seq]), [["allowed", 6]], "the run log names the row's seq too");
    } finally { c.unhost(); }
});

test("a refused call under a disagreeing seq: its task-ask-refused record names the row's seq, not the caller's", async () => {
    const c = detachedCell({ onAsk: "refuse" });
    try {
        const o = await call(c, 9);
        assert.equal(o.state, "denied", "positive control: on_ask refuse settles at once");
        assert.deepEqual((await consentLog(c.runId, "task-ask-refused")).map((e) => e.detail), [{ kind: "fetch", seq: 6, cause: "option" }]);
    } finally { c.unhost(); }
});

// --- one run's lookup is that run's ---

test("a call detached in a run with no lookup set is stamped with nothing, while another run's lookup is set", async () => {
    const a = detachedCell();
    const b = detachedCell({ steps: null });
    try {
        assert.ok(stepsByRun.has(a.runId) && !stepsByRun.has(b.runId), "positive control: only run A has a lookup");
        const row = taskRowsOf(b.runId).find((r) => r.id === b.id);
        assert.deepEqual([row.stepNo, row.localStep], [undefined, undefined], "B is not stamped with A's numbers");
        void call(b);
        await flush();
        const ask = lastAsk(b);
        assert.deepEqual([ask.task.seq, ask.task.step, ask.task.localStep], [6, 6, 6]);
    } finally { a.unhost(); b.unhost(); }
});

// --- the closing ask past the 64 names the same step ---

test("the closing ask past a task's 64 names the same seq, step and local step as its other asks", async () => {
    const c = detachedCell({ onAsk: "refuse" });
    try {
        for (let i = 0; i < MAX_ASKS_PER_STEP + 1; i++) await call(c, 9);
        const closing = c.events.filter((e) => e.kind === "agent-task-ask" && e.ask.refused === "limit").at(-1).ask;
        assert.deepEqual([closing.task.seq, closing.task.step, closing.task.localStep], [6, 11, 1]);
    } finally { c.unhost(); }
});
