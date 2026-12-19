// task-ask-restart.test.mjs — a detached task's ask across a worker restart (docs/spec/ASYNC_CALLS.md, "Asks from a
// detached cell", "After a worker eviction"): the task row keeps `rest` and the waiting ask (`askWaiting`, the record the
// `agent-task-ask` event keeps), the sweep settles a stored waiting ask `ended` with `taskEnd` `ask-lost` or `restart`,
// once, and performs nothing, and a forged or stale stored value settles and shows nothing. Rows 23 (the worker's side),
// 24 and 27; the cell's own restart text is the offscreen relay's row.
//
// The real sw-asks.ts, sw-tasks.ts and sw-python-task.ts under a mocked `chrome` with a real session store. A restart is a
// fresh sw-asks.ts module instance over the same session store, sw-tasks.ts's memory dropped (`dropAllTaskMemory`) and
// the run's cards gone, as an evicted worker loses them. The clock is mocked.

import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const session = {};
let tailAnswer = { running: true, text: "" };
let heldAnswer = null;   // what PY_RESULT holds for a cell that ended unheard
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: async (m) => (m.type === "PY_TAIL" ? (typeof tailAnswer === "function" ? tailAnswer(m) : tailAnswer) : m.type === "PY_RESULT" ? { result: heldAnswer } : {}) },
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
const { sweepTaskAsks, ASK_WAIT_MS, REST_REFUSED, OPTION_REFUSED, WAITING_REFUSED } = first;
const { MAX_WAITING_TASK_ASKS } = await import("../src/task-asks.ts");   // task-asks.ts owns it; sw-asks.ts does not re-export it
const { detachTask, dropAllTaskMemory, hydrateTasks, taskRowsOf, stopTaskByPerson, taskAction, endTurnTasks, endTasks, cancelPageTasks } = await import("../src/sw/sw-tasks.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");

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

// --- the row keeps the waiting ask: what the event keeps, no more ---

test("askWaiting is exactly the pending event's record: the same fields, the stored scrub's facts, never the raw ones", async () => {
    const keep = async (v) => JSON.parse(JSON.stringify(v).replaceAll("SECRET-123", "[redacted:k]"));
    const c = run({ keep });
    try {
        const t = await waiting(c, {}, { facts: { ...FACTS, url: "https://api.example/?k=SECRET-123" } });
        await flush();
        const pending = taskEvents(c.events).filter((e) => e.ask.state === "pending").at(-1).ask;
        const kept = storedRow(c.runId, t.id).askWaiting;
        assert.deepEqual(kept, pending, "the row holds what the event keeps, field for field");
        assert.deepEqual(Object.keys(kept).sort(), Object.keys(pending).sort(), "no extra field");
        assert.equal(kept.facts.url, "https://api.example/?k=[redacted:k]");
        assert.ok(!JSON.stringify(session).includes("SECRET-123"), "the raw value is nowhere in session storage");
        assert.equal(kept.task.id, t.id);
        assert.equal(typeof kept.expiresAt, "number");
    } finally { c.unhost(); }
});

test("a queued ask is never stored: the row holds the showing one, then the next when it shows", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        const first = storedRow(c.runId, t.id).askWaiting.id;
        const p2 = call(c, t.id, { url: "https://api.example/2" });
        await flush();
        assert.equal(storedRow(c.runId, t.id).askWaiting.id, first, "the queued one is not on the row");
        resolveApproval(t.key, { approved: true, source: "user" });
        await t.p;
        await flush();
        const next = storedRow(c.runId, t.id).askWaiting;
        assert.ok(next && next.id !== first, "the next one is stored when its card shows");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        await p2;
        await flush();
        assert.equal(storedRow(c.runId, t.id).askWaiting, undefined);
    } finally { c.unhost(); }
});

/** Every way a showing task ask settles, each of which must clear the row's askWaiting. */
const SETTLES = [
    ["Approve", async (c, t) => resolveApproval(t.key, { approved: true, source: "user" })],
    ["Deny", async (c, t) => resolveApproval(t.key, { approved: false, source: "user" })],
    ["Deny the rest", async (c, t) => resolveApproval(t.key, { approved: false, rest: true, source: "user" })],
    ["the run's Stop resolving the card cancelled", async (c, t) => resolveApproval(t.key, { approved: false, cancelled: true })],
    ["a policy re-judge that denies", async (c, t) => resolveApproval(t.key, { approved: false, source: "policy", feedback: "the policy \"p\" refuses it" })],
    ["a policy re-judge that allows", async (c, t) => resolveApproval(t.key, { approved: true, source: "policy" })],
    ["the five minutes", async () => mock.timers.tick(ASK_WAIT_MS)],
    ["the call's own deadline", async () => mock.timers.tick(66_000), {}, () => ({ deadline: { at: Date.now() + 70_000, limitMs: 70_000 } })],
    ["taskEnd finished", async (c, t) => t.end({ status: "done", text: "ok", result: null })],
    ["taskEnd cancelled (the person's Stop)", async (c, t) => stopTaskByPerson(c.runId, t.id)],
    ["taskEnd cancelled (task cancel)", async (c, t) => taskAction(c.runId, { op: "cancel", id: t.id })],
    ["taskEnd run-ended (the turn's end)", async (c) => endTurnTasks(c.runId), { turnBound: true }],
    ["taskEnd run-ended (the run's release)", async (c) => endTasks(c.runId)],
    ["taskEnd page-left", async (c) => cancelPageTasks(c.runId), { pageBound: true }],
    ["the run stops hosting its task asks", async (c) => c.unhost()],
];
for (const [what, act, opts, callOpts] of SETTLES) {
    test(`askWaiting is cleared when the ask settles by ${what}`, async () => {
        const c = run();
        runInboxes.set(c.runId, { tabId: 1, queue: [] });
        try {
            const t = await waiting(c, opts, callOpts?.());
            const id = storedRow(c.runId, t.id)?.askWaiting?.id;
            assert.ok(id, "stored while the card shows");
            await act(c, t);
            await Promise.race([t.p, flush()]);
            await flush();
            assert.notEqual(taskEvents(c.events).filter((e) => e.ask.id === id).at(-1).ask.state, "pending", "it settled");
            assert.equal(storedRow(c.runId, t.id)?.askWaiting, undefined, "the row no longer holds it");
        } finally { c.unhost(); runInboxes.delete(c.runId); await endTasks(c.runId); }
    });
}

test("an ask settled with no card is never stored: on_ask refuse, Deny the rest, the run's waiting limit", async () => {
    const c = run();
    try {
        const r = task(c.runId, { onAsk: "refuse" });
        assert.equal((await call(c, r.id)).note, OPTION_REFUSED);
        const d = await waiting(c);
        resolveApproval(d.key, { approved: false, rest: true, source: "user" });
        await d.p;
        assert.equal((await call(c, d.id)).note, REST_REFUSED);
        const full = [];
        for (let i = 0; i < MAX_WAITING_TASK_ASKS; i++) { const t = task(c.runId); full.push({ ...t, p: call(c, t.id) }); }
        await flush();
        const ninth = task(c.runId);
        assert.equal((await call(c, ninth.id)).note, WAITING_REFUSED);
        await flush();
        for (const id of [r.id, d.id, ninth.id]) assert.equal(storedRow(c.runId, id).askWaiting, undefined, id);
        for (const t of full) assert.ok(storedRow(c.runId, t.id).askWaiting, "each of the eight waiting is stored");
    } finally { c.unhost(); await endTasks(c.runId); }
});

// --- Deny the rest: the person's only, kept across a restart, cleared by the task's end ---

test("Deny the rest is stored on the row and still refuses with no card after a restart", async () => {
    const c = run();
    const t = await waiting(c);
    resolveApproval(t.key, { approved: false, rest: true, source: "user" });
    await t.p;
    await flush();
    assert.equal(storedRow(c.runId, t.id).rest, true);
    const W = await restart(c);
    await hydrateTasks(c.runId);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        const o = await atOnce(call(c2, t.id));
        assert.deepEqual([o.allowed, o.note], [false, REST_REFUSED]);
        assert.deepEqual(keysOf(c2.runId), [], "no card");
        assert.equal(taskEvents(c2.events).at(-1).ask.refused, "rest");
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

test("on_ask refuse still refuses with no card after a restart", async () => {
    const c = run();
    const t = task(c.runId, { onAsk: "refuse" });
    await flush();
    const W = await restart(c);
    await hydrateTasks(c.runId);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        const o = await atOnce(call(c2, t.id));
        assert.deepEqual([o.allowed, o.note], [false, OPTION_REFUSED]);
        assert.deepEqual(keysOf(c2.runId), []);
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

for (const [who, decision] of [
    ["a policy", { approved: false, rest: true, source: "policy", feedback: "the policy \"p\" refuses it" }],
    ["the worker", { approved: false, rest: true, source: "worker" }],
    ["an external surface", { approved: false, rest: true, source: "external" }],
    ["an answer naming no source", { approved: false, rest: true }],
    ["an Approve carrying rest", { approved: true, rest: true, source: "user" }],
]) {
    test(`${who} cannot deny the rest: the row gains no rest and the task's next call asks`, async () => {
        const c = run();
        try {
            const t = await waiting(c);
            resolveApproval(t.key, decision);
            await t.p;
            await flush();
            assert.equal(storedRow(c.runId, t.id).rest, undefined);
            const p = call(c, t.id, { url: "https://api.example/next" });
            await flush();
            assert.equal(keysOf(c.runId).length, 1, "the next call shows a card");
            resolveApproval(keysOf(c.runId)[0], { approved: false, source: "user" });
            await p;
        } finally { c.unhost(); await endTasks(c.runId); }
    });
}

test("a cell's call cannot set rest: a `rest` in its facts or its request is only data", async () => {
    const c = run();
    try {
        const t = await waiting(c, {}, { facts: { ...FACTS, rest: true }, extra: { rest: true } });
        resolveApproval(t.key, { approved: false, source: "user" });
        await t.p;
        await flush();
        assert.equal(storedRow(c.runId, t.id).rest, undefined);
    } finally { c.unhost(); await endTasks(c.runId); }
});

test("SET_APPROVAL's handler forwards rest only on the person's denial (the worker keeps the rest of the rule: source user)", () => {
    const src = readFileSync(new URL("../src/background.ts", import.meta.url), "utf8");
    const branch = src.slice(src.indexOf('if (message.type === "SET_APPROVAL")'), src.indexOf('if (message.type === "SET_START_APPROVAL")'));
    assert.ok(branch.includes("resolveApproval("), "found the handler");
    const [approve, deny] = branch.split(" : { approved: false");
    assert.ok(!/\brest\b/.test(approve), "an approve carries no rest");
    assert.match(deny, /p\.rest === true \? \{ rest: true \}/, "a denial carries it only for the boolean true");
});

test("the task's end clears rest from its row", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        resolveApproval(t.key, { approved: false, rest: true, source: "user" });
        await t.p;
        await flush();
        assert.equal(storedRow(c.runId, t.id).rest, true);
        t.end({ status: "done", text: "ok", result: null });
        await flush();
        await flush();
        assert.equal(storedRow(c.runId, t.id).status, "done");
        assert.equal(storedRow(c.runId, t.id).rest, undefined);
    } finally { c.unhost(); await endTasks(c.runId); }
});

// --- the sweep: a stored waiting ask settles once at the next worker start ---

test("row 23 (the worker's side): the worker dies while a task ask waits and the cell survives: the sweep settles it ended, taskEnd \"ask-lost\", once", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    const asked = storedRow(c.runId, t.id).askWaiting;
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);   // hosting started it
        assert.equal(taskRowsOf(c2.runId).find((r) => r.id === t.id).status, "running", "the task survived");
        const ev = taskEvents(c2.events);
        assert.equal(ev.length, 1, "one event");
        assert.deepEqual({ ...ev[0].ask, answeredAt: 0 }, { ...asked, state: "ended", taskEnd: "ask-lost", answeredAt: 0 }, "the stored record, settled: nothing else changes");
        assert.equal(storedRow(c2.runId, t.id).askWaiting, undefined, "cleared");
        assert.equal(await W.sweepTaskAsks(c2.runId), 0, "a second sweep settles nothing");
        assert.equal(taskEvents(c2.events).length, 1);
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

test("row 24: the worker dies while a task ask waits and its task cannot be attached again at read-back, so it is orphaned: the sweep settles it taskEnd \"restart\"", async () => {
    const c = run();
    const t = await waiting(c, { py: false });
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        assert.equal(taskRowsOf(c2.runId).find((r) => r.id === t.id).status, "orphaned");
        assert.deepEqual(taskEvents(c2.events).map((e) => [e.ask.state, e.ask.taskEnd]), [["ended", "restart"]]);
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

test("a stored ask whose five minutes passed during the outage settles ask-lost, once, not timeout: the restart ended it", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    const W = await restart(c);
    await hydrateTasks(c.runId);
    mock.timers.tick(ASK_WAIT_MS + 60_000);   // the old worker's timer fires too: it cannot clear what was read back
    await flush();
    assert.ok(storedRow(c.runId, t.id).askWaiting.expiresAt < Date.now(), "its clock had run out");
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        assert.deepEqual(taskEvents(c2.events).map((e) => [e.ask.state, e.ask.taskEnd]), [["ended", "ask-lost"]]);
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

test("an Approve after the sweep runs nothing: the old card's key names no gate, and no second event", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        assert.equal(resolveApproval(t.key, { approved: true, source: "user" }), false, "no gate");
        await flush();
        assert.equal(taskEvents(c2.events).length, 1);
        assert.equal(taskRowsOf(c2.runId).find((r) => r.id === t.id).status, "running", "the task runs on, untouched");
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

test("the sweep does nothing for a run not hosted yet, and keeps the stored ask for when it is", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    const W = await restart(c);
    await hydrateTasks(c.runId);
    assert.equal(await W.sweepTaskAsks(c.runId), 0);
    assert.ok(storedRow(c.runId, t.id).askWaiting, "still stored");
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await flush();   // nothing calls the sweep here: hosting did
        assert.deepEqual(taskEvents(c2.events).map((e) => [e.ask.state, e.ask.taskEnd]), [["ended", "ask-lost"]], "hosting swept it");
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

test("an unhost while hosting's sweep is still reading back takes nothing: the stored ask stays on its row, and the next host closes it once", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    const asked = storedRow(c.runId, t.id).askWaiting;
    const cell = storedRow(c.runId, t.id).ref.cell;
    let answer;
    tailAnswer = (m) => (m.cell === cell ? new Promise((r) => { answer = r; }) : { running: true, text: "" });
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    let c3;
    try {
        for (let i = 0; i < 200 && !answer; i++) await new Promise((r) => setImmediate(r));   // the read-back imports the sandbox's module first
        assert.ok(answer, "hosting's sweep is reading back, held on the sandbox");
        c2.unhost();
        answer({ running: true, text: "" });
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
        assert.deepEqual(taskEvents(c2.events), [], "no event: the run is not hosted");
        assert.deepEqual(storedRow(c.runId, t.id).askWaiting, asked, "the stored ask stays on its row for when the run is hosted");
        tailAnswer = { running: true, text: "" };
        c3 = run({ runId: c.runId, asks: W });
        await W.sweepTaskAsks(c3.runId);
        assert.deepEqual(taskEvents(c3.events).map((e) => [e.ask.id, e.ask.state, e.ask.taskEnd]), [[asked.id, "ended", "ask-lost"]], "the next host closes it, once");
    } finally { answer?.({ running: true, text: "" }); tailAnswer = { running: true, text: "" }; c3?.unhost(); await endTasks(c.runId); }
});

test("an Approve BEFORE the sweep, on a fresh worker, runs nothing: no gate answers it, and the stored ask settles ask-lost once when the run is hosted", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    const W = await restart(c);
    await hydrateTasks(c.runId);   // the Approve woke the worker
    assert.equal(resolveApproval(t.key, { approved: true, source: "user" }), false, "no gate");
    await flush();
    assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).status, "running");
    assert.ok(storedRow(c.runId, t.id).askWaiting, "nothing served from storage: the ask is still the sweep's");
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        assert.deepEqual(taskEvents(c2.events).map((e) => [e.ask.state, e.ask.taskEnd]), [["ended", "ask-lost"]]);
        assert.ok(!c2.events.some((e) => e.ask?.state === "allowed"), "never allowed");
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

test("hosting starts the sweep, and the task's call made before it finishes waits: the stored ask settles first, then the new card shows", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    const old = storedRow(c.runId, t.id).askWaiting.id;
    const W = await restart(c);
    await hydrateTasks(c.runId);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        const p = call(c2, t.id, { url: "https://api.example/after" });
        await flush(); await flush();
        assert.deepEqual(taskEvents(c2.events).map((e) => [e.ask.id === old, e.ask.state]), [[true, "ended"], [false, "pending"]], "the old one settled before the new one showed");
        const now = storedRow(c2.runId, t.id).askWaiting;
        assert.ok(now && now.id !== old, "the row holds the new one");
        resolveApproval(keysOf(c2.runId)[0], { approved: true, source: "user" });
        assert.equal((await p).state, "allowed");
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

// --- the call's wait is bounded: it settles what is read, and waits for no sandbox, no storage and no throw ---

/** Collects the unhandled rejections while `f` runs, after letting queued work settle. */
async function rejectionsDuring(f) {
    const seen = [];
    const on = (e) => { seen.push(e); };
    process.on("unhandledRejection", on);
    try { await f(); for (let i = 0; i < 4; i++) { await flush(); await new Promise((r) => setImmediate(r)); } } finally { process.off("unhandledRejection", on); }
    return seen;
}

test("a task's call waits for no sandbox: while the read-back still asks the sandbox about another cell, a read task's call settles its stored ask and shows its card at once", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const a = await waiting(c);
    const b = task(c.runId);
    const pb = call(c, b.id, { url: "https://api.example/b" });
    await flush();
    const oldA = storedRow(c.runId, a.id).askWaiting.id;
    const cellB = storedRow(c.runId, b.id).ref.cell;
    let answerB;
    tailAnswer = (m) => (m.cell === cellB ? new Promise((r) => { answerB = r; }) : { running: true, text: "" });
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        for (let i = 0; i < 200 && !answerB; i++) await new Promise((r) => setImmediate(r));   // the read-back imports the sandbox's module first
        assert.ok(answerB, "the read-back is waiting on the sandbox about the other cell");
        assert.equal(taskRowsOf(c2.runId).find((r) => r.id === a.id)?.status, "running", "this task is read");
        const p = call(c2, a.id, { url: "https://api.example/after" });
        await flush(); await flush();
        assert.deepEqual(taskEvents(c2.events).filter((e) => e.ask.task.id === a.id).map((e) => [e.ask.id === oldA, e.ask.state, e.ask.taskEnd]), [[true, "ended", "ask-lost"], [false, "pending", undefined]], "its stored ask settled, then its card showed, with the sandbox still silent");
        answerB({ running: true, text: "" });
        await flush(); await flush();
        assert.deepEqual(taskEvents(c2.events).filter((e) => e.ask.task.id === b.id).map((e) => [e.ask.state, e.ask.taskEnd]), [["ended", "ask-lost"]], "the other task's stored ask settles once its row is read");
        resolveApproval(keysOf(c2.runId)[0], { approved: true, source: "user" });
        assert.equal((await p).state, "allowed");
    } finally { answerB?.({ running: true, text: "" }); tailAnswer = { running: true, text: "" }; c2.unhost(); await endTasks(c2.runId); }
    await pb.catch(() => {});
});

/** A run with two tasks each with an ask stored, restarted with the sandbox silent about both cells until answered. */
async function twoStoredThenRestart({ keep } = {}) {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const a = await waiting(c);
    const b = task(c.runId);
    const pb = call(c, b.id, { url: "https://api.example/b" });
    await flush();
    const oldA = storedRow(c.runId, a.id).askWaiting.id;
    const cells = { [storedRow(c.runId, a.id).ref.cell]: "a", [storedRow(c.runId, b.id).ref.cell]: "b" };
    const answer = {};
    tailAnswer = (m) => (cells[m.cell] ? new Promise((r) => { answer[cells[m.cell]] = r; }) : { running: true, text: "" });
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W, keep });
    for (let i = 0; i < 200 && !answer.a; i++) await new Promise((r) => setImmediate(r));
    assert.ok(answer.a, "the read-back is asking the sandbox about the first cell");
    const done = async () => { answer.a?.({ running: true, text: "" }); answer.b?.({ running: true, text: "" }); tailAnswer = { running: true, text: "" }; for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); c2.unhost(); await endTasks(c2.runId); await pb.catch(() => {}); };
    return { a, oldA, answer, c2, done };
}

test("a task's call that arrives before its own row is read settles ended at once with no card, and its stored ask stays for the sweep", async () => {
    const { a, oldA, answer, c2, done } = await twoStoredThenRestart();
    try {
        const o = await atOnce(call(c2, a.id, { url: "https://api.example/after" }));
        assert.deepEqual([o.allowed, o.state, o.note], [false, "ended", "the run is not running here"]);
        assert.deepEqual(keysOf(c2.runId), [], "no card");
        answer.a({ running: true, text: "" });
        for (let i = 0; i < 20 && !answer.b; i++) await new Promise((r) => setImmediate(r));
        answer.b({ running: true, text: "" });
        for (let i = 0; i < 20; i++) { await flush(); await new Promise((r) => setImmediate(r)); }
        assert.deepEqual(taskEvents(c2.events).filter((e) => e.ask.task.id === a.id).map((e) => [e.ask.id === oldA, e.ask.state, e.ask.taskEnd]), [[true, "ended", "ask-lost"]], "the sweep settled the stored one, once");
        assert.equal(await c2.asks.sweepTaskAsks(c2.runId), 0, "a second sweep settles nothing");
        assert.equal(taskEvents(c2.events).filter((e) => e.ask.id === oldA).length, 1, "run.json closes the old ask exactly once: its one ended event, and no other");
    } finally { await done(); }
});

test("a task's call whose own row is read while its facts are being kept settles the stored ask before its card shows: a new card never takes a stored ask's place", async () => {
    let hold = null;
    const { a, oldA, answer, c2, done } = await twoStoredThenRestart({ keep: async (v) => { if (hold) await hold; return v; } });
    try {
        let open;
        hold = new Promise((r) => { open = r; });
        const p = call(c2, a.id, { url: "https://api.example/after" });
        await flush();
        answer.a({ running: true, text: "" });   // its row is read now, while the call's facts are still being kept
        for (let i = 0; i < 20 && !answer.b; i++) await new Promise((r) => setImmediate(r));
        assert.ok(answer.b, "the read-back moved on to the other cell and waits there: the sweep has not run");
        hold = null; open();
        await flush(); await flush();
        assert.deepEqual(taskEvents(c2.events).filter((e) => e.ask.task.id === a.id).map((e) => [e.ask.id === oldA, e.ask.state, e.ask.taskEnd]), [[true, "ended", "ask-lost"], [false, "pending", undefined]], "the stored one settled before the new card showed");
        assert.notEqual(storedRow(c2.runId, a.id).askWaiting.id, oldA);
        resolveApproval(keysOf(c2.runId)[0], { approved: true, source: "user" });
        assert.equal((await p).state, "allowed");
    } finally { await done(); }
});

test("a sweep that throws while it settles releases the task's call, and hosting's own sweep leaves no unhandled rejection", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    const W = await restart(c);
    await hydrateTasks(c.runId);
    const events = [];
    let unhost, p;
    const seen = await rejectionsDuring(async () => {
        unhost = W.hostTaskAsks({ runId: c.runId, routing: "ui", emit: (ev) => { if (ev.ask?.state === "ended") throw new Error("the surface failed"); events.push(structuredClone(ev)); } });
        p = call({ runId: c.runId, seq: 4, asks: W }, t.id, { url: "https://api.example/after" });
        await flush(); await flush();
    });
    try {
        assert.deepEqual(seen, [], "no unhandled rejection");
        assert.equal(keysOf(c.runId).length, 1, "the call went on to its card");
        assert.deepEqual(events.filter((e) => e.kind === "agent-task-ask").map((e) => e.ask.state), ["pending"]);
        assert.equal(storedRow(c.runId, t.id).askWaiting.state, "pending", "the row holds the new one: the stored one was taken, once");
        const logged = (await globalThis.__mlRunLog.all()).filter((e) => e.run === c.runId && e.subsystem === "consent" && e.kind === "task-ask" && e.reason === "ended");
        assert.equal(logged.length, 1, "the record is written before the event, so the event's throw does not lose it");
        resolveApproval(keysOf(c.runId)[0], { approved: true, source: "user" });
        assert.equal((await p).state, "allowed");
    } finally { unhost(); await endTasks(c.runId); }
});

test("a sweep whose storage read rejects releases the task's call at once, with no unhandled rejection", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    const W = await restart(c);
    const get = chrome.storage.session.get;
    chrome.storage.session.get = async () => { throw new Error("storage unavailable"); };
    let c2, o;
    try {
        const seen = await rejectionsDuring(async () => {
            c2 = run({ runId: c.runId, asks: W });
            o = await atOnce(call(c2, t.id, { url: "https://api.example/after" }));
        });
        assert.deepEqual(seen, [], "no unhandled rejection");
        assert.deepEqual([o.allowed, o.state], [false, "ended"], "an unreadable table holds no task: the call is not asked");
        assert.deepEqual(keysOf(c.runId), []);
    } finally { chrome.storage.session.get = get; c2?.unhost(); await endTasks(c.runId); }
});

test("a live ask this worker shows is not the sweep's: only an ask read back from storage is taken", async () => {
    const c = run();
    try {
        const t = await waiting(c);
        assert.equal(await sweepTaskAsks(c.runId), 0);
        assert.ok(storedRow(c.runId, t.id).askWaiting);
        assert.equal(keysOf(c.runId).length, 1, "its card still shows");
        resolveApproval(t.key, { approved: true, source: "user" });
        assert.equal((await t.p).state, "allowed");
    } finally { c.unhost(); await endTasks(c.runId); }
});

// --- forged or stale stored values (a builder's row; the red team's group 11 comes later over the whole) ---

test("a forged or stale askWaiting settles nothing and shows nothing; a forged rest denies nothing", async () => {
    tailAnswer = { running: true, text: "" };
    const runId = `run-r-${++n}`;
    const good = (taskId) => ({ id: `a${"0".repeat(24)}`, kind: "fetch", facts: { url: "https://x.example/" }, state: "pending", raisedAt: Date.now(), expiresAt: Date.now() + ASK_WAIT_MS, task: { id: taskId, step: 4, localStep: 4, detachedAt: Date.now() } });
    const row = (id, extra) => ({ v: 1, id, tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, status: "running", result: null, text: null, delivered: false, code: null, ref: { kind: "py", cell: `cell-${id}`, capMs: 3_600_000 }, step: 4, ...extra });
    session[`ml_tasks:${runId}`] = [
        row("tother1", { askWaiting: good("tsomeone") }),                                   // another task's ask
        row("tbadid1", { askWaiting: { ...good("tbadid1"), id: "not-an-ask-id" } }),
        row("tstate1", { askWaiting: { ...good("tstate1"), state: "allowed" } }),
        row("tnofct1", { askWaiting: { ...good("tnofct1"), facts: undefined } }),
        row("tnorai1", { askWaiting: { ...good("tnorai1"), raisedAt: undefined } }),
        row("tbadexp", { askWaiting: { ...good("tbadexp"), expiresAt: "x" } }),
        row("tarray1", { askWaiting: [good("tarray1")] }),
        row("tstr001", { askWaiting: "a000000000000000000000000" }),
        row("trest01", { rest: "true" }),
        row("trest02", { rest: 1 }),
        { ...row("trest03", { rest: true }), status: "done", text: "ok", endedMs: Date.now() },   // ended: rest is not read
    ];
    const c = run({ runId });
    try {
        await hydrateTasks(runId);
        assert.equal(await sweepTaskAsks(runId), 0, "nothing to settle");
        assert.deepEqual(taskEvents(c.events), [], "no event");
        for (const r of taskRowsOf(runId)) { assert.equal(r.askWaiting, undefined, r.id); assert.equal(r.rest, undefined, r.id); }
        const p = call(c, "trest01");
        await flush();
        assert.equal(keysOf(runId).length, 1, "a forged rest denies nothing: the call asks");
        resolveApproval(keysOf(runId)[0], { approved: false, source: "user" });
        await p;
    } finally { c.unhost(); await endTasks(runId); }
});

// --- the end the sweep reads: the task's end as its row reads back, after the probe ---
// ASYNC_CALLS.md, "After a worker eviction": a task still running gives `ask-lost`; one that ended gives `finished` for
// done and `cancelled` for cancelled; anything else (failed, orphaned, a cell that ended unheard) gives `restart`. The
// probe's answer is read before the take, so a cell that ended in the gap never reads as surviving.

/** How the task stands when the new worker reads it back, and the taskEnd its stored ask must close with. */
const SWEEP_ENDS = [
    { name: "still running", end: "ask-lost", tail: { running: true, text: "" } },
    { name: "a cell that ended in the gap, its result held", end: "finished", tail: { running: false }, held: { ok: true, value: "1" } },
    { name: "a cell that ended in the gap with an error, its result held", end: "restart", tail: { running: false }, held: { ok: false, error: "boom" } },
    { name: "a cell that ended unheard, its result lost", end: "restart", tail: { running: false }, held: null },
    { name: "a row stored done with its ask still on it", end: "finished", stored: "done" },
    { name: "a row stored cancelled with its ask still on it", end: "cancelled", stored: "cancelled" },
    { name: "a row stored failed with its ask still on it", end: "restart", stored: "failed" },
];
for (const k of SWEEP_ENDS) {
    test(`the sweep closes a stored ask with the task's end as its row reads back: ${k.name} gives "${k.end}", one event, no card`, async () => {
        tailAnswer = { running: true, text: "" };
        const c = run();
        const t = await waiting(c);
        const asked = storedRow(c.runId, t.id).askWaiting;
        // The worker died after the row's end was written and before its ask was cleared.
        if (k.stored) Object.assign(storedRow(c.runId, t.id), { status: k.stored, endedMs: Date.now(), text: k.stored });
        const W = await restart(c);
        if (k.tail) tailAnswer = k.tail;
        heldAnswer = k.held ?? null;
        const c2 = run({ runId: c.runId, asks: W });
        try {
            await W.sweepTaskAsks(c2.runId);
            await flush();
            assert.deepEqual(taskEvents(c2.events).map((e) => ({ ...e.ask, answeredAt: 0 })), [{ ...asked, state: "ended", taskEnd: k.end, answeredAt: 0 }], "one closing event, the stored record settled");
            assert.equal(keysOf(c2.runId).length, 0, "no card");
            assert.equal(await W.sweepTaskAsks(c2.runId), 0, "a second sweep settles nothing");
            assert.equal(taskEvents(c2.events).length, 1);
        } finally { tailAnswer = { running: true, text: "" }; heldAnswer = null; c2.unhost(); await endTasks(c2.runId); }
    });
}

test("a row this worker cannot read (a version it does not know) closes nothing, and an Approve on its old card finds no gate and runs nothing", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = await waiting(c);
    storedRow(c.runId, t.id).v = 2;
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        assert.equal(await W.sweepTaskAsks(c2.runId), 0, "the sweep closes only asks whose row it can read: a stated limit");
        assert.equal(resolveApproval(t.key, { approved: true, source: "user" }), false, "no gate");
        await flush();
        assert.equal(taskEvents(c2.events).length, 0, "no event: nothing settled, nothing allowed");
        assert.equal(keysOf(c2.runId).length, 0, "no card");
    } finally { c2.unhost(); await endTasks(c2.runId); }
});

// --- the upgrade: what main wrote before this part, read by it (row 27, the worker's side) ---
// tests/fixtures/task-rows-before-slice1.json is main's own output at 96733b42: its sw-tasks.ts, under a mocked chrome,
// detaching two running cells (one of them passed on_ask "refuse", which main does not store), and the session store's
// `ml_tasks:` value printed as JSON. Not hand-built.

test("row 27: task rows stored before slice 1 read back as running tasks that ask, with no rest and nothing for the sweep", async () => {
    tailAnswer = { running: true, text: "" };
    const runId = `run-r-${++n}`;
    const rows = JSON.parse(readFileSync(new URL("./fixtures/task-rows-before-slice1.json", import.meta.url), "utf8"));
    for (const r of rows) r.startedMs = Date.now();   // its cell has not passed its cap
    session[`ml_tasks:${runId}`] = rows;
    const c = run({ runId });
    try {
        await hydrateTasks(runId);
        const back = taskRowsOf(runId);
        assert.deepEqual(back.map((r) => r.status), ["running", "running"]);
        for (const r of back) { assert.equal(r.onAsk, undefined); assert.equal(r.rest, undefined); assert.equal(r.askWaiting, undefined); }
        assert.equal(await sweepTaskAsks(runId), 0);
        const p = call(c, rows[0].id);
        await flush();
        assert.equal(keysOf(runId).length, 1, "absent on_ask reads as ask: the call shows a card");
        resolveApproval(keysOf(runId)[0], { approved: true, source: "user" });
        assert.equal((await p).state, "allowed");
    } finally { c.unhost(); await endTasks(runId); }
});

// --- a row stored before the step numbers (stepNo, localStep, the ask's task.seq): the upgrade ---

/** A running Python row as the code before stepNo wrote it: its step seq 6 and nothing else of its step. */
const oldRow = (id, extra) => ({ v: 1, id, tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, status: "running", result: null, text: null, delivered: false, code: null, ref: { kind: "py", cell: `cell-${id}`, capMs: 3_600_000 }, step: 6, ...extra });

test("a row stored before stepNo is read back and asks: the card names the row's seq 6 for seq, step and local step, as before", async () => {
    tailAnswer = { running: true, text: "" };
    const runId = `run-r-${++n}`;
    session[`ml_tasks:${runId}`] = [oldRow("told001")];
    const c = run({ runId });
    try {
        await hydrateTasks(runId);
        assert.equal(taskRowsOf(runId).find((r) => r.id === "told001")?.status, "running", "positive control: the old row reads back running");
        const p = call(c, "told001");
        await flush();
        const a = taskEvents(c.events).at(-1).ask;
        assert.deepEqual([a.task.seq, a.task.step, a.task.localStep], [6, 6, 6], "the card shows \"Detached from step 6\", the number it showed before the fields");
        assert.deepEqual(keysOf(runId), [`${runId}:6#${a.id}`], "keyed under the row's seq, not the caller's 4");
        resolveApproval(keysOf(runId)[0], { approved: true, source: "user" });
        assert.equal((await p).state, "allowed");
    } finally { c.unhost(); await endTasks(runId); }
});

test("a stored row's stepNo and localStep read back only as two whole numbers: kept, or both dropped", async () => {
    tailAnswer = { running: true, text: "" };
    const runId = `run-r-${++n}`;
    session[`ml_tasks:${runId}`] = [oldRow("tnew001", { stepNo: 11, localStep: 1 }), oldRow("thalf01", { stepNo: 11 }), oldRow("tbad001", { stepNo: 11, localStep: "1" })];
    const c = run({ runId });
    try {
        await hydrateTasks(runId);
        const of = (id) => { const r = taskRowsOf(runId).find((x) => x.id === id); return [r.stepNo, r.localStep]; };
        assert.deepEqual(of("tnew001"), [11, 1], "kept");
        assert.deepEqual(of("thalf01"), [undefined, undefined], "one without the other: neither");
        assert.deepEqual(of("tbad001"), [undefined, undefined], "a string: neither");
        void call(c, "tnew001");
        await flush();
        const a = taskEvents(c.events).at(-1).ask;
        assert.deepEqual([a.task.seq, a.task.step, a.task.localStep], [6, 11, 1], "a read-back row's ask draws its stamp");
    } finally { c.unhost(); await endTasks(runId); }
});
