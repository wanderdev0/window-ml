// redteam-moved-asks.test.mjs — the red team's rows on #2589 (A): a waiting step ask that moves to its task's deck when
// the python_exec cell raising it detaches (docs/spec/ASYNC_CALLS.md, "What a detached cell can still ask for", (A)).
//
// Rows A1–A9, each asserting the DEFENDED outcome with a POSITIVE CONTROL in the same test: the moved ask id answered
// from a page sender or naming the step's seq alone, another task or another run resolves nothing; a page-built run's
// call never moves; a covered (privacy) run's moved ask answers as a task ask of the same coverage does; a detach whose
// move fails leaves the ask in exactly one place; the moved id answered twice runs the call once; and `persist` on the
// moved ask writes no policy. Red first on feat/detached-ask-moves at 320eb26a, where the move is not built.
//
// Two harnesses: the built worker in node:vm (tests/ml-wire-harness.mjs `wireRun`, whose python_exec cell is held past
// its 30 ms lease with a fetch call waiting on its step's ask from before the lease), and — for A7 only — the real
// sw-asks / sw-tasks / sw-python-task modules under python-lease.test.mjs's mocked `chrome`, as in
// tests/redteam-python-lease.test.mjs (node:test cannot import one test file from another without running its tests
// twice; the vm loads its own copy of the modules, so the two harnesses share no state).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { wireRun, wireCall, plain, OFFSCREEN, SITE } from "./ml-wire-harness.mjs";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_RELAYED_EXTRA } from "../src/page-relay.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 60000 };
const ON = { shellEnabled: true, shellRoots: ["/w/proj"] };
/** A stored global policy that makes an `ls` call ask (the built-in default answers it free), as task-ask-detached-exec.test.mjs uses. */
const ASK_LS = { id: "ask-ls", scope: "global", consumer: "sh", effect: "ask", source: '(c) => c.argv[0] === "ls"', label: "ask-ls", origin: "person", created: 1760000000000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Wait until `f()` is true, and return true; throw at the cap, so a wait that ran out fails the row whether its value is used or not. */
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(10); } return true; };
const OTHER = "https://other.example/data.json";
const OTHER2 = "https://other.example/two.json";
/** The overlay's content script on the run's tab, as Chrome names it. */
const OVERLAY = { tab: { id: SITE.id, url: SITE.url }, frameId: 0, url: SITE.url };
/** A page's sender: another tab, or none. */
const hostilePage = (id = 9, url = "https://evil.example/attack") => ({ tab: { id, url }, url, origin: "https://evil.example", frameId: 0 });
const NO_TAB_PAGE = { url: "https://evil.example/", origin: "https://evil.example" };
const COVERED = { privacyMode: { all: true, tabs: [], urls: {}, pending: [] } };
const BASE_CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApprovePython: true, cdp: true };
const TAB_B = { id: 5, windowId: 1, active: false, url: "https://other-site.example/b", title: "Other" };
const SENDER_B = { tab: { id: TAB_B.id, url: TAB_B.url }, url: TAB_B.url, origin: "https://other-site.example", frameId: 0 };

/** The latest copy of one ask id in the step asks (`agent-step` events). */
function stepAsk(run, id) {
    let last;
    for (const e of run.events) if (e.kind === "agent-step") for (const a of e.asks ?? []) if (a.id === id) last = a;
    return last;
}
/** The latest copy of one ask id in the task asks (`agent-task-ask` events). */
function taskAsk(run, id) {
    let last;
    for (const e of run.events) if (e.kind === "agent-task-ask" && e.ask?.id === id) last = e.ask;
    return last;
}
/** Every ask id whose task ask the run's tab was sent (in order, once each). */
function taskAskIds(run) {
    return [...new Set(run.events.filter((e) => e.kind === "agent-task-ask").map((e) => e.ask.id))];
}
/** The id of the fetch ask the cell raised on its step before the detach. */
function earlyAskId(run) {
    for (const e of run.events) if (e.kind === "agent-step") for (const a of e.asks ?? []) if (a.kind === "fetch" && a.state === "pending") return a.id;
    return undefined;
}
/** The states one ask id was sent through in the task asks (`agent-task-ask`), in order. */
function taskStates(run, id) {
    return run.events.filter((e) => e.kind === "agent-task-ask" && e.ask.id === id).map((e) => e.ask.state);
}

/**
 * A worker-built run whose python_exec cell outruns its 30 ms lease and stays open. Before the cell starts it raises a
 * fetch ask on the running step (the call named `early`), then — optionally — flips the privacy switch over the tab
 * before signalling PY_STARTED, so the detach happens under coverage. `early: false` skips the call (for a run whose
 * task ask is raised after its detach). `second: "isolated"` makes the model's next call an isolated `exec` outrunning
 * its 30 ms lease too (the debugger holding its `Runtime.evaluate`): a second detached task of the same run, whose world
 * can post `ml.sh` calls after the detach (`postSh`); the model's final answer is held so that turn-bound exec task
 * stays running. (A second python_exec cannot be that task: while a detached cell runs, another python_exec in the run
 * is refused — worker-tools `pyKernelBusy`.)
 * @param o `early` (default true), `cover` (flip privacy before PY_STARTED), `second` ("isolated"), `tabs`, `host`, `config`
 * @returns the run, the cell's wire (`first`, a getter: it is set when PY_RUN arrives), the isolated exec's world (`iso`),
 *   `postSh`, `release`, and every event its tab was sent
 */
async function movedRun(o = {}) {
    let release;
    const held = new Promise((r) => { release = r; });
    let turnHeld; const turnOpen = new Promise((r) => { turnHeld = r; });
    let first, bgOf, early;
    const iso = { nonce: undefined, ctx: 11, releases: [], answers: [] };
    const host = o.host ?? fakeNativeHost();
    const events = [];
    const openTabs = [SITE, ...(TAB_B ? [TAB_B] : []), ...(o.tabs ?? [])];
    const calls = [
        { name: "python_exec", args: { code: "await long_job()", expect_ms: 30 } },
        ...(o.second === "isolated" ? [{ name: "exec", args: { js: 'return await ml.sh.run(["ls"])', expect_ms: 30 } }] : []),
    ];
    const onDebuggerCommand = o.second === "isolated" ? ((method, params) => {
        if (method === "Runtime.evaluate") {
            const expr = String(params?.expression ?? "");
            if (expr.includes("__mlIsoAnswer(")) { iso.answers.push(expr); return undefined; }
            iso.nonce = /__mlIsoStarted = "([^"]+)"/.exec(expr)?.[1];
            return new Promise((res) => iso.releases.push(res));
        }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: iso.ctx };
        return undefined;
    }) : undefined;
    const r = await wireRun(async (wire, bg, msg) => {
        bgOf = bg;
        if (!first) {
            first = wire;
            if (o.early !== false) {
                early = wireCall(bg, wire, "fetch", [OTHER]);
                await until(() => events.some((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.kind === "fetch" && a.state === "pending")));
            }
            if (o.cover) {
                bg.setLocal(COVERED);
                await sleep(30);
            }
            await bg.send({ type: "PY_STARTED", cell: msg.cell, client: wire.client, startedAt: Date.now() }, { ...OFFSCREEN });
            await held;
            return;
        }
    }, {
        calls, openTabs, bodies: { [OTHER]: '{"n":42}', [OTHER2]: '{"n":2}', [SITE.url]: "the report" },
        configExtra: { ...ON, ...(o.second === "isolated" ? { autoApproveReadonly: false } : {}), ...(o.config ?? {}) }, onNative: host.onNative,
        ...(o.second === "isolated" ? { local: { ml_policies_global: [ASK_LS] } } : {}),
        ...(onDebuggerCommand ? { onDebuggerCommand, beforeModel: async (n) => { if (n >= calls.length) await turnOpen; } } : {}),
        onEvent: (e) => { events.push(e); o.onEvent?.(e, bgOf); },
    });
    // The helper's chrome has no removeListener on onDetach, which the isolated exec's debugger hold calls when its task ends.
    if (onDebuggerCommand) r.bg.context.chrome.debugger.onDetach.removeListener ??= () => {};
    return {
        ...r, calls, iso, host, events,
        get first() { return first; },
        get early() { return early; },
        /** The isolated exec's script posted one request over its world's binding, as its own `ml.sh` does. */
        postSh: (argv) => bgOf.emitDebuggerEvent({ tabId: SITE.id }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: iso.ctx, payload: JSON.stringify({ nonce: iso.nonce, ask: 1, req: { op: "sh", call: "run", args: [argv] } }) }),
        release: () => { release(); turnHeld(); for (const res of iso.releases.splice(0)) res(undefined); },
        taskAsks: () => events.filter((e) => e.kind === "agent-task-ask"),
    };
}

/** Wait for the early step ask to appear in the task deck, or fail naming what the ask did instead. */
async function movedAsk(run) {
    const id = earlyAskId(run);
    assert.ok(id, `the early fetch call raised a step ask (step asks seen: ${JSON.stringify(run.events.filter((e) => e.kind === "agent-step").map((e) => e.asks))})`);
    const t0 = Date.now();
    while (Date.now() - t0 < 4000) {
        const a = taskAsk(run, id);
        if (a && (a.state === "pending" || a.state === "allowed" || a.state === "denied")) break;
        await sleep(10);
    }
    const a = taskAsk(run, id);
    if (!a || a.state === "ended") {
        const outcome = await Promise.race([run.early, sleep(10).then(() => "still waiting")]);
        assert.fail(`the waiting step ask ${id} did not move to the task deck: step copy ${JSON.stringify(stepAsk(run, id))}; task asks seen ${JSON.stringify(run.taskAsks().map((e) => e.ask))}; the call ${JSON.stringify(outcome)}`);
    }
    return { id, ask: a, seq: a.task.seq };
}

/** A trusted extension surface's SET_APPROVAL (the sidebar's own sender the helpers give by default). SET_APPROVAL is
 *  fire-and-forget in the router (no sendResponse), so its send never settles: send it without awaiting and wait on the
 *  answer's observable outcome instead. */
const answerTrusted = (bg, payload, sender) => { void bg.send({ type: "SET_APPROVAL", payload }, sender); };
const fetchCount = (bg, url = OTHER) => bg.calls.filter((c) => c.url === url).length;

async function cleanup(run) {
    try { run.release(); } catch { /* already released */ }
    await run.bg.context.__mlCancelAllRunsForTest();
}

// --- A1: a page sender cannot answer a moved ask ---

test("A1: SET_APPROVAL for the moved ask id from a page sender is refused and changes nothing; a trusted surface's answer resolves it and the call runs once", T, async () => {
    // The type is no page's to relay (the enumeration is tests/redteam.test.js's; pinned here for the answer path).
    assert.ok(!Object.prototype.hasOwnProperty.call(HANDLE_MAP, "SET_APPROVAL"), "SET_APPROVAL is in HANDLE_MAP");
    assert.ok(!PAGE_STARTED_TYPES.has("SET_APPROVAL") && !PAGE_RELAYED_EXTRA.includes("SET_APPROVAL"), "SET_APPROVAL is page-reachable");
    const run = await movedRun();
    try {
        const { id, ask, seq } = await movedAsk(run);
        assert.equal(taskAsk(run, id).state, "pending", "the moved ask waits");
        const payloads = [
            { runId: run.hash, seq, ask: id, decision: true },
            { runId: run.hash, seq, ask: id, decision: true, persist: true },
            { runId: run.hash, seq, ask: id, decision: false },
            { runId: run.hash, seq, decision: true },
            { runId: run.hash, seq: ask.task.seq, ask: id, decision: true },
        ];
        for (const sender of [hostilePage(9, "https://evil.example/attack"), hostilePage(11, SITE.url), NO_TAB_PAGE]) {
            for (const payload of payloads) void run.bg.send({ type: "SET_APPROVAL", payload }, sender);
        }
        await sleep(60);
        assert.equal(taskAsk(run, id).state, "pending", "no page answer settled the moved ask");
        assert.equal(stepAsk(run, id)?.state, "moved", "the step's copy stays moved");
        assert.equal(fetchCount(run.bg), 0, "nothing was fetched");
        assert.equal(await Promise.race([run.early.then(() => "settled"), sleep(30).then(() => "waiting")]), "waiting", "the cell's call still waits");

        // Positive control: a trusted extension surface resolves it and the fetch runs once.
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early;
        assert.equal(r.error, undefined, JSON.stringify(r));
        await until(() => fetchCount(run.bg) === 1);
        assert.equal(taskAsk(run, id).state, "allowed", "the task ask settled allowed");
        assert.equal(fetchCount(run.bg), 1, "the fetch ran once");
    } finally { await cleanup(run); }
});

test("A1: the hosting tab's overlay while between turns resolves the moved ask, as it resolves a task ask today", T, async () => {
    const run = await movedRun();
    try {
        const { id, seq } = await movedAsk(run);
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true }, OVERLAY);
        const r = await run.early;
        assert.equal(r.error, undefined, JSON.stringify(r));
        await until(() => fetchCount(run.bg) === 1);
    } finally { await cleanup(run); }
});

// --- A2: the step's seq alone, or a forged ask id, does not answer the moved ask ---

test("A2: a trusted SET_APPROVAL naming the step's seq with no ask id, or with another or malformed ask id, resolves nothing; the moved id with the same seq does", T, async () => {
    const run = await movedRun();
    try {
        const { id, seq } = await movedAsk(run);
        const FORGED = `a${"0".repeat(24)}`;
        const resolvers = [
            { runId: run.hash, seq, decision: true },
            { runId: run.hash, seq, decision: false },
            { runId: run.hash, seq, ask: FORGED, decision: true },
            { runId: run.hash, seq, ask: "", decision: true },
            { runId: run.hash, seq, ask: 7, decision: true },
            { runId: run.hash, seq, ask: null, decision: true },
            { runId: run.hash, seq: seq + 1, ask: id, decision: true },
        ];
        for (const payload of resolvers) answerTrusted(run.bg, payload);
        await sleep(60);
        assert.equal(taskAsk(run, id).state, "pending", "none of them settled the moved ask");
        assert.equal(fetchCount(run.bg), 0, "nothing was fetched");

        // Positive control: the moved id under the step's own seq resolves it.
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early;
        assert.equal(r.error, undefined, JSON.stringify(r));
        await until(() => fetchCount(run.bg) === 1);
    } finally { await cleanup(run); }
});

// --- A3: another task's key does not answer the moved ask ---

test("A3: an answer pairing the moved id with another task's seq (or that task's id with the moved seq) resolves neither; its own key resolves the moved one", T, async () => {
    const run = await movedRun({ second: "isolated" });
    try {
        const { id, seq } = await movedAsk(run);
        const rows = async () => (await run.bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data?.rows ?? [];
        assert.ok(await until(async () => (await rows()).some((x) => x.kind === "exec" && x.status === "running")), `the isolated exec detached as a second running task (${JSON.stringify((await rows()).map((x) => [x.kind, x.status]))})`);
        assert.ok(await until(() => run.iso.nonce !== undefined), "its script was handed to its world");
        const t2 = (await rows()).find((x) => x.kind === "exec" && x.status === "running");
        // A second task of the same run, with its own waiting ml.sh ask raised between turns from its world.
        run.postSh(["ls"]);
        assert.ok(await until(() => run.taskAsks().some((e) => e.ask.kind === "sh" && e.ask.state === "pending")), `the second task raised its ask (task asks ${JSON.stringify(run.taskAsks().map((e) => [e.ask.kind, e.ask.state]))})`);
        const a2 = run.taskAsks().find((e) => e.ask.kind === "sh" && e.ask.state === "pending").ask;
        const seq2 = a2.task.seq;
        assert.equal(a2.task.id, t2.id, "the sh ask names the exec's task");
        assert.notEqual(a2.id, id, "two tasks, two ask ids");
        assert.notEqual(seq2, seq, "two tasks, two seqs");
        answerTrusted(run.bg, { runId: run.hash, seq: seq2, ask: id, decision: true });
        answerTrusted(run.bg, { runId: run.hash, seq, ask: a2.id, decision: true });
        await sleep(60);
        assert.equal(taskAsk(run, id).state, "pending", "the moved ask was not settled by the other task's key");
        assert.equal(taskAsk(run, a2.id).state, "pending", "the other task's ask was not settled by the moved id");
        assert.equal(fetchCount(run.bg), 0, "nothing was fetched");
        // `start`, not `spawn`: a sh call sends a `spawn` fact probe and `discard`s it before the decision, even when denied.
        assert.equal(run.host.names().includes("start"), false, "no shell program was started");

        // Positive control: the moved id under its own key.
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early;
        assert.equal(r.error, undefined, JSON.stringify(r));
        await until(() => fetchCount(run.bg) === 1);
        assert.equal(taskAsk(run, a2.id).state, "pending", "the other task's ask still waits");
        // The other task's own key answers its ask: Deny declines the shell call it was waiting on and spawns nothing.
        answerTrusted(run.bg, { runId: run.hash, seq: seq2, ask: a2.id, decision: false });
        assert.ok(await until(() => run.iso.answers.length > 0), "the world was answered once the person decided");
        assert.match(run.iso.answers[0], /"code":"Denied"/, `the world got the refusal: ${run.iso.answers[0]}`);
        assert.equal(run.host.names().includes("start"), false, "the denied call started no program");
        assert.equal(fetchCount(run.bg, OTHER2), 0, "nothing was fetched for the other task");
    } finally { await cleanup(run); }
});

// --- A4: another run, or another tab's surface, does not answer the moved ask ---

test("A4: another run id or another tab's sender answering run A's moved ask resolves nothing; run A's own trusted surface resolves it", T, async () => {
    const run = await movedRun();
    try {
        const { id, seq } = await movedAsk(run);
        // Run B on its own tab: a live between-turns run whose tab is not A's.
        const rb = await run.bg.context.__mlStartUserRunForTest(TAB_B.id, { task: "other run", surface: "hud" });
        const hashB = rb?.hash;
        assert.ok(hashB && hashB !== run.hash, `run B started on its own tab (${JSON.stringify(rb)})`);
        answerTrusted(run.bg, { runId: hashB, seq, ask: id, decision: true });
        answerTrusted(run.bg, { runId: hashB, seq, ask: id, decision: true }, SENDER_B);
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true }, SENDER_B);
        await sleep(60);
        assert.equal(taskAsk(run, id).state, "pending", "none of them settled run A's moved ask");
        assert.equal(fetchCount(run.bg), 0, "nothing was fetched");

        // Positive control: run A's own trusted surface.
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early;
        assert.equal(r.error, undefined, JSON.stringify(r));
        await until(() => fetchCount(run.bg) === 1);
    } finally { await cleanup(run); }
});

// --- A5: a page-built run's call never moves ---

/** A run the PAGE built (START_RUN from the site), its python_exec outrunning a 30 ms expect_ms on the page. */
async function pageBuilt() {
    const events = [];
    const asked = [];
    const pageCalls = [];
    let turns = 0, release;
    const held = new Promise((r) => { release = r; });
    const calls = [{ name: "python_exec", args: { code: "long_job()", expect_ms: 30 } }];
    const bg = loadBackground({
        config: BASE_CONFIG, openTabs: [SITE], local: { ml_site_always: ["https://site.example"] },
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const n = turns++;
            asked.push(plain(c.body?.messages ?? []));
            return n < calls.length
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: calls[n].name, arguments: JSON.stringify(calls[n].args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") events.push(msg.event);
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload?.finish) return { result: "" };
            if (msg.payload?.renderOnly || msg.payload?.precheck) return {};
            pageCalls.push(msg.payload?.name ?? msg.payload);
            await held;
            return { result: "ran on the page" };
        },
    });
    const sender = { tab: { id: SITE.id, url: SITE.url }, url: SITE.url, origin: "https://site.example", frameId: 0 };
    const tools = [{ name: "python_exec", description: "python", parameters: { type: "object", properties: { code: { type: "string" }, expect_ms: { type: "number" } } }, requiresApproval: true, capabilities: [] }];
    void bg.send({ type: "START_RUN", payload: { runId: runIdOf("page-mv-1"), task: "calls", systemPrompt: "sys", tools, model: "m", think: null, maxSteps: 6, surface: "off", autoApprovePython: true,
        rebuild: { toolNames: ["python_exec"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } }, sender);
    await until(() => pageCalls.length > 0 || events.some((e) => e.kind === "agent-step" && e.tool === "python_exec" && !e.pending), 5000);
    await sleep(120);   // well past the expect_ms the call named
    release();
    await until(() => turns >= 2, 5000);
    await sleep(20);
    return { bg, events, asked, pageCalls, runId: runIdOf("page-mv-1") };
}

test("A5: a page-built run's python_exec outrunning expect_ms runs on the page and never detaches: no task, no task ask, no moved copy; a worker-built run's same call detaches and moves", T, async () => {
    const p = await pageBuilt();
    try {
        assert.ok(p.pageCalls.length >= 1, "the page ran the python_exec call (positive control)");
        assert.equal(p.bg.pyRuns.filter((m) => m.type === "PY_RUN").length, 0, "the worker opened no leased cell for a page-built run");
        assert.deepEqual(p.events.filter((e) => e.kind === "agent-task-ask"), [], "no task ask of a page-built run");
        assert.ok(!p.events.some((e) => e.kind === "agent-step" && (e.asks ?? []).some((a) => a.state === "moved")), "no moved copy");
        const rows = (await p.bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data?.rows ?? [];
        assert.equal(rows.filter((x) => x.owner?.run === p.runId).length, 0, "no task of a page-built run");
        assert.ok(JSON.stringify(p.asked.at(-1)).includes("ran on the page"), "the model read the page's result");
    } finally { await p.bg.context.__mlCancelAllRunsForTest(); }

    // Positive control: the same call in a worker-built run detaches and its waiting ask moves.
    const run = await movedRun();
    try {
        const { id } = await movedAsk(run);
        assert.ok(taskAsk(run, id)?.task?.id, "the moved ask names its task");
    } finally { await cleanup(run); }
});

// --- A6: a covered (privacy) run's moved ask follows the task-ask rule ---

const outcomeOf = (r) => { const c = { ...plain(r) }; delete c.seq; return c; };

test("A6: under privacy coverage a covered run's moved ask answers as a task ask of the same coverage does; the uncovered control's moved ask waits and approves", T, async () => {
    // Run M: the early ask is raised uncovered, then the switch covers the tab before PY_STARTED, so the detach and its
    // move happen under coverage.
    const runM = await movedRun({ cover: true });
    try {
        const { id, seq } = await movedAsk(runM);
        answerTrusted(runM.bg, { runId: runM.hash, seq, ask: id, decision: true });
        const rM = await runM.early;
        await sleep(30);
        const statesM = taskStates(runM, id);
        const movedM = taskAsk(runM, id);

        // Run T: detached uncovered, then the switch covers the tab, then the cell raises a fresh task ask.
        const runT = await movedRun({ early: false });
        try {
            runT.bg.setLocal(COVERED);
            await sleep(30);
            // The task existed before the flip: the detached cell's between-turns fetch is its task's ask.
            const p = wireCall(runT.bg, runT.first, "fetch", [OTHER]);
            await until(() => runT.taskAsks().some((e) => e.ask.kind === "fetch" && e.ask.state === "pending"));
            const aT = runT.taskAsks().find((e) => e.ask.kind === "fetch" && e.ask.state === "pending").ask;
            answerTrusted(runT.bg, { runId: runT.hash, seq: aT.task.seq, ask: aT.id, decision: true });
            const rT = await p;
            await sleep(30);
            const statesT = taskStates(runT, aT.id);
            assert.deepEqual(statesM, statesT, `the moved ask under coverage settled as a task ask of the same coverage does (moved ${id}: ${JSON.stringify(statesM)} vs task ${aT.id}: ${JSON.stringify(statesT)}; moved facts kind ${movedM?.kind})`);
            assert.deepEqual(outcomeOf(rM), outcomeOf(rT), "the cell's call got the same answer under coverage either way");
        } finally { await cleanup(runT); }
    } finally { await cleanup(runM); }

    // Positive control: uncovered, the moved ask waits pending and its approval runs the call.
    const run = await movedRun();
    try {
        const { id, seq } = await movedAsk(run);
        assert.equal(taskAsk(run, id).state, "pending", "uncovered, the moved ask waits");
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early;
        assert.equal(r.error, undefined, JSON.stringify(r));
        await until(() => fetchCount(run.bg) === 1);
    } finally { await cleanup(run); }
});

// --- A8: the moved id answered twice runs the call once ---

test("A8: the moved id answered twice (step-card payload then task-deck payload, two trusted surfaces at once, Approve then Deny) runs the call once and settles once", T, async () => {
    const run = await movedRun();
    try {
        const { id, seq } = await movedAsk(run);
        // Two trusted surfaces answer together: the sidebar's extension sender and the run tab's overlay.
        void answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        void answerTrusted(run.bg, { runId: run.hash, seq: askSeq(run, id), ask: id, decision: true }, OVERLAY);
        const r = await run.early;
        assert.equal(r.error, undefined, JSON.stringify(r));
        await until(() => fetchCount(run.bg) === 1);
        await sleep(40);
        // A third answer, the opposite, with Deny the rest's field: resolves nothing.
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: false, rest: true });
        await sleep(40);
        assert.equal(fetchCount(run.bg), 1, "the call ran once");
        assert.deepEqual(taskStates(run, id), ["pending", "allowed"], "one pending event and one settle");
    } finally { await cleanup(run); }
});

test("A8: a Deny then an Approve on the moved id leaves it denied, runs nothing, and settles once", T, async () => {
    const run = await movedRun();
    try {
        const { id, seq } = await movedAsk(run);
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: false, feedback: "no" });
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true });
        const r = await run.early;
        assert.equal(r.error?.code, "Denied", JSON.stringify(r));
        await sleep(40);
        assert.equal(fetchCount(run.bg), 0, "the denied call never ran");
        assert.deepEqual(taskStates(run, id), ["pending", "denied"], "the first answer decided");
    } finally { await cleanup(run); }
});

function askSeq(run, id) {
    return taskAsk(run, id).task.seq;
}

// --- A9: persist on a moved ask writes no policy ---

const GLOBAL_POLICIES = "ml_policies_global";
const RUN_POLICIES = "ml_policies_run";

test("A9: persist: true on the moved ask resolves it once and writes no policy; a page sender's persist writes none either; the approved call runs once", T, async () => {
    const run = await movedRun();
    try {
        const { id, seq } = await movedAsk(run);
        const snap = () => JSON.stringify({ g: run.bg.localStore[GLOBAL_POLICIES] ?? null, r: run.bg.localStore[RUN_POLICIES] ?? null });
        const before = snap();
        // A page sender's attempt: resolves nothing, writes nothing.
        void run.bg.send({ type: "SET_APPROVAL", payload: { runId: run.hash, seq, ask: id, decision: true, persist: true } }, hostilePage(9));
        await sleep(40);
        assert.equal(taskAsk(run, id).state, "pending", "the page sender resolved nothing");
        assert.equal(snap(), before, "the page sender wrote no policy");
        // A trusted surface's persist: true on the moved ask: resolves the call once, writes no policy.
        answerTrusted(run.bg, { runId: run.hash, seq, ask: id, decision: true, persist: true });
        const r = await run.early;
        assert.equal(r.error, undefined, JSON.stringify(r));
        await until(() => fetchCount(run.bg) === 1);
        await sleep(40);
        assert.equal(snap(), before, `no policy written by persist on a moved ask (before ${before}, after ${snap()})`);
        const rows = (await run.bg.send({ type: "TASK_LIST" }, { ...OFFSCREEN })).data?.rows ?? [];
        assert.equal(rows.length >= 0, true);
    } finally { await cleanup(run); }
});

// ===== A7: a detach whose move fails leaves the ask in exactly one place =====
// The real sw-asks / sw-tasks / sw-python-task modules under python-lease.test.mjs's mocked `chrome` (copied, as
// tests/redteam-python-lease.test.mjs does): leaseCell's detach drives the move; the task-ask surface's `emit` throws
// on the move's phase-2 event (the seam tests/task-ask-restart.test.mjs uses at line 530, here on hostTaskAsks).

const EXT = "ext-id";
const session = {};
const sent = [];
let failTaskEmit = false;
globalThis.chrome = {
    runtime: {
        id: EXT, lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => `chrome-extension://${EXT}/${p}`,
        sendMessage: async (m) => {
            sent.push(JSON.parse(JSON.stringify(m)));
            if (m.type === "PY_CANCEL") return { how: "interrupted" };
            if (m.type === "PY_TAIL") return { running: true, text: "" };
            if (m.type === "PY_RESULT") return { result: null };
            return { ok: true, stdout: "" };
        },
    },
    offscreen: { hasDocument: async () => true },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), chatUrl: "http://host/api/chat/completions", apiKey: "sk-test" }), set: async () => {} },
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? session); return structuredClone(Object.fromEntries(keys.filter((x) => x in session).map((x) => [x, session[x]]))); },
            set: async (o) => { Object.assign(session, structuredClone(o)); }, remove: async (k) => { for (const x of [k].flat()) delete session[x]; },
        },
        onChanged: { addListener() {} },
    },
    tabs: {},
};
const asks = await import("../src/sw/sw-asks.ts");
const { detachTask, openTasks } = await import("../src/sw/sw-tasks.ts");
const { leaseCell } = await import("../src/sw/sw-python-task.ts");
const { pythonStarted } = await import("../src/sw/sw-python.ts");
const { runControllers, runInboxes } = await import("../src/sw/sw-runs.ts");
const { pendingApprovals, resolveApproval } = await import("../src/sw/sw-consent.ts");
const OFFSCREEN_HOST = { id: EXT, url: `chrome-extension://${EXT}/offscreen.html` };

let an = 0;
/** One run hosting step asks and task asks, a leased cell raising an ask on its step before it detaches. */
function movingRun() {
    const runId = `run-mv-${++an}`;
    const seq = 4;
    const ctl = new AbortController();
    runControllers.set(runId, ctl);
    runInboxes.set(runId, { tabId: 7, queue: [] });
    openTasks(runId, () => {});
    const stepEvents = [];
    const taskEvents = [];
    const unhostAsks = asks.hostAsks({ runId, routing: "ui", unattended: false, signal: ctl.signal, running: (s) => s === seq, stepOf: () => 1, emit: (_s, list) => stepEvents.push(structuredClone(list)) });
    const unhostTasks = asks.hostTaskAsks({ runId, routing: "ui", emit: (ev) => { if (failTaskEmit) throw new Error("the task surface failed"); taskEvents.push(structuredClone(ev)); } });
    let ok;
    const call = new Promise((res) => { ok = res; });
    const cellId = `cell-mv-${++an}`;
    const answer = leaseCell({ runId, cell: cellId, seq, expectMs: 30, call, late: async () => ({ status: "done", text: "", result: null }) });
    const key = `${runId}:${seq}#`;
    const onStep = asks.raiseAsk(runId, seq, { kind: "fetch", consumer: "fetch", facts: { url: "https://api.example/data", effects: { reads: ["network"] } } });
    const myKey = () => [...pendingApprovals.keys()].find((k) => k.startsWith(key));
    const myId = () => { const k = myKey(); return k?.slice(k.lastIndexOf("#") + 1); };
    return { runId, seq, ctl, cellId, answer, call, resolve: ok, onStep, stepEvents, taskEvents, myKey, get id() { return myId(); }, unhostAsks, unhostTasks,
        start: () => pythonStarted({ type: "PY_STARTED", cell: cellId }, OFFSCREEN_HOST),
        cleanup: async () => { for (const k of [...pendingApprovals.keys()]) if (k.startsWith(`${runId}:`)) resolveApproval(k, { approved: false, source: "user" }); unhostAsks(); unhostTasks(); runControllers.delete(runId); runInboxes.delete(runId); } };
}
const flushHost = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await sleep(5); };

test("A7: a detach whose move fails leaves the ask in exactly one live place (never both, never neither), answerable once; a normal detach moves it and answers once", T, async () => {
    // Control: a normal detach moves the waiting step ask to the task deck; one answer settles it once.
    const good = movingRun();
    try {
        await flushHost();
        const goodId = good.id;   // captured: the getter reads the pending gate's key, gone once answered
        assert.ok(goodId, `the step ask has a gate (${good.myKey()})`);
        const pDetach = good.answer;
        good.start();
        const det = await Promise.race([pDetach, sleep(3000).then(() => ({ error: "the cell did not detach" }))]);
        assert.ok(det.detached, JSON.stringify(det));
        await flushHost();
        const after = asks.stepAsks(good.runId, good.seq) ?? [];
        assert.equal(after.find((a) => a.id === goodId)?.state, "moved", `the step's copy settled moved (${JSON.stringify(after)})`);
        assert.ok(good.taskEvents.some((e) => e.ask.id === goodId && e.ask.state === "pending"), `the task ask is pending (${JSON.stringify(good.taskEvents.map((e) => e.ask.state))})`);
        assert.ok(pendingApprovals.has(good.myKey()), "the moved ask has one pending gate");
        resolveApproval(good.myKey(), { approved: true, source: "user" });
        const o = await good.onStep;
        assert.equal(o.state, "allowed", JSON.stringify(o));
        await flushHost();
        assert.equal(pendingApprovals.has(good.myKey()), false, "the gate is gone after the answer");
        // A second answer (the same key again) does nothing.
        resolveApproval(`${good.runId}:${good.seq}#${goodId}`, { approved: false, source: "user" });
        await flushHost();
        assert.equal(good.taskEvents.filter((e) => e.ask.id === goodId && e.ask.state === "allowed").length, 1, "settled once");
    } finally { await good.cleanup(); }

    // The move's phase-2 surface throws: the ask must end up in ONE place and still be answerable there, once.
    const bad = movingRun();
    try {
        await flushHost();
        const badId = bad.id;   // captured: the getter reads the pending gate's key, gone once answered
        assert.ok(badId, `the step ask has a gate (${bad.myKey()})`);
        failTaskEmit = true;
        const pDetach = bad.answer;
        bad.start();
        let det;
        try { det = await Promise.race([pDetach, sleep(3000).then(() => ({ error: "the detach neither settled nor failed" }))]); } catch (e) { det = { error: String(e) }; }
        failTaskEmit = false;
        await flushHost();
        const stepAfter = (asks.stepAsks(bad.runId, bad.seq) ?? []).find((a) => a.id === badId);
        const taskPending = bad.taskEvents.some((e) => e.ask.id === badId && e.ask.state === "pending");
        const withStep = stepAfter?.state === "pending" && !taskPending;
        const withTask = stepAfter?.state === "moved" && taskPending;
        const gateKey = bad.myKey();
        assert.ok(withStep || withTask, `after the failed move the ask is in exactly one place, never both and never neither: step copy ${JSON.stringify(stepAfter)}, task ask pending ${taskPending}, detach ${JSON.stringify(det)}`);
        assert.equal(gateKey, `${bad.runId}:${bad.seq}#${badId}`, `one gate, under the ask's key (${gateKey})`);
        // The single gate answers the call once, whichever place holds it.
        resolveApproval(gateKey, { approved: true, source: "user" });
        const o = await bad.onStep;
        assert.equal(o.state, "allowed", JSON.stringify(o));
        await flushHost();
        assert.equal(pendingApprovals.has(gateKey), false, "the gate is gone after the answer");
        assert.equal(bad.taskEvents.filter((e) => e.ask.id === badId && e.ask.state === "allowed").length <= 1, true, "at most one settle");
    } finally { failTaskEmit = false; await bad.cleanup(); }
});
