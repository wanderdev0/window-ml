// task-table-refused.test.mjs — storage refuses a run's task table for its size, and a smaller copy is stored in its place
// (src/sw/lighter-tasks.ts, `persist` in src/sw/sw-tasks.ts; docs/spec/ASYNC_CALLS.md, the `ml_tasks` paragraph): what a
// worker started later reads has every task's true status, and says which output was not kept.
//
// The real sw-tasks.ts under a mocked `chrome` whose session store has a size limit; the clock is mocked.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

const session = {};
let room = Infinity;   // the most characters a task table may take; a larger one is refused, as a full quota refuses it
const isTaskKey = (k) => k.startsWith("ml_tasks:");
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async (m) => (m.type === "PY_TAIL" ? { running: true, text: "" } : m.type === "PY_RESULT" ? { result: null } : {}) },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return structuredClone(Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]]))); },
            set: async (o) => { for (const [k, v] of Object.entries(o)) if (isTaskKey(k) && JSON.stringify(v).length > room) throw new Error("QUOTA_BYTES quota exceeded"); Object.assign(session, structuredClone(o)); },
            remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const { detachTask, dropAllTaskMemory, endTasks, hydrateTasks, openTasks, rehydratedCellTask, taskDrained, taskRowsOf } = await import("../src/sw/sw-tasks.ts");
const { lighterTables } = await import("../src/sw/lighter-tasks.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
_setRegistryForTest([]);

const NOT_KEPT = "its output was not kept: the browser's storage was full.";
const AT_POINTER = "its output was not kept: the browser's storage was full. The whole result is still at its pointer.";
const NO_IMAGE = "Its image was not kept: the browser's storage was full.";
const LONG = "row of numbers ".repeat(400);   // 6,000 characters
const IMAGE = "data:image/png;base64,iVBORw0KGgo" + "A".repeat(19_989);   // a PNG's first bytes: an image that is no picture is not kept at all

let n = 0;
const newRun = () => `run-refused-${++n}`;
const stored = (r) => session[`ml_tasks:${r}`] ?? [];
const storedRow = (r, id) => stored(r).find((x) => x.id === id);
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const failures = async (r) => (await globalThis.__mlRunLog.all()).filter((e) => e.run === r && e.subsystem === "task" && e.kind === "persist-failed").map((e) => e.reason);

/** One running detached Python cell; `end` settles it. */
function task(runId, extra = {}) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const cell = `cell-${++n}`;
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 1, ref: { kind: "py", cell, capMs: 3_600_000 }, ...extra,
        exec: { pageBound: false, turnBound: false, cancel: async () => ({ confirmed: true, text: "cancelled" }), tail: () => "", tailAbsent: "", settled } });
    return { id, cell, end };
}
/** What the next turn of a run finds in its inbox, each item read by the model as the loop drains it. */
function nextTurn(runId) {
    runInboxes.set(runId, { tabId: 7, queue: [] });
    openTasks(runId, () => {});
    const read = runInboxes.get(runId).queue.filter((m) => taskDrained(runId, m.task, m.text));
    runInboxes.delete(runId);
    return read;
}
/** A worker started later: memory gone, the table read back. */
async function restart(runId) { dropAllTaskMemory(); await hydrateTasks(runId); await settle(); }
async function over(runId) { room = Infinity; await endTasks(runId); await settle(); }

// --- each step: what a later worker reads ---

test("without images: the statuses are the true ones, an unread text is whole and names the image it lost", async () => {
    const runId = newRun();
    try {
        const t = task(runId), other = task(runId);
        await settle();
        room = 10_000;
        t.end({ status: "done", text: LONG, result: null, image: IMAGE });
        await settle();
        assert.deepEqual(await failures(runId), ["quota-images-dropped"]);
        await restart(runId);
        assert.equal(storedRow(runId, t.id).status, "done");
        assert.equal(storedRow(runId, other.id).status, "running");
        const [item, ...more] = nextTurn(runId);
        assert.deepEqual(more, [], "one result, once");
        assert.ok(item.text.includes(`${LONG} ${NO_IMAGE}`), "the whole text, then the sentence");
        assert.equal(item.images, undefined);
    } finally { await over(runId); }
});

test("without the text of a result the model has read: it stays read, and the unread one beside it stays whole", async () => {
    const runId = newRun();
    try {
        const a = task(runId), b = task(runId);
        a.end({ status: "done", text: LONG, result: null });
        await settle();
        assert.equal(nextTurn(runId).length, 1, "positive control: the model read it");
        await settle();
        room = 9_000;
        b.end({ status: "failed", text: LONG, result: null });
        await settle();
        assert.deepEqual(await failures(runId), ["quota-images-dropped"]);
        await restart(runId);
        assert.equal(storedRow(runId, a.id).text, NOT_KEPT);
        assert.equal(storedRow(runId, a.id).delivered, true);
        const read = nextTurn(runId);
        assert.deepEqual(read.map((m) => m.task), [b.id], "the read result is not offered again");
        assert.ok(read[0].text.includes(LONG));
        assert.equal(read[0].text.includes("not kept"), false);
    } finally { await over(runId); }
});

for (const [what, whole, sentence] of [["no stored whole", undefined, NOT_KEPT], ["a stored whole", "val-1", AT_POINTER]]) {
    test(`without the text of an unread result (${what}): the next turn is offered it once, with the exact sentence`, async () => {
        const runId = newRun();
        try {
            const t = task(runId), other = task(runId);
            await settle();
            room = 3_000;
            t.end({ status: "done", text: LONG, result: null, ...(whole ? { value: whole, chars: 99 } : {}) });
            await settle();
            assert.deepEqual(await failures(runId), ["quota-results-dropped"]);
            await restart(runId);
            const read = nextTurn(runId);
            assert.equal(read.length, 1);
            assert.equal(read[0].text, `[task ${t.id} done after 0 s: ${sentence}]`.replace("0 s", read[0].text.match(/after ([^:]+):/)[1]));
            assert.equal(read[0].value, whole, "its pointer's value is still named");
            assert.deepEqual(nextTurn(runId), [], "not offered a second time");
            assert.equal(storedRow(runId, other.id).status, "running");
        } finally { await over(runId); }
    });
}

test("a running Python cell in the smallest table is attached again, and its result arrives", async () => {
    const runId = newRun();
    try {
        const t = task(runId), cell = task(runId, { cell: "x = 1\n".repeat(2_000) });
        await settle();
        room = 3_000;
        t.end({ status: "done", text: LONG, result: null });
        await settle();
        assert.deepEqual(await failures(runId), ["quota-results-dropped"]);
        assert.equal("cell" in storedRow(runId, cell.id), false);
        await restart(runId);
        const end = rehydratedCellTask(runId, cell.cell);
        assert.ok(end, "the cell's end finds its task");
        end({ status: "done", text: "42", result: null });
        await settle();
        assert.ok(nextTurn(runId).some((m) => m.task === cell.id && m.text.includes("42")));
    } finally { await over(runId); }
});

// --- memory is never changed, and space that comes back is used ---

test("memory keeps the output, the turn after a refused write reads it, and the next write that fits stores it all", async () => {
    const runId = newRun();
    try {
        const t = task(runId);
        await settle();
        room = 3_000;
        t.end({ status: "done", text: LONG, result: null, image: IMAGE });
        await settle();
        assert.equal(storedRow(runId, t.id).text, `${NOT_KEPT} ${NO_IMAGE}`, "positive control: the stored copy is the small one");
        assert.equal(taskRowsOf(runId)[0].text, LONG);
        room = Infinity;
        const read = nextTurn(runId);
        assert.ok(read[0].text.includes(LONG));
        assert.deepEqual(read[0].images, [IMAGE]);
        await settle();
        assert.equal(storedRow(runId, t.id).text, LONG);
        assert.equal(storedRow(runId, t.id).image, IMAGE);
    } finally { await over(runId); }
});

test("a table that fits is stored as it is: no sentence and no record", async () => {
    const runId = newRun();
    try {
        const t = task(runId);
        t.end({ status: "done", text: LONG, result: null, image: IMAGE });
        await settle();
        assert.deepEqual(await failures(runId), []);
        assert.equal(JSON.stringify(stored(runId)).includes("not kept"), false);
        assert.deepEqual(stored(runId), JSON.parse(JSON.stringify(taskRowsOf(runId))));
    } finally { await over(runId); }
});

test("a small copy read back and refused again says its sentence once", async () => {
    const runId = newRun();
    try {
        const t = task(runId);
        await settle();
        room = 3_000;
        t.end({ status: "done", text: LONG, result: null, image: IMAGE });
        await settle();
        await restart(runId);
        const b = task(runId);
        b.end({ status: "done", text: LONG, result: null });
        await settle();
        assert.equal(storedRow(runId, t.id).text, `${NOT_KEPT} ${NO_IMAGE}`);
        assert.equal(storedRow(runId, b.id).text, NOT_KEPT);
    } finally { await over(runId); }
});

// --- a later write wins, and a table nothing fits ---

test("a later write stops the smaller copies of an earlier one at every step", async () => {
    for (let refusals = 1; refusals <= 3; refusals++) {
        const runId = newRun();
        const real = chrome.storage.session.set;
        try {
            const t = task(runId, { cell: "x = 1" }), read = task(runId);
            await settle();
            read.end({ status: "done", text: LONG, result: null });
            await settle();
            nextTurn(runId);
            await settle();
            // The first `refusals` writes are refused; as the last of them is, a later write of the run begins and holds.
            let seen = 0, later = null, begun = false;
            const tried = [];
            chrome.storage.session.set = async (o) => {
                if (!Object.keys(o).some(isTaskKey) || begun) return real(o);
                tried.push(structuredClone(Object.values(o)[0]));
                if (++seen === refusals) { begun = true; later = task(runId); }
                throw new Error("QUOTA_BYTES quota exceeded");
            };
            const unread = task(runId);
            await settle();
            assert.equal(tried.length, refusals, `${refusals}: that many writes were refused`);
            assert.deepEqual(stored(runId).map((r) => r.id).sort(), [t.id, read.id, unread.id, later.id].sort(), `${refusals}: the later table`);
            assert.equal(storedRow(runId, read.id).text, LONG, `${refusals}: nothing smaller was written over it`);
            assert.equal(storedRow(runId, t.id).cell, "x = 1");
        } finally { chrome.storage.session.set = real; await over(runId); }
    }
});

test("nothing fits: the last good copy stays, memory is whole, and one record says the write failed", async () => {
    const runId = newRun();
    try {
        const t = task(runId, { cell: "x = 1" });
        await settle();
        const before = structuredClone(stored(runId));
        room = 10;
        t.end({ status: "done", text: LONG, result: null, image: IMAGE });
        await settle();
        assert.deepEqual(stored(runId), before);
        assert.deepEqual(await failures(runId), ["write"]);
        assert.equal(taskRowsOf(runId)[0].text, LONG);
        assert.equal(taskRowsOf(runId)[0].image, IMAGE);
    } finally { await over(runId); }
});

// --- what a smaller copy may leave out, over every kind of row ---

test("no smaller copy changes a row's status, `delivered`, `value` or any field but its code, text, cuts and image, for every kind of row", () => {
    const rows = [];
    for (const status of ["running", "done", "failed", "cancelled", "orphaned"])
        for (const delivered of [false, true])
            for (const value of [undefined, "val-7"])
                for (const image of [undefined, IMAGE])
                    for (const text of [null, "", "ok", LONG])
                        rows.push({ v: 1, id: `t${rows.length}`, tool: "exec", startedMs: 5, leaseMs: 1, expectMs: null, status, result: "@tool:x", text, delivered, code: 0, cuts: [[1, "KEY"]], releasedAt: 9, collectors: ["tq"],
                            ...(status === "running" ? { cell: "x = 1", queuedBehind: "tz" } : { endedMs: 8 }), ...(value ? { value, chars: 3, kind: "json" } : {}), ...(image ? { image } : {}) });
    const kept = ({ cell: _c, text: _t, cuts: _u, image: _i, ...rest }) => rest;
    const steps = lighterTables(rows);
    assert.deepEqual(steps.map((s) => s.reason), ["quota-cells-dropped", "quota-images-dropped", "quota-results-dropped"]);
    for (const s of steps) assert.deepEqual(s.rows.map(kept), rows.map(kept), s.reason);
    for (const [i, r] of steps.at(-1).rows.entries()) {
        const was = rows[i];
        if (was.status === "running") { assert.deepEqual({ ...r, cell: was.cell }, was, `row ${i}: a running row loses its code only`); continue; }
        const said = was.value ? AT_POINTER : NOT_KEPT;
        const text = was.text === LONG ? said : was.text;
        assert.equal(r.text, was.image ? (text ? `${text} ${NO_IMAGE}` : NO_IMAGE) : text, `row ${i}`);
        assert.equal("image" in r, false, `row ${i}`);
        assert.equal("cuts" in r, was.text !== LONG, `row ${i}: offsets go with the text they point into`);
    }
    for (const s of steps.slice(1)) assert.deepEqual(lighterTables(s.rows).map((x) => x.reason), s === steps.at(-1) ? [] : ["quota-results-dropped"], `${s.reason}: what it left out is not left out again`);
});

test("a row this version did not write is stored as it was read, at every step", () => {
    const odd = [null, "x", 7, { v: 2, id: "t1", status: "done", text: LONG, image: IMAGE }, { id: "t2", status: "done", text: LONG }];
    const mine = { v: 1, id: "t3", status: "done", delivered: false, text: LONG };
    for (const s of lighterTables([...odd, mine])) assert.deepEqual(s.rows.slice(0, odd.length), odd, s.reason);
    assert.deepEqual(lighterTables(odd), [], "nothing to leave out: no smaller copy");
});

// --- a table an older build stored ---

test("a table stored by an older build is read as it was", async () => {
    const runId = newRun();
    session[`ml_tasks:${runId}`] = [{ v: 1, id: "told", tool: "exec", startedMs: 999_000, leaseMs: 1, expectMs: null, status: "done", result: null, text: LONG, delivered: false, endedMs: 999_500, code: null, image: IMAGE }];
    try {
        await restart(runId);
        const read = nextTurn(runId);
        assert.equal(read.length, 1);
        assert.ok(read[0].text.includes(LONG));
        assert.deepEqual(read[0].images, [IMAGE]);
        assert.equal(read[0].text.includes("not kept"), false);
    } finally { await over(runId); }
});
