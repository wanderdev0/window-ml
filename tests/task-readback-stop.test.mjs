// task-readback-stop.test.mjs — a task the person stopped, whose worker died before the cancel left or finished: the read-back
// sends the cancel again, once, and ends the task as stopTaskByPerson would (docs/spec/ASYNC_CALLS.md, "After a worker eviction").
//
// The real sw-tasks.ts, sw-python-task.ts and sw-asks.ts under a mocked `chrome` with a real session store. A restart is
// `dropAllTaskMemory()` (the session store stays) and a reset inbox queue, as an evicted worker loses them. Every message
// sent through `chrome.runtime.sendMessage` is recorded (type and cell); PY_TAIL, PY_RESULT and PY_CANCEL answer from the
// variables below. A turn start is `TaskTurnHost.start` (sw-tasks.ts `setTaskTurnHost`), spied here. The clock is mocked.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

const session = {};
let tailAnswer = { running: true, text: "" };
let heldAnswer = null;         // what PY_RESULT holds for a cell that ended unheard
let cancelMode = "answer";     // "answer": PY_CANCEL answers at once; "hang": it never answers until released
const sent = [];               // every message: { type, cell }
const hung = [];               // the resolvers of PY_CANCELs held by cancelMode "hang"
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: async (m) => {
            sent.push({ type: m.type, cell: m.cell });
            if (m.type === "PY_TAIL") return typeof tailAnswer === "function" ? tailAnswer(m) : tailAnswer;
            if (m.type === "PY_RESULT") return { result: heldAnswer };
            if (m.type === "PY_CANCEL") {
                if (cancelMode === "hang") return new Promise((r) => { hung.push(() => r({ how: "ended" })); });
                return { how: "ended" };
            }
            return {};
        } },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return structuredClone(Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]]))); },
            set: async (o) => { Object.assign(session, structuredClone(o)); },
            remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const first = await import("../src/sw/sw-asks.ts");
const { detachTask, dropAllTaskMemory, hydrateTasks, taskRowsOf, stopTaskByPerson, endTasks, setTaskTurnHost, PERSON_STOPPED } = await import("../src/sw/sw-tasks.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { pendingApprovals } = await import("../src/sw/sw-consent.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
let n = 0;
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const storedRow = (runId, id) => (session[`ml_tasks:${runId}`] ?? []).find((r) => r.id === id);
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
const cancelsOf = (cell) => sent.filter((m) => m.type === "PY_CANCEL" && m.cell === cell).length;
const queueOf = (runId) => runInboxes.get(runId).queue;
const recordsOf = async (runId, kind) => (await runLog.forRun(runId)).filter((e) => e.subsystem === "task" && e.kind === kind && e.reason === "person");

/** The turn starts the host was asked for. */
let turnStarts = [];
setTaskTurnHost({ start: async (runId, taskId, line) => { turnStarts.push({ runId, taskId, line }); return true; }, say() {} });

/** A run with an inbox, and a Python task whose cell the sandbox runs; its in-memory cancel never answers (the worker dies first). */
function setup({ withAsk = false } = {}) {
    const runId = `run-rb-${++n}`;
    const cell = `cell-rb-${n}`;
    runInboxes.set(runId, { tabId: 1, queue: [] });
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, ref: { kind: "py", cell, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: () => new Promise(() => {}), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    return { runId, cell, id };
}
/** The person pressed Stop and the worker died at once: the stored row says so, and nothing else happened. */
async function stoppedThenDied(s) {
    void stopTaskByPerson(s.runId, s.id);
    await flush();
    assert.equal(storedRow(s.runId, s.id)?.personStopped, true, "the stop is stored at once");
    assert.equal(storedRow(s.runId, s.id)?.status, "running", "and the task still reads running");
    died(s);
}
/** The worker dies: memory goes, the session store stays, the inbox's queue goes with it. */
function died(s) { dropAllTaskMemory(); runInboxes.set(s.runId, { tabId: 1, queue: [] }); }
/** The new worker reads the run's table back. Not awaited to the end: a hung cancel must not hang the test. */
async function reads(s) { const p = hydrateTasks(s.runId); await Promise.race([p, flush()]); await flush(); return p; }
const release = () => { cancelMode = "answer"; while (hung.length) hung.shift()(); };
const reset = () => { tailAnswer = { running: true, text: "" }; heldAnswer = null; cancelMode = "answer"; turnStarts = []; sent.length = 0; };

// --- the stop was stored and the cancel never left: the read-back sends it ---

test("a stored stop of a running cell: the read-back sends PY_CANCEL once, ends the task cancelled once, with one inbox line, one log record and no turn", async () => {
    reset();
    const s = setup();
    try {
        await stoppedThenDied(s);
        sent.length = 0;
        await reads(s);
        assert.equal(cancelsOf(s.cell), 1, "exactly one PY_CANCEL, with the cell's id");
        const row = taskRowsOf(s.runId).find((r) => r.id === s.id);
        assert.equal(row.status, "cancelled", "ended cancelled");
        assert.equal(row.text, PERSON_STOPPED);
        assert.deepEqual(queueOf(s.runId), [{ text: `[task ${s.id} cancelled: ${PERSON_STOPPED}]`, task: s.id }], "exactly the one line stopTaskByPerson pushes");
        const recs = await recordsOf(s.runId, "cancelled");
        assert.equal(recs.length, 1, "one task/cancelled/person record");
        assert.equal(recs[0].level, "warn");
        assert.deepEqual(recs[0].detail, { id: s.id, tool: "python_exec", confirmed: true });
        assert.equal(storedRow(s.runId, s.id).status, "cancelled", "persisted");
        await flush();
        assert.deepEqual(turnStarts, [], "no turn started");
    } finally { release(); await endTasks(s.runId); }
});

test("a second Stop after the read-back gets the first's answer: no second PY_CANCEL, no second inbox line", async () => {
    reset();
    const s = setup();
    try {
        await stoppedThenDied(s);
        sent.length = 0;
        await reads(s);
        assert.equal(cancelsOf(s.cell), 1, "the read-back sent the cancel");
        const again = await stopTaskByPerson(s.runId, s.id);
        assert.deepEqual(again, { confirmed: true });
        assert.equal(cancelsOf(s.cell), 1, "no second PY_CANCEL");
        assert.equal(queueOf(s.runId).length, 1, "no second inbox line");
        assert.equal((await recordsOf(s.runId, "cancelled")).length, 1, "no second record");
        assert.deepEqual(turnStarts, []);
    } finally { release(); await endTasks(s.runId); }
});

// --- the cell ended while no worker listened: settled from the probe, not cancelled ---

test("a stored stop whose cell already ended: no PY_CANCEL, the task settles from the held result", async () => {
    reset();
    const s = setup();
    try {
        await stoppedThenDied(s);
        sent.length = 0;
        tailAnswer = { running: false };
        heldAnswer = { ok: true, value: "1" };
        await reads(s);
        assert.equal(cancelsOf(s.cell), 0, "no cancel for a cell that ended");
        const row = taskRowsOf(s.runId).find((r) => r.id === s.id);
        assert.notEqual(row.status, "running", "settled from the probe");
        assert.ok(sent.some((m) => m.type === "PY_RESULT" && m.cell === s.cell), "the probe read the held result");
    } finally { release(); await endTasks(s.runId); }
});

// --- the worker dies again between the read-back's cancel and its persist ---

test("the worker dies again before the read-back's persist: the next read-back may cancel again, the task ends once, the last life's inbox holds one line", async () => {
    reset();
    const s = setup();
    try {
        await stoppedThenDied(s);
        sent.length = 0;
        cancelMode = "hang";
        await reads(s);   // life 2: PY_CANCEL sent, its answer never comes
        assert.ok(cancelsOf(s.cell) >= 1, "the second life sent the cancel");
        assert.equal(storedRow(s.runId, s.id).status, "running", "its persist never happened");
        died(s);
        cancelMode = "answer";
        sent.length = 0;
        await reads(s);   // life 3
        assert.ok(cancelsOf(s.cell) <= 1, "at most one PY_CANCEL in the last life");
        assert.equal(taskRowsOf(s.runId).find((r) => r.id === s.id).status, "cancelled");
        assert.deepEqual(queueOf(s.runId), [{ text: `[task ${s.id} cancelled: ${PERSON_STOPPED}]`, task: s.id }], "one line in the last life");
        assert.equal((await recordsOf(s.runId, "cancelled")).length, 1, "the task ended once (one record)");
        assert.deepEqual(turnStarts, []);
    } finally { release(); await endTasks(s.runId); }
});

// --- ordering against the stored-ask sweep ---

test("a stopped task with a stored waiting ask: the sweep closes the ask once, taskEnd \"cancelled\", with no card and no stored answer served", async () => {
    reset();
    const runId = `run-rb-${++n}`;
    const cell = `cell-rb-${n}`;
    runInboxes.set(runId, { tabId: 1, queue: [] });
    // Each life's events apart: the first life's module instance stays hosted (unhosting it would close the stored ask
    // itself), and a dead worker's instance writes nothing a person sees.
    const events = [], events2 = [];
    const host = (asks, into) => asks.hostTaskAsks({ runId, routing: "ui", emit: (ev) => into.push(structuredClone(ev)) });
    const unhost1 = host(first, events);
    let unhost2 = () => {};
    try {
        const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, ref: { kind: "py", cell, capMs: 3_600_000 },
            exec: { pageBound: false, turnBound: false, cancel: () => new Promise(() => {}), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
        void first.raiseAsk(runId, 4, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id, arrivedAt: Date.now() } });
        await flush();
        assert.equal(keysOf(runId).length, 1, "its card shows");
        assert.ok(storedRow(runId, id).askWaiting, "the row keeps the waiting ask");
        // the person's Stop was stored (the worker died before the cancel left): the row reads running and personStopped
        session[`ml_tasks:${runId}`] = session[`ml_tasks:${runId}`].map((r) => (r.id === id ? { ...r, personStopped: true } : r));
        for (const k of keysOf(runId)) pendingApprovals.delete(k);
        dropAllTaskMemory();
        runInboxes.set(runId, { tabId: 1, queue: [] });
        events.length = 0;
        sent.length = 0;
        const W = await import(`../src/sw/sw-asks.ts?worker=rb${n}`);
        await hydrateTasks(runId);
        unhost2 = host(W, events2);
        await W.sweepTaskAsks(runId);
        await flush();
        const ev = events2.filter((e) => e.kind === "agent-task-ask");
        assert.equal(ev.length, 1, "one agent-task-ask event");
        assert.equal(ev[0].ask.state, "ended");
        assert.equal(ev[0].ask.taskEnd, "cancelled", "closed with the task's end");
        assert.deepEqual(keysOf(runId), [], "no card");
        assert.equal(cancelsOf(cell), 1, "the cancel went out once");
        assert.equal(taskRowsOf(runId).find((r) => r.id === id).status, "cancelled");
    } finally { release(); unhost1(); unhost2(); await endTasks(runId); }
});

// --- only the stored personStopped triggers it ---

test("a running row stored without personStopped is not cancelled at read-back: no PY_CANCEL", async () => {
    reset();
    const s = setup();
    try {
        await flush();
        assert.equal(storedRow(s.runId, s.id).personStopped, undefined);
        died(s);
        sent.length = 0;
        await reads(s);
        assert.equal(cancelsOf(s.cell), 0, "no cancel");
        assert.equal(taskRowsOf(s.runId).find((r) => r.id === s.id).status, "running", "re-attached and running");
        assert.deepEqual(queueOf(s.runId), []);
    } finally { release(); await endTasks(s.runId); }
});

// --- the text the resent line carries ---

test("PERSON_STOPPED is the text the stop line has always carried", () => {
    assert.equal(PERSON_STOPPED, "the person stopped it from the task list");
});

// --- a persist while the read-back waits on the sandbox ---

test("a persist made while the read-back waits on the sandbox about one cell writes now, and keeps the stored rows the merge has not reached", async () => {
    reset();
    const runId = `run-rb-${++n}`;
    const mk = (cell) => detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, ref: { kind: "py", cell, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const cellA = `cell-rb-a${n}`, cellB = `cell-rb-b${n}`;
    const a = mk(cellA), b = mk(cellB);
    await flush();
    const ids = () => (session[`ml_tasks:${runId}`] ?? []).map((r) => r.id).sort();
    assert.deepEqual(ids(), [a, b].sort(), "both rows stored");
    let answerA;
    tailAnswer = (m) => (m.cell === cellA ? new Promise((r) => { answerA = r; }) : { running: true, text: "" });
    dropAllTaskMemory();
    const p = hydrateTasks(runId);
    try {
        for (let i = 0; i < 200 && !answerA; i++) await new Promise((r) => setImmediate(r));   // the read-back imports the sandbox's module first
        assert.ok(answerA, "the read-back waits on the sandbox about the first cell");
        const c = mk(`cell-rb-c${n}`);
        await flush();
        assert.deepEqual(ids(), [a, b, c].sort(), "written now, with the rows the merge has not reached kept as they were read");
        answerA({ running: true, text: "" });
        await p;
        await flush();
        assert.deepEqual(ids(), [a, b, c].sort(), "and after the merge, the union");
    } finally { answerA?.({ running: true, text: "" }); reset(); await p.catch(() => {}); await endTasks(runId); }
});

test("a persist made while the read-back waits on the sandbox never writes back a stored row the merge has already dropped", async () => {
    reset();
    const runId = `run-rb-${++n}`;
    const mk = (cell) => detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, ref: { kind: "py", cell, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const cellA = `cell-rb-a${n}`;
    const a = mk(cellA);
    await flush();
    // A row of a version this code does not know, stored before the running cell: the merge reaches it first and drops it.
    session[`ml_tasks:${runId}`] = [{ v: 2, id: "tfuture", tool: "later-tool", status: "done" }, ...session[`ml_tasks:${runId}`]];
    const ids = () => (session[`ml_tasks:${runId}`] ?? []).map((r) => r.id).sort();
    let answerA;
    tailAnswer = (m) => (m.cell === cellA ? new Promise((r) => { answerA = r; }) : { running: true, text: "" });
    dropAllTaskMemory();
    const p = hydrateTasks(runId);
    try {
        for (let i = 0; i < 200 && !answerA; i++) await new Promise((r) => setImmediate(r));
        assert.ok(answerA, "the read-back waits on the sandbox about the cell, past the dropped row");
        const c = mk(`cell-rb-c${n}`);
        await flush();
        assert.deepEqual(ids(), [a, c].sort(), "the dropped row is not written back; the row the merge has not reached is kept");
        answerA({ running: true, text: "" });
        await p;
        await flush();
        assert.deepEqual(ids(), [a, c].sort(), "and after the merge");
    } finally { answerA?.({ running: true, text: "" }); reset(); await p.catch(() => {}); await endTasks(runId); }
});

// --- a worker dying while the read-back waits on the sandbox ---

test("the worker dies right after a persist made while the read-back waits on the sandbox: storage holds all three rows and the next life reads them back", async () => {
    reset();
    const runId = `run-rb-${++n}`;
    const mk = (cell) => detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, ref: { kind: "py", cell, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
    const cellA = `cell-rb-a${n}`, cellB = `cell-rb-b${n}`;
    const a = mk(cellA), b = mk(cellB);
    await flush();
    const ids = () => (session[`ml_tasks:${runId}`] ?? []).map((r) => r.id).sort();
    let answerA;
    tailAnswer = (m) => (m.cell === cellA ? new Promise((r) => { answerA = r; }) : { running: true, text: "" });
    dropAllTaskMemory();
    const p = hydrateTasks(runId);
    try {
        for (let i = 0; i < 200 && !answerA; i++) await new Promise((r) => setImmediate(r));
        assert.ok(answerA, "the read-back waits on the sandbox about the first cell");
        const c = mk(`cell-rb-c${n}`);
        await flush();
        died({ runId });   // the worker dies before the merge finishes
        assert.deepEqual(ids(), [a, b, c].sort(), "storage holds the two stored rows and the new one");
        tailAnswer = { running: true, text: "" };
        await hydrateTasks(runId);
        await flush();
        assert.deepEqual(taskRowsOf(runId).map((r) => r.id).sort(), [a, b, c].sort(), "the next life reads all three back");
    } finally { answerA?.({ running: true, text: "" }); reset(); await p.catch(() => {}); await endTasks(runId); }
});

// --- a stopped task's waiting ask while the resent cancel has not answered ---

test("a stopped task with a stored waiting ask, its resent cancel still unanswered: the sweep closes the ask taskEnd \"cancelled\", not ask-lost", async () => {
    reset();
    const runId = `run-rb-${++n}`;
    const cell = `cell-rb-${n}`;
    runInboxes.set(runId, { tabId: 1, queue: [] });
    const events = [], events2 = [];
    const host = (asks, into) => asks.hostTaskAsks({ runId, routing: "ui", emit: (ev) => into.push(structuredClone(ev)) });
    const unhost1 = host(first, events);
    let unhost2 = () => {};
    try {
        const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, ref: { kind: "py", cell, capMs: 3_600_000 },
            exec: { pageBound: false, turnBound: false, cancel: () => new Promise(() => {}), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
        void first.raiseAsk(runId, 4, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id, arrivedAt: Date.now() } });
        await flush();
        assert.ok(storedRow(runId, id).askWaiting, "the row keeps the waiting ask");
        session[`ml_tasks:${runId}`] = session[`ml_tasks:${runId}`].map((r) => (r.id === id ? { ...r, personStopped: true } : r));
        for (const k of keysOf(runId)) pendingApprovals.delete(k);
        dropAllTaskMemory();
        runInboxes.set(runId, { tabId: 1, queue: [] });
        sent.length = 0;
        cancelMode = "hang";
        const W = await import(`../src/sw/sw-asks.ts?worker=rb${n}`);
        await hydrateTasks(runId);
        unhost2 = host(W, events2);
        await W.sweepTaskAsks(runId);
        await flush();
        assert.equal(cancelsOf(cell), 1, "the cancel went out and has not answered");
        assert.equal(taskRowsOf(runId).find((r) => r.id === id).status, "running", "the task still reads running");
        const ev = events2.filter((e) => e.kind === "agent-task-ask");
        assert.equal(ev.length, 1, "one agent-task-ask event");
        assert.equal(ev[0].ask.state, "ended");
        assert.equal(ev[0].ask.taskEnd, "cancelled", "closed with the stop's end, not ask-lost");
    } finally { release(); unhost1(); unhost2(); await endTasks(runId); }
});

// --- a detach during the probe's wait that reuses a stored row's id ---

test("a detach during the probe's wait that takes a stored running row's id: memory keeps the new task, and the dropped row has its one id-collision record", async () => {
    reset();
    const s = setup();
    try {
        died(s);
        let made;
        tailAnswer = () => {
            // The new worker detaches a task while the read-back waits on the sandbox, and the random id is the stored row's.
            const spy = mock.method(globalThis.crypto, "randomUUID", () => `${s.id.slice(1)}00-0000-4000-8000-000000000000`);
            try {
                made = detachTask(s.runId, { tool: "exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 6,
                    exec: { pageBound: false, turnBound: false, cancel: () => new Promise(() => {}), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) } });
            } finally { spy.mock.restore(); }
            return { running: true, text: "" };
        };
        await reads(s);
        assert.equal(made, s.id, "the detach got the stored row's id");
        const kept = taskRowsOf(s.runId).filter((r) => r.id === s.id);
        assert.deepEqual(kept.map((r) => r.tool), ["exec"], "one task under that id: the new one");
        const dropped = (await runLog.forRun(s.runId)).filter((e) => e.subsystem === "task" && e.kind === "dropped" && e.reason === "id-collision");
        assert.equal(dropped.length, 1, "one id-collision record");
        assert.deepEqual(dropped[0].detail, { id: s.id }, "the same record the merge's first collision writes");
        assert.equal(dropped[0].level, "warn");
    } finally { reset(); }
});
