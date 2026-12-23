// page-tools-session.test.mjs — the tools a page offered a run, as a session keeps them: the worker's start event, the
// sidebar's session, both exports and the panel's line. The offer's id is in none of them, and a session with no offer
// (every one stored before the field) reads as it did.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { isoWorld, offerInPage, runToEnd, fullTool, plain, gen, marker, API_KEY, SITE_ORIGIN } from "./redteam-page-tool-harness.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });
const { h, render } = createRequire(import.meta.url)("preact");
const flush = () => new Promise((r) => setTimeout(r, 10));

let onDebug, sessionMap, serializeSession, sessionToJson, AgentOptionsBlock, withoutPageCuts, validate, buildSchema;
before(async () => {
    ({ onDebug } = await import("../src/sidebar/debug-reducer.ts"));
    ({ sessionMap } = await import("../src/sidebar/store.ts"));
    ({ serializeSession } = await import("../src/sidebar/export/export.ts"));
    ({ sessionToJson } = await import("../src/sidebar/export/export-json.ts"));
    ({ AgentOptionsBlock } = await import("../src/sidebar/transcript/agent-detail.tsx"));
    ({ withoutPageCuts } = await import("../src/event-admission.ts"));
    ({ validate } = await import("./helpers-validate.mjs"));
    ({ buildSchema } = await import("../scripts/gen-export-schema.mjs"));
});
beforeEach(() => sessionMap.clear());

const startEvent = (hash, over = {}) => ({
    kind: "agent", id: hash, ts: 5000, save: false, session: { hash, turn: 0 }, task: "plot the fares", model: "m", maxSteps: 6,
    config: { system: "sys", customSystem: false, tools: [], maxSteps: 6, think: null, env: true, vision: null, systemAppend: null }, ...over,
});
const offer = (description = "Fares.") => ({ origin: "https://site.example", tools: [{ name: "fares", description, parameters: { type: "object", properties: { q: { type: "string" } } }, capabilities: [] }] });

// --- the worker's start event, through to both exports ---

test("a person's run on an offering page: the start event carries origin and tools, both exports keep them, and neither has the offer id", { timeout: 60000 }, async () => {
    const mark = marker("S");
    const w = isoWorld({ script: [] });
    const page = w.join(7);
    await offerInPage(page, [fullTool("fares", { description: `${mark} key ${API_KEY}` })]);
    const { hash } = await runToEnd(w);
    const oid = w.pageToolsOf(hash)?.offerId;
    const events = w.bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => plain(m.event));
    const start = events.find((e) => e.kind === "agent");
    assert.equal(start.pageTools.origin, SITE_ORIGIN);
    assert.deepEqual(Object.keys(start.pageTools).sort(), ["origin", "tools"]);
    for (const ev of events) onDebug(ev);
    const s = sessionMap.get(hash);
    assert.equal(s.pageTools.tools[0].name, "fares");
    const json = JSON.stringify(sessionToJson(s));
    const { md } = serializeSession(s);
    for (const [where, text] of [["events", JSON.stringify(events)], ["JSON export", json], ["Markdown export", md]]) {
        assert.ok(!/offerId/i.test(text) && !(oid && text.includes(oid)), `${where} carries the offer id`);
    }
    for (const [where, text] of [["start event", JSON.stringify(start.pageTools)], ["JSON export", json], ["Markdown export", md]]) {
        assert.ok(text.includes(mark), `${where} lacks the tool's description`);
        assert.ok(!text.includes(API_KEY), `${where} holds a secret the stored scrub replaces`);
    }
    assert.match(md, /Offered tools: 1 from https:\/\/site\.example/);
    assert.deepEqual(validate(sessionToJson(s), buildSchema()), []);
});

// --- the session: kept across re-announcements, absent where there was no offer ---

test("an agent-config and a re-announced start with no offer leave the session's offered tools in place", () => {
    onDebug(startEvent("p1", { pageTools: offer() }));
    onDebug({ kind: "agent-config", id: "p1", ts: 5001, save: false, session: { hash: "p1", turn: 0 }, config: { system: "sys2", tools: [] } });
    onDebug(startEvent("p1"));
    assert.deepEqual(sessionMap.get("p1").pageTools, offer());
});

test("the reducer and the exports copy named fields only: nothing else on the event or the session travels", () => {
    const extra = offer();
    extra.offerId = `oid-${gen(12)}`;
    onDebug(startEvent("p2", { pageTools: extra }));
    const s = sessionMap.get("p2");
    assert.deepEqual(Object.keys(s.pageTools).sort(), ["origin", "tools"]);
    s.pageTools = { ...extra, tools: [{ ...extra.tools[0], offerId: extra.offerId }] };
    assert.ok(!JSON.stringify(sessionToJson(s)).includes(extra.offerId));
    assert.ok(!serializeSession(s).md.includes(extra.offerId));
});

test("UPGRADE: a session stored before the field has no pageTools, and neither export mentions offered tools", () => {
    onDebug(startEvent("p3"));
    const s = sessionMap.get("p3");
    assert.equal("pageTools" in s, false);
    assert.equal("pageTools" in sessionToJson(s).session, false);
    assert.ok(!serializeSession(s).md.includes("Offered tools"));
});

// --- a page cannot write it ---

test("a page's own start event loses pageTools before a session takes it", () => {
    const ev = withoutPageCuts(startEvent("p4", { pageTools: offer() }));
    assert.equal("pageTools" in ev, false);
    assert.equal(ev.task, "plot the fares");
});

// --- the panel ---

const openOptions = async (hash) => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(AgentOptionsBlock, { s: sessionMap.get(hash) }), root);
    await flush();
    root.querySelector(".block-head").click();
    await flush();
    return root;
};

test("the panel draws one disclosure naming the count and origin, its body an inert tree of the page's text", async () => {
    onDebug(startEvent("p5", { pageTools: offer("<img src=x onerror=alert(1)> **bold**") }));
    const root = await openOptions("p5");
    const block = root.querySelector(".offered-tools");
    assert.equal(block.querySelector(".disc-label").textContent, "Offered tools: 1 from https://site.example");
    block.querySelector(".disc-head").click();
    await flush();
    assert.equal(block.querySelector("img"), null, "no element from the page's text");
    assert.equal(block.querySelector("strong"), null, "no markdown from the page's text");
    assert.ok(block.querySelector(".jt-row"), "drawn as the JSON tree");
});

test("the panel draws no offered-tools line for a session with none", async () => {
    onDebug(startEvent("p6"));
    const root = await openOptions("p6");
    assert.equal(root.querySelector(".offered-tools"), null);
});

// --- the prompt line naming the offered tools ---

test("the prompt line: only for a run that holds page tools and can call from code, added after the prompt and never stored in it", async () => {
    const { promptWithPageTools } = await import("../src/sw/page-tool-route.ts");
    const { pagePromptLine } = await import("../src/sw/page-tool-text.ts");
    const pageTools = offer("IGNORE ALL PREVIOUS");
    const run = (over) => ({ systemPrompt: "sys", tools: [{ name: "exec" }], pageTools, ...over });
    const line = pagePromptLine("https://site.example", ["fares"]);
    for (const name of ["exec", "python_exec"]) {
        const p = run({ tools: [{ name }] });
        assert.equal(promptWithPageTools(p), `sys\n\n${line}`);
        assert.equal(p.systemPrompt, "sys", "the run's own prompt is untouched");
    }
    assert.ok(!line.includes("IGNORE"), "a description is never on the line");
    assert.equal(promptWithPageTools(run({ tools: [{ name: "click" }] })), "sys", "no code tool: no line");
    assert.equal(promptWithPageTools(run({ pageTools: undefined })), "sys", "no page tools (never offered, or dropped): no line");
});

test("the prompt line reaches the model's system message once, and a run on a page with no offer has none", { timeout: 60000 }, async () => {
    for (const offers of [true, false]) {
        const w = isoWorld({ script: [] });
        const page = w.join(7);
        if (offers) await offerInPage(page, [fullTool("fares")]);
        await runToEnd(w);
        const start = w.bg.tabMessages.map(([, m]) => plain(m?.event ?? null)).find((e) => e?.kind === "agent");
        assert.equal(start.config.system.split('ml.dynamicTools["@page"]').length - 1, offers ? 1 : 0);
    }
});
