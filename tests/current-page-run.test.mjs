// current-page-run.test.mjs — which runs have `ml.current` (docs/spec/CURRENT_CONTEXT.md): one the worker started for the
// person has it; a run a page built has none, and neither has a session stored before the run said who started it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { noCurrentText } from "../src/ml/ml-member-tools.ts";
import { apiDocsTool } from "../src/tools/api-docs-tool.ts";
import { defineTool } from "../src/ml/ml-tool-factories.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadPageWorld, runIdOf } = require("./helpers");
const PAGE_RUN = runIdOf("pagerun1");

const T = { timeout: 10000 };
const SITE = { id: 7, url: "https://site.example/page", title: "Site" };
const SENDER = { tab: { id: 7, url: SITE.url }, url: SITE.url, origin: "https://site.example", documentId: "doc-7", frameId: 0 };
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const tool = (name, props = {}) => ({ name, description: name, parameters: { type: "object", properties: props }, requiresApproval: name === "exec", capabilities: [], ...(name === "exec" ? { precheck: true } : {}) });
const EXEC = tool("exec", { js: { type: "string" } });
const NONE = "Error: ml.current is not available in this run.";

/** A worker whose model runs each of `scripts` with exec, then answers; what reached the page and the gates it raised. */
function world(scripts, { cfg = {}, local } = {}) {
    let n = 0;
    const gates = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true, ...cfg },
        openTabs: [SITE], ...(local ? { local } : {}),
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const js = scripts[n++];
            return jsonResponse({ choices: [{ message: js === undefined ? { content: "done" } : { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: "exec", arguments: JSON.stringify({ js }) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            const ev = msg.type === "ML_DEBUG_TO_PAGE" ? msg.event : null;
            if (ev?.awaitingApproval) { gates.push(ev.arguments?.js); void bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, decision: true } }); }
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            return msg.type === "RUN_TOOL_IN_PAGE" ? (msg.payload.readonlyTry ? { readonly: false } : { result: "FROM THE PAGE" }) : undefined;
        },
    });
    const chats = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const settled = async () => { for (let i = 0; i < 400 && n <= scripts.length; i++) await new Promise((r) => setTimeout(r, 0)); await flush(); };
    return {
        bg, gates, chats, settled,
        results: () => chats().at(-1).body.messages.filter((m) => m.role === "tool").map((m) => m.content),
        execToPage: () => bg.tabMessages.filter(([, m]) => m.type === "RUN_TOOL_IN_PAGE" && m.payload.name === "exec" && !m.payload.renderOnly && !m.payload.finish),
    };
}
const startPageRun = (w, extra = {}) => w.bg.send({ type: "START_RUN", payload: { runId: PAGE_RUN, task: "t", systemPrompt: "s", tools: [EXEC], model: "m", think: null, maxSteps: 8, autoApproveReadonly: true, autoApprovePython: false, surface: "off", ...extra } }, SENDER);

// --- a run a page built has none ---

for (const autoApproveReadonly of [true, false]) test(`a page-built run's script that names ml.current reads the sentence: no card, nothing sent to the page (autoApproveReadonly ${autoApproveReadonly})`, T, async () => {
    const w = world(["ml.current.run.id", "document.title + ml.current.run.id", "document.title = ml . current.run.id", "1 + 1"], { cfg: { autoApproveReadonly } });
    void startPageRun(w, { autoApproveReadonly, selfIntrospection: true });
    await w.settled();
    assert.deepEqual(w.results().slice(0, 3), [NONE, NONE, NONE]);
    assert.ok(!w.gates.some((js) => /current/.test(js)), "no card for a script that cannot work");
    assert.ok(!w.execToPage().some(([, m]) => /current/.test(m.payload.args.js)), "the page was sent the script");
    if (autoApproveReadonly) assert.match(w.results()[3], /2/, "a script that does not name it is surveyed as before");
});

test("a page-built run reaches no ml.current through an alias, and its survey says why", T, async () => {
    const w = world(["const m = ml; return m.current.run.id", "const { current } = ml; return current"]);
    void startPageRun(w);
    await w.settled();
    for (const r of w.results()) assert.match(r, /ml\.current is not available in this run\./);
    assert.deepEqual(w.gates, []);
});

test("the sentence names chat_metadata only for a run that has the tool", T, async () => {
    const w = world(["ml.current.run"]);
    void startPageRun(w, { tools: [EXEC, tool("chat_metadata")] });
    await w.settled();
    assert.deepEqual(w.results(), [`${NONE} chat_metadata reports the run's figures.`]);
    assert.equal(noCurrentText(() => false), "ml.current is not available in this run.");
});

test("a survey in a loop the page hosts itself reads the sentence, and its own gate is not asked", T, async () => {
    const turns = [{ content: "", tool_calls: [{ id: "c1", name: "exec", arguments: { js: "document.title + ml.current.run.id" } }] }, { content: "done", tool_calls: [] }];
    const world = loadPageWorld({
        config: { pageApprovalAllowed: true, autoApproveReadonly: true },
        onRuntimeMessage: (m) => (m.type === "GET_CONFIG" || m.type === "MODEL_CAPS" ? undefined : { data: turns.shift() ?? { content: "done", tool_calls: [] } }),
    });
    const asked = [];
    const res = await world.ml.agent("x", { host: "page", vision: false, approve: (req) => { asked.push(req.tool); return false; } });
    assert.match(String(res.transcript[0].result), /ml\.current is not available in this run\./);
    assert.equal(asked.length, 0);
});

test("a page that adopts a run after a navigation holds a worker-built one as the worker's, and one a page built as the page's", T, async () => {
    const p = loadPageWorld({ config: { autoApproveReadonly: true } });
    const survey = (runId, rebuild) => {
        p.ml._adoptRun(runId, { toolNames: ["exec"], ...rebuild });
        const done = new Promise((res) => p.fromInjected((e) => { if (e.data?.type === "PAGE_TOOL_RESULT" && e.data.callId === runId) res(e.data); }));
        p.asContent({ type: "PAGE_TOOL_RUN", callId: runId, runId, name: "exec", args: { js: "ml.current.run.id" }, readonlyTry: true });
        return done;
    };
    // The page leg's own refusal is only for a run without it. The worker answers the other kind before the page is asked.
    assert.match(JSON.stringify(await survey("adopted-page", {})), /ml\.current is not available in this run\./);
    assert.doesNotMatch(JSON.stringify(await survey("adopted-worker", { builtBy: "worker" })), /not available in this run/);
});

// --- a run the person started has it, and one stored before the run said who started it does not ---

test("a run the worker started for the person reads its own id, with no card", T, async () => {
    const w = world(["ml.current.run.model"]);
    await w.bg.context.__mlStartUserRunForTest(7, { task: "t", surface: "hud" });
    await w.settled();
    assert.match(w.results()[0], /default-model/);
    assert.deepEqual(w.gates, []);
    assert.match(w.chats()[0].body.messages[0].content, /ml\.current/, "its prompt names it");
});

test("UPGRADE: a session stored without `startedBy`, continued: a script naming ml.current reads the sentence with no card, and the run goes on", T, async () => {
    const runId = "oldrun01";
    const w = world(["ml.current.run.id"], { local: { [`ml_bgrun_${runId}`]: {
        version: "9.9.9", ts: Date.now(), tabId: 7, messages: [{ role: "user", content: "first" }, { role: "assistant", content: "done" }],
        p: { runId, task: "first", tools: [EXEC], model: "m", think: null, maxSteps: 5, systemPrompt: "OLD PROMPT naming ml.current", surface: "off", autoApprovePython: false, autoApproveReadonly: true, builtBy: "worker", crossPage: true,
            rebuild: { toolNames: ["exec"], model: "m", builtBy: "worker", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true } },
    } } });
    await w.bg.context.__mlEvictForTest();
    const r = await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash: runId, action: "send", text: "again", surface: "hud" } }, { tab: { id: 7, url: SITE.url }, url: SITE.url });
    assert.equal(r.data, "turn");
    await w.settled();
    assert.deepEqual(w.results(), [NONE]);
    assert.deepEqual(w.gates, []);
    assert.equal(w.chats().length, 2, "the model was called again after the refusal");
    // The stated limit: a stored prompt is replayed as stored.
    assert.match(JSON.stringify(w.chats()[0].body.messages), /OLD PROMPT naming ml\.current/);
});

// --- agent_api_docs for a run without it ---

test("agent_api_docs serves ml.current only to a run that has it; asked for by name, a run without it reads the sentence", T, async () => {
    const src = (has) => ({ invocation: async () => null, config: async () => null, ...(has === undefined ? {} : { hasCurrent: () => has }) });
    const ask = async (has, args) => { const r = await apiDocsTool(defineTool, src(has)).run(args, { hasTool: () => false }); return typeof r === "string" ? r : r.content; };
    assert.match(await ask(true, { types: ["CurrentSnapshot"] }), /interface CurrentSnapshot/, "positive control");
    for (const has of [false, undefined]) {
        assert.match(await ask(has, { members: ["current"] }), /ml\.current is not available in this run\./);
        assert.doesNotMatch(await ask(has, { types: ["CurrentSnapshot"] }), /interface CurrentSnapshot/);
        assert.doesNotMatch(await ask(has, {}), /readonly current\?/);
    }
    assert.match(await ask(true, { members: ["current"] }), /readonly current\?/);
});

test("agent_api_docs' programs section names ml.current only to a run that has it", T, async () => {
    const section = async (has) => {
        const src = { invocation: async () => null, config: async () => null, ...(has === undefined ? {} : { hasCurrent: () => has }) };
        const r = await apiDocsTool(defineTool, src).run({ search: "ml.sh" }, { hasTool: () => false });
        return (typeof r === "string" ? r : r.content).match(/## Running programs on the person's machine[\s\S]*?Every call still asks them\./)[0];
    };
    assert.match(await section(true), /`ml\.current\.runtime\.capabilities` reports `shellHost` when one answers\. Without `shellHost` you have no `ml\.sh`/);
    for (const has of [false, undefined]) {
        assert.doesNotMatch(await section(has), /ml\.current|shellHost/);
        assert.match(await section(has), /a separate program they install once\. Without it you have no `ml\.sh`: do not promise/);
    }
});
