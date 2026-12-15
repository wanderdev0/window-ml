// no-tab-page-url.test.mjs — with NO tab, the page a run was on may be SHOWN, but frees nothing and resolves nothing
// (docs/spec/TABLESS_RUN.md): a fetch of that page or its origin asks as a fetch of any other site does, and a relative
// or "current" source is not made absolute against it. A control with the tab still open keeps the pass.
//
// Each test is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`), the page
// played by `onTabMessage` and the model by `script`, one reply per model call. The run starts on tab 7 (SITE_URL) and
// is detached from it, so its stored page is SITE_URL while it has no tab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const SITE_URL = "https://site.example/page";
const OTHER_URL = "https://other.example/doc";
const HUD_URL = "chrome-extension://test/sidebar.html";
const PAGE = { url: "chrome-extension://test/sidebar/chat.html" };
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
const hudOn = (tabId) => ({ tab: { id: tabId, url: OTHER_URL }, url: HUD_URL, frameId: 1 });
const fetchUrl = (url, extra = {}) => ({ name: "fetch_url", args: { url, ...extra } });

/**
 * A worker-built run on tab 7 (SITE_URL), tab 8 open on OTHER_URL. Its first turn calls nothing.
 * @returns the worker, the run's hash, `script` (the model's next replies), `live()`, `port`, `siteRequests()` (every
 *  request the worker made to site.example), `cards(tool)` (the approval cards shown for `tool`, on the session channel
 *  or a tab), `results()` (what the model read back for each tool call of its last request)
 */
async function run() {
    const script = [];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [
            { id: 7, windowId: 3, active: false, url: SITE_URL, title: "Site" },
            { id: 8, windowId: 3, active: true, url: OTHER_URL, title: "Other" },
        ],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (/^https?:\/\/site\.example\//.test(call.url)) return { ok: true, status: 200, headers: new Map([["content-type", "text/plain"]]), text: async () => "site body", arrayBuffer: async () => new TextEncoder().encode("site body").buffer };
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return { result: "ran on the tab" };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit?.(8, { documentId: "doc-8", url: OTHER_URL });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 6 });
    port.send({ type: "events", sub: 1, hash });
    const live = () => bg.context.__mlRunStateForTest().controllers.includes(hash);
    const events = () => [
        ...port.messages.filter((m) => m.type === "stream" && m.message?.type === "event").map((m) => m.message.event),
        ...bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event),
    ];
    const cards = (tool) => [...new Map(events().filter((e) => e?.awaitingApproval && e.tool === tool).map((e) => [e.seq, e])).values()];
    const siteRequests = () => bg.calls.filter((c) => /^https?:\/\/site\.example\//.test(c.url)).map((c) => c.url);
    const results = () => (bg.calls.filter((c) => c.url.includes("/chat/completions")).at(-1)?.body.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));
    assert.ok(await until(() => !live() && bg.calls.some((c) => c.url.includes("/chat/completions"))), "the first turn settles");
    return { bg, hash, script, live, port, cards, siteRequests, results };
}

/** Detaches the run from tab 7 as the HUD's Detach does. */
async function detach(r) {
    assert.equal(JSON.stringify(await r.bg.send({ type: "DETACH_RUN", payload: { runId: r.hash } }, hudOn(7))), JSON.stringify({ data: true }));
}

/**
 * Sends a message the chat page's way and lets the turn run, DENYING every card it raises (each counted), so a call that
 * asks is never run and a call that runs unasked shows in `siteRequests`.
 */
async function turn(r, text = "go on", id = 1) {
    r.port.send({ type: "cmd", id, command: { type: "session.send", session: { runtime: "local", hash: r.hash }, text } });
    assert.ok(await until(() => r.port.messages.some((m) => m.type === "result" && m.id === id)), "the send is answered");
    assert.equal(r.port.messages.find((m) => m.type === "result" && m.id === id).result.ok, true, "the send starts a turn");
    const answered = new Set();
    let n = 100;
    const ended = await until(() => {
        for (const e of [...r.cards("fetch_url")]) {
            if (answered.has(e.seq)) continue;
            answered.add(e.seq);
            r.port.send({ type: "cmd", id: ++n, command: { type: "approval.answer", session: { runtime: "local", hash: r.hash }, seq: e.seq, decision: "deny" } });
        }
        return !r.live();
    }, 8000);
    assert.ok(ended, "the turn ends");
}

// --- FREES: with no tab, the page the run was on and its origin are not free ---

test("control, no tab: a fetch_url of a site the run never saw asks, and denied, fetches nothing", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("https://news.example/today"));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "a foreign fetch asks: the harness sees the card");
    assert.ok(!r.bg.calls.some((c) => c.url.startsWith("https://news.example/")), "denied, nothing was fetched");
});


test("no tab: a fetch_url of the page the run was on asks, as any site does, and nothing is fetched unasked", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl(SITE_URL));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "the fetch of the former page asked");
    assert.deepEqual([...r.siteRequests()], [], "denied, nothing was fetched");
});

test("no tab: a fetch_url of another path on the former page's origin asks, and nothing is fetched unasked", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("https://site.example/other"));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "the fetch of the former origin asked");
    assert.deepEqual([...r.siteRequests()], []);
});

test("control, with the tab open: a fetch_url of the page the run is on, and of its origin, runs without asking", T, async () => {
    const r = await run();
    r.script.push(fetchUrl(SITE_URL), fetchUrl("https://site.example/other"));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 0, "the page's own origin is free while the run is on it");
    assert.deepEqual([...r.siteRequests()], [SITE_URL, "https://site.example/other"]);
});

test("no tab: a CREDENTIALED fetch_url of the former page's origin asks, and nothing is fetched unasked", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("https://site.example/account", { credentials: true }));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 1, "a credentialed fetch of the former origin asked");
    assert.deepEqual([...r.siteRequests()], []);
});

// --- a relative spelling: with no tab it resolves against the former page as on main, and is judged as row 1 ---

test("no tab: a relative fetch_url resolves against the former page as on main, and asks as an absolute one does", T, async () => {
    const r = await run();
    await detach(r);
    r.script.push(fetchUrl("/secret"));
    await turn(r);
    const [card] = r.cards("fetch_url");
    assert.ok(card, "the relative fetch asked");
    assert.match(JSON.stringify(card), /site\.example\/secret/, "its card names where it resolved");
    assert.deepEqual([...r.siteRequests()], [], "denied, nothing was fetched");
});

test("control, with the tab open: a relative fetch_url resolves against the page the run is on, unasked", T, async () => {
    const r = await run();
    r.script.push(fetchUrl("/secret"));
    await turn(r);
    assert.equal(r.cards("fetch_url").length, 0);
    assert.deepEqual([...r.siteRequests()], ["https://site.example/secret"]);
});
