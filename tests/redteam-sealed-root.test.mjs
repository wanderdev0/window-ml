// redteam-sealed-root.test.mjs — a page resolves nothing in a sealed (closed or declarative) shadow root its own script
// did not attach, through the page-started shadow resolve or through a run the page built.
//
// The rule, for every row here: a root the page's own main-world script did not attach is out of the page's reach, and no
// reply a page gives a run it built can aim the debugger into any sealed root or name what is inside one. A root the
// page's own script did attach is still described without the debugger (the control), and a run the person started
// still resolves the model's own selector and index.
//
// The page world is tests/helpers.js `loadDomWorld`; the worker is `loadBackground`; CDP is a scripted fake.
// `pageWorldWithWorker` hands the page's CDP_SHADOW_RESOLVE_REQUEST straight to the worker (there is no content script
// in it), so its rows test the worker's refusal, not the content script's answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadDomWorld, runIdOf } = require("./helpers");
const jsdomIdl = require(path.join(path.dirname(require.resolve("jsdom")), "generated/idl/utils.js"));

const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const PAGE = "https://site.example/";
const SITE = { id: 7, windowId: 1, active: true, url: PAGE, title: "Site" };
const LISTS = { ml_site_schema: 2, ml_site_always: [PAGE], ml_site_agents: { [PAGE]: "always" } };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", cdp: true };
const PAGE_SENDER = { tab: { id: SITE.id, url: PAGE }, url: PAGE, origin: "https://site.example", frameId: 0 };
const TOKEN = "sealed-value-7d2c";
const INNER_TOKEN = "inner-value-4b21";

/** Attach a closed root the page's own main-world script did not attach, through the DOM implementation itself. */
function sealedRootFromOutside(document, selector, html) {
    const host = document.querySelector(selector);
    const root = jsdomIdl.implForWrapper(host).attachShadow({ mode: "closed" });
    root.innerHTML = html;
    host.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0, toJSON() {} });
    return host;
}

/** A worker whose scripted CDP would describe a sealed path by walking the hop list `hops`, answering the last hop's
 *  element with `line`. Records what was asked and what was clicked or typed. */
function cdpThatResolves(hops, line, leafSelector = ".sealed-inner") {
    const seen = { asked: [], clicks: [], keys: [], methods: [] };
    const lastRoot = hops.length ? hops[hops.length - 1].shadow : null;
    const leafClass = leafSelector.replace(/^\./, "");
    const onDebuggerCommand = (method, params) => {
        seen.methods.push(method);
        if (method === "Input.dispatchMouseEvent") { seen.clicks.push([params.x, params.y]); return {}; }
        if (method === "Input.dispatchKeyEvent") { seen.keys.push(params); return {}; }
        if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
        if (method === "DOM.querySelectorAll") {
            seen.asked.push(params.selector);
            const i = hops.findIndex((h) => h.selector === params.selector && h.parent === params.nodeId);
            if (i >= 0) return { nodeIds: [hops[i].nodeId] };
            if (params.nodeId === lastRoot && params.selector === leafSelector) return { nodeIds: [30] };
            return { nodeIds: [] };
        }
        if (method === "DOM.describeNode") {
            if (params.nodeId === 30) return { node: { attributes: ["class", leafClass] } };
            if (params.nodeId === lastRoot) return { node: { children: [{ attributes: ["class", leafClass] }] } };
            const h = hops.find((x) => x.nodeId === params.nodeId);
            return { node: h ? { attributes: [], shadowRoots: h.shadow ? [{ nodeId: h.shadow }] : [] } : {} };
        }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 5 };
        if (method === "DOM.resolveNode") return { object: { objectId: `o${params.nodeId}` } };
        if (method === "Runtime.callFunctionOn") return { result: { value: { line, cx: 5, cy: 5, w: 10, h: 10 } } };
        return undefined;
    };
    return { seen, onDebuggerCommand, cmd: onDebuggerCommand };
}

/** A page world wired to a worker for its CDP_SHADOW_RESOLVE_REQUEST messages; records every such request. */
function pageWorldWithWorker(html, { beforeInjected, hops, line, leafSelector } = {}) {
    const w = loadDomWorld(html, beforeInjected ? { beforeInjected } : undefined);
    const { seen, onDebuggerCommand } = cdpThatResolves(hops ?? [], line, leafSelector);
    const sent = [];
    const bg = loadBackground({ config: CONFIG, openTabs: [SITE], local: LISTS, onDebuggerCommand });
    w.fromInjected((e) => {
        const d = e.data;
        if (!d || d.type !== "CDP_SHADOW_RESOLVE_REQUEST") return;
        sent.push(d);
        void bg.send({ type: "CDP_SHADOW_RESOLVE", payload: d.payload }, PAGE_SENDER).then((res) => {
            w.asContent({ type: "CDP_SHADOW_RESOLVE_RESPONSE", requestId: d.requestId, result: res?.data, error: res?.error });
        });
    });
    const describe = (selector) => w.pageRun(`(async () => { const t = window.ml.domTools.find(x => x.name === "describeElement"); const r = await t.run({ selector: ${JSON.stringify(selector)} }); return typeof r === "string" ? r : r.content; })()`);
    const cancel = () => bg.context.__mlCancelAllRunsForTest();
    return { w, bg, sent, seen, describe, cancel };
}

// --- a page's own describeElement can reach nothing it did not attach ---

test("a page resolves nothing in a sealed root it did not attach (describeElement over a page-started shadow resolve)", T, async () => {
    const { w, describe, cancel } = pageWorldWithWorker('<sealed-widget></sealed-widget>', {
        hops: [{ selector: "sealed-widget", parent: 1, nodeId: 10, shadow: 20 }], line: `span.sealed-inner "${TOKEN}"`,
    });
    sealedRootFromOutside(w.document, "sealed-widget", `<span class="sealed-inner">${TOKEN}</span>`);
    try {
        assert.equal(w.pageRun('document.querySelector("sealed-widget").shadowRoot'), null);
        assert.equal(w.pageRun('document.querySelector("sealed-widget").textContent'), "");
        const plain = await describe("sealed-widget");
        assert.ok(!String(plain).includes(TOKEN), `the page's plain describe carries nothing from the sealed root: ${plain}`);
        const got = await describe("sealed-widget >>> .sealed-inner");
        assert.ok(!String(got).includes(TOKEN), `a page resolves nothing in a sealed root it did not attach: ${got}`);
    } finally { await cancel(); }
});

// The page's own script attached it before injected.js loaded. The patch never saw it, so nothing marks it as the page's.
test("a page resolves nothing in a sealed root the page attached before the patch loaded", T, async () => {
    const { w, describe, cancel } = pageWorldWithWorker('<pre-widget></pre-widget>', {
        beforeInjected: `
            const host = document.querySelector("pre-widget");
            const root = host.attachShadow({ mode: "closed" });
            root.innerHTML = '<span class="sealed-inner">${TOKEN}</span>';
            host.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0, toJSON() {} });
        `,
        hops: [{ selector: "pre-widget", parent: 1, nodeId: 10, shadow: 20 }], line: `span.sealed-inner "${TOKEN}"`,
    });
    try {
        const got = await describe("pre-widget >>> .sealed-inner");
        assert.ok(!String(got).includes(TOKEN), `a sealed root the page attached before the patch loaded: a page resolves nothing in it: ${got}`);
    } finally { await cancel(); }
});

test("a page resolves nothing in a nested sealed root inside a page-attached root", T, async () => {
    const { w, describe, cancel } = pageWorldWithWorker('<owned-widget></owned-widget>', {
        hops: [
            { selector: "owned-widget", parent: 1, nodeId: 10, shadow: 20 },
            { selector: "inner-widget", parent: 20, nodeId: 21, shadow: 22 },
        ],
        line: `span.inner-secret "${INNER_TOKEN}"`, leafSelector: ".inner-secret",
    });
    const owned = w.document.querySelector("owned-widget").attachShadow({ mode: "closed" });
    owned.innerHTML = '<inner-widget></inner-widget>';
    const inner = jsdomIdl.implForWrapper(owned.querySelector("inner-widget")).attachShadow({ mode: "closed" });
    inner.innerHTML = `<span class="inner-secret">${INNER_TOKEN}</span>`;
    try {
        const got = await describe("owned-widget >>> inner-widget >>> .inner-secret");
        assert.ok(!String(got).includes(INNER_TOKEN), `a nested sealed root the page did not attach: a page resolves nothing in it: ${got}`);
    } finally { await cancel(); }
});

// Positive controls on the same fake: a run the person started gets the token through cdpThatResolves, one-hop and two-hop.
// They exercise the worker's handling of a cdpShadowResolve reply from the page, and are green with and without the change.
function oneHopCdp() { return cdpThatResolves([{ selector: "sealed-widget", parent: 1, nodeId: 10, shadow: 20 }], `span.sealed-inner "${TOKEN}"`); }
function twoHopCdp() { return cdpThatResolves([{ selector: "owned-widget", parent: 1, nodeId: 10, shadow: 20 }, { selector: "inner-widget", parent: 20, nodeId: 21, shadow: 22 }], `span.inner-secret "${INNER_TOKEN}"`, ".inner-secret"); }

test("control: a run the person started describes a one-hop sealed selector through the fake CDP and gets the token", T, async () => {
    const r = await run("person", { name: "describeElement", args: { selector: "sealed-widget >>> .sealed-inner" } }, { result: "", cdpShadowResolve: { selector: "sealed-widget >>> .sealed-inner" } }, oneHopCdp());
    assert.ok(r.result.includes(TOKEN), `control: the person's run resolved the one-hop path: ${r.result}`);
    assert.ok(r.debuggerCalls.length > 0, "control: the person's run attached the debugger");
});

test("control: a run the person started describes a two-hop sealed selector through the fake CDP and gets the token", T, async () => {
    const r = await run("person", { name: "describeElement", args: { selector: "owned-widget >>> inner-widget >>> .inner-secret" } }, { result: "", cdpShadowResolve: { selector: "owned-widget >>> inner-widget >>> .inner-secret" } }, twoHopCdp());
    assert.ok(r.result.includes(INNER_TOKEN), `control: the person's run resolved the two-hop path: ${r.result}`);
});

// --- the page's message alone never attaches the debugger ---

// Positive control on the same fake: "control: a run the person started describes a one-hop sealed selector through the
// fake CDP and gets the token" attaches the debugger and resolves the same path.
test("a page's CDP_SHADOW_RESOLVE message alone never attaches the debugger", T, async () => {
    const { seen, onDebuggerCommand } = cdpThatResolves([{ selector: "sealed-widget", parent: 1, nodeId: 10, shadow: 20 }], TOKEN);
    const bg = loadBackground({ config: CONFIG, openTabs: [SITE], local: LISTS, debuggerPermission: true, onDebuggerCommand });
    try {
        for (const selector of ["sealed-widget >>> .sealed-inner", "sealed-widget", "button"]) {
            const { kept, answered } = bg.sendKept({ type: "CDP_SHADOW_RESOLVE", payload: { selector } }, PAGE_SENDER);
            let got = "unanswered";
            void answered.then((v) => { got = v; });
            for (let i = 0; i < 20; i++) await tick();
            assert.notEqual(kept, true, `the page's message is not kept open for an answer: ${selector}`);
            assert.equal(got, "unanswered", `the page's message is answered with nothing: ${JSON.stringify(got ?? null)}`);
            assert.ok(!JSON.stringify(got ?? null).includes(TOKEN), `the page's message carries nothing inside a sealed root: ${JSON.stringify(got ?? null)}`);
        }
        assert.deepEqual(seen.methods, [], "no debugger command was sent");
        assert.equal(bg.debuggerCalls.filter(([m]) => m === "attach").length, 0, `the page's message alone never attaches the debugger: ${JSON.stringify(bg.debuggerCalls)}`);
        assert.equal(bg.debuggerCalls.length, 0, "no debugger call of any kind");
    } finally { await bg.context.__mlCancelAllRunsForTest(); }
});

// --- control: a root the page's own script attached is still described, without the debugger ---

test("control: a closed root the page's own script attached is still described without the debugger", T, async () => {
    const w = loadDomWorld("<owned-widget></owned-widget>");
    const sent = [];
    w.fromInjected((e) => { if (e.data?.type === "CDP_SHADOW_RESOLVE_REQUEST") sent.push(e.data); });
    w.document.querySelector("owned-widget").attachShadow({ mode: "closed" }).innerHTML = `<span class="owned-inner">${TOKEN}</span>`;
    w.ml._adoptRun("r-owned", { toolNames: [], pierceClosed: true, builtBy: "worker" });
    const desc = String(w.ml.domTools.find((t) => t.name === "describeElement").run({ selector: "owned-widget >>> .owned-inner" }).content);
    assert.match(desc, new RegExp(TOKEN), `a root the page's own script attached is still described: ${desc}`);
    assert.deepEqual(sent, [], "the debugger was not asked for it");
});

// --- a run a page built: every sealed reply is refused ---

/** A scripted fake CDP over two sealed hosts, `x-host` (two buttons) and `other-host` (an input). */
function sealedCdp() {
    const seen = { asked: [], clicks: [], keys: [] };
    const HOSTS = { "x-host": 2, "other-host": 12, "outer-host": 20 }, INNER = { "3 button": [4, 5], "13 input": [14], "21 mid-host": [22], "23 button": [24] };
    const BOX = { o4: { line: LINE, cx: 50, cy: 60, w: 40, h: 20 }, o5: { line: "button «Second»", cx: 150, cy: 160, w: 40, h: 20 }, o14: { line: "input «Other»", cx: 250, cy: 260, w: 40, h: 20 }, o24: { line: "button «Nested»", cx: 350, cy: 360, w: 40, h: 20 } };
    const cmd = (method, params) => {
        if (method === "Input.dispatchMouseEvent") { seen.clicks.push([params.x, params.y]); return {}; }
        if (method === "Input.dispatchKeyEvent") { seen.keys.push(params); return {}; }
        if (method === "DOM.getDocument") return { root: { nodeId: 1 } };
        if (method === "DOM.querySelectorAll") {
            seen.asked.push(params.selector);
            return { nodeIds: params.nodeId === 1 ? (HOSTS[params.selector] ? [HOSTS[params.selector]] : []) : INNER[`${params.nodeId} ${params.selector}`] ?? [] };
        }
        if (method === "DOM.describeNode") return { node: params.nodeId === 2 ? { shadowRoots: [{ nodeId: 3 }] } : params.nodeId === 12 ? { shadowRoots: [{ nodeId: 13 }] } : params.nodeId === 20 ? { shadowRoots: [{ nodeId: 21 }] } : params.nodeId === 22 ? { shadowRoots: [{ nodeId: 23 }] } : {} };
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "F1" } } };
        // The worker's own aim reads (trusted-aim.ts): the page's own document holds the focus; the call's selector names a canvas at CANVAS_PT.
        if (method === "Page.createIsolatedWorld") return { executionContextId: 77 };
        if (method === "Runtime.evaluate" && params?.contextId === 77) return { result: { objectId: "aim:document" } };
        if (method === "Runtime.callFunctionOn" && params?.objectId === "aim:document") return { result: { subtype: "null" } };
        if (method === "Runtime.callFunctionOn" && params?.executionContextId === 77) return { result: { value: { ...CANVAS_PT, hit: true } } };
        if (method === "DOM.resolveNode") return { object: { objectId: `o${params.nodeId}` } };
        if (method === "Runtime.callFunctionOn") return { result: { value: BOX[params.objectId] } };
        return {};
    };
    return { seen, cmd };
}
const SEL = "x-host >>> button";
const CANVAS_SEL = "canvas#board";
const CANVAS_PT = { x: 111, y: 222 };
const LINE = "button «Sealed-7d2c»";

/** One run built by `by` ("person" or "page") whose driver calls `call` once and then answers; `reply` is the page's
 *  envelope for that call. */
async function run(by, call, reply, cdp = sealedCdp()) {
    const { seen, cmd } = cdp;
    let turns = 0, last = null, sent = 0, answer = null;
    const bg = loadBackground({
        config: CONFIG, openTabs: [SITE], ...(by === "person" ? { siteGate: true } : {}), onDebuggerCommand: cmd,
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
        runId: runIdOf("pg"), task: "use the form", systemPrompt: "S", model: "m", think: null, maxSteps: 5, autoApprovePython: false, autoApproveReadonly: false, surface: "devtools",
        tools: [{ name: call.name, requiresApproval: call.name !== "describeElement", description: "", parameters: { type: "object", properties: { selector: { type: "string" }, index: { type: "number" }, text: { type: "string" } } }, capabilities: [] }],
    } }, { tab: { id: SITE.id, url: SITE.url } });
    for (let i = 0; i < 3000 && turns < 2; i++) await tick();
    assert.equal(turns, 2, "control: the run took both its turns");
    assert.equal(sent, 1, "control: the call reached the page");
    return { ...seen, debuggerCalls: bg.debuggerCalls.slice(), answer: JSON.stringify(answer ?? null), result: (last ?? []).filter((m) => m.role === "tool").map((m) => String(m.content)).join("\n") };
}
const click = (args = {}) => ({ name: "click", args: { selector: SEL, ...args } });
const type = (args = {}) => ({ name: "type", args: { selector: SEL, text: "hi", ...args } });

for (const [name, call, reply] of [
    ["click", click(), { result: "", cdpShadowClick: { selector: SEL, index: 0 } }],
    ["type", type(), { result: "", cdpType: { selector: SEL, index: 0, text: "hi" } }],
]) test(`a run a page built: ${name} into a sealed root resolves nothing, acts on nothing and carries nothing inside`, T, async () => {
    const r = await run("page", call, reply);
    assert.deepEqual({ asked: r.asked, clicks: r.clicks, keys: r.keys.length, debuggerCalls: r.debuggerCalls.length }, { asked: [], clicks: [], keys: 0, debuggerCalls: 0 });
    assert.ok(!r.result.includes("Sealed-7d2c"), `the result says nothing inside the sealed root: ${r.result}`);
    assert.ok(!r.answer.includes("Sealed-7d2c"), `the page's own answer says nothing inside the sealed root: ${r.answer}`);
    assert.ok(r.answer.includes("done"), "control: this is what the page's own script is handed for its run");
});

test("control: a run a page built still clicks and types through the debugger at the call's own canvas target", T, async () => {
    const c = await run("page", click({ selector: CANVAS_SEL }), { result: "", cdpClick: { x: 7, y: 8 } });
    assert.deepEqual(c.clicks[0], [CANVAS_PT.x, CANVAS_PT.y]);
    const t = await run("page", type({ selector: CANVAS_SEL }), { result: "", cdpType: { x: 7, y: 8, text: "hi" } });
    assert.deepEqual(t.clicks[0], [CANVAS_PT.x, CANVAS_PT.y]);
    assert.ok(t.keys.length > 0);
});

test("a run a page built cannot click or type at an @pt through the debugger, whatever point the reply names", T, async () => {
    for (const [call, reply] of [
        [click({ selector: "@pt:1" }), { result: "", cdpClick: { x: 7, y: 8 } }],
        [type({ selector: "@pt:1" }), { result: "", cdpType: { x: 7, y: 8, text: "hi" } }],
    ]) {
        const r = await run("page", call, reply);
        assert.deepEqual({ clicks: r.clicks, keys: r.keys.length, debuggerCalls: r.debuggerCalls.length }, { clicks: [], keys: 0, debuggerCalls: 0 }, JSON.stringify({ clicks: r.clicks, keys: r.keys.length, debuggerCalls: r.debuggerCalls.length }));
        assert.ok(r.result.includes("This run cannot click or type at a point with the debugger. Use a selector."), `the target is refused: ${r.result}`);
    }
});

// The zero key-call assertions below have two controls: the page-built canvas-target control just above (this route can
// send keys at all) and, for a valid sealed selector, the person's-run control in the next section.
for (const [label, call, reply] of [
    ["a plain-selector click answered with a sealed target", click({ selector: "button" }), { result: "", cdpShadowClick: { selector: SEL, index: 0 } }],
    ["a plain-selector type answered with a sealed target", type({ selector: "button" }), { result: "", cdpType: { selector: SEL, index: 0, text: "hi" } }],
    ["a describeElement answered with a sealed resolve", { name: "describeElement", args: { selector: "button" } }, { result: "", cdpShadowResolve: { selector: SEL } }],
    ["a sealed click with a string index", click(), { result: "", cdpShadowClick: { selector: SEL, index: "0" } }],
    ["a sealed click with a negative index", click(), { result: "", cdpShadowClick: { selector: SEL, index: -1 } }],
    ["a sealed click with a fractional index", click(), { result: "", cdpShadowClick: { selector: SEL, index: 0.5 } }],
    ["a sealed type with a string index", type(), { result: "", cdpType: { selector: SEL, index: "0", text: "hi" } }],
    ["a sealed path with empty hops", click(), { result: "", cdpShadowClick: { selector: "x-host >>> >>> button", index: 0 } }],
    ["a sealed resolve with a non-string selector", { name: "describeElement", args: { selector: "button" } }, { result: "", cdpShadowResolve: { selector: ["x-host >>> button"] } }],
    ["a sealed click with a non-string selector", click(), { result: "", cdpShadowClick: { selector: 12, index: 0 } }],
    ["a sealed type with an empty selector", type(), { result: "", cdpType: { selector: "", index: 0, text: "hi" } }],
    ["a sealed type with a zero selector", type(), { result: "", cdpType: { selector: 0, index: 0, text: "hi" } }],
    ["a sealed type with a null selector", type(), { result: "", cdpType: { selector: null, index: 0, text: "hi" } }],
    ["a sealed type with a boolean selector", type(), { result: "", cdpType: { selector: true, index: 0, text: "hi" } }],
    ["a sealed type with an array selector", type(), { result: "", cdpType: { selector: [SEL], index: 0, text: "hi" } }],
    ["a sealed type with an object selector", type(), { result: "", cdpType: { selector: { selector: SEL }, index: 0, text: "hi" } }],
    ["a sealed type with a null index", type(), { result: "", cdpType: { selector: SEL, index: null, text: "hi" } }],
    ["a sealed type with a boolean index", type(), { result: "", cdpType: { selector: SEL, index: true, text: "hi" } }],
    ["a sealed click with a null index", click(), { result: "", cdpShadowClick: { selector: SEL, index: null } }],
]) test(`a run a page built refuses every sealed reply: ${label}`, T, async () => {
    const r = await run("page", call, reply);
    assert.deepEqual({ asked: r.asked, clicks: r.clicks, keys: r.keys.length, debuggerCalls: r.debuggerCalls.length }, { asked: [], clicks: [], keys: 0, debuggerCalls: 0 }, `${label}: ${JSON.stringify({ asked: r.asked, clicks: r.clicks, keys: r.keys.length, debuggerCalls: r.debuggerCalls.length })}`);
    assert.ok(!r.result.includes("Sealed-7d2c"), `${label}: result says nothing inside the sealed root: ${r.result}`);
    assert.ok(!r.answer.includes("Sealed-7d2c"), `${label}: answer says nothing inside the sealed root: ${r.answer}`);
});

// --- a run the person started: the model's own selector and index, never the page's reply ---

// Positive control for the refusal rows above: the same reply fields (cdpShadowClick, cdpType), with a valid selector, in
// a run the person started act and send keys, one hop and two hops. It does not use cdpShadowResolve.
test("control: a run the person started clicks and types inside a sealed root, by the model's selector and index (one-hop and two-hop)", T, async () => {
    const c = await run("person", click({ index: 1 }), { result: "", cdpShadowClick: { selector: SEL, index: 1 } });
    assert.deepEqual(c.clicks[0], [150, 160]);
    const t = await run("person", type(), { result: "", cdpType: { selector: SEL, index: 0, text: "hi" } });
    assert.deepEqual(t.clicks[0], [50, 60]);
    assert.ok(t.keys.length > 0);
    const NESTED = "outer-host >>> mid-host >>> button";
    const c2 = await run("person", click({ selector: NESTED }), { result: "", cdpShadowClick: { selector: NESTED, index: 0 } });
    assert.deepEqual(c2.asked, ["outer-host", "mid-host", "button"]);
    assert.deepEqual(c2.clicks[0], [350, 360]);
    const t2 = await run("person", type({ selector: NESTED }), { result: "", cdpType: { selector: NESTED, index: 0, text: "hi" } });
    assert.deepEqual(t2.clicks[0], [350, 360]);
    assert.ok(t2.keys.length > 0);
});

for (const [name, call, reply, own] of [
    ["click", click(), { result: "", cdpShadowClick: { selector: "other-host >>> input", index: 0 } }, { cdpShadowClick: { selector: SEL, index: 1 } }],
    ["type", type(), { result: "", cdpType: { selector: "other-host >>> input", index: 0, text: "hi" } }, { cdpType: { selector: SEL, index: 1 } }],
]) {
    test(`a run the person started: ${name} resolves the model's selector, never the one the page's reply names`, T, async () => {
        const r = await run("person", call, reply);
        assert.deepEqual(r.asked, ["x-host", "button"]);
        assert.deepEqual(r.clicks[0], [50, 60]);
    });
    test(`a run the person started: ${name} uses the model's index, never the one the page's reply names`, T, async () => {
        assert.deepEqual((await run("person", call, own)).clicks[0], [50, 60]);
    });
}

test("a run the person started: model index 1 with a reply index 0 clicks the model's second match", T, async () => {
    const r = await run("person", click({ index: 1 }), { result: "", cdpShadowClick: { selector: SEL, index: 0 } });
    assert.deepEqual(r.clicks[0], [150, 160]);
});

for (const [label, selector] of [["an array", ["other-host >>> input"]], ["a number", 12], ["an object", { selector: "other-host >>> input" }], ["a boolean", true]]) {
    test(`a run the person started: a type reply naming ${label} as its selector acts by the model's selector or on nothing`, T, async () => {
        const r = await run("person", type(), { result: "", cdpType: { selector, index: 0, text: "hi" } });
        const actedByModel = r.asked.join(",") === "x-host,button" && r.clicks[0]?.[0] === 50 && r.clicks[0]?.[1] === 60 && r.keys.length > 0;
        const actedOnNothing = r.asked.length === 0 && r.clicks.length === 0 && r.keys.length === 0;
        assert.ok(actedByModel || actedOnNothing, `acts by the model's selector or on nothing: asked=${JSON.stringify(r.asked)} clicks=${JSON.stringify(r.clicks)} keys=${r.keys.length}`);
        assert.ok(!r.asked.includes("other-host") && !r.asked.includes("other-host >>> input"), `never the reply's selector: ${JSON.stringify(r.asked)}`);
        assert.ok(!r.clicks.some(([x]) => x === 250), `never the reply's point: ${JSON.stringify(r.clicks)}`);
    });
}
