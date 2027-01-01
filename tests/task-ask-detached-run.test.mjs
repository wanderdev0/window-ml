// task-ask-detached-run.test.mjs — a detached python cell's calls in a real worker-built run (docs/spec/ASYNC_CALLS.md,
// "The contract"): the cell's code is marked with its task at the detach, so what it asks is its task's ask, inside a
// turn and between turns; and what the run cannot give a cell between turns, stated as it is.
//
// The built worker in node:vm (tests/ml-wire-harness.mjs `wireRun`). The run's model calls python_exec with a small
// `expect_ms`; the fake offscreen document says PY_STARTED for the leased cell and holds it, so the lease passes and the
// cell detaches into a task while its wire client stays open. The model's next answer ends the turn; a follow-up turn
// is sent with the worker's own test entry, as the sidebar's send does.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, wireCall, plain, OFFSCREEN, SITE, APPROVED_RUN_ID } from "./ml-wire-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { ML_READONLY_METHODS } from "../src/readonly-exec/policy.ts";
import { MAX_ASKS_PER_STEP } from "../src/task-asks.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
// The CommonJS build, so its key range matches the one helpers.js puts in the realm (as tests/ml-wire-harness.mjs).
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 60000 };
const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(10); } };
const OTHER = "https://other.example/data.json";

/**
 * A worker-built run whose first python_exec cell detaches and stays open. `later` is the model's script after the
 * detach (default: none, so the turn ends with "done"); `beforeModel(n, bg, first)` runs before the model's `n`th answer
 * with the detached cell's wire, while the turn is live.
 * @param o `beforeStart(wire, bg)` (runs in the cell before it starts, so before the lease detaches it), `local` (storage.local, e.g. the site lists), `approveRun` (a start approval for the run, as a site-started run has: tests/ml-wire-harness.mjs), `holdGates` (a predicate on a step event: leave that step's approval gate waiting, which the harness answers by default), `idb` (an IndexedDB the run's worker stores in, its session kept, so a second worker can read it back), `tabs` beside the run's, `host` (fakeNativeHost), `first` (the model's calls before the cell), `beforeModel`, `later`, `onEvent`, `config` over the run's settings, `respond` for
 *   the server's own endpoints
 * @returns the run, the first cell's wire and a release for it, and every event its tab was sent
 */
async function detachedRun(o = {}) {
    let release;
    const held = new Promise((r) => { release = r; });
    let first, bgOf;
    const events = [];
    const openTabs = [SITE, ...(o.tabs ?? [])];
    const calls = [...(o.first ?? []), { name: "python_exec", args: { code: "await long_job()", expect_ms: 30 } }, ...(o.later ?? [])];
    const r = await wireRun(async (wire, bg, msg) => {
        bgOf = bg;
        if (!first) {
            first = wire;
            await o.beforeStart?.(wire, bg);
            await bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
            await held;
            return;
        }
    }, { calls, openTabs, ...(o.holdGates ? { holdGates: o.holdGates } : {}), ...(o.approveRun ? { approveRun: o.approveRun } : {}), ...(o.local ? { local: o.local } : {}), ...(o.idb ? { idb: o.idb, keep: true } : {}), bodies: { [OTHER]: '{"n":42}', [SITE.url]: "the report", [`${SITE.url}?page=2`]: "page two" }, configExtra: { ...ON, ...(o.config ?? {}) }, ...(o.respond ? { respond: o.respond } : {}), onNative: (o.host ?? fakeNativeHost()).onNative, ...(o.beforeModel ? { beforeModel: (n, bg) => o.beforeModel(n, bg, first) } : {}), onEvent: (e) => { events.push(e); o.onEvent?.(e, bgOf); } });
    return { ...r, calls, first, release, events, closeTab: () => { openTabs.length = 0; r.bg.closeTab(SITE.id); }, taskAsks: () => events.filter((e) => e.kind === "agent-task-ask"), stepAsks: () => events.filter((e) => e.kind === "agent-step" && (e.asks ?? []).length) };
}

/** Allow every pending task ask, keyed as the card answers it: under the task's seq. */
function allowTaskAsks(e, bg) {
    const a = e.kind === "agent-task-ask" ? e.ask : null;
    if (a?.state === "pending") void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: a.task.seq, ask: a.id, decision: true } });
}

// --- a detached cell's calls between turns ---

test("STATED LIMIT: between turns a detached cell has no ml.sh and no ml.sh.put; the call answers Absent, raises no ask and reaches no host", T, async () => {
    const host = fakeNativeHost();
    const run = await detachedRun({ host });
    const rows = (await run.bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data?.rows ?? [];
    assert.ok(rows.some((x) => x.owner?.run === run.hash && x.kind === "python"), `the cell detached into a task (${JSON.stringify(rows.map((x) => x.kind))})`);
    const sh = await wireCall(run.bg, run.first, "sh.run", [["python3", "x.py"]]);
    const put = await wireCall(run.bg, run.first, "sh.put", ["@file:x", "/w/proj/x"]);
    // The text the cell receives: the exact prefix, then the members this client has at that moment. The list is
    // checked against what the wire answers, not as a literal, so a lane that adds a member does not turn this red.
    const named = [];
    for (const [name, r] of [["sh.run", sh], ["sh.put", put]]) {
        assert.equal(r.error?.code, "Absent", JSON.stringify(r));
        const prefix = `ml.${name} is not available here: this code has `;
        assert.ok(r.error.message.startsWith(prefix), JSON.stringify(r.error.message));
        named.push(r.error.message.slice(prefix.length).split(", ").map((m) => m.replace(/^ml\./, "")));
    }
    assert.deepEqual(named[0], named[1], "both calls name the same members");
    const members = named[0], TASKS = ["tasks.wait", "tasks.cancel", "tasks.tail"];
    assert.ok(members.includes("fetch") && members.includes("table"), `a live fetch and the sheet are there between turns (${members})`);
    assert.ok(!members.some((m) => m.startsWith("sh")), `no ml.sh member is named (${members})`);
    // Every member the wire can have (sw-ml-wire.ts membersFor: the read-only methods, then table, fetch, dynamicTools,
    // the three tasks members and the three sh members), each called: named in the text exactly when the wire answers it.
    for (const m of [...ML_READONLY_METHODS, "table", "fetch", "dynamicTools", ...TASKS, "sh.run", "sh.read", "sh.put"]) {
        const answered = (await wireCall(run.bg, run.first, m, [])).error?.code !== "Absent";
        assert.equal(members.includes(m), answered, `ml.${m}: ${answered ? "the wire answers it" : "the wire has no such member"}, and the text ${members.includes(m) ? "names" : "does not name"} it`);
    }
    assert.ok(members.every((m) => [...ML_READONLY_METHODS, "table", "fetch", "dynamicTools", ...TASKS].includes(m)), `the text names only members the wire can have (${members})`);
    assert.deepEqual(run.taskAsks(), [], "no task ask");
    assert.equal(host.calls.filter((c) => c.call === "spawn").length, 0, "nothing reached the host");
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

test("between turns a detached cell's ml.fetch of another site raises its task's ask, never a step ask, and runs once it is allowed", T, async () => {
    let run;
    run = await detachedRun({ onEvent: allowTaskAsks });
    const before = run.stepAsks().length;
    const r = await wireCall(run.bg, run.first, "fetch", [OTHER]);
    console.log("FETCH between:", JSON.stringify(r).slice(0, 300));
    assert.equal(r.error, undefined, JSON.stringify(r));
    const asks = run.taskAsks().filter((e) => e.ask.kind === "fetch");
    assert.ok(asks.length >= 1, "a task ask was raised");
    assert.equal(asks[0].ask.task?.id, (await run.bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data.rows.find((x) => x.owner?.run === run.hash)?.id, "it names the cell's task");
    assert.equal(run.stepAsks().length, before, "no step ask");
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

// --- a call the cell raised before its detach moves to its task ---
// The marker names the task from the detach on: a call the cell made before it is the python_exec step's own ask, and
// moves to the task at the detach (ASYNC_CALLS.md, (A)), under the same id, and still waits; a call after the detach is the task's from the start.

test("a call the cell raised before its detach moves to its task with the same id and still waits; a call after the detach is the task's", T, async () => {
    let early, asked = false;
    const run = await detachedRun({
        onEvent: (e) => { asked ||= e.kind === "agent-step" && (e.asks ?? []).some((a) => a.kind === "fetch" && a.state === "pending"); },
        // The cell starts once its early ask waits: started sooner, it can detach before the ask, which is then the task's from the start.
        beforeStart: async (wire, bg) => { early = wireCall(bg, wire, "fetch", [OTHER]); await until(() => asked); },
    });
    try {
        const stepCopy = () => run.stepAsks().flatMap((e) => e.asks).filter((a) => a.kind === "fetch").at(-1);
        await until(() => stepCopy()?.state === "moved");
        const step = stepCopy();
        assert.equal(step.kind, "fetch", "the early call raised a step ask");
        assert.equal(step.state, "moved", "the step's copy settled moved");
        const tasks = run.taskAsks().filter((e) => e.ask.kind === "fetch" && e.ask.id === step.id);
        assert.equal(tasks.at(-1)?.ask.state, "pending", JSON.stringify(tasks.map((e) => e.ask.state)) + " its task ask is pending under the step ask's id");
        assert.deepEqual([...new Set(run.taskAsks().filter((e) => e.ask.kind === "fetch").map((e) => e.ask.id))], [step.id], "exactly one task ask of kind fetch");
        assert.equal(await Promise.race([early.then(() => "settled"), sleep(100).then(() => "waiting")]), "waiting", "the early call is still waiting");
        const late = wireCall(run.bg, run.first, "fetch", [OTHER]);
        // the task shows one card at a time (the second is queued behind the first), so the early ask is refused for the late one to show
        void run.bg.send({ type: "SET_APPROVAL", payload: { runId: run.hash, seq: tasks.at(-1).ask.task.seq, ask: step.id, decision: false } });
        await until(() => run.taskAsks().some((e) => e.ask.kind === "fetch" && e.ask.id !== step.id && e.ask.state === "pending"));
        void late;
    } finally { run.release(); await run.bg.context.__mlCancelAllRunsForTest(); }
});

// --- the overlay's answer between turns ---
// The overlay's shell forwards the card's answer as SET_APPROVAL from the page's content script: a sender with the tab. In a
// turn, the tab the run's inbox is on may answer; between turns there is no inbox, and the tab the run's record is on answers
// a TASK ask only. The adversarial set (another tab, a moved run, a step's key, a restart) is the red team's.

/** The overlay's content script on the run's tab, as Chrome names it. */
const OVERLAY = { tab: { id: SITE.id, url: SITE.url }, frameId: 0, url: SITE.url };

test("between turns the overlay's answer from the run's own tab reaches the task ask: the cell's ml.fetch runs once the card is approved there", T, async () => {
    let run;
    run = await detachedRun({ onEvent: (e, bg) => { const a = e.kind === "agent-task-ask" ? e.ask : null; if (a?.state === "pending") void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: a.task.seq, ask: a.id, decision: true } }, OVERLAY); } });
    try {
        assert.equal(run.bg.context.__mlRunStateForTest().controllers.includes(run.hash), false, "between turns: no turn is live");
        const r = await Promise.race([wireCall(run.bg, run.first, "fetch", [OTHER]), sleep(3000).then(() => ({ timedOut: true }))]);
        assert.equal(r.timedOut, undefined, "the overlay's Approve reached the gate: the call did not wait");
        assert.equal(r.error, undefined, JSON.stringify(r));
        assert.ok(run.taskAsks().some((e) => e.ask.kind === "fetch" && e.ask.state === "allowed"), "the task ask settled allowed");
    } finally { run.release(); await run.bg.context.__mlCancelAllRunsForTest(); }
});

const SHEET = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit";
const TOOLS_URL = "http://host/api/v1/tools/";
const EXEC_URL = "http://host/api/v1/tools/id/srv1/execute";
const SPECS = [{ id: "srv1", name: "Search", meta: { description: "" }, specs: [{ name: "search", description: "Search.", parameters: { type: "object", properties: { q: { type: "string" } } } }] }];
/** The server's tool list and its execute endpoint, as dynamic-tools-run.test.mjs plays them. */
const server = (c) => c.url === TOOLS_URL ? new Response(JSON.stringify(SPECS), { status: 200, headers: { "content-type": "application/json" } })
    : c.url === EXEC_URL ? new Response(JSON.stringify({ tool_id: "srv1", name: c.body?.name, result: "R" }), { status: 200, headers: { "content-type": "application/json" } }) : undefined;

test("between turns a detached cell's ml.table of a Google Sheet raises its task's ask, never a step ask", T, async () => {
    const run = await detachedRun();
    const before = run.stepAsks().length;
    const call = wireCall(run.bg, run.first, "table", [SHEET]);
    await until(() => run.taskAsks().some((e) => e.ask.kind === "sheet"));
    const [a] = run.taskAsks().filter((e) => e.ask.kind === "sheet");
    const row = (await run.bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data.rows.find((x) => x.owner?.run === run.hash);
    assert.equal(a.ask.task?.id, row.id, "it names the cell's task");
    assert.equal(run.stepAsks().length, before, "no step ask");
    void run.bg.send({ type: "SET_APPROVAL", payload: { runId: a.id, seq: a.ask.task.seq, ask: a.ask.id, decision: false } });
    const r = await call;
    assert.equal(r.error?.code, "Denied", JSON.stringify(r));
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

test("between turns a detached cell's server tool call raises its task's ask, never a step ask, and runs once it is allowed", T, async () => {
    const run = await detachedRun({ config: { functionSurface: true, commanderServerTools: ["srv1"] }, respond: server, onEvent: allowTaskAsks });
    const before = run.stepAsks().length;
    const r = await wireCall(run.bg, run.first, "dynamicTools", ["srv1", "search", { q: "from code" }]);
    console.log("SERVER between:", JSON.stringify(r).slice(0, 300));
    const asks = run.taskAsks().filter((e) => e.ask.kind !== "fetch" && e.ask.kind !== "sheet");
    assert.ok(asks.length >= 1, `a task ask was raised (${JSON.stringify(run.taskAsks().map((e) => e.ask.kind))})`);
    assert.equal(run.stepAsks().length, before, "no step ask");
    assert.equal(r.error, undefined, JSON.stringify(r));
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

// --- the same calls inside a turn: the control for the limit ---

test("inside a live turn a detached cell's ml.sh.run raises its task's ask, not the live step's", T, async () => {
    let run, sh;
    const host = fakeNativeHost();
    run = await detachedRun({ host,
        beforeModel: async (n, bg, first) => { if (n === 1) sh = await wireCall(bg, first, "sh.run", [["python3", "x.py"]]); },
        onEvent: allowTaskAsks });
    await until(() => sh !== undefined);
    assert.notEqual(sh?.error?.code, "Absent", "inside a turn the cell has ml.sh");
    const asks = run.taskAsks().filter((e) => e.ask.kind === "sh");
    assert.ok(asks.length >= 1, "a task ask was raised");
    assert.ok(!run.stepAsks().some((e) => e.asks.some((a) => a.kind === "sh")), "no step ask for sh");
    assert.equal(sh?.value?.approvedBy, "person", JSON.stringify(sh));
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

// --- what ends a waiting task ask: today's Stop, and the run's end ---

/** One session command over an extension page's port, and its answer. */
async function command(bg, c) {
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    const id = Math.floor(Math.random() * 1e9);
    port.send({ type: "cmd", id, command: c });
    await until(() => port.messages.some((m) => m.id === id && m.type !== "index"));
    return port.messages.find((m) => m.id === id && m.type !== "index");
}

test("TODAY: the person's Stop between turns (session.release) ends the run's detached task and its waiting task ask, which the cell's call reads as refused", T, async () => {
    const run = await detachedRun();
    const call = wireCall(run.bg, run.first, "fetch", [OTHER]);
    await until(() => run.taskAsks().some((e) => e.ask.state === "pending"));
    const ok = await command(run.bg, { type: "session.release", session: { runtime: "local", hash: run.hash } });
    assert.equal(ok.result?.ok ?? ok.ok, true, JSON.stringify(ok));
    const r = await call;
    console.log("STOP call:", JSON.stringify(r).slice(0, 300), JSON.stringify(run.taskAsks().map((e) => [e.ask.state, e.ask.reason ?? e.ask.why ?? null])));
    assert.ok(r.error, `the cell's call is refused (${JSON.stringify(r)})`);
    assert.ok(run.taskAsks().at(-1).ask.state !== "pending", "the ask ended");
    assert.ok(run.bg.runtimeSent.some((m) => m.type === "PY_CANCEL"), "the detached cell was cancelled");
    assert.equal(run.bg.pyDeletes.at(-1)?.reason, "person");
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

// --- a Stop ends the turn, never a detached task: its waiting ask stays ---
// The ruling: a Stop (CANCEL_RUN) ends the TURN only. A task ask is its task's, not the
// turn's, so cancelBackgroundRun (background.ts) and the deny card's endRun (sw-run-host.ts) skip every pendingApprovals
// entry whose descriptor carries `task`; an attached step's ask in the same run is still cancelled. What ends the task
// itself settles its asks, as before: the task list's Stop and the run's release are rows here. The model's own `task`
// cancel, the cell's own end and a page change end a task through the same `taskEnded` -> `onTaskEnd` listener
// (tests/task-ask-ends.test.mjs); this vm's offscreen document does not play a cancelled cell's end, so they are not
// repeated after a Stop here.

/** The latest state of each task ask the run's tab was sent, by ask id. */
const askStates = (run) => { const m = new Map(); for (const e of run.taskAsks()) m.set(e.ask.id, e.ask.state); return m; };
const pendingTaskAsks = (run) => [...askStates(run)].filter(([, s]) => s === "pending").map(([id]) => id);
/** The person's Stop of the turn: CANCEL_RUN, fire and forget as the router treats it. */
const stopTurn = async (run) => { void run.bg.send({ type: "CANCEL_RUN", payload: { runId: run.hash } }); await sleep(100); };
const taskRow = async (run) => ((await run.bg.send({ type: "TASK_LIST" }, { ...EXT })).data?.rows ?? []).find((x) => x.owner?.run === run.hash && x.kind === "python");

test("a Stop leaves a detached task's waiting ask pending, and the person's allow still runs the call once", T, async () => {
    const run = await detachedRun();
    const ch = sessionChannel(run.bg, run.hash);
    let settled = false;
    const call = wireCall(run.bg, run.first, "fetch", [OTHER]).then((r) => { settled = true; return r; });
    await until(() => ch.pending().length === 1);
    const [a] = ch.pending();
    await stopTurn(run);
    assert.deepEqual(pendingTaskAsks(run), [a.id], "the ask is still pending after the Stop");
    assert.equal(settled, false, "the cell's call still waits");
    assert.equal(run.bg.runtimeSent.some((m) => m.type === "PY_CANCEL"), false, "the task was not cancelled");
    assert.equal((await taskRow(run))?.status, "running", "the task keeps running");
    const res = await ch.answer(a, "approve");
    assert.equal(res.data?.resolved, true, JSON.stringify(res));
    const r = await call;
    assert.equal(r.error, undefined, JSON.stringify(r));
    assert.equal(askStates(run).get(a.id), "allowed");
    assert.equal(run.bg.calls.filter((c) => c.url === OTHER).length, 1, "the call ran once");
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

test("a Stop leaves a detached task's waiting ask pending, and the person's deny refuses the call; the task keeps running", T, async () => {
    const run = await detachedRun();
    const ch = sessionChannel(run.bg, run.hash);
    const call = wireCall(run.bg, run.first, "fetch", [OTHER]);
    await until(() => ch.pending().length === 1);
    const [a] = ch.pending();
    await stopTurn(run);
    assert.deepEqual(pendingTaskAsks(run), [a.id], "the ask is still pending after the Stop");
    const res = await ch.answer(a, "deny");
    assert.equal(res.data?.resolved, true, JSON.stringify(res));
    const r = await call;
    assert.ok(r.error, `the call is refused (${JSON.stringify(r)})`);
    assert.equal(askStates(run).get(a.id), "denied");
    assert.equal(run.bg.calls.filter((c) => c.url === OTHER).length, 0, "the call never ran");
    assert.equal((await taskRow(run))?.status, "running", "the task keeps running");
    assert.equal(run.bg.runtimeSent.some((m) => m.type === "PY_CANCEL"), false, "the task was not cancelled");
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

test("the same Stop still cancels an attached step's approval gate of the run while the task's ask stays", T, async () => {
    let wired;
    const run = await detachedRun({ holdGates: (e) => e.tool === "exec", config: { autoApproveReadonly: false }, later: [{ name: "exec", args: { js: "document.title = \"x\"" } }],
        beforeModel: (n, bg, first) => { if (n === 1) wired = wireCall(bg, first, "fetch", [`${OTHER}?t=1`]); } });
    await until(() => pendingTaskAsks(run).length === 1);
    const gates = () => run.bg.context.__mlRunStateForTest().pendingApprovals;
    await until(() => gates() === 2);   // the task's ask, and the exec step's gate
    const [t] = pendingTaskAsks(run);
    await stopTurn(run);
    assert.deepEqual(pendingTaskAsks(run), [t], "the task's ask stays pending");
    assert.equal(gates(), 1, "of the run's two gates the Stop closed the attached step's, and only it");
    assert.equal(run.bg.context.__mlRunStateForTest().controllers.includes(run.hash), false, "the turn ended");
    void wired;
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

test("a Stop leaves the task's count toward its ask limit alone: asks before and after it add up, and the one past the limit is refused", T, async () => {
    const run = await detachedRun({ respond: (c) => c.url.startsWith(`${OTHER}?n=`) ? new Response("{}", { status: 200, headers: { "content-type": "text/plain" } }) : undefined });
    const ch = sessionChannel(run.bg, run.hash);
    const first = wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=0`]);
    await until(() => ch.pending().length === 1);
    await stopTurn(run);
    assert.equal(pendingTaskAsks(run).length, 1, "the first ask is still pending after the Stop");
    await ch.answer(ch.pending()[0], "approve");
    assert.equal((await first).error, undefined);
    for (let i = 1; i < MAX_ASKS_PER_STEP; i++) {
        const c = wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=${i}`]);
        await until(() => ch.pending().length === 1);
        await ch.answer(ch.pending()[0], "approve");
        assert.equal((await c).error, undefined, `ask ${i + 1}`);
    }
    const over = await wireCall(run.bg, run.first, "fetch", [`${OTHER}?n=over`]);
    assert.ok(over.error, JSON.stringify(over));
    assert.equal(run.taskAsks().at(-1).ask.refused, "limit", "refused for the task's limit, the Stop's ask counted once among the 64");
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

test("after a Stop the person's task-list Stop (TASK_CANCEL) still ends the task and settles its waiting ask", T, async () => {
    const run = await detachedRun();
    const call = wireCall(run.bg, run.first, "fetch", [OTHER]);
    await until(() => pendingTaskAsks(run).length === 1);
    const [a] = pendingTaskAsks(run);
    await stopTurn(run);
    assert.deepEqual(pendingTaskAsks(run), [a], "pending after the turn's Stop");
    const row = await taskRow(run);
    const res = await run.bg.send({ type: "TASK_CANCEL", payload: { session: `local:${run.hash}`, run: run.hash, id: row.id } }, { ...EXT });
    assert.ok(res.data, JSON.stringify(res));
    assert.ok((await call).error, "the cell's call is refused");
    assert.notEqual(askStates(run).get(a), "pending", "the ask ended with its task");
    assert.ok(run.bg.runtimeSent.some((m) => m.type === "PY_CANCEL"), "the task was cancelled");
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

test("after a Stop the run's release (session.release) still ends the task and settles its waiting ask", T, async () => {
    const run = await detachedRun();
    const call = wireCall(run.bg, run.first, "fetch", [OTHER]);
    await until(() => pendingTaskAsks(run).length === 1);
    const [a] = pendingTaskAsks(run);
    await stopTurn(run);
    assert.deepEqual(pendingTaskAsks(run), [a], "pending after the turn's Stop");
    const ok = await command(run.bg, { type: "session.release", session: { runtime: "local", hash: run.hash } });
    assert.equal(ok.result?.ok ?? ok.ok, true, JSON.stringify(ok));
    assert.ok((await call).error, "the cell's call is refused");
    assert.notEqual(askStates(run).get(a), "pending", "the ask ended with the release");
    assert.ok(run.bg.runtimeSent.some((m) => m.type === "PY_CANCEL"), "the task was cancelled");
    assert.equal(run.bg.pyDeletes.at(-1)?.reason, "person");
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

test("a site that loses the agent level during a turn is not a Stop: the run's waiting task ask settles, and no allow runs the call", T, async () => {
    const approveRun = { runId: APPROVED_RUN_ID, tabId: SITE.id, origin: new URL(SITE.url).origin, scope: "agent", budget: 8, pageTurns: { allowed: 4, used: 0 }, bound: { budget: 8, gated: [], tools: {} }, ts: Date.now() };
    let wired;
    const run = await detachedRun({ approveRun, local: { ml_site_schema: 2, ml_site_always: [approveRun.origin], ml_site_agents: { [approveRun.origin]: "always" } }, holdGates: (e) => e.tool === "exec", config: { autoApproveReadonly: false }, later: [{ name: "exec", args: { js: "document.title = \"x\"" } }],
        beforeModel: (n, bg, first) => { if (n === 1) wired = wireCall(bg, first, "fetch", [OTHER]); } });
    assert.equal(run.hash, APPROVED_RUN_ID, "the run is the one the approval names");
    await until(() => pendingTaskAsks(run).length === 1);
    const [a] = run.taskAsks().filter((e) => e.ask.state === "pending");
    const gates = () => run.bg.context.__mlRunStateForTest().pendingApprovals;
    await until(() => gates() === 2);   // the task's ask, and the exec step's gate: the turn is live
    const r = await run.bg.send({ type: "SITE_ACCESS", payload: { edit: { op: "agents", origin: new URL(SITE.url).origin, level: "off" } } }, { ...EXT });
    assert.ok(r.data, JSON.stringify(r));
    await until(() => pendingTaskAsks(run).length === 0);
    assert.notEqual(askStates(run).get(a.ask.id), "pending", "the ask settled with the revoke");
    assert.equal(gates(), 0, "both of the run's gates closed");
    void run.bg.send({ type: "SET_APPROVAL", payload: { runId: run.hash, seq: a.ask.task.seq, ask: a.ask.id, decision: true } });
    await sleep(100);
    assert.ok((await wired).error, "the cell's call is refused");
    assert.equal(run.bg.calls.filter((c) => c.url === OTHER).length, 0, "the allow ran nothing");
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

test("End run on the arrival deny card closes the turn's attached gate and leaves a detached task's ask pending and answerable", T, async () => {
    const ADMIN = "https://b.example/admin/users";
    const deny = { id: "p-deny", scope: "global", consumer: "fetch", effect: "deny", source: "(c) => c.kind === \"fetch\" && c.url.startsWith(\"https://b.example/admin/\")", label: "No admin pages", origin: "person", created: 1760000000000 };
    let wired;
    const run = await detachedRun({ holdGates: (e) => e.tool === "exec", config: { autoApproveReadonly: false }, later: [{ name: "exec", args: { js: "document.title = \"x\"" } }],
        local: { ml_policies_global: [deny], ml_site_always: [new URL(SITE.url).origin, "https://b.example"] },
        beforeModel: (n, bg, first) => { if (n === 1) wired = wireCall(bg, first, "fetch", [OTHER]); } });
    const gates = () => run.bg.context.__mlRunStateForTest().pendingApprovals;
    await until(() => pendingTaskAsks(run).length === 1);
    await until(() => gates() === 2);   // the task's ask, and the exec step's gate: the turn is live
    const [t] = pendingTaskAsks(run);
    // The tab lands on a page the policy denies while the turn waits at its gate: the arrival deny card goes up.
    const sender = { tab: { id: SITE.id, url: ADMIN }, url: ADMIN, origin: "https://b.example", frameId: 0, documentId: "doc-b" };
    run.bg.commit(SITE.id, { documentId: "doc-b", url: ADMIN });
    void run.bg.send({ type: "CONTENT_READY" }, sender);
    const card = () => run.events.filter((e) => e.kind === "agent-step").flatMap((e) => (e.asks ?? []).filter((a) => a.kind === "arrival-denied" && a.state === "pending").map((a) => ({ seq: e.seq, id: a.id })))[0];
    await until(() => card());
    const c = card();
    void run.bg.send({ type: "SET_APPROVAL", payload: { runId: run.hash, seq: c.seq, ask: c.id, decision: false } });   // End run
    await sleep(300);
    assert.equal(run.bg.context.__mlRunStateForTest().controllers.includes(run.hash), false, "End run ended the turn");
    assert.equal(gates(), 1, "of the run's gates End run closed the attached step's, and only it");
    assert.deepEqual(pendingTaskAsks(run), [t], "the task's ask stays pending");
    const ch = sessionChannel(run.bg, run.hash);
    const res = await ch.answer(ch.pending().find((a) => a.id === t), "approve");
    assert.equal(res.data?.resolved, true, JSON.stringify(res));
    assert.equal((await wired).error, undefined, "the person's allow still runs the call");
    assert.equal(run.bg.calls.filter((x) => x.url === OTHER).length, 1);
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

// --- the run's tab closes while a task ask waits (TODAY), and the run's own page ---
// Once the tab is gone the run's events no longer reach it: the surface left is the session channel the chat page and
// the panel read (an extension page's `ml-sessions` port), which shows the ask and answers it with approval.answer.

/** Watch the run's session channel as the chat page does: its task asks, and an answer keyed on the task's seq. */
function sessionChannel(bg, hash) {
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    port.send({ type: "events", sub: 1, hash });
    let id = 7000;
    const asks = () => port.messages.map((m) => (m.type === "stream" && m.message?.type === "event" ? m.message.event : null)).filter((e) => e?.kind === "agent-task-ask").map((e) => e.ask);
    const answer = async (a, decision) => {
        const n = ++id;
        port.send({ type: "cmd", id: n, command: { type: "approval.answer", session: { runtime: "local", hash }, seq: a.task.seq, ask: a.id, decision } });
        await until(() => port.messages.some((m) => m.type === "result" && m.id === n));
        return port.messages.find((m) => m.type === "result" && m.id === n).result;
    };
    return { asks, answer, pending: () => asks().filter((a) => a.state === "pending" && !asks().some((b) => b.id === a.id && b.state !== "pending")) };
}

test("TODAY: a task ask outlives its run's tab: it waits at most its five minutes, the session channel shows it, and the chat page's approval.answer under the task's seq answers it", T, async () => {
    const run = await detachedRun();
    const ch = sessionChannel(run.bg, run.hash);
    run.closeTab();
    await sleep(50);
    const call = wireCall(run.bg, run.first, "fetch", [OTHER]);
    await until(() => ch.pending().length === 1);
    const [a] = ch.pending();
    assert.ok(a.expiresAt - a.raisedAt <= 5 * 60_000, "its wait is bounded by the ask's five minutes");
    const res = await ch.answer(a, "approve");
    assert.equal(res.data?.resolved, true, JSON.stringify(res));
    const r = await call;
    assert.equal(r.error, undefined, JSON.stringify(r));
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

// A task's own end (done, cancelled, its cap) settles its waiting ask through onTaskEnd whether or not the run has a tab:
// tests/task-ask-ends.test.mjs pins that. This vm's offscreen document does not play a leased cell's end, so it is not
// repeated here.

test("a detached cell's ml.fetch of the run's own page asks with the tab open and with it closed; approved it runs, and the same origin's ?page=2 asks again; the model's own fetch_url of that page asks nothing", T, async () => {
    for (const closed of [false, true]) {
        const run = await detachedRun({ first: [{ name: "fetch_url", args: { url: SITE.url } }] });
        const fetched = run.events.filter((e) => e.kind === "agent-step" && e.tool === "fetch_url");
        assert.ok(fetched.length > 0, "positive control: the model's fetch_url step ran and its events were seen");
        assert.deepEqual(fetched.filter((e) => e.awaitingApproval || (e.asks ?? []).length), [], `the model's fetch_url of the page its tab is on asks nothing (tab ${closed ? "later closed" : "open"})`);
        const ch = sessionChannel(run.bg, run.hash);
        if (closed) { run.closeTab(); await sleep(50); }
        const fetchAllowing = async (url) => {
            const call = wireCall(run.bg, run.first, "fetch", [url]);
            const asked = await until(() => ch.pending().length > 0, 1500).then(() => true, () => false);
            if (asked) await ch.answer(ch.pending()[0], "approve");
            return { r: await call, asked };
        };
        const page = await fetchAllowing(SITE.url);
        const other = await fetchAllowing(`${SITE.url}?page=2`);
        const tab = closed ? "closed" : "open";
        assert.equal(page.asked, true, `tab ${tab}: code's fetch of the run's own page asks (Shane, 2026-12-14: the current page is not free to code)`);
        assert.equal(page.r.error, undefined, JSON.stringify(page.r));
        assert.equal(other.asked, true, `tab ${tab}: the approval covered that exact URL only`);
        assert.equal(other.r.error, undefined, JSON.stringify(other.r));
        run.release();
        await run.bg.context.__mlCancelAllRunsForTest();
    }
});

// --- the run hosts its task asks for its life: a later turn hosts again, and that ends nothing ---

test("a task ask waiting between turns survives the next turn: hosting again at that turn neither ends nor re-raises it, and it is answered after", T, async () => {
    const run = await detachedRun();
    const ch = sessionChannel(run.bg, run.hash);
    const call = wireCall(run.bg, run.first, "fetch", [OTHER]);
    await until(() => ch.pending().length === 1);
    const [a] = ch.pending();
    const chats = () => run.bg.calls.filter((c) => c.url.includes("/chat/completions")).length;
    const before = chats();
    await run.bg.context.__mlUserRunActionForTest(run.hash, "send", { text: "anything else?", surface: "hud" });
    await until(() => chats() > before && !run.bg.context.__mlRunStateForTest().controllers.includes(run.hash));
    await sleep(50);
    assert.deepEqual(ch.pending().map((x) => x.id), [a.id], "the same ask still waits after the follow-up turn");
    assert.equal(ch.asks().filter((x) => x.id === a.id && x.state !== "pending").length, 0, "the turn ended nothing");
    const res = await ch.answer(a, "approve");
    assert.equal(res.data?.resolved, true, JSON.stringify(res));
    const r = await call;
    assert.equal(r.error, undefined, JSON.stringify(r));
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

// --- a python task's ask is runtime-bound: a navigation or a move leaves it waiting ---
// A same-tab navigation and a move end the run's PAGE-bound tasks (sw-tasks.ts cancelPageTasks: an isolated exec, its ask
// ended page-left); a python cell runs in the extension's own document, so its task and its waiting ask stay.

const OTHER_TAB = { id: 8, windowId: 1, active: false, url: "https://elsewhere.example/doc", title: "Doc" };
const HUD_URL = "chrome-extension://test/hud.html";

for (const [how, act] of [
    ["a same-tab navigation", async (run) => { run.bg.commit(SITE.id, { documentId: "doc-next", url: "https://site.example/next" }); }],
    ["the person's move to another tab", async (run) => {
        const moved = await run.bg.send({ type: "MOVE_RUN", payload: { runId: run.hash } }, { tab: { id: OTHER_TAB.id, url: OTHER_TAB.url }, url: HUD_URL, frameId: 1 });
        assert.ok(!moved?.error, JSON.stringify(moved));
    }],
]) test(`a python task's waiting ask survives ${how}, and is answered after it`, T, async () => {
    const run = await detachedRun({ tabs: [OTHER_TAB] });
    const ch = sessionChannel(run.bg, run.hash);
    const call = wireCall(run.bg, run.first, "fetch", [OTHER]);
    await until(() => ch.pending().length === 1);
    const [a] = ch.pending();
    await act(run);
    await sleep(100);
    assert.deepEqual(ch.pending().map((x) => x.id), [a.id], "the ask still waits");
    const rows = (await run.bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data.rows.filter((x) => x.owner?.run === run.hash);
    assert.deepEqual(plain(rows.map((x) => x.status)), ["running"], "the python task runs on");
    const res = await ch.answer(a, "approve");
    assert.equal(res.data?.resolved, true, JSON.stringify(res));
    const r = await call;
    assert.equal(r.error, undefined, JSON.stringify(r));
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
});

// --- a restarted worker hosts the run again at its next turn ---
// A worker that is evicted loses every task-ask host with its memory. The next worker hosts the run when its next turn
// starts (sw-run-host.ts hostTurn), and that host's first sweep settles what the old worker left waiting on the row
// (tests/task-ask-restart.test.mjs pins the sweep's ends; this row pins that the run is hosted again at all).

/**
 * A run whose detached cell's ask waits, then a new worker over its storage; `then(bg2, command)` is what happens first there.
 * `o.openHeld`: a promise the new worker's open of the session store waits on, so its index is not yet restored; the new
 * worker's cell then reads as ended. `o.unlisted`: the session's saved row is dropped from the store before the new worker starts.
 * `o.sessionFails`: the new worker's storage.session failures (helpers.js loadBackground).
 */
async function restartedWithWaitingAsk(then, o = {}) {
    const idb = new IDBFactory();
    const run = await detachedRun({ idb });
    const call = wireCall(run.bg, run.first, "fetch", [OTHER]);
    await until(() => run.taskAsks().some((e) => e.ask.state === "pending"));
    await until(() => (run.bg.sessionStore[`ml_tasks:${run.hash}`] ?? []).some((t) => t.askWaiting));
    void call;
    await sleep(300);
    if (o.unlisted) await dropSavedRow(idb, run.hash);
    // The new worker: the same storage, nothing in memory (an eviction; adopt-by-run.test.mjs "evicted").
    const local = structuredClone(run.bg.localStore);
    for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    let turns = 0;
    const bg2 = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, cdp: true, ...ON },
        siteGate: true, openTabs: [SITE], indexedDB: o.openHeld ? heldOpen(idb, o.openHeld) : idb, local, session: structuredClone(run.bg.sessionStore),
        sessionFails: o.sessionFails ?? {},
        // The cell runs on in the sandbox: the row is attached again, its ask waits. With the open held it has ended.
        ...(o.openHeld ? {} : { onPyTail: () => ({ running: true, text: "" }) }),
        onFetch: async (c) => {
            if (/\/(api|v1)\/models$/.test(c.url)) return jsonResponse({ data: [{ id: "default-model" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            turns++;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? { result: "" } : undefined),
    });
    const waiting = () => (bg2.sessionStore[`ml_tasks:${run.hash}`] ?? []).filter((t) => t.askWaiting).length;
    if (!o.openHeld) {
        const port = bg2.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
        port.send({ type: "sessions" });
        await until(() => port.messages.some((m) => m.type === "index" && JSON.stringify(m).includes(run.hash)));
        assert.equal(waiting(), 1, "before any turn the old worker's ask is still waiting on its row: nothing has hosted the run");
    }
    await then(bg2, () => turns, run.hash);
    await until(() => waiting() === 0, 3000);
    run.release();
    await run.bg.context.__mlCancelAllRunsForTest();
    await bg2.context.__mlCancelAllRunsForTest();
}

test("after a restart the run's next turn hosts it again: the ask the old worker left waiting on the task row is settled by that turn's host", T, () =>
    restartedWithWaitingAsk(async (bg2, turns, hash) => {
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        const ch = sessionChannel(bg2, hash);
        const resumed = await command(bg2, { type: "session.resume", session: { runtime: "local", hash }, target: { kind: "tab", tabId: SITE.id } });
        assert.equal(resumed.result?.ok, true, JSON.stringify(resumed));
        await bg2.context.__mlUserRunActionForTest(hash, "send", { text: "still there?", surface: "hud" });
        await until(() => turns() > 0 && !bg2.context.__mlRunStateForTest().controllers.includes(hash));
        // The host's settle sends the ended event through the run, not also through the session index.
        await until(() => copiesOf(ch, ask.id).some((a) => a.state !== "pending"), 3000);
        await sleep(300);
        assert.equal(copiesOf(ch, ask.id).filter((a) => a.state !== "pending").length, 1, `one settled copy (${JSON.stringify(copiesOf(ch, ask.id).map((a) => a.state))})`);
    }));

test("after a restart, the person's release before any turn clears the ask the old worker left waiting from its row, with its record: no host is needed for it", T, () =>
    restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        const ok = await command(bg2, { type: "session.release", session: { runtime: "local", hash } });
        assert.equal(ok.result?.ok ?? ok.ok, true, JSON.stringify(ok));
        // The stored row no longer holds it (the helper waits for that), and an answer to it finds nothing to run.
        const ch = sessionChannel(bg2, hash);
        await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting));
        const ended = (bg2.sessionStore.ml_run_log ?? []).filter((e) => e.kind === "task-ask" && e.reason === "ended" && e.detail?.ask === ask.id);
        assert.equal(ended.length, 1, "one ended record names the ask");
        const answered = await ch.answer(ask, "approve");
        assert.equal(answered.data?.resolved, false, JSON.stringify(answered));
    }));

// --- the ended event a settle with no host sends ---
// A new worker that settles the old worker's stored ask before any turn hosts the run (a release, a row ended on its
// read-back) records it and clears the row, but no host exists to send the ask's ended event, so the session channel
// kept the old pending copy and the card stayed. The settle sends that event to the session index only, once.

/** The index's row for `hash` as the chat page lists it, or undefined. */
async function indexRow(bg, hash) {
    const p = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    p.send({ type: "sessions" });
    await until(() => p.messages.some((m) => m.type === "index"));
    await sleep(50);
    const snap = p.messages.filter((m) => m.type === "index").map((m) => m.update?.sessions).filter(Boolean).at(-1) ?? [];
    return snap.find((s) => s.id?.hash === hash);
}

/** The copies of ask `id` the channel streamed, by state. */
const copiesOf = (ch, id) => ch.asks().filter((a) => a.id === id);

test("after a restart, a release before any turn ends the old worker's ask on the session channel, exactly once, in the host's shape: the card leaves", T, () =>
    restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        const ch = sessionChannel(bg2, hash);
        await until(() => copiesOf(ch, ask.id).length > 0);
        assert.deepEqual(copiesOf(ch, ask.id).map((a) => a.state), ["pending"], "before: the channel holds the old worker's pending copy");
        const ok = await command(bg2, { type: "session.release", session: { runtime: "local", hash } });
        assert.equal(ok.result?.ok ?? ok.ok, true, JSON.stringify(ok));
        await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting));
        await until(() => copiesOf(ch, ask.id).some((a) => a.state === "ended"), 1500).catch(() => {});
        const ended = copiesOf(ch, ask.id).filter((a) => a.state === "ended");
        assert.equal(ended.length, 1, `one ended copy of the ask (${JSON.stringify(copiesOf(ch, ask.id).map((a) => a.state))})`);
        assert.deepEqual(ch.pending(), [], "the session channel shows no waiting ask");
        const [pending] = copiesOf(ch, ask.id);
        assert.deepEqual(Object.keys(ended[0]).sort(), [...new Set([...Object.keys(pending), "answeredAt", "taskEnd"])].sort(), "the host's shape: the pending copy's fields, with answeredAt and taskEnd");
        assert.equal(ended[0].taskEnd, "cancelled", "a running row released: its ask ends cancelled");
        await sleep(300);
        assert.equal(copiesOf(ch, ask.id).filter((a) => a.state === "ended").length, 1, "no second ended copy arrives later");
    }));

test("after a restart and a turn that hosts the run, a release ends the ask on the session channel exactly once", T, () =>
    restartedWithWaitingAsk(async (bg2, turns, hash) => {
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        const ch = sessionChannel(bg2, hash);
        const resumed = await command(bg2, { type: "session.resume", session: { runtime: "local", hash }, target: { kind: "tab", tabId: SITE.id } });
        assert.equal(resumed.result?.ok, true, JSON.stringify(resumed));
        await bg2.context.__mlUserRunActionForTest(hash, "send", { text: "still there?", surface: "hud" });
        await until(() => turns() > 0 && !bg2.context.__mlRunStateForTest().controllers.includes(hash));
        const ok = await command(bg2, { type: "session.release", session: { runtime: "local", hash } });
        assert.equal(ok.result?.ok ?? ok.ok, true, JSON.stringify(ok));
        await until(() => copiesOf(ch, ask.id).some((a) => a.state !== "pending"), 3000);
        await sleep(300);
        const settled = copiesOf(ch, ask.id).filter((a) => a.state !== "pending");
        assert.equal(settled.length, 1, `one settled copy (${JSON.stringify(copiesOf(ch, ask.id).map((a) => a.state))})`);
    }));

test("after a release before any turn, the run's tab is sent nothing of the ended ask: the event goes to the session index only", T, () =>
    restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        const from = bg2.tabMessages.length;
        const toTab = () => bg2.tabMessages.slice(from).map((args) => JSON.stringify(args));
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        const ch = sessionChannel(bg2, hash);
        await command(bg2, { type: "session.release", session: { runtime: "local", hash } });
        await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting));
        await until(() => copiesOf(ch, ask.id).some((a) => a.state === "ended"), 1500).catch(() => {});
        assert.ok(copiesOf(ch, ask.id).some((a) => a.state === "ended"), "positive control: the index has the ended copy");
        assert.deepEqual(toTab().filter((m) => m.includes(ask.id)), [], "no message to the tab names the ask");
    }));

test("a release before any turn leaves the released session's saved flag, title and status as they were; its order stamp moves, as every event the index takes moves it (the host's own ended copy too)", T, () =>
    restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        const ch = sessionChannel(bg2, hash);
        const pick = (r) => r && { saved: r.saved, title: r.title, task: r.task, status: r.status };
        const row0 = await indexRow(bg2, hash);
        assert.ok(row0, "positive control: the index lists the session");
        await command(bg2, { type: "session.release", session: { runtime: "local", hash } });
        await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting));
        await until(() => copiesOf(ch, ask.id).some((a) => a.state === "ended"), 1500).catch(() => {});
        const row1 = await indexRow(bg2, hash);
        assert.deepEqual(pick(row1), pick(row0), "the row's saved flag, title, task and status are as they were");
        assert.ok(row1.lastTs >= row0.lastTs, "the order stamp never moves back");
    }));

test("a session the store evicts before any turn is not listed again by the settle of the ask its old worker left waiting: the eviction drops the row before it ends the tasks", T, () =>
    restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        assert.ok(await indexRow(bg2, hash), "positive control: the index lists the session");
        // The store's budget lowered to almost nothing: the sweep evicts the saved session, removing its index row first
        // (sw-sessions.ts `onEvict`), then ends its tasks (`onEvicted`), which settles the stored ask with no row to name.
        bg2.setSync({ sessionStoreBudgetMB: 0.0001 });
        await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting), 3000);
        await sleep(300);
        assert.equal(await indexRow(bg2, hash), undefined, "no row for the evicted session");
    }));

test("a session deleted before any turn is not listed again by the settle of the ask its old worker left waiting", T, () =>
    restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        assert.ok(await indexRow(bg2, hash), "positive control: the index lists the session");
        const ok = await command(bg2, { type: "session.delete", session: { runtime: "local", hash } });
        assert.equal(ok.result?.ok ?? ok.ok, true, JSON.stringify(ok));
        await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting));
        await sleep(300);
        assert.equal(await indexRow(bg2, hash), undefined, "no row for the deleted session");
    }));

// --- a settle before the new worker has restored its session index ---
// The new worker's session index is restored from the session store once the store opens (sw-sessions.ts
// `sessionsLoaded`). A task row read back before then (the task list opening) ends the old worker's ask with its row's
// end, but the index cannot yet tell a listed session from a deleted one: the ended event waits for the load, then goes
// to the index only when the session is listed there.

const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };

/** `idb` whose open of the session store (`ml-saved-sessions`) waits on `gate`; every other database opens at once. */
function heldOpen(idb, gate) {
    return new Proxy(idb, {
        get(t, k) {
            if (k !== "open") { const v = Reflect.get(t, k); return typeof v === "function" ? v.bind(t) : v; }
            return (name, version) => {
                if (name !== "ml-saved-sessions") return t.open(name, version);
                const req = { result: undefined, error: null };
                void gate.then(() => {
                    const r = t.open(name, version);
                    r.onupgradeneeded = (e) => { req.result = r.result; req.onupgradeneeded?.(e); };
                    r.onsuccess = (e) => { req.result = r.result; req.onsuccess?.(e); };
                    r.onerror = (e) => { req.error = r.error; req.onerror?.(e); };
                });
                return req;
            };
        },
    });
}

/** Remove session `hash`'s saved row from the session store, as if it was deleted while no worker ran. */
async function dropSavedRow(idb, hash) {
    const db = await new Promise((res, rej) => { const r = idb.open("ml-saved-sessions"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => { const tx = db.transaction("sessions", "readwrite"); tx.objectStore("sessions").delete(hash); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
    db.close();
}

/** Count the unhandled rejections while `f` runs. */
async function rejectionsDuring(f) {
    const seen = [];
    const on = (e) => { seen.push(e); };
    process.on("unhandledRejection", on);
    try { await f(); await sleep(100); } finally { process.off("unhandledRejection", on); }
    return seen;
}

test("a task row read back before the new worker restores its session index ends the old worker's ask in the restored history: exactly one ended copy, no waiting ask", T, async () => {
    let open;
    const gate = new Promise((r) => { open = r; });
    await restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        // The task list opening reads the row back: its cell has ended, so the row ends and settles its ask, with the open held.
        await bg2.send({ type: "TASK_LIST" }, EXT);
        await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting), 3000);
        assert.equal((bg2.sessionStore.ml_run_log ?? []).filter((e) => e.kind === "task-ask" && e.reason === "ended" && e.detail?.ask === ask.id).length, 1, "the settle ran before the load: one ended record");
        open();
        await until(async () => !!(await indexRow(bg2, hash)), 3000).catch(() => {});
        assert.ok(await indexRow(bg2, hash), "positive control: after the load the index lists the session");
        const ch = sessionChannel(bg2, hash);
        await until(() => copiesOf(ch, ask.id).some((a) => a.state === "ended"), 3000).catch(() => {});
        await sleep(300);
        assert.equal(copiesOf(ch, ask.id).filter((a) => a.state === "ended").length, 1, `one ended copy in the restored history (${JSON.stringify(copiesOf(ch, ask.id).map((a) => a.state))})`);
        assert.deepEqual(ch.pending(), [], "the restored history shows no waiting ask");
    }, { openHeld: gate });
});

test("a task row read back before the load, of a session the store no longer lists, adds nothing to the index and throws nothing", T, async () => {
    let open;
    const gate = new Promise((r) => { open = r; });
    const seen = await rejectionsDuring(() => restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        await bg2.send({ type: "TASK_LIST" }, EXT);
        await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting), 3000);
        assert.equal((bg2.sessionStore.ml_run_log ?? []).filter((e) => e.kind === "task-ask" && e.reason === "ended" && e.detail?.ask === ask.id).length, 1, "positive control: the settle ran, with its record");
        open();
        await sleep(500);
        assert.equal(await indexRow(bg2, hash), undefined, "no row for a session the store does not list");
    }, { openHeld: gate, unlisted: true }));
    assert.deepEqual(seen.map(String), [], "no unhandled rejection");
});

// --- a settle whose run-log read or write fails ---
// The settle of a read-back ask reads the run log for the asks already recorded ended, so none is sent twice. A failed
// read counts as none recorded yet: the ask is still settled and its ended event still goes out, since the row no longer
// holds it. A failed write loses only the record. Either way the person's card ends once.

const keysOf = (k) => (typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? {}));

test("after a restart, a release before any turn whose run-log read fails still ends the old worker's ask on the session channel: one ended copy, no waiting ask, nothing thrown", T, async () => {
    const fail = { on: false };
    let seen = [];
    await restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        const ch = sessionChannel(bg2, hash);
        await until(() => copiesOf(ch, ask.id).length > 0);
        fail.on = true;
        seen = await rejectionsDuring(async () => {
            const ok = await command(bg2, { type: "session.release", session: { runtime: "local", hash } });
            assert.equal(ok.result?.ok ?? ok.ok, true, JSON.stringify(ok));
            await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting));
            await until(() => copiesOf(ch, ask.id).some((a) => a.state === "ended"), 1500).catch(() => {});
            await sleep(300);
        });
        fail.on = false;
        assert.equal(copiesOf(ch, ask.id).filter((a) => a.state === "ended").length, 1, `one ended copy (${JSON.stringify(copiesOf(ch, ask.id).map((a) => a.state))})`);
        assert.deepEqual(ch.pending(), [], "the session channel shows no waiting ask");
    }, { sessionFails: { get: (k) => fail.on && keysOf(k).includes("ml_run_log") } });
    assert.deepEqual(seen, [], "nothing thrown");
});

test("after a restart, a release before any turn whose run-log write fails ends the ask on the session channel once; only the record is lost, and nothing is thrown", T, async () => {
    const fail = { on: false };
    let seen = [];
    await restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        const ask = (bg2.sessionStore[`ml_tasks:${hash}`] ?? []).find((t) => t.askWaiting).askWaiting;
        const ch = sessionChannel(bg2, hash);
        await until(() => copiesOf(ch, ask.id).length > 0);
        fail.on = true;
        seen = await rejectionsDuring(async () => {
            await command(bg2, { type: "session.release", session: { runtime: "local", hash } });
            await until(() => !(bg2.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting));
            await until(() => copiesOf(ch, ask.id).some((a) => a.state === "ended"), 1500).catch(() => {});
            await sleep(300);
        });
        fail.on = false;
        assert.equal(copiesOf(ch, ask.id).filter((a) => a.state === "ended").length, 1, `one ended copy (${JSON.stringify(copiesOf(ch, ask.id).map((a) => a.state))})`);
        assert.deepEqual(ch.pending(), [], "the session channel shows no waiting ask");
        const ended = (bg2.sessionStore.ml_run_log ?? []).filter((e) => e.kind === "task-ask" && e.reason === "ended" && e.detail?.ask === ask.id);
        assert.equal(ended.length, 0, "the failed write lost the record (the stated loss)");
    }, { sessionFails: { set: (o) => fail.on && keysOf(o).includes("ml_run_log") } });
    assert.deepEqual(seen, [], "nothing thrown");
});

/** The run-log lines of the new worker's housekeeping log, without their time. The dump writes what is buffered first. */
async function settleLines(bg) {
    const dump = await bg.send({ type: "DUMP_HOUSEKEEPING" }, EXT);
    return dump.data.filter((e) => e.subsystem === "run-log").map(({ t: _t, ...line }) => line);
}

/** Release the run before any turn and wait until its stored ask is cleared from its row and its record is written or lost. */
async function releaseAndSettle(bg, hash) {
    await command(bg, { type: "session.release", session: { runtime: "local", hash } });
    await until(() => !(bg.sessionStore[`ml_tasks:${hash}`] ?? []).some((t) => t.askWaiting));
    await sleep(300);
}

/** The one line a settle of one ask leaves for a run-log failure: the run's id and the count, and nothing else. */
const settleLine = (kind, hash) => ({ level: "warn", subsystem: "run-log", kind, key: hash, detail: { asks: 1 }, origin: "worker" });

test("a settle whose run-log read fails leaves one warn housekeeping line with the run's id and the number of asks, and nothing else", T, async () => {
    const fail = { on: false };
    await restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        fail.on = true;
        await releaseAndSettle(bg2, hash);
        assert.deepEqual(await settleLines(bg2), [settleLine("settle-read-failed", hash)]);
    // The first read of the run log fails and no other, so the write goes through.
    }, { sessionFails: { get: (k) => { if (!fail.on || !keysOf(k).includes("ml_run_log")) return false; fail.on = false; return true; } } });
});

test("a settle whose run-log write fails leaves one warn housekeeping line with the run's id and the number of asks, and nothing else", T, async () => {
    const fail = { on: false };
    await restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        fail.on = true;
        await releaseAndSettle(bg2, hash);
        fail.on = false;
        assert.deepEqual(await settleLines(bg2), [settleLine("settle-write-failed", hash)]);
    }, { sessionFails: { set: (o) => fail.on && keysOf(o).includes("ml_run_log") } });
});

test("a settle whose run-log read and write succeed leaves no housekeeping line", T, async () => {
    await restartedWithWaitingAsk(async (bg2, _turns, hash) => {
        await releaseAndSettle(bg2, hash);
        assert.ok((bg2.sessionStore.ml_run_log ?? []).some((e) => e.kind === "task-ask" && e.reason === "ended"), "positive control: the settle ran, with its record");
        assert.deepEqual(await settleLines(bg2), []);
    });
});
