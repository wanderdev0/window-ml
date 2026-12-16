// privacy-session-rows.test.mjs — privacy mode and the session list (docs/spec/PRIVACY_MODE.md, "Session rows"): a
// session's row never names a page a covered tab is on. A navigation report for a covered tab records no address; a tab
// that BECOMES covered takes the page out of every row on it, and the row is sent again so a client's copy (a hub
// client's, the phone's) is replaced; a restarted worker clears a row an older worker stored. Judged by the worker's own
// switch at the moment of the report, never by anything in a message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SessionIndex } from "../src/session/session-index.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

// --- the index: withholdPages and recordedUrls ---

const TAB = 11;
const base = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const start = (hash) => base(hash, "agent", { task: "t", model: "m", maxSteps: 10, config: null });
const bgSrc = { tabId: TAB, trusted: true, page: { url: "https://site/start", title: "Start page" } };
const pageSrc = { tabId: TAB, trusted: false, page: { url: "https://site/own", title: "Own page" } };
const ix = () => new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });

test("withholdPages: the row keeps its tab and names no address, title or current page; the URLs are kept for the privacy judge only", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    i.pageMoved(TAB, "https://site/later");
    const row = i.withholdPages("aaaa0001");
    assert.deepEqual(row.page, { url: "", tabId: TAB });
    assert.equal("currentPage" in row, false);
    assert.doesNotMatch(JSON.stringify(i.get("aaaa0001")), /site\/|Start page/);
    assert.deepEqual(i.recordedUrls("aaaa0001").sort(), ["https://site/later", "https://site/start"]);
    assert.equal(i.withholdPages("aaaa0001"), null, "a row that names no page already is not changed again");
    assert.equal(i.withholdPages("nope0000"), null);
});

test("after withholdPages a covered report changes nothing, an uncovered one names the new page, and nothing from before comes back", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    i.withholdPages("aaaa0001");
    assert.deepEqual(i.pageMoved(TAB, ""), [], "the covered tab navigates: reported with no address, nothing to send");
    const [row] = i.pageMoved(TAB, "https://site/after");
    assert.deepEqual(row.currentPage, { url: "https://site/after" });
    assert.equal(row.page.url, "", "the start page is not restored");
    assert.equal(row.page.title, undefined);
});

test("a move clears what was withheld: the run is recorded at its new page only", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    i.withholdPages("aaaa0001");
    i.onTab("aaaa0001", 22, { url: "https://elsewhere/x", title: "X" });
    assert.deepEqual(i.recordedUrls("aaaa0001"), ["https://elsewhere/x"]);
});

test("a page-hosted session is not moved by a navigation report, covered or not", () => {
    const i = ix();
    i.ingest(start("bbbb0002"), pageSrc);
    const before = JSON.stringify(i.get("bbbb0002"));
    assert.deepEqual(i.pageMoved(TAB, ""), []);
    assert.deepEqual(i.pageMoved(TAB, "https://site/next"), []);
    assert.equal(JSON.stringify(i.get("bbbb0002")), before);
});

test("withholdPages clears a page-hosted session on the covered tab too, and the row gains no field (no reason, no flag)", () => {
    const i = ix();
    i.ingest(start("bbbb0002"), pageSrc);
    const keysBefore = Object.keys(i.get("bbbb0002")).sort();
    const row = i.withholdPages("bbbb0002");
    assert.deepEqual(row.page, { url: "", tabId: TAB });
    assert.deepEqual(Object.keys(row).sort(), keysBefore, "the same fields: only the page's address and title went");
    assert.doesNotMatch(JSON.stringify(row), /Own page|site\/own/);
});

// --- the worker: a live run on tab 7, the switch changed the way the popup changes it ---

const SITE = "https://site.example/page";
const SECRET = "https://bank.example/account?id=SECRET123";
const AFTER = "https://news.example/after";
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
const off = { all: false, tabs: [], urls: {}, pending: [] };
const thisTab = (id) => ({ all: false, tabs: [id], urls: {}, pending: [] });
const ALL = { all: true, tabs: [], urls: {}, pending: [] };

/** A worker with a run live on tab 7 (its first model call held), saved, watched by a chat page's port and by the sink a
 *  hub client is served from. `local` seeds storage (a switch already on). */
async function live({ local = {}, indexedDB } = {}) {
    let release;
    const held = new Promise((r) => { release = r; });
    const bg = loadBackground({
        local, ...(indexedDB ? { indexedDB } : {}),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SITE, title: "Site title" }],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            await held;
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : msg.type === "RUN_TOOL_IN_PAGE" ? {} : undefined),
    });
    bg.commit(7, { documentId: "doc-7", url: SITE });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" });
    port.send({ type: "sessions" });
    const hub = [];
    bg.context.__mlWatchSessionsForTest({ index: (u) => hub.push(structuredClone(u)), stream: () => undefined });
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
        }
        return map;
    };
    let hash = null;
    try { hash = (await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 4 }, { keep: true })).hash; } catch { /* refused */ }
    const cover = async (v) => { bg.setLocal({ privacyMode: v }); for (let i = 0; i < 20; i++) await tick(); };
    const nav = async (url, n) => { bg.commit(7, { documentId: `doc-${n}`, url }); for (let i = 0; i < 20; i++) await tick(); };
    return { bg, port, hub, rows, hash, release, cover, nav, row: () => rows().get(hash) };
}
/** Everything that crossed to a client so far: the chat page's port and the hub's sink. */
const crossed = (w) => JSON.stringify(w.port.messages.filter((m) => m.type === "index")) + JSON.stringify(w.hub);

test("covered at the start: the run is not placed, and no row anywhere names the tab's page", T, async () => {
    const w = await live({ local: { privacyMode: thisTab(7) } });
    for (let i = 0; i < 50; i++) await tick();
    if (w.hash && w.row()) assert.equal(w.row().page?.url ?? "", "", "a row, if any, names no address");
    await w.nav(SECRET, 2);
    assert.doesNotMatch(crossed(w), /bank\.example|SECRET123/);
    w.release();
});

test("covered after the start with no navigation since: the row is sent again with no address and no title", T, async () => {
    const w = await live();
    assert.ok(await until(() => w.row()?.page?.url === SITE), "the row names the page while uncovered");
    const hubBefore = w.hub.length;
    await w.cover(thisTab(7));
    assert.ok(await until(() => w.row()?.page?.url === ""), JSON.stringify(w.row()?.page));
    assert.equal(w.row().page.title, undefined);
    assert.equal(w.row().page.tabId, 7, "it is still on its tab");
    assert.equal(w.row().currentPage, undefined);
    const hubRow = w.hub.slice(hubBefore).filter((u) => u.type === "upsert" && u.session.id.hash === w.hash).at(-1)?.session;
    assert.ok(hubRow, "the hub client is sent the new row, which replaces its copy");
    assert.equal(hubRow.page.url, "");
    assert.doesNotMatch(JSON.stringify(hubRow), /site\.example|Site title/);
    const sentBefore = w.hub.slice(0, hubBefore).filter((u) => u.type === "upsert" && u.session.id.hash === w.hash).at(-1)?.session;
    for (const k of Object.keys(hubRow)) assert.ok(k in sentBefore, `the row sent on cover adds no field: ${k}`);
    assert.deepEqual(Object.keys(hubRow.page).sort(), ["tabId", "url"]);
    w.release();
});

test("covered, then navigated: no address is recorded, sent to a client or the hub, or stored", T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const w = await live({ indexedDB });
    assert.ok(await until(() => w.row()?.page?.url === SITE));
    await w.cover(thisTab(7));
    await w.nav(SECRET, 2);
    await w.bg.sameDocumentNav?.(7, { kind: "history", url: `${SECRET}#more` });
    for (let i = 0; i < 40; i++) await tick();
    assert.equal(w.row().currentPage, undefined);
    assert.equal(w.row().page.url, "");
    assert.doesNotMatch(crossed(w), /bank\.example|SECRET123/);
    assert.doesNotMatch(JSON.stringify(await storedRow(indexedDB, w.hash)), /bank\.example|SECRET123|site\.example/, "the saved row holds neither page");
    w.release();
});

test("uncovered again: the next report names its page, and nothing from the covered stretch comes back", T, async () => {
    const w = await live();
    assert.ok(await until(() => w.row()?.page?.url === SITE));
    await w.cover(thisTab(7));
    await w.nav(SECRET, 2);
    await w.cover(off);
    for (let i = 0; i < 20; i++) await tick();
    assert.equal(w.row().page.url, "", "turning the cover off restores nothing");
    await w.nav(AFTER, 3);
    assert.ok(await until(() => w.row()?.currentPage?.url === AFTER), JSON.stringify(w.row()));
    assert.equal(w.row().page.url, "");
    assert.doesNotMatch(crossed(w), /bank\.example|SECRET123/);
    w.release();
});

test("all tabs: the row on a tab loses its page, and a navigation records no address", T, async () => {
    const w = await live();
    assert.ok(await until(() => w.row()?.page?.url === SITE));
    await w.cover(ALL);
    assert.ok(await until(() => w.row()?.page?.url === ""));
    await w.nav(SECRET, 2);
    assert.equal(w.row().currentPage, undefined);
    assert.doesNotMatch(crossed(w), /bank\.example|SECRET123/);
    w.release();
});

test("control: with the switch off, a navigation is recorded as the current page", T, async () => {
    const w = await live();
    assert.ok(await until(() => w.row()?.page?.url === SITE));
    await w.nav(AFTER, 2);
    assert.ok(await until(() => w.row()?.currentPage?.url === AFTER));
    assert.equal(w.row().page.url, SITE);
    w.release();
});

// --- upgrade: a row an older worker stored, naming a covered tab's current page ---

test("upgrade: a stored row naming a page the switch covers is cleared before a restarted worker lists it, and rewritten", T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    // The old code: the run navigated while the tab was covered, and its row stored that page.
    const first = await live({ indexedDB });
    assert.ok(await until(() => first.row()?.page?.url === SITE));
    await first.nav(SECRET, 2);
    assert.ok(await until(() => first.row()?.currentPage?.url === SECRET));
    for (let i = 0; i < 60 && !/SECRET123/.test(JSON.stringify(await storedRow(indexedDB, first.hash))); i++) await tick();
    assert.match(JSON.stringify(await storedRow(indexedDB, first.hash)), /SECRET123/, "the fixture: the stored row names the page");
    first.release();
    // A new worker, the switch on for tab 7 (the same browser session, so the row keeps its tab).
    const local = { ...structuredClone(first.bg.localStore), privacyMode: thisTab(7) };
    for (const k of Object.keys(local)) if (k.startsWith("ml_bgrun_")) delete local[k];
    // The browser session already seen by the switch (privacyModeSession), so starting up writes nothing and no change of
    // the switch fires: only the restore's own pass can clear the row.
    const bg = loadBackground({ indexedDB, local, session: { ...structuredClone(first.bg.sessionStore ?? {}), privacyModeSession: true },
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SECRET, title: "Bank" }], onFetch: async () => jsonResponse({}) });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" });
    port.send({ type: "sessions" });
    const listed = () => port.messages.filter((m) => m.type === "index").flatMap((m) => (m.update.type === "snapshot" ? m.update.sessions : m.update.type === "upsert" ? [m.update.session] : [])).filter((s) => s.id.hash === first.hash);
    assert.ok(await until(() => listed().length > 0), "the saved session is listed");
    assert.doesNotMatch(JSON.stringify(listed()), /bank\.example|SECRET123/, "never listed with the covered page, not even first");
    for (let i = 0; i < 60 && /SECRET123/.test(JSON.stringify(await storedRow(indexedDB, first.hash))); i++) await tick();
    assert.doesNotMatch(JSON.stringify(await storedRow(indexedDB, first.hash)), /SECRET123/, "the stored row is rewritten");
});

/** The stored row of a saved session (tests/no-tab-run.test.mjs `storedRow`). */
async function storedRow(idb, hash) {
    if (!(await idb.databases()).some((d) => d.name === "ml-saved-sessions")) return null;
    return new Promise((resolve, reject) => {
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
}
