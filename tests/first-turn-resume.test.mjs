"use strict";
// A run whose worker is evicted while its FIRST model call is out: nothing but the run's own record is stored yet, and the
// resume its page's re-adopt starts must send the person's task and the first turn's images again.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
const { loadBackground, jsonResponse } = createRequire(import.meta.url)("./helpers.js");

const T = { timeout: 15000 };
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const SITE = { id: 7, url: "https://site.example/page", title: "Site" };
const TAB = { tab: { id: 7, url: SITE.url }, url: SITE.url, origin: "https://site.example", frameId: 0 };
/** The site is approved, and may start an agent without its card. */
const LISTS = { ml_site_schema: 2, ml_site_always: ["https://site.example"], ml_site_agents: { "https://site.example": "always" } };
const TASK = "count the red boxes";
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

/** A worker whose model call number `holdAt` (from 0) waits until `release`; the calls before it use the tool `peek`, or
 *  answer when `answers` is set. */
function world(holdAt, { answers = false } = {}) {
    let release; const held = new Promise((r) => { release = r; });
    const chats = [], said = [];   // the model requests, and what START_RUN answered
    const bg = loadBackground({
        config: CONFIG, openTabs: [{ ...SITE }], local: LISTS,
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const n = chats.push(call.body.messages) - 1;
            if (n === holdAt) await held;
            return jsonResponse({ choices: [{ message: n < holdAt && !answers ? { content: null, tool_calls: [{ id: `c${n}`, type: "function", function: { name: "peek", arguments: "{}" } }] } : { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? { result: "ok" } : undefined),
    });
    const waitChats = async (n) => { for (let i = 0; i < 400 && chats.length < n; i++) await flush(2); assert.ok(chats.length >= n, `model call ${n} was made (${chats.length}): ${JSON.stringify(said)}`); };
    /** Drop the worker's memory, as an eviction does, then load the page again: its script reports in and re-adopts. */
    const evictAndReload = async () => {
        await bg.context.__mlEvictForTest();
        const ready = await bg.send({ type: "CONTENT_READY", payload: {} }, TAB);
        // Not awaited: the worker answers nothing to it, as content.ts expects nothing.
        for (const a of ready?.adopt ?? []) void bg.send({ type: "RUN_READOPTED", payload: { runId: a.runId, pageInfo: "" } }, TAB);
        return ready;
    };
    return { bg, chats, said, waitChats, evictAndReload, release };
}

/** A run a page built, with an image on its first turn. */
const START = { type: "START_RUN", payload: { runId: "first1", task: TASK, images: [PNG], tools: [{ name: "peek", description: "look", requiresApproval: false, capabilities: [], parameters: { type: "object", properties: {} } }], model: "m", think: null, maxSteps: 5, systemPrompt: "SYS", surface: "off",
    crossPage: true, rebuild: { toolNames: [], model: "m", driverSees: true, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false } } };
const users = (messages) => JSON.stringify(messages.filter((m) => m.role === "user"));

// --- an eviction during a run's first model call ---

test("a run evicted during its first model call resumes with its task and the first turn's images", T, async () => {
    const w = world(0);
    try {
        const answer = w.bg.send(START, TAB);
        answer.then((r) => { w.said.push(r); }, () => {});
        await w.waitChats(1);
        assert.ok(users(w.chats[0]).includes(TASK) && users(w.chats[0]).includes(PNG), "control: the first request carries both");
        const ready = await w.evictAndReload();
        assert.deepEqual(ready.adopt.map((a) => a.runId), ["first1"], "control: the page re-adopts the run");
        await w.waitChats(2);
        assert.ok(users(w.chats[1]).includes(TASK), `the task: ${users(w.chats[1])}`);
        assert.ok(users(w.chats[1]).includes(PNG), "the first turn's image");
        assert.equal(users(w.chats[1]), users(w.chats[0]), "the same first turn, sent once");
    } finally { w.release(); await flush(20); }
});

test("a run the person started, evicted during its first model call, resumes with its task", T, async () => {
    const w = world(0);
    try {
        void w.bg.context.__mlStartUserRunForTest(7, { task: TASK, surface: "hud" }).catch(() => {});
        await w.waitChats(1);
        assert.ok(users(w.chats[0]).includes(TASK), "control: the first request carries it");
        await w.evictAndReload();
        await w.waitChats(2);
        assert.equal(users(w.chats[1]), users(w.chats[0]));
    } finally { w.release(); await flush(20); }
});

test("a follow-up turn evicted during its first model call resumes with the message the person sent", T, async () => {
    const w = world(1, { answers: true });
    try {
        const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: TASK, surface: "hud" });
        await w.waitChats(1);
        for (let i = 0; i < 400 && w.bg.context.__mlRunStateForTest().controllers.includes(hash); i++) await flush(2);
        assert.ok(!w.bg.context.__mlRunStateForTest().controllers.includes(hash), "control: the first turn ended");
        void Promise.resolve(w.bg.context.__mlUserRunActionForTest(hash, "send", { text: "and the blue ones", surface: "hud" })).catch(() => {});
        await w.waitChats(2);
        assert.ok(users(w.chats[1]).includes(TASK) && users(w.chats[1]).includes("and the blue ones"), "control: the follow-up's request carries both messages");
        await w.evictAndReload();
        await w.waitChats(3);
        assert.equal(users(w.chats[2]), users(w.chats[1]));
    } finally { w.release(); await flush(20); }
});

// --- UPGRADE: a snapshot an older build stored at the turn's start, with no messages ---

test("UPGRADE: a stored run with an empty history resumes from its task (and a page's image), a page's still marked as the page's", T, async () => {
    for (const by of ["page", "person"]) {
        const w = world(0);
        try {
            if (by === "page") w.bg.send(START, TAB).then((r) => { w.said.push(r); }, () => {});
            else void w.bg.context.__mlStartUserRunForTest(7, { task: TASK, surface: "hud" }).catch((e) => { w.said.push(String(e)); });
            await w.waitChats(1);
            await flush(20);
            // What the older build left: the same record, its message list empty.
            const [key] = Object.keys(w.bg.localStore).filter((k) => k.startsWith("ml_bgrun_"));
            assert.ok(key, "the run's record is stored");
            assert.equal(w.bg.localStore[key].p.task, TASK, "control: the record keeps the task as sent");
            w.bg.localStore[key] = { ...structuredClone(w.bg.localStore[key]), messages: [] };
            await w.evictAndReload();
            await w.waitChats(2);
            const turn = w.chats[1].filter((m) => m.role === "user");
            assert.equal(turn.length, 1, `${by}: one user turn: ${JSON.stringify(turn)}`);
            const text = (m) => (typeof m.content === "string" ? m.content : m.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"));
            const sent = text(w.chats[0].find((m) => m.role === "user"));
            const asked = sent.includes("Task:") ? sent.slice(sent.indexOf("Task:")) : sent;   // the page context before it names the time
            assert.ok(asked.includes(TASK) && text(turn[0]).endsWith(asked), `${by}: the task, marked as it was: ${text(turn[0])} / ${asked}`);
            assert.equal(asked.includes("Message from the page"), by === "page", `${by}: control: the marker is a page's only`);
            if (by === "page") assert.ok(JSON.stringify(turn[0]).includes(PNG), "its image");
        } finally { w.release(); await flush(20); }
    }
});

test("control: a run evicted after its first step resumes with its task and image from its history, once", T, async () => {
    const w = world(1);
    try {
        const answer = w.bg.send(START, TAB);
        answer.then((r) => { w.said.push(r); }, () => {});
        await w.waitChats(2);
        await w.evictAndReload();
        await w.waitChats(3);
        assert.equal(users(w.chats[2]), users(w.chats[0]));
    } finally { w.release(); await flush(20); }
});
