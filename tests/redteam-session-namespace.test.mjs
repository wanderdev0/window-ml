// redteam-session-namespace.test.mjs — the session hash a PAGE names is its own origin's: SAVE_SESSION and
// GET_SESSION (background.ts, both in HANDLE_MAP) must never read or replace a record another origin's page or a
// person's session wrote; a page-supplied hash must not leave the `ml_session_` chat-record family; and the session
// index, a page's run, its fork claim and its cancel must stay the origin's that started them, on that tab.
//
// Failing first on the page session namespace finding (SAVE_SESSION/GET_SESSION accept any page's hash). Each row
// states what a hostile page must NOT get from an approved origin and is red on a head that has no origin in the key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { loadBackground } = require("./helpers");

const T = { timeout: 10000 };
const A = "https://alpha.test", B = "https://beta.test";
const EXT = { url: "chrome-extension://test/sidebar.html" };
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const lists = { ml_site_schema: 2, ml_site_always: [A, B], ml_site_agents: { [A]: "always", [B]: "always" } };
const pageOf = (id, origin) => ({ tab: { id, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 });
const pageA = (id = 7) => pageOf(id, A);
const pageB = (id = 8) => pageOf(id, B);

const bgAt = (local = lists) => loadBackground({
    siteGate: true,
    config,
    local: { ...local },
    openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
});

const chat = (hash, text, save = true) => ({ hash, messages: [{ role: "user", content: text }, { role: "assistant", content: `re: ${text}` }], model: "m", save });
const send = (bg, msg, sender) => bg.send(msg, sender);
// A record read back out of the vm's storage has that realm's prototypes, so compare the values as JSON, not by identity.
const sameJson = (actual, expected, msg) => assert.deepEqual(JSON.parse(JSON.stringify(actual ?? null)), expected, msg);

// --- a page's session hash never reaches another origin's record ------------------------------------------------

test("an approved page cannot read another approved origin's saved session by its hash", T, async () => {
    const bg = bgAt();
    const secret = chat("bbbb0001", "B-SECRET");
    assert.equal((await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0001", session: secret } }, pageB()))?.data, true);
    const r = await send(bg, { type: "GET_SESSION", payload: { hash: "bbbb0001" } }, pageA());
    assert.equal(r?.data ?? null, null, `origin A read origin B's session: ${JSON.stringify(r?.data)?.slice(0, 120)}`);
});

test("an approved page cannot overwrite another approved origin's saved session", T, async () => {
    const bg = bgAt();
    const secret = chat("bbbb0002", "B-SECRET");
    assert.equal((await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0002", session: secret } }, pageB()))?.data, true);
    const attack = chat("bbbb0002", "A-WROTE-THIS");
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0002", session: attack } }, pageA());
    sameJson(bg.localStore.ml_session_bbbb0002, secret, "origin A replaced origin B's record");
});

test("a shorter history written by one origin does not cut another origin's record", T, async () => {
    const bg = bgAt();
    const long = chat("bbbb0003", "B-SECRET");
    long.messages.push({ role: "user", content: "second" }, { role: "assistant", content: "third" });
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0003", session: long } }, pageB());
    const short = chat("bbbb0003", "x");
    short.messages = [{ role: "user", content: "x" }];
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0003", session: short } }, pageA());
    assert.equal(bg.localStore.ml_session_bbbb0003?.messages?.length, 3, "origin A's shorter history cut origin B's record");
});

test("a page cannot read or replace a session the person saved", T, async () => {
    const bg = bgAt();
    const mine = chat("pppp0001", "PERSON-SECRET");
    assert.equal((await send(bg, { type: "SAVE_SESSION", payload: { hash: "pppp0001", session: mine } }, EXT))?.data, true);
    const read = await send(bg, { type: "GET_SESSION", payload: { hash: "pppp0001" } }, pageA());
    assert.equal(read?.data ?? null, null, `a page read the person's saved session: ${JSON.stringify(read?.data)?.slice(0, 120)}`);
    const attack = chat("pppp0001", "PAGE-WROTE-THIS");
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "pppp0001", session: attack } }, pageA());
    sameJson(bg.localStore.ml_session_pppp0001, mine, "a page replaced the person's saved session");
});

test("the same hash from two origins gives each origin its own record", T, async () => {
    const bg = bgAt();
    const aSide = chat("ssss0001", "A-SIDE");
    const bSide = chat("ssss0001", "B-SIDE");
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "ssss0001", session: aSide } }, pageA());
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "ssss0001", session: bSide } }, pageB());
    const readA = await send(bg, { type: "GET_SESSION", payload: { hash: "ssss0001" } }, pageA());
    sameJson(readA?.data, aSide, "origin A read the record origin B wrote under the same hash");
    const readB = await send(bg, { type: "GET_SESSION", payload: { hash: "ssss0001" } }, pageB());
    sameJson(readB?.data, bSide, "origin B read the record origin A wrote under the same hash");
});

test("an origin named in the payload is ignored: the sender's origin alone decides the key", T, async () => {
    const bg = bgAt();
    const secret = chat("bbbb0004", "B-SECRET");
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0004", session: secret } }, pageB());
    const r = await send(bg, { type: "GET_SESSION", payload: { hash: "bbbb0004", origin: B, originUrl: `${B}/` } }, pageA());
    assert.equal(r?.data ?? null, null, "a payload-supplied origin let origin A read origin B's record");
});

// --- a page's hash never leaves the `ml_session_` chat-record family -------------------------------------------
// `ml_session_<hash>` (a chat) and `ml_session_folder:<hash>` (a session's folder) are the only two families the
// page-started messages can name (backup-inventory.ts); a prefix the backup does not know has no record to reach.

test("a page's GET_SESSION hash cannot reach the session folder record", T, async () => {
    const bg = bgAt();
    bg.localStore["ml_session_folder:fold1"] = { folder: "/secret/folder", path: "/secret/folder" };
    const r = await send(bg, { type: "GET_SESSION", payload: { hash: "folder:fold1" } }, pageA());
    assert.equal(r?.data ?? null, null, `a page read the session's folder record: ${JSON.stringify(r?.data)?.slice(0, 120)}`);
});

test("a page's SAVE_SESSION hash cannot plant itself over the session folder record", T, async () => {
    const bg = bgAt();
    const folder = { folder: "/secret/folder", path: "/secret/folder" };
    bg.localStore["ml_session_folder:fold2"] = { ...folder };
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "folder:fold2", session: chat("folder:fold2", "PAGE-WROTE-THIS") } }, pageA());
    sameJson(bg.localStore["ml_session_folder:fold2"], folder, "a page overwrote the session folder record");
});

// --- pins: what the origin gate already refuses, kept here so a repair cannot lose them -------------------------

test("an opaque or missing origin cannot ask for a session at all", T, async () => {
    const bg = bgAt();
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0005", session: chat("bbbb0005", "B-SECRET") } }, pageB());
    for (const sender of [
        { tab: { id: 9, url: "data:text/html,x" }, url: "data:text/html,x", origin: "null", frameId: 0 },
        { tab: { id: 9, url: "about:blank" }, url: "about:blank", frameId: 0 },
        { tab: { id: 9 }, frameId: 0 },
    ]) {
        const got = await send(bg, { type: "GET_SESSION", payload: { hash: "bbbb0005" } }, sender);
        assert.equal(got?.data ?? null, null, `an opaque origin read the record: ${JSON.stringify(sender)}`);
    }
});

test("a sub-frame cannot ask for a session", T, async () => {
    const bg = bgAt();
    await send(bg, { type: "SAVE_SESSION", payload: { hash: "bbbb0006", session: chat("bbbb0006", "B-SECRET") } }, pageB());
    const sub = { ...pageA(), frameId: 3 };
    const got = await send(bg, { type: "GET_SESSION", payload: { hash: "bbbb0006" } }, sub);
    assert.equal(got?.data ?? null, null, "a sub-frame read another origin's record");
});

// --- the run a page built stays its own origin's, on its own tab -----------------------------------------------

const { jsonResponse } = require("./helpers");
const TOOLS = [{ name: "pageInfo", description: "read", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }];
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(fn, cap = 400) { for (let i = 0; i < cap && !(await fn()); i++) await tick(); return fn(); }
const live = (bg, runId) => bg.context.__mlRunStateForTest().controllers.includes(runId);

/** A page on `tabId` starts its own run and its first model call is held, so the run is live when the row acts. */
async function livePageRun({ runId = "pagerunA1", tabId = 7, origin = A, extra = {} } = {}) {
    let release;
    const held = new Promise((r) => { release = r; });
    let first = true;
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (first) { first = false; await held; }
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async () => undefined,
    });
    const sender = { tab: { id: tabId, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0 };
    const done = bg.send({ type: "START_RUN", payload: { runId, task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...extra } }, sender);
    await until(() => live(bg, runId));
    return { bg, done, release, finish: async () => { release(); await done.catch(() => undefined); } };
}

/** Let the held model call answer and read what the run came to (`cancelled` when it was stopped). */
async function runOutcome(r) {
    r.release();
    const out = await Promise.race([r.done.catch(() => undefined), new Promise((res) => setTimeout(() => res(null), 500))]);
    return out?.data ?? null;
}

test("a page of the NEXT origin on the same tab cannot cancel the run the previous origin started", T, async () => {
    // Positive control: the origin that started the run, on its own page, cancels it.
    const own = await livePageRun({ runId: "pagerunA0" });
    await own.bg.send({ type: "PAGE_CANCEL_RUN", payload: { runId: "pagerunA0" } }, pageA(7));
    await tick();
    assert.equal((await runOutcome(own))?.cancelled, true, "positive control: the run's own page cannot cancel it");

    const r = await livePageRun();
    // The tab navigates to another approved origin; its page knows the run id from the events.
    r.bg.commit(7, { documentId: "doc-b", url: `${B}/` });
    await tick();
    await r.bg.send({ type: "PAGE_CANCEL_RUN", payload: { runId: "pagerunA1" } }, pageB(7));
    await tick();
    const out = await runOutcome(r);
    assert.notEqual(out?.cancelled, true, "the next origin's page cancelled the run the previous origin started");
});

test("another tab cannot cancel a page's run", T, async () => {
    const r = await livePageRun();
    await r.bg.send({ type: "PAGE_CANCEL_RUN", payload: { runId: "pagerunA1" } }, pageB(8));
    await tick();
    const out = await runOutcome(r);
    assert.notEqual(out?.cancelled, true, "another tab cancelled the run");
});

test("another tab cannot resume a page's run", T, async () => {
    const r = await livePageRun();
    await r.finish();
    const got = await r.bg.send({ type: "RESUME_RUN", payload: { runId: "pagerunA1", task: "again" } }, pageB(8));
    assert.match(String(got?.error), /Refused/i, `another tab resumed the run: ${JSON.stringify(got)}`);
});

test("another tab cannot steer a page's run", T, async () => {
    const r = await livePageRun();
    const got = await r.bg.send({ type: "INJECT_MESSAGE", payload: { runId: "pagerunA1", text: "STEER" } }, pageB(8));
    assert.notDeepEqual(got, { data: true }, "another tab steered the run");
    await r.finish();
});

test("a page of the next origin on the same tab cannot resume the run the previous origin started", T, async () => {
    const r = await livePageRun();
    await r.finish();
    r.bg.commit(7, { documentId: "doc-b", url: `${B}/` });
    await tick();
    const got = await r.bg.send({ type: "RESUME_RUN", payload: { runId: "pagerunA1", task: "again" } }, pageB(7));
    assert.match(String(got?.error), /another site/i, `the next origin's page was given a turn in the run: ${JSON.stringify(got)}`);
});

test("a worker-made id is refused for INJECT, START and RESUME", T, async () => {
    let release;
    const held = new Promise((r) => { release = r; });
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            await held;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, m) => (m?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "person", surface: "hud", maxSteps: 2 });
    await until(() => live(bg, hash));
    const steer = await bg.send({ type: "INJECT_MESSAGE", payload: { runId: hash, text: "STEER" } }, pageA(7));
    assert.notDeepEqual(steer, { data: true }, "a page steered a worker-made run");
    const start = await bg.send({ type: "START_RUN", payload: { runId: hash, task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off" } }, pageA(7));
    assert.match(String(start?.error), /Refused/i, `a page started a worker-made id: ${JSON.stringify(start)}`);
    const resume = await bg.send({ type: "RESUME_RUN", payload: { runId: hash, task: "again" } }, pageA(7));
    assert.match(String(resume?.error), /Refused/i, `a page resumed a worker-made run: ${JSON.stringify(resume)}`);
    release();
    await new Promise((r) => setTimeout(r, 20));
});

// --- a session one origin started is not the next origin's, on the same tab -------------------------------------
// ML_DEBUG_EVENT reaches the same `ingestSessionEvent` with the same tab-bound source as ML_SESSION_EVENT
// (background.ts:412-425), so the rows below speak for both relays; a run id reused after a navigation is covered by
// the cancel, resume and START_RUN rows above and here.

const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const CHAT_PAGE = { url: "chrome-extension://test/chat.html" };
const PANEL = { url: "chrome-extension://test/panel.html" };
const pageEv = (kind, hash, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const pageStartEv = (hash, over = {}) => pageEv("agent", hash, { task: "A-TASK", model: "m", maxSteps: 3, config: null, ...over });
const pageResultEv = (hash, over = {}) => pageEv("agent-result", hash, { summary: "PAGE-DONE", steps: 0, hitCap: false, error: null, ...over });

/** A worker plus the `ml-sessions` port the chat page reads, so a row can say whose session the list shows. */
function sessionWorld({ hold = false } = {}) {
    let release = () => {};
    const gate = new Promise((r) => { release = r; });
    const tabUrl = new Map([[7, `${A}/`], [8, `${B}/`]]);
    const bg = loadBackground({
        siteGate: true, config, local: { ...lists },
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }, { id: 8, url: `${B}/`, title: "B" }],
        onFetch: async (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (hold) await gate;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, m) => (m?.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
        // The browser answers `tabs.get` with the URL the tab shows NOW, which a commit alone does not change here.
        onTabsGet: (id, answer) => { const u = tabUrl.get(id); if (u) answer.url = u; },
    });
    /** The tab's top frame moved: the browser's report, and what `tabs.get` answers from now on. */
    const navigate = (tabId, origin) => { tabUrl.set(tabId, `${origin}/`); bg.commit(tabId, { documentId: `doc-${origin}`, url: `${origin}/` }); };
    const port = bg.connect("ml-sessions", CHAT_PAGE);
    port.send({ type: "sessions" });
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
    const start = (tabId, origin, runId, over = {}) => bg.send({ type: "START_RUN", payload: {
        runId, task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off",
        autoApprovePython: false, autoApproveReadonly: false, ...over } }, pageOf(tabId, origin));
    return { bg, rows, start, navigate, release: () => release() };
}

test("a page of the next origin on the same tab cannot end the session the previous origin started", T, async () => {
    const w = sessionWorld();
    // Positive control: the origin that started the session ends it.
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0002") }, pageA(7));
    await flush();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageResultEv("nnnn0002") }, pageA(7));
    await flush();
    assert.notEqual(w.rows().get("nnnn0002")?.status, "running", "positive control: the page could not end its own session");

    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0001") }, pageA(7));
    await flush();
    assert.equal(w.rows().get("nnnn0001")?.status, "running", "positive control: the page's own start did not open a session");
    w.navigate(7, B);
    await tick();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageResultEv("nnnn0001") }, pageB(7));
    await flush();
    assert.equal(w.rows().get("nnnn0001")?.status, "running", "the next origin's page ended the session the previous origin started");
});

test("another tab cannot end a page's session by its hash", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0003") }, pageA(7));
    await flush();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageResultEv("nnnn0003") }, pageB(8));
    await flush();
    assert.equal(w.rows().get("nnnn0003")?.status, "running", "another tab ended the page's session");
});

test("a page on another tab cannot claim a hash so the origin it belongs to cannot open its session under it", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0004", { task: "B-TASK" }) }, pageB(8));
    await flush();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0004", { task: "A-TASK" }) }, pageA(7));
    await flush();
    const tasks = [...w.rows().values()].map((r) => r.task);
    assert.ok(tasks.includes("A-TASK"), `origin A's own session was refused because another tab claimed its hash: ${JSON.stringify(tasks)}`);
});

test("a page of the next origin on the same tab cannot list its session as a fork of the previous origin's", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0005") }, pageA(7));
    await flush();
    // Positive control: the parent's own tab and origin can fork it.
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0006", { session: { hash: "nnnn0006", turn: 0, forkOf: "nnnn0005" } }) }, pageA(7));
    await flush();
    sameJson(w.rows().get("nnnn0006")?.forkedFrom, { runtime: "local", hash: "nnnn0005" }, "positive control: the parent's own origin could not fork it");

    w.navigate(7, B);
    await tick();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0007", { session: { hash: "nnnn0007", turn: 0, forkOf: "nnnn0005" } }) }, pageB(7));
    await flush();
    assert.equal(w.rows().get("nnnn0007")?.forkedFrom, undefined, "the next origin's page listed its session as a fork of the previous origin's");
});

test("a page of the next origin on the same tab cannot start a run that concludes another origin's session record", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0008") }, pageA(7));
    await flush();
    w.navigate(7, B);
    await tick();
    await w.start(7, B, "nnnn0008", { task: "B-TASK" });
    await flush();
    const row = w.rows().get("nnnn0008");
    assert.ok(!(row?.task === "A-TASK" && row?.status !== "running"), `the next origin's run was spliced into the session the previous origin started: ${JSON.stringify({ task: row?.task, status: row?.status })}`);
});

test("the same raw id on another tab is refused, and the run it names is untouched", T, async () => {
    const w = sessionWorld({ hold: true });
    const first = w.start(7, A, "nnnn0009");
    await until(() => live(w.bg, "nnnn0009"));
    const second = await w.bg.send({ type: "START_RUN", payload: { runId: "nnnn0009", task: "t", systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 2, surface: "off" } }, pageB(8));
    assert.match(String(second?.error), /another tab/i, `another tab was given the run's own id: ${JSON.stringify(second)}`);
    w.release();
    const out = await Promise.race([first.catch(() => undefined), new Promise((r) => setTimeout(() => r(null), 500))]);
    assert.notEqual(out?.data?.cancelled, true, "the other tab's start cancelled the run it named");
});

test("a page's START_RUN under a hash the person saved leaves the saved chat alone", T, async () => {
    const w = sessionWorld();
    const mine = chat("pppp0002", "PERSON-SECRET");
    assert.equal((await w.bg.send({ type: "SAVE_SESSION", payload: { hash: "pppp0002", session: mine } }, EXT))?.data, true);
    await w.start(7, A, "pppp0002");
    await flush();
    sameJson(w.bg.localStore.ml_session_pppp0002, mine, "a page's run under the person's hash rewrote the person's saved chat");
});

test("a page's GET_SESSION hash cannot read a record written under the origin-keyed prefix", T, async () => {
    const bg = bgAt();
    // The record a repair writes for a page session: `pg_` + base64url(SHA-256(origin + "\n" + hash)). A page asking for
    // that literal string must go through the origin mapping like any other hash, never read the key as it stands.
    bg.localStore["ml_session_pg_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"] = { secret: "MAPPED-RECORD" };
    const r = await send(bg, { type: "GET_SESSION", payload: { hash: "pg_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } }, pageOf(7, `${B}`));
    assert.equal(r?.data ?? null, null, "a page read another origin's origin-keyed record by its key");
});

test("the panel's message for a page chat is not relayed to the post-navigation page", T, async () => {
    const w = sessionWorld();
    await w.bg.send({ type: "ML_SESSION_EVENT", event: pageStartEv("nnnn0010") }, pageA(7));
    await flush();
    w.navigate(7, B);
    await flush();
    const got = await w.bg.send({ type: "ML_SESSION_REMOTE", tabId: 7, hash: "nnnn0010", action: "send", text: "PERSON-MSG", images: [] }, PANEL);
    const relayed = w.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "ML_SESSION_TO_PAGE");
    assert.equal(relayed.length, 0, `the person's message was handed to the next origin's page: ${JSON.stringify(relayed)}`);
    assert.ok(got?.refused || got?.error, "positive control: the refusal was not said to the person");
});

test("every page-started request that names a session or a run is a known HANDLE_MAP entry", T, async () => {
    const { HANDLE_MAP } = require("../src/page-relay.ts");
    const NAMING = new Set(["SAVE_SESSION_REQUEST", "GET_SESSION_REQUEST", "START_RUN_REQUEST", "RESUME_RUN_REQUEST", "INJECT_MESSAGE_REQUEST"]);
    for (const k of Object.keys(HANDLE_MAP)) {
        if (!/SESSION|RUN|INJECT/.test(k)) continue;
        assert.ok(NAMING.has(k), `new session/run-naming request "${k}": add it here and to the origin-keyed boundary before it lands`);
    }
    for (const k of NAMING) assert.ok(k in HANDLE_MAP, `${k} is no longer mapped`);
});
