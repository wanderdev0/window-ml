// redteam-reader-shown-name.test.mjs — what a model that reads an image is sent of a run's words, and the name a
// person's attached file is shown under in the `look` sentence the loop writes (#2798). A call a run makes to a
// separate model that reads an image has its text masked the same way as a utility call, its images go unchanged,
// and it is not sent when the registry or the config cannot be read. The file sentence falls back to the id alone
// while the secrets are being read, have just changed, or cannot be read, and never shows a stored name unmasked.
//
// Two harnesses: the built worker in node:vm (tests/helpers.js `loadBackground`) driving the worker's own vision and
// chat entry points, and the real runAgentLoop over the worker's session store with a mocked `chrome` (as
// tests/shown-file-name.test.mjs does for the shelf). The page geometry for `locate` is the real page-geometry.ts
// over a jsdom page (as tests/review-locate.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { pageGeometry, answerGeometry } from "../src/dom/page-geometry.ts";
import { oneShotRequest } from "../src/ml/ml-chat.ts";
import { PY_VERIFY_QUESTION } from "../src/python/python-tool.ts";
import { fileId } from "../src/pointers/file-pointer.ts";

const require = createRequire(import.meta.url);
const { loadBackground, jsonResponse } = require("./helpers");

const T = { timeout: 30000 };
const CHAT = "http://host/api/chat/completions";
const VALUE = "hunter2-db-secret";
const SECRET = { name: "DB_PASSWORD", value: VALUE };
const PAGE_PNG = "data:image/png;base64,UkVBTFNFQ1JFVA==";
const plain = (x) => JSON.parse(JSON.stringify(x ?? null));
const config = { chatUrl: CHAT, apiKey: "sk-test", model: "text-driver", apiFormat: "openai", ocrModel: "", cdp: false };
const LISTED = ["text-driver", "reader-vl", "ground-vl"];

/** A PNG's signature + IHDR for a `w`×`h` image: the worker reads a capture's size from its header. */
function png(w, h) {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
    b.write("IHDR", 12, "ascii");
    b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return `data:image/png;base64,${b.toString("base64")}`;
}

/** The text prompt of a model request body (its last message's text parts). */
const promptIn = (body) => {
    const m = body.messages.at(-1);
    return typeof m.content === "string" ? m.content : (m.content || []).filter((p) => p.type === "text").map((p) => p.text).join("\n");
};
/** Every image URL on an OpenAI-shaped request body. */
function imageUrls(body) {
    const urls = [];
    for (const m of body.messages) {
        if (Array.isArray(m.content)) for (const p of m.content) if (p?.type === "image_url") urls.push(p.image_url?.url);
    }
    return urls;
}
/** No request body holds `value` anywhere (text, tool arguments, reasoning, or an image field). */
function assertNoValue(bodies, value = VALUE) {
    for (const b of bodies) assert.ok(!JSON.stringify(b).includes(value), `a request carried the value: ${JSON.stringify(b).slice(0, 800)}`);
}

// --- the built worker over a tab, recording every model request body ---

const SAVE = { left: 300, top: 200, width: 120, height: 40 };
const DEL = { left: 500, top: 200, width: 120, height: 40 };
const rect = (r) => ({ ...r, right: r.left + r.width, bottom: r.top + r.height });
const sq = (v) => Math.round(v * 1000 / 1024);
const gbox = (l, t, r, b) => `${sq(l)},${sq(t)},${sq(r)},${sq(b)}`;
/** A model that answers each of locate's prompts by its kind: a grounding box, a grid cell, a badge, a description. */
const answers = ({ box = gbox(305, 205, 415, 235), cell = "2", badge = "1", describe = "A blue Save button." } = {}) => (prompt) =>
    prompt.startsWith("Locate") ? box : prompt.startsWith("This image is divided") ? cell : prompt.startsWith("The screenshot has numbered badges") ? badge : describe;

/** A Raster with no pixels (a vm worker has no OffscreenCanvas, and jsdom no canvas). */
function blankRaster() {
    let n = 0;
    const ctx = new Proxy({}, {
        get(t, p) {
            if (p in t) return t[p];
            if (p === "getImageData") return (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h });
            if (p === "measureText") return (s) => ({ width: String(s).length * 7, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
            if (typeof p === "symbol") return undefined;
            return () => {};
        },
        set(t, p, v) { t[p] = v; return true; },
    });
    return {
        decode: async () => ({ source: {}, width: 1024, height: 768, close() {} }),
        canvas: (w, h) => ({ width: w, height: h, getContext: () => ctx }),
        encode: async () => `data:image/png;base64,RASTER${++n}`,
    };
}

/** Put a page with a Save and a Delete button on the globals the page geometry reads, for `fn`. */
async function onPage(fn) {
    const dom = new JSDOM(`<!doctype html><html><body><button id="save">Save</button><button id="del">Delete</button><div id="bar"></div></body></html>`, { pretendToBeVisual: true });
    const win = dom.window, doc = win.document;
    const placed = [];
    for (const [sel, r] of [["#save", SAVE], ["#del", DEL], ["#bar", { left: 280, top: 180, width: 400, height: 80 }]]) {
        const el = doc.querySelector(sel);
        el.getBoundingClientRect = () => ({ ...rect(r), x: r.left, y: r.top, toJSON() {} });
        el.getClientRects = () => [el.getBoundingClientRect()];
        placed.push(el);
    }
    doc.elementFromPoint = (x, y) => placed.slice(0, 2).find((el) => { const r = el.getBoundingClientRect(); return x >= r.left && x < r.right && y >= r.top && y < r.bottom; }) || doc.body;
    doc.elementsFromPoint = (x, y) => [doc.elementFromPoint(x, y)];
    Object.defineProperty(doc.documentElement, "scrollHeight", { value: 2000, configurable: true });
    win.scrollTo = () => {};
    const globals = { window: win, document: doc, getComputedStyle: win.getComputedStyle.bind(win), Element: win.Element, HTMLElement: win.HTMLElement, Node: win.Node, ShadowRoot: win.ShadowRoot, NodeFilter: win.NodeFilter, HTMLIFrameElement: win.HTMLIFrameElement, HTMLImageElement: win.HTMLImageElement, CSS: win.CSS, location: win.location };
    const before = Object.fromEntries(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    try { return await fn(); }
    finally {
        for (const [k, d] of Object.entries(before)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
        win.close();
    }
}

/**
 * The built worker with the run `run-1`'s tab 3 showing (document `doc-3`), the page answering geometry with its real
 * page geometry, and every model request recorded in `bodies`. `reply` is the model's answer text or a function of the
 * last message's prompt.
 */
function visionWorld({ local = {}, cfg = {}, reply = "described" } = {}) {
    const geo = pageGeometry();
    const bodies = [];
    const full = { ...config, ...cfg };
    const bg = loadBackground({
        config: full,
        local,
        openTabs: [{ id: 3, windowId: 1, active: true, url: "https://site.example/" }],
        onCaptureTab: async () => png(1024, 768),
        onFetch: (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: LISTED.map((id) => ({ id })) });
            const body = call.body ? plain(call.body) : null;
            if (body?.messages) bodies.push(body);
            const text = typeof reply === "function" ? reply(body?.messages ? promptIn(body) : "") : reply;
            return jsonResponse(full.apiFormat === "ollama"
                ? { model: body?.model, message: { content: text }, done: true }
                : { model: body?.model, choices: [{ message: { content: text } }], usage: { prompt_tokens: 12, completion_tokens: 3 } });
        },
        onTabMessage: async (_tabId, msg) => {
            if (msg.type === "SHOT_RECTS") return { vw: 1024, vh: 768, rects: [] };
            if (msg.type !== "RUN_TOOL_IN_PAGE" || !msg.payload?.geometry) return undefined;
            const q = JSON.parse(JSON.stringify(msg.payload.geometry));
            const a = await answerGeometry(geo, q);
            return JSON.parse(JSON.stringify(a ? { result: "", geometry: a } : { result: "Error: unknown op" }));
        },
    });
    const wv = bg.context.__mlWorkerVisionForTest;
    wv.seedRun("run-1", 3);
    return { bg, wv, bodies };
}

// --- a delegated look and the vision chat: the reader's words are masked, its image goes unchanged ---

test("a delegated look at drawn pages sends the reader the marker in place of a registered value, in every part of the prompt, and its images unchanged", T, async () => {
    const { wv, bodies } = visionWorld({ local: { ml_secret_registry: [SECRET] } });
    const fid = fileId("feed0001", 1);
    const env = await wv.workerLook("run-1", 3, "doc-3", {
        question: `what does the label ${VALUE} say?`,
        _images: [{ image: PAGE_PNG, label: `@file:${fid} page 1` }],
        _imageLabel: `page 1 of @file:${fid} "${VALUE}.pdf", attached by the person`,
    }, { driverSees: false, visionModel: "reader-vl" }, () => "https://site.example/");
    assert.equal(bodies.length, 1, JSON.stringify(env));
    assert.equal(bodies[0].model, "reader-vl", "the separate reading model");
    const text = promptIn(bodies[0]);
    assert.ok(text.includes(`what does the label [REDACTED:DB_PASSWORD] say?`), text);
    assert.ok(text.includes(`"[REDACTED:DB_PASSWORD].pdf"`), text);
    assert.deepEqual(imageUrls(bodies[0]), [PAGE_PNG]);
    assertNoValue(bodies);

    assert.equal(await wv.workerVisionChat("run-1", `is ${VALUE} visible?`, { images: [PAGE_PNG], model: "reader-vl", maxTokens: 64, numCtx: null }), "described");
    assert.equal(bodies.length, 2);
    assert.ok(promptIn(bodies[1]).includes(`is [REDACTED:DB_PASSWORD] visible?`), promptIn(bodies[1]));
    assert.deepEqual(imageUrls(bodies[1]), [PAGE_PNG]);
    assertNoValue(bodies);
});

test("a look at an earlier image pointer sends the reader the masked question and its image unchanged", T, async () => {
    const { wv, bodies } = visionWorld({ local: { ml_secret_registry: [SECRET] } });
    const env = await wv.workerLook("run-1", 3, "doc-3", {
        question: `is the field labelled ${VALUE} underlined?`,
        _image: PAGE_PNG,
        _imageLabel: "python_exec step 1",
        _imageDrawn: true,
    }, { driverSees: false, visionModel: "reader-vl" }, () => "https://site.example/");
    assert.equal(bodies.length, 1, JSON.stringify(env));
    assert.equal(bodies[0].model, "reader-vl", "the separate reading model");
    const text = promptIn(bodies[0]);
    assert.ok(text.startsWith(`is the field labelled [REDACTED:DB_PASSWORD] underlined?\n\n`), text);
    assert.ok(text.includes("drawn by code earlier in this run (python_exec step 1)"), text);
    assert.deepEqual(imageUrls(bodies[0]), [PAGE_PNG]);
    assertNoValue(bodies);
});

test("a python image verify question sends a registered phrase of its own text and a run's registered value masked, and its image unchanged", T, async () => {
    const FLAW = { name: "CHART_FLAW", value: "empty or blank axes" };
    assert.ok(PY_VERIFY_QUESTION.includes(FLAW.value), "the fixture is a phrase of the verify question");
    const { wv, bodies } = visionWorld({ local: { ml_secret_registry: [FLAW, SECRET] } });
    assert.equal(await wv.runChat("run-1", oneShotRequest(PY_VERIFY_QUESTION, { images: [PAGE_PNG], model: "reader-vl", maxTokens: 64, numCtx: null })), "described");
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].model, "reader-vl", "the separate reading model");
    const text = promptIn(bodies[0]);
    assert.ok(text.includes("[REDACTED:CHART_FLAW]"), text);
    assert.ok(!text.includes(FLAW.value), "the fixed question's registered phrase reached the reader");
    assertNoValue(bodies);
    assert.deepEqual(imageUrls(bodies[0]), [PAGE_PNG]);
});

test("a locate description carrying a registered value reaches no grounding or reading model intact, and its images go unchanged", T, async () => {
    await onPage(async () => {
        const desc = `a blue button labelled ${VALUE}`;
        const masked = "a blue button labelled [REDACTED:DB_PASSWORD]";

        // grounding, then the reader's description of the crop (verify: true)
        const w1 = visionWorld({ local: { ml_secret_registry: [SECRET] }, reply: answers() });
        const env1 = await w1.wv.workerLocate("run-1", 3, "doc-3", { description: desc, strategy: "grounding", verify: true }, L_GROUND, () => "https://site.example/", { raster: blankRaster() });
        const ground = w1.bodies.find((b) => promptIn(b).startsWith("Locate"));
        const describe = w1.bodies.find((b) => promptIn(b).startsWith("Describe concisely"));
        assert.ok(ground && describe, `bodies: ${w1.bodies.map(promptIn).join(" | ")} / ${JSON.stringify(env1).slice(0, 300)}`);
        assert.ok(promptIn(ground).includes(`Locate "${masked}"`), promptIn(ground));
        assert.ok(promptIn(describe).includes(`"${masked}"`), promptIn(describe));
        for (const b of w1.bodies) assert.ok(imageUrls(b).length > 0 && imageUrls(b).every((u) => u.startsWith("data:image/")), "the call's image rides");
        assertNoValue(w1.bodies);

        // set of marks: the badge question
        const w2 = visionWorld({ local: { ml_secret_registry: [SECRET] }, reply: answers() });
        await w2.wv.workerLocate("run-1", 3, "doc-3", { description: desc, strategy: "marks" }, L_READER, () => "https://site.example/", { raster: blankRaster() });
        const badge = w2.bodies.find((b) => promptIn(b).startsWith("The screenshot has numbered badges"));
        assert.ok(badge, `bodies: ${w2.bodies.map(promptIn).join(" | ")}`);
        assert.ok(promptIn(badge).includes(`"${masked}"`), promptIn(badge));
        assertNoValue(w2.bodies);

        // grid: the cell question
        const w3 = visionWorld({ local: { ml_secret_registry: [SECRET] }, reply: answers() });
        await w3.wv.workerLocate("run-1", 3, "doc-3", { description: desc, strategy: "grid", gridSize: 2 }, L_READER, () => "https://site.example/", { raster: blankRaster() });
        const grid = w3.bodies.find((b) => promptIn(b).startsWith("This image is divided"));
        assert.ok(grid, `bodies: ${w3.bodies.map(promptIn).join(" | ")}`);
        assert.ok(promptIn(grid).includes(masked), promptIn(grid));
        assertNoValue(w3.bodies);
    });
});

const L_READER = { driverSees: false, visionModel: "reader-vl", groundingModel: null, groundingRange: 1000 };
const L_GROUND = { driverSees: false, visionModel: "reader-vl", groundingModel: "ground-vl", groundingRange: 1000 };

// --- every text part of an image request to a reading model, whichever field carries the value ---

test("on an image request to a reading model every message's text is masked — system, user, tool result, tool-call arguments and reasoning — and the images go unchanged", T, async () => {
    const pair = JSON.stringify([CHAT, "reader-vl"]);
    const { wv, bodies } = visionWorld({ local: { ml_secret_registry: [SECRET], ml_wants_reasoning: [pair] } });
    const messages = [
        { role: "system", content: `You are helping with ${VALUE}.` },
        { role: "user", content: `question about ${VALUE}` },
        {
            role: "assistant", content: `checking ${VALUE}`, reasoning: `I think ${VALUE} is the password.`,
            tool_calls: [
                { id: "c1", name: "look", arguments: { question: `is ${VALUE} shown?` } },
                { id: "c2", name: "look", arguments: `{"question":"where is ${VALUE}?"}` },
            ],
        },
        { role: "tool", tool_call_id: "c1", content: `result mentions ${VALUE}` },
        { role: "tool", tool_call_id: "c2", content: `another ${VALUE}` },
        { role: "user", content: `now check ${VALUE}`, images: [PAGE_PNG] },
    ];
    const snapshot = plain(messages);
    assert.equal(await wv.runChat("run-1", { messages, model: "reader-vl", think: false }), "described");
    assert.equal(bodies.length, 1);
    const b = bodies[0];
    assert.equal(b.model, "reader-vl", "the separate reading model");
    assertNoValue(bodies);
    const wire = b.messages;
    assert.equal(wire.length, 6, "the answered calls are kept");
    assert.equal(wire[0].content, "You are helping with [REDACTED:DB_PASSWORD].");
    assert.equal(wire[1].content, "question about [REDACTED:DB_PASSWORD]");
    assert.equal(wire[2].content, "checking [REDACTED:DB_PASSWORD]");
    assert.equal(wire[2].reasoning_content, "I think [REDACTED:DB_PASSWORD] is the password.");
    assert.equal(wire[2].tool_calls[0].function.arguments, JSON.stringify({ question: "is [REDACTED:DB_PASSWORD] shown?" }));
    assert.equal(wire[2].tool_calls[1].function.arguments, '{"question":"where is [REDACTED:DB_PASSWORD]?"}');
    assert.equal(wire[3].content, "result mentions [REDACTED:DB_PASSWORD]");
    assert.equal(wire[4].content, "another [REDACTED:DB_PASSWORD]");
    assert.equal(wire[5].content[0].type, "text");
    assert.equal(wire[5].content[0].text, "now check [REDACTED:DB_PASSWORD]");
    assert.deepEqual(imageUrls(b), [PAGE_PNG]);
    assert.deepEqual(plain(messages), snapshot, "the asker's messages are left alone");

    // The ollama-format wire splits the data URL to bare base64: the image stays the same bytes there too.
    const o = visionWorld({ local: { ml_secret_registry: [SECRET] }, cfg: { apiFormat: "ollama" } });
    await o.wv.runChat("run-1", { messages: [{ role: "user", content: `see ${VALUE}`, images: [PAGE_PNG] }], model: "reader-vl", think: false });
    assert.equal(o.bodies.length, 1);
    assert.equal(o.bodies[0].messages.at(-1).content, "see [REDACTED:DB_PASSWORD]");
    assert.deepEqual(o.bodies[0].messages.at(-1).images, ["UkVBTFNFQ1JFVA=="]);
    assertNoValue(o.bodies);
});

// --- a value registered after the run started ---

test("a value registered after an image call warmed the cache is masked on the next image call, including in a message written before it was registered", T, async () => {
    const { bg, wv, bodies } = visionWorld({ local: { ml_secret_registry: [] } });
    assert.equal(await wv.workerVisionChat("run-1", "warm prompt", { images: [PAGE_PNG], model: "reader-vl", maxTokens: 64, numCtx: null }), "described");
    assert.equal(promptIn(bodies[0]), "warm prompt", "nothing is registered yet");
    const messages = [
        { role: "user", content: `earlier: ${VALUE}` },
        { role: "user", content: `now: ${VALUE}`, images: [PAGE_PNG] },
    ];
    const snapshot = plain(messages);
    bg.setLocal({ ml_secret_registry: [SECRET] });
    assert.equal(await wv.runChat("run-1", { messages, model: "reader-vl", think: false }), "described");
    assert.equal(bodies.length, 2);
    const b = bodies[1];
    assert.equal(b.messages[0].content, "earlier: [REDACTED:DB_PASSWORD]", "a message that already held the text is masked too");
    assert.equal(b.messages[1].content[0].text, "now: [REDACTED:DB_PASSWORD]");
    assert.deepEqual(imageUrls(b), [PAGE_PNG]);
    assertNoValue(bodies);
    assert.deepEqual(plain(messages), snapshot, "the asker's messages are left alone");
});

// --- an unreadable registry or config: nothing is sent, and the error carries no value ---

test("when the registry cannot be read an image request is not sent at all, and nothing of the value is in the error", T, async () => {
    const { wv, bodies } = visionWorld({ local: { ml_secret_registry: () => {} } });
    const noValue = (e) => !String(e?.message ?? e).includes(VALUE);
    await assert.rejects(wv.workerVisionChat("run-1", `describe ${VALUE}`, { images: [PAGE_PNG], model: "reader-vl", maxTokens: 64, numCtx: null }), noValue);
    await assert.rejects(wv.runChat("run-1", oneShotRequest(PY_VERIFY_QUESTION, { images: [PAGE_PNG], model: "reader-vl", maxTokens: 64, numCtx: null })), noValue);
    const env = await wv.workerLook("run-1", 3, "doc-3", { question: `is ${VALUE} here?`, _image: PAGE_PNG }, { driverSees: false, visionModel: "reader-vl" }, () => "https://site.example/");
    assert.match(String(env.result), /not sent/i);
    assert.ok(!JSON.stringify(env).includes(VALUE));
    assert.deepEqual(bodies, [], "no request reached the backend");
});

test("when the config cannot be read an image request is not sent at all, and nothing of the value is in the error", T, async () => {
    const { bg, wv, bodies } = visionWorld({ local: { ml_secret_registry: [SECRET] } });
    const sync = bg.context.chrome.storage.sync;
    const real = sync.get;
    sync.get = async () => { throw new Error("storage is gone"); };
    try {
        await assert.rejects(wv.workerVisionChat("run-1", `describe ${VALUE}`, { images: [PAGE_PNG], model: "reader-vl", maxTokens: 64, numCtx: null }), (e) => !String(e.message).includes(VALUE) && /not sent/.test(String(e.message)));
        const env = await wv.workerLook("run-1", 3, "doc-3", { question: `is ${VALUE} here?`, _images: [{ image: PAGE_PNG, label: "page 1" }] }, { driverSees: false, visionModel: "reader-vl" }, () => "https://site.example/");
        assert.match(String(env.result), /not sent/);
        assert.ok(!JSON.stringify(env).includes(VALUE));
    } finally { sync.get = real; }
    assert.deepEqual(bodies, [], "no request reached the backend");
});

// --- images unchanged even when a registered value is part of the image data URL itself ---

test("a registered value inside an image data URL leaves the image field byte-identical while the text carrying it is masked", T, async () => {
    const w1 = visionWorld({ local: { ml_secret_registry: [{ name: "IMG_URL", value: PAGE_PNG }, SECRET] } });
    await w1.wv.workerVisionChat("run-1", `here: ${PAGE_PNG} and key ${VALUE}`, { images: [PAGE_PNG], model: "reader-vl", maxTokens: 64, numCtx: null });
    assert.equal(promptIn(w1.bodies[0]), "here: [REDACTED:IMG_URL] and key [REDACTED:DB_PASSWORD]");
    assert.deepEqual(imageUrls(w1.bodies[0]), [PAGE_PNG]);
    assert.equal(JSON.stringify(w1.bodies[0]).split(PAGE_PNG).length - 1, 1, "the data URL appears only in the image field");
    assertNoValue(w1.bodies);

    const part = "UkVBTFNFQ1JFVA==";
    const w2 = visionWorld({ local: { ml_secret_registry: [{ name: "IMG_B64", value: part }, SECRET] } });
    await w2.wv.workerVisionChat("run-1", `raw ${part} and key ${VALUE}`, { images: [PAGE_PNG], model: "reader-vl", maxTokens: 64, numCtx: null });
    assert.equal(promptIn(w2.bodies[0]), "raw [REDACTED:IMG_B64] and key [REDACTED:DB_PASSWORD]");
    assert.deepEqual(imageUrls(w2.bodies[0]), [PAGE_PNG]);
    assert.equal(JSON.stringify(w2.bodies[0]).split(part).length - 1, 1, "the base64 run appears only inside the untouched image");
    assertNoValue(w2.bodies);
});

// --- a call with no image keeps its rule ---

test("a call with no image keeps its rule: a worker call sends its words as written and a utility call still masks", T, async () => {
    const { wv, bodies } = visionWorld({ local: { ml_secret_registry: [SECRET] } });
    assert.equal(await wv.runChat("run-1", { messages: [{ role: "user", content: `the key is ${VALUE}` }], model: "text-driver", think: false }), "described");
    assert.equal(bodies[0].messages.at(-1).content, `the key is ${VALUE}`, "a call without an image is sent as written");
    assert.equal(await wv.runChat("run-1", { messages: [{ role: "user", content: `title ${VALUE}` }], model: "text-driver", extend: "utility", think: false }), "described");
    assert.equal(bodies[1].messages.at(-1).content, "title [REDACTED:DB_PASSWORD]", "a utility call masks as before");
});

// --- the file sentence the loop writes for look at an attached document (resolveLookDoc) ---

const derefTools = [
    { name: "exec", description: "", parameters: { type: "object", properties: {} } },
    { name: "python_exec", description: "", parameters: { type: "object", properties: {} } },
    { name: "look", description: "", parameters: { type: "object", properties: {} } },
    { name: "dereference", description: "", parameters: { type: "object", properties: {} } },
    { name: "fetch_url", description: "", parameters: { type: "object", properties: {} } },
];
const call = (name, args, id = "c1") => ({ content: "", tool_calls: [{ id, name, arguments: args }] });
async function driveLoop(runAgentLoop, turns, runTool, opts = {}) {
    const results = [], got = [];
    let i = 0;
    await runAgentLoop("t", { tools: derefTools, maxSteps: () => turns.length + 4, toolTokens: true, runHash: "abcdef", ...opts }, {
        callModel: async () => turns[i++] || { content: "done", tool_calls: [] },
        runTool: async (name, args) => { got.push({ name, args }); return runTool(name, args); },
        autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, result) => { results.push({ name: c.name, result }); m.push({ role: "tool", content: result }); },
    });
    return { results, got };
}

/** A `chrome` for the Node realm: the worker's session store and scrub read it when the loop runs here (as shown-file-name). */
function installNodeRealmChrome() {
    const listeners = [], sync = {};
    const area = (store) => ({
        get: async (keys) => {
            const list = keys == null ? Object.keys(store) : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
            return { ...(keys && typeof keys === "object" && !Array.isArray(keys) ? keys : {}), ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, structuredClone(store[k])])) };
        },
        set: async (o) => { Object.assign(store, structuredClone(o)); },
        remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
    });
    const prev = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    globalThis.chrome = {
        storage: { local: area({}), session: area({}), sync: area(sync), onChanged: { addListener: (fn) => listeners.push(fn) } },
        runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
    };
    return { listeners, sync, restore: () => { if (prev) Object.defineProperty(globalThis, "chrome", prev); else delete globalThis.chrome; } };
}

test("the look sentence for an attached file shows the masked name, and no name while the secrets are being read, have just changed, or cannot be read", T, async () => {
    const realm = installNodeRealmChrome();
    try {
        const runs = await import("../src/sw/sw-runs.ts");
        const scrub = await import("../src/sw/sw-scrub.ts");
        const registry = await import("../src/sw/sw-secret-registry.ts");
        const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
        await runs.hydrationDone;
        const chrome = globalThis.chrome;
        const realSyncGet = chrome.storage.sync.get;
        const id = fileId("beef0001", 1);
        const file = { id, name: `${VALUE}.pdf`, type: "application/pdf", sha256: "h1", bytes: 3, pages: 4, read: 4, turn: 1, data: "v1", doc: "v1", chars: 1, figures: [], scans: [] };
        const lookOnce = async (runId) => {
            if (!runs.bgRuns.has(runId)) runs.bgRuns.set(runId, { p: { runId, task: "t", systemPrompt: "S", builtBy: "worker", crossPage: false, tools: [], files: [file] }, tabId: 1, messages: [] });
            const tokenStore = runs.sessionTokens(runId);
            const { got } = await driveLoop(runAgentLoop, [call("look", { question: "what does the chart show?", doc: `@file:${id}`, pages: "4" })], () => ({ result: "looked" }), {
                tokenStore, renderPages: async (_key, pages) => pages.map((n) => ({ image: `data:image/png;base64,P${n}` })),
            });
            const a = got.find((g) => g.name === "look")?.args;
            assert.ok(a, "look reached the tool");
            assert.equal(a.question, "what does the chart show?");
            assert.equal(a._images.length, 1);
            assert.ok(!JSON.stringify(a).includes(VALUE), "no argument carries the value");
            return a;
        };
        const masked = `page 4 of @file:${id} "[REDACTED:DB_PASSWORD].pdf", attached by the person`;
        const bare = `page 4 of @file:${id}, attached by the person`;
        const changeSecret = () => { for (const fn of realm.listeners) fn({ apiKey: { newValue: "sk-rotated-000000" } }, "sync"); };

        // (a) a readable shelf: the sentence carries the name masked
        registry._setRegistryForTest([SECRET]);
        changeSecret();
        await scrub.warmShownNames();
        assert.equal((await lookOnce("run-shown-a"))._imageLabel, masked);

        // (b) right after a secret setting changed: no name until the settings are read again
        let release;
        chrome.storage.sync.get = (...a) => new Promise((resolve) => { release = () => { chrome.storage.sync.get = realSyncGet; realSyncGet(...a).then(resolve); }; });
        changeSecret();
        assert.equal((await lookOnce("run-shown-a"))._imageLabel, bare);
        release();
        await scrub.warmShownNames();
        assert.equal((await lookOnce("run-shown-a"))._imageLabel, masked);

        // (c) while the secrets are still being read
        let releaseC;
        chrome.storage.sync.get = (...a) => new Promise((resolve) => { releaseC = () => { chrome.storage.sync.get = realSyncGet; realSyncGet(...a).then(resolve); }; });
        changeSecret();
        assert.equal((await lookOnce("run-shown-c"))._imageLabel, bare);
        releaseC();
        await scrub.warmShownNames();
        assert.equal((await lookOnce("run-shown-c"))._imageLabel, masked);

        // (d) when the secrets cannot be read
        chrome.storage.sync.get = async () => { throw new Error("storage is gone"); };
        changeSecret();
        assert.equal((await lookOnce("run-shown-d"))._imageLabel, bare);
        chrome.storage.sync.get = realSyncGet;
        await scrub.warmShownNames();
        assert.equal((await lookOnce("run-shown-d"))._imageLabel, masked);

        for (const r of ["run-shown-a", "run-shown-c", "run-shown-d"]) runs.bgRuns.delete(r);
    } finally {
        try {
            const registry = await import("../src/sw/sw-secret-registry.ts");
            registry._setRegistryForTest([]);
        } catch { /* the import itself failed: nothing to reset */ }
        realm.restore();
    }
});
