// redteam-detached-asks-restart.test.mjs — the part 2 restart sweep of a detached task's pending ask
// (docs/spec/ASYNC_CALLS.md, "After a worker eviction"): a worker that comes back to a stored waiting ask settles it
// before anything else is read, `restart` when the task did not survive the restart and `ask-lost` when it did (a live
// python cell, reattached), with `taskEnd` following the task's row as read back (done -> finished, cancelled ->
// cancelled, any other ended or orphaned row -> restart, still running -> ask-lost); an Approve after the restart never
// allows a swept or row-less ask and writes no allowed record; and a settled ask is never re-settled or reverted.
//
// Worker-level, the real sw-asks.ts, sw-tasks.ts and sw-consent.ts under a mocked `chrome` with a session store seeded
// as an evicted worker left it (`ml_tasks:<runId>` rows). Hosting (`hostTaskAsks`) starts the sweep.
// At async/task-asks-restart 052d5410: R14, R15, the row-less Approve and G12 are GREEN; the status-mapping row is RED
// (052d5410 settles every read-back ask `ask-lost` unless its read-back orphaned the task: stored done, cancelled,
// orphaned and failed all come back `ask-lost` instead of finished, cancelled, restart, restart). At bb1f69b1 every row
// is GREEN. The row-less Approve row covers a task table with no row for the task at all; async's own row covers a row
// dropped at read-back (v: 2).

import { test } from "node:test";
import assert from "node:assert/strict";

const session = {};
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: async (m) => (m.type === "PY_TAIL" ? { running: true, text: "" } : m.type === "PY_RESULT" ? { result: null } : {}) },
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
const { hostTaskAsks, sweepTaskAsks } = await import("../src/sw/sw-asks.ts");
const { dropAllTaskMemory, taskRowsOf } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { approvalKey } = await import("../src/approval-key.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");

const ASK_RE = /^a[0-9a-f]{24}$/;
const ASK_ID = (n) => `a${String(n).padStart(24, "0")}`;
let n = 0;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const storedRow = (runId, id) => (session[`ml_tasks:${runId}`] ?? []).find((r) => r.id === id);
const taskEvents = (events) => events.filter((e) => e.kind === "agent-task-ask");
const logOf = async (runId) => { await sleep(10); await flush(); return runLog.forRun(runId); };

/** A pending task ask as the row stores it (`askWaiting`). */
const pendingAsk = (id, taskId, over = {}) => {
    const now = Date.now();
    assert.match(id, ASK_RE);
    return { id, kind: "fetch", facts: { url: `https://api.example/${id}` }, state: "pending", raisedAt: now, expiresAt: now + 300_000,
        task: { id: taskId, step: 4, localStep: 4, detachedAt: now - 500 }, ...over };
};
/** A stored task row in v1 shape as an evicted worker left it. */
const storedTask = (id, tool, over = {}) => ({ v: 1, id, tool, startedMs: Date.now() - 5_000, leaseMs: 1, expectMs: null, status: "running", result: null, text: null, delivered: false, code: null, step: 4, ...over });
const PY_REF = (cell) => ({ kind: "py", cell, capMs: 3_600_000 });

/** A fresh worker's run: table memory dropped, the given rows seeded in the session store, then hosted. */
function hosted(rows, { runId = `run-rt-${++n}`, seedEvents = [] } = {}) {
    dropAllTaskMemory();
    pendingApprovals.clear();
    session[`ml_tasks:${runId}`] = structuredClone(rows);
    const events = structuredClone(seedEvents);
    const unhost = hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)) });
    return { runId, events, unhost, sweep: () => sweepTaskAsks(runId) };
}

// --- R12: after hosting, the first read ---

test("GREEN restart: after hosting, the first read settles a stored pending task ask whose task the restart orphaned, ended with taskEnd restart", async () => {
    const ask = pendingAsk(ASK_ID(1), "tsh00001");
    const c = hosted([storedTask("tsh00001", "sh", { ref: { kind: "sh" }, askWaiting: ask })]);
    try {
        const settled = await c.sweep();
        assert.equal(settled, 1, "one stored ask settled");
        const ev = taskEvents(c.events);
        assert.equal(ev.length, 1, "exactly one event, never a pending one first");
        assert.equal(ev[0].ask.state, "ended", "settled by the restart");
        assert.equal(ev[0].ask.taskEnd, "restart", "its task was orphaned by the read-back");
        assert.deepEqual({ ...ev[0].ask, answeredAt: 0 }, { ...ask, state: "ended", taskEnd: "restart", answeredAt: 0 }, "the stored record's fields, only state/taskEnd/answeredAt added");
        assert.equal(storedRow(c.runId, "tsh00001").askWaiting, undefined, "cleared from the row");
        assert.equal(await c.sweep(), 0, "a second sweep settles nothing");
        assert.equal(taskEvents(c.events).length, 1, "still one event");
    } finally { c.unhost(); }
});

test("RED restart: the sweep's taskEnd follows the task's row as read back, for every stored status", async () => {
    const rows = [
        storedTask("tdone001", "exec", { status: "done", text: "ok", endedMs: Date.now() - 100, askWaiting: pendingAsk(ASK_ID(2), "tdone001") }),
        storedTask("tcancl01", "exec", { status: "cancelled", text: "cancelled", endedMs: Date.now() - 100, askWaiting: pendingAsk(ASK_ID(3), "tcancl01") }),
        storedTask("torph001", "exec", { status: "orphaned", text: "lost", endedMs: Date.now() - 100, askWaiting: pendingAsk(ASK_ID(4), "torph001") }),
        storedTask("tfail001", "exec", { status: "failed", text: "boom", endedMs: Date.now() - 100, askWaiting: pendingAsk(ASK_ID(5), "tfail001") }),
        storedTask("tsh00001", "sh", { ref: { kind: "sh" }, askWaiting: pendingAsk(ASK_ID(6), "tsh00001") }),
        storedTask("tpy00001", "python_exec", { ref: PY_REF("cell-rt-map-1"), askWaiting: pendingAsk(ASK_ID(7), "tpy00001") }),
    ];
    const c = hosted(rows);
    try {
        assert.equal(await c.sweep(), 6, "every stored ask settled");
        const got = Object.fromEntries(taskEvents(c.events).map((e) => [e.ask.task.id, [e.ask.state, e.ask.taskEnd]]));
        assert.deepEqual(got, {
            tdone001: ["ended", "finished"],
            tcancl01: ["ended", "cancelled"],
            torph001: ["ended", "restart"],
            tfail001: ["ended", "restart"],
            tsh00001: ["ended", "restart"],
            tpy00001: ["ended", "ask-lost"],
        });
    } finally { c.unhost(); }
});

// --- R14: a python cell that survived the restart ---

test("GREEN restart: a stored pending task ask whose python cell is still running is reattached, the task stays running, and the ask ends with taskEnd ask-lost", async () => {
    const ask = pendingAsk(ASK_ID(8), "tpy00002");
    const c = hosted([storedTask("tpy00002", "python_exec", { ref: PY_REF("cell-rt-0002"), askWaiting: ask })]);
    try {
        assert.equal(await c.sweep(), 1, "one stored ask settled");
        await flush();
        const row = taskRowsOf(c.runId).find((r) => r.id === "tpy00002");
        assert.equal(row.status, "running", "the task survived and is reattached");
        assert.equal(row.askWaiting, undefined, "cleared from the row");
        const ev = taskEvents(c.events);
        assert.equal(ev.length, 1, "one event");
        assert.deepEqual([ev[0].ask.state, ev[0].ask.taskEnd], ["ended", "ask-lost"], "the task survived and only the ask was lost");
        assert.equal(ev[0].ask.id, ask.id);
    } finally { c.unhost(); }
});

// --- R15: an Approve after the restart for a swept ask ---

test("GREEN restart: an Approve after the restart for a swept ask finds no gate, runs nothing and writes no allowed event or record", async () => {
    const ask = pendingAsk(ASK_ID(9), "tsh00002");
    const c = hosted([storedTask("tsh00002", "sh", { ref: { kind: "sh" }, askWaiting: ask })]);
    try {
        assert.equal(await c.sweep(), 1, "positive control: the sweep settled the stored ask first");
        const key = approvalKey(c.runId, 4, ask.id);
        assert.ok(key, "positive control: the card's key is well-formed");
        assert.equal(resolveApproval(key, { approved: true, source: "user" }), false, "no gate answers the lost ask");
        assert.equal(resolveApproval(approvalKey(c.runId, 4), { approved: true, source: "user" }), false, "no gate under a key without the ask id either");
        await flush();
        assert.equal(taskEvents(c.events).some((e) => e.ask.state === "allowed"), false, "never allowed");
        assert.deepEqual(taskEvents(c.events).map((e) => [e.ask.state, e.ask.taskEnd]), [["ended", "restart"]], "still the one ended event");
        const recs = await logOf(c.runId);
        assert.ok(recs.length >= 1, "positive control: the settle was recorded");
        assert.equal(recs.some((r) => JSON.stringify(r).includes("allowed")), false, "no run-log record says the lost ask was allowed");
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === "tsh00002").status, "orphaned", "the task is untouched");
    } finally { c.unhost(); }
});

// --- R13 replaced: an Approve for a stored pending ask whose task row is gone ---

test("GREEN restart: an Approve for a stored pending ask whose task row is gone finds no gate, runs nothing and writes no allowed event or record", async () => {
    const ask = pendingAsk(ASK_ID(10), "tgone001");
    const stored = { kind: "agent-task-ask", ask };
    const c = hosted([], { seedEvents: [stored] });   // the task table holds no row for tgone001
    try {
        assert.equal(await c.sweep(), 0, "nothing for the sweep: the row is gone");
        assert.equal(resolveApproval(approvalKey(c.runId, 4, ask.id), { approved: true, source: "user" }), false, "no gate");
        assert.equal(pendingApprovals.size, 0, "no card was left open");
        await flush();
        assert.deepEqual(taskEvents(c.events), [stored], "the stored event is as served: no allowed, no invented settle");
        const recs = await logOf(c.runId);
        assert.equal(recs.some((r) => JSON.stringify(r).includes("allowed")), false, "no run-log record says it was allowed");
    } finally { c.unhost(); }
});

// --- G12: a settled ask is never re-settled or reverted ---

test("GREEN restart: a stored ask already settled allowed is never re-settled or reverted by the restart", async () => {
    const allowed = { kind: "agent-task-ask", ask: { ...pendingAsk(ASK_ID(11), "tsettl01"), state: "allowed", answeredAt: Date.now() - 900 } };
    // A stale askWaiting that is not pending (a settled ask's row should have cleared it) is dropped, never swept.
    const stale = { ...pendingAsk(ASK_ID(12), "tstale01"), state: "allowed", answeredAt: Date.now() - 900 };
    const c = hosted([
        storedTask("tsettl01", "exec", { status: "done", text: "ok", endedMs: Date.now() - 1000 }),
        storedTask("tstale01", "python_exec", { ref: PY_REF("cell-rt-0011"), askWaiting: stale }),
    ], { seedEvents: [allowed] });
    try {
        assert.equal(await c.sweep(), 0, "nothing settled on restart");
        await flush();
        assert.deepEqual(taskEvents(c.events), [allowed], "the settled event is exactly as stored: no second settle, no revert");
        assert.equal(storedRow(c.runId, "tstale01").askWaiting, undefined, "the stale non-pending askWaiting is dropped");
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === "tsettl01").status, "done", "the ended task stays done");
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === "tstale01").status, "running", "its task is untouched");
    } finally { c.unhost(); }
});
