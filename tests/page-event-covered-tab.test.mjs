// page-event-covered-tab.test.mjs — a page's event that is indexed after its tab was covered names no page (docs/spec/PRIVACY_MODE.md, "Session rows").
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { PRIVACY_REFUSAL } from "../src/sw/sw-privacy.ts";

const { digestHold, jsonResponse, loadBackground, pageKey, runIdOf } = createRequire(import.meta.url)("./helpers");
const INTRUDER = runIdOf("intruder");

const T = { timeout: 20000 };
const ORIGIN = "https://site.example", SITE = `${ORIGIN}/page`, OTHER = `${ORIGIN}/other`, OWN = runIdOf("page0001"), PARENT = runIdOf("page0002"), KEY = pageKey(ORIGIN, OWN);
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
    /** Open a DevTools panel of tab 7: what it was sent, the replay of what came before it included. */
    const openPanel = () => {
        const panel = bg.connect("ml-devtools");
        panel.send({ type: "ml-devtools-init", tabId: 7 });
        return () => panel.messages.flatMap((m) => ("__mlDebug" in m ? [m.__mlDebug] : (m.replay ?? [])));
    };
    const inPanel = openPanel();
    /** Every row that was sent, oldest first. */
    const sent = () => port.messages.filter((m) => m.type === "index").flatMap(({ update: u }) => (u.type === "snapshot" ? u.sessions : u.type === "upsert" ? [u.session] : []));
    const has = (hash) => sent().some((s) => s.id.hash === hash);
    /** Cover the tab, and wait until the router refuses its page. */
    const cover = async () => {
        bg.setLocal({ privacyMode: coverOf(7) });
        await until(async () => /not approved/.test(String((await bg.send({ type: "GET_CONFIG", payload: {} }, page))?.error)), "the cover");
    };
    /** Give whatever is still on its way time to arrive, then read what a client and the panel were sent since `from`. */
    const after = async (from = 0) => { for (let i = 0; i < 30; i++) await turn(); return { rows: sent().slice(from), panel: inPanel() }; };
    return { bg, port, digests, sent, has, cover, after, inPanel, openPanel };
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

/** A run its page starts, its tab covered while the start waits; settled. */
async function coveredOnTheWay({ live = false } = {}) {
    let answer;
    const first = new Promise((r) => { answer = r; });
    const w = world({ onModel: async (call) => { if (live && call.url.includes("/chat/completions")) await first; return jsonResponse({ choices: [{ message: { content: "ok" } }] }); } });
    void w.bg.send({ type: "ML_SESSION_EVENT", event: start(OWN) }, page);
    await until(() => w.has(KEY), "the page's row");
    w.digests.next((text) => text === `${ORIGIN}\n${PARENT}`);
    void w.bg.send({ type: "ML_SESSION_EVENT", event: start(PARENT) }, page);
    await until(w.digests.held, "the next event being on its way");
    void w.bg.send(startRun(), page);
    for (let i = 0; i < 20; i++) await turn();
    await w.cover();
    const from = w.sent().length, messages = w.bg.tabMessages.length;
    w.digests.release();
    await until(() => w.inPanel().some((e) => e.kind === (live ? "agent" : "agent-result")), live ? "the run's start" : "the run's end");
    return { ...w, answer, rows: (await w.after(from)).rows, toPage: () => w.bg.tabMessages.slice(messages).filter(([, m]) => m.type === "ML_DEBUG_TO_PAGE").map(([, m]) => m.event) };
}
/** The run's own start among `events`, which must be there once and hold no address or title anywhere. */
function startNamesNoPage(events) {
    const own = events.filter((e) => e.kind === "agent" && e.id === OWN && e.config);
    assert.equal(own.length, 1, "the run's start is there");
    assert.doesNotMatch(JSON.stringify(events.filter((e) => e.config || e.kind !== "agent")), /site\.example\/page|Site title/);
}

test("a page's start, filed under its run after the tab was covered, names no page", T, async () => {
    // guards: src/sw/sw-sessions.ts refilePageStart; src/sw/sw-run-host.ts startEvent
    const { rows, has } = await coveredOnTheWay();
    assert.ok(rows.some((r) => r.id.hash === OWN), "the run has a row");
    assert.deepEqual(namesPage(rows), []);
    assert.ok(!has(pageKey(ORIGIN, PARENT)), "the other event was dropped");
});

test("the start of a run on a tab covered on the way names no page in the tab's open panel", T, async () => {
    // guards: src/sw/sw-run-host.ts startEvent
    startNamesNoPage((await coveredOnTheWay()).inPanel());
});

test("the start of a run on a tab covered on the way names no page in a panel opened later", T, async () => {
    // guards: src/sw/sw-run-host.ts startEvent
    startNamesNoPage((await coveredOnTheWay()).openPanel()());
});

test("the start of a run on a tab covered on the way names no page in the history a new document's card is sent", T, async () => {
    // guards: src/sw/sw-run-host.ts startEvent
    const { bg, toPage, answer } = await coveredOnTheWay({ live: true });
    const before = toPage().length;
    void bg.send({ type: "SHELL_LISTENING" }, { ...page, documentId: "doc-new" });
    await until(() => toPage().length > before, "the history");
    startNamesNoPage(toPage().slice(before));
    answer();
});

test("the start of a run taken up again by a new worker on a covered tab names no page on any surface", T, async () => {
    // guards: src/sw/sw-run-host.ts startEvent
    const payload = { ...startRun().payload, surface: "devtools", crossPage: true, rebuild: { tools: ["pageInfo"] }, pageUrl: SITE, pageTitle: "Site title" };
    const local = { privacyMode: coverOf(7), [`ml_bgrun_${OWN}`]: { version: "9.9.9", ts: Date.now(), tabId: 7, messages: [{ role: "user", content: "t" }], p: payload } };
    const { bg, sent, inPanel, openPanel } = world({ local, manifestVersion: "9.9.9" });
    await bg.send({ type: "CONTENT_READY", payload: {} }, page);
    void bg.send({ type: "RUN_READOPTED", payload: { runId: OWN } }, page);
    await until(() => inPanel().some((e) => e.kind === "agent-result"), "the run's end");
    startNamesNoPage(inPanel());
    startNamesNoPage(openPanel()());
    assert.deepEqual(namesPage(sent()), []);
});

test("a run's first turn, its tab covered at any step before the start, gives the model no page", T, async () => {
    // guards: src/sw/sw-run-host.ts hostScrubbed
    // The tab reads and the write of who built the run, each in turn: the tab is covered as that one arrives. The input
    // scrub's wait comes after them and is not a step here.
    let covered = 0;
    for (let at = 1, reached = true; reached; at++) {
        reached = false;
        let n = 0, w, on = false;
        const bodies = [];
        const step = () => {
            if (!on || ++n !== at || w.inPanel().some((e) => e.kind === "agent")) return;
            reached = true;
            w.bg.setLocal({ privacyMode: coverOf(7) });
        };
        w = world({ onTabsGet: step, sessionFails: { set: (obj) => { if ("ml_pagebuilt" in obj) step(); return false; } }, onModel: (call) => { bodies.push(JSON.stringify(call.body)); return jsonResponse({ choices: [{ message: { content: "ok" } }] }); } });
        await w.after();
        on = true;
        await w.bg.send(startRun(), page);
        if (!reached || !bodies.length) continue;
        covered++;
        assert.doesNotMatch(bodies.join("\n"), /site\.example\/page|Site title/, `the model reads the page (step ${at})`);
        startNamesNoPage(w.inPanel());
    }
    assert.ok(covered, "no run started under the cover");
});

for (const [type, payload, gesture] of [["START_RUN", { ...startRun().payload, runId: INTRUDER }], ["REQUEST_ACCESS", { level: "self-approve" }, true]]) {
    test(`${type}: a note about a covered tab names no site`, T, async () => {
        // guards: src/sw/sw-start-approval.ts recordNotStarted
        // One site a step: the note is said once a minute for each.
        const sites = Array.from({ length: 60 }, (_, i) => `https://step${i}.example`);
        let answer;
        const first = new Promise((r) => { answer = r; });
        const w = world({
            local: { ml_site_always: [ORIGIN, ...sites] },
            onModel: async (call) => { if (call.url.includes("/chat/completions")) await first; return jsonResponse({ choices: [{ message: { content: "ok" } }] }); },
        });
        void w.bg.send(startRun(), { ...page, documentId: "doc-1" });
        await until(() => w.inPanel().some((e) => e.kind === "agent" && e.config), "the run's start");
        const notes = () => w.inPanel().filter((e) => e.kind === "agent-note" && e.id === OWN);
        let covered = 0, open = 0;
        for (const [i, site] of sites.entries()) {
            w.bg.commit(7, { documentId: `doc-r${i}`, url: `${site}/reached` });
            const before = notes().length;
            const sent = w.bg.send({ type, payload, gesture }, { tab: { ...page.tab, url: `${site}/reached` }, url: `${site}/reached`, origin: site, frameId: 0, documentId: `doc-r${i}` });
            for (let n = 0; n < i; n++) await null;
            const early = notes().length > before;
            w.bg.setLocal({ privacyMode: coverOf(7) });
            await sent;
            await turn();
            const said = notes().slice(before);
            if (said.length && early) { open++; assert.equal(said[0].site, site, "a tab that is not covered: the note names the site"); }
            else if (said.length) { covered++; assert.doesNotMatch(JSON.stringify(said), /step\d+\.example/, `the note names the site (step ${i})`); }
            w.bg.setLocal({ privacyMode: { all: false, tabs: [], urls: {}, pending: [] } });
            await turn();
        }
        assert.ok(covered, "no note was said under the cover");
        assert.ok(open, "no note was said before the cover");
        answer();
    });
}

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

/** A saved session's record, as the browser's own store holds it. */
const storedRow = (idb, hash) => new Promise((resolve, reject) => {
    const open = idb.open("ml-saved-sessions");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
        const req = open.result.transaction("sessions", "readonly").objectStore("sessions").get(hash);
        req.onsuccess = () => { open.result.close(); resolve(req.result); };
        req.onerror = () => { open.result.close(); reject(req.error); };
    };
});

for (const held of [true, false]) test(`a run ${held ? "this worker holds, " : ""}resumed onto a tab covered on the way names no page`, T, async () => {
    // guards: src/sw/sw-sessions.ts noteResumed (a saved run no worker holds): the rows sent, the recorded note, the saved row
    // pin: the rows sent of a run this worker holds; it is on the tab before the note, so the switch's own pass hides them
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
    w.port.send({ type: "events", sub: 1, hash });
    const notes = () => w.port.messages.filter((m) => m.type === "stream" && m.message.type === "event" && m.message.event.kind === "session-resumed").map((m) => m.message.event);
    await until(() => notes().length, "the recorded note");
    assert.ok(!JSON.stringify(notes()).includes(OTHER), "the recorded event holds the address");
    const stored = async () => (await storedRow(indexedDB, hash))?.summary?.page;
    await until(async () => (await stored())?.tabId === 8, "the saved row's tab");
    assert.equal((await stored()).url, "", "the saved row holds the address");
});
