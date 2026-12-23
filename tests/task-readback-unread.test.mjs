// task-readback-unread.test.mjs — a REJECTED read of a run's stored task rows is "unread", not "empty": persist must not
// overwrite what it could not read, retries the read once per call, merges what it finds, and a Stop on a stored row waits.
//
// The real sw-tasks.ts under a mocked `chrome` with a real in-memory session store whose `get` can be made to reject. A
// worker restart is `dropAllTaskMemory()`. The clock is mocked. Red until the fix: today a rejected read is an empty table.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

const session = {};
/** Per-test control of `session.get`: `failures` rejections left (Infinity: always; `listFree`: never for a read of the whole store), and every call counted. */
const ctl = { failures: 0, gets: 0, sets: 0, removes: 0, hold: null, raw: null, listFree: false };
const isTaskKey = (x) => String(x).startsWith("ml_tasks:");
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({}) },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: {
            // Only the task table's key fails and is counted: the run log keeps its own ring in this store too.
            get: async (k) => {
                const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session);
                if (keys.some(isTaskKey)) {
                    ctl.gets++;
                    // A value handed back as it is, not cloned: a test double the merge itself trips on.
                    if (ctl.raw) { const v = ctl.raw; ctl.raw = null; return { [keys.find(isTaskKey)]: v }; }
                    // A held read: the next one waits for `hold.open(fail)`, then rejects (fail) or answers from the store.
                    if (ctl.hold) { const h = ctl.hold; ctl.hold = null; h.reached = true; if (await h.gate) throw new Error("storage unavailable"); }
                    if (ctl.failures > 0 && !(k == null && ctl.listFree)) { ctl.failures--; throw new Error("storage unavailable"); }
                }
                return structuredClone(Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]])));
            },
            set: async (o) => { if (Object.keys(o).some(isTaskKey)) ctl.sets++; Object.assign(session, structuredClone(o)); },
            remove: async (k) => { if ([k].flat().some(isTaskKey)) ctl.removes++; for (const x of [k].flat()) delete session[x]; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { detachTask, dropAllTaskMemory, hydrateTasks, taskRowsOf, stopTaskByPerson, taskRunIds, taskRunIdsStrict } = await import("../src/sw/sw-tasks.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

let n = 0;
const newRun = () => `run-unread-${++n}`;
const KEY = (r) => `ml_tasks:${r}`;
const stored = (r) => session[KEY(r)] ?? [];
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const recs = async (r, kind, reason) => (await globalThis.__mlRunLog.all()).filter((e) => e.run === r && e.subsystem === "task" && e.kind === kind && (reason === undefined || e.reason === reason));

/** A stored row as the code writes it. */
const row = (id, extra = {}) => ({ v: 1, id, tool: "stored-tool", startedMs: 999_000, leaseMs: 1, expectMs: null, status: "done", result: null, text: "ok", delivered: false, code: null, ...extra });
/** The three stored shapes row b names: a parked result, a running row, a person-stopped one. */
const three = () => [row("tparked", { status: "done", delivered: false }), row("trunning", { status: "running" }), row("tstopped", { status: "cancelled", personStopped: true, delivered: true })];
/** Seeds storage, then evicts the worker; the next read fails `failures` times. */
function seed(runId, rows, failures) {
    session[KEY(runId)] = structuredClone(rows);
    dropAllTaskMemory();
    ctl.failures = failures; ctl.gets = 0; ctl.sets = 0; ctl.removes = 0; ctl.hold = null; ctl.raw = null; ctl.listFree = false;
}
/** Holds the next task-table read until `open(true)` (it rejects) or `open(false)` (it answers from the store). */
function holdRead() {
    const h = { reached: false, open: null, gate: null };
    h.gate = new Promise((r) => { h.open = r; });
    ctl.hold = h;
    return h;
}
/** One detached plain exec; `end` settles it. */
function task(runId) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool: "exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 1,
        exec: { pageBound: false, turnBound: false, cancel: async () => { end({ status: "cancelled", text: "cancelled", result: null }); return { confirmed: true, text: "cancelled" }; }, tail: () => "", tailAbsent: "", settled } });
    return { id, end: (status = "done") => end({ status, text: "ok", result: null }) };
}
const ids = (rows) => rows.map((r) => r.id).sort();

// --- the read keeps failing: nothing is written, one record per skipped persist, no loop ---

test("a: a read that always rejects: the task runs and ends from memory, nothing is written, one persist-failed/unread per skipped persist", async () => {
    const runId = newRun();
    const before = three();
    seed(runId, before, Infinity);
    await hydrateTasks(runId);
    assert.equal(ctl.gets, 1, "hydrate reads once");
    const t = task(runId);
    await settle();
    t.end("done");
    await settle();
    assert.deepEqual(stored(runId), before, "the stored array is what it was");
    assert.equal(ctl.sets, 0, "session set never called");
    assert.equal(ctl.removes, 0, "session remove never called");
    const skipped = await recs(runId, "persist-failed", "unread");
    assert.ok(skipped.length >= 2, `a detach and an end each skipped a persist (got ${skipped.length})`);
    assert.ok(skipped.every((e) => e.level === "warn"), "each is a warn");
    assert.equal(ctl.gets - 1, skipped.length, "exactly one read attempt per skipped persist, never a loop");
    assert.equal(taskRowsOf(runId).find((r) => r.id === t.id)?.status, "done", "memory ran it to its end");
});

// --- the read recovers: the stored rows join memory and one write stores the union ---

test("b: a read that rejects once, then succeeds: the next detach writes the three stored rows plus the new one, nothing written before", async () => {
    const runId = newRun();
    seed(runId, three(), 1);
    await hydrateTasks(runId);
    await settle();
    assert.equal(ctl.sets + ctl.removes, 0, "nothing written between the failed read and the good one");
    const t = task(runId);
    await settle();
    assert.deepEqual(ids(stored(runId)), ["tparked", "trunning", "tstopped", t.id].sort(), "the union is stored");
    const by = Object.fromEntries(stored(runId).map((r) => [r.id, r]));
    assert.equal(by.tparked.delivered, false, "the parked result stays undelivered");
    assert.equal(by.tstopped.personStopped, true, "the stopped row keeps personStopped");
    assert.equal(ctl.sets, 1, "one write");
});

test("c: persist retries by itself: the read failed at hydrate, the next persist reads it and writes the union with no further hydrateTasks", async () => {
    const runId = newRun();
    seed(runId, three(), 1);
    await hydrateTasks(runId);
    const getsAfterHydrate = ctl.gets;
    const t = task(runId);
    await settle();
    assert.equal(ctl.gets, getsAfterHydrate + 1, "the persist made its own single read");
    assert.deepEqual(ids(stored(runId)), ["tparked", "trunning", "tstopped", t.id].sort());
    assert.equal((await recs(runId, "persist-failed", "unread")).length, 0, "no skip record: the retry worked");
});

test("hydrateTasks retries the read itself while the run is unread", async () => {
    const runId = newRun();
    seed(runId, three(), 1);
    await hydrateTasks(runId);
    const g = ctl.gets;
    await hydrateTasks(runId);
    assert.equal(ctl.gets, g + 1, "the second hydrate read again");
    assert.deepEqual(ids(taskRowsOf(runId)), ["tparked", "trunning", "tstopped"], "memory now holds the stored rows");
});

test("d: Stop on a memory row while unread, then the read succeeds: the union carries personStopped for it and every stored row", async () => {
    const runId = newRun();
    seed(runId, three(), Infinity);   // every read fails until the row lets one succeed: the Stop's own retry must not be the good read
    await hydrateTasks(runId);
    const t = task(runId);
    await settle();
    assert.equal(ctl.sets, 0, "still nothing written");
    const r = await stopTaskByPerson(runId, t.id);
    await settle();
    assert.ok(r && "confirmed" in r, "the memory row is stopped");
    assert.equal(ctl.sets, 0, "nothing written while the read fails");
    ctl.failures = 0;
    await hydrateTasks(runId);
    await settle();
    const by = Object.fromEntries(stored(runId).map((x) => [x.id, x]));
    assert.deepEqual(ids(stored(runId)), ["tparked", "trunning", "tstopped", t.id].sort(), "every stored row is kept");
    assert.equal(by[t.id].personStopped, true, "the stop reached storage");
});

// --- an id both sides hold ---

test("e: a stored row with a memory row's id is dropped at the merge: memory keeps its row, one dropped/id-collision record", async () => {
    const runId = newRun();
    seed(runId, [row("tabcdef", { tool: "stored-tool" }), row("tother")], 1);
    await hydrateTasks(runId);
    const spy = mock.method(globalThis.crypto, "randomUUID", () => "abcdef00-0000-4000-8000-000000000000");
    let t;
    try { t = task(runId); } finally { spy.mock.restore(); }
    assert.equal(t.id, "tabcdef", "the new task got the stored row's id");
    await settle();
    const rows = stored(runId);
    assert.deepEqual(ids(rows), ["tabcdef", "tother"], "one row under that id");
    assert.equal(rows.find((r) => r.id === "tabcdef").tool, "exec", "memory's task is the one kept");
    assert.equal(taskRowsOf(runId).find((r) => r.id === "tabcdef").tool, "exec");
    const dropped = await recs(runId, "dropped", "id-collision");
    assert.equal(dropped.length, 1, "one id-collision record");
});

// --- Stop on a stored row while the read fails ---

test("f: Stop on a stored row while the read keeps failing returns null and changes nothing; after a good read the same Stop works", async () => {
    const runId = newRun();
    seed(runId, three(), Infinity);
    const inboxBefore = runInboxes.get(runId)?.queue.length;
    const r1 = await stopTaskByPerson(runId, "tparked");
    await settle();
    assert.equal(r1, null, "no answer for a row nobody can read");
    assert.equal(ctl.sets + ctl.removes, 0, "nothing written");
    assert.equal(runInboxes.get(runId)?.queue.length, inboxBefore, "nothing put in the run's inbox");
    assert.equal(taskRowsOf(runId).some((x) => x.personStopped && x.id === "tparked"), false, "no row reads as stopped");
    assert.equal(stored(runId).find((x) => x.id === "tparked").personStopped, undefined, "storage unchanged");
    ctl.failures = 0;
    const r2 = await stopTaskByPerson(runId, "tparked");
    await settle();
    assert.ok(r2 && "confirmed" in r2, "the second Stop answers");
    assert.equal(taskRowsOf(runId).find((x) => x.id === "tparked")?.personStopped, true, "the row is personStopped");
});

// --- persists that wait on one read ---

test("g: three persists that waited on one read which then fails: one persist-failed/unread record with persists 3, nothing written", async () => {
    const runId = newRun();
    const before = three();
    seed(runId, before, 0);
    const h = holdRead();
    const p = hydrateTasks(runId);
    assert.ok(h.reached, "the read is in flight");
    task(runId); task(runId); task(runId);   // each detach persists once, and each waits on the read
    await settle();
    assert.equal(ctl.sets, 0, "nothing written while the read is in flight");
    h.open(true);
    await p;
    await settle();
    const skipped = await recs(runId, "persist-failed", "unread");
    assert.equal(skipped.length, 1, "one record for the one read");
    assert.equal(skipped[0].detail.persists, 3, "it names the three persists that waited");
    assert.equal(ctl.gets, 1, "no second read was started by the waiting persists");
    assert.equal(ctl.sets + ctl.removes, 0, "nothing written after the failure either");
    assert.deepEqual(stored(runId), before, "the stored array is what it was");
});

// --- a recovered run stops reading ---

test("h: once a retry has read the run's rows, later persists and hydrates make no further read", async () => {
    const runId = newRun();
    seed(runId, three(), 1);
    await hydrateTasks(runId);
    const first = task(runId);   // the persist's retry reads and merges
    await settle();
    assert.ok(ctl.sets >= 1, "the retry wrote the union");
    ctl.gets = 0;
    const second = task(runId);
    first.end("done");
    await settle();
    second.end("done");
    task(runId);
    await settle();
    await hydrateTasks(runId);
    assert.ok(ctl.sets >= 2, "the later persists did write");
    assert.equal(ctl.gets, 0, "no read after the recovery");
});

// --- a collision on the first read ---

test("i: a first read whose only difference is an id collision removes the dropped stored row from storage", async () => {
    const runId = newRun();
    seed(runId, [row("tabcdef", { tool: "stored-tool", status: "done" })], 0);
    const h = holdRead();
    const p = hydrateTasks(runId);
    const spy = mock.method(globalThis.crypto, "randomUUID", () => "abcdef00-0000-4000-8000-000000000000");
    let t;
    try { t = task(runId); } finally { spy.mock.restore(); }
    assert.equal(t.id, "tabcdef", "the new task got the stored row's id");
    h.open(false);
    await p;
    await settle();
    const rows = stored(runId);
    assert.equal(rows.length, 1, "one row under that id");
    assert.equal(rows[0].id, "tabcdef");
    assert.equal(rows[0].tool, "exec", "memory's task is the one stored");
    assert.equal((await recs(runId, "dropped", "id-collision")).length, 1, "one id-collision record");
});

// --- a merge that throws ---

test("j: a merge that throws leaves no persist held and no read row kept: the next persist writes memory's rows at once", async () => {
    const runId = newRun();
    seed(runId, [], 0);
    // An array the merge trips on as it starts: `some` throws inside mergeStored, after the read rows are kept for it.
    ctl.raw = new Proxy([row("tthrows", { status: "running" })], { get: (t, k) => { if (k === "some") throw new Error("merge trips"); return Reflect.get(t, k); } });
    await assert.rejects(hydrateTasks(runId), /merge trips/);
    ctl.gets = 0; ctl.sets = 0;
    const t = task(runId);
    await settle();
    assert.equal(ctl.sets, 1, "the persist wrote at once: nothing holds it");
    assert.deepEqual(ids(stored(runId)), [t.id], "memory's row only: the row the failed merge kept is not written back");
    assert.equal(ctl.gets, 0, "and it started no read");
});

// --- the last stored row dropped ---

test("k: the read-back's own write leaves out a dropped row that was the last stored one", async () => {
    const runId = newRun();
    // The merge's cursor ends on the last row; one it dropped must not ride the write the read-back makes for it.
    seed(runId, [row("tkept", { status: "done" }), { v: 2, id: "tlater", tool: "later-tool", status: "done" }], 0);
    await hydrateTasks(runId);
    await settle();
    assert.deepEqual(ids(stored(runId)), ["tkept"], "the dropped row is gone from storage");
    assert.equal((await recs(runId, "dropped", "unknown-version")).length, 1, "one unknown-version record");
});

// --- a good read no persist waited on ---

test("l: a run unread after two failed reads, then read with only ended stored rows: that read writes the detached task", async () => {
    const runId = newRun();
    seed(runId, [row("tparked", { status: "done", delivered: false })], 2);
    await hydrateTasks(runId);
    const t = task(runId);
    await settle();
    assert.equal((await recs(runId, "persist-failed", "unread")).length, 1, "the detach's persist waited on the second read, which failed");
    assert.equal(ctl.sets, 0, "nothing written while unread");
    // No persist waits on this read and no stored row is running, so only the run having been unread makes it write.
    await hydrateTasks(runId);
    await settle();
    assert.deepEqual(ids(stored(runId)), ["tparked", t.id].sort(), "the stored row and the detached task");
});

// --- the strict list of runs a task holds: a read it could not make rejects ---

test("m: a rejected read of the whole store: taskRunIdsStrict rejects, taskRunIds still answers what memory holds", async () => {
    const runId = newRun();
    seed(runId, three(), 1);
    await assert.rejects(taskRunIdsStrict(), /storage unavailable/);
    ctl.failures = 1;
    assert.deepEqual(await taskRunIds(), [], "the lenient list is memory's: empty after the restart");
});

test("n: the store is listed but one run's rows cannot be read: taskRunIdsStrict rejects", async () => {
    const runId = newRun();
    seed(runId, three(), Infinity);
    ctl.listFree = true;
    await assert.rejects(taskRunIdsStrict(), /could not be read/);
    assert.ok(!(await taskRunIds()).includes(runId), "the lenient list leaves the unread run out");
});

test("o: every read succeeds: taskRunIdsStrict names a run held only in session storage, as taskRunIds does", async () => {
    const runId = newRun();
    seed(runId, three(), 0);
    const strict = await taskRunIdsStrict();
    assert.ok(strict.includes(runId));
    assert.deepEqual(strict.sort(), (await taskRunIds()).sort());
});
