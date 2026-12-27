// redteam-block-summary-cap.test.mjs — a Show-work task block's summary request (sidebar debug-reducer.ts
// ensureBlockSummary) cuts the prompt and the result at 400 characters before the worker masks the side call
// (services-ext.ts sideCall → FETCH_LLM extend utility → background.ts → sw-scrub.ts forBackendFromPage, which masks
// whole registered values). Driven through the real asker: ensureBlockSummary → services().sideCall → the worker's
// FETCH_LLM route → fetchLLM, so a caller that masks before truncating satisfies the row as readily as one that masks
// before the cut.
//
// The property: no part of a registered value is in the request the summary model gets, including when the 400 cut
// falls inside the value. Every row keeps a positive control: a value whole inside the 400 characters leaves the mask
// marker, so "sent nothing" and "sent the block unmarked" both fail.
// testslot.box never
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

let ensureBlockSummary;
let store, services, extensionServices;

before(async () => {
    ({ ensureBlockSummary } = await import("../src/sidebar/debug-reducer.ts"));
    store = await import("../src/sidebar/store.ts");
    services = await import("../src/sidebar/services.ts");
    ({ extensionServices } = await import("../src/sidebar/services-ext.ts"));
    services.installServices(extensionServices);
});
beforeEach(() => {
    store.sessionMap.clear();
    store.rev.value++;
    store.sidebarOpen.value = true;
    store.config.value = { ...store.config.value, autoTitles: true, utilityModel: "tiny" };
});

// Generated, lowercase hex only, so the filler (uppercase X) and every mask marker are distinguishable from any part
// of it.
const VALUE = randomBytes(10).toString("hex");
const NAME = "API_TOKEN";
const MARK = "[REDACTED]";
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async (n = 80) => { for (let i = 0; i < n; i++) await tick(); };

const config = { chatUrl: "http://llm.test/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", utilityModel: "tiny" };
const REG = { ml_secret_registry: [{ name: NAME, value: VALUE }] };
const EXT = { url: "chrome-extension://test/sidebar/sidebar.html" };

/** A prompt or result the 400 cut divides inside the value: 392 filler characters, then the value (the cut keeps the
 *  first 399 characters and an ellipsis). */
const splitText = () => `${"X".repeat(392)}${VALUE}Y`;
/** A positive control: the value whole inside the 400 characters. */
const wholeText = () => `${"X".repeat(100)}${VALUE} END`;

/** Whether a text carries any 4-character run of the value (the cut leaves its first 7 characters). */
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
            return jsonResponse({ choices: [{ message: { content: "A summary" } }] });
        },
    });
    await settle();
    sendToWorker = (msg, cb) => {
        assert.equal(msg.type, "FETCH_LLM", "the sidebar's summary call reaches the worker as FETCH_LLM");
        assert.equal(msg.payload?.extend, "utility", "the summary call uses the utility profile");
        bg.send(msg, EXT).then((resp) => cb(resp));
    };
    return { bg, bodies };
}

/** The text the summary model was asked to summarise, from the last request body's user message. */
async function askedSummary(bodies) {
    for (let i = 0; i < 400 && !bodies.length; i++) await tick();
    assert.ok(bodies.length, "positive control: the summary model was asked");
    const user = bodies.at(-1).messages.find((m) => m.role === "user" && String(m.content).startsWith("Request:\n"));
    assert.ok(user, `positive control: a user message with the summary request was sent, got ${JSON.stringify(bodies.at(-1).messages).slice(0, 400)}`);
    return String(user.content);
}

// --- the prompt cut at 400 ---

// guards: a registered value the 400 cut divides in a task block's prompt leaves no part of it in the summary request.
test("a block summary whose prompt is cut inside a registered value carries no part of the value", T, async () => {
    const { bodies } = await world();
    ensureBlockSummary("blk0100", 0, splitText(), "done");
    const asked = await askedSummary(bodies);
    assert.ok(asked.includes(`Request:\n${"X".repeat(392)}`) && asked.includes("…"), `positive control: the prompt was cut at 400, got ${JSON.stringify(asked.slice(0, 460))}`);
    assert.equal(carriesPart(asked), false, `a part of the registered value is in the summary request: ${JSON.stringify(asked.slice(400, 460))}`);
});

// pin: a task block whose prompt holds a registered value whole inside the 400 characters carries the marker.
test("control: a block summary whose prompt holds a registered value whole carries the marker", T, async () => {
    const { bodies } = await world();
    ensureBlockSummary("blk0101", 0, wholeText(), "done");
    const asked = await askedSummary(bodies);
    assert.equal(carriesPart(asked), false, `the value is in the summary request: ${JSON.stringify(asked.slice(0, 300))}`);
    assert.ok(asked.includes(MARK), `the value is replaced by its marker: ${JSON.stringify(asked.slice(0, 300))}`);
});

// --- the result cut at 400 ---

// guards: a registered value the 400 cut divides in a task block's result leaves no part of it in the summary request.
test("a block summary whose result is cut inside a registered value carries no part of the value", T, async () => {
    const { bodies } = await world();
    ensureBlockSummary("blk0102", 0, "short prompt", splitText());
    const asked = await askedSummary(bodies);
    assert.ok(asked.includes(`Result:\n${"X".repeat(392)}`) && asked.includes("…"), `positive control: the result was cut at 400, got ${JSON.stringify(asked.slice(-160))}`);
    assert.equal(carriesPart(asked), false, `a part of the registered value is in the summary request: ${JSON.stringify(asked.slice(-160))}`);
});

// pin: a task block whose result holds a registered value whole inside the 400 characters carries the marker.
test("control: a block summary whose result holds a registered value whole carries the marker", T, async () => {
    const { bodies } = await world();
    ensureBlockSummary("blk0103", 0, "short prompt", wholeText());
    const asked = await askedSummary(bodies);
    assert.equal(carriesPart(asked), false, `the value is in the summary request: ${JSON.stringify(asked.slice(-300))}`);
    assert.ok(asked.includes(MARK), `the value is replaced by its marker: ${JSON.stringify(asked.slice(-300))}`);
});
