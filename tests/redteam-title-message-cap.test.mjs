// redteam-title-message-cap.test.mjs — the title prompt (session-title.ts titleMessages), cut at 499 characters
// before the request is masked (sw-sessions.ts utilityCall, sw-scrub.ts forModelMessages). Driven through the real
// callers: the sidebar's maybeGenerateTitles → genTitle → services-ext sideCall → SESSION_TITLE → the worker's
// handleSessionTitle → titleSession → utilityCall → fetchLLM, so a caller that masks before building the prompt
// satisfies the row as readily as one that masks before the cut.
//
// The property: no part of a registered value is in the request the title model gets, including when the 499 cut
// falls inside the value. Every row keeps a positive control: a value whole inside the prompt leaves the marker,
// so "sent nothing" and "sent the prompt unmarked" both fail.
import { test, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event });

let sendToWorker = null;
globalThis.chrome = {
    runtime: { lastError: null, sendMessage: (msg, cb) => sendToWorker(msg, cb) },
    storage: { local: { get: () => {}, set: () => {} }, sync: { get: () => {}, set: () => {} } },
};

let maybeGenerateTitles, onDebug, titleTried;
let store, services, extensionServices;

before(async () => {
    ({ maybeGenerateTitles, onDebug, titleTried } = await import("../src/sidebar/debug-reducer.ts"));
    store = await import("../src/sidebar/store.ts");
    services = await import("../src/sidebar/services.ts");
    ({ extensionServices } = await import("../src/sidebar/services-ext.ts"));
    services.installServices(extensionServices);
});
beforeEach(() => {
    store.sessionMap.clear();
    titleTried.clear();
    store.rev.value++;
    store.sidebarOpen.value = true;
    store.config.value = { ...store.config.value, autoTitles: true, utilityModel: "tiny" };
});

// Generated, lowercase hex only, so the filler (uppercase X) and every marker are distinguishable from any part of it.
const VALUE = randomBytes(10).toString("hex");
const NAME = "API_TOKEN";
const MARK = `[REDACTED:${NAME}]`;
const HEAD = "Summarise this request as a short title:\n\n";
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 80) => { for (let i = 0; i < n; i++) await tick(); };

const config = { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", utilityModel: "tiny" };
const REG = { ml_secret_registry: [{ name: NAME, value: VALUE }] };
const EXT = { url: "chrome-extension://test/sidebar/sidebar.html" };

/** A prompt the 499 cut divides inside the value: 495 filler characters, then the value. */
const splitPrompt = () => `${"X".repeat(495)}${VALUE}Y`;
/** A positive control: the value whole inside the prompt. */
const wholePrompt = () => `${"X".repeat(100)}${VALUE} END`;

/** Whether a text carries any 4-character run of the value (the cut leaves its first 4 characters). */
const carriesPart = (text) => {
    for (let i = 0; i + 4 <= VALUE.length; i++) if (String(text).includes(VALUE.slice(i, i + 4))) return true;
    return false;
};

/** A worker with a utility model and one registered secret; every request body the backend got, parsed. */
async function world() {
    const bodies = [];
    const bg = loadBackground({
        config,
        local: REG,
        onFetch: (call) => {
            if (call.body) bodies.push(call.body);
            return jsonResponse({ choices: [{ message: { content: "A title" } }] });
        },
    });
    await settle();
    sendToWorker = (msg, cb) => {
        assert.equal(msg.type, "SESSION_TITLE", "the sidebar's title call reaches the worker as SESSION_TITLE");
        bg.send(msg, EXT).then((resp) => cb(resp));
    };
    return { bg, bodies };
}

/** The text the title model was asked to summarise, from the last request body (the user message after the heading). */
async function askedTitlePrompt(bodies) {
    for (let i = 0; i < 400 && !bodies.length; i++) await tick();
    assert.ok(bodies.length, "positive control: the title model was asked");
    const user = bodies.at(-1).messages.find((m) => m.role === "user" && String(m.content).startsWith(HEAD));
    assert.ok(user, `positive control: a user message with the title heading was sent, got ${JSON.stringify(bodies.at(-1).messages).slice(0, 400)}`);
    return user.content.slice(HEAD.length);
}

const agentStart = (hash, task) => ({ kind: "agent", id: `${hash}-0`, ts: 1, save: false, session: { hash, turn: 0 }, task, model: "m", maxSteps: 5, config: null });
const chatTurn = (hash, content) => ({ kind: "chat", id: `${hash}-1`, ts: 5000, save: true, session: { hash, turn: 1 }, streaming: false, config: { system: null, model: "m", think: null, schema: false, toolIds: null, maxTokens: null, save: true }, request: { model: "m", extend: null, messages: [{ role: "user", content }], images: null, toolIds: null, schema: false, think: null, maxTokens: null } });
const chatResult = (hash) => ({ kind: "chat-result", id: `${hash}-1`, ts: 5001, save: true, session: { hash, turn: 1 }, content: "an answer", sources: null, structured: false, model: "m", extend: null, reasoning: null, usage: null });

// --- the title prompt, cut at 499: an agent run's task ---

// guards: a registered value the 499 cut divides leaves no part of it in the title request an agent run's task is summarised by.
test("a title prompt whose agent task is cut inside a registered value carries no part of the value", T, async () => {
    const { bodies } = await world();
    onDebug(agentStart("abcd0100", splitPrompt()));
    maybeGenerateTitles();
    const asked = await askedTitlePrompt(bodies);
    assert.ok(asked.startsWith("X".repeat(495)), `positive control: the prompt was cut at 499, got ${JSON.stringify(asked.slice(480))}`);
    assert.equal(carriesPart(asked), false, `a part of the registered value is in the title request: ${JSON.stringify(asked.slice(480))}`);
});

// pin: an agent task whose registered value is whole inside the prompt carries the marker.
test("control: a title prompt whose agent task holds a registered value whole inside the prompt carries the marker", T, async () => {
    const { bodies } = await world();
    onDebug(agentStart("abcd0101", wholePrompt()));
    maybeGenerateTitles();
    const asked = await askedTitlePrompt(bodies);
    assert.equal(carriesPart(asked), false, `the value is in the title request: ${JSON.stringify(asked)}`);
    assert.ok(asked.includes(MARK), `the value is replaced by its marker: ${JSON.stringify(asked)}`);
});

// --- the title prompt, cut at 499: a chat's first completed turn ---

// guards: a registered value the 499 cut divides leaves no part of it in the title request a chat's first turn is summarised by.
test("a title prompt whose chat first turn is cut inside a registered value carries no part of the value", T, async () => {
    const { bodies } = await world();
    onDebug(chatTurn("abcd0102", splitPrompt()));
    onDebug(chatResult("abcd0102"));
    maybeGenerateTitles();
    const asked = await askedTitlePrompt(bodies);
    assert.ok(asked.startsWith("X".repeat(495)), `positive control: the prompt was cut at 499, got ${JSON.stringify(asked.slice(480))}`);
    assert.equal(carriesPart(asked), false, `a part of the registered value is in the title request: ${JSON.stringify(asked.slice(480))}`);
});

// pin: a chat first turn whose registered value is whole inside the prompt carries the marker.
test("control: a title prompt whose chat first turn holds a registered value whole inside the prompt carries the marker", T, async () => {
    const { bodies } = await world();
    onDebug(chatTurn("abcd0103", wholePrompt()));
    onDebug(chatResult("abcd0103"));
    maybeGenerateTitles();
    const asked = await askedTitlePrompt(bodies);
    assert.equal(carriesPart(asked), false, `the value is in the title request: ${JSON.stringify(asked)}`);
    assert.ok(asked.includes(MARK), `the value is replaced by its marker: ${JSON.stringify(asked)}`);
});
