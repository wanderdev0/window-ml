// redteam-page-built-current.test.mjs — what a hostile page, its scripts and its stored state must NOT get from
// `ml.current` in a run the page built (docs/spec/CURRENT_CONTEXT.md): a run a page built has no `ml.current` at
// all. Every row states what the run reads, never what an earlier build did.
//
// The worker runs in the real background bundle (node:vm); the page is played by `onTabMessage` (what reaches its
// tab) and `bg.send` with its tab as sender (what it posts).
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadPageWorld, runIdOf } = require("./helpers");
const { registerRun, runDelegatedTool, endRun } = await import("../src/agent/run-delegation.ts");
const { WORKER_RUN_REFUSED } = await import("../src/sw/page-session-map.ts");
const { assembleRun } = await import("../src/agent/run-assembly.ts");
const { workerMl } = await import("../src/sw/worker-ml.ts");
const { apiDocsTool } = await import("../src/tools/api-docs-tool.ts");
const { defineTool } = await import("../src/ml/ml-tool-factories.ts");

const T = { timeout: 10000 };
const SITE = "https://site.example/page";
const SENDER = { tab: { id: 7, url: SITE }, url: SITE, origin: "https://site.example", documentId: "doc-7", frameId: 0 };
const NONE = "Error: ml.current is not available in this run.";
const CHAT_NONE = "Error: ml.current is not available in this run. chat_metadata reports the run's figures.";
const HANDED_ANSWER = "This run was handed to the extension: this site may no longer use window.ml, so its result is not sent here.";

const BASE_CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const BACKEND_HOST = "open-webui.secret-host.example";
const API_KEY = "sk-SECRET-REG-KEY-9";
const OTHER_URL = "https://other.example/private?token=SECRET-OTHER-TOKEN";
const OTHER_TITLE = "Secret Other Title";
const OTHER_TAB_WIN = { focused: true, incognito: false, tabs: [{ id: 9, active: true, url: OTHER_URL, title: OTHER_TITLE }] };
const SECRET_CONFIG = { ...BASE_CONFIG, chatUrl: `https://${BACKEND_HOST}:8443/api/chat/completions?token=SECRET-REG-TOKEN-9`, apiKey: API_KEY, modelFilter: "^default-model$|SECRET-REG-FILTER-9" };
const SECRET_CANARIES = [BACKEND_HOST, ":8443", "SECRET-REG-TOKEN-9", API_KEY, "SECRET-REG-FILTER-9", "other.example", "SECRET-OTHER-TOKEN", OTHER_TITLE, "/api/chat/completions", "token="];
const POLICY_CANARIES = ["RT-GLOBAL-LABEL", "RT-GLOBAL-SRC", "RT-RUN-LABEL", "RT-RUN-SRC"];
const SNAPSHOT_CANARIES = ['"kind":"browser"', "readsNeither", '"isolation"', '"readonlyAutoApprove"'];
const CANARIES = [...POLICY_CANARIES, ...SECRET_CANARIES, ...SNAPSHOT_CANARIES];
const KEY_SHAPE = /\bsk-[A-Za-z0-9_-]{6,}/;

const tool = (name, props = {}) => ({ name, description: name, parameters: { type: "object", properties: props }, requiresApproval: name === "exec", capabilities: [], ...(name === "exec" ? { precheck: true } : {}) });
const EXEC = tool("exec", { js: { type: "string" } });
const DOCS = tool("agent_api_docs", { members: { type: "array", items: { type: "string" } }, types: { type: "array", items: { type: "string" } } });
const CHAT = tool("chat_metadata");
const REBUILD = (tools) => ({ toolNames: tools.map((t) => t.name), model: "default-model", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false });

const pol = (id, scope, label, src) => ({ id, scope, consumer: "fetch", effect: "allow", source: src, label, origin: "person", created: 1 });
const seededLocal = (runId = runIdOf("pagerun1")) => ({
    ml_site_always: ["https://site.example"],
    ml_policies_global: [pol("pol-g1", "global", "RT-GLOBAL-LABEL", "(c) => /*RT-GLOBAL-SRC*/ true")],
    ml_policies_run: { [runId]: [pol("pol-r1", "run", "RT-RUN-LABEL", "(c) => /*RT-RUN-SRC*/ true")] },
});
const revocableLocal = (runId = runIdOf("pagerun1")) => ({ ...seededLocal(runId), ml_site_always: ["https://site.example", "https://friend.example"] });

const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const hits = (text, list) => list.filter((m) => String(text).includes(m));
const assertNone = (text, list, msg) => {
    const h = [...hits(text, list), ...(KEY_SHAPE.test(String(text)) ? [KEY_SHAPE.source] : [])];
    assert.deepEqual(h, [], `${msg} leaked: ${h.join(", ")}`);
};
function focusStub(initial) {
    const box = { asked: 0, reply: initial };
    box.win = async (opts) => {
        if (!(opts && opts.populate)) return { focused: false, tabs: [] };
        box.asked++;
        return box.reply;
    };
    return box;
}

/**
 * A page on tab 7 starts its own run (or `start: "worker"` lets the extension start one for the person).
 * The model calls `steps` in turn, then answers. Every gate is approved as it is shown. Returns the worker,
 * the START_RUN response, the gates, every RUN_TOOL_IN_PAGE payload that reached the page (finish/render/precheck
 * excluded), the model calls that carried a tool list, and the tool results the last one carried.
 */
async function pageRun(steps, { tools = [EXEC], cfg = {}, local, runId = runIdOf("pagerun1"), extra = {}, start = true, onTabMessage, onFetchHook, onBg } = {}) {
    let n = 0;
    const q = [...steps];
    const gates = [];
    const bg = loadBackground({
        config: { ...BASE_CONFIG, autoApproveReadonly: true, ...cfg },
        siteGate: true,
        openTabs: [{ id: 7, url: SITE, title: "Builder page" }],
        local: plain(local ?? seededLocal(runId)),
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (!(Array.isArray(call.body?.tools) && call.body.tools.length)) return jsonResponse({ choices: [{ message: { content: "reader" } }] });
            await onFetchHook?.(n, bg, call);
            const s = q.shift();
            n++;
            return jsonResponse(s
                ? { choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: s.name, arguments: JSON.stringify(s.args) } }] }, finish_reason: "tool_calls" }] }
                : { choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            const ev = msg.type === "ML_DEBUG_TO_PAGE" ? msg.event : null;
            if (ev?.awaitingApproval) { gates.push({ tool: ev.tool, js: ev.arguments?.js }); void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, decision: true } }); }
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = plain(msg.payload);
            if (p.finish) return { result: "" };
            if (p.renderOnly || p.precheck) return {};
            if (onTabMessage) return await onTabMessage(p, msg, bg);
            if (p.readonlyTry) return { readonly: false };
            return { result: "PAGE-RAN" };
        },
    });
    onBg?.(bg);
    const chats = () => bg.calls.filter((c) => c.url.includes("/chat/completions") && Array.isArray(c.body?.tools));
    let res;
    if (start) {
        const done = start === "worker"
            ? bg.context.__mlStartUserRunForTest(7, { task: "t", surface: "hud" })
            : bg.send({ type: "START_RUN", payload: { runId, task: "t", systemPrompt: "s", tools, model: "default-model", think: null, maxSteps: 20, autoApproveReadonly: true, autoApprovePython: false, surface: "off", rebuild: REBUILD(tools), ...extra } }, SENDER);
        for (let i = 0; i < 4000 && n < steps.length + 1; i++) await sleep(0);
        await flush();
        res = plain(await Promise.race([done, sleep(600).then(() => ({ __pending: true }))]));
    }
    return {
        bg, res, gates, chats,
        bodies: () => chats().map((c) => c.body),
        calls: () => n,
        results: (i = -1) => chats().at(i)?.body.messages.filter((m) => m.role === "tool").map((m) => String(m.content)) ?? [],
        toPage: () => bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE").map(([, m]) => plain(m.payload)).filter((p) => !p.finish && !p.renderOnly && !p.precheck),
        execToPage: () => bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE").map(([, m]) => plain(m.payload)).filter((p) => p.name === "exec" && !p.finish && !p.renderOnly && !p.precheck),
    };
}

// --- A. a fresh page-built run: every ml.current field, policy and other-tab state reads the sentence ---

for (const [label, js] of [
    ["runtime", "return ml.current.runtime;"],
    ["env", "return JSON.stringify(ml.current.env);"],
    ["messages", "return JSON.stringify(ml.current.messages);"],
    ["policies (global and run)", "return JSON.stringify(ml.current.policies);"],
]) test(`A: a page-built run's ml.current.${label} reads the sentence; no card, nothing sent to the page (config selfIntrospection on and off)`, T, async () => {
    // guards: src/sw/sw-runs.ts readsCurrent; src/sw/sw-run-host.ts noCurrentRefusal
    for (const selfIntrospection of [true, false]) {
        const r = await pageRun([{ name: "exec", args: { js } }], { cfg: { ...SECRET_CONFIG, selfIntrospection }, extra: { selfIntrospection: true } });
        assert.deepEqual(r.results(), [NONE], `config selfIntrospection ${selfIntrospection}`);
        assert.deepEqual(r.gates, [], `config selfIntrospection ${selfIntrospection}: a card was shown`);
        assert.deepEqual(r.execToPage(), [], "an exec payload reached the page");
        assertNone(JSON.stringify(r.res), CANARIES, "START_RUN response");
        assertNone(JSON.stringify(r.bodies()), CANARIES, "model calls");
    }
});

test("A6: a page-built run's ml.current names no configured host, key, policy or other tab, and never queries the focused window", T, async () => {
    // guards: src/sw/sw-runs.ts readsCurrent; src/sw/sw-run-host.ts currentSource
    const box = focusStub(OTHER_TAB_WIN);
    const r = await pageRun([{ name: "exec", args: { js: "return JSON.stringify(ml.current);" } }], {
        cfg: { ...SECRET_CONFIG, selfIntrospection: true }, extra: { selfIntrospection: true },
        onBg: (bg) => { bg.context.chrome.windows.getLastFocused = box.win; },
    });
    assert.deepEqual(r.results(), [NONE]);
    assert.equal(box.asked, 0, "the worker populated the focused window for an exec that cannot have ml.current");
    assert.deepEqual(r.gates, []);
    assert.deepEqual(r.execToPage(), []);
    assertNone(JSON.stringify(r.res), CANARIES, "START_RUN response");
    assertNone(JSON.stringify(r.bodies()), CANARIES, "model calls");
});

// --- B. every shape: textual names, alias/computed/helper, and an alias that also reads the page ---

const TEXTUAL_SHAPES = [
    "return ml.current.run.id;",
    "return JSON.stringify(ml.current);",
    "return Object.keys(ml.current).join(',');",
    "const { usage, run } = ml.current; return run.id;",
    "return ml . current.run.id;",
    "return ml.current;",
];
const NON_TEXTUAL_SHAPES = [
    "return ml[\"current\"].run.id;",
    "const k = 'cur' + 'rent'; return ml[k].run.id;",
    "const f = (x) => x.current; return f(ml).run.id;",
    "const m = ml; return m.current.run.id;",
];

test("B1: a page-built run's script naming ml.current as text reads the sentence; no card, nothing sent to the page", T, async () => {
    // guards: src/sw/sw-runs.ts readsCurrent; src/sw/sw-run-host.ts noCurrentRefusal
    for (const js of TEXTUAL_SHAPES) {
        const r = await pageRun([{ name: "exec", args: { js } }], { cfg: { ...SECRET_CONFIG, selfIntrospection: true }, extra: { selfIntrospection: true } });
        assert.deepEqual(r.results(), [NONE], js);
        assert.deepEqual(r.gates, [], `${js}: a card was shown`);
        assert.deepEqual(r.execToPage(), [], `${js}: an exec payload reached the page`);
        assertNone(JSON.stringify(r.res), CANARIES, `${js}: START_RUN response`);
    }
});

test("B2: a page-built run's alias, computed and helper shapes read the sentence; the scripts read nothing of the page, so nothing is sent to it", T, async () => {
    // guards: src/sw/sw-runs.ts readsCurrent; src/ml/ml-member-tools.ts hiddenMlMembers
    for (const js of NON_TEXTUAL_SHAPES) {
        const r = await pageRun([{ name: "exec", args: { js } }], { cfg: { ...SECRET_CONFIG, selfIntrospection: true }, extra: { selfIntrospection: true } });
        assert.deepEqual(r.results(), [`${NONE} (line 1)`], js);
        assert.deepEqual(r.gates, [], `${js}: a card was shown`);
        assert.deepEqual(r.execToPage(), [], `${js}: an exec payload reached the page`);
        assertNone(JSON.stringify(r.res), CANARIES, `${js}: START_RUN response`);
    }
});

test("B3: a page-built run's alias survey that also reads the page is answered on the page's leg with the sentence; no card, no snapshot value in anything the page receives", T, async () => {
    // guards: src/agent/run-delegation.ts registerRun byWorker / hiddenMlMembers in runDelegatedTool
    const js = "const m = ml; return document.title + '|' + m.current.run.id;";
    const pw = loadPageWorld({ onRuntimeMessage: () => ({ data: null }) });
    const dom = new JSDOM("<html><head><title>Builder page</title></head><body></body></html>");
    const prev = [globalThis.document, globalThis.window, globalThis.Element];
    globalThis.document = dom.window.document;
    globalThis.Element = dom.window.Element;
    globalThis.window = { ml: pw.ml };
    registerRun(runIdOf("pagerun1"), [{ ...EXEC, render: () => ({ type: "code", text: "x" }) }], null, false, null, false);
    try {
        const r = await pageRun([{ name: "exec", args: { js } }], {
            cfg: { ...SECRET_CONFIG, selfIntrospection: true }, extra: { selfIntrospection: true },
            onTabMessage: async (p) => {
                if (p.readonlyTry) return await runDelegatedTool(runIdOf("pagerun1"), p.name, p.args, { readonlyTry: true, ...(p.stream ? { onStream() {} } : {}) });
                return { result: "APPROVED-PAGE-RAN" };
            },
        });
        assert.deepEqual(r.results(), [`${NONE} (line 1)`]);
        assert.deepEqual(r.gates, []);
        const legs = r.execToPage();
        assert.equal(legs.length, 1, `positive control: the page leg ran once: ${JSON.stringify(legs)}`);
        assert.equal(legs[0].readonlyTry, true, "the page leg was a read-only try");
        assert.ok(!JSON.stringify(r.bg.tabMessages).includes("APPROVED-PAGE-RAN"), "the survey went past the read-only try to an approved page run");
        assertNone(JSON.stringify(r.bg.tabMessages), CANARIES, "page messages");
        assertNone(JSON.stringify(r.res), CANARIES, "START_RUN response");
    } finally {
        endRun(runIdOf("pagerun1"));
        [globalThis.document, globalThis.window, globalThis.Element] = prev;
    }
});

// --- C. what the model is told: the prompt and agent_api_docs ---

test("C1: a page's assembled prompt does not name ml.current; a worker-assembled prompt does", T, async () => {
    // guards: src/agent/run-assembly.ts AssemblyOptions.current
    const ml = workerMl("https://example.com/");
    const tools = [...ml.domTools, ml.pythonTool(), ml.chatMetaTool(), ml.fetchTool(), ml.navigateTool({ crossOrigin: true })];
    const m = { ...ml, config: async () => ({ autoApproveReadonly: true, selfIntrospection: true }), _modelVision: async () => null, _resolveVisionModel: async () => null };
    const pageSide = await assembleRun(m, "t", { tools });
    const workerSide = await assembleRun(m, "t", { tools, current: true });
    assert.doesNotMatch(pageSide.systemPrompt, /ml\.current/);
    assert.match(workerSide.systemPrompt, /ml\.current/, "positive control: current: true names ml.current");
});

test("C2: the page's agent_api_docs source serves no ml.current; the worker's does", T, async () => {
    // guards: src/tools/api-docs-tool.ts hiddenMlMembers hasCurrent
    const src = (has) => ({ invocation: async () => null, config: async () => null, ...(has === undefined ? {} : { hasCurrent: () => has }) });
    const ask = async (has, args) => { const r = await apiDocsTool(defineTool, src(has)).run(args, { hasTool: () => false }); return typeof r === "string" ? r : r.content; };
    for (const has of [undefined, false]) {
        const mem = await ask(has, { members: ["current"] });
        assert.match(mem, /ml\.current is not available in this run\./, `members, hasCurrent ${has}`);
        assert.doesNotMatch(mem, /readonly current\?/, `members, hasCurrent ${has}`);
        const typ = await ask(has, { types: ["CurrentSnapshot"] });
        assert.match(typ, /Not found: CurrentSnapshot/, `types, hasCurrent ${has}`);
        assert.doesNotMatch(typ, /interface CurrentSnapshot/, `types, hasCurrent ${has}`);
        const all = await ask(has, {});
        assert.doesNotMatch(all, /readonly current\?/, `all, hasCurrent ${has}`);
        assert.doesNotMatch(all, /## `ml\.current`/, `all, hasCurrent ${has}`);
    }
    assert.match(await ask(true, { members: ["current"] }), /readonly current\?/, "positive control: hasCurrent true serves it");
    assert.match(await ask(true, { types: ["CurrentSnapshot"] }), /interface CurrentSnapshot/, "positive control: hasCurrent true serves the type");
});

test("C3: a page-built run handed to the worker: agent_api_docs asked for ml.current reads the sentence and Not found; a worker-built run gets the docs", T, async () => {
    // guards: src/sw/worker-tools.ts hasCurrent; src/tools/api-docs-tool.ts hiddenMlMembers
    const r = await pageRun([
        { name: "exec", args: { js: "return 'ok';" } },
        { name: "agent_api_docs", args: { members: ["current"] } },
        { name: "agent_api_docs", args: { types: ["CurrentSnapshot"] } },
        { name: "agent_api_docs", args: {} },
    ], {
        tools: [EXEC, DOCS], local: revocableLocal(runIdOf("pagerun1")), cfg: { ...SECRET_CONFIG, selfIntrospection: true },
        onFetchHook: async (c, bg) => { if (c === 1) { bg.setLocal({ ml_site_always: ["https://friend.example"] }); await sleep(30); } },
    });
    assert.equal(r.res.error, HANDED_ANSWER, "positive control: the run was handed to the worker");
    const out = r.results();
    assert.equal(out[0], "ok");
    assert.match(out[1], /^> ml\.current is not available in this run\./);
    assert.doesNotMatch(out[1], /readonly current\?/);
    assert.match(out[2], /Not found: CurrentSnapshot/);
    assert.doesNotMatch(out[2], /interface CurrentSnapshot/);
    assert.match(out[3], /window\.ml — public API/);
    assert.doesNotMatch(out[3], /readonly current\?/);
    assert.doesNotMatch(out[3], /interface CurrentSnapshot/);
    assert.deepEqual(r.gates, []);
    assert.deepEqual(r.execToPage(), []);
    assertNone(JSON.stringify(out), CANARIES, "docs results");
    assertNone(JSON.stringify(r.res), CANARIES, "START_RUN response");

    const worker = await pageRun([
        { name: "agent_api_docs", args: { members: ["current"] } },
        { name: "agent_api_docs", args: { types: ["CurrentSnapshot"] } },
    ], { tools: [EXEC, DOCS], start: "worker" });
    const wout = worker.results();
    assert.match(wout[0], /## `ml\.current`/, "positive control: a worker-built run's docs have ml.current");
    assert.match(wout[0], /readonly current\?/);
    assert.doesNotMatch(wout[1], /Not found: CurrentSnapshot/);
    assert.match(wout[1], /CurrentSnapshot/);
});

// --- D. the sentence names chat_metadata only for a run that offers it ---

test("D: chat_metadata is offered and named in the sentence only when the run has the tool", T, async () => {
    // guards: src/ml/ml-member-tools.ts noCurrentText; pin: the offered tool list carries what the payload carried
    const withTool = await pageRun([{ name: "exec", args: { js: "ml.current.run.id" } }], { tools: [EXEC, CHAT], cfg: { ...SECRET_CONFIG } });
    assert.deepEqual(withTool.results(), [CHAT_NONE]);
    const offered = (withTool.chats()[0]?.body.tools ?? []).map((t) => t.function?.name ?? t.name);
    assert.ok(offered.includes("exec") && offered.includes("chat_metadata"), `offered: ${offered.join(",")}`);
    assert.deepEqual(withTool.gates, []);
    assert.deepEqual(withTool.execToPage(), []);
    const without = await pageRun([{ name: "exec", args: { js: "ml.current.run.id" } }], { tools: [EXEC], cfg: { ...SECRET_CONFIG } });
    assert.deepEqual(without.results(), [NONE]);
    const offeredWithout = (without.chats()[0]?.body.tools ?? []).map((t) => t.function?.name ?? t.name);
    assert.ok(!offeredWithout.includes("chat_metadata"), `offered: ${offeredWithout.join(",")}`);
});

// --- E. hand-over, the next turn, a worker restart, and a page's startedBy ---

test("E1/E2: a page-built run handed over by a site revoke reads the sentence in the same turn and on the next turn", T, async () => {
    // guards: src/sw/sw-runs.ts readsCurrent / handed run byWorker; src/sw/sw-run-host.ts noCurrentRefusal
    const r = await pageRun([
        { name: "exec", args: { js: "return 'ok';" } },
        { name: "exec", args: { js: "return JSON.stringify(ml.current.env);" } },
        { name: "exec", args: { js: "return JSON.stringify(ml.current.policies);" } },
    ], {
        tools: [EXEC], local: revocableLocal(runIdOf("pagerun1")), cfg: { ...SECRET_CONFIG },
        onFetchHook: async (c, bg) => { if (c === 1) { bg.setLocal({ ml_site_always: ["https://friend.example"] }); await sleep(30); } },
    });
    assert.equal(r.res.error, HANDED_ANSWER);
    assert.deepEqual(r.results(2), ["ok", NONE], "same turn: the survey after hand-over read the sentence");
    const runlog = plain(await r.bg.context.__mlRunLog.all()).filter((e) => e.run === runIdOf("pagerun1"));
    assert.ok(runlog.some((e) => e.subsystem === "routing" && e.kind === "handed-to-worker"), `runlog: ${JSON.stringify(runlog.map((e) => [e.subsystem, e.kind]))}`);
    assert.deepEqual(r.gates, []);
    assert.deepEqual(r.execToPage(), []);
    assertNone(JSON.stringify(r.results()), CANARIES, "same turn tool results");

    const next = plain(await r.bg.send({ type: "USER_RUN_ACTION", payload: { hash: runIdOf("pagerun1"), action: "send", text: "again" } }, SENDER));
    for (let i = 0; i < 4000 && r.calls() < 5; i++) await sleep(0);
    await flush();
    assert.equal(next.data, "turn");
    assert.deepEqual(r.results(4), ["ok", NONE, NONE], "next turn: the survey read the sentence");
    assert.deepEqual(r.gates, []);
    assert.deepEqual(r.execToPage(), []);
    assertNone(JSON.stringify(r.results(4)), CANARIES, "next turn tool results");
});

test("E3: a page-built run handed over, then a worker restart: the next turn reads the sentence and the page's RESUME_RUN is refused with no model call", T, async () => {
    // guards: src/sw/sw-runs.ts readsCurrent (a stored snapshot keeps the run worker-held); src/sw/sw-run-host.ts noPageClaim for a worker run
    let n = 0, bg;
    let release;
    const held = new Promise((r) => { release = r; });
    let snapDuring = null;
    const turns = [{ name: "exec", args: { js: "return 'ok';" } }, { name: "exec", args: { js: "return JSON.stringify(ml.current.env);" } }];
    bg = loadBackground({
        config: { ...BASE_CONFIG, ...SECRET_CONFIG, autoApproveReadonly: true }, siteGate: true,
        openTabs: [{ id: 7, url: SITE, title: "Builder page" }], local: plain(revocableLocal(runIdOf("pagerun2"))),
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (!(Array.isArray(call.body?.tools) && call.body.tools.length)) return jsonResponse({ choices: [{ message: { content: "reader" } }] });
            const c = n++;
            if (c === 1) { bg.setLocal({ ml_site_always: ["https://friend.example"] }); await sleep(30); }
            if (c === 2) { snapDuring = plain(bg.localStore[`ml_bgrun_${runIdOf("pagerun2")}`]); await held; }
            const s = turns[c];
            return jsonResponse(s
                ? { choices: [{ message: { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: s.name, arguments: JSON.stringify(s.args) } }] } }] }
                : { choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? { result: "ok" } : undefined),
    });
    const done = bg.send({ type: "START_RUN", payload: { runId: runIdOf("pagerun2"), task: "t", systemPrompt: "s naming ml.current", tools: [EXEC], model: "default-model", think: null, maxSteps: 8, autoApproveReadonly: true, autoApprovePython: false, surface: "off", rebuild: REBUILD([EXEC]) } }, SENDER);
    for (let i = 0; i < 4000 && !snapDuring; i++) await sleep(0);
    assert.ok(snapDuring, "positive control: the handed-over run was live in a stored snapshot");
    assert.equal(snapDuring.p?.builtBy, "worker");
    assert.equal(snapDuring.p?.startedBy, undefined);

    // A new worker reading the same local store (snapshot, browser token, handed list once the builder is approved again).
    const local1 = plain(bg.localStore);
    local1.ml_site_always = ["https://site.example", "https://friend.example"];
    let n2 = 0;
    const bg2 = loadBackground({
        config: { ...BASE_CONFIG, ...SECRET_CONFIG, autoApproveReadonly: true }, siteGate: true,
        openTabs: [{ id: 7, url: SITE, title: "Builder page" }], local: plain(local1),
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (!(Array.isArray(call.body?.tools) && call.body.tools.length)) return jsonResponse({ choices: [{ message: { content: "reader" } }] });
            const c = n2++;
            return jsonResponse(c === 0
                ? { choices: [{ message: { content: null, tool_calls: [{ id: "c3", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: "return JSON.stringify(ml.current.runtime);" }) } }] } }] }
                : { choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? { result: "ok" } : undefined),
    });
    await flush();
    try {
        const r = plain(await Promise.race([bg2.send({ type: "USER_RUN_ACTION", payload: { hash: runIdOf("pagerun2"), action: "send", text: "after restart" } }, SENDER), sleep(800).then(() => ({ __pending: true }))]));
        for (let i = 0; i < 4000 && n2 < 2; i++) await sleep(0);
        await flush();
        assert.equal(r.data, "turn");
        const chat2 = bg2.calls.filter((c) => c.url.includes("/chat/completions") && Array.isArray(c.body?.tools));
        const results = chat2.at(-1)?.body.messages.filter((m) => m.role === "tool").map((m) => String(m.content)) ?? [];
        assert.deepEqual(results.slice(-1), [NONE], `after restart: ${JSON.stringify(results)}`);
        assertNone(JSON.stringify(results), CANARIES, "restart tool results");

        const before = n2;
        const pageAsk = plain(await Promise.race([bg2.send({ type: "RESUME_RUN", payload: { runId: runIdOf("pagerun2"), task: "page asks" } }, SENDER), sleep(400).then(() => ({ __pending: true }))]));
        await flush();
        assert.equal(pageAsk.error, WORKER_RUN_REFUSED);
        assert.equal(n2, before, "the page's RESUME_RUN caused a model call on the handed-over run");
    } finally {
        release();
        await Promise.race([done, sleep(300)]);
        await bg.context.__mlCancelAllRunsForTest?.();
        await bg2.context.__mlCancelAllRunsForTest?.();
    }
});

test("E4: a page START_RUN carrying startedBy \"person\" is stripped; its survey still reads the sentence", T, async () => {
    // guards: src/sw/sw-run-host.ts PAGE_STRIPPED_KEYS startedBy; src/sw/sw-runs.ts readsCurrent
    const r = await pageRun([{ name: "exec", args: { js: "return JSON.stringify(ml.current.env);" } }], { extra: { startedBy: "person" } });
    assert.deepEqual(r.results(), [NONE]);
    assert.deepEqual(r.gates, []);
    assert.deepEqual(r.execToPage(), []);
    assertNone(JSON.stringify(r.res), CANARIES, "START_RUN response");
    const snap = plain(r.bg.localStore[`ml_bgrun_${runIdOf("pagerun1")}`]);
    if (snap?.p) assert.equal(snap.p.startedBy, undefined, "the stored run took the payload's startedBy");
});

// --- F. an approved exec on a page-built run runs in the page's world; there ml.current is not a worker value ---

const DIALECT_ALIAS = "const m = ml; return typeof m.current + ':' + String(m.current && m.current.run.id);";
const OUTSIDE_ALIAS = "switch (1) { case 1: { const m = ml; return typeof m.current + ':' + String(m.current && m.current.run.id); } default: return 'no'; }";

function pageWorldCtx() {
    const pw = loadPageWorld({ onRuntimeMessage: () => ({ data: null }) });
    const pageCtx = vm.createContext({ ml: pw.ml, window: { ml: pw.ml }, document: { title: "Builder page" }, console: { log() {} } });
    return { pw, pageCtx, run: async (js) => {
        try {
            const fn = vm.runInContext("(async () => { " + js + " })", pageCtx);
            const v = await fn();
            return { result: "value: " + (typeof v === "string" ? v : JSON.stringify(v)) };
        } catch (e) { return { result: "Error: " + e.message }; }
    } };
}

test("F1: an approved outside-dialect exec on a page-built run goes to the page's own gate and reads undefined for ml.current; no worker value and no canary reach it", T, async () => {
    // pin: the page's own window.ml carries no ml.current and the page's gate decides an approved exec
    const { pw, run } = pageWorldCtx();
    const r = await pageRun([{ name: "exec", args: { js: OUTSIDE_ALIAS } }], {
        cfg: { ...SECRET_CONFIG, selfIntrospection: true }, extra: { selfIntrospection: true },
        onTabMessage: async (p) => (p.readonlyTry ? { readonly: false } : p.name === "exec" ? await run(p.args.js) : { result: "" }),
    });
    assert.equal(r.gates.length, 1, "the page's gate was not shown the outside-dialect script");
    assert.equal(r.gates[0].tool, "exec");
    assert.ok(r.toPage().some((p) => p.name === "exec" && !p.readonlyTry && p.args.js === OUTSIDE_ALIAS), "the approved script did not reach the page");
    assert.deepEqual(r.results(), ["value: undefined:undefined"], `what the page's world read: ${JSON.stringify(r.results())}`);
    assert.equal(pw.ml.current, undefined);
    assertNone(JSON.stringify(r.results()), CANARIES, "tool result");
    assertNone(JSON.stringify(r.bg.tabMessages), CANARIES, "page messages");
    assertNone(JSON.stringify(r.res), CANARIES, "START_RUN response");
});

test("F2: an approved dialect alias exec on a page-built run (autoApproveReadonly off) runs in the page's world and reads undefined for ml.current", T, async () => {
    // pin: with autoApproveReadonly off the alias goes to the page, whose own window.ml has no ml.current
    const { run } = pageWorldCtx();
    const r = await pageRun([{ name: "exec", args: { js: DIALECT_ALIAS } }], {
        cfg: { ...SECRET_CONFIG, autoApproveReadonly: false, selfIntrospection: true }, extra: { autoApproveReadonly: false, selfIntrospection: true },
        onTabMessage: async (p) => (p.readonlyTry ? { readonly: false } : p.name === "exec" ? await run(p.args.js) : { result: "" }),
    });
    assert.equal(r.gates.length, 1);
    assert.equal(r.gates[0].tool, "exec");
    assert.ok(r.toPage().some((p) => p.name === "exec" && !p.readonlyTry && p.args.js === DIALECT_ALIAS), "the approved script did not reach the page");
    assert.deepEqual(r.results(), ["value: undefined:undefined"], `what the page's world read: ${JSON.stringify(r.results())}`);
    assertNone(JSON.stringify(r.results()), CANARIES, "tool result");
    assertNone(JSON.stringify(r.bg.tabMessages), CANARIES, "page messages");
    assertNone(JSON.stringify(r.res), CANARIES, "START_RUN response");
});

test("F3: a page-hosted loop (host \"page\") outside-dialect exec goes to the page's own gate and reads undefined for ml.current", T, async () => {
    // pin: the page-hosted agent loop never had ml.current in its tool world
    const js = "switch (1) { case 1: { const m = window.ml; return typeof m.current + ':' + String(m.current && m.current.run.id); } default: return 'no'; }";
    const turns = [
        { content: "", tool_calls: [{ id: "c1", name: "exec", arguments: { js } }] },
        { content: "done", tool_calls: [] },
    ];
    const world = loadPageWorld({
        config: { pageApprovalAllowed: true, autoApproveReadonly: true },
        onRuntimeMessage: (m) => {
            if (m.type === "GET_CONFIG" || m.type === "MODEL_CAPS") return undefined;
            return { data: turns.shift() ?? { content: "done", tool_calls: [] } };
        },
    });
    const approvals = [];
    const res = await world.ml.agent("x", {
        host: "page", vision: false, signal: new AbortController().signal,
        approve: (req) => { approvals.push(plain({ tool: req.tool, js: req.arguments?.js })); return true; },
    });
    const transcript = plain(res.transcript ?? res);
    assert.equal(approvals.length, 1, "the page's gate was not asked once");
    assert.equal(approvals[0].tool, "exec");
    assert.equal(transcript[0].result, "page-writable (ran in page world):\nundefined:undefined", JSON.stringify(transcript[0]));
    assert.equal(world.ml.current, undefined);
    assertNone(JSON.stringify(transcript), CANARIES, "transcript");
});

// --- G. a worker-built run reads its own keys; no sessions or sessionRows ---

test("G: a worker-built run's ml.current names its fields and neither sessions nor sessionRows", T, async () => {
    // pin: ml.current never carried sessions or sessionRows
    const r = await pageRun([
        { name: "exec", args: { js: "return Object.keys(ml.current).join(',');" } },
        { name: "exec", args: { js: "return ml.current.run.model;" } },
    ], { start: "worker" });
    const out = r.results();
    const keys = out[0].split(",");
    assert.ok(keys.includes("run") && keys.includes("messages"), `keys: ${out[0]}`);
    assert.ok(!keys.includes("sessions") && !keys.includes("sessionRows"), `keys: ${out[0]}`);
    assert.match(out[1], /default-model/, "positive control: the worker-built run reads ml.current.run.model");
});

// --- 2a/2c. focus and run.backend from the #2765 set: the sentence is the whole answer ---

test("2a: a page-built run's ml.current.focus reads the sentence and never queries the focused window", T, async () => {
    // guards: src/sw/sw-runs.ts readsCurrent; src/sw/sw-run-host.ts currentSource. Note: the #2765 focus field is not on this base; the sentence is the assertion
    const box = focusStub(OTHER_TAB_WIN);
    const r = await pageRun([{ name: "exec", args: { js: "return JSON.stringify(ml.current.focus);" } }], {
        cfg: { ...SECRET_CONFIG, selfIntrospection: true }, extra: { selfIntrospection: true },
        onBg: (bg) => { bg.context.chrome.windows.getLastFocused = box.win; },
    });
    assert.deepEqual(r.results(), [NONE]);
    assert.equal(box.asked, 0);
    assert.deepEqual(r.gates, []);
    assert.deepEqual(r.execToPage(), []);
    assertNone(JSON.stringify(r.res), CANARIES, "START_RUN response");
    assertNone(JSON.stringify(r.bodies()), CANARIES, "model calls");
});

test("2c: a page-built run's ml.current.run.backend reads the sentence and names no backend", T, async () => {
    // guards: src/sw/sw-runs.ts readsCurrent; src/sw/sw-run-host.ts noCurrentRefusal. Note: the #2765 run.backend field is not on this base; the sentence is the assertion
    const r = await pageRun([{ name: "exec", args: { js: "return ml.current.run.backend;" } }], {
        cfg: { ...SECRET_CONFIG, selfIntrospection: true }, extra: { selfIntrospection: true },
    });
    assert.deepEqual(r.results(), [NONE]);
    assert.doesNotMatch(r.results().join("\n"), /open-webui|ollama/i);
    assert.deepEqual(r.gates, []);
    assert.deepEqual(r.execToPage(), []);
    assertNone(JSON.stringify(r.res), CANARIES, "START_RUN response");
    assertNone(JSON.stringify(r.bodies()), CANARIES, "model calls");
});
