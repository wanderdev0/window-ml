// redteam-task-ask-runlog-model-view.test.mjs — the failing-first row for the task-ask `ended` run-log record's
// taskEnd: `ml.current.log` (currentLogRecords) carries no taskEnd value. The raw record a person reads keeps
// `detail { kind, end, ask }`; the model's view of it drops both `end` and `ask` (`MODEL_WITHHELD`)
// (coordinator ruling, 2026-12-19: the code gives; the run-log section of docs/spec/ASYNC_CALLS.md is amended to
// say the model's view drops `end`).
//
// The real sw-asks.ts, sw-tasks.ts and sw-run-log.ts under a mocked `chrome` with a real session store; the clock
// is mocked. Red on d4092530: currentLogRecords returns detail { kind: "fetch", end: "ask-lost" }.

import { test, mock } from "node:test";
import assert from "node:assert/strict";

const T0 = 1_000_000;

let tailAnswer = { running: true, text: "" };
const session = {};
globalThis.chrome = {
    runtime: { id: "test", onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}`,
        sendMessage: async (m) => (m.type === "PY_TAIL" ? (typeof tailAnswer === "function" ? tailAnswer(m) : tailAnswer) : m.type === "PY_RESULT" ? { result: null } : {}) },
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

mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });

const first = await import("../src/sw/sw-asks.ts");
const { hostTaskAsks, raiseAsk } = first;
const { detachTask, dropAllTaskMemory, endTasks } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { runLog } = await import("../src/sw/sw-run-log.ts");
const { currentLogRecords } = await import("../src/agent/current-context.ts");

const FACTS = { url: "https://api.example/data", effects: { reads: ["network"] } };
let n = 0;
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const tick = () => new Promise((r) => setImmediate(r));
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));
const logOf = async (runId) => { await tick(); return runLog.forRun(runId); };

/** A run hosting its task asks. */
function run({ runId = `run-rtlog-mv-${++n}`, asks = first } = {}) {
    const events = [];
    const unhost = asks.hostTaskAsks({ runId, routing: "ui", emit: (ev) => events.push(structuredClone(ev)) });
    return { runId, seq: 4, events, unhost, asks };
}
/** One running detached python_exec task whose cell survives a worker restart (PY_TAIL says it runs). */
function task(runId) {
    let end;
    const settled = new Promise((r) => { end = r; });
    const id = detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step: 4,
        ref: { kind: "py", cell: `cell-${++n}`, capMs: 3_600_000 },
        exec: { pageBound: false, turnBound: false, cancel: async () => { end({ status: "cancelled", text: "cancelled", result: null }); return { confirmed: true, text: "cancelled" }; }, tail: () => "", tailAbsent: "", settled } });
    return { id, end };
}
let workers = 0;
/** The worker is evicted: its memory goes, the session store stays. Resolves the new worker's sw-asks.ts. */
async function restart(c) {
    for (const k of keysOf(c.runId)) pendingApprovals.delete(k);
    dropAllTaskMemory();
    return import(`../src/sw/sw-asks.ts?worker=${++workers}`);
}

// --- the finding: taskEnd in a model-read record ---

test("taskEnd reaches no model surface: a stored ask settled ended carries no taskEnd value into the model's ml.current.log records", async () => {
    tailAnswer = { running: true, text: "" };
    const c = run();
    const t = task(c.runId);
    const p = raiseAsk(c.runId, c.seq, { kind: "fetch", consumer: "fetch", facts: FACTS, task: { id: t.id, arrivedAt: Date.now() } });
    await flush();
    assert.equal(keysOf(c.runId).length, 1, "positive control: its card showed");
    const askId = c.events.filter((e) => e.kind === "agent-task-ask").at(-1)?.ask?.id;
    assert.match(askId ?? "", /^a[0-9a-f]{24}$/, "positive control: the raised ask carried its worker id");
    const W = await restart(c);
    const c2 = run({ runId: c.runId, asks: W });
    try {
        await W.sweepTaskAsks(c2.runId);
        const raw = await logOf(c.runId);
        assert.equal(raw.length, 1, "positive control: the sweep wrote one record");
        assert.deepEqual(raw[0].detail, { kind: "fetch", end: "ask-lost", ask: askId }, "positive control: the raw record a person reads keeps the end and the ask id");
        const model = currentLogRecords(raw);
        assert.equal(model.length, 1, "positive control: the model gets the ended record");
        assert.equal(model[0].kind, "task-ask");
        assert.equal(model[0].reason, "ended");
        assert.doesNotMatch(JSON.stringify(model), /ask-lost|restart|finished|cancelled|page-left|run-ended|taskEnd|"end"|"ask"/,
            "the model's ml.current.log record carries no taskEnd value (ASYNC_CALLS.md: taskEnd reaches the card and the export only; row 32: taskEnd reaches no model surface)");
        assert.equal(JSON.stringify(model).includes(askId), false, "nor does the model's view carry the ask id");
    } finally { c2.unhost(); await endTasks(c.runId); }
});
