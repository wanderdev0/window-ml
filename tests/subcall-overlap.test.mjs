// subcall-overlap.test.mjs — a run's sub-call total and each call's own report when two fetch_url calls that ask a reader
// overlap: one detached or stopped while the other runs, in every order of ending.
//
// The built worker in node:vm (tests/helpers.js `loadBackground`), the model and the reader played by a script.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadPageWorld } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 30000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 8000) => { const t0 = Date.now(); while (!(await f())) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(5); } };

const START = "https://site.example/page";
const DATA = "https://data.example/report";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const call = (name, args) => ({ content: null, tool_calls: [{ id: `c-${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });

/**
 * A run the worker built on tab 7. `steps[i](messages)` answers the model's i-th request: a `{ name, args }` tool call, a
 * list of them (one round), or a string. The reader's answer about ALPHA (730 tokens) is held until `release()`; its
 * answer about BETA (520) waits for `onBeta(release)`. Every card is approved.
 */
async function hostRun(steps, onBeta) {
    const tab = { id: 7, windowId: 3, active: true, url: START, title: "Site" };
    let bg, release, asked = false;
    const held = new Promise((r) => { release = r; });
    const seen = [], answered = new Set();
    bg = loadBackground({
        config, openTabs: [tab], siteGate: true, indexedDB: new IDBFactory(), local: { ml_site_always: ["https://site.example"] },
        onFetch: async (c) => {
            if (c.url.startsWith("https://data.example/")) {
                return Object.defineProperty(new Response("REPORT", { status: 200, headers: { "content-type": "text/plain" } }), "url", { value: c.url });
            }
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            if (!c.body.tools?.length) {   // the reader a fetch asks
                const first = JSON.stringify(c.body.messages).includes("ALPHA");
                if (first) { asked = true; await held; } else await onBeta?.(release);
                return jsonResponse({ model: "reader", choices: [{ message: { content: first ? "answer A" : "answer B" } }], usage: first ? { prompt_tokens: 700, completion_tokens: 30, total_tokens: 730 } : { prompt_tokens: 500, completion_tokens: 20, total_tokens: 520 } });
            }
            seen.push(c.body);
            const step = await steps[seen.length - 1]?.(c.body.messages);
            if (step === undefined || typeof step === "string") return jsonResponse({ choices: [{ message: { content: step ?? "done" } }] });
            // Several calls in one round: one model reply, one step, a seq for each.
            if (Array.isArray(step)) return jsonResponse({ choices: [{ message: { content: null, tool_calls: step.map((c, i) => ({ id: `c-${c.name}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] });
            return jsonResponse({ choices: [{ message: call(step.name, step.args) }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: `You are on ${tab.url}` };
            if (msg.type === "ML_DEBUG_TO_PAGE") {
                const e = msg.event;
                if (e?.awaitingApproval && !answered.has(`${e.id}:${e.seq}`)) { answered.add(`${e.id}:${e.seq}`); void bg.send({ type: "SET_APPROVAL", payload: { runId: e.id, seq: e.seq, decision: true } }); }
                return undefined;
            }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload?.precheck) return { result: "", precheckFailed: false };
            return { result: "" };
        },
    });
    bg.commit?.(7, { documentId: "doc-1", url: START });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "read the report", surface: "hud", maxSteps: 8 });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    return {
        bg, hash, seen, release, live, reading: () => asked,
        events: () => bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => JSON.parse(JSON.stringify(m.event))),   // plain here: the worker's objects are its realm's
        send: (text) => bg.context.__mlUserRunActionForTest(hash, "send", { text, surface: "hud" }),
    };
}

const EXT = { url: "chrome-extension://test/chat.html", origin: "chrome-extension://test" };
const NOOP = { name: "dereference", args: { token: "@tool:nope" } };   // a step of the run that spends nothing
const ask = (q, ms) => ({ name: "fetch_url", args: { url: `${DATA}/${q}`, ask: `what of ${q}`, ...(ms ? { expect_ms: ms } : {}) } });
const spend = (u) => (u ? u.prompt + u.completion : 0);
/** The run's total as each event told it, in order. */
const told = (r) => r.events().filter((e) => (e?.kind === "agent-step" && !e.pending && e.tool) || e?.kind === "agent-spend").map((e) => spend(e.subUsage));
/** What each addition to the total was: one call's report each. */
const reports = (r) => told(r).map((n, i, all) => n - (all[i - 1] ?? 0)).filter(Boolean);
/** The model calls behind the total, each once. */
const counted = (r) => { const e = r.events().filter((x) => x?.subUsage).at(-1); return (e.subUsage.calls_ ?? []).map((c) => c.prompt + c.completion).sort(); };
const right = (r, each) => {
    assert.equal(told(r).at(-1), 1250, "the total");
    assert.deepEqual([reports(r), counted(r)], [each, [520, 730]]);
};

// --- one call detached ---

test("a detached call answers after the other one: both are counted, each as its own", T, async () => {
    const r = await hostRun([() => ask("ALPHA", 100), () => ask("BETA"), async () => { r.release(); await sleep(300); return NOOP; }, () => "done"]);
    await until(() => r.seen.length >= 4 && !r.live());
    right(r, [520, 730]);
});

test("a detached call answers while the other one is out: neither report holds the other's spend", T, async () => {
    const r = await hostRun([() => ask("ALPHA", 100), () => ask("BETA"), () => NOOP, () => "done"], async (release) => { release(); await sleep(300); });
    await until(() => r.seen.length >= 4 && !r.live());
    right(r, [730, 520]);
});

test("a detached call with no other: its spend is counted as it ends", T, async () => {
    const r = await hostRun([() => ask("ALPHA", 100), async () => { r.release(); await sleep(300); return NOOP; }, () => "done"]);
    await until(() => r.seen.length >= 3 && !r.live());
    assert.deepEqual([told(r).at(-1), reports(r), counted(r)], [730, [730], [730]]);
});

test("a detached call that is cancelled, its reader answering all the same: the spend is in the run's total", T, async () => {
    let said;
    const r = await hostRun([() => ask("ALPHA", 100), (messages) => ({ name: "task", args: { op: "cancel", id: /\bt[0-9a-f]{6}\b/.exec(String(messages.at(-1).content))?.[0] } }),
        async (messages) => { said = String(messages.at(-1).content); r.release(); await sleep(300); return NOOP; }, () => "done"]);
    await until(() => r.seen.length >= 4 && !r.live());
    assert.match(said, /cancel/i);
    assert.deepEqual([told(r).at(-1), reports(r)], [730, [730]]);
});

// --- one call stopped with its turn, the other in the next turn ---

for (const during of [false, true]) test(`a stopped call answers ${during ? "while the next turn's call is out" : "after the next turn's call"}: each is counted once`, T, async () => {
    const r = await hostRun([() => ask("ALPHA"), () => ask("BETA"), async () => { r.release(); await sleep(300); return NOOP; }, () => "done"],
        during ? async (release) => { release(); await sleep(300); } : undefined);
    await until(() => r.reading(), 8000);
    await r.bg.send({ type: "CANCEL_RUN", payload: { runId: r.hash } }, EXT);
    await until(() => !r.live());
    void r.send("go on");
    await until(() => r.seen.length >= 4 && !r.live());
    right(r, during ? [730, 520] : [520, 730]);
});

// --- the line a finished fetch_url shows the person ---

test("a fetch_url that asked a reader names that reader and its own tokens, whatever else was out", T, async () => {
    const r = await hostRun([() => ask("ALPHA", 100), () => ask("BETA"), () => NOOP, () => "done"], async (release) => { release(); await sleep(300); });
    await until(() => r.seen.length >= 4 && !r.live());
    const beta = r.events().filter((e) => e?.kind === "agent-step" && !e.pending && String(e.arguments?.url).endsWith("BETA")).at(-1);
    assert.deepEqual([beta.renderIn.answeredBy, beta.renderIn.tokens], ["default-model", 520]);
});

// --- the page, whose one meter every call shares ---

const { registerRun, runDelegatedTool, endRun } = await import("../src/agent/run-delegation.ts");
const { emitDebug, enterAgentRun, exitAgentRun, enterHostedTurn, exitHostedTurn, resetSubcallUsage, subcallUsage } = await import("../src/bus.ts");
const { defineTool, fetchTool } = await import("../src/ml/ml-tool-factories.ts");
/** What a model call made in the page tells the meter as it ends. */
const started = (id) => emitDebug({ kind: "chat", id, ts: 1, session: { hash: id, turn: 1 } });
const ended = (id, promptTokens, completionTokens) => emitDebug({ kind: "chat-result", id, ts: 2, session: { hash: id, turn: 1 }, model: "reader", usage: { promptTokens, completionTokens } });
const chatted = (promptTokens, completionTokens) => { started("c"); ended("c", promptTokens, completionTokens); };
/** A tool of the page that makes one model call when it is let go. */
const reader = (name, prompt, completion) => {
    let go; const held = new Promise((r) => { go = r; });
    return { go, tool: { name, description: "", parameters: { type: "object", properties: {} }, run: async () => { await held; chatted(prompt, completion); return "ok"; } } };
};
const inPage = async (body) => { resetSubcallUsage(); enterAgentRun(); try { await body(); } finally { exitAgentRun(); } };

test("two calls of a run overlap in the page: the reports sum to what the meter counted", async () => {
    for (const order of [["a", "b"], ["b", "a"]]) await inPage(async () => {
        const by = { a: reader("a", 700, 30), b: reader("b", 500, 20) };
        registerRun("p1", [by.a.tool, by.b.tool]);
        const out = { a: runDelegatedTool("p1", "a", {}), b: runDelegatedTool("p1", "b", {}) };
        const got = [];
        for (const k of order) { by[k].go(); got.push(spend((await out[k]).subUsage)); }
        assert.deepEqual(got, order[0] === "a" ? [730, 520] : [520, 730]);
        endRun("p1");
    });
});

test("two embeddings of one session overlap: each is judged by its own start", async () => {
    const embed = (kind, turn) => emitDebug({ kind, id: "embed", ts: 1, session: { hash: "embed", turn }, ...(kind === "chat-result" ? { model: "embedder", usage: { promptTokens: 10 * turn, completionTokens: 0 } } : {}) });
    await inPage(async () => {
        embed("chat", 1); embed("chat", 2); embed("chat-result", 1); embed("chat-result", 2);
        assert.equal(subcallUsage().prompt, 30, "both started in the run");
        embed("chat", 3);
    });
    const before = subcallUsage().prompt;
    embed("chat", 4); embed("chat-result", 4);
    assert.equal(subcallUsage().prompt, before, "started after the run");
    embed("chat-result", 3);
    assert.equal(subcallUsage().prompt, before + 30, "started in the run, answered after it");
});

// pin: one document has one meter, so a run's report can hold what another run's call in that document spent (docs/spec/ASYNC_CALLS.md)
test("two runs that delegate to one page at once: the first to answer reports what both have spent", async () => {
    await inPage(async () => {
        const one = reader("a", 700, 30); let spentNow; const mid = new Promise((r) => { spentNow = r; });
        let end; const ends = new Promise((r) => { end = r; });
        registerRun("p1", [one.tool]);
        registerRun("p2", [{ name: "b", description: "", parameters: { type: "object", properties: {} }, run: async () => { chatted(500, 20); spentNow(); await ends; return "ok"; } }]);
        const a = runDelegatedTool("p1", "a", {}), b = runDelegatedTool("p2", "b", {});
        await mid; one.go();
        assert.equal(spend((await a).subUsage), 1250);
        end();
        assert.equal((await b).subUsage, undefined);
        endRun("p1"); endRun("p2");
    });
});

// pin: what is spent while a delegated call and a turn hosted in the page are both out cannot be told apart (docs/spec/ASYNC_CALLS.md)
test("a delegated call's report holds what a turn hosted in the page spent while the call was out, and nothing it spent before or after", async () => {
    await inPage(async () => {
        const one = reader("a", 700, 30);
        registerRun("p1", [one.tool]);
        enterHostedTurn();
        chatted(1, 1);
        const a = runDelegatedTool("p1", "a", {});
        chatted(500, 20); one.go();
        assert.equal(spend((await a).subUsage), 1250);
        chatted(1, 1);
        exitHostedTurn();
        const quiet = reader("a", 0, 0); registerRun("p1", [{ ...quiet.tool, run: async () => "ok" }]);
        assert.equal((await runDelegatedTool("p1", "a", {})).subUsage, undefined);
        endRun("p1");
    });
});

// The built page script, so the page's own loop and the delegated calls share one meter.
test("what a run hosted in the page spent in its own steps is not reported again by the next delegated call", T, async () => {
    const usageOf = { own: [700, 30], delegated: [500, 20] };
    let steps = 0, held;
    const world = loadPageWorld({ config: { pageApprovalAllowed: false }, onRuntimeMessage: (m) => {
        // The worker's run stays open, as it does while it delegates its calls to the page.
        if (m.type === "START_RUN") return new Promise((release) => { held = { runId: m.payload.runId, release }; });
        if (m.type !== "FETCH_LLM") return undefined;
        if (m.payload.tools?.length) return { data: ++steps === 1 ? { content: "", tool_calls: [{ id: "c1", name: "ask", arguments: { who: "own" } }] } : { content: "done", tool_calls: [] } };
        const [promptTokens, completionTokens] = usageOf[JSON.stringify(m.payload).includes("delegated") ? "delegated" : "own"];
        return { data: "answer", model: "reader", usage: { promptTokens, completionTokens } };
    } });
    const answers = [];
    const tool = (name, run) => ({ name, description: "", parameters: { type: "object", properties: {} }, run });
    const tools = [tool("ask", async ({ who }) => { answers.push(await world.ml.chat(`for the ${who} call`)); return "ok"; }), tool("quiet", async () => "ok")];
    const delegate = async (name, args) => (await world.fireRuntimeMessage({ type: "RUN_TOOL_IN_PAGE", payload: { runId: held.runId, name, args } })).subUsage;

    const hosted = world.ml.agent("held by the worker", { tools });
    await until(() => held);
    await world.ml.agent("in the page", { tools, host: "page" });
    assert.equal(answers.length, 1, "the page's run made its model call");

    assert.equal(await delegate("quiet", {}), undefined);
    const own = await delegate("ask", { who: "delegated" });
    assert.deepEqual([own?.prompt, own?.completion, own?.calls], [500, 20, 1]);

    held.release({ data: { summary: "done", steps: 0, transcript: [] } });
    await hosted;
});

/**
 * The built page script with one run held by the worker, whose delegated `ask` makes `calls` model calls of 700/30 that
 * each wait to be let go (`llm[i]()`). `leave` starts one and does not wait for it, `quiet` makes none.
 * `before` runs ahead of the run; `nextRun` is the run that starts next. `chats` are the chat events the page has sent.
 */
async function heldByWorker(calls, { before } = {}) {
    let steps = 0; const w = { llm: [], chats: [], runs: [] };
    w.world = loadPageWorld({ config: { pageApprovalAllowed: false }, onRuntimeMessage: (m) => {
        if (m.type === "START_RUN") return new Promise((release) => { w.runs.push({ runId: m.payload.runId, release }); });
        if (m.type !== "FETCH_LLM") return undefined;
        if (m.payload.tools?.length) return { data: ++steps % 2 ? { content: "", tool_calls: [{ id: `c${steps}`, name: "quiet", arguments: {} }] } : { content: "done", tool_calls: [] } };
        return new Promise((r) => w.llm.push(() => r({ data: "answer", model: "reader", usage: { promptTokens: 700, completionTokens: 30 } })));
    } });
    const tool = (name, run) => ({ name, description: "", parameters: { type: "object", properties: {} }, run });
    w.tools = [tool("ask", async () => { for (let i = 0; i < calls; i++) await w.world.ml.chat(`q${i}`); return "ok"; }), tool("leave", async () => { void w.world.ml.chat("left"); return "ok"; }), tool("quiet", async () => "ok")];
    w.world.fromInjected(({ data }) => { if (data?.__mlDebug?.kind.startsWith("chat")) w.chats.push(data.__mlDebug.kind); });
    w.world.asContent({ __mlSidebar: "present" }); w.world.asContent({ __mlSidebar: "ready" });
    await before?.(w);
    const hosted = w.world.ml.agent("held by the worker", { tools: w.tools });
    w.nextRun = async () => { const n = w.runs.length; await until(() => w.runs.length > n); return w.runs.at(-1); };
    await until(() => w.runs.length);
    w.held = w.runs[0];
    w.ask = async (name = "ask", run = w.held) => { const u = (await w.world.fireRuntimeMessage({ type: "RUN_TOOL_IN_PAGE", payload: { runId: run.runId, name, args: {} } })).subUsage; return u && [u.prompt, u.completion, u.calls]; };
    w.end = async () => { w.held.release({ data: { summary: "", cancelled: true, steps: 1, transcript: [] } }); await hosted; };
    return w;
}

for (const ended of [false, true]) test(`a delegated call whose model answers ${ended ? "after" : "before"} its turn has ended reports what it spent, and the answer is no chat event`, T, async () => {
    const w = await heldByWorker(1);
    const out = w.ask();
    await until(() => w.llm.length === 1);
    if (ended) await w.end();
    w.llm[0]();
    assert.deepEqual(await out, [700, 30, 1]);
    assert.deepEqual(w.chats, []);
    if (!ended) await w.end();
});

test("a model call that a tool left running and that answers after the turn has ended is no chat event, and the next report holds its count", T, async () => {
    const w = await heldByWorker(1);
    assert.equal(await w.ask("leave"), undefined);
    await until(() => w.llm.length === 1);
    const other = w.world.ml.agent("a second run", { tools: w.tools }), next = await w.nextRun();
    await w.end();
    w.llm[0]();
    await sleep(20);
    assert.deepEqual(w.chats, []);
    assert.deepEqual(await w.ask("quiet", next), [700, 30, 1]);
    next.release({ data: { summary: "", steps: 1, transcript: [] } }); await other;
});

// pin: a count that no later report takes goes with the next session's start (docs/spec/ASYNC_CALLS.md)
test("a model call that answers after its call and its turn is no chat event, and is lost from the reports when a new session starts first", T, async () => {
    const w = await heldByWorker(1);
    await w.ask("leave");
    await until(() => w.llm.length === 1);
    await w.end();
    w.llm[0]();
    await sleep(20);
    assert.deepEqual(w.chats, []);
    const other = w.world.ml.agent("a new session", { tools: w.tools }), next = await w.nextRun();
    assert.equal(await w.ask("quiet", next), undefined);
    next.release({ data: { summary: "", steps: 1, transcript: [] } }); await other;
});

// pin: a call still out makes a second model call after the turn has ended: a chat of its own (docs/spec/ASYNC_CALLS.md)
test("a model call that starts after the last turn has ended is shown and not counted, though its delegated call is still out", T, async () => {
    const w = await heldByWorker(2);
    const out = w.ask();
    await until(() => w.llm.length === 1);
    await w.end();
    w.llm[0]();
    await until(() => w.llm.length === 2);
    w.llm[1]();
    assert.deepEqual(await out, [700, 30, 1]);
    await until(() => w.chats.length === 2);
    assert.deepEqual(w.chats, ["chat", "chat-result"]);
});

test("the page's own chat after the turn has ended is shown and in no report, while a delegated call never answers", T, async () => {
    const w = await heldByWorker(1);
    const out = w.ask();
    await until(() => w.llm.length === 1);
    await w.end();
    const own = w.world.ml.chat("the page's own");
    await until(() => w.llm.length === 2); w.llm[1](); await own;
    assert.deepEqual(w.chats, ["chat", "chat-result"]);
    const other = w.world.ml.agent("a second run", { tools: w.tools }), next = await w.nextRun();
    assert.equal(await w.ask("quiet", next), undefined);
    next.release({ data: { summary: "", steps: 1, transcript: [] } }); await other;
    w.llm[0](); await out;   // let go only here: a call left open keeps the file's process alive for two minutes
});

test("a chat that starts before any turn and ends during one is shown and not counted", T, async () => {
    const w = await heldByWorker(1, { before: (w) => { w.own = w.world.ml.chat("the page's own"); return until(() => w.llm.length === 1); } });
    w.llm[0](); await w.own;
    assert.deepEqual(w.chats, ["chat", "chat-result"]);
    assert.equal(await w.ask("quiet"), undefined);
    await w.end();
});

// pin: the page cannot tell its own chat from a sub-call during a turn (docs/spec/ASYNC_CALLS.md)
test("a chat the page itself starts during a turn is no chat event, and the next report counts it", T, async () => {
    const w = await heldByWorker(1);
    const own = w.world.ml.chat("the page's own");
    await until(() => w.llm.length === 1); w.llm[0](); await own;
    assert.deepEqual(w.chats, []);
    assert.deepEqual(await w.ask("quiet"), [700, 30, 1]);
    await w.end();
});

test("of two turns that overlap, the end of the last one is what a chat's start is judged by", T, async () => {
    const w = await heldByWorker(1);
    const other = w.world.ml.agent("a second run", { tools: w.tools }), next = await w.nextRun();
    await w.end();
    const during = w.world.ml.chat("one turn is left");
    await until(() => w.llm.length === 1); w.llm[0](); await during;
    assert.deepEqual(w.chats, []);
    next.release({ data: { summary: "", steps: 1, transcript: [] } }); await other;
    const after = w.world.ml.chat("no turn is left");
    await until(() => w.llm.length === 2); w.llm[1](); await after;
    assert.deepEqual(w.chats, ["chat", "chat-result"]);
});

// --- a document the run moved to, which holds the run and no turn of its own ---

/** A page that took over run `moved`, whose `fetch_url` asks a reader, one model call that waits to be let go (`llm[i]()`). */
async function movedTo() {
    const w = { llm: [], chats: [] };
    w.world = loadPageWorld({ config: { pageApprovalAllowed: false }, onRuntimeMessage: (m) => {
        if (m.type === "FETCH_URL") return { data: { url: m.payload.url, status: 200, ok: true, type: "text", contentType: "text/plain", text: "REPORT" } };
        return m.type === "FETCH_LLM" ? new Promise((r) => w.llm.push(() => r({ data: "answer", model: "reader", usage: { promptTokens: 700, completionTokens: 30 } }))) : undefined;
    } });
    w.world.fromInjected(({ data }) => { if (data?.__mlDebug?.kind.startsWith("chat")) w.chats.push(data.__mlDebug.kind); });
    w.world.asContent({ __mlSidebar: "present" }); w.world.asContent({ __mlSidebar: "ready" });
    w.adopt = async () => { w.world.asContent({ type: "ADOPT_RUN", runId: "moved", rebuild: { toolNames: ["fetch_url", "pageInfo"], model: "m" } }); await sleep(20); };
    w.send = (payload) => w.world.fireRuntimeMessage({ type: "RUN_TOOL_IN_PAGE", payload: { runId: "moved", ...payload } });
    w.ask = async () => { const env = await w.send({ name: "fetch_url", args: { url: "https://data.example/x", ask: "what" } }); const u = env.subUsage; return u ? [u.prompt, u.completion, u.calls] : env.result; };
    w.end = () => w.send({ finish: true, ifLeft: true });
    await w.adopt();
    return w;
}

test("a delegated call in a document the run moved to reports its model call, which is no chat event, also when the turn ends first", T, async () => {
    for (const ended of [false, true]) {
        const w = await movedTo();
        const out = w.ask();
        await until(() => w.llm.length === 1);
        if (ended) await w.end();
        w.llm[0]();
        assert.deepEqual(await out, [700, 30, 1]);
        assert.deepEqual(w.chats, []);
    }
});

test("in a document the run moved to, a chat that starts after the run has ended is shown, though a call never answered", T, async () => {
    const w = await movedTo();
    const out = w.ask();
    await until(() => w.llm.length === 1);
    await w.end();
    const own = w.world.ml.chat("the page's own");
    await until(() => w.llm.length === 2); w.llm[1](); await own;
    assert.deepEqual(w.chats, ["chat", "chat-result"]);
    w.llm[0](); await out;
});

test("a run whose own caller waits in the document keeps its record at an `ifLeft` end, also once it was sent the run again", T, async () => {
    const w = await heldByWorker(1);
    for (const again of [false, true]) {
        if (again) { w.world.asContent({ type: "ADOPT_RUN", runId: w.held.runId, rebuild: { toolNames: ["fetch_url", "pageInfo"], model: "m" } }); await sleep(20); }
        const send = (payload) => w.world.fireRuntimeMessage({ type: "RUN_TOOL_IN_PAGE", payload: { runId: w.held.runId, ...payload } });
        await send({ finish: true, ifLeft: true });
        assert.doesNotMatch((await send({ name: again ? "pageInfo" : "quiet", args: {} })).result, /no active agent run/);
    }
    await w.end();
});

test("a document the run moved to ends its registration at an `ifLeft` end, also when it was sent the run twice", T, async () => {
    const w = await movedTo();
    await w.adopt();
    assert.doesNotMatch((await w.send({ name: "pageInfo", args: {} })).result, /no active agent run/);
    await w.end();
    assert.match((await w.send({ name: "pageInfo", args: {} })).result, /no active agent run/);
});

// --- what overlaps with a run hosted in the page ---

test("a run hosted in the page that starts and ends during a delegated call takes nothing from that call's report", T, async () => {
    const w = await heldByWorker(2);
    const out = w.ask();
    await until(() => w.llm.length === 1); w.llm[0]();
    await until(() => w.llm.length === 2);
    await w.world.ml.agent("in the page", { tools: w.tools, host: "page" });
    w.llm[1]();
    assert.deepEqual(await out, [1400, 60, 2]);
    await w.end();
});

test("a fetch_url in the page names its reader and tokens only when the meter counted that one call", async () => {
    for (const [others, shown] of [[0, ["reader", 730]], [1, [undefined, undefined]]]) await inPage(async () => {
        const ml = { defineTool, fetch: async (url) => ({ url, status: 200, ok: true, type: "text", contentType: "text/plain", text: "REPORT" }),
            chat: async () => { for (let i = 0; i < others; i++) chatted(500, 20); chatted(700, 30); return "answer"; } };
        const r = await fetchTool.call(ml).run({ url: `${DATA}/x`, ask: "what" });
        assert.deepEqual([r.renderIn.answeredBy, r.renderIn.tokens], shown);
    });
});
