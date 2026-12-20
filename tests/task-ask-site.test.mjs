// task-ask-site.test.mjs — a detached task's ask carries its call's `site`, for display only (docs/spec/ASYNC_CALLS.md,
// "Asks from a detached cell"; src/ask-site.ts `askSiteIn`): kept only when the span is a call of the asking member in the
// task's OWN cell code (`TaskAskRun.code`), so a forged span, a span of another cell's code or a run with no hook has none.
// It survives a worker restart on the stored ask, a stored ask written before the field reads back without one, and no
// value the model reads carries it.
//
// The real sw-asks.ts, sw-tasks.ts and sw-runs.ts under a mocked `chrome` with a real session store; the clock is mocked.

import { test, mock } from "node:test";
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
        sync: { get: async (d) => ({ ...(d ?? {}) }), onChanged: { addListener() {} } },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const first = await import("../src/sw/sw-asks.ts");
const { detachTask, dropAllTaskMemory, endTasks, withTasks, taskAction } = await import("../src/sw/sw-tasks.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

const FACTS = { url: "https://api.example/1", effects: { reads: ["network"] } };
const CODE = ["import os", "x = 1", 'r = ml.fetch("https://api.example/1")', "print(r)"].join("\n");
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

/** A run hosting its task asks; `code` is the hook, absent for none. */
function run({ code, runId = `run-site-${++n}`, asks = first } = {}) {
    const events = [];
    const unhost = asks.hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)), ...(code ? { code } : {}) });
    return { runId, seq: 4, events, unhost, asks };
}
/** One running detached python cell, detached from step 4. */
function task(runId) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4,
        ref: { kind: "py", cell: `cell-${++n}`, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: async () => { end({ status: "cancelled", text: "cancelled", result: null }); return { confirmed: true, text: "cancelled" }; }, tail: () => "", tailAbsent: "", settled } });
    return { id, end };
}
/** The ask a call with `site` raises from a fresh task, as its first event keeps it, and the call's card key. */
async function raised(c, site) {
    const t = task(c.runId);
    const p = c.asks.raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id: t.id, arrivedAt: Date.now() }, ...(site === undefined ? {} : { site }) });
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
    const c = run({ code: (seq) => (seq === 4 ? CODE : undefined) });
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch", extra: "no", n: 7 });
        assert.deepEqual(t.ask.site, GOOD);
        assert.deepEqual(Object.keys(t.ask.site).sort(), ["col", "endCol", "endLine", "line"]);
        await settle(c, t);
        assert.deepEqual(taskEvents(c.events).at(-1).ask.site, GOOD, "the settled event keeps it too");
    } finally { c.unhost(); await endTasks(c.runId); }
});

test("the hook is asked for the step the task was detached in, the offset seq its row keeps", async () => {
    const asked = [];
    const c = run({ code: (seq) => { asked.push(seq); return CODE; } });
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch" });
        assert.ok(asked.length > 0 && asked.every((s) => s === 4), `asked for ${asked}`);
        await settle(c, t);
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
        const c = run({ code: () => CODE });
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
    const c = run({ code: (seq) => (seq === 4 ? CODE : OTHER) });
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

test("a task whose hook returns another cell's code never takes a site that fits only the task's own", async () => {
    const c = run({ code: () => OTHER });
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch" });
        assert.equal("site" in t.ask, false);
        await settle(c, t);
    } finally { c.unhost(); await endTasks(c.runId); }
});

// --- no hook, no site ---

test("with no hook there is no site, and the call is asked as it was", async () => {
    const c = run();
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch" });
        assert.ok(t.ask && t.key, "positive control: the card shows");
        assert.equal("site" in t.ask, false);
        await settle(c, t);
    } finally { c.unhost(); await endTasks(c.runId); }
});

test("a hook that returns nothing or a non-string leaves no site, and the call still asks", async () => {
    for (const code of [() => undefined, () => 7]) {
        const c = run({ code });
        try {
            const t = await raised(c, { ...GOOD, call: "ml.fetch" });
            assert.ok(t.key, "the card shows");
            assert.equal("site" in t.ask, false);
            await settle(c, t);
        } finally { c.unhost(); await endTasks(c.runId); }
    }
});

test("a call with no site at all is asked with none, with a hook held", async () => {
    const c = run({ code: () => CODE });
    try {
        const t = await raised(c, undefined);
        assert.equal("site" in t.ask, false);
        await settle(c, t);
    } finally { c.unhost(); await endTasks(c.runId); }
});

// --- across a worker restart ---

test("a stored ask keeps its site on the row, and the restarted worker's settled event carries it", async () => {
    const c = run({ code: () => CODE });
    const t = await raised(c, { ...GOOD, call: "ml.fetch" });
    assert.deepEqual(storedRow(c.runId, t.id).askWaiting.site, GOOD, "the row holds it");
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        const ended = taskEvents(c2.events).at(-1);
        assert.equal(ended.ask.state, "ended");
        assert.deepEqual(ended.ask.site, GOOD);
    } finally { c2.unhost(); await endTasks(c.runId); }
});

test("a stored ask whose site is forged (not four whole numbers) reads back with none", async () => {
    const c = run({ code: () => CODE });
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

// --- upgrade: a stored ask written before the field ---

test("upgrade: a stored ask with no site (the old shape) reads back with no site and no error", async () => {
    const c = run({ code: () => CODE });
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

// --- no value the model reads carries it ---

const SITE_TOKENS = /endCol|endLine|"site"|"line"|"col"/;

test("the model reads no site: ml.current.tasks, the task's list and await answers, and the inbox message", async () => {
    const c = run({ code: () => CODE });
    runInboxes.set(c.runId, { tabId: 1, queue: [] });
    try {
        const t = await raised(c, { ...GOOD, call: "ml.fetch" });
        assert.deepEqual(t.ask.site, GOOD, "positive control: the ask carries the site");
        const current = await withTasks({}, c.runId);
        assert.ok(current.tasks, "positive control: the task shows in ml.current.tasks");
        assert.doesNotMatch(JSON.stringify(current), SITE_TOKENS, "ml.current.tasks");
        for (const op of ["list", "tail"]) {
            const got = await taskAction(c.runId, { op, id: t.id });
            assert.doesNotMatch(JSON.stringify(got), SITE_TOKENS, `task ${op}`);
        }
        await settle(c, t);
        t.end({ status: "done", text: "ok", result: null });
        await flush();
        const done = await taskAction(c.runId, { op: "await", id: t.id });
        assert.doesNotMatch(JSON.stringify(done), SITE_TOKENS, "task await");
        const inbox = runInboxes.get(c.runId).queue;
        assert.doesNotMatch(JSON.stringify(inbox), SITE_TOKENS, "the inbox queue");
    } finally { c.unhost(); runInboxes.delete(c.runId); await endTasks(c.runId); }
});
