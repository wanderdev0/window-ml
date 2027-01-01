"use strict";
// A run whose worker is evicted while its FIRST model call is out: nothing but the run's own record is stored yet, and the
// resume its page's re-adopt starts must send the person's task and the first turn's images again.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
const { loadBackground, jsonResponse, runIdOf } = createRequire(import.meta.url)("./helpers.js");
const FIRST = runIdOf("first1");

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
function world(holdAt, { answers = false, local = {} } = {}) {
    let release; const held = new Promise((r) => { release = r; });
    const chats = [], said = [];   // the model requests, and what START_RUN answered
    const bg = loadBackground({
        config: CONFIG, openTabs: [{ ...SITE }], local: { ...LISTS, ...local },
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
    /** Make the run's stored record what an older build left at the turn's start: the same record, its message list empty. */
    const emptyRecord = async () => {
        await flush(20);
        const [key] = Object.keys(bg.localStore).filter((k) => k.startsWith("ml_bgrun_"));
        assert.ok(key, "the run's record is stored");
        assert.equal(bg.localStore[key].p.task, TASK, "control: the record keeps the task as sent");
        bg.localStore[key] = { ...structuredClone(bg.localStore[key]), messages: [] };
    };
    /** What the transcript was told of the messages of the run, from `since` on. */
    const saidInRun = (since) => bg.tabMessages.slice(since).map(([, m]) => m).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && /^agent-(site-)?say$/.test(m.event.kind)).map((m) => m.event.text);
    return { bg, chats, said, waitChats, evictAndReload, emptyRecord, saidInRun, release };
}

/** A run a page built, with an image on its first turn. */
const START = { type: "START_RUN", payload: { runId: FIRST, task: TASK, images: [PNG], tools: [{ name: "peek", description: "look", requiresApproval: false, capabilities: [], parameters: { type: "object", properties: {} } }], model: "m", think: null, maxSteps: 5, systemPrompt: "SYS", surface: "off",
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
        assert.deepEqual(ready.adopt.map((a) => a.runId), [FIRST], "control: the page re-adopts the run");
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

test("a task a registered secret was taken out of resumes with the line that says so", T, async () => {
    const secret = { name: "PLUG_PASSWORD", value: "REALSECRET-alpha-77" };
    const w = world(0, { local: { ml_secret_registry: [secret] } });
    try {
        void w.bg.context.__mlStartUserRunForTest(7, { task: `${TASK} with ${secret.value}`, surface: "hud" }).catch(() => {});
        await w.waitChats(1);
        const first = w.chats[0].find((m) => m.role === "user").content;
        assert.ok(first.includes(TASK) && !first.includes(secret.value) && first.length > `${TASK} with ${secret.name}`.length + 20, `control: scrubbed, with its line: ${first}`);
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

test("a page's follow-up turn evicted during its first model call resumes with that message alone, the page context only on the run's first turn", T, async () => {
    const w = world(1, { answers: true });
    try {
        const first = await w.bg.send({ ...START, payload: { ...START.payload, images: undefined } }, TAB);
        assert.ok(!first.error, `control: the first turn ended: ${JSON.stringify(first)}`);
        w.bg.send({ type: "RESUME_RUN", payload: { runId: FIRST, task: "and the blue ones" } }, TAB).then((r) => { w.said.push(r); }, () => {});
        await w.waitChats(2);
        const turns = (n) => w.chats[n].filter((m) => m.role === "user").map((m) => m.content);
        assert.equal(turns(1).length, 2, `control: both turns are sent: ${users(w.chats[1])}`);
        assert.ok(turns(1)[0].includes("Task:") && turns(1)[1].includes("and the blue ones") && !turns(1)[1].includes("Task:"), `control: the context heads the first turn only: ${users(w.chats[1])}`);
        await w.evictAndReload();
        await w.waitChats(3);
        assert.equal(users(w.chats[2]), users(w.chats[1]));
    } finally { w.release(); await flush(20); }
});

// --- UPGRADE: a snapshot an older build stored at the turn's start, with no messages ---

test("UPGRADE: a stored run with an empty history resumes from its task and images, a page's still marked as the page's", T, async () => {
    for (const by of ["page", "person"]) {
        const w = world(0);
        try {
            if (by === "page") w.bg.send(START, TAB).then((r) => { w.said.push(r); }, () => {});
            else void w.bg.context.__mlStartUserRunForTest(7, { task: TASK, images: [PNG], vision: true, surface: "hud" }).catch((e) => { w.said.push(String(e)); });
            await w.waitChats(1);
            await w.emptyRecord();
            await w.evictAndReload();
            await w.waitChats(2);
            const turn = w.chats[1].filter((m) => m.role === "user");
            assert.equal(turn.length, 1, `${by}: one user turn: ${JSON.stringify(turn)}`);
            const text = (m) => (typeof m.content === "string" ? m.content : m.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"));
            const sent = text(w.chats[0].find((m) => m.role === "user"));
            const asked = sent.includes("Task:") ? sent.slice(sent.indexOf("Task:")) : sent;   // the page context before it names the time
            assert.ok(asked.includes(TASK) && text(turn[0]).endsWith(asked), `${by}: the task, marked as it was: ${text(turn[0])} / ${asked}`);
            assert.equal(asked.includes("Message from the page"), by === "page", `${by}: control: the marker is a page's only`);
            assert.ok(JSON.stringify(turn[0]).includes(PNG), `${by}: its image`);
        } finally { w.release(); await flush(20); }
    }
});

test("UPGRADE: a message or an image the person sends to a run with an empty history is the turn, not the stored task", T, async () => {
    for (const body of [{ text: "go on" }, { text: "", images: [PNG] }]) {
        const w = world(0);
        try {
            const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: TASK, vision: true, surface: "hud" });
            await w.waitChats(1);
            await w.emptyRecord();
            await w.bg.context.__mlEvictForTest();
            const sent = await w.bg.context.__mlUserRunActionForTest(hash, "send", { ...body, surface: "hud" });
            assert.equal(sent, "turn", JSON.stringify(body));
            await w.waitChats(2);
            assert.ok(users(w.chats[1]).includes(body.text || PNG), `what was sent: ${users(w.chats[1])}`);
            assert.ok(!users(w.chats[1]).includes(TASK), `not the stored task: ${users(w.chats[1])}`);
        } finally { w.release(); await flush(20); }
    }
});

test("UPGRADE: a resume a page relays with no message never sends or shows the stored task as what is said now", T, async () => {
    const w = world(0);
    try {
        w.bg.send(START, TAB).then((r) => { w.said.push(r); }, () => {});
        await w.waitChats(1);
        await w.emptyRecord();
        await w.bg.context.__mlEvictForTest();
        const since = w.bg.tabMessages.length;
        w.bg.send({ type: "RESUME_RUN", payload: { runId: FIRST, task: "" } }, TAB).then((r) => { w.said.push(r); }, () => {});
        await w.waitChats(2);
        assert.ok(!users(w.chats[1]).includes(TASK), `the request: ${users(w.chats[1])}`);
        assert.ok(!w.saidInRun(since).some((t) => String(t).includes(TASK)), `the transcript: ${JSON.stringify(w.saidInRun(since))}`);
    } finally { w.release(); await flush(20); }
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
