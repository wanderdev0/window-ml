// page-session-origin.test.mjs — a page's origin is the one the browser reports: an `origin` a page writes into a
// session event or a steer is never read, and a run id another origin holds reads the one refusal even after the index
// has dropped its row (docs/dev/state.md, "One refusal").
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { WORKER_RUN_REFUSED } from "../src/sw/page-session-map.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey } = require("./helpers");

// The debug relays never call sendResponse, so their `bg.send` never settles: never await one.
const T = { timeout: 20000 };
const A = "https://alpha.test", B = "https://beta.test";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const lists = { ml_site_schema: 2, ml_site_always: [A, B], ml_site_agents: { [A]: "always", [B]: "always" } };
const TABS = [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }, { id: 9, url: `${A}/`, title: "A2" }];
const PAGE = { url: "chrome-extension://test/chat.html" };
const TOOLS = [{ name: "pageInfo", description: "read", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }];
const pageOf = (id, origin) => ({ tab: { id, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 });
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(fn, cap = 400) { for (let i = 0; i < cap && !(await fn()); i++) await tick(); return fn(); }
const state = (bg) => bg.context.__mlRunStateForTest();
const live = (bg, runId) => state(bg).controllers.includes(runId);
const indexed = (bg, id) => state(bg).sessions.includes(id);
const pageEv = (kind, hash, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const startEv = (hash, over = {}) => pageEv("agent", hash, { task: "t", model: "m", maxSteps: 3, config: null, ...over });
const startReq = (runId) => ({ type: "START_RUN", payload: { runId, task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off", autoApprovePython: false, autoApproveReadonly: false } });
/** The say events the worker showed a tab (`pageInject` fans each to the page's own UI). */
const says = (bg) => bg.tabMessages.map(([, m]) => m).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && /say$/.test(m.event?.kind ?? "")).map((m) => m.event);

/** The index as an extension page reads it over the `ml-sessions` port, by id. */
function indexRows(bg) {
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    return () => {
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
}

/** Origin A's page on tab 7 starts run `runId`; its first model call is held, so the run is live when a row acts. */
async function livePageRun(runId) {
    let release;
    const held = new Promise((r) => { release = r; });
    let first = true;
    const bodies = [];
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists }, openTabs: TABS,
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            bodies.push(JSON.stringify(call.body ?? ""));
            if (first) { first = false; await held; }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async () => undefined,
    });
    const done = bg.send(startReq(runId), pageOf(7, A));
    assert.ok(await until(() => live(bg, runId)), "the page's run is live");
    return { bg, bodies, finish: async () => { release(); await done.catch(() => undefined); } };
}

// --- the origin is the sender's, never the payload's ---

test("a page's session event is filed under the sender's origin, whatever origin the event or the message names", T, async () => {
    const bg = loadBackground({ siteGate: true, config, local: { ...lists }, openTabs: TABS });
    const rows = indexRows(bg);
    // Both relays reach indexPageEvent (background.ts), and both carry a forged origin, on the event and on the message.
    void bg.send({ type: "ML_SESSION_EVENT", origin: B, event: startEv("forged01", { origin: B }) }, pageOf(7, A));
    void bg.send({ type: "ML_DEBUG_EVENT", origin: B, event: pageEv("chat", "forged02", { origin: B, request: { model: "m", messages: [{ role: "user", content: "hi" }] } }) }, pageOf(7, A));
    await until(() => rows().has(pageKey(A, "forged01")) && rows().has(pageKey(A, "forged02")));
    for (const h of ["forged01", "forged02"]) {
        assert.ok(rows().has(pageKey(A, h)), `${h} is filed under the sender's key`);
        assert.equal(rows().has(pageKey(B, h)), false, `${h} was filed under the origin its payload named`);
        assert.equal(rows().has(h), false, `${h} was filed under its raw name`);
    }
    // Positive control: the origin the payload named files under its own key when it is the sender.
    void bg.send({ type: "ML_SESSION_EVENT", event: startEv("forged01") }, pageOf(8, B));
    assert.ok(await until(() => rows().has(pageKey(B, "forged01"))), "positive control: B's own event is filed under B's key");
});

test("a steer's payload origin is never read as its site: the next origin's page naming the previous one is refused byte-equal with an unknown id, and queues nothing", T, async () => {
    const r = await livePageRun("steerorg1");
    // A steer's `origin` is a PromptOrigin (where a message was typed, contract-messages.ts), an object. The object form
    // passes the payload check and reaches pageInject, which must take the site from the sender alone.
    const typed = { surface: "panel" };
    // Positive control, before the navigation: A's own page steers with that field, and the steer is taken as A's.
    const own = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: "steerorg1", text: "OWN STEER", origin: typed } }, pageOf(7, A));
    assert.equal(JSON.stringify(own), JSON.stringify({ data: true }), `positive control: the run's own page could not steer it: ${JSON.stringify(own)}`);
    assert.equal(says(r.bg).find((e) => String(e.text).includes("OWN STEER"))?.site, A, "the steer is shown as the sender's");
    r.bg.commit(7, { documentId: "doc-b", url: `${B}/` });
    await tick();
    const ask = (runId, origin) => r.bg.send({ type: "INJECT_MESSAGE", origin: A, payload: { runId, text: "FORGED STEER", origin } }, pageOf(7, B));
    // The object form from the next origin's page: the plain `{ data: false }`, byte-equal with an unknown id's.
    const forged = await ask("steerorg1", typed);
    assert.equal(JSON.stringify(forged), JSON.stringify({ data: false }), `the next origin's page steered A's run: ${JSON.stringify(forged)}`);
    assert.equal(JSON.stringify(forged), JSON.stringify(await ask("deadbeef02", typed)), "byte-equal with an unknown id's answer");
    // A site named as a string is refused by the payload check before any id is looked at: the same answer for both ids.
    const named = await ask("steerorg1", A);
    assert.match(named?.error ?? "", /origin must be an object/, `a string origin reached pageInject: ${JSON.stringify(named)}`);
    assert.equal(JSON.stringify(named), JSON.stringify(await ask("deadbeef02", A)), "the shape refusal says nothing about the id");
    await r.finish();
    await until(() => !live(r.bg, "steerorg1"));
    assert.equal(says(r.bg).some((e) => String(e.text).includes("FORGED STEER")), false, "the forged steer was shown");
    assert.equal(r.bodies.some((b) => b.includes("FORGED STEER")), false, "the forged steer reached the model");
});

// --- another origin's run id after its index row is gone ---
// pageMayClaim (sw-sessions.ts) refuses an id whose index row is another origin's. The index forgets unsaved rows past
// its cap, oldest first, and a page can fill it with its own sessions; the run itself stays live. The per-tab check in
// the START path (sw-run-host.ts) is then the gate, and it must give the one refusal too, or "belongs to another tab"
// tells the flooding page the id is live.

test("another origin's START_RUN under a live run id whose index row a flood dropped reads the one refusal", T, async () => {
    const r = await livePageRun("floodrun1");
    assert.ok(indexed(r.bg, "floodrun1"), "the run has its index row");
    for (let i = 0; i < 301; i++) void r.bg.send({ type: "ML_SESSION_EVENT", event: startEv(`flood${String(i).padStart(4, "0")}`) }, pageOf(8, B));
    assert.ok(await until(() => !indexed(r.bg, "floodrun1"), 5000), "precondition: B's own sessions pushed A's run's row out of the index");
    assert.ok(live(r.bg, "floodrun1"), "precondition: A's run is still live on tab 7");
    const got = await r.bg.send(startReq("floodrun1"), pageOf(8, B));
    assert.equal(got?.error, WORKER_RUN_REFUSED, `another origin learned where the run is: ${JSON.stringify(got)}`);
    // The same origin on another tab still reads the older per-tab text: the holder is told from the approval record.
    const mine = await r.bg.send(startReq("floodrun1"), pageOf(9, A));
    assert.match(mine?.error ?? "", /belongs to another tab/, `A's own page on another tab: ${JSON.stringify(mine)}`);
    assert.ok(live(r.bg, "floodrun1"), "A's run is untouched");
    await r.finish();
});
