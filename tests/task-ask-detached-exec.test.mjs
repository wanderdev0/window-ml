// task-ask-detached-exec.test.mjs — which detached tasks mark their code as the task (docs/spec/ASYNC_CALLS.md, "Asks
// from a detached cell"): a python cell and an isolated exec do, and their later gated calls ask as the TASK
// (`agent-task-ask`, keyed by the task's seq), not on the live step. A detached fetch_url and a detached ml.sh lease run no
// cell code, so nothing of theirs is marked and no task ask is ever raised for them.
//
// The built worker in node:vm (tests/helpers.js `loadBackground`), the model played by a script. The isolated exec is
// REAL: the debugger holds its `Runtime.evaluate`, so it detaches (`expect_ms: 30`), and the script's calls into the
// worker are posted as the world's own binding posts them (`Runtime.bindingCalled`, under the call's nonce, which the
// held expression carries).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fakeNativeHost } from "./fake-native-host.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 30000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) return false; await sleep(5); } return true; };

const SITE_URL = "https://site.example/page";
const DATA = "https://data.example/report";
const CTX = 11;
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", debugMode: "off", autoApproveReadonly: false, cdp: true, shellEnabled: true, shellRoots: ["/w/proj"] };
/** A stored global policy that makes every `ls` ask (no policy answers it free), so a call of it is a card. */
const ASK_LS = { id: "ask-ls", scope: "global", consumer: "sh", effect: "ask", source: '(c) => c.argv[0] === "ls"', label: "ask-ls", origin: "person", created: 1760000000000 };
const call = (name, args) => ({ content: null, tool_calls: [{ id: `c-${name}-${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

// --- an isolated exec that detached: its ml.sh calls ask as its task ---

/** A lease no row outlives, so a slow machine cannot detach the exec before the row's call reaches it. */
const ATTACHED = 60_000;

/**
 * A run on tab 7 whose model calls `exec` once (a script naming ml.sh, so it runs in an isolated world), the debugger
 * holding the script's evaluate so the exec detaches after `expectMs` (30 ms). A row that calls BEFORE the detach passes ATTACHED. `post(req)` posts one request as the script would, over
 * the world's binding; every `Runtime.evaluate` that is not the script itself (the worker's answers to the world) is answered.
 */
async function isolatedRun({ host = fakeNativeHost(), expectMs = 30 } = {}) {
    let turns = 0, bg, nonce;
    let openTurn; const turnHeld = new Promise((res) => { openTurn = res; });
    const releases = [], taskEvents = [], stepAsks = [], answers = [];
    bg = loadBackground({
        config, openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }], indexedDB: new IDBFactory(),
        onNative: host.onNative, local: { ml_site_always: ["https://site.example"], ml_policies_global: [ASK_LS] },
        onDebuggerCommand: (method, params) => {
            if (method === "Runtime.evaluate") {
                const expr = String(params?.expression ?? "");
                if (expr.includes("__mlIsoAnswer(")) { answers.push(expr); return undefined; }
                nonce = /__mlIsoStarted = "([^"]+)"/.exec(expr)?.[1];
                return new Promise((res) => releases.push(res));
            }
            if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame-1" } } };
            if (method === "Page.createIsolatedWorld") return { executionContextId: CTX };
            return undefined;
        },
        onFetch: async (c) => {
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            if (turns++ === 0) return jsonResponse({ choices: [{ message: call("exec", { js: `return await ml.sh.run(["ls"])`, expect_ms: expectMs }) }] });
            // The model's answer after the exec is held: an exec's task ends when the model answers, so the turn stays open.
            await turnHeld;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = msg.event;
                if (e?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } });
                if (e?.kind === "agent-task-ask") taskEvents.push(structuredClone(e));
                for (const a of e?.asks ?? []) if (a.state === "pending" && !stepAsks.some((x) => x.id === a.id)) stepAsks.push({ ...structuredClone(a), seq: e.seq });
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish) return { result: "" };
            if (msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "FROM THE PAGE" };
        },
    });
    // The helper's chrome has no removeListener on onDetach, which the exec's debugger hold calls when its task ends.
    bg.context.chrome.debugger.onDetach.removeListener ??= () => {};
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "run it", hud: "quiet", surface: "hud", maxSteps: 5 }, { approvalRouting: "both" });
    const rows = async () => (await bg.send({ type: "TASK_LIST" }, { id: "test", url: "chrome-extension://test/sidebar/chat.html" })).data.rows.filter((x) => x.owner.run === hash);
    return {
        bg, hash, taskEvents, stepAsks, answers, rows, host,
        held: () => releases.length > 0 && nonce !== undefined,
        /** The script's call into the worker over the world's binding, as its own post does. */
        post: (req) => bg.emitDebuggerEvent({ tabId: 7 }, "Runtime.bindingCalled", { name: "__mlIsoStream", executionContextId: CTX, payload: JSON.stringify({ nonce, ask: 1, req }) }),
        answer: (key, decision) => { const [runId, rest] = key.split(/:(.*)/s); const [seq, ask] = rest.split("#"); void bg.send({ type: "SET_APPROVAL", payload: { runId, seq: Number(seq), ask, decision } }); },
        /** Settle the held script's own evaluate with `value`, the turn still open. */
        settle: (value) => { for (const res of releases.splice(0)) res(value); },
        release: async () => { openTurn(); for (const res of releases) res(undefined); await bg.context.__mlCancelAllRunsForTest(); },
    };
}
const SH_RUN = { op: "sh", call: "run", args: [["ls"]] };
const allKeys = (r) => [...r.bg.context.__mlApprovals.list()].map((g) => g.key);

test("a detached isolated exec's ml.sh call asks as its task: an agent-task-ask naming the exec's task id, and no ask on the step", T, async () => {
    const r = await isolatedRun();
    try {
        assert.ok(await until(() => r.held()), "the script was handed to its world");
        assert.ok(await until(async () => (await r.rows()).some((x) => x.kind === "exec")), "the exec detached");
        const id = (await r.rows()).find((x) => x.kind === "exec").id;
        r.post(SH_RUN);
        assert.ok(await until(() => r.taskEvents.length > 0), `the call raised a task ask (step asks: ${JSON.stringify(r.stepAsks)})`);
        const ev = r.taskEvents.at(-1);
        assert.equal(ev.ask.task.id, id, "the ask names the exec's task");
        assert.equal(ev.ask.state, "pending");
        assert.deepEqual(r.stepAsks, [], "nothing was asked on the live step");
        const key = `${r.hash}:${ev.ask.task.seq}#${ev.ask.id}`;
        assert.ok(allKeys(r).includes(key), `the ask is pending under the task's seq (${key}): ${allKeys(r)}`);
        assert.equal(r.bg.context.__mlApprovals.list().find((g) => g.key === key)?.task?.id, id, "an external approver's descriptor names the task too");
        // Control: the person's answer reaches the call, which the world is then answered.
        await r.answer(key, false);
        assert.ok(await until(() => r.answers.length > 0), "the world was answered once the person decided");
    } finally { await r.release(); }
});

test("the same ml.sh call made BEFORE the exec detaches asks on the step, and raises no task ask", T, async () => {
    const r = await isolatedRun({ expectMs: ATTACHED });
    try {
        assert.ok(await until(() => r.held()), "the script was handed to its world");
        assert.equal((await r.rows()).some((x) => x.kind === "exec"), false, "control: not detached yet");
        r.post(SH_RUN);
        assert.ok(await until(() => r.stepAsks.length > 0), `the call asked on the step (answers ${JSON.stringify(r.answers)})`);
        assert.deepEqual(r.taskEvents, [], "no task ask");
        const ask = r.stepAsks[0];
        const key = `${r.hash}:${ask.seq}#${ask.id}`;
        assert.ok(allKeys(r).includes(key), `the ask is pending under the step's seq (${key}): ${allKeys(r)}`);
        await r.answer(key, false);
        assert.ok(await until(() => r.answers.length > 0), "the world was answered");
        assert.deepEqual(r.taskEvents, [], "still no task ask");
    } finally { await r.release(); }
});

// --- how a detached exec's task ends ---

test("a detached exec that throws ends its task as failed", T, async () => {
    const r = await isolatedRun();
    try {
        assert.ok(await until(() => r.held()), "the script was handed to its world");
        assert.ok(await until(async () => (await r.rows()).some((x) => x.kind === "exec")), "the exec detached");
        r.settle({ result: { type: "object", subtype: "error" }, exceptionDetails: { text: "Uncaught", exception: { description: "Error: boom" } } });
        assert.ok(await until(async () => (await r.rows()).some((x) => x.kind === "exec" && x.status !== "running")), "the task ended");
        assert.equal((await r.rows()).find((x) => x.kind === "exec").status, "failed");
    } finally { await r.release(); }
});

// --- tasks with no cell code are never marked: no task ask is ever raised for them ---
//
// Only a python cell's wire client and an isolated exec's served calls carry the task (the lease's onDetach). A detached
// fetch_url and a detached ml.sh process run no code of the model's that could call anything later, so there is nothing to
// mark and nothing to ask: these rows say it by behaviour, so a change that marks them, or raises a task ask for their own
// call, turns them red. The rows above are their positive control: the same loader, a marked task's ask is raised.

/** A fake host whose `done` events are held until `finish()`, as a long process's are. */
function holdingHost() {
    const host = fakeNativeHost();
    const held = [];
    let end;
    const inner = host.onNative;
    host.onNative = (name, e) => { end = e; return inner(name, { send: (m) => { if (m?.event === "done") { held.push(m); return; } e.send(m); }, close: e.close }); };
    host.finish = () => { for (const m of held.splice(0)) end.send(m); };
    return host;
}

test("a detached ml.sh lease lists as a task of its own and raises no task ask: the call asked on the step, then its process ran on with no cell code to mark", T, async () => {
    const host = holdingHost();
    const r = await isolatedRun({ host, expectMs: ATTACHED });
    try {
        assert.ok(await until(() => r.held()), "the script was handed to its world");
        r.post({ op: "sh", call: "run", args: [["ls"], { expectMs: 20 }] });
        assert.ok(await until(() => r.stepAsks.length > 0), "control: the call asked on the step, as an attached call does");
        r.answer(`${r.hash}:${r.stepAsks[0].seq}#${r.stepAsks[0].id}`, true);
        assert.ok(await until(async () => (await r.rows()).some((x) => x.kind === "sh")), "the process detached into a task");
        host.finish();
        assert.ok(await until(async () => (await r.rows()).find((x) => x.kind === "sh")?.status === "done"), "the process finished");
        assert.deepEqual(r.taskEvents, [], "no task ask was raised for the process's task");
    } finally { await r.release(); }
});

test("a detached fetch_url lists as a task of its own and raises no task ask, from its detach through its late result", T, async () => {
    let turns = 0, bg, release, answer;
    const held = new Promise((res) => { release = res; });
    const model = new Promise((res) => { answer = res; });
    const taskEvents = [];
    bg = loadBackground({
        config, openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }], indexedDB: new IDBFactory(), local: { ml_site_always: ["https://site.example"] },
        onFetch: async (c) => {
            if (c.url.startsWith("https://data.example/")) { await held; return Object.defineProperty(new Response("REPORT", { status: 200, headers: { "content-type": "text/plain" } }), "url", { value: c.url }); }
            if (c.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            if (turns++ === 0) return jsonResponse({ choices: [{ message: call("fetch_url", { url: DATA, expect_ms: 30 }) }] });
            await model;   // the model's answer waits for the late result, so the turn is still open when it lands
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = msg.event;
                if (e?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } });
                if (e?.kind === "agent-task-ask") taskEvents.push(structuredClone(e));
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload?.precheck) return { result: "", precheckFailed: false };
            return { result: "" };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "read it", hud: "quiet", surface: "hud", maxSteps: 5 }, { approvalRouting: "both" });
    const rows = async () => (await bg.send({ type: "TASK_LIST" }, { id: "test", url: "chrome-extension://test/sidebar/chat.html" })).data.rows.filter((x) => x.owner.run === hash);
    try {
        assert.ok(await until(async () => (await rows()).some((x) => /^fetch/.test(x.kind))), "the fetch detached into a task");
        release();
        assert.ok(await until(async () => (await rows()).find((x) => /^fetch/.test(x.kind))?.status === "done"), "its late result arrived");
        assert.deepEqual(taskEvents, [], "no task ask was raised for the fetch's task");
    } finally { release(); answer(); await bg.context.__mlCancelAllRunsForTest(); }
});
