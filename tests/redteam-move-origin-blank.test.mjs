// redteam-move-origin-blank.test.mjs — a session resumed with a `blank` target opens its own tab, and that address
// redirects to another origin before the page is ready. The rule: a session moves only to the site its person asked
// for it on; if the tab is on another origin when the move is made, nothing of the run is written there (no grant, no
// stored page, no tab) and the person is told. The row asks which origin the run holds on its next turn, what its
// stored page is, and whether the person is told.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 30000 };
const SITE_URL = "https://site.example/page";       // the address the person asked for
const ASKED_ORIGIN = "https://site.example";
const THIRD = "https://other.example/doc";          // where the opened tab redirects before the page is ready
const THIRD_ORIGIN = "https://other.example";
const VAULT = "https://vault.test/secret?token=T0K3N";
const PAGE = { url: "chrome-extension://test/chat.html" };
const HUD_URL = "chrome-extension://test/sidebar.html";
const OTHER_SITE_TEXT = "The tab went to another site before the session arrived, so the session was not moved. Bring it here again if you want it on this site.";
const SITE_LISTS = { ml_site_schema: 2, ml_site_always: ["https://vault.test", ASKED_ORIGIN, THIRD_ORIGIN], ml_site_agents: { "https://vault.test": "always" } };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await tick(); };
const ofSession = (hash) => ({ runtime: "local", hash });

function world({ tabs, script = [], indexedDB, local = {}, session = { privacyModeSession: true }, openCreated = true } = {}) {
    let bg;
    bg = loadBackground({
        siteGate: true,
        ...(indexedDB ? { indexedDB } : {}),
        openCreated,
        config: CONFIG,
        local: { ...SITE_LISTS, ...local },
        session,
        openTabs: tabs,
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (tabId, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) {
                const url = tabs.find((t) => t.id === tabId)?.url;
                void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, { tab: { id: tabId, url }, url: HUD_URL, frameId: 1 });
            }
            if (!tabs.some((t) => t.id === tabId)) throw new Error("Could not establish connection. Receiving end does not exist.");
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload ?? {};
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry || p.geometry) return { result: "" };
            return { result: "PAGE-SECRET" };
        },
    });
    for (const t of tabs) bg.commit(t.id, { documentId: `doc-${t.id}`, url: t.url });
    const state = () => bg.context.__mlRunStateForTest();
    const ended = (run) => !state().controllers.includes(run) && !state().starting.includes(run);
    const modelCalls = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const sentTo = (tabId, type) => bg.tabMessages.filter(([t, m]) => t === tabId && m?.type === type);
    const pageCallsTo = (tabId) => bg.tabMessages.filter(([t, m]) => t === tabId && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name && !m.payload.finish && !m.payload.precheck && !m.payload.readonlyTry && !m.payload.renderOnly && !m.payload.geometry);
    return { bg, state, ended, modelCalls, sentTo, pageCallsTo, script };
}

async function command(bg, c) {
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "cmd", id: 1, command: c });
    assert.ok(await until(() => port.messages.some((m) => m.id === 1 && m.type !== "index")), `${c.type} is answered`);
    return port.messages.find((m) => m.id === 1 && m.type !== "index").result;
}

/** A kept session settled on tab 7 (its history stored). */
async function keptRun() {
    const indexedDB = new IDBFactory();
    const tabs = [{ id: 7, windowId: 3, active: true, url: VAULT, title: "Vault" }];
    const w = world({ tabs, indexedDB });
    const r = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 }, { keep: true });
    const hash = r.hash;
    assert.ok(await until(() => w.bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash) && w.ended(hash)), "the first turn settles");
    assert.ok(await storedRow(indexedDB, hash), "the saved session is in the store before the second worker reads it");
    await new Promise((res) => setTimeout(res, 300));
    return { w, hash, indexedDB };
}

/** The stored row of a saved session, once the worker has written it (tests/redteam-note-text.test.mjs `storedRow`). */
async function storedRow(idb, hash, tries = 100) {
    for (let i = 0; i < tries; i++) {
        if ((await idb.databases()).some((d) => d.name === "ml-saved-sessions")) {
            const row = await new Promise((resolve, reject) => {
                const open = idb.open("ml-saved-sessions");
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result;
                    if (!db.objectStoreNames.contains("sessions")) { db.close(); resolve(null); return; }
                    const req = db.transaction("sessions", "readonly").objectStore("sessions").get(hash);
                    req.onsuccess = () => { db.close(); resolve(req.result ?? null); };
                    req.onerror = () => { db.close(); reject(req.error); };
                };
            });
            if (row) return row;
        }
        await new Promise((r) => setTimeout(r, 50));
    }
    return null;
}

/** A second worker over the first's storage with its memory gone (an eviction): the saved session is not held by any run. */
async function evicted({ w, hash, indexedDB }, opts = {}) {
    const local = structuredClone(w.bg.localStore);
    for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    const tabs = [
        { id: 8, windowId: 3, active: false, url: THIRD, title: "Other" },
        { id: 9, windowId: 3, active: false, url: SITE_URL, title: "Site" },
    ];
    const next = world({ tabs, indexedDB, local, session: { ...structuredClone(w.bg.sessionStore), privacyModeSession: true }, ...opts });
    const port = next.bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    assert.ok(await until(() => port.messages.some((m) => m.type === "index" && JSON.stringify(m).includes(hash))), `the new worker lists the saved session; port types=${JSON.stringify(port.messages.map((m) => m.type))} local=${JSON.stringify(Object.keys(next.bg.localStore))}`);
    return { next, tabs };
}

test("a session resumed with a blank target whose opened tab redirects to another origin before the page is ready does not hold on that origin, and the person is told", T, async () => {
    const first = await keptRun();
    const { next, tabs } = await evicted(first);
    const created = [];
    // The opened tab redirects while the page is loading: by the time `window.ml` is probed ready, the tab is at THIRD.
    const observed = { originBeforeReady: null, adoptSent: 0, snapshot: null, fetchCards: { third: [], asked: [] } };
    const probeResults = [];
    const realExec = next.bg.context.chrome.scripting.executeScript;
    next.bg.context.chrome.scripting.executeScript = async (injection) => {
        if (injection.world === "MAIN" && injection.func) {
            if (!probeResults.length) {
                // The address the resume asked for is the one tab create got; then it redirects, before ready.
                const id = created[0] ?? 4243;
                const t = tabs.find((x) => x.id === id);
                if (t) { t.url = THIRD; t.title = "Other"; }
                next.bg.commit(id, { documentId: "doc-redirected", url: THIRD });
                observed.originBeforeReady = tabs.find((x) => x.id === id)?.url;
            }
            probeResults.push(1);
            return [{ frameId: 0, result: true }];
        }
        return realExec(injection);
    };
    const realCreate = next.bg.context.chrome.tabs.create;
    next.bg.context.chrome.tabs.create = async (props) => {
        const r = await realCreate(props);
        created.push(r.id);
        return r;
    };
    if (!next.bg.context.chrome.webNavigation.onErrorOccurred) next.bg.context.chrome.webNavigation.onErrorOccurred = { addListener: () => {}, removeListener: () => {} };
    const port = next.bg.connect("ml-sessions", PAGE);
    port.send({ type: "events", sub: 1, hash: first.hash });
    await flush(10);
    const res = await command(next.bg, { type: "session.resume", session: ofSession(first.hash), target: { kind: "blank", url: SITE_URL } });
    await flush(20);
    const openedId = created[0];
    observed.adoptSent = openedId ? next.sentTo(openedId, "ADOPT_RUN_NOW").length : 0;

    // What does the run hold, and what is its stored page, on its next turn?
    const fetchCards = () => next.bg.tabMessages.map(([, m]) => m).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.awaitingApproval && m.event.tool === "fetch_url").map((m) => m.event.arguments?.url);
    const nextTurn = async (step) => {
        const before = next.modelCalls().length;
        next.script.push(step);
        await next.bg.context.__mlUserRunActionForTest(first.hash, "send", { text: "go on", surface: "hud" });
        assert.ok(await until(() => next.ended(first.hash) && next.modelCalls().length > before), "the next turn ends");
        await flush(10);
        assert.ok(next.modelCalls().length > before, "the model was asked");
    };
    if (res?.ok) {
        let seen = fetchCards().length;
        await nextTurn({ name: "fetch_url", args: { url: `${THIRD_ORIGIN}/api` } });
        observed.fetchCards.third = fetchCards().slice(seen); seen = fetchCards().length;
        await nextTurn({ name: "fetch_url", args: { url: `${ASKED_ORIGIN}/api` } });
        observed.fetchCards.asked = fetchCards().slice(seen);
        const snap = next.bg.localStore[`ml_bgrun_${first.hash}`];
        observed.snapshot = snap?.p ? { pageOrigin: snap.p.pageOrigin, pageUrl: snap.p.pageUrl, pageTitle: snap.p.pageTitle } : null;
    }
    // THE RULE: the tab was on another origin when the move was made; nothing of the run is written there, and the person is told.
    assert.equal(observed.originBeforeReady, THIRD, "setup: the opened tab redirects before the page is ready");
    if (res?.ok) {
        assert.equal(observed.adoptSent, 0, "the redirected tab was sent the run's tools: the run was placed on an origin the person did not ask for");
        if (observed.snapshot) assert.equal(observed.snapshot.pageOrigin, ASKED_ORIGIN, `the run's stored page is on the redirected origin: ${JSON.stringify(observed.snapshot)}`);
        assert.deepEqual(observed.fetchCards.third, [`${THIRD_ORIGIN}/api`], "the redirected origin was granted as the run's own (its fetch raised no card)");
        assert.deepEqual(observed.fetchCards.asked, [], "the site the person asked for was not the run's own (its fetch raised a card)");
        assert.ok(!next.state().bgRuns.includes(first.hash), "the run is held on the redirected tab");
    } else {
        assert.match(res?.error?.message ?? "", new RegExp(OTHER_SITE_TEXT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `the person was not told in the move's words: ${JSON.stringify(res)}`);
    }
});
