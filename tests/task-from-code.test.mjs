// task-from-code.test.mjs — a task awaited, tailed and cancelled from CODE (`ml.tasks`, docs/spec/ASYNC_CALLS.md "(b)"): whose end ends a wait, which waits are refused, and that each result reaches the model exactly once.
//
// The real sw-tasks.ts under a mocked `chrome` with a real session store. A cell is a `CodeCell` as a wire opens one; a
// restart is `dropAllTaskMemory()` (the session store stays). The wires' own tests are elsewhere: nothing here runs code.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const session = {};
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: async (m) => (m.type === "PY_TAIL" ? { running: true, text: "" } : m.type === "PY_CANCEL" ? { how: "ended" } : m.type === "PY_RESULT" ? { result: null } : {}) },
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
await import("../src/sw/sw-asks.ts");
const T = await import("../src/sw/sw-tasks.ts");
const { runInboxes, runControllers } = await import("../src/sw/sw-runs.ts");

const settle = () => new Promise((r) => setTimeout(r, 15));
const storedRow = (runId, id) => (session[`ml_tasks:${runId}`] ?? []).find((r) => r.id === id);
let n = 0;

/** A run with a live turn. */
function run() {
    const runId = `run-code-${++n}`;
    const turn = new AbortController();
    runInboxes.set(runId, { tabId: 1, queue: [] });
    runControllers.set(runId, turn);
    return { runId, turn, queue: () => runInboxes.get(runId).queue };
}
/** The turn ends, as `settle` ends one: its controller aborts, its inbox goes, its waits are dropped. */
function turnEnds(r) { r.turn.abort(); runControllers.delete(r.runId); runInboxes.delete(r.runId); T.closeTurnTasks(r.runId); }
/** The run's next turn: what its inbox holds. */
function nextTurn(r) { runInboxes.set(r.runId, { tabId: 1, queue: [] }); T.openTasks(r.runId, () => {}); return r.queue(); }
/** Every item for a task the model would read from the inbox now. */
const reads = (r, id) => r.queue().filter((x) => x.task === id && T.taskDrained(r.runId, id, x.text)).length;

/** A detached call that ends when told to. */
function task(r, { cancel = { confirmed: true, text: "killed; output: SECRETISH" }, ...spec } = {}) {
    let end;
    const settled = new Promise((res) => { end = res; });
    const id = T.detachTask(r.runId, { tool: "ml.sh", startedMs: Date.now(), leaseMs: 1000, expectMs: null, ...spec,
        exec: { pageBound: false, tail: () => "line 1", tailAbsent: "no tail", settled, cancel: async () => { if (cancel.confirmed) end({ status: "cancelled", text: "output so far", result: null }); return cancel; }, ...spec.exec } });
    return { id, end: async (o = {}) => { end({ status: "done", text: "42", result: null, ...o }); await settle(); } };
}
/** A running cell's code. `detach()` makes it a task of the run. */
function cell(r, key = `h${++n}`) {
    const c = new AbortController();
    const me = { runId: r.runId, key, signal: c.signal };
    return { me, abort: () => c.abort(), detach: (spec) => { const t = task(r, { tool: "python_exec", ...spec }); T.cellDetached(me, t.id); return t; } };
}
const error = (code, message) => (e) => { assert.equal(e.code, code); if (message !== undefined) assert.equal(e.message, message); return true; };

// --- the answers ---

test("await from code answers when the task ends, with its id, status and text", async () => {
    const r = run(), t = task(r), c = cell(r);
    const p = T.awaitTask(c.me, t.id);
    await settle();
    await t.end();
    assert.deepEqual(await p, { id: t.id, status: "done", text: "42", result: null });
});

test("a wait that runs out throws StillRunning with the task, claims nothing, and the result still goes to the inbox once", async () => {
    const r = run(), t = task(r), c = cell(r);
    await assert.rejects(T.awaitTask(c.me, t.id, 5), (e) => { assert.equal(e.code, "StillRunning"); assert.equal(e.task, t.id); return true; });
    await t.end();
    assert.equal(T.cellEnded(c.me, true), "");
    assert.equal(reads(r, t.id), 1);
});

test("a wait longer than a timer can hold waits for the task, and does not run out at once", async () => {
    for (const ms of [2 ** 31 - 1, 2 ** 31, 2 ** 32 + 1, Number.MAX_VALUE]) {
        const r = run(), t = task(r), c = cell(r);
        const p = T.awaitTask(c.me, t.id, ms).catch((e) => e.code);
        await settle();
        await t.end();
        assert.deepEqual(await p, { id: t.id, status: "done", text: "42", result: null }, `timeoutMs ${ms}`);
    }
});

test("a queued task: tail names what it is behind, and a run-out wait says it has not started", async () => {
    const r = run(), a = task(r), q = task(r, { queuedBehind: a.id }), c = cell(r);
    assert.equal((await T.tailTask(c.me, q.id)).queuedBehind, a.id);
    await assert.rejects(T.awaitTask(c.me, q.id, 5), error("StillRunning", `task ${q.id} has not started: it is queued behind task ${a.id}. Await or cancel that one, or cancel this one.`));
});

test("an unknown id and another run's read one text from all three, before any wait-graph sentence", async () => {
    const other = run(), foreign = task(other), r = run(), c = cell(r);
    c.detach();
    for (const f of [T.awaitTask, T.tailTask, T.cancelTask]) for (const id of [foreign.id, "t000000"])
        await assert.rejects(f(c.me, id), error("UnknownTask", `this run has no task "${id}".`));
    for (const id of [undefined, null, {}, 7]) await assert.rejects(T.awaitTask(c.me, id), error("UnknownTask"));
});

test("tail gives null exactly where the `task` tool says the output is absent, and an empty text where nothing was printed", async () => {
    const ABSENT = "Its output cannot be read while it runs.", r = run(), c = cell(r);
    const tails = [["null", () => null], ["empty text", () => ""], ["empty answer", () => ({ text: "" })], ["text", () => "line 1"], ["answer", () => ({ text: "line 1" })]];
    for (const [name, tail] of tails) {
        const t = task(r, { exec: { tail, tailAbsent: ABSENT } });
        const told = await T.taskAction(r.runId, { op: "tail", id: t.id }), said = typeof told === "string" ? told : told.content;
        const { text } = await T.tailTask(c.me, t.id);
        assert.equal(text === null, said.includes(ABSENT), name);
        if (text !== null) assert.equal(text, said, name);
        await t.end({ text: "" });
        assert.equal((await T.tailTask(c.me, t.id)).text, "", `${name}, ended`);
    }
});

test("tail reads a running and an ended task, and claims nothing; a task with no output to read gives null", async () => {
    const r = run(), t = task(r), none = task(r, { exec: { tail: () => null } }), c = cell(r);
    assert.deepEqual(await T.tailTask(c.me, t.id), { id: t.id, status: "running", text: "line 1" });
    assert.equal((await T.tailTask(c.me, none.id)).text, null);
    await t.end();
    assert.deepEqual(await T.tailTask(c.me, t.id), { id: t.id, status: "done", text: "42" });
    assert.equal(T.cellEnded(c.me, true), "");
    assert.equal(reads(r, t.id), 1);
});

test("cancel answers three fields and nothing the task printed, in every status", async () => {
    const r = run(), c = cell(r);
    const live = task(r), lost = task(r, { cancel: { confirmed: false, text: "SECRETISH" } }), done = task(r);
    await done.end({ text: "SECRETISH" });
    assert.deepEqual(await T.cancelTask(c.me, live.id), { id: live.id, status: "cancelled", cancelled: true });
    assert.deepEqual(await T.cancelTask(c.me, lost.id), { id: lost.id, status: "running", cancelled: false });
    assert.deepEqual(await T.cancelTask(c.me, done.id), { id: done.id, status: "done", cancelled: false });
    assert.deepEqual(await T.cancelTask(c.me, live.id), { id: live.id, status: "cancelled", cancelled: false });
});

test("a new task never takes the id of one its run still holds: both are answered with their own result", async (t) => {
    const r = run(), first = task(r), c = cell(r);
    const real = crypto.randomUUID.bind(crypto), again = `${first.id.slice(1)}00-0000-4000-8000-000000000000`;
    let drawn = 0;
    t.mock.method(crypto, "randomUUID", () => (drawn++ ? real() : again));
    const second = task(r);
    assert.notEqual(second.id, first.id);
    assert.ok(drawn > 1, "control: the taken id was drawn first");
    const both = Promise.all([T.awaitTask(c.me, first.id), T.awaitTask(c.me, second.id)]);
    await settle();
    await first.end({ text: "one" });
    await second.end({ text: "two" });
    assert.deepEqual((await both).map((x) => [x.id, x.text]), [[first.id, "one"], [second.id, "two"]]);
});

// --- the refused waits ---

test("a cell can neither await nor cancel itself", async () => {
    const r = run(), c = cell(r), me = c.detach();
    await assert.rejects(T.awaitTask(c.me, me.id), error("BadRequest", "a cell cannot wait for itself."));
    await assert.rejects(T.cancelTask(c.me, me.id), error("BadRequest", "a cell cannot cancel itself. Return instead."));
});

test("a cycle that exists only after a detach is refused, and a wait that can end is not", async () => {
    const r = run(), a = cell(r), b = cell(r), bt = b.detach();
    const p = T.awaitTask(a.me, bt.id);          // A is attached: it has no id yet
    await settle();
    const at = a.detach();
    await assert.rejects(T.awaitTask(b.me, at.id), error("BadRequest", `task ${at.id} is waiting for this cell, so neither would end. Return, or cancel it.`));
    await bt.end();
    assert.equal((await p).status, "done");
});

test("a wait on the cell queued behind the caller is refused", async () => {
    const r = run(), a = cell(r), at = a.detach(), q = task(r, { queuedBehind: at.id });
    await assert.rejects(T.awaitTask(a.me, q.id), error("BadRequest", `task ${q.id} is queued behind this cell and starts when this cell ends. Return, and read it in a later cell.`));
});

// --- whose end ends a wait ---

test("the turn ends while a detached cell waits: the wait goes on, and the task's end answers it", async () => {
    const r = run(), t = task(r), c = cell(r);
    c.detach();
    const p = T.awaitTask(c.me, t.id);
    await settle();
    turnEnds(r);
    await t.end();
    assert.equal((await p).text, "42");
});

test("the turn ends and takes a turn-bound task with it: a waiting cell reads it as cancelled, or orphaned when not confirmed", async () => {
    for (const [confirmed, status] of [[true, "cancelled"], [false, "orphaned"]]) {
        const r = run(), t = task(r, { exec: { turnBound: true, cancel: async () => ({ confirmed, text: "x" }) } }), c = cell(r);
        c.detach();
        const p = T.awaitTask(c.me, t.id);
        await settle();
        await T.endTurnTasks(r.runId);
        assert.equal((await p).status, status);
    }
});

test("the run is released while a cell waits: the wait is answered with the row's end", async () => {
    const r = run(), t = task(r), c = cell(r);
    const p = T.awaitTask(c.me, t.id);
    await settle();
    await T.endTasks(r.runId);
    assert.equal((await p).status, "cancelled");
});

test("the waiting cell ends: its wait ends, and it claims nothing", async () => {
    const r = run(), t = task(r), c = cell(r);
    const p = T.awaitTask(c.me, t.id);
    await settle();
    c.abort();
    await assert.rejects(p, error("Aborted"));
    await t.end();
    assert.equal(reads(r, t.id), 1);
});

// --- several waiters ---

test("two cells and the turn wait on one task: each is answered, the model has the result, and nothing goes to the inbox", async () => {
    const r = run(), t = task(r), a = cell(r), b = cell(r);
    const all = [T.awaitTask(a.me, t.id), T.awaitTask(b.me, t.id), T.taskAction(r.runId, { op: "await", id: t.id })];
    await settle();
    assert.equal(await T.taskAction(r.runId, { op: "await", id: t.id }), `task ${t.id}: another await is already waiting on it.`);
    await t.end();
    const [x, y, z] = await Promise.all(all);
    assert.equal(x.text, "42"); assert.equal(y.text, "42"); assert.match(z, /42$/);
    assert.equal(T.cellEnded(a.me, true), "", "the model already has it, so no line");
    T.cellEnded(b.me, false);
    assert.equal(reads(r, t.id), 0);
});

// --- the result reaches the model once ---

test("an attached cell that ends done: its result names what it read, and the inbox holds nothing", async () => {
    const r = run(), t = task(r), c = cell(r);
    const p = T.awaitTask(c.me, t.id);
    await settle();
    await t.end({ result: "@tool:ab12cd" });
    await p;
    assert.deepEqual(T.taskCounts(r.runId), { running: 0, waiting: 0, stopped: 0 }, "read by a running cell: nothing waits for the model");
    assert.equal(T.cellEnded(c.me, true), `collected task ${t.id}: done, @tool:ab12cd`);
    assert.equal(storedRow(r.runId, t.id).delivered, true);
    turnEnds(r);
    assert.equal(nextTurn(r).length, 0);
});

test("an attached cell that fails: the result goes to the inbox, once", async () => {
    const r = run(), t = task(r), c = cell(r);
    await t.end();
    runInboxes.get(r.runId).queue.length = 0;
    await T.awaitTask(c.me, t.id);
    assert.equal(T.cellEnded(c.me, false), "");
    assert.equal(reads(r, t.id), 1);
});

test("a cell reads a result already queued in the inbox: the queued copy is dropped, and comes back only if the cell fails", async () => {
    for (const done of [true, false]) {
        const r = run(), t = task(r), c = cell(r);
        await t.end();
        assert.equal(r.queue().length, 1);
        await T.awaitTask(c.me, t.id);
        assert.equal(reads(r, t.id), 0, "while the cell runs");
        T.cellEnded(c.me, done);
        assert.equal(reads(r, t.id), done ? 0 : 1);
    }
});

test("a detached cell that ends done: its own result carries the line, last, and only that result reaches the inbox", async () => {
    const r = run(), t = task(r), c = cell(r);
    const p = T.awaitTask(c.me, t.id);           // awaited while attached: the claim moves to the task id
    await settle();
    await t.end();
    await p;
    const me = c.detach();
    assert.deepEqual(storedRow(r.runId, t.id).collectors, [me.id]);
    await me.end({ text: `collected task tffffff: done` });
    assert.equal(storedRow(r.runId, me.id).text, `collected task tffffff: done\ncollected task ${t.id}: done`);
    assert.equal(reads(r, t.id), 0);
    assert.equal(reads(r, me.id), 1);
});

test("a detached cell that fails, is stopped or is lost gives back what it read", async () => {
    const ends = {
        failed: async (r, me) => { await me.end({ status: "failed", text: "boom" }); },
        stopped: async (r, me) => { await T.stopTaskByPerson(r.runId, me.id); await settle(); },
        page: async (r) => { await T.cancelPageTasks(r.runId); },
        turn: async (r) => { await T.endTurnTasks(r.runId); },
    };
    for (const [how, end] of Object.entries(ends)) {
        const r = run(), t = task(r), c = cell(r), me = c.detach(how === "page" ? { exec: { pageBound: true } } : how === "turn" ? { exec: { turnBound: true } } : {});
        await t.end();
        runInboxes.get(r.runId).queue.length = 0;
        await T.awaitTask(c.me, t.id);
        assert.equal(reads(r, t.id), 0, how);
        await end(r, me);
        assert.equal(reads(r, t.id), 1, how);
    }
});

test("two cells hold one result: it goes to the inbox only when both fail, and one that ends done decides", async () => {
    for (const [first, second, want] of [[false, false, 1], [true, false, 0], [false, true, 0]]) {
        const r = run(), t = task(r), a = cell(r), b = cell(r);
        await t.end();
        runInboxes.get(r.runId).queue.length = 0;
        await T.awaitTask(a.me, t.id); await T.awaitTask(b.me, t.id);
        T.cellEnded(a.me, first);
        T.cellEnded(b.me, second);
        assert.equal(reads(r, t.id), want, `${first} ${second}`);
    }
});

test("the model's own await while a cell holds the result: delivered, and nothing goes to the inbox later", async () => {
    const r = run(), t = task(r), c = cell(r);
    await t.end();
    await T.awaitTask(c.me, t.id);
    assert.match(await T.taskAction(r.runId, { op: "await", id: t.id }), /42$/);
    T.cellEnded(c.me, false);
    assert.equal(reads(r, t.id), 0);
});

test("a result the model already has: code reads it, and the cell's end says nothing of it", async () => {
    const r = run(), t = task(r), c = cell(r);
    await t.end();
    await T.taskAction(r.runId, { op: "await", id: t.id });
    assert.equal((await T.awaitTask(c.me, t.id)).text, "42");
    assert.equal(T.cellEnded(c.me, true), "");
});

test("the worker restarts while an attached cell holds a result: the next turn reads it", async () => {
    const r = run(), t = task(r), c = cell(r);
    await t.end();
    await T.awaitTask(c.me, t.id);
    await settle();
    assert.equal(storedRow(r.runId, t.id).collectors.length, 1);
    T.dropAllTaskMemory();
    await T.hydrateTasks(r.runId);
    assert.deepEqual(nextTurn(r).map((x) => x.task), [t.id]);
});

test("the worker restarts while a detached cell holds a result and still runs: the claim holds", async () => {
    const r = run(), t = task(r), c = cell(r), me = c.detach({ ref: { kind: "py", cell: "cell-claims", capMs: 3_600_000 } });
    await t.end();
    await T.awaitTask(c.me, t.id);
    await settle();
    T.dropAllTaskMemory();
    await T.hydrateTasks(r.runId);
    assert.equal(nextTurn(r).length, 0, "the cell still runs");
    T.rehydratedCellTask(r.runId, "cell-claims")({ status: "failed", text: "boom", result: null });
    await settle();
    assert.equal(reads(r, t.id), 1);
    assert.equal(reads(r, me.id), 1);
});

// --- the upgrade ---

test("an ended task whose stored row has no text reads as an empty text, never null", async () => {
    const [ended] = JSON.parse(readFileSync(new URL("./fixtures/task-rows-before-collectors.json", import.meta.url), "utf8"));
    const r = run(), c = cell(r);
    session[`ml_tasks:${r.runId}`] = [{ ...ended, text: null, startedMs: Date.now() - 1000 }];
    assert.equal((await T.tailTask(c.me, ended.id)).text, "");
    assert.equal((await T.awaitTask(c.me, ended.id)).text, "");
});

test("UPGRADE: rows the build before `collectors` stored are awaited, tailed and cancelled from code", async () => {
    const old = JSON.parse(readFileSync(new URL("./fixtures/task-rows-before-collectors.json", import.meta.url), "utf8"));
    const r = run(), [ended, running] = old;
    for (const x of old) { x.startedMs = Date.now() - 1000; assert.equal("collectors" in x, false); }
    session[`ml_tasks:${r.runId}`] = old;
    const c = cell(r);
    assert.equal((await T.awaitTask(c.me, ended.id)).text, "42");
    assert.equal((await T.tailTask(c.me, running.id)).status, "running");
    await assert.rejects(T.awaitTask(c.me, running.id, 5), error("StillRunning"));
    assert.equal((await T.cancelTask(c.me, running.id)).id, running.id);
    T.cellEnded(c.me, false);
    assert.equal(reads(r, ended.id), 1, "an unread old result still reaches the model");
});
