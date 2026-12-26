// page-event-covered-tab.test.mjs — a page's event that is indexed after its tab was covered names no page (docs/spec/PRIVACY_MODE.md, "Session rows").
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { PRIVACY_REFUSAL } from "../src/sw/sw-privacy.ts";

const { digestHold, jsonResponse, loadBackground, pageKey } = createRequire(import.meta.url)("./helpers");

const T = { timeout: 20000 };
const ORIGIN = "https://site.example", SITE = `${ORIGIN}/page`, OTHER = `${ORIGIN}/other`, OWN = "page0001", PARENT = "page0002", KEY = pageKey(ORIGIN, OWN);
const coverOf = (tab) => ({ all: false, tabs: [tab], urls: {}, pending: [] });
const page = { tab: { id: 7, url: SITE, title: "Site title" }, url: SITE, origin: ORIGIN, frameId: 0 };
const start = (hash, session = {}) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0, ...session }, task: "the page's own", model: "m", maxSteps: 5, config: null });
const turn = () => new Promise((r) => setTimeout(r, 0));
async function until(check, what) {
    for (const by = Date.now() + 5000; !(await check());) {
        if (Date.now() > by) assert.fail(`${what} never happened`);
        await turn();
    }
}

/** A worker with an approved page on tab 7, a DevTools panel of that tab, and an extension page reading the index. */
function world({ onModel, onAdopt, ...more } = {}) {
    const digests = digestHold();
    const bg = loadBackground({
        digests, siteGate: true, ...more,
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" },
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN], ml_site_agents: { [ORIGIN]: "always" }, ...more.local },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE, title: "Site title" }, { id: 8, windowId: 3, active: false, url: OTHER, title: "Other title" }],
        onFetch: onModel ?? (() => jsonResponse({ choices: [{ message: { content: "ok" } }] })),
        onTabMessage: async (tab, m) => {
            if (m.type === "ADOPT_RUN_NOW") { onAdopt?.(tab, bg); return { pageInfo: "" }; }
            return m.type === "RUN_TOOL_IN_PAGE" ? { result: m.payload.finish ? "" : "PAGE TEXT" } : undefined;
        },
    });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "sessions" });
    const panel = bg.connect("ml-devtools");
    panel.send({ type: "ml-devtools-init", tabId: 7 });
    /** Every row that was sent, oldest first. */
    const sent = () => port.messages.filter((m) => m.type === "index").flatMap(({ update: u }) => (u.type === "snapshot" ? u.sessions : u.type === "upsert" ? [u.session] : []));
    const has = (hash) => sent().some((s) => s.id.hash === hash);
    /** Cover the tab, and wait until the router refuses its page. */
    const cover = async () => {
        bg.setLocal({ privacyMode: coverOf(7) });
        await until(async () => /not approved/.test(String((await bg.send({ type: "GET_CONFIG", payload: {} }, page))?.error)), "the cover");
    };
    /** Give whatever is still on its way time to arrive, then read what a client and the panel were sent since `from`. */
    const after = async (from = 0) => { for (let i = 0; i < 30; i++) await turn(); return { rows: sent().slice(from), panel: panel.messages.filter((m) => "__mlDebug" in m) }; };
    return { bg, port, digests, sent, has, cover, after };
}
/** The page's own START_RUN, offering one page tool. */
const startRun = () => ({ type: "START_RUN", payload: { runId: OWN, task: "t", systemPrompt: "S", tools: [{ name: "pageInfo", description: "read", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }], model: "m", think: null, maxSteps: 3, surface: "off", autoApprovePython: false, autoApproveReadonly: false } });
const namesPage = (rows) => rows.filter((r) => r.page?.url || r.page?.title || r.currentPage);

for (const type of ["ML_DEBUG_EVENT", "ML_SESSION_EVENT"]) {
    for (const [what, event, input] of [
        ["its session's first event", start(OWN), `${ORIGIN}\n${OWN}`],
        ["a fork's first event", start(OWN, { forkOf: PARENT }), `${ORIGIN}\n${PARENT}`],
    ]) {
        test(`${type}: ${what}, indexed after its tab was covered, makes no row`, T, async () => {
            // guards: src/background.ts indexPageEvent
            const { bg, digests, cover, after } = world();
            digests.next((text) => text === input);
            void bg.send({ type, event }, page);
            await until(digests.held, "the event being on its way");
            await cover();
            digests.release();
            assert.deepEqual((await after()).rows, []);
        });
    }

    test(`${type}: the event that woke the worker, judged after its tab was covered, reaches no row and no panel`, T, async () => {
        // guards: src/background.ts route (ML_DEBUG_EVENT, ML_SESSION_EVENT)
        let go, asked = false;
        const slow = new Promise((r) => { go = r; });
        const holds = (keys) => { if (keys !== "ml_ends_withheld") return undefined; asked = true; return slow; };
        const { bg, cover, after } = world({ sessionFails: { hold: holds } });
        assert.ok(asked, "precondition: the worker's start is waiting");
        void bg.send({ type, event: start(OWN) }, page);
        for (let i = 0; i < 20; i++) await turn();
        await cover();
        go();
        assert.deepEqual(await after(), { rows: [], panel: [] });
    });

    test(`control, ${type}: the same events from a tab that is not covered make a row naming its page`, T, async () => {
        const { bg, digests, sent, has } = world();
        digests.next((text) => text === `${ORIGIN}\n${OWN}`);
        void bg.send({ type, event: start(OWN) }, page);
        await until(digests.held, "the event being on its way");
        digests.release();
        await until(() => has(KEY), "the page's row");
        assert.equal(sent().at(-1).page.url, SITE);
    });
}

test("a page's start, filed under its run after the tab was covered, names no page", T, async () => {
    // guards: src/sw/sw-sessions.ts refilePageStart, ingestSessionEvent
    const { bg, digests, sent, has, cover, after } = world();
    void bg.send({ type: "ML_SESSION_EVENT", event: start(OWN) }, page);
    await until(() => has(KEY), "the page's row");
    digests.next((text) => text === `${ORIGIN}\n${PARENT}`);
    void bg.send({ type: "ML_SESSION_EVENT", event: start(PARENT) }, page);
    await until(digests.held, "the next event being on its way");
    void bg.send(startRun(), page);
    for (let i = 0; i < 20; i++) await turn();
    await cover();
    const from = sent().length;
    digests.release();
    const { rows } = await after(from);
    assert.deepEqual(namesPage(rows), []);
    assert.ok(!has(pageKey(ORIGIN, PARENT)), "the other event was dropped");
});

test("a page tool of a run its page started, called after the tab was covered, answers the refusal and never reaches the page", T, async () => {
    // guards: src/sw/page-tool-route.ts (the delegate gate)
    const asked = [];
    let answer;
    const first = new Promise((r) => { answer = r; });
    const tool = { choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "pageInfo", arguments: "{}" } }] }, finish_reason: "tool_calls" }] };
    const onModel = async (call) => {
        if (!call.url.includes("/chat/completions")) return jsonResponse({});
        asked.push(structuredClone(call.body));
        if (asked.length > 1) return jsonResponse({ choices: [{ message: { content: "ok" } }] });
        await first;
        return jsonResponse(tool);
    };
    const { bg, cover } = world({ onModel });
    void bg.send(startRun(), page);
    await until(() => asked.length === 1, "the run's first model call");
    await cover();
    answer();
    await until(() => asked.length === 2, "the call after the tool");
    const read = asked[1].messages.filter((m) => m.role === "tool").at(-1).content;
    assert.ok(read.startsWith(PRIVACY_REFUSAL), read);
    assert.ok(!bg.tabMessages.some(([, m]) => m.type === "RUN_TOOL_IN_PAGE" && !m.payload.finish), "the tool reached the page");
});

for (const held of [true, false]) test(`a run ${held ? "this worker holds, " : ""}resumed onto a tab covered on the way names no page`, T, async () => {
    // guards: src/sw/sw-sessions.ts noteResumed (a saved run no worker holds)
    // pin: a run this worker holds is on the tab before the note, so the switch's own pass hides its row
    const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
    const indexedDB = new IDBFactory();
    let adopted = false, from = null, w;
    const more = {
        indexedDB,
        onAdopt: (tab) => { adopted ||= tab === 8; },
        // Asked last, once the tab has taken the run.
        pyHeld: () => { if (adopted && from == null) { from = w.sent().length; w.bg.setLocal({ privacyMode: coverOf(8) }); } return true; },
    };
    w = world(more);
    const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "t", surface: "hud", maxSteps: 3 }, { keep: true });
    const row = () => w.sent().filter((s) => s.id.hash === hash).at(-1);
    await until(() => row()?.status === "done" && row().saved, "the kept run's end");
    if (held) w.bg.closeTab(7);
    await new Promise((r) => setTimeout(r, 300));   // the store's write
    if (!held) {
        const local = structuredClone(w.bg.localStore);
        for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
        w = world({ ...more, local, session: structuredClone(w.bg.sessionStore) });
        await until(row, "the saved row");
    }
    await w.after();
    w.port.send({ type: "cmd", id: 1, command: { type: "session.resume", runtime: "local", session: { runtime: "local", hash }, target: { kind: "tab", tabId: 8 } } });
    await until(() => w.port.messages.some((m) => m.type === "result" && m.id === 1), "the resume's answer");
    const { rows } = await w.after(from ?? 0);
    const res = w.port.messages.find((m) => m.type === "result" && m.id === 1).result;
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.ok(from != null, "precondition: the tab was covered on the way");
    assert.deepEqual(namesPage(rows), []);
    assert.equal(row().page.tabId, 8);
});
