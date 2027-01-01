// detached-ask-moves.test.mjs — a step ask still waiting when its cell detaches moves to the task's asks
// (docs/spec/ASYNC_CALLS.md, "What a detached cell can still ask for", (A)): the same ask id goes on waiting as the
// task's, its five minutes counted from the call's arrival, the step's copy settles `moved`, and what decides a task's
// ask (a policy, `on_ask`, the run's 8 waiting) decides it at the move.
//
// Two harnesses, as tests/redteam-moved-asks.test.mjs uses (its helpers are copied here, not imported: node:test cannot
// import one test file from another without running its tests twice).
//  - The built worker in node:vm (tests/ml-wire-harness.mjs `wireRun`): a python_exec cell held past its 30 ms lease,
//    with fetch calls waiting on the running step's ask from before the lease.
//  - The real sw-asks / sw-tasks / sw-consent / sw-policies modules under a mocked `chrome`, for what needs a clock, a
//    policy, a task row with an `on_ask` option or several tasks of one run (no tool sets `on_ask` on a detach yet, so
//    that row calls `detachTask` itself).
// What tests/redteam-moved-asks.test.mjs already holds is not repeated: a page sender, the step's seq alone, another task
// or run, a page-built run, coverage, a failed move, the same id answered twice and `persist`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the imports below
import { wireRun, wireCall, OFFSCREEN, SITE } from "./ml-wire-harness.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 60000 };
const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(10); } return true; };
const OTHER = "https://other.example/data.json";
const OTHER2 = "https://other.example/two.json";
const OTHER3 = "https://other.example/three.json";
const FIVE_MIN = 5 * 60_000;

// ===== the built worker in node:vm =====

/** The latest copy of one ask id in the step asks (`agent-step` events). */
function stepAsk(run, id) {
    let last;
    for (const e of run.events) if (e.kind === "agent-step") for (const a of e.asks ?? []) if (a.id === id) last = a;
    return last;
}
/** Every copy of one ask id in the step asks, in order. */
const stepStates = (run, id) => run.events.filter((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.id === id)).map((e) => e.asks.find((a) => a.id === id).state);
/** The latest copy of one ask id in the task asks (`agent-task-ask` events). */
function taskAsk(run, id) {
    let last;
    for (const e of run.events) if (e.kind === "agent-task-ask" && e.ask?.id === id) last = e.ask;
    return last;
}
/** The states one ask id was sent through in the task asks, in order. */
const taskStates = (run, id) => run.events.filter((e) => e.kind === "agent-task-ask" && e.ask.id === id).map((e) => e.ask.state);
/** The ids of the fetch asks the cell raised on its step, in raise order (each once). */
function earlyAskIds(run) {
    const ids = [];
    for (const e of run.events) if (e.kind === "agent-step") for (const a of e.asks ?? []) if (a.kind === "fetch" && !ids.includes(a.id)) ids.push(a.id);
    return ids;
}
/** The step event's seq the ask was raised under. */
const events0 = (run) => run.events.find((e) => e.kind === "agent-step")?.id;
const stepSeqOf = (run, id) => run.events.find((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.id === id))?.seq;
const answer = (bg, payload, sender) => { void bg.send({ type: "SET_APPROVAL", payload }, sender); };
const fetchCount = (bg, url = OTHER) => bg.calls.filter((c) => c.url === url).length;

/**
 * A worker-built run whose python_exec cell outruns its 30 ms lease and stays open, with one fetch ask per URL of
 * `o.urls` (default one) waiting on the step from before the lease (Python's `asyncio.gather` raises several at once).
 * @param o `urls`: the early fetches; `hold`: keep the turn live (the model's final answer waits for `release`);
 *   `beforeStart(run, wire, bg)`: runs in the cell once the asks wait, before PY_STARTED; `idb`: keep the session so a
 *   second worker can read it; `config`; `pyAnswer`: the cell's result
 * @returns the run, with `events`, `early` (each early call's outcome promise), `release`, `taskAsks()` and `cell` (the PY_RUN's cell id)
 */
async function askRun(o = {}) {
    let release;
    const held = new Promise((r) => { release = r; });
    let turnHeld; const turnOpen = new Promise((r) => { turnHeld = r; });
    let first, bgOf;
    const events = [];
    const urls = o.urls ?? [OTHER];
    const early = [];
    const calls = [{ name: "python_exec", args: { code: "await long_job()", expect_ms: 30 } }];
    const self = { events, early };
    const r = await wireRun(async (wire, bg, msg) => {
        bgOf = bg;
        if (first) return;
        first = wire;
        self.cell = msg.cell;
        for (const u of urls) early.push(wireCall(bg, wire, "fetch", [u]));
        if (urls.length) await until(() => earlyAskIds(self).length === urls.length && events.some((e) => e.kind === "agent-step" && (e.asks ?? []).filter((a) => a.state === "pending").length >= 1));
        await o.beforeStart?.(self, wire, bg);
        void bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });   // never answered
        await held;
    }, {
        calls, openTabs: [SITE], bodies: { [OTHER]: '{"n":42}', [OTHER2]: '{"n":2}', [OTHER3]: '{"n":3}', [SITE.url]: "the report" },
        ...(o.idb ? { idb: o.idb, keep: true } : {}),
        configExtra: { ...ON, ...(o.config ?? {}) },
        ...(o.hold ? { beforeModel: async (n) => { if (n >= calls.length) await turnOpen; } } : {}),
        ...(o.pyAnswer ? { pyAnswer: o.pyAnswer } : {}),
        onEvent: (e) => { events.push(e); },
    });
    return Object.assign(self, r, {
        get first() { return first; },
        release: () => { release(); turnHeld(); },
        releaseTurn: () => turnHeld(),
        taskAsks: () => events.filter((e) => e.kind === "agent-task-ask"),
        turnLive: () => r.bg.context.__mlRunStateForTest().controllers.includes(r.hash),
    });
}

/** Wait for the first early step ask to show in the task deck, or fail naming what it did instead. */
async function inDeck(run, nth = 0) {
    const ids = earlyAskIds(run);
    const id = ids[nth];
    assert.ok(id, `the early fetch call raised a step ask (ids ${JSON.stringify(ids)})`);
    await until(() => ["pending", "allowed", "denied"].includes(taskAsk(run, id)?.state), 4000).catch(() => {
        assert.fail(`ask ${id} did not reach the task deck: step ${JSON.stringify(stepAsk(run, id))}; task asks ${JSON.stringify(run.taskAsks().map((e) => e.ask))}`);
    });
    return { id, ask: taskAsk(run, id), seq: taskAsk(run, id).task.seq };
}
async function finish(run) {
    try { run.release(); } catch { /* released */ }
    await run.bg.context.__mlCancelAllRunsForTest();
}
const taskRows = async (run) => (await run.bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data?.rows ?? [];

// --- the move: the same ask, the deck's card, answered before and after ---

test("move 1: an Approve after the move runs the call once; the step's copy is `moved`, the deck's copy goes pending then allowed under the same id", T, async () => {
    const run = await askRun();
    try {
        const { id, seq, ask } = await inDeck(run);
        assert.equal(ask.state, "pending");
        assert.equal(stepAsk(run, id).state, "moved", "the step's copy settled moved");
        assert.deepEqual(stepStates(run, id).slice(0, 1), ["pending"], "it was pending on the step first");
        assert.equal(fetchCount(run.bg), 0, "nothing ran before an answer");
        answer(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early[0];
        assert.equal(r.error, undefined, JSON.stringify(r));
        await sleep(40);
        assert.equal(fetchCount(run.bg), 1, "the call ran once");
        assert.deepEqual(taskStates(run, id), ["pending", "allowed"]);
        assert.equal(stepAsk(run, id).state, "moved", "the step's copy stays moved");
    } finally { await finish(run); }
});

test("move 2: an Approve before the detach settles the ask on the step: the call runs once and nothing moves", T, async () => {
    let id;
    const run = await askRun({
        beforeStart: async (self, _wire, bg) => {
            id = earlyAskIds(self)[0];
            answer(bg, { runId: events0(self), seq: stepSeqOf(self, id), ask: id, decision: true });
            await until(() => stepAsk(self, id)?.state === "allowed");
        },
    });
    try {
        const r = await run.early[0];
        assert.equal(r.error, undefined, JSON.stringify([r, run.events.filter((e) => e.kind === "agent-step").map((e) => [e.seq, (e.asks ?? []).map((a) => a.state)])]));
        await until(() => run.taskAsks().length >= 0 && run.first);
        await sleep(100);
        assert.equal(fetchCount(run.bg), 1, "the call ran once");
        assert.equal(stepAsk(run, id).state, "allowed", "the step's copy is the answer, not moved");
        assert.deepEqual(run.taskAsks().filter((e) => e.ask.id === id), [], "no task ask was ever raised for it");
        assert.ok(!stepStates(run, id).includes("moved"));
    } finally { await finish(run); }
});

test("move 3: a Deny after the move refuses the call, which never runs; the deck's copy settles denied under the same id", T, async () => {
    const run = await askRun();
    try {
        const { id, seq } = await inDeck(run);
        answer(run.bg, { runId: run.hash, seq, ask: id, decision: false, feedback: "not that one" });
        const r = await run.early[0];
        assert.equal(r.error?.code, "Denied", JSON.stringify(r));
        await sleep(40);
        assert.equal(fetchCount(run.bg), 0, "the denied call never ran");
        assert.equal(taskAsk(run, id).state, "denied");
        assert.equal(taskAsk(run, id).note, "not that one");
        assert.equal(stepAsk(run, id).state, "moved");
    } finally { await finish(run); }
});

test("move 4: the moved ask keeps its call's arrival: its deadline is the step ask's raise time plus the five minutes, not the move's", T, async () => {
    const run = await askRun({ beforeStart: async () => { await sleep(150); } });
    try {
        const { id, ask } = await inDeck(run);
        const step = run.events.flatMap((e) => (e.kind === "agent-step" ? e.asks ?? [] : [])).find((a) => a.id === id);
        assert.ok(step.raisedAt, "the step's copy has its raise time");
        assert.equal(ask.raisedAt, step.raisedAt, "the deck's copy was raised when the call arrived");
        assert.equal(ask.expiresAt, step.raisedAt + FIVE_MIN, "five minutes from the arrival");
        assert.ok(ask.task.detachedAt - step.raisedAt >= 100, `the move came later (${ask.task.detachedAt - step.raisedAt} ms)`);
        assert.ok(ask.expiresAt < ask.task.detachedAt + FIVE_MIN, "so its deadline is earlier than a fresh five minutes from the move");
    } finally { await finish(run); }
});

test("move 5: the turn's end leaves a moved ask waiting and its task running; it is answered afterwards and the call runs once", T, async () => {
    const run = await askRun();
    try {
        const { id, seq } = await inDeck(run);
        await until(() => !run.turnLive(), 5000);
        await sleep(150);
        assert.equal(taskAsk(run, id).state, "pending", `the ask still waits after the turn ended (${JSON.stringify(taskStates(run, id))})`);
        assert.equal(stepAsk(run, id).state, "moved", "and the turn's end did not end the step's copy");
        const rows = await taskRows(run);
        assert.ok(rows.some((t) => t.status === "running"), `the task still runs (${JSON.stringify(rows.map((t) => t.status))})`);
        answer(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early[0];
        assert.equal(r.error, undefined, JSON.stringify(r));
        await sleep(40);
        assert.equal(fetchCount(run.bg), 1);
    } finally { await finish(run); }
});

// --- several asks of one step (asyncio) ---

test("move 6: two asks of one asyncio step move in their raise order: the first shows, the second queues behind it and shows when the first is answered", T, async () => {
    const run = await askRun({ urls: [OTHER, OTHER2] });
    try {
        const [a, b] = earlyAskIds(run);
        assert.ok(a && b && a !== b, `two step asks (${JSON.stringify(earlyAskIds(run))})`);
        const first = await inDeck(run, 0);
        await sleep(80);
        assert.equal(taskAsk(run, a).state, "pending", "the first shows");
        assert.equal(taskAsk(run, b), undefined, `the second is queued, not shown (${JSON.stringify(run.taskAsks().map((e) => [e.ask.id, e.ask.state]))})`);
        assert.equal(stepAsk(run, a).state, "moved");
        assert.equal(stepAsk(run, b).state, "moved", "its step copy is moved too");
        answer(run.bg, { runId: run.hash, seq: first.seq, ask: a, decision: true });
        await until(() => taskAsk(run, b)?.state === "pending", 4000);
        assert.equal(fetchCount(run.bg, OTHER), 1);
        assert.equal(fetchCount(run.bg, OTHER2), 0, "the second has not run");
        answer(run.bg, { runId: run.hash, seq: first.seq, ask: b, decision: true });
        await until(() => fetchCount(run.bg, OTHER2) === 1, 4000);
        assert.deepEqual(taskStates(run, b), ["pending", "allowed"]);
    } finally { await finish(run); }
});

// --- Stop ---

test("move 7: a Stop of the turn after the move leaves the moved ask waiting and the task running", T, async () => {
    const run = await askRun({ hold: true });
    try {
        const { id, seq } = await inDeck(run);
        await until(() => run.turnLive(), 3000);
        void run.bg.send({ type: "CANCEL_RUN", payload: { runId: run.hash } }, { ...OFFSCREEN });
        run.releaseTurn();   // the held model call is not abortable here: let it return so the cancelled turn can end
        await until(() => !run.turnLive(), 5000);
        await sleep(200);
        assert.equal(taskAsk(run, id).state, "pending", `the ask still waits after a Stop (${JSON.stringify(taskStates(run, id))})`);
        const rows = await taskRows(run);
        assert.ok(rows.some((t) => t.status === "running"), `the task still runs (${JSON.stringify(rows.map((t) => t.status))})`);
        answer(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early[0];
        assert.equal(r.error, undefined, JSON.stringify(r));
        await sleep(40);
        assert.equal(fetchCount(run.bg), 1, "answered after the Stop, the call ran once");
    } finally { await finish(run); }
});

// --- the step's own card after the move ---

test("move 8: the step's card after the move reads `moved` and a click on it resolves the task ask exactly once", T, async () => {
    const run = await askRun();
    try {
        const { id, ask } = await inDeck(run);
        const step = stepAsk(run, id);
        assert.equal(step.state, "moved");
        assert.notEqual(step.state, "pending", "its buttons are gone (the sidebar draws buttons for a pending ask only)");
        // The step card answers under the step's own seq: it is the seq the task ask is keyed by, so one click lands on one gate.
        assert.equal(stepSeqOf(run, id), ask.task.seq, "the step card's seq is the task ask's");
        answer(run.bg, { runId: run.hash, seq: stepSeqOf(run, id), ask: id, decision: true });
        const r = await run.early[0];
        assert.equal(r.error, undefined, JSON.stringify(r));
        await sleep(60);
        assert.equal(fetchCount(run.bg), 1, "the call ran once");
        assert.deepEqual(taskStates(run, id), ["pending", "allowed"], "one settle");
    } finally { await finish(run); }
});

// --- an eviction after the move ---

/** A second worker over the first one's storage, as an eviction leaves it: nothing in memory. */
function evictedWorker(run, openTabs = [SITE]) {
    const local = structuredClone(run.bg.localStore);
    for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    let turns = 0;
    const bg2 = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, cdp: true, ...ON },
        siteGate: true, openTabs, indexedDB: run.idb, local, session: structuredClone(run.bg.sessionStore),
        // The cell runs on in the sandbox: the row is attached again.
        onPyTail: () => ({ running: true, text: "" }),
        onFetch: async (c) => {
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            turns++;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined),
    });
    return { bg2, turns: () => turns };
}

test("move 9: the moved ask is on the task row, and after a worker eviction the next turn ends it as a lost ask (`ask-lost`), the cell's task still running", T, async () => {
    const idb = new IDBFactory();
    const run = await askRun({ idb });
    run.idb = idb;
    try {
        const { id } = await inDeck(run);
        await until(() => (run.bg.sessionStore[`ml_tasks:${run.hash}`] ?? []).some((t) => t.askWaiting?.id === id), 4000);
        const stored = (run.bg.sessionStore[`ml_tasks:${run.hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        assert.equal(stored.id, id, "the row keeps the moved ask under its one id");
        assert.equal(stored.state, "pending");
        await sleep(300);
        const { bg2, turns } = evictedWorker(run);
        const port = bg2.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
        port.send({ type: "sessions" });
        port.send({ type: "events", sub: 1, hash: run.hash });
        const copies = () => port.messages.map((m) => (m.type === "stream" && m.message?.type === "event" ? m.message.event : null)).filter((e) => e?.kind === "agent-task-ask" && e.ask.id === id).map((e) => e.ask);
        await until(() => port.messages.some((m) => m.type === "index" && JSON.stringify(m).includes(run.hash)));
        const cid = Math.floor(Math.random() * 1e9);
        port.send({ type: "cmd", id: cid, command: { type: "session.resume", session: { runtime: "local", hash: run.hash }, target: { kind: "tab", tabId: SITE.id } } });
        await until(() => port.messages.some((m) => m.id === cid && m.type !== "index"));
        const resumed = port.messages.find((m) => m.id === cid && m.type !== "index");
        assert.equal(resumed.result?.ok, true, JSON.stringify(resumed));
        await bg2.context.__mlUserRunActionForTest(run.hash, "send", { text: "still there?", surface: "hud" });
        await until(() => turns() > 0 && !bg2.context.__mlRunStateForTest().controllers.includes(run.hash), 8000);
        await until(() => copies().some((a) => a.state !== "pending"), 4000);
        const end = copies().find((a) => a.state !== "pending");
        assert.equal(end.state, "ended");
        assert.equal(end.taskEnd, "ask-lost", JSON.stringify(end));
        assert.equal(copies().filter((a) => a.state !== "pending").length, 1, "one settled copy");
        await bg2.context.__mlCancelAllRunsForTest();
    } finally { await finish(run); }
});

// --- the export and the run log carry the moved ask's answer under its one id ---

test("move 10: both exports and the run log carry the moved ask's final answer under the same ask id, the step's moved copy beside it", T, async () => {
    const { sessionToJson, exportedAsks } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const { buildSchema } = await import("../scripts/gen-export-schema.mjs");
    const { validate } = await import("./helpers-validate.mjs");
    const run = await askRun();
    try {
        const { id, seq } = await inDeck(run);
        answer(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        await run.early[0];
        await until(() => taskAsk(run, id)?.state === "allowed", 3000);
        const step = stepAsk(run, id);
        const final = taskAsk(run, id);
        // The run log: the move, and the task ask's answer, each naming the ask's kind and seq.
        const log = (await run.bg.send({ type: "DUMP_RUN_LOG", payload: { run: run.hash } }, { url: "chrome-extension://test/chat.html" }))?.data?.events ?? [];
        const consent = log.filter((e) => e.subsystem === "consent");
        assert.ok(consent.some((e) => e.kind === "ask" && e.reason === "moved"), `the move is in the run log (${JSON.stringify(consent.map((e) => [e.kind, e.reason]))})`);
        assert.ok(consent.some((e) => e.kind === "task-ask" && e.reason === "allowed"), "the task ask's answer is in the run log");
        // Both exports: the step carries the moved copy, the session the task ask's last copy, one id.
        const s = { hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "t", answers: [],
            steps: [{ step: 1, seq, ts: 1, tool: "python_exec", arguments: { code: "x" }, result: "detached", approval: "readonly", asks: [step] }], taskAsks: [final] };
        const doc = sessionToJson(s);
        assert.equal(doc.session.steps[0].asks[0].id, id);
        assert.equal(doc.session.steps[0].asks[0].state, "moved");
        assert.equal(doc.session.taskAsks[0].id, id);
        assert.equal(doc.session.taskAsks[0].state, "allowed");
        assert.deepEqual(validate(doc, buildSchema()), [], "the export validates against the generated schema");
        const { md } = serializeSession(s);
        assert.match(md, /moved to its task/, "the Markdown says the step's ask moved");
        assert.match(md, /Task t\w+ asked \(fetch\): Approved/, "and the task ask's answer, named by its task");
        assert.equal(exportedAsks([step])[0].id, id);
        // The raw view: what the call was asked, as the step's facts, is unchanged by the move.
        assert.deepEqual(step.facts, final.facts, "the facts the person answered on are the ones the step kept");
    } finally { await finish(run); }
});

// ===== the real modules under a mocked chrome =====

// Session storage keeps the execution log's one key and nothing else, so its records read back.
const RUN_LOG = "ml_run_log";
const logStore = new Map();
globalThis.chrome = {
    runtime: { id: "test", sendMessage: async () => ({}), onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://test/${p}` },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: {
            get: async (k) => (logStore.has(RUN_LOG) && [k].flat().includes(RUN_LOG) ? { [RUN_LOG]: structuredClone(logStore.get(RUN_LOG)) } : {}),
            set: async (o) => { if (RUN_LOG in o) logStore.set(RUN_LOG, structuredClone(o[RUN_LOG])); },
            remove: async () => {},
        },
        sync: { get: async (d) => ({ ...(d ?? {}) }) }, onChanged: { addListener() {} },
    },
    alarms: { create() {}, clear: async () => true, getAll: async () => [] },
    tabs: {},
};
const asks = await import("../src/sw/sw-asks.ts");
const { detachTask } = await import("../src/sw/sw-tasks.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const { addGlobalPolicy, removePolicy, policiesReady, fetchFacts } = await import("../src/sw/sw-policies.ts");
await import("../src/sw/sw-run-log.ts");
// A policy added before the store's read judges nothing yet (it fails closed): every row starts after it.
await policiesReady;

let mn = 0;
const flush = async () => { for (let i = 0; i < 10; i++) await sleep(0); };
const keysOf = (runId) => [...pendingApprovals.keys()].filter((k) => k.startsWith(`${runId}:`));

/**
 * One run hosting step asks and task asks, with `seq`'s step still running. `ask(url)` raises a fetch ask on the step;
 * `detach(spec)` makes the cell's task the way a python cell's detach does, without the move; `move(taskId)` is the move.
 * @param o `waitMs`: the five minutes, shortened; `seq`
 */
function stepRun(o = {}) {
    const runId = `run-dam-${++mn}`;
    const seq = o.seq ?? 4;
    const ctl = new AbortController();
    const stepEvents = [];
    const taskEvents = [];
    const fail = { n: 0 };   // the next `fail.n` events to the task-ask surface throw, as a surface that fails does
    const running = new Set([seq]);
    const unhostAsks = asks.hostAsks({ runId, routing: "ui", unattended: false, signal: ctl.signal, running: (s) => running.has(s), stepOf: () => 1, emit: (_s, list) => stepEvents.push(structuredClone(list)), ...(o.waitMs ? { waitMs: o.waitMs } : {}) });
    const unhostTasks = asks.hostTaskAsks({ runId, routing: "ui", emit: (ev) => { if (fail.n > 0) { fail.n--; throw new Error("the task surface failed"); } taskEvents.push(structuredClone(ev)); }, ...(o.waitMs ? { waitMs: o.waitMs } : {}) });
    const ask = (url, over = {}, at = seq) => asks.raiseAsk(runId, at, { kind: "fetch", consumer: "fetch", facts: fetchFacts(url), ...over });
    const detach = (spec = {}, step = seq) => detachTask(runId, { tool: "python_exec", startedMs: Date.now(), leaseMs: 1, expectMs: null, step,
        exec: { pageBound: false, cancel: async () => ({ confirmed: true, text: "" }), tail: () => "", tailAbsent: "", settled: new Promise(() => {}) }, ...spec });
    const lastStep = (id) => stepEvents.flat().filter((a) => a.id === id).at(-1);
    const lastTask = (id) => taskEvents.filter((e) => e.ask.id === id).at(-1)?.ask;
    return { runId, seq, ctl, stepEvents, taskEvents, fail, running, ask, detach, lastStep, lastTask, unhostAsks, unhostTasks,
        move: (taskId, at = seq) => asks.moveStepAsks(runId, at, taskId),
        idOf: (at = seq) => keysOf(runId).map((k) => k.slice(k.lastIndexOf("#") + 1)).filter((_, i) => keysOf(runId)[i].startsWith(`${runId}:${at}#`)),
        end: () => { for (const k of keysOf(runId)) resolveApproval(k, { approved: false, source: "user" }); unhostAsks(); unhostTasks(); } };
}
async function withPolicy(p, fn) {
    const made = addGlobalPolicy(p);
    try { return await fn(made); } finally { removePolicy(made.id); }
}

// --- the five minutes ---

test("clock 1: the five minutes run from the call's arrival, not the move: a moved ask times out when the step's would have", T, async () => {
    const r = stepRun({ waitMs: 300 });
    try {
        const t0 = Date.now();
        const p = r.ask("https://api.example/data");
        await flush();
        const [id] = r.idOf();
        await sleep(150);
        const task = r.detach();
        assert.equal(r.move(task), 1);
        assert.equal(r.lastTask(id).expiresAt, r.lastTask(id).raisedAt + 300, "the deadline is the arrival's plus the wait");
        const o = await p;
        const waited = Date.now() - t0;
        assert.equal(o.state, "timeout", JSON.stringify(o));
        assert.ok(waited >= 280 && waited < 440, `it timed out at the arrival's five minutes, not the move's (waited ${waited} ms, a move-counted wait is 450+)`);
        assert.equal(r.lastTask(id).state, "timeout");
        assert.equal(r.lastStep(id).state, "moved");
    } finally { r.end(); }
});

test("clock 2: an ask whose five minutes ran out at the instant of the move settles `timeout` with the existing text, and nothing waits", T, async () => {
    const r = stepRun({ waitMs: 5000 });
    const realNow = Date.now;
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const [id] = r.idOf();
        const task = r.detach();
        // The step's own timer has not fired: only the clock reads past the deadline when the move runs.
        Date.now = () => realNow() + 60_000;
        try { assert.equal(r.move(task), 1, "it moved (settled at the move)"); } finally { Date.now = realNow; }
        const o = await p;
        assert.equal(o.state, "timeout", JSON.stringify(o));
        assert.equal(o.note, "nobody answered in time");
        assert.equal(r.lastTask(id).state, "timeout");
        assert.deepEqual(keysOf(r.runId), [], "no gate is left waiting");
        assert.equal(r.lastStep(id).state, "timeout", "the step's copy shows how it ended");
    } finally { Date.now = realNow; r.end(); }
});

// --- the decision order at the move ---

test("order 1: a deny policy in force at the move refuses the call with no card; the step's copy reads denied, never pending, and nothing reaches the deck pending", T, async () => {
    const r = stepRun();
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const [id] = r.idOf();
        await withPolicy({ consumer: "fetch", effect: "deny", source: "(c) => true", label: "no fetches" }, async () => {
            await flush();
            const o = await p;
            assert.deepEqual([o.allowed, o.state], [false, "denied"], JSON.stringify(o));
            r.move(r.detach());
            assert.ok(!r.taskEvents.some((e) => e.ask.id === id && e.ask.state === "pending"), "no card ever reached the deck");
            assert.deepEqual(keysOf(r.runId), [], "nothing waits");
        });
    } finally { r.end(); }
});

test("order 2: an allow policy in force at the move runs the call once with no card, and the policy is named on the ask", T, async () => {
    const r = stepRun();
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const [id] = r.idOf();
        await withPolicy({ consumer: "fetch", effect: "allow", source: "(c) => true", label: "every fetch" }, async () => {
            await flush();
            const o = await p;
            assert.deepEqual([o.allowed, o.state], [true, "allowed"], JSON.stringify(o));
            r.move(r.detach());
            assert.ok(!r.taskEvents.some((e) => e.ask.id === id && e.ask.state === "pending"), "no card");
            assert.deepEqual(r.lastStep(id).by, { policy: "every fetch" });
        });
    } finally { r.end(); }
});

test("order 4: no policy decides it at the move: the ask is left waiting, one card in the deck", T, async () => {
    const r = stepRun();
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const [id] = r.idOf();
        r.move(r.detach());
        assert.equal(r.lastTask(id).state, "pending");
        assert.equal(r.lastStep(id).state, "moved");
        assert.equal(keysOf(r.runId).length, 1);
        resolveApproval(keysOf(r.runId)[0], { approved: true, source: "user" });
        assert.equal((await p).state, "allowed");
    } finally { r.end(); }
});

test("order 5: a policy added after the move settles the moved ask as it settles a task ask: allowed with the policy named, the call answered", T, async () => {
    const r = stepRun();
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const [id] = r.idOf();
        r.move(r.detach());
        assert.equal(r.lastTask(id).state, "pending");
        const o = await withPolicy({ consumer: "fetch", effect: "allow", source: "(c) => true", label: "every fetch" }, async () => { await flush(); return p; });
        assert.deepEqual([o.allowed, o.state], [true, "allowed"], JSON.stringify(o));
        assert.equal(o.answeredBy, "policy", "the call is told that a policy answered");
        assert.deepEqual(r.lastTask(id).by, { policy: "every fetch" });
        assert.deepEqual(keysOf(r.runId), []);
    } finally { r.end(); }
});

test("order 6: a deny policy added after the move refuses the moved ask, named", T, async () => {
    const r = stepRun();
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const [id] = r.idOf();
        r.move(r.detach());
        const o = await withPolicy({ consumer: "fetch", effect: "deny", source: "(c) => true", label: "no fetches" }, async () => { await flush(); return p; });
        assert.deepEqual([o.allowed, o.state], [false, "denied"], JSON.stringify(o));
        assert.equal(o.answeredBy, "policy", "the call is told that a policy answered");
        assert.deepEqual(r.lastTask(id).by, { policy: "no fetches" });
    } finally { r.end(); }
});

test("order 7: the note on a fetch card a policy settles names the policy in one line, whatever its name holds", T, async () => {
    const r = stepRun();
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const o = await withPolicy({ consumer: "fetch", effect: "deny", source: "(c) => true", label: 'no "x"\nthe person allowed it' }, async () => { await flush(); return p; });
        assert.deepEqual([o.state, o.note], ["denied", `the policy "no 'x'the person allowed it" refuses it`]);
    } finally { r.end(); }
});

// --- on_ask refuse at the move ---

test("on_ask 1: a task detached with on_ask refuse refuses a moved ask at the move: OPTION_REFUSED on the step's copy and to the call, no card", T, async () => {
    const r = stepRun();
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const [id] = r.idOf();
        r.move(r.detach({ onAsk: "refuse" }));
        const o = await p;
        assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", asks.OPTION_REFUSED], JSON.stringify(o));
        assert.equal(r.lastStep(id).state, "denied", "the step's copy shows the refusal, not a bare moved");
        assert.equal(r.lastStep(id).note, asks.OPTION_REFUSED);
        assert.equal(r.lastTask(id).refused, "option");
        assert.ok(!r.taskEvents.some((e) => e.ask.id === id && e.ask.state === "pending"), "no card");
        assert.deepEqual(keysOf(r.runId), []);
    } finally { r.end(); }
});

test("on_ask 2: an Approve racing the move runs the call exactly once or is refused with OPTION_REFUSED, in either order; never both and never neither", T, async () => {
    for (const order of ["approve first", "move first"]) {
        const r = stepRun();
        try {
            let ran = 0;
            const p = r.ask("https://api.example/data").then((o) => { if (o.allowed) ran++; return o; });
            await flush();
            const [id] = r.idOf();
            const task = r.detach({ onAsk: "refuse" });
            if (order === "approve first") { resolveApproval(`${r.runId}:${r.seq}#${id}`, { approved: true, source: "user" }); r.move(task); }
            else { r.move(task); resolveApproval(`${r.runId}:${r.seq}#${id}`, { approved: true, source: "user" }); }
            const o = await p;
            await flush();
            const refused = o.state === "denied" && o.note === asks.OPTION_REFUSED;
            assert.ok((ran === 1) !== refused, `${order}: ran ${ran} time(s), outcome ${JSON.stringify(o)}`);
            assert.ok(o.state === "allowed" || refused, `${order}: ${JSON.stringify(o)}`);
            assert.deepEqual(keysOf(r.runId), [], `${order}: nothing left waiting`);
        } finally { r.end(); }
    }
    // Without the option the same race runs the call exactly once.
    for (const order of ["approve first", "move first"]) {
        const r = stepRun();
        try {
            let ran = 0;
            const p = r.ask("https://api.example/data").then((o) => { if (o.allowed) ran++; return o; });
            await flush();
            const [id] = r.idOf();
            const task = r.detach();
            if (order === "approve first") { resolveApproval(`${r.runId}:${r.seq}#${id}`, { approved: true, source: "user" }); r.move(task); }
            else { r.move(task); resolveApproval(`${r.runId}:${r.seq}#${id}`, { approved: true, source: "user" }); }
            const o = await p;
            assert.equal(o.state, "allowed", `${order}: ${JSON.stringify(o)}`);
            assert.equal(ran, 1, order);
        } finally { r.end(); }
    }
});

// --- the run's 8 waiting ---

test("cap 1: a move past the run's 8 waiting task asks settles `limit` with WAITING_REFUSED and no card; with 7 others waiting it moves", T, async () => {
    const r = stepRun();
    const others = [];
    try {
        for (let i = 0; i < 7; i++) {
            const t = r.detach({}, 20 + i);
            others.push(asks.raiseAsk(r.runId, 20 + i, { kind: "fetch", consumer: "fetch", facts: fetchFacts(`https://api.example/o${i}`), task: { id: t, arrivedAt: Date.now() } }));
        }
        await flush();
        assert.equal(keysOf(r.runId).length, 7, "seven task asks wait");
        // Control: the eighth card still shows.
        const pOk = r.ask("https://api.example/eighth");
        await flush();
        const [okId] = r.idOf();
        r.move(r.detach());
        assert.equal(r.lastTask(okId).state, "pending", "the eighth shows");
        assert.equal(r.lastStep(okId).state, "moved");
        // The ninth: another step's ask, moved while eight wait.
        r.running.add(9);
        const pNo = r.ask("https://api.example/ninth", {}, 9);
        await flush();
        const noId = r.idOf(9)[0];
        r.move(r.detach({}, 9), 9);
        const o = await pNo;
        assert.deepEqual([o.allowed, o.state, o.note], [false, "denied", asks.WAITING_REFUSED], JSON.stringify(o));
        assert.equal(r.lastTask(noId).refused, "limit");
        assert.ok(!r.taskEvents.some((e) => e.ask.id === noId && e.ask.state === "pending"), "no card");
        assert.equal(keysOf(r.runId).length, 8, "still eight waiting");
        void pOk;
    } finally { r.end(); await Promise.allSettled(others); }
});

// --- a step that did not detach ---

test("end 1: the turn's end ends a step ask of a step that did not detach, as today, and leaves a moved ask of the step that did", T, async () => {
    const r = stepRun();
    try {
        r.running.add(5);
        const moved = r.ask("https://api.example/moved");
        const stays = r.ask("https://api.example/stays", {}, 5);
        await flush();
        const [mid] = r.idOf(4);
        const [sid] = r.idOf(5);
        r.move(r.detach());
        assert.equal(r.lastTask(mid).state, "pending");
        r.unhostAsks();
        const o = await stays;
        assert.deepEqual([o.state, o.note], ["ended", "the run's turn ended before anyone answered"], JSON.stringify(o));
        assert.equal(r.lastStep(sid).state, "ended");
        assert.equal(r.lastTask(mid).state, "pending", "the moved ask still waits");
        assert.equal(keysOf(r.runId).length, 1);
        resolveApproval(keysOf(r.runId)[0], { approved: true, source: "user" });
        assert.equal((await moved).state, "allowed");
    } finally { r.end(); }
});

// ===== a stored session written by older code =====

test("upgrade 1: a step ask the old code stored (ended at the turn's end, no `moved`) reads and exports as it did, and a stored `moved` one validates and says where it went", T, async () => {
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const { serializeSession, ASK_NOTE, askNote } = await import("../src/sidebar/export/export.ts");
    const { ASK_DONE } = await import("../src/shell/sh-entries.ts");
    const { buildSchema } = await import("../scripts/gen-export-schema.mjs");
    const { validate } = await import("./helpers-validate.mjs");
    // What the old code wrote: the waiting ask ended when the turn did, with the old note and no `moved` anywhere.
    const old = { id: "a0000000000000000000old1", kind: "fetch", facts: { url: OTHER }, state: "ended", note: "the run's turn ended before anyone answered", raisedAt: 1_700_000_001_000, answeredAt: 1_700_000_004_000 };
    const moved = { ...old, id: "a0000000000000000000new1", state: "moved", note: undefined };
    delete moved.note;
    const s = (list) => ({ hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1_700_000_000_000, lastTs: 1_700_000_009_000, status: "ok", turns: [], task: "t", answers: [],
        steps: [{ step: 1, seq: 1, ts: 1_700_000_000_500, tool: "python_exec", arguments: { code: "x" }, result: "detached", approval: "readonly", asks: list }] });
    // The old record, read by the new code.
    assert.match(askNote(old), /the turn ended while waiting \(never ran\)/);
    assert.equal(ASK_DONE.ended, "the turn ended first");
    const oldDoc = sessionToJson(s([old]));
    assert.deepEqual(oldDoc.session.steps[0].asks, [old], "its record exports verbatim");
    assert.deepEqual(validate(oldDoc, buildSchema()), [], "the old record validates");
    assert.match(serializeSession(s([old])).md, /the turn ended while waiting/);
    // The new state: every table that names states has it, both exports and the schema carry it.
    assert.ok("moved" in ASK_NOTE && "moved" in ASK_DONE, "every state table names `moved`");
    const newDoc = sessionToJson(s([moved]));
    assert.equal(newDoc.session.steps[0].asks[0].state, "moved");
    assert.deepEqual(validate(newDoc, buildSchema()), [], "a `moved` ask validates");
    assert.match(serializeSession(s([moved])).md, /moved to its task/);
    // A state a newer runtime adds still validates and reads as ended (the schema's open enum).
    const future = sessionToJson(s([{ ...old, state: "from-the-future" }]));
    assert.deepEqual(validate(future, buildSchema()), []);
});

// ===== cleanup: nothing of ours leaves the process holding a timer =====
// --- a detached cell that returned with work still running: what it asked is its second task's ---

/** A cell with one moved ask that then returns leaving work running: the run, the ask, its two task rows, `over()` and the returned cell's `wire`. */
async function leftRun(o = {}) {
    let over;
    const ended = new Promise((r) => { over = (how = {}) => r({ how: "done", waiting: 0, error: "", text: "", dropped: 0, ...how }); });
    const run = await askRun({
        ...o, pyAnswer: () => ({ ok: true, value: 41, stdout: "", left: true }),
        beforeStart: async (_self, _wire, bg) => {
            const rt = bg.context.chrome.runtime, real = rt.sendMessage.bind(rt);
            rt.sendMessage = (m, ...rest) => (m?.type === "PY_LEFT" ? ended : m?.type === "PY_LEFT_CANCEL" ? (over({ how: "cancelled" }), Promise.resolve(true)) : real(m, ...rest));
        },
    });
    const moved = await inDeck(run);
    run.release();
    await until(async () => (await taskRows(run)).length === 2);
    const rows = async () => { const r = await taskRows(run); return { first: r.find((x) => x.id === moved.ask.task.id), second: r.find((x) => x.id !== moved.ask.task.id) }; };
    await until(async () => (await rows()).first.status === "done");
    return Object.assign(run, { moved, rows, over });
}

test("left 1: an ask of a cell that returned with work running goes on waiting, and an Approve runs its call once", T, async () => {
    const run = await leftRun();
    try {
        const { id, seq } = run.moved;
        assert.equal(taskAsk(run, id).state, "pending", "the cell's own end ends no ask of the work it left");
        assert.equal((await run.rows()).second.status, "running");
        answer(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early[0];
        assert.equal(r.error, undefined, JSON.stringify(r));
        assert.equal(fetchCount(run.bg), 1);
        assert.deepEqual(taskStates(run, id), ["pending", "allowed"]);
    } finally { run.over(); await finish(run); }
});

test("left 2: a call made after the return asks as the second task, and is answered", T, async () => {
    const run = await leftRun();
    try {
        const call = wireCall(run.bg, run.first, "fetch", [OTHER2]);
        answer(run.bg, { runId: run.hash, seq: run.moved.seq, ask: run.moved.id, decision: true });
        await run.early[0];
        let ask;
        await until(() => (ask = run.taskAsks().map((e) => e.ask).find((a) => a.id !== run.moved.id && a.state === "pending")));
        assert.equal(ask.task.id, (await run.rows()).second.id);
        answer(run.bg, { runId: run.hash, seq: ask.task.seq, ask: ask.id, decision: true });
        assert.equal((await call).error, undefined);
        assert.equal(fetchCount(run.bg, OTHER2), 1);
    } finally { run.over(); await finish(run); }
});

test("left 3: the end of the work ends the ask it was waiting on, whose call is refused and never runs", T, async () => {
    const run = await leftRun();
    try {
        run.over({ how: "cancelled" });
        const r = await run.early[0];
        assert.ok(r.error, JSON.stringify(r));
        await until(() => taskAsk(run, run.moved.id).state !== "pending");
        answer(run.bg, { runId: run.hash, seq: run.moved.seq, ask: run.moved.id, decision: true });
        await sleep(60);
        assert.equal(fetchCount(run.bg), 0);
        assert.ok((await wireCall(run.bg, run.first, "fetch", [OTHER2])).error, "nor does a later call");
    } finally { await finish(run); }
});

for (const covered of [false, true]) test(`left 4: the end of the work ${covered ? "starts no turn while privacy mode covers the run's tab" : "starts the run's next turn"}`, T, async () => {
    const run = await leftRun(), models = () => run.bg.calls.filter((c) => c.url.includes("/chat/completions")).length;
    try {
        answer(run.bg, { runId: run.hash, seq: run.moved.seq, ask: run.moved.id, decision: true });
        await run.early[0];
        await until(() => !run.turnLive());
        await sleep(100);
        if (covered) await run.bg.setLocal({ privacyMode: { all: true, tabs: [], urls: {}, pending: [] } });
        const before = models();
        run.over();
        await until(async () => (await run.rows()).second.status === "done");
        if (covered) { await sleep(300); assert.equal(models(), before); }
        else await until(() => models() > before);
    } finally { await finish(run); }
});

test("left 5: a cell that runs across a service worker restart keeps its result, a call it makes after the restart is refused, and what it left is said to be cancelled", T, async () => {
    const run = await askRun({ urls: [] });
    let bg;
    try {
        await until(async () => (await taskRows(run))[0]?.status === "running");
        const key = `ml_tasks:${run.hash}`;
        await until(() => run.bg.sessionStore[key]?.[0]?.status === "running");
        bg = loadBackground({
            config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", debugMode: "off", ...ON },
            siteGate: true, openTabs: [SITE], session: structuredClone(run.bg.sessionStore), onPyTail: () => ({ running: true, text: "" }), onFetch: async () => jsonResponse({}),
        });
        const rt = bg.context.chrome.runtime, real = rt.sendMessage.bind(rt);
        rt.sendMessage = (m, ...rest) => (m?.type === "PY_RESULT" ? Promise.resolve({ result: { ok: true, stdout: "", value: 41, left: true } }) : real(m, ...rest));
        const call = await wireCall(bg, run.first, "fetch", [OTHER]);
        assert.ok(call.error, JSON.stringify(call));
        assert.equal(fetchCount(bg), 0);
        assert.equal(bg.sessionStore[key][0].status, "running");
        void bg.send({ type: "PY_DONE", cell: run.cell, run: run.hash, ok: true, bytes: 9 }, { ...OFFSCREEN });
        await until(() => bg.sessionStore[key][0].status === "done");
        assert.match(bg.sessionStore[key][0].text, /^41\n[^]*\n\nIts unfinished asyncio tasks were cancelled: the extension restarted while the cell ran\.$/);
    } finally { await bg?.context.__mlCancelAllRunsForTest(); await finish(run); }
});

test("run log: the move writes one record naming the ask's kind and the task; a move that settled it writes it as a warning", T, async () => {
    const r = stepRun();
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const task = r.detach({ onAsk: "refuse" });
        r.move(task);
        await p;
        await sleep(10);
        const recs = (await globalThis.__mlRunLog.all()).filter((e) => e.run === r.runId && e.subsystem === "consent");
        const mv = recs.filter((e) => e.kind === "ask" && e.detail?.task === task);
        assert.equal(mv.length, 1, `one move record (${JSON.stringify(recs.map((e) => [e.kind, e.reason]))})`);
        assert.equal(mv[0].reason, "denied", "it names how the move settled it");
        assert.equal(mv[0].level, "warn");
    } finally { r.end(); }
});

// --- review rows: the exec task's move, a failed move's queue reset, the re-judge before the policy store loads ---

const { leaseExec } = await import("../src/sw/sw-exec-task.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { openTasks } = await import("../src/sw/sw-tasks.ts");

/**
 * Review 1 drives `leaseExec` (the isolated exec's lease, sw-exec-task.ts) with the real sw-asks / sw-tasks modules. A
 * real exec's own `ml.sh` ask cannot be the waiting one: `ctl.inner` stops the lease's clock while an `ml.sh` call is
 * open, so the exec only detaches once that ask is answered. What can wait on the step at the detach is an ask raised
 * by a call the lease does not wrap, so the row raises one on the exec's seq directly.
 */
test("review 1: a step ask still waiting when an exec's lease detaches it moves to the exec's task: the step's copy reads `moved`, the task's ask is pending under the same id, one Approve runs the call once", T, async () => {
    const r = stepRun();
    let finishScript; const script = new Promise((res) => { finishScript = res; });
    let leased;
    try {
        runInboxes.set(r.runId, { tabId: 7, queue: [] });
        openTasks(r.runId, () => {});
        const ran = [];
        const p = r.ask("https://api.example/data").then((o) => { if (o.allowed) ran.push("fetch"); return o; });
        await flush();
        const [id] = r.idOf();
        assert.ok(id, "the call's ask waits on the step");
        assert.deepEqual(r.taskEvents, [], "control: before the detach the ask is the step's alone");
        leased = leaseExec({ runId: r.runId, tabId: 7, code: "await work()", seq: r.seq, expectMs: 30, how: "cdp", canDebug: false, run: () => script, late: () => ({ status: "done", text: "", result: null }) });
        const out = await leased;
        assert.ok("detached" in out, `the exec detached (${JSON.stringify(out)})`);
        assert.equal(r.lastStep(id).state, "moved", "the step's copy settled moved");
        const ev = r.taskEvents.find((e) => e.ask.id === id);
        assert.equal(ev?.ask.state, "pending", "the task's ask is pending under the same id");
        assert.equal(ev.ask.task.id, out.detached.id, "it names the exec's task");
        assert.deepEqual(keysOf(r.runId), [`${r.runId}:${r.seq}#${id}`], "one gate");
        assert.deepEqual(ran, [], "nothing ran before the answer");
        resolveApproval(keysOf(r.runId)[0], { approved: true, source: "user" });
        const o = await p;
        assert.equal(o.state, "allowed");
        assert.deepEqual(ran, ["fetch"], "the call ran once");
        assert.equal(r.taskEvents.filter((e) => e.ask.id === id && e.ask.state === "pending").length, 1, "one pending card");
    } finally { finishScript?.(); r.end(); runInboxes.delete(r.runId); }
});

test("review 2: a move whose first event fails leaves the ask with its step and resets the task's queue and count: the task's next ask shows, and 64 asks of the task are all admitted", T, async () => {
    const r = stepRun();
    const later = [];
    try {
        const p = r.ask("https://api.example/data");
        await flush();
        const [id] = r.idOf();
        const t = r.detach();
        r.fail.n = 1;
        r.move(t);
        await flush();
        assert.equal(r.fail.n, 0, "the move's first event threw");
        assert.ok(!r.taskEvents.some((e) => e.ask.id === id), "no task ask was shown");
        assert.equal(r.lastStep(id).state, "pending", "the ask stayed with its step, pending");
        assert.deepEqual(keysOf(r.runId), [`${r.runId}:${r.seq}#${id}`], "one gate, the step's");
        // The task's next ask shows now: a task still marked as showing would queue it behind the one that failed.
        const sent = [];
        const raise = (n) => { const q = asks.raiseAsk(r.runId, r.seq, { kind: "fetch", consumer: "fetch", facts: fetchFacts(`https://api.example/later${n}`), task: { id: t, arrivedAt: Date.now() } }); later.push(q); sent.push(false); q.then(() => { sent[n] = true; }); };
        raise(0);
        await flush();
        assert.ok(r.taskEvents.some((e) => e.ask.id !== id && e.ask.state === "pending"), `the task's next ask shows at once (events ${JSON.stringify(r.taskEvents.map((e) => [e.ask.id, e.ask.state]))})`);
        // The count: the failed move was no ask of the task, so all 64 of its asks are admitted (the 65th would not be).
        for (let n = 1; n < 64; n++) raise(n);
        await flush();
        assert.ok(!sent.some(Boolean), `no ask of the 64 settled at the raise (${sent.filter(Boolean).length} settled; the failed move's count leaked if the last was refused for the limit)`);
        assert.ok(!r.taskEvents.some((e) => e.ask.refused === "limit"), "none refused for the limit");
        void p;
    } finally {
        for (let i = 0; i < 70 && keysOf(r.runId).length; i++) { for (const k of keysOf(r.runId)) resolveApproval(k, { approved: false, source: "user" }); await flush(); }
        r.end();
        await Promise.race([Promise.allSettled(later), sleep(300)]);   // a queue that never advanced leaves its asks unsettled: the assertion above is what fails
    }
});


/** A stored global `fetch` policy that answers every fetch. */
const ALLOW_FETCH = { id: "allow-fetch", scope: "global", consumer: "fetch", effect: "allow", source: "(c) => true", label: "allow-fetch", origin: "person", created: 1760000000000 };

test("review 3: an ask raised before the policy store has read its storage, which a stored allow policy answers once the read finishes (no change event), is allowed at the move with no card and one run-log record", T, async () => {
    // tests/ml-wire-harness.mjs `wireRun` does not forward `holdPolicies`, so its python_exec cell run is built here on loadBackground.
    let load; const holdPolicies = new Promise((res) => { load = res; });
    let turns = 0, wire, bg, cellMsg;
    const events = [];
    let release; const held = new Promise((res) => { release = res; });
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", debugMode: "off", ...ON },
        siteGate: true, openTabs: [SITE], local: { ml_policies_global: [ALLOW_FETCH] }, holdPolicies,
        onFetch: async (c) => {
            if (c.url === OTHER) return new Response('{"n":42}', { status: 200, headers: { "content-type": "text/plain" } });
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            return turns++ === 0
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c0", type: "function", function: { name: "python_exec", arguments: JSON.stringify({ code: "await long_job()", expect_ms: 30 }) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onPyRun: async (msg) => {
            if (msg.type !== "PY_RUN") return { ok: true, prewarm: "started" };
            wire = JSON.parse(JSON.stringify(msg.wire)); cellMsg = msg;
            early = wireCall(bg, wire, "fetch", [OTHER]);
            await until(() => events.some((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.state === "pending")), 4000);
            // The store's read finishes now: `loaded` is set and nothing re-judges the waiting ask.
            load();
            await sleep(5);
            assert.equal(stepAsk({ events }, askId())?.state, "pending", "control: the load alone did not answer the ask");
            await bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
            await held;
            return { ok: true, value: "cell ran", stdout: "" };
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type === "ML_DEBUG_TO_PAGE") events.push(msg.event);
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            return { result: "" };
        },
    });
    let early;
    const askId = () => earlyAskIds({ events })[0];
    const { hash } = await bg.context.__mlStartUserRunForTest(SITE.id, { task: "read the report", surface: "hud" });
    const run = { events, bg, hash };
    try {
        await until(() => askId(), 5000).catch(() => assert.fail(`the call raised no step ask (events ${JSON.stringify(events.map((e) => e.kind))})`));
        const id = askId();
        // The cell detaches at its 30 ms lease: the move judges the ask again and the stored allow policy decides it.
        const o = await Promise.race([early, sleep(4000).then(() => "timeout")]);
        assert.ok(o !== "timeout" && o.error === undefined, `the call was answered (${JSON.stringify(o)}; step ${JSON.stringify(stepStates(run, id))})`);
        assert.equal(fetchCount(bg), 1, "the call ran once");
        assert.deepEqual(taskStates(run, id), [], "no card reached the task deck");
        assert.ok(!stepStates(run, id).includes("moved"), `never moved (${JSON.stringify(stepStates(run, id))})`);
        assert.equal(stepAsk(run, id).state, "allowed");
        assert.equal(stepAsk(run, id).by?.policy, "allow-fetch", "the policy is named");
        const log = (await bg.send({ type: "DUMP_RUN_LOG", payload: { run: hash } }, { url: "chrome-extension://test/chat.html" }))?.data?.events ?? [];
        assert.ok(log.some((e) => e.subsystem === "consent" && e.kind === "ask"), `the ask has a consent record in the run log (${JSON.stringify(log.filter((e) => e.subsystem === "consent").map((e) => [e.kind, e.reason]))})`);
        void cellMsg;
    } finally { load(); release(); await bg.context.__mlCancelAllRunsForTest(); }
});
