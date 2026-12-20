// task-ask-site.test.mjs — a detached task's ask carries its call's `site`, for display only (docs/spec/ASYNC_CALLS.md,
// "Asks from a detached cell"; src/ask-site.ts `askSiteIn`): kept only when the span is a call of the asking member in the
// task's OWN cell code, which the task row keeps (`TaskSpec.cell`, at most 64 KiB of UTF-16 units), so a forged span, a
// span of another cell's code or a task with no cell has none. The row, and so the site, outlives the turn and a worker
// restart; a row stored before the field has no site; and no value the model reads carries the cell or the site.
//
// The real sw-asks.ts, sw-tasks.ts and sw-runs.ts under a mocked `chrome` with a real session store; the clock is mocked.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

const session = {};
let quota = false;   // a write with a task's cell in it is refused, as a full quota refuses it
let failAll = false;   // every write is refused
const setCalls = [];
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: async (m) => (m.type === "PY_TAIL" ? { running: true, text: "" } : m.type === "PY_RESULT" ? { result: null } : {}) },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return structuredClone(Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]]))); },
            set: async (o) => { setCalls.push(Object.keys(o)); if ((failAll && Object.keys(o).some((k) => k.startsWith("ml_tasks:"))) || (quota && JSON.stringify(o).includes(MARKER))) throw new Error("QUOTA_BYTES quota exceeded"); Object.assign(session, structuredClone(o)); },
            remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        sync: { get: async (d) => ({ ...(d ?? {}) }), onChanged: { addListener() {} } },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const first = await import("../src/sw/sw-asks.ts");
const { detachTask, dropAllTaskMemory, endTasks, withTasks, taskAction, hydrateTasks, taskRowsOf, CELL_MAX } = await import("../src/sw/sw-tasks.ts");
const { _setRegistryForTest, _coldRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
_setRegistryForTest([]);   // read: a cold registry stores no cell (below)

const FACTS = { url: "https://api.example/1", effects: { reads: ["network"] } };
const MARKER = "MARKER_CELL_7f3a";
const CODE = ["import os", "x = 1", 'r = ml.fetch("https://api.example/1")', "print(r)", `# ${MARKER}`].join("\n");
const OTHER = ["import os", 'print("nothing here")', "y = 2", 'q = ml.fetch("https://api.example/1")'].join("\n");
/** The span of `needle` on its line in `code`, as a site of the member `call`. */
function spanOf(code, needle, call = "ml.fetch") {
    const lines = code.split("\n");
    const line = lines.findIndex((l) => l.includes(needle));
    const col = lines[line].indexOf(needle);
    return { line: line + 1, col, endLine: line + 1, endCol: col + needle.length, call };
}
const CALL = 'ml.fetch("https://api.example/1")';
const GOOD = { line: 3, col: 4, endLine: 3, endCol: 4 + CALL.length };
let n = 0;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
const taskEvents = (events) => events.filter((e) => e.kind === "agent-task-ask");
const storedRow = (runId, id) => (session[`ml_tasks:${runId}`] ?? []).find((r) => r.id === id);

/** A run hosting its task asks. */
function run({ runId = `run-site-${++n}`, asks = first } = {}) {
    const events = [];
    const unhost = asks.hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)) });
    return { runId, seq: 4, events, unhost, asks };
}
/** One running detached python cell, detached from step 4; `cell` is its code as the executor hands it (none when undefined). */
function task(runId, cell) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4, what: "import os", ...(cell !== undefined ? { cell } : {}),
        ref: { kind: "py", cell: `cell-${++n}`, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: async () => { end({ status: "cancelled", text: "cancelled", result: null }); return { confirmed: true, text: "cancelled" }; }, tail: () => "", tailAbsent: "", settled } });
    return { id, end };
}
/** The ask a call with `site` raises from a fresh task, as its first event keeps it, and the call's card key. */
async function raised(c, site, cell = CODE, t = task(c.runId, cell), asks = c.asks) {
    const p = asks.raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id: t.id, arrivedAt: Date.now() }, ...(site === undefined ? {} : { site }) });
    await flush();
    const ev = taskEvents(c.events).filter((e) => e.ask.state === "pending").at(-1);
    return { ...t, p, ask: ev?.ask, key: keysOf(c.runId)[0] };
}
const settle = async (c, t) => { resolveApproval(t.key, { approved: false, source: "user" }); await t.p; await flush(); };
let workers = 0;
async function restart(c) {
    for (const k of keysOf(c.runId)) pendingApprovals.delete(k);
    dropAllTaskMemory();
    return import(`../src/sw/sw-asks.ts?worker=${++workers}`);
}

// --- the site is kept, and is exactly the span ---

test("a call's site on the task's own cell code is on the ask: the four numbers, nothing the cell added", async () => {
    const c = run();
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch", extra: "no", n: 7 });
        assert.deepEqual(t.ask.site, GOOD);
        assert.deepEqual(Object.keys(t.ask.site).sort(), ["col", "endCol", "endLine", "line"]);
        await settle(c, t);
        assert.deepEqual(taskEvents(c.events).at(-1).ask.site, GOOD, "the settled event keeps it too");
    } finally { c.unhost(); await endTasks(c.runId); }
});

// --- a forged site is dropped ---

const SITE = { ...GOOD, call: "ml.fetch" };
const FORGED = {
    "past the last line": { ...SITE, line: 9, endLine: 9 },
    "past the end of its line": { ...SITE, endCol: 999 },
    "a negative line": { ...SITE, line: -1 },
    "a negative column": { ...SITE, col: -1 },
    "a fractional line": { ...SITE, line: 3.5 },
    "a fractional column": { ...SITE, col: 4.5 },
    "a string number": { ...SITE, line: "3" },
    "the end before the start": { ...SITE, endCol: 2 },
    "a span on text that is not the call": { ...SITE, col: 0, endCol: 3 },
    "another member's name": { ...SITE, call: "ml.table" },
    "no call named": { ...GOOD },
    "an array": [3, 4, 3, 40],
    "a string": "3:4",
};
for (const [what, site] of Object.entries(FORGED)) {
    test(`a forged site is dropped: ${what}`, async () => {
        const c = run();
        try {
            const t = await raised(c, site);
            assert.ok(t.ask && t.key, "positive control: the ask was raised and its card shows");
            assert.equal("site" in t.ask, false, "no site on the ask");
            assert.doesNotMatch(JSON.stringify(taskEvents(c.events)), /endCol/, "none on any event");
            await settle(c, t);
        } finally { c.unhost(); await endTasks(c.runId); }
    });
}

test("a site that is a call in a DIFFERENT cell's code is dropped: the check is against this task's own code", async () => {
    const c = run();
    try {
        const elsewhere = spanOf(OTHER, CALL);
        assert.notDeepEqual({ ...elsewhere, call: undefined }, { ...GOOD, call: undefined }, "positive control: the spans differ");
        const t = await raised(c, elsewhere);
        assert.equal("site" in t.ask, false);
        await settle(c, t);
        const own = await raised(c, { ...GOOD, call: "ml.fetch" });
        assert.deepEqual(own.ask.site, GOOD, "positive control: its own call's span is kept");
        await settle(c, own);
    } finally { c.unhost(); await endTasks(c.runId); }
});

test("a task whose cell is another cell's code never takes a site that fits only the task's own", async () => {
    const c = run();
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch" }, OTHER);
        assert.equal("site" in t.ask, false);
        await settle(c, t);
    } finally { c.unhost(); await endTasks(c.runId); }
});

// --- no cell, no site ---

test("a task detached with no cell (any other executor) has no site, and the call is asked as it was", async () => {
    const c = run();
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch" }, undefined, task(c.runId));
        assert.ok(t.ask && t.key, "positive control: the card shows");
        assert.equal("site" in t.ask, false);
        assert.equal("cell" in taskRowsOf(c.runId).find((r) => r.id === t.id), false, "no cell on its row");
        await settle(c, t);
    } finally { c.unhost(); await endTasks(c.runId); }
});

test("a cell that is not a string is dropped at detach: no site, no cell on the row", async () => {
    for (const bad of [7, { x: 1 }, ["a"], null]) {
        const c = run();
        try {
            const t = await raised(c, { ...GOOD, call: "ml.fetch" }, bad);
            assert.ok(t.key, "the card shows");
            assert.equal("site" in t.ask, false);
            assert.equal("cell" in taskRowsOf(c.runId).find((r) => r.id === t.id), false);
            await settle(c, t);
        } finally { c.unhost(); await endTasks(c.runId); }
    }
});

test("a call with no site at all is asked with none, with a cell held", async () => {
    const c = run();
    try {
        const t = await raised(c, undefined);
        assert.equal("site" in t.ask, false);
        await settle(c, t);
    } finally { c.unhost(); await endTasks(c.runId); }
});

// --- the cap: 64 KiB of UTF-16 code units ---

/** CODE padded with a comment line to exactly `len` UTF-16 units. */
const padded = (len) => CODE + "\n#" + "x".repeat(len - CODE.length - 2);

test("a cell of exactly CELL_MAX units is kept and its site shows; one unit more is dropped, with its site", async () => {
    assert.equal(CELL_MAX, 65536);
    const c = run();
    try {
        const at = await raised(c, { ...GOOD, call: "ml.fetch" }, padded(CELL_MAX));
        assert.deepEqual(at.ask.site, GOOD, "at the cap");
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === at.id).cell.length, CELL_MAX);
        await settle(c, at);
        const over = await raised(c, { ...GOOD, call: "ml.fetch" }, padded(CELL_MAX + 1));
        assert.ok(over.key, "the card shows");
        assert.equal("site" in over.ask, false, "over the cap");
        assert.equal("cell" in taskRowsOf(c.runId).find((r) => r.id === over.id), false, "no cell kept on the row");
        await settle(c, over);
    } finally { c.unhost(); await endTasks(c.runId); }
});

// --- across a later turn ---

test("a task detached in turn 1 raises an ask after the run's host was set again for turn 2: the site shows", async () => {
    const c = run();
    const t = task(c.runId, CODE);
    c.unhost();
    const c2 = run({ runId: c.runId });
    try {
        const r = await raised(c2, { ...GOOD, call: "ml.fetch" }, CODE, t);
        assert.deepEqual(r.ask.site, GOOD);
        await settle(c2, r);
    } finally { c2.unhost(); await endTasks(c.runId); }
});

// --- across a worker restart ---

test("a stored ask keeps its site on the row, and the restarted worker's settled event carries it", async () => {
    const c = run();
    const t = await raised(c, { ...GOOD, call: "ml.fetch" });
    assert.deepEqual(storedRow(c.runId, t.id).askWaiting.site, GOOD, "the row holds it");
    assert.equal(storedRow(c.runId, t.id).cell, CODE, "and the cell it was checked against");
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        const ended = taskEvents(c2.events).at(-1);
        assert.equal(ended.ask.state, "ended");
        assert.deepEqual(ended.ask.site, GOOD);
    } finally { c2.unhost(); await endTasks(c.runId); }
});

/** The task of `c` read back by a restarted worker, its stored ask settled, and a NEW ask raised from it with `site`. */
async function afterRestart(c, t, site) {
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    await hydrateTasks(c.runId);
    await W.sweepTaskAsks(c.runId);
    const r = await raised(c2, site, undefined, t, W);
    return { c2, r };
}

test("after the task is read back from its stored row, a new ask from it carries the site", async () => {
    const c = run();
    const t = await raised(c, { ...GOOD, call: "ml.fetch" });
    const { c2, r } = await afterRestart(c, t, { ...GOOD, call: "ml.fetch" });
    try {
        assert.ok(r.ask && r.ask.id !== t.ask.id, "positive control: a new ask showing");
        assert.deepEqual(r.ask.site, GOOD);
        await settle(c2, r);
    } finally { c2.unhost(); await endTasks(c.runId); }
});

test("a stored ask whose site is forged (not four whole numbers) reads back with none", async () => {
    const c = run();
    const t = await raised(c, { ...GOOD, call: "ml.fetch" });
    storedRow(c.runId, t.id).askWaiting.site = { line: "3", col: -4, endLine: 3, endCol: 1e9, extra: "x" };
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        const ended = taskEvents(c2.events).at(-1);
        assert.equal(ended.ask.state, "ended");
        assert.equal("site" in ended.ask, false);
    } finally { c2.unhost(); await endTasks(c.runId); }
});

// --- upgrade: a row and an ask written before the fields ---

test("upgrade: a stored ask with no site (the old shape) reads back with no site and no error", async () => {
    const c = run();
    const t = await raised(c, undefined);
    const stored = storedRow(c.runId, t.id).askWaiting;
    assert.equal("site" in stored, false, "fixture: the old shape has no site key");
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        const ended = taskEvents(c2.events).at(-1);
        assert.equal(ended.ask.state, "ended");
        assert.equal("site" in ended.ask, false);
        assert.equal(ended.ask.id, stored.id);
    } finally { c2.unhost(); await endTasks(c.runId); }
});

test("upgrade: a stored task row with no cell hydrates, and its new asks carry no site, with no error", async () => {
    const c = run();
    const t = await raised(c, { ...GOOD, call: "ml.fetch" });
    delete storedRow(c.runId, t.id).cell;
    const { c2, r } = await afterRestart(c, t, { ...GOOD, call: "ml.fetch" });
    try {
        assert.ok(r.key, "positive control: the card shows");
        assert.equal("site" in r.ask, false);
        assert.equal("cell" in taskRowsOf(c.runId).find((x) => x.id === t.id), false);
        await settle(c2, r);
    } finally { c2.unhost(); await endTasks(c.runId); }
});

test("a forged stored cell (another cell's code) drops a site that fits only the original; askSiteIn decides", async () => {
    const c = run();
    const t = await raised(c, { ...GOOD, call: "ml.fetch" });
    storedRow(c.runId, t.id).cell = OTHER;
    const { c2, r } = await afterRestart(c, t, { ...GOOD, call: "ml.fetch" });
    try {
        assert.ok(r.key, "positive control: the card shows");
        assert.equal("site" in r.ask, false);
        await settle(c2, r);
    } finally { c2.unhost(); await endTasks(c.runId); }
});

test("a stored cell that is not a string, or is over the cap, is dropped when the row is read back", async () => {
    for (const bad of [7, { a: 1 }, "x".repeat(CELL_MAX + 1)]) {
        const c = run();
        const t = await raised(c, { ...GOOD, call: "ml.fetch" });
        storedRow(c.runId, t.id).cell = bad;
        const { c2, r } = await afterRestart(c, t, { ...GOOD, call: "ml.fetch" });
        try {
            assert.equal("site" in r.ask, false);
            assert.equal("cell" in taskRowsOf(c.runId).find((x) => x.id === t.id), false);
            await settle(c2, r);
        } finally { c2.unhost(); await endTasks(c.runId); }
    }
});

// --- no value the model reads carries it ---

const SITE_TOKENS = /endCol|endLine|"site"|"line"|"col"/;

test("the model reads no site and no cell: ml.current.tasks, the task's list and await answers, and the inbox message", async () => {
    const c = run();
    runInboxes.set(c.runId, { tabId: 1, queue: [] });
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch" });
        assert.deepEqual(t.ask.site, GOOD, "positive control: the ask carries the site");
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).cell, CODE, "positive control: the row holds the cell");
        const current = await withTasks({}, c.runId);
        assert.ok(current.tasks, "positive control: the task shows in ml.current.tasks");
        assert.doesNotMatch(JSON.stringify(current), SITE_TOKENS, "ml.current.tasks");
        assert.equal(JSON.stringify(current).includes(MARKER), false, "ml.current.tasks carries no cell");
        assert.equal(JSON.stringify(current).includes("ml.fetch"), false, "nor any of its code");
        for (const op of ["list", "tail"]) {
            const got = JSON.stringify(await taskAction(c.runId, { op, id: t.id }));
            assert.doesNotMatch(got, SITE_TOKENS, `task ${op}`);
            assert.equal(got.includes(MARKER), false, `task ${op} carries no cell`);
        }
        await settle(c, t);
        await flush();
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).summary, "import os", "the summary line is the cell's first line, as before");
        t.end({ status: "done", text: "ok", result: null });
        await flush();
        const done = JSON.stringify(await taskAction(c.runId, { op: "await", id: t.id }));
        assert.doesNotMatch(done, SITE_TOKENS, "task await");
        assert.equal(done.includes(MARKER), false, "task await carries no cell");
        const inbox = JSON.stringify(runInboxes.get(c.runId).queue);
        assert.doesNotMatch(inbox, SITE_TOKENS, "the inbox queue");
        assert.equal(inbox.includes(MARKER), false, "the inbox carries no cell");
    } finally { c.unhost(); runInboxes.delete(c.runId); await endTasks(c.runId); }
});

// --- the cell is stored only while the task runs ---

test("an ended python_exec row is stored with no cell; a running one has it", async () => {
    const c = run();
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch" });
        assert.equal(storedRow(c.runId, t.id).cell, CODE, "running: stored");
        await settle(c, t);
        t.end({ status: "done", text: "ok", result: null });
        await flush();
        assert.equal(storedRow(c.runId, t.id).status, "done", "positive control: the row ended");
        assert.equal("cell" in storedRow(c.runId, t.id), false, "ended: no cell stored");
    } finally { c.unhost(); await endTasks(c.runId); }
});

test("an ask waiting when its task ended keeps its stored site across hydrateTasks, and settles with it", async () => {
    const c = run();
    const t = await raised(c, { ...GOOD, call: "ml.fetch" });
    const row = storedRow(c.runId, t.id);
    row.status = "done"; row.endedMs = Date.now(); row.delivered = false; row.text = "ok"; delete row.cell;   // fixture: ended with its ask still on the row
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await hydrateTasks(c.runId);
        await W.sweepTaskAsks(c.runId);
        const ended = taskEvents(c2.events).at(-1);
        assert.equal(ended.ask.state, "ended");
        assert.deepEqual(ended.ask.site, GOOD);
    } finally { c2.unhost(); await endTasks(c.runId); }
});

// --- storage refuses the write: the cells go, the table stays ---

const logOf = async (runId) => { await new Promise((r) => setImmediate(r)); return runLog.forRun(runId); };

test("a refused write is retried without the cells: current statuses stored, no cell, a quota-cells-dropped line", async () => {
    const c = run();
    try {
        const t = task(c.runId, CODE);
        const other = task(c.runId, CODE);
        await flush();
        assert.equal(storedRow(c.runId, t.id).cell, CODE, "positive control: stored with its cell");
        quota = true;
        t.end({ status: "done", text: "ok", result: null });
        await flush();
        assert.equal(storedRow(c.runId, t.id).status, "done", "the retry stored the current status");
        assert.equal(storedRow(c.runId, other.id).status, "running");
        for (const r of session[`ml_tasks:${c.runId}`]) assert.equal("cell" in r, false, `row ${r.id} has no cell`);
        const log = await logOf(c.runId);
        assert.ok(log.some((r) => r.subsystem === "task" && r.kind === "persist-failed" && r.reason === "quota-cells-dropped" && r.level === "warn"), JSON.stringify(log.map((r) => r.reason)));
        assert.equal(log.some((r) => r.reason === "write"), false, "no write failure: the retry held");
    } finally { quota = false; failAll = false; c.unhost(); await endTasks(c.runId); }
});

test("a refused write of a running row leaves the stored table with no cell on any row", async () => {
    const c = run();
    try {
        const a = task(c.runId, CODE);
        await flush();
        quota = true;
        const b = task(c.runId, CODE);
        await flush();
        for (const r of session[`ml_tasks:${c.runId}`]) assert.equal("cell" in r, false, `row ${r.id} stored without its cell`);
        assert.deepEqual(session[`ml_tasks:${c.runId}`].map((r) => r.id).sort(), [a.id, b.id].sort(), "every row is there");
        const log = await logOf(c.runId);
        assert.ok(log.some((r) => r.reason === "quota-cells-dropped"));
    } finally { quota = false; failAll = false; c.unhost(); await endTasks(c.runId); }
});

test("when both attempts fail, persist-failed with reason write is logged and memory is unchanged", async () => {
    const c = run();
    try {
        const a = task(c.runId, CODE);
        await flush();
        failAll = true;
        const b = task(c.runId, CODE);
        for (let k = 0; k < 5; k++) await flush();
        const log = await logOf(c.runId);
        assert.ok(log.some((r) => r.kind === "persist-failed" && r.reason === "write"), "the existing failure line: " + JSON.stringify(log));
        assert.equal(log.some((r) => r.reason === "quota-cells-dropped"), false, "the retry did not hold, so no cells-dropped line");
        const mem = taskRowsOf(c.runId);
        assert.deepEqual(mem.map((r) => r.id).sort(), [a.id, b.id].sort());
        assert.equal(mem.find((r) => r.id === b.id).cell, CODE, "memory still holds the cell");
        assert.equal(mem.find((r) => r.id === a.id).status, "running");
    } finally { quota = false; failAll = false; c.unhost(); await endTasks(c.runId); }
});

test("a later persist that succeeds writes the cell again for a running row", async () => {
    const c = run();
    try {
        const a = task(c.runId, CODE);
        await flush();
        quota = true;
        const b = task(c.runId, CODE);
        await flush();
        assert.equal("cell" in storedRow(c.runId, a.id), false, "positive control: stripped");
        quota = false;
        task(c.runId, CODE);
        await flush();
        assert.equal(storedRow(c.runId, a.id).cell, CODE, "a running row has its cell back");
        assert.equal(storedRow(c.runId, b.id).cell, CODE);
    } finally { quota = false; failAll = false; c.unhost(); await endTasks(c.runId); }
});

test("a refused write's retry stands down when a later write for the run has begun: the newer table stays, cells and all", async () => {
    const c = run();
    try {
        const a = task(c.runId, CODE);
        await flush();
        // Two writes in one tick: the first is refused (its retry is still to come), the second is begun and holds.
        quota = true;
        const b = task(c.runId, CODE);
        quota = false;
        const d = task(c.runId, CODE);
        await flush();
        const stored = session[`ml_tasks:${c.runId}`];
        assert.deepEqual(stored.map((r) => r.id).sort(), [a.id, b.id, d.id].sort(), "the newer table, with the task the refused write did not know");
        for (const r of stored) assert.equal(r.cell, CODE, `row ${r.id} keeps its cell: no stripped retry wrote over it`);
        const log = await logOf(c.runId);
        assert.equal(log.some((r) => r.reason === "quota-cells-dropped"), false, "the stale retry did not run");
    } finally { quota = false; failAll = false; c.unhost(); await endTasks(c.runId); }
});

test("an ask raised after a hydrate from the stripped table has no site and no error", async () => {
    const c = run();
    const t = task(c.runId, CODE);
    await flush();
    quota = true;
    const other = task(c.runId, CODE);
    await flush();
    quota = false;
    assert.equal("cell" in storedRow(c.runId, t.id), false, "positive control: stripped");
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    await hydrateTasks(c.runId);
    try {
        const r = await raised(c2, { ...GOOD, call: "ml.fetch" }, undefined, t, W);
        assert.ok(r.key, "the card shows");
        assert.equal("site" in r.ask, false);
        assert.ok(other.id, "the second task exists");
        await settle(c2, r);
    } finally { quota = false; failAll = false; c2.unhost(); await endTasks(c.runId); }
});

// --- a cell holding a registered value is never stored ---

const VALUE = "REALSECRET-4b1d-77";
const SECRET_CELL = `token = "${VALUE}"\nr = ml.fetch("https://api.example/1")\nprint(r)`;

test("a cell holding a registered value: no cell and no value in the stored JSON, and its ask carries no site", async () => {
    _setRegistryForTest([{ name: "PLUG_PASSWORD", value: VALUE }]);
    const c = run();
    try {
        // The offsets would be computed on the raw cell and boxed in a drawn copy whose length may differ, so none at all.
        const t = await raised(c, spanOf(SECRET_CELL, CALL), SECRET_CELL);
        assert.equal(t.ask.site, undefined, "no site for a cell holding a registered value, even with the call's span exact");
        await flush();
        assert.equal("cell" in storedRow(c.runId, t.id), false, "no cell stored");
        assert.equal(JSON.stringify(session).includes(VALUE), false, "the value is nowhere in storage");
        await settle(c, t);
        assert.equal(JSON.stringify(session).includes(VALUE), false, "nor after the ask settles");
    } finally { _setRegistryForTest([]); c.unhost(); await endTasks(c.runId); }
});

test("a cell with no registered value in it is stored as before, with a registry that holds others", async () => {
    _setRegistryForTest([{ name: "PLUG_PASSWORD", value: VALUE }]);
    const c = run();
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch" });
        await flush();
        assert.equal(storedRow(c.runId, t.id).cell, CODE);
        await settle(c, t);
    } finally { _setRegistryForTest([]); c.unhost(); await endTasks(c.runId); }
});

test("a registry not read yet stores no cell (fail closed), and once it is read the cell is stored and the site kept", async () => {
    _coldRegistryForTest();
    const c = run();
    try {
        const t = task(c.runId, CODE);
        assert.equal("cell" in taskRowsOf(c.runId).find((r) => r.id === t.id), false, "nothing stored while the registry is cold");
        _setRegistryForTest([]);
        assert.equal(taskRowsOf(c.runId).find((r) => r.id === t.id).cell, CODE, "positive control: stored once the registry is read");
        const r = await raised(c, { ...GOOD, call: "ml.fetch" }, CODE, t);
        assert.deepEqual(r.ask.site, GOOD);
        await settle(c, r);
    } finally { _setRegistryForTest([]); c.unhost(); await endTasks(c.runId); }
});

test("an ask raised while the registry is not read yet carries no site, and one raised once it is read does", async () => {
    _coldRegistryForTest();
    const c = run();
    try {
        const t = task(c.runId, CODE);
        const cold = await raised(c, { ...GOOD, call: "ml.fetch" }, CODE, t);
        assert.equal(cold.ask.site, undefined, "a cold registry cannot say the cell holds no registered value");
        await settle(c, cold);
        _setRegistryForTest([]);
        const read = await raised(c, { ...GOOD, call: "ml.fetch" }, CODE, t);
        assert.deepEqual(read.ask.site, GOOD, "positive control: read, the same call's site is kept");
        await settle(c, read);
    } finally { _setRegistryForTest([]); c.unhost(); await endTasks(c.runId); }
});
