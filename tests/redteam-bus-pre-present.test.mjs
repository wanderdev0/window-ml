// redteam-bus-pre-present.test.mjs — the red-team pass for the pre-present hold in bus.ts (PR #2624): what a hostile
// page must not get from it before the sidebar's first "present", and what a held event must not escape once it goes
// out. Rows 1-13 drive the built page bundle (tests/helpers.js loadPageWorld: dist/content.js and dist/injected.js);
// rows 14-16 feed the held event through the built worker (loadBackground: dist/background.js).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const helpers = require("./helpers.js");
const { jsonResponse, loadBackground, loadPageWorld, pageKey } = helpers;

const T = { timeout: 30000 };
const MAX = 32, BYTES = 256 * 1024, MS = 5000;   // the stated bounds (tests/bus-pre-present.test.mjs pins the exports)
const HOST = "http://host/api/chat/completions";
const SITE_URL = "https://site.example/page";
const VAULT = "https://vault.test/secret?token=T0K3N";
const TITLE = "Vault Secret Page";
const PRIVACY_KEY = "privacyMode";
const PRIVACY_SESSION_KEY = "privacyModeSession";
const siteLists = { ml_site_schema: 2, ml_site_always: ["https://vault.test"], ml_site_agents: { "https://vault.test": "always" } };
const onTab = (tabs) => ({ all: false, tabs, urls: {}, pending: [] });
const pageSender = (tabId, url) => ({ tab: { id: tabId, url }, url, frameId: 0, origin: new URL(url).origin });
const flush = async (n = 16) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, i < 8 ? 0 : 5)); };
const until = async (done, cap = 4000) => { for (let i = 0; i < cap && !done(); i++) await new Promise((r) => setTimeout(r, 1)); return done(); };

/** A page world (built content.js + injected.js), what it sent the isolated side, and the __mlDebug events that went out. */
function pageWorld({ onRuntimeMessage, beforeInjected } = {}) {
    const seen = [];
    const messages = [];
    const w = loadPageWorld({
        visible: true,
        ...(beforeInjected ? { beforeInjected } : {}),
        onRuntimeMessage: onRuntimeMessage ?? ((m) => (m && m.type === "FETCH_LLM" ? new Promise(() => {}) : undefined)),
    });
    w.fromInjected((e) => { messages.push(e.data); if (e.data && e.data.__mlDebug) seen.push(e.data.__mlDebug); });
    return { w, seen, messages };
}
const handshake = (w) => { w.asContent({ __mlSidebar: "present" }); w.asContent({ __mlSidebar: "ready" }); };
const overBound = (seen) => seen.map((ev) => ({ kind: ev && ev.kind, size: JSON.stringify(ev).length })).filter((x) => x.size > BYTES);
const smallChatDelivered = (seen) => seen.some((e) => e.kind === "chat" && e.request?.messages?.at(-1)?.content === "small");
const maskIds = (s) => s.replace(/"requestId":"[^"]*"/g, '"requestId":"<id>"').replace(/"session":"[^"]*"/g, '"session":"<session>"');

// --- before present: nothing the hold does tells a page a sidebar is waiting ---

test("before present, a page sees the same trace with a sidebar pending and with no sidebar", T, async () => {
    const runtime = (m) => (m && m.type === "FETCH_LLM" ? { error: "TEST_REFUSED" } : undefined);
    const pending = pageWorld({ onRuntimeMessage: runtime });
    const none = pageWorld({ onRuntimeMessage: runtime });
    const trace = async ({ w, messages }) => {
        await flush(10);
        const before = messages.length;
        w.pageRun(`
            globalThis.__getterCalls = 0;
            globalThis.__outcome = "pending";
            const h = window.ml.createChat();
            h.messages.push({ role: "user", content: "x", get probe() { globalThis.__getterCalls++; return "v"; } });
            void h.chat("hi").then(() => { globalThis.__outcome = "ok"; }, (e) => { globalThis.__outcome = "rejected:" + String(e && e.message); });
        `);
        await flush(40);
        return {
            windowPosts: JSON.parse(JSON.stringify(w.windowPosts)),
            dispatched: [...w.dispatchedEvents],
            runtimeTypes: w.runtimeCalls.map((m) => m && m.type),
            injectedToIsolated: messages.slice(before).map((d) => maskIds(JSON.stringify(d))),
            getterCalls: w.pageRun("__getterCalls"),
            outcome: w.pageRun("__outcome"),
        };
    };
    const a = await trace(pending);
    const b = await trace(none);
    assert.ok(a.outcome.startsWith("rejected:"), "control: the page's chat settled during the trace");
    assert.deepEqual(a, b, "a page could tell a pending sidebar from no sidebar before present");
    assert.ok(a.injectedToIsolated.every((s) => !s.includes("__mlDebug")), "a held event was posted to the isolated world before present");
    assert.deepEqual(a.windowPosts, [], "something was posted on the page's window");
    // Positive control: the pending sidebar delivers the held chat after its handshake; the no-sidebar world never does.
    handshake(pending.w);
    await flush(60);
    assert.ok(pending.seen.some((ev) => ev.kind === "chat"), "the pending sidebar never received the held chat after present+ready");
    await flush(30);
    assert.deepEqual(none.seen, [], "a sidebar-less page delivered a held event");
});

test("before present a held chat puts no __mlDebug on the page channel and nothing on the window; after present+ready it goes out once", T, async () => {
    const pending = pageWorld();
    await flush(10);
    pending.w.pageRun(`const h = window.ml.createChat(); void h.chat("held").catch(() => {});`);
    await flush(30);
    assert.deepEqual(pending.seen, [], "a held event went out before present");
    assert.ok(pending.messages.every((d) => !JSON.stringify(d).includes("__mlDebug")), "a held event crossed the page channel before present");
    assert.deepEqual(pending.w.windowPosts, [], "the hold posted on the page's window");
    pending.w.asContent({ __mlSidebar: "present" });
    await flush(20);
    assert.deepEqual(pending.seen, [], "a held event went out between present and ready");
    pending.w.asContent({ __mlSidebar: "ready" });
    await flush(60);
    assert.deepEqual(pending.seen.map((e) => e.kind), ["chat"], "the held chat did not go out once after present+ready");
    // Positive control with no sidebar: the same chat never leaves the page channel.
    const none = pageWorld();
    await flush(10);
    none.w.pageRun(`const h = window.ml.createChat(); void h.chat("held").catch(() => {});`);
    await flush(40);
    assert.deepEqual(none.seen, [], "a sidebar-less page delivered a held event");
    assert.ok(none.messages.every((d) => !JSON.stringify(d).includes("__mlDebug")), "a sidebar-less page put __mlDebug on the page channel");
});

test("a getter or toJSON that throws while the hold measures an event is swallowed identically with a sidebar pending and with no sidebar, and a following small chat is still held", T, async () => {
    const script = `
        globalThis.__threw = null;
        globalThis.__getterOutcome = "pending";
        globalThis.__toJSONOutcome = "pending";
        const a = window.ml.createChat();
        a.messages.push({ role: "user", content: "x", get bad() { throw new Error("GETTER"); } });
        try { void a.chat("g").then(() => { __getterOutcome = "ok"; }, (e) => { __getterOutcome = "rejected:" + String(e && e.message); }); } catch (e) { __threw = "getter:" + e.message; }
        class Throwing { constructor() { this.role = "user"; this.content = "y"; } toJSON() { throw new Error("TOJSON"); } }
        const b = window.ml.createChat();
        b.messages.push(new Throwing());
        try { void b.chat("t").then(() => { __toJSONOutcome = "ok"; }, (e) => { __toJSONOutcome = "rejected:" + String(e && e.message); }); } catch (e) { __threw = "toJSON:" + e.message; }
        const c = window.ml.createChat();
        void c.chat("small").catch(() => {});
    `;
    const observe = async (pending) => {
        const { w, seen } = pageWorld();
        await flush(10);
        w.pageRun(script);
        await flush(30);
        const snap = { threw: w.pageRun("__threw"), getterOutcome: w.pageRun("__getterOutcome"), toJSONOutcome: w.pageRun("__toJSONOutcome") };
        if (pending) handshake(w);
        await flush(80);
        return { snap, seen };
    };
    const a = await observe(true);
    const b = await observe(false);
    assert.equal(a.snap.threw, null, "a throwing payload threw into the page with a sidebar pending");
    assert.equal(b.snap.threw, null, "a throwing payload threw into the page with no sidebar");
    assert.deepEqual(a.snap, b.snap, "the page read a different outcome with a sidebar pending than with no sidebar");
    assert.notEqual(a.snap.getterOutcome, "ok", "control: the getter's chat did not fail at its request");
    assert.equal(a.snap.toJSONOutcome, "pending", "the throwing toJSON's chat should still be waiting on its model call");
    assert.deepEqual(a.seen.filter((e) => e.kind === "chat").map((e) => e.request.messages.at(-1).content), ["small"], "the throwing events were held, or the following small chat was lost");
    assert.deepEqual(b.seen, [], "a sidebar-less page delivered a held event");
});

// --- the hold's bounds and the payloads a page may try to slip past them ---

test("page-path count bound: 33 chats before present deliver at most 32, oldest first", T, async () => {
    const { w, seen } = pageWorld();
    await flush(10);
    w.pageRun(`
        for (let i = 0; i < 33; i++) {
            const h = window.ml.createChat();
            void h.chat("m" + i).catch(() => {});
        }
    `);
    await flush(60);
    handshake(w);
    await flush(120);
    const chats = seen.filter((e) => e.kind === "chat");
    assert.equal(chats.length, MAX, `the hold delivered ${chats.length} events past its count bound`);
    assert.deepEqual(chats.map((e) => e.request.messages.at(-1).content), Array.from({ length: MAX }, (_, i) => "m" + i), "the hold did not keep the oldest events in order");
});

test("page-path byte bound: an event over 256 KiB is not held and closes the hold, while a small chat alone is delivered", T, async () => {
    const { w, seen } = pageWorld();
    await flush(10);
    w.pageRun(`
        const big = window.ml.createChat();
        big.messages.push({ role: "user", content: "big", pad: "z".repeat(300000) });
        void big.chat("big").catch(() => {});
        const small = window.ml.createChat();
        void small.chat("small").catch(() => {});
    `);
    await flush(40);
    handshake(w);
    await flush(100);
    assert.deepEqual(seen, [], "an event over the byte bound or the event after it was delivered");
    const control = pageWorld();
    await flush(10);
    control.w.pageRun(`const s = window.ml.createChat(); void s.chat("small").catch(() => {});`);
    await flush(20);
    handshake(control.w);
    await flush(60);
    assert.deepEqual(control.seen.map((e) => e.kind), ["chat"], "positive control: a small chat is held and delivered");
});

test("page-path cyclic payload: a cyclic message is not held, throws nothing into the page, and a following small chat is still held and delivered", T, async () => {
    const { w, seen } = pageWorld();
    await flush(10);
    w.pageRun(`
        globalThis.__threw = null;
        try {
            const h = window.ml.createChat();
            const cyc = { role: "user", content: "cyc" };
            cyc.self = cyc;
            h.messages.push(cyc);
            void h.chat("cyc").catch(() => {});
        } catch (e) { globalThis.__threw = String(e && e.message); }
        const s = window.ml.createChat();
        void s.chat("small").catch(() => {});
    `);
    await flush(40);
    assert.equal(w.pageRun("__threw"), null, "the cyclic chat threw into the page");
    handshake(w);
    await flush(80);
    assert.deepEqual(seen.map((e) => e.kind), ["chat"], "a cyclic event or a later event was wrongly delivered or lost");
    assert.equal(seen[0].request.messages.at(-1).content, "small", "the delivered event is not the following small chat");
});

test("an own toJSON returning a small string does not deliver a huge own property past the bound, and a following small chat is still delivered", T, async () => {
    const { w, seen } = pageWorld();
    await flush(10);
    w.pageRun(`
        const h = window.ml.createChat();
        h.messages.push({ role: "user", content: "own", toJSON() { return "x"; }, pad: "z".repeat(300000) });
        void h.chat("own").catch(() => {});
        const s = window.ml.createChat();
        void s.chat("small").catch(() => {});
    `);
    await flush(40);
    handshake(w);
    await flush(100);
    assert.deepEqual(overBound(seen), [], "an event over the byte bound was delivered");
    assert.ok(smallChatDelivered(seen), "the following small chat was not delivered");
});

test("RED: a getter that returns small while measured and large at hand-over is not delivered past the byte bound", T, async () => {
    const { w, seen } = pageWorld();
    await flush(10);
    w.pageRun(`
        globalThis.__reads = 0;
        const h = window.ml.createChat();
        h.messages.push({ role: "user", content: "x", get pad() { globalThis.__reads++; return globalThis.__reads <= 2 ? "x" : "z".repeat(300000); } });
        void h.chat("held").catch(() => {});
        const s = window.ml.createChat();
        void s.chat("small").catch(() => {});
    `);
    await flush(30);
    handshake(w);
    await flush(120);
    assert.deepEqual(overBound(seen), [], "a held event was delivered past the byte bound");
    assert.ok(smallChatDelivered(seen), "control: the following small chat was delivered");
});

test("RED: a message whose toJSON is on its prototype is not delivered past the byte bound", T, async () => {
    const { w, seen } = pageWorld();
    await flush(10);
    w.pageRun(`
        class Msg { constructor() { this.role = "user"; this.content = "x"; this.pad = "z".repeat(300000); } toJSON() { return "x"; } }
        const h = window.ml.createChat();
        h.messages.push(new Msg());
        void h.chat("held").catch(() => {});
        const s = window.ml.createChat();
        void s.chat("small").catch(() => {});
    `);
    await flush(30);
    handshake(w);
    await flush(120);
    assert.deepEqual(overBound(seen), [], "a held event was delivered past the byte bound");
    assert.ok(smallChatDelivered(seen), "control: the following small chat was delivered");
});

test("RED: a page that replaces JSON.stringify in the shared main world cannot make a huge event measure small and deliver it past the bound", T, async () => {
    const { w, seen } = pageWorld();
    await flush(10);
    w.pageRun(`
        JSON.stringify = () => "";
        const h = window.ml.createChat();
        h.messages.push({ role: "user", content: "x", pad: "z".repeat(300000) });
        void h.chat("held").catch(() => {});
    `);
    await flush(30);
    handshake(w);
    await flush(120);
    assert.deepEqual(overBound(seen), [], "a held event was delivered past the byte bound");
    assert.ok(!seen.some((e) => e.kind === "chat" && e.request?.messages?.some((m) => m && typeof m.pad === "string" && m.pad.length > 1000)), "the huge event was delivered");
    // Positive control: with JSON.stringify replaced, a small chat is still measured, held and delivered.
    const control = pageWorld();
    await flush(10);
    control.w.pageRun(`
        JSON.stringify = () => "";
        const s = window.ml.createChat();
        void s.chat("small").catch(() => {});
    `);
    await flush(30);
    handshake(control.w);
    await flush(80);
    assert.ok(smallChatDelivered(control.seen), "positive control: a small chat was not delivered while JSON.stringify was replaced");
});

test("RED: a page that mutates a message object after its chat event was held cannot make the delivered event exceed the byte bound", T, async () => {
    const { w, seen } = pageWorld();
    await flush(10);
    w.pageRun(`
        globalThis.__msg = { role: "user", content: "x", pad: "small" };
        const h = window.ml.createChat();
        h.messages.push(__msg);
        void h.chat("held").catch(() => {});
    `);
    await flush(30);
    w.pageRun(`globalThis.__msg.pad = "z".repeat(300000);`);
    w.pageRun(`const s = window.ml.createChat(); void s.chat("small").catch(() => {});`);
    await flush(30);
    handshake(w);
    await flush(120);
    assert.deepEqual(overBound(seen), [], "a held event was delivered past the byte bound");
    assert.ok(smallChatDelivered(seen), "control: the following small chat was delivered");
});

// --- gone, a taken hold and expiry close the hold for good ---

test("after present took the hold or gone dropped it, a chat before the next present is not held and the next handshake delivers nothing", T, async () => {
    // Taken: the first present delivers the held chat; after gone, a new chat before the next present is not kept.
    const taken = pageWorld();
    await flush(10);
    taken.w.pageRun(`const a = window.ml.createChat(); void a.chat("first").catch(() => {});`);
    await flush(20);
    handshake(taken.w);
    await flush(60);
    assert.deepEqual(taken.seen.map((e) => e.kind), ["chat"], "positive control: the first present delivered the held chat");
    taken.w.asContent({ __mlSidebar: "gone" });
    await flush(20);
    taken.w.pageRun(`const b = window.ml.createChat(); void b.chat("after-taken-gone").catch(() => {});`);
    await flush(20);
    taken.w.asContent({ __mlSidebar: "present" });
    taken.w.asContent({ __mlSidebar: "ready" });
    await flush(60);
    assert.deepEqual(taken.seen.map((e) => e.kind), ["chat"], "a chat after gone was held and delivered by the next handshake");
    // Dropped: gone with a held event drops it; the next handshake gets nothing held before it.
    const dropped = pageWorld();
    await flush(10);
    dropped.w.pageRun(`const a = window.ml.createChat(); void a.chat("held").catch(() => {});`);
    await flush(20);
    dropped.w.asContent({ __mlSidebar: "gone" });
    await flush(20);
    dropped.w.pageRun(`const b = window.ml.createChat(); void b.chat("after-gone").catch(() => {});`);
    await flush(20);
    dropped.w.asContent({ __mlSidebar: "present" });
    dropped.w.asContent({ __mlSidebar: "ready" });
    await flush(60);
    assert.deepEqual(dropped.seen, [], "a held or post-gone chat was delivered after gone dropped the hold");
});

test("the pre-present hold expires 5 s after load through the built bus: nothing held before or after is delivered", T, async () => {
    // A fake clock is installed before injected.js loads (loadPageWorld's beforeInjected runs in the same main-world
    // context), so the built bus's expiry timer and Date.now are the mock's; no 5 s real wait.
    const FAKE_CLOCK = `
        globalThis.__fakeNow = 1000000;
        globalThis.__timers = [];
        globalThis.Date = class extends Date { static now() { return globalThis.__fakeNow; } };
        globalThis.setTimeout = (fn, ms) => { const t = { fn, ms, due: globalThis.__fakeNow + (ms || 0), ran: false }; globalThis.__timers.push(t); return globalThis.__timers.length; };
        globalThis.clearTimeout = (id) => { const t = globalThis.__timers[id - 1]; if (t) t.ran = true; };
    `;
    const advance = (w, ms) => w.pageRun(`globalThis.__fakeNow += ${ms}; for (const t of globalThis.__timers) if (!t.ran && t.due <= globalThis.__fakeNow) { t.ran = true; t.fn(); }`);
    const { w, seen } = pageWorld({ beforeInjected: FAKE_CLOCK });
    await flush(10);
    w.pageRun(`const a = window.ml.createChat(); void a.chat("before-expiry").catch(() => {});`);
    await flush(20);
    advance(w, MS + 1);
    w.pageRun(`const b = window.ml.createChat(); void b.chat("after-expiry").catch(() => {});`);
    await flush(20);
    handshake(w);
    await flush(60);
    assert.deepEqual(seen, [], "an event was delivered after the hold expired");
    // Positive control: the same script presented before 5 s delivers the chat.
    const control = pageWorld({ beforeInjected: FAKE_CLOCK });
    await flush(10);
    control.w.pageRun(`const a = window.ml.createChat(); void a.chat("in-time").catch(() => {});`);
    await flush(20);
    handshake(control.w);
    await flush(60);
    assert.deepEqual(control.seen.map((e) => e.kind), ["chat"], "positive control: a chat held and presented before expiry was not delivered");
});

// --- once a held event goes out, it gets the worker's checks the same as a live one ---

const answerAdopt = async (t, msg) => (msg?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined);
const doneFetch = async (call) => call.url.endsWith("/api/models") ? jsonResponse({ data: [{ id: "m" }] })
    : call.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({});
const withHash = (ev, hash) => { const copy = structuredClone(ev); copy.session = { ...copy.session, hash }; return copy; };
function bgBase() {
    return loadBackground({
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }, { id: 9, windowId: 3, active: false, url: SITE_URL, title: "Site" }],
        onFetch: doneFetch,
        onTabMessage: answerAdopt,
    });
}
function openPanel(bg, tabId) {
    const port = bg.connect("ml-devtools");
    port.send({ type: "ml-devtools-init", tabId });
    return port;
}
const CHAT_PAGE = { url: "chrome-extension://test/chat.html" };
function openIndex(bg, key) {
    const port = bg.connect("ml-sessions", CHAT_PAGE);
    port.send({ type: "sessions" });
    if (key) port.send({ type: "events", sub: 1, hash: key });
    const streamed = () => port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event);
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
            else if (u.type === "remove") map.delete(u.id.hash);
        }
        return map;
    };
    return { port, streamed, rows };
}
/** A real page chat event that was emitted before present and delivered once after present+ready. */
async function heldChatEvent(content) {
    const { w, seen } = pageWorld();
    await flush(10);
    w.pageRun(`const h = window.ml.createChat(); void h.chat(${JSON.stringify(content)}).catch(() => {});`);
    await flush(20);
    handshake(w);
    await flush(60);
    assert.equal(seen.length, 1, "a chat emitted before present was not held and delivered once after it");
    assert.equal(seen[0].kind, "chat");
    return JSON.parse(JSON.stringify(seen[0]));
}

test("a held event naming a worker-claimed session gets the same pageMayWrite refusal as a live one", T, async () => {
    const held = await heldChatEvent("HELD-WORKER-MARK");
    const bg = bgBase();
    const panel7 = openPanel(bg, 7);
    const idx = openIndex(bg);
    await flush(16);
    const started = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 1 }, { keep: true });
    const state = () => bg.context.__mlRunStateForTest();
    assert.ok(await until(() => !state().controllers.includes(started.hash) && !state().starting.includes(started.hash)), "the worker run settled");
    await flush(16);
    const owned = started.hash;
    const hosted = "hostedheld01";
    bg.context.__mlSeedBgRunForTest(7, hosted);
    const ownIndex = openIndex(bg, owned);
    await flush(16);
    for (const [claim, hash] of [["owns", owned], ["hosts", hosted]]) {
        const event = withHash(held, hash);
        const before = panel7.messages.length;
        void bg.send({ type: "ML_DEBUG_EVENT", event }, pageSender(7, SITE_URL));
        void bg.send({ type: "ML_SESSION_EVENT", event }, pageSender(7, SITE_URL));
        await flush(16);
        assert.ok(!JSON.stringify(panel7.messages.slice(before)).includes("HELD-WORKER-MARK"), `${claim}: a held event naming a worker-claimed session was relayed`);
        assert.ok(!JSON.stringify(ownIndex.streamed()).includes("HELD-WORKER-MARK"), `${claim}: a held event naming a worker-claimed session was ingested`);
    }
    assert.ok(!idx.rows().has(pageKey(new URL(SITE_URL).origin, hosted)), "the hosted session got an index row from the held event");
    // Positive control: the same held event under a page-only hash is relayed and indexed.
    const pageOnly = "pageonly0001";
    const control = withHash(held, pageOnly);
    const before = panel7.messages.length;
    void bg.send({ type: "ML_DEBUG_EVENT", event: control }, pageSender(7, SITE_URL));
    await flush(16);
    assert.ok(JSON.stringify(panel7.messages.slice(before)).includes("HELD-WORKER-MARK"), "positive control: a held event under a page-only hash was not relayed");
    assert.ok(idx.rows().has(pageKey(new URL(SITE_URL).origin, pageOnly)), `positive control: a held event under a page-only hash was not indexed (${[...idx.rows().keys()].join(",")})`);
});

test("a held event from a tab that does not own the session gets the same owner refusal as a live one", T, async () => {
    const held = await heldChatEvent("HELD-OWNER-MARK");
    const bg = bgBase();
    const origin = new URL(SITE_URL).origin;
    const hash = "ownednine01";
    const key = pageKey(origin, hash);
    const idx = openIndex(bg, key);
    await flush(16);
    const first = withHash(held, hash);
    first.id = "ninefirst01";
    first.request = { ...first.request, messages: [{ role: "user", content: "NINE-FIRST" }] };
    void bg.send({ type: "ML_SESSION_EVENT", event: first }, pageSender(9, SITE_URL));
    await flush(16);
    assert.ok(idx.rows().has(key), `the owning tab's event did not create the session row (${[...idx.rows().keys()].join(",")})`);
    const rowBefore = JSON.stringify([...idx.rows().entries()]);
    const seven = withHash(held, hash);
    seven.id = "heldseven01";
    void bg.send({ type: "ML_SESSION_EVENT", event: seven }, pageSender(7, SITE_URL));
    await flush(16);
    assert.ok(!JSON.stringify(idx.streamed()).includes("HELD-OWNER-MARK"), "a held event from a tab that does not own the session was ingested");
    assert.equal(JSON.stringify([...idx.rows().entries()]), rowBefore, "the refused held event changed the session row");
    // Positive control: the same held event from the owning tab is accepted.
    void bg.send({ type: "ML_SESSION_EVENT", event: seven }, pageSender(9, SITE_URL));
    await flush(16);
    assert.ok(JSON.stringify(idx.streamed()).includes("HELD-OWNER-MARK"), "positive control: the held event from the owning tab was not ingested");
});

test("a held event from a covered tab gets the unapproved-origin refusal and is indexed nowhere and relayed nowhere", T, async () => {
    const held = await heldChatEvent("HELD-COVERED-MARK");
    const event = withHash(held, "aaaa0001");
    const bg = loadBackground({
        siteGate: true,
        config: { chatUrl: HOST, apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ...siteLists, [PRIVACY_KEY]: onTab([7]) },
        openTabs: [{ id: 7, windowId: 3, active: true, url: VAULT, title: TITLE }, { id: 9, windowId: 3, active: false, url: VAULT, title: TITLE }],
        session: { [PRIVACY_SESSION_KEY]: true },
        onFetch: async () => jsonResponse({}),
        onTabMessage: answerAdopt,
    });
    const idx = openIndex(bg);
    const panel7 = openPanel(bg, 7);
    await flush(16);
    const before7 = panel7.messages.length;
    const a = await bg.send({ type: "ML_SESSION_EVENT", event }, pageSender(7, VAULT));
    const b = await bg.send({ type: "ML_DEBUG_EVENT", event }, pageSender(7, VAULT));
    for (const [name, r] of [["ML_SESSION_EVENT", a], ["ML_DEBUG_EVENT", b]]) {
        assert.match(String(r?.error ?? ""), /^Refused: .* is not approved/, `${name}: a covered tab's held event answered ${JSON.stringify(r)?.slice(0, 160)}`);
    }
    await flush(16);
    const origin = new URL(VAULT).origin;
    const key = pageKey(origin, event.session.hash);
    assert.ok(!idx.rows().has(key), "a covered tab's held event indexed a session");
    assert.deepEqual(panel7.messages.slice(before7).filter((m) => m && "__mlDebug" in m), [], "a covered tab's held event was relayed to its panel");
    const late = openPanel(bg, 7);
    await flush(16);
    assert.ok(!JSON.stringify(late.messages).includes("HELD-COVERED-MARK") && !JSON.stringify(late.messages).includes(event.session.hash), "the ring replayed a covered tab's held event");
    // Positive control: the same held event from the uncovered tab on the same origin is indexed and relayed.
    const panel9 = openPanel(bg, 9);
    await flush(12);
    const before9 = panel9.messages.length;
    void bg.send({ type: "ML_DEBUG_EVENT", event }, pageSender(9, VAULT));
    await flush(16);
    assert.ok(idx.rows().has(key), `positive control: the uncovered tab's held event was not indexed (${[...idx.rows().keys()].join(",")})`);
    assert.ok(panel9.messages.slice(before9).some((m) => m && "__mlDebug" in m && JSON.stringify(m).includes("HELD-COVERED-MARK")), "positive control: the uncovered tab's held event was not relayed");
});
