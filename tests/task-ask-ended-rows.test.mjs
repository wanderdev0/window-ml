// task-ask-ended-rows.test.mjs — a task ask an earlier worker left waiting, whose task's row ENDS on a new worker before
// any turn hosts the run (docs/spec/ASYNC_CALLS.md, "After a worker eviction"): the ask is settled where the ended row is
// written, hosted or not, with the end its row reads back as, once; a running row's ask still waits for a host.
//
// Every path that ends a task row on a new worker before any turn, and its row here:
// - the person's release (endTasks): its row;
// - read-back finds the cell ended unheard (PY_RESULT holds it, finish): its row;
// - read-back orphans a row it cannot attach again (a call nothing finds again, an isolated exec): its row;
// - read-back orphans a Python cell past its cap: its row;
// - a row an earlier worker already stored ENDED with its ask still waiting (what the code before this wrote): its row;
// - a tab's close: a new worker holds no run on any tab until a turn or a resume, so no deadline is set for it; a closed
//   tab's grace that an earlier worker set fires endTasks, the release's row;
// - a navigation or a move (cancelPageTasks, page-left): only page-bound tasks, and read-back orphans every page-bound row
//   (it is never attached again), so no page-bound row is running to be cancelled: the orphan's row;
// - the five minutes passing with no host: nothing ends a running row's ask until a host's sweep (a stated limit); an
//   ended row's ask is settled when the row is written, whatever its clock says.
//
// The real sw-asks.ts, sw-tasks.ts and sw-python-task.ts under a mocked `chrome`, as tests/task-ask-restart.test.mjs: a
// restart is a fresh sw-asks.ts module instance over the same session store, sw-tasks.ts's memory dropped.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

const session = {};
let runLogFault = null;   // called at each read and write of the run log's key, and may throw
let tailAnswer = { running: true, text: "" };
let heldAnswer = null;   // what PY_RESULT holds for a cell that ended unheard
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: async (m) => (m.type === "PY_TAIL" ? (typeof tailAnswer === "function" ? tailAnswer(m) : tailAnswer) : m.type === "PY_RESULT" ? { result: heldAnswer } : {}) },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); if (keys.includes("ml_run_log")) { const held = runLogFault?.("get"); if (held) await held; } return structuredClone(Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]]))); },
            set: async (o) => { if ("ml_run_log" in o) runLogFault?.("set"); Object.assign(session, structuredClone(o)); },
            remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const first = await import("../src/sw/sw-asks.ts");
const { ASK_WAIT_MS } = first;
const { detachTask, dropAllTaskMemory, endedAsksSettled, hydrateTasks, taskRowsOf, stopTaskByPerson, taskAction, endTurnTasks, endTasks, cancelPageTasks } = await import("../src/sw/sw-tasks.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");
const { housekeeping } = await import("../src/sw/sw-housekeeping.ts");

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
let n = 0;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const stored = (runId) => session[`ml_tasks:${runId}`] ?? [];
const storedRow = (runId, id) => stored(runId).find((r) => r.id === id);
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
const taskEvents = (events) => events.filter((e) => e.kind === "agent-task-ask");
/** The call's outcome when it settled with no wait, or a failed row when it is waiting on a card. */
async function atOnce(p) {
    const r = await Promise.race([p, flush().then(() => "still waiting")]);
    assert.notEqual(r, "still waiting", "settled at once, with no card");
    return r;
}

/** A run hosting its task asks; `keep` is the stored scrub. */
function run({ keep, runId = `run-r-${++n}`, asks = first } = {}) {
    const events = [];
    const unhost = asks.hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)), ...(keep ? { keep } : {}) });
    return { runId, seq: 4, events, unhost, asks };
}
/** One running detached task: a Python cell (`py`, found again after a restart while PY_TAIL says it runs), or a call
 *  nothing finds again (orphaned at a restart). */
function task(runId, { py = true, turnBound = false, pageBound = false, onAsk } = {}) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool: turnBound || pageBound ? "exec" : "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4,
        ...(py && !turnBound && !pageBound ? { ref: { kind: "py", cell: `cell-${++n}`, capMs: 3_600_000 } } : {}), ...(onAsk ? { onAsk } : {}),
        exec: { pageBound, turnBound, cancel: async () => { end({ status: "cancelled", text: "cancelled", result: null }); return { confirmed: true, text: "cancelled" }; }, tail: () => "", tailAbsent: "", settled } });
    return { id, end };
}
/** A gated call from task `id`, arriving now. */
const call = (c, id, { url = "https://api.example/1", facts, deadline, extra } = {}) =>
    c.asks.raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: facts ?? { ...FACTS, url }, task: { id, arrivedAt: Date.now() }, ...(deadline ? { deadline } : {}), ...(extra ?? {}) });
let workers = 0;
/** The worker is evicted: every memory goes, the session store stays. Resolves the new worker's sw-asks.ts. */
async function restart(c) {
    for (const k of keysOf(c.runId)) pendingApprovals.delete(k);
    dropAllTaskMemory();
    return import(`../src/sw/sw-asks.ts?worker=${++workers}`);
}
/** A task with one ask showing, and its card's key. */
async function waiting(c, opts, callOpts) {
    const t = task(c.runId, opts);
    const p = call(c, t.id, callOpts);
    await flush();
    const keys = keysOf(c.runId);
    assert.equal(keys.length, 1, "its card shows");
    return { ...t, p, key: keys[0] };
}

/** The run's consent records of a stored ask settled ended. */
const endedRecords = async (runId) => (await runLog.forRun(runId)).filter((e) => e.subsystem === "consent" && e.kind === "task-ask" && e.reason === "ended");
/** Wait for the settle to land: the row cleared of its ask, or the time runs out. */
async function settledOff(runId, id) { for (let i = 0; i < 40 && storedRow(runId, id)?.askWaiting; i++) await flush(); return !storedRow(runId, id)?.askWaiting; }
/** A run whose task has an ask showing, then a restart: the new worker's sw-asks, nothing hosted. The old worker's rows
 *  are moved to a run id no live copy of sw-asks has seen, as an eviction leaves them: the old copy stays loaded in this
 *  process, and its end listener would otherwise settle the ask live. */
async function leftWaiting(opts) {
    const old = run();
    const t = await waiting(old, opts);
    const c = { ...old, runId: `run-r-${++n}` };
    session[`ml_tasks:${c.runId}`] = structuredClone(session[`ml_tasks:${old.runId}`]);
    const W = await restart(old);
    return { c, t, W };
}

// --- each path that ends the row settles its stored ask, with no host ---

test("the person's release on a new worker before any turn settles the stored ask ended, taskEnd cancelled, once, with no host", async () => {
    tailAnswer = { running: true, text: "" };
    const { c, t } = await leftWaiting();
    await endTasks(c.runId);
    assert.ok(await settledOff(c.runId, t.id), "the ended row no longer holds a waiting ask");
    const recs = await endedRecords(c.runId);
    assert.equal(recs.length, 1, "one consent record");
    assert.equal(recs[0].detail.end, "cancelled");
});

test("read-back that finds the cell ended unheard settles its stored ask ended, taskEnd finished, with no host", async () => {
    tailAnswer = null;
    heldAnswer = { ok: true, value: "late", stdout: "" };
    try {
        const { c, t } = await leftWaiting();
        await hydrateTasks(c.runId);
        assert.notEqual(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "running", "the read-back ended the row");
        assert.ok(await settledOff(c.runId, t.id), "and settled its ask");
        assert.deepEqual((await endedRecords(c.runId)).map((r) => r.detail.end), ["finished"]);
    } finally { tailAnswer = { running: true, text: "" }; heldAnswer = null; }
});

test("read-back that orphans a row it cannot attach again (a page-bound exec too) settles its stored ask ended, taskEnd restart, with no host", async () => {
    for (const opts of [{ py: false }, { pageBound: true }]) {
        const { c, t } = await leftWaiting(opts);
        await hydrateTasks(c.runId);
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "orphaned", JSON.stringify(opts));
        assert.ok(await settledOff(c.runId, t.id), `settled (${JSON.stringify(opts)})`);
        assert.deepEqual((await endedRecords(c.runId)).map((r) => r.detail.end), ["restart"]);
    }
});

test("read-back that orphans a Python cell past its cap settles its stored ask ended, taskEnd restart, with no host", async () => {
    tailAnswer = { running: true, text: "" };
    const { c, t } = await leftWaiting();
    mock.timers.tick(3_600_000 + 120_000);   // past the cell's cap and the orphan grace
    await hydrateTasks(c.runId);
    assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "orphaned");
    assert.ok(await settledOff(c.runId, t.id));
    assert.deepEqual((await endedRecords(c.runId)).map((r) => r.detail.end), ["restart"]);
});

// --- the upgrade: a row the code before this stored ended with its ask still waiting ---

test("UPGRADE: a row stored ENDED with an ask still waiting (as the code before this left it) is settled when it is read back, with no host", async () => {
    tailAnswer = { running: true, text: "" };
    const { c, t } = await leftWaiting();
    // The fixture: the old code's row, ended, its ask still on it.
    const rows = stored(c.runId);
    const ask = { id: "a" + "0".repeat(24), kind: "fetch", facts: FACTS, state: "pending", raisedAt: Date.now(), expiresAt: Date.now() + ASK_WAIT_MS, task: { id: t.id, seq: 4, step: 4, localStep: 4, detachedAt: Date.now() } };
    session[`ml_tasks:${c.runId}`] = rows.map((r) => (r.id === t.id ? { ...r, status: "failed", endedMs: Date.now(), askWaiting: ask } : r));
    dropAllTaskMemory();
    await import(`../src/sw/sw-asks.ts?worker=${++workers}`);
    await hydrateTasks(c.runId);
    assert.ok(await settledOff(c.runId, t.id), "the old row's ask is settled at read-back");
    assert.ok((await endedRecords(c.runId)).some((r) => r.detail.ask === ask.id), "with its own record");
});

// --- the order: a record before the clear, and a second settle writes nothing ---

test("a stored ask already recorded settled (the worker died after the record, before the row was cleared) is cleared with no second record", async () => {
    tailAnswer = { running: true, text: "" };
    const { c, t } = await leftWaiting({ py: false });
    const ask = stored(c.runId).find((r) => r.id === t.id).askWaiting;
    runLog.record(c.runId, { level: "warn", subsystem: "consent", kind: "task-ask", reason: "ended", ms: 0, detail: { kind: ask.kind, end: "restart", ask: ask.id } });
    await runLog.flush();
    await hydrateTasks(c.runId);
    assert.ok(await settledOff(c.runId, t.id), "cleared");
    assert.equal((await endedRecords(c.runId)).filter((r) => r.detail.ask === ask.id).length, 1, "no second record for that ask");
});

test("the ask's id in its record is withheld from the model: ml.current.log's view of a settled stored ask has no ask field", async () => {
    const { currentLogRecords } = await import("../src/agent/current-context.ts");
    const { c, t } = await leftWaiting({ py: false });
    await hydrateTasks(c.runId);
    await settledOff(c.runId, t.id);
    const recs = (await runLog.forRun(c.runId)).filter((e) => e.subsystem === "consent" && e.kind === "task-ask" && e.reason === "ended");
    assert.ok(recs.length >= 1);
    for (const r of currentLogRecords(recs)) assert.equal("ask" in (r.detail ?? {}), false, JSON.stringify(r.detail));
});

test("a settle that finds its ask already recorded leaves no housekeeping line, though a write of the run log beside it fails", async () => {
    tailAnswer = { running: true, text: "" };
    const { c, t } = await leftWaiting({ py: false });
    const ask = storedRow(c.runId, t.id).askWaiting;
    runLog.record(c.runId, { subsystem: "consent", kind: "task-ask", reason: "ended", detail: { ask: ask.id } });
    await runLog.flush();
    let failed = 0;
    // Another record arrives while the settle reads, so the settle's own flush has a batch to write, and it fails.
    runLogFault = (op) => {
        if (op === "get" && !failed) runLog.record("another-run", { subsystem: "consent", kind: "other" });
        if (op === "set") { failed++; throw new Error("storage.session unavailable"); }
    };
    try {
        await hydrateTasks(c.runId);
        assert.ok(await settledOff(c.runId, t.id), "the ask is cleared");
        await flush();
        assert.ok(failed > 0, "positive control: a run-log write failed");
        assert.deepEqual((await housekeeping.all()).filter((e) => e.subsystem === "run-log"), []);
    } finally { runLogFault = null; }
});

/** One stored ask settled with no host, under a run-log fault: what the settle answers, the ended events it sends
 *  (ids and times left out) and the kinds of the run-log lines it leaves. */
async function settledUnder(fault) {
    tailAnswer = { running: true, text: "" };
    const { c, W } = await leftWaiting({ py: false });
    await runLog.flush();
    const sent = [];
    W.sendUnhostedTaskAsksTo((_run, ev) => sent.push(structuredClone(ev)));
    // A read of the run log is held, so the settle's answer can be taken while it is in flight. A failing read fails until
    // the settle sends its ended event: every read up to its own, whichever flush makes the first one, and none after.
    let release;
    const gate = new Promise((r) => { release = r; });
    let first = true;
    runLogFault = (op) => {
        const broken = () => { if ((fault === "read" && op === "get" && !sent.length) || (fault === "write" && op === "set")) throw new Error("storage.session unavailable"); };
        if (op === "get" && first) { first = false; return gate.then(broken); }
        broken();
    };
    try {
        await hydrateTasks(c.runId);
        const settle = endedAsksSettled(c.runId);
        release();
        const answer = await settle;
        const events = sent.map(({ kind, ask: { id: _id, raisedAt: _r, answeredAt: _a, expiresAt: _e, task: _t, facts, ...ask } }) => ({ event: kind, facts, ...ask }));
        const lines = (await housekeeping.all()).filter((e) => e.subsystem === "run-log" && e.key === c.runId).map((e) => e.kind);
        return { answer, events, lines };
    } finally { runLogFault = null; }
}

test("a settle answers the same count and sends the same ended events whether its run-log read fails, its write fails, or neither", async () => {
    const clean = await settledUnder(null);
    const unreadLog = await settledUnder("read");
    const unwritten = await settledUnder("write");
    assert.deepEqual([clean.lines, unreadLog.lines, unwritten.lines], [[], ["settle-read-failed"], ["settle-write-failed"]], "positive control: each fault hit the settle");
    assert.equal(clean.answer, 1);
    assert.deepEqual(clean.events.map((e) => [e.event, e.state, e.taskEnd]), [["agent-task-ask", "ended", "restart"]]);
    for (const other of [unreadLog, unwritten]) assert.deepEqual([other.answer, other.events], [clean.answer, clean.events]);
});

// --- the control: a running row's ask waits for a host ---

test("a RUNNING read-back row's stored ask is not settled where its row is written: it waits for a host, whose sweep ends it ask-lost, once", async () => {
    tailAnswer = { running: true, text: "" };
    const { c, t, W } = await leftWaiting();
    await hydrateTasks(c.runId);
    await flush(); await flush();
    assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "running");
    assert.ok(storedRow(c.runId, t.id).askWaiting, "still waiting for a host");
    assert.equal((await endedRecords(c.runId)).length, 0, "no record yet");
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        assert.deepEqual(taskEvents(c2.events).map((e) => [e.ask.state, e.ask.taskEnd]), [["ended", "ask-lost"]]);
        assert.equal((await endedRecords(c.runId)).length, 1);
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

// --- hosted: the ended event goes out once ---

test("hosted when its row ends at read-back, the stored ask's ended event goes out exactly once and is recorded once", async () => {
    const { c, t, W } = await leftWaiting({ py: false });
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        await settledOff(c.runId, t.id);
        await flush();
        assert.deepEqual(taskEvents(c2.events).map((e) => [e.ask.state, e.ask.taskEnd]), [["ended", "restart"]], "one event");
        assert.equal((await endedRecords(c.runId)).length, 1, "one record");
        assert.equal(resolveApproval(`${c.runId}:${t.id}`, { approved: true, source: "user" }), false, "an answer finds no gate");
    } finally { c2.unhost(); await endTasks(c2.runId); }
});
