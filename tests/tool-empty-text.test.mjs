// tool-empty-text.test.mjs — an empty string a tool answers with is said in words to the model, on every kind of run.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { runAgentLoop } from "../src/agent/agent-loop.ts";
import { pageWorldResult } from "../src/agent/output-clip.ts";
import { EXEC_EXPECT_IGNORED_NOTE } from "../src/sw/sw-exec-task.ts";
import { EMPTY_TEXT } from "../src/tools/tool-answer.ts";
import { executeTool } from "../src/tools/tool-exec.ts";
import { TokenStore, derefPipe } from "../src/pointers/token-pipe.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadDomWorld, loadPageWorld, runIdOf } = require("./helpers");
const PAGE_RUN = runIdOf("rt");

const T = { timeout: 15000 };
const SITE_URL = "https://site.example/page";
const tick = () => new Promise((r) => setTimeout(r, 0));
const call = (name, args = {}) => ({ content: "", tool_calls: [{ id: "c1", name, arguments: args }] });
const reply = (content) => ({ content, tool_calls: [] });
const PARAMS = { type: "object", properties: {} };

// --- the sentence ---

test("the sentence, word for word", () => {
    assert.equal(EMPTY_TEXT, "The tool ran and returned empty text.");
});

// --- the loop: one place for every run ---

/** A run whose model calls `name` once. @returns the tool message it read, and the step's event */
async function loopOnce(name, over, requiresApproval = false) {
    const turns = [call(name), reply("done")], events = [];
    let read;
    await runAgentLoop("x", { tools: [{ name, requiresApproval }] }, {
        callModel: async () => turns.shift(),
        runTool: async () => ({ result: "not reached" }),
        approve: async () => true,
        autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, result) => { read = result; m.push({ role: "tool", content: result }); },
        emit: (ev) => events.push(ev),
        ...over,
    });
    return { read, step: events.find((e) => e.tool === name && !e.pending) };
}

test("an empty result is the sentence in the tool message and in the step the panel and the exports show", async () => {
    const { read, step } = await loopOnce("fares", { runTool: async () => ({ result: "" }) });
    assert.equal(read, EMPTY_TEXT);
    assert.equal(step.result, EMPTY_TEXT);
});

test("only the empty string is empty: spaces and newlines go as they are", async () => {
    for (const text of [" ", "\n", " \n\t"]) {
        const { read } = await loopOnce("fares", { runTool: async () => ({ result: text }) });
        assert.equal(read, text, JSON.stringify(text));
    }
});

test("a read-only survey that answered an empty string is said the same way", async () => {
    const { read } = await loopOnce("exec", { tryReadonly: async () => ({ result: "" }) }, true);
    assert.equal(read, EMPTY_TEXT);
});

// --- the pointer: it holds the value, and reading it says the sentence ---

const DEREF = { name: "dereference", args: { token: "@tool:fares" } };
/** What a `dereference` of a pointer that holds "" answers: a header that counts no characters, then the sentence. */
const SAID = /^@tool:[0-9a-f]{7} \(fares\) — text, 0 chars \/ 1 lines, [^\n]*\.\n\nThe tool ran and returned empty text\./;

test("the pointer of an empty answer holds the empty string: code and a pipe read that, a dereference says the sentence", async () => {
    // A tool's own empty answer, and an exec's empty value beside the heading its text leads with.
    for (const out of [{ result: "" }, { result: pageWorldResult(EMPTY_TEXT), renderOut: { type: "exec-out", value: "" } }]) {
        const tokenStore = new TokenStore(), read = [];
        const turns = [call("fares", { token: true }), call(DEREF.name, DEREF.args), call(DEREF.name, { ...DEREF.args, pipe: "head 1" }), reply("done")];
        await runAgentLoop("x", { tools: [{ name: "fares" }, { name: "dereference" }], maxSteps: () => 12, toolTokens: true, runHash: "abcdef", tokenStore }, {
            callModel: async () => turns.shift(), runTool: async () => out, approve: async () => true, autoApprove: () => null,
            buildMessages: (task) => [{ role: "user", content: task }], pushAssistant: () => {},
            pushToolResult: (_m, _c, result) => read.push(result), emit: () => {},
        });
        const held = tokenStore.get("@tool:fares");
        assert.equal(held.out, "");
        assert.equal(derefPipe(held, "out", ""), "", "what code reads");
        assert.ok(read[0].includes(EMPTY_TEXT), read[0]);
        assert.match(read[1], SAID);
        assert.match(read[2], SAID, "through a pipe");
    }
});

test("a pipe that matched nothing in a text is not said to be an empty answer", async () => {
    const read = [], turns = [call("fares", { token: true }), call(DEREF.name, { ...DEREF.args, pipe: "tail 0" }), reply("done")];
    await runAgentLoop("x", { tools: [{ name: "fares" }, { name: "dereference" }], maxSteps: () => 12, toolTokens: true, runHash: "abcdef" }, {
        callModel: async () => turns.shift(), runTool: async () => ({ result: "forty-two" }), approve: async () => true, autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }], pushAssistant: () => {},
        pushToolResult: (_m, _c, result) => read.push(result), emit: () => {},
    });
    assert.ok(!read[1].includes(EMPTY_TEXT), read[1]);
});

/** A run that keeps pointers, whose model makes `turns`' calls while `fares` answers `out`. @returns the tool messages it read, and the store */
async function pointerRun(turns, out) {
    const tokenStore = new TokenStore(), read = [];
    const left = [...turns, reply("done")];
    await runAgentLoop("x", { tools: [{ name: "fares" }, { name: "dereference" }], maxSteps: () => 12, toolTokens: true, runHash: "abcdef", tokenStore }, {
        callModel: async () => left.shift(), runTool: async () => out, approve: async () => true, autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }], pushAssistant: () => {},
        pushToolResult: (_m, _c, result) => read.push(result), emit: () => {},
    });
    return { read, tokenStore };
}

test("the pointer of a pipe that matched nothing reads blank again, not as an empty answer", async () => {
    const { read } = await pointerRun([call("fares", { token: true }), call(DEREF.name, { ...DEREF.args, pipe: "tail 0" }), call(DEREF.name, { token: "@tool:dereference" })], { result: "forty-two" });
    assert.match(read[2], /^@tool:[0-9a-f]{7} \(/, "the minted view was read");
    assert.ok(!read[2].includes(EMPTY_TEXT), read[2]);
});

// A tool's own render is what can put a fuller copy shorter than the sentence beside an empty answer.
test("a fuller copy beside an empty answer is held, though it is shorter than the sentence", async () => {
    const { tokenStore } = await pointerRun([call("fares", { token: true })], { result: "", renderOut: { type: "python-out", stdout: "hi" } });
    const held = tokenStore.get("@tool:fares");
    assert.equal(held.out, "");
    assert.equal(held.full, "hi");
});

test("an exec that printed beside an empty value has a pointer holding its text", async () => {
    const result = pageWorldResult("console:\nhi\n\nvalue: ");
    const { tokenStore } = await pointerRun([call("fares", { token: true })], { result, renderOut: { type: "exec-out", value: "", stdout: "hi" } });
    assert.equal(tokenStore.get("@tool:fares").out, result);
});

test("a render with an error beside an empty value has a pointer holding the result's text", async () => {
    const result = "The script stopped early.";
    const { tokenStore } = await pointerRun([call("fares", { token: true })], { result, renderOut: { type: "exec-out", value: "", error: "stopped" } });
    assert.equal(tokenStore.get("@tool:fares").out, result);
});

// --- the call itself ---

test("a tool's call keeps the empty string, and says it in words only in front of an argument note", async () => {
    const tool = { name: "fares", description: "", parameters: { type: "object", properties: { day: { type: "string" } } } };
    for (const run of [() => "", () => ({ content: "" })]) {
        assert.equal((await executeTool({ ...tool, run }, {})).result, "");
        const noted = (await executeTool({ ...tool, run }, { extra: 1 })).result;
        assert.ok(noted.startsWith(`${EMPTY_TEXT}\n\n⚠ Argument schema issue(s): `), noted);
    }
});

test("an exec in the page's world: an empty value is the sentence, and beside printed text the printed text is the answer", T, async () => {
    const exec = (js) => loadDomWorld("<p>x</p>").ml.domTools.find((t) => t.name === "exec").run({ js }, {});
    assert.equal((await exec("return ''")).content, pageWorldResult(EMPTY_TEXT));
    assert.equal((await exec("console.log('hi'); return ''")).content, pageWorldResult("console:\nhi\n\nvalue: "));
});

// --- a run the page hosts ---

test("a page-hosted run's model reads the sentence for a tool that answered an empty string", T, async () => {
    const turns = [call("fares"), reply("done")];
    const world = loadPageWorld({ onRuntimeMessage: (m) => m.type === "GET_CONFIG" || m.type === "MODEL_CAPS" ? undefined : { data: turns.shift() } });
    const res = await world.ml.agent("x", { tools: [world.ml.defineTool({ name: "fares", run: () => "" })], maxSteps: 3 });
    assert.equal(res.transcript[0].result, EMPTY_TEXT);
});

test("a page-hosted run's pointer holds the empty string", T, async () => {
    const turns = [call("fares", { token: true }), call(DEREF.name, DEREF.args), reply("done")];
    const world = loadPageWorld({ onRuntimeMessage: (m) => m.type === "GET_CONFIG" || m.type === "MODEL_CAPS" ? undefined : { data: turns.shift() } });
    const res = await world.ml.agent("x", { tools: [world.ml.defineTool({ name: "fares", run: () => "" })], maxSteps: 12, toolTokens: true });
    assert.equal(res.transcript[0].result, EMPTY_TEXT);
    assert.match(res.transcript[1].result, SAID);
});

// --- a run the worker hosts ---

/** A worker-hosted run whose model calls `tool` once, the page answering `envelope`, and then `then` where there is one. @returns the tool message it read */
async function workerOnce(tool, envelope, then) {
    let read, turn = 0;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        openTabs: [{ id: 8, url: SITE_URL, title: "Site" }],
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            const next = [tool, then][turn++];
            if (next) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${turn}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args ?? {}) } }] } }] });
            read = c.body.messages.filter((m) => m.role === "tool").at(-1)?.content;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_tab, msg) => {
            // A server tool and an exec ask first: the person says yes.
            if (msg?.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            return msg?.type === "RUN_TOOL_IN_PAGE" && msg.payload?.name === tool.name && !msg.payload.renderOnly && !msg.payload.precheck ? envelope : undefined;
        },
    });
    const { args: _args, ...def } = tool;
    void bg.send({ type: "START_RUN", payload: {
        runId: PAGE_RUN, task: "x", systemPrompt: "S", tools: [def, { name: "dereference" }].map((t) => ({ requiresApproval: false, description: "", capabilities: [], parameters: PARAMS, ...t })), toolTokens: true,
        model: "m", think: null, maxSteps: 12, autoApprovePython: false, autoApproveReadonly: false, surface: "devtools",
    } }, { tab: { id: 8 } });
    for (let i = 0; i < 500 && read === undefined; i++) await tick();
    return read;
}

const TOOLS = {
    "a page's tool": { name: "fares" },
    "a server tool": { name: "srv1__search", remote: { via: "openwebui", toolId: "srv1", fn: "search" } },
    "an exec": { name: "exec", args: { js: "return ''" }, parameters: { type: "object", properties: { js: { type: "string" } } } },
};

test("a worker-hosted run's model reads the sentence for an empty string from a page's tool, a server tool and an exec", T, async () => {
    for (const [what, tool] of Object.entries(TOOLS)) assert.equal(await workerOnce(tool, { result: "" }), EMPTY_TEXT, what);
});

test("a worker-hosted run's pointer holds the empty string", T, async () => {
    assert.match(await workerOnce({ ...TOOLS["a page's tool"], args: { token: true } }, { result: "" }, DEREF), SAID);
});

test("a page that answered nothing is still an error, not an empty text", T, async () => {
    for (const envelope of [null, {}]) assert.equal(await workerOnce(TOOLS["a page's tool"], envelope), 'Error: the page returned nothing for tool "fares".', JSON.stringify(envelope));
});

// Only a run the worker built routes its exec, and a route is what puts a note on a page's answer.
test("a worker-hosted exec that answered an empty string says so in front of a note about the call", T, async () => {
    let read, turn = 0;
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: false },
        openTabs: [{ id: 8, url: SITE_URL, title: "Site" }],
        local: { ml_site_always: [new URL(SITE_URL).origin] },
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            if (!turn++) return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "exec", arguments: JSON.stringify({ js: "return ''", expect_ms: 5000 }) } }] } }] });
            read = c.body.messages.filter((m) => m.role === "tool").at(-1)?.content;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_tab, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE" || msg.payload.renderOnly || msg.payload.precheck) return undefined;
            return { result: "" };
        },
    });
    await bg.context.__mlStartUserRunForTest(8, { task: "x", surface: "hud" });
    for (let i = 0; i < 500 && read === undefined; i++) await tick();
    assert.equal(read, `${EMPTY_TEXT}\n\n${EXEC_EXPECT_IGNORED_NOTE}`);
});
