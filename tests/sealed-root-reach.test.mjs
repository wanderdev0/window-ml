// sealed-root-reach.test.mjs — who may reach into a sealed (closed or declarative) shadow root through the debugger: a run
// the person started, with the model's own selector. What a page sends, and a run a page built, resolves nothing there.
//
// The built worker in node:vm (tests/helpers.js `loadBackground`); the page is played by `onTabMessage`, CDP by `sealed`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { buildClickTool, buildTypeTool, verifyInWorker } from "../src/tools/builtin-tools.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const SITE = { id: 3, windowId: 1, active: true, url: "https://site.example/form", title: "Form" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", cdp: true };
const SEL = "x-host >>> button";
const LINE = "button «Inner-4471»";

/** CDP over two sealed hosts, `x-host` (two buttons) and `other-host` (an input). Records selectors asked, clicks, keys. */
function sealed() {
    const seen = { asked: [], clicks: [], keys: [] };
    const HOSTS = { "x-host": 2, "other-host": 12 }, INNER = { "3 button": [4, 5], "3 button[title=\"it's\"]": [4], "13 input": [14] };
    const BOX = { o4: { line: LINE, cx: 50, cy: 60, w: 40, h: 20 }, o5: { line: "button «Second»", cx: 150, cy: 160, w: 40, h: 20 }, o14: { line: "input «Other»", cx: 250, cy: 260, w: 40, h: 20 } };
    const cmd = (method, params) => {
        if (method === "Input.dispatchMouseEvent") { seen.clicks.push([params.x, params.y]); return {}; }
        if (method === "Input.dispatchKeyEvent") { seen.keys.push(params); return {}; }
        if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
        if (method === "DOM.querySelectorAll") {
            seen.asked.push(params.selector);
            return { nodeIds: params.nodeId === 1 ? (HOSTS[params.selector] ? [HOSTS[params.selector]] : []) : INNER[`${params.nodeId} ${params.selector}`] ?? [] };
        }
        if (method === "DOM.describeNode") return { node: params.nodeId === 2 ? { shadowRoots: [{ nodeId: 3 }] } : params.nodeId === 12 ? { shadowRoots: [{ nodeId: 13 }] } : {} };
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 77 };
        if (method === "DOM.resolveNode") return { object: { objectId: `o${params.nodeId}` } };
        if (method === "Runtime.callFunctionOn") return { result: { value: BOX[params.objectId] } };
        return {};
    };
    return { seen, cmd };
}

/** One run whose driver calls `call` once and then answers; `reply` is the page's envelope for that call. `by` says who
 *  built it: the person (the worker's own start) or the page (its START_RUN). The call is approved when it asks. `cdp` is the
 *  debugger setting, `locate` whether a page-built run offers that tool. */
async function run(by, call, reply, { cdp = true, locate = false } = {}) {
    const { seen, cmd } = sealed();
    let turns = 0, last = null, sent = 0, answer = null;
    const bg = loadBackground({
        config: { ...config, cdp }, openTabs: [SITE], ...(by === "person" ? { siteGate: true } : {}), onDebuggerCommand: cmd,
        onFetch: (c) => {
            if (!c.url.includes("/chat/completions")) return jsonResponse({});
            last = c.body.messages;
            return ++turns === 1
                ? jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } }] })
                : jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload;
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.name !== call.name) return { result: "" };
            sent++;
            return reply;
        },
    });
    if (by === "person") await bg.context.__mlStartUserRunForTest(SITE.id, { task: "use the form", surface: "hud" });
    else answer = await bg.send({ type: "START_RUN", payload: {
        runId: "pg", task: "use the form", systemPrompt: "S", model: "m", think: null, maxSteps: 5, autoApprovePython: false, autoApproveReadonly: false, surface: "devtools",
        tools: [{ name: call.name, requiresApproval: call.name !== "describeElement", description: "", parameters: { type: "object", properties: { selector: { type: "string" }, index: { type: "number" }, text: { type: "string" } } }, capabilities: [] }, ...(locate ? [{ name: "locate", requiresApproval: false, description: "", parameters: { type: "object", properties: {} }, capabilities: [] }] : [])],
    } }, { tab: { id: SITE.id, url: SITE.url } });
    for (let i = 0; i < 3000 && turns < 2; i++) await tick();
    assert.equal(turns, 2, "control: the run took both its turns");
    assert.equal(sent, 1, "control: the call reached the page");
    return { ...seen, attached: bg.debuggerCalls.some((c) => c[0] === "attach"), answer: JSON.stringify(answer ?? null), result: (last ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n") };
}

const click = (args = {}) => ({ name: "click", args: { selector: SEL, ...args } });
const type = (args = {}) => ({ name: "type", args: { selector: SEL, text: "hi", ...args } });

// --- what a page sends ---

test("a page's own request to resolve a sealed root gets nothing, never attaches the debugger, and is not left waiting", T, async () => {
    const { seen, cmd } = sealed();
    const bg = loadBackground({ config, openTabs: [SITE], onDebuggerCommand: cmd });
    const { kept, answered } = bg.sendKept({ type: "CDP_SHADOW_RESOLVE", payload: { selector: SEL } }, { tab: { id: SITE.id, url: SITE.url } });
    // A handler that keeps no channel open lets Chrome close it, which answers the asker with an error.
    if (kept) assert.equal((await answered)?.data, undefined);
    for (let i = 0; i < 50; i++) await tick();
    assert.deepEqual(seen.asked, []);
    assert.equal(bg.debuggerCalls.length, 0);
    assert.ok(!kept, "the worker has no handler that holds this message");
});

test("control: describeElement in a run the person started attaches the debugger and resolves", T, async () => {
    const r = await run("person", { name: "describeElement", args: { selector: SEL } }, { result: "", cdpShadowResolve: { selector: SEL } });
    assert.ok(r.attached);
    assert.match(r.result, /2 elements inside a sealed shadow root[\s\S]*Inner-4471/);
});

// --- a run a page built ---

// A page that starts a run reads its tool results (START_RUN's answer carries them), so a sealed target is neither resolved nor described in one.

for (const [name, call, reply] of [
    ["describeElement", { name: "describeElement", args: { selector: SEL } }, { result: "", cdpShadowResolve: { selector: SEL } }],
    ["click", click(), { result: "sealed", cdpShadowClick: { selector: SEL, index: 0 } }],
    ["type", type(), { result: "sealed", cdpType: { selector: SEL, index: 0, text: "hi" } }],
]) test(`a run a page built: ${name} into a sealed root resolves nothing, acts on nothing and says so`, T, async () => {
    const r = await run("page", call, reply);
    assert.deepEqual({ asked: r.asked, clicks: r.clicks, keys: r.keys.length }, { asked: [], clicks: [], keys: 0 });
    assert.ok(!r.result.includes("Inner-4471"), r.result);
    assert.ok(r.answer.includes("done"), "control: this is what the page's own script is handed for its run");
    assert.ok(!r.answer.includes("Inner-4471"), r.answer);
    assert.match(r.result, /sealed \(closed or declarative\) shadow root that this run's tools cannot enter/);
});

// The worker asks one question of the reply, whether it carries a selector at all: what is in it decides nothing.
for (const selector of [[SEL], { a: 1 }, 1, true, "", 0, null]) test(`a run a page built: a type the page answers with the selector ${JSON.stringify(selector)} resolves nothing and types nothing`, T, async () => {
    const r = await run("page", type(), { result: "sealed", cdpType: { selector, index: 0, text: "hi" } });
    assert.deepEqual({ asked: r.asked, clicks: r.clicks, keys: r.keys.length }, { asked: [], clicks: [], keys: 0 });
});

// The refusal points at locate only where acting on the point it returns works: the run offers it and the debugger is on.
for (const [name, call, reply] of [
    ["describeElement", { name: "describeElement", args: { selector: SEL } }, { result: "", cdpShadowResolve: { selector: SEL } }],
    ["click", click(), { result: "sealed", cdpShadowClick: { selector: SEL, index: 0 } }],
    ["type", type(), { result: "sealed", cdpType: { selector: SEL, index: 0, text: "hi" } }],
]) test(`a run a page built: ${name}'s refusal names locate only when the run offers it and the debugger setting is on`, T, async () => {
    const LOCATE = /Find it with locate, then act on the @pt it returns\./;
    assert.match((await run("page", call, reply, { locate: true })).result, LOCATE);
    assert.doesNotMatch((await run("page", call, reply)).result, LOCATE);
    assert.doesNotMatch((await run("page", call, reply, { locate: true, cdp: false })).result, LOCATE);
});

test("a run a page built, with the debugger setting off: a click and a type at a point act on nothing", T, async () => {
    const c = await run("page", click({ selector: "@pt:1" }), { result: "", cdpClick: { x: 7, y: 8 } }, { cdp: false });
    const t = await run("page", type({ selector: "@pt:1" }), { result: "", cdpType: { x: 7, y: 8, text: "hi" } }, { cdp: false });
    assert.deepEqual([c.clicks, t.clicks, t.keys], [[], [], []]);
});

test("control: a run a page built still clicks and types at a point through the debugger", T, async () => {
    const c = await run("page", click({ selector: "@pt:1" }), { result: "", cdpClick: { x: 7, y: 8 } });
    assert.deepEqual(c.clicks[0], [7, 8]);
    const t = await run("page", type({ selector: "@pt:1" }), { result: "", cdpType: { x: 7, y: 8, text: "hi" } });
    assert.deepEqual(t.clicks[0], [7, 8]);
    assert.ok(t.keys.length > 0);
});

// --- a run the person started ---

test("control: a run the person started clicks and types inside a sealed root, by the model's selector and index", T, async () => {
    const c = await run("person", click({ index: 1 }), { result: "", cdpShadowClick: { selector: SEL, index: 1 } });
    assert.deepEqual(c.clicks[0], [150, 160]);
    const t = await run("person", type(), { result: "", cdpType: { selector: SEL, index: 0, text: "hi" } });
    assert.deepEqual(t.clicks[0], [50, 60]);
    assert.ok(t.keys.length > 0);
});

for (const [name, call, reply] of [
    ["click", click(), { result: "", cdpShadowClick: { selector: "other-host >>> input", index: 0 } }],
    ["type", type(), { result: "", cdpType: { selector: "other-host >>> input", index: 0, text: "hi" } }],
]) {
    test(`a run the person started: ${name} resolves the model's selector, never the one the page's reply names`, T, async () => {
        const r = await run("person", call, reply);
        assert.deepEqual(r.asked, ["x-host", "button"]);
        assert.deepEqual(r.clicks[0], [50, 60]);
        assert.doesNotMatch(r.result, /that call cannot take/);
    });
    test(`a run the person started: ${name} uses the model's index, never the one the page's reply names`, T, async () => {
        const own = structuredClone(reply);
        Object.assign(own.cdpShadowClick ?? own.cdpType, { selector: SEL, index: 1 });
        const r = await run("person", call, own);
        assert.deepEqual(r.clicks[0], [50, 60]);
        assert.doesNotMatch(r.result, /that call cannot take/);
    });
}

for (const [name, call, reply] of [
    ["a click on a plain selector", click({ selector: "#go" }), { result: "", cdpShadowClick: { selector: SEL, index: 0 } }],
    ["a type into a plain selector", type({ selector: "#field" }), { result: "", cdpType: { selector: SEL, index: 0, text: "hi" } }],
    ["a describeElement", { name: "describeElement", args: { selector: SEL } }, { result: "", cdpShadowClick: { selector: SEL, index: 0 } }],
]) test(`a run the person started: ${name} the page answers with a sealed target acts on nothing`, T, async () => {
    const r = await run("person", call, reply);
    assert.deepEqual({ asked: r.asked, clicks: r.clicks, keys: r.keys.length }, { asked: [], clicks: [], keys: 0 });
    assert.match(r.result, /^Error: the page answered "\w+" with a debugger action that call cannot take/);
});

test("a run the person started: describeElement describes the model's selector, never the one the page's reply names", T, async () => {
    const r = await run("person", { name: "describeElement", args: { selector: SEL } }, { result: "", cdpShadowResolve: { selector: "other-host >>> input" } });
    assert.deepEqual(r.asked, ["x-host", "button"]);
    assert.match(r.result, /Inner-4471/);
    assert.doesNotMatch(r.result, /Other/);
});

/** What our own click or type tool, run in a page that holds a sealed `x-host`, hands the worker for `call`. */
async function ownReply(call) {
    const { window } = new JSDOM("<!doctype html><body><x-host></x-host></body>");
    const before = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, { window, document: window.document });
    try {
        window.document.querySelector("x-host").getBoundingClientRect = () => ({ left: 10, top: 10, width: 40, height: 20, right: 50, bottom: 30 });
        const ml = { defineTool: (t) => ({ ...t }) }, ctx = { hasTool: () => true };
        verifyInWorker(ctx);
        const { content, ...signal } = await (call.name === "click" ? buildClickTool(ml) : buildTypeTool(ml)).run(call.args, ctx);
        assert.ok(signal.cdpShadowClick ?? signal.cdpType, "control: our own tool asks for a sealed target");
        return { result: content, ...signal };
    } finally { Object.assign(globalThis, before); }
}

for (const selector of [` ${SEL} `, "x-host>>>button", ` >>> ${SEL}`, `x-host >>> button[title="it's"]`]) {
    for (const make of [click, type]) test(`a run the person started: our own ${make().name} tool's reply for ${JSON.stringify(selector)} reaches the target`, T, async () => {
        const call = make({ selector }), r = await run("person", call, await ownReply(call));
        assert.deepEqual(r.clicks[0], [50, 60]);
        assert.doesNotMatch(r.result, /that call cannot take/);
    });
}
