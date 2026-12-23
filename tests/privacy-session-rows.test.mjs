// privacy-session-rows.test.mjs — privacy mode and the session list (docs/spec/PRIVACY_MODE.md, "Session rows"): a
// session's row never LEAVES the worker naming a page the switch covers. A navigation report for a covered tab records no
// address; a row on a tab that BECOMES covered is sent again with no page (the mask, rows-latch.ts `RowsMask`), so a
// client's copy (a hub client's, the phone's) is replaced, and sent again naming its page when the cover ends. Nothing
// stored is rewritten: the index and the store keep every page. Judged by the worker's own switch at the moment of the
// report, never by anything in a message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SessionIndex } from "../src/session/session-index.ts";
import { SessionServer } from "../src/session/session-server.ts";
import { RowsMask } from "../src/session/rows-latch.ts";
import { SessionStore, indexedDbBackend } from "../src/session/session-store.ts";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

// --- the index keeps every page; the mask hides a covered row as it leaves (rows-latch.ts `RowsMask`) ---

const TAB = 11;
const base = (hash, kind, over = {}) => ({ kind, id: hash, ts: 1, save: false, session: { hash, turn: 0 }, ...over });
const start = (hash) => base(hash, "agent", { task: "t", model: "m", maxSteps: 10, config: null });
const bgSrc = { tabId: TAB, trusted: true, page: { url: "https://site/start", title: "Start page" } };
const pageSrc = { tabId: TAB, trusted: false, page: { url: "https://site/own", title: "Own page" } };
const ix = () => new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
const masking = (...hashes) => { const m = new RowsMask(); m.set(hashes); return m; };

test("the mask: a covered row leaves keeping its tab and naming no address, title or current page; the index keeps both pages for the privacy judge", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    i.pageMoved(TAB, "https://site/later");
    const held = JSON.stringify(i.get("aaaa0001"));
    const row = masking("aaaa0001").shown(i.get("aaaa0001"));
    assert.deepEqual(row.page, { url: "", tabId: TAB });
    assert.equal("currentPage" in row, false);
    assert.doesNotMatch(JSON.stringify(row), /site\/|Start page/);
    assert.equal(JSON.stringify(i.get("aaaa0001")), held, "the index's row is not changed by being hidden");
    assert.deepEqual(i.recordedUrls("aaaa0001").sort(), ["https://site/later", "https://site/start"]);
    const other = masking("nope0000").shown(i.get("aaaa0001"));
    assert.equal(other, i.get("aaaa0001"), "control: a row the mask does not hold leaves as it is");
});

test("the mask is REPLACED by each set, never added to: a row no longer judged covered leaves naming its page", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    const m = new RowsMask();
    assert.equal(m.set(["aaaa0001"]), true, "a new set changes the mask");
    assert.equal(m.shown(i.get("aaaa0001")).page.url, "");
    assert.equal(m.set(["aaaa0001"]), false, "the same set again changes nothing");
    assert.equal(m.set(["bbbb0002"]), true);
    assert.equal(m.shown(i.get("aaaa0001")).page.url, "https://site/start", "the old hash went with the old set");
    m.set([]);
    assert.equal(m.shown(i.get("aaaa0001")).page.title, "Start page", "an empty set hides nothing");
});

test("under the mask a covered report changes nothing, an uncovered one names the new page, and the start page the index kept leaves again once the mask lets go", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    const m = masking("aaaa0001");
    const [moved] = i.pageMoved(TAB, "");
    assert.deepEqual(moved.currentPage, { url: "" }, "the covered tab navigates: reported with no address, recorded as a page not known");
    assert.equal(i.get("aaaa0001").page.url, "https://site/start", "the start page is kept");
    assert.equal(m.shown(moved).currentPage, undefined, "and hidden as it leaves");
    const [row] = i.pageMoved(TAB, "https://site/after");
    assert.deepEqual(row.currentPage, { url: "https://site/after" });
    assert.equal(m.shown(row).page.url, "", "still hidden while masked");
    m.set([]);
    assert.equal(m.shown(i.get("aaaa0001")).page.url, "https://site/start", "the index kept the start page");
});

test("a move: the run is recorded at its new page only", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    i.onTab("aaaa0001", 22, { url: "https://elsewhere/x", title: "X" });
    assert.deepEqual(i.recordedUrls("aaaa0001"), ["https://elsewhere/x"]);
});

test("a move onto a covered tab has no page: the row records no address, so nothing names one once the mask lets go", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    // What move-run.ts reports for a destination the switch covers (`coveredNow`): no url and no title.
    const row = i.onTab("aaaa0001", 22, {});
    assert.deepEqual(row.page, { url: "", tabId: 22 });
    assert.equal(row.currentPage, undefined);
    assert.deepEqual(i.recordedUrls("aaaa0001"), [], "the page it left is not kept either");
    assert.deepEqual(new RowsMask().shown(i.get("aaaa0001")).page, { url: "", tabId: 22 }, "unmasked, it still names none");
});

test("a page-hosted session is not moved by a navigation report, covered or not", () => {
    const i = ix();
    i.ingest(start("bbbb0002"), pageSrc);
    const before = JSON.stringify(i.get("bbbb0002"));
    assert.deepEqual(i.pageMoved(TAB, ""), []);
    assert.deepEqual(i.pageMoved(TAB, "https://site/next"), []);
    assert.equal(JSON.stringify(i.get("bbbb0002")), before);
});

test("the mask hides a page-hosted session on the covered tab too, and the row gains no field (no reason, no flag)", () => {
    const i = ix();
    i.ingest(start("bbbb0002"), pageSrc);
    const keysBefore = Object.keys(i.get("bbbb0002")).sort();
    const row = masking("bbbb0002").shown(i.get("bbbb0002"));
    assert.deepEqual(row.page, { url: "", tabId: TAB });
    assert.deepEqual(Object.keys(row).sort(), keysBefore, "the same fields: only the page's address and title went");
    assert.doesNotMatch(JSON.stringify(row), /Own page|site\/own/);
    assert.match(JSON.stringify(i.get("bbbb0002")), /site\/own/, "the index still names it");
});

test("the judge reads what the index holds, covered or not: the row's page and current page, a navigation replacing the current one", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    i.pageMoved(TAB, "https://site/first");
    assert.deepEqual(i.recordedUrls("aaaa0001").sort(), ["https://site/first", "https://site/start"], "covered or not: the mask changes nothing here");
    i.pageMoved(TAB, "https://site/second");
    assert.deepEqual(i.recordedUrls("aaaa0001").sort(), ["https://site/second", "https://site/start"]);
});

test("a resume onto a new page: the run is recorded at the page it resumed on", () => {
    const i = ix();
    i.ingest(start("aaaa0001"), bgSrc);
    assert.ok(i.recordedUrls("aaaa0001").includes("https://site/start"), "the fixture: recorded at its start page");
    const r = i.ingest(base("aaaa0001", "session-resumed", { id: "note-1", url: "https://resumed.example/", fromUrl: "https://site/start", afterMs: 1, dropped: ["state"] }), { tabId: 22, trusted: true });
    assert.equal(r.accepted, true, `the fixture: the worker's resume note is taken (${r.reason})`);
    assert.deepEqual(i.recordedUrls("aaaa0001"), ["https://resumed.example/"]);
});

// --- the server: what a chat page's port and a hub client's sink are sent through the mask ---

test("a server whose rows leave through the mask sends every page and every sink the hidden row, with no address, title or new field, and the page again once the mask lets go", () => {
    const index = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const m = new RowsMask();
    // The worker's own server sends rows through `shownRow` (the latch, the mask, the scrub); the mask alone here.
    const srv = new SessionServer(index, { runtime: () => ({ id: "local", name: "This browser", kind: "browser", online: true, capabilities: {} }), command: async () => ({ ok: false }), row: (r) => m.shown(r) });
    const port = { messages: [], handlers: [], onDisconnect: { addListener() {} }, onMessage: { addListener(f) { port.handlers.push(f); } }, postMessage(msg) { port.messages.push(structuredClone(msg)); } };
    srv.attach(port);
    for (const h of port.handlers) h({ type: "sessions" });
    // A hub client is served through `side.watch`, which sw-hub.ts binds to this server's `watch`: a sink like this one.
    const sunk = [];
    srv.watch({ index: (u) => sunk.push(structuredClone(u)), stream: () => {} });
    srv.ingest(start("aaaa0001"), bgSrc);
    srv.pageMoved(TAB, "https://site/later");
    const before = sunk.filter((u) => u.type === "upsert").at(-1).session;
    assert.match(JSON.stringify(before), /site\/later/, "positive control: the sink had the page");
    sunk.length = 0; port.messages.length = 0;
    m.set(["aaaa0001"]);
    srv.reshow();
    const toSink = sunk.filter((u) => u.type === "upsert").map((u) => u.session);
    const toPort = port.messages.filter((msg) => msg.type === "index" && msg.update.type === "upsert").map((msg) => msg.update.session);
    assert.equal(toSink.length, 1, "the hub's sink is sent the hidden row once");
    assert.deepEqual(toPort, toSink, "the chat page is sent the same row");
    const row = toSink[0];
    assert.deepEqual(row.page, { url: "", tabId: TAB });
    assert.equal("currentPage" in row, false);
    assert.doesNotMatch(JSON.stringify(row), /site\/|Start page/);
    for (const k of Object.keys(row)) assert.ok(k in before, `no field the row did not have: ${k}`);
    assert.match(JSON.stringify(index.get("aaaa0001")), /site\/later/, "the index still names the page");
    sunk.length = 0;
    m.set([]);
    srv.reshow();
    assert.deepEqual(sunk.filter((u) => u.type === "upsert").map((u) => u.session), [before], "sent again as it was before the cover");
});

// --- the worker: a live run on tab 7, the switch changed the way the popup changes it ---

const SITE = "https://site.example/page";
const SECRET = "https://bank.example/account?id=SECRET123";
const AFTER = "https://news.example/after";
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const off = { all: false, tabs: [], urls: {}, pending: [] };
const thisTab = (id) => ({ all: false, tabs: [id], urls: {}, pending: [] });
const ALL = { all: true, tabs: [], urls: {}, pending: [] };

/** A worker with a run live on tab 7 (its first model call held), saved, watched by a chat page's port (the server sends
 *  a hub client's sink the same update, above). `local` seeds storage (a switch already on). */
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
    const cover = async (v) => { bg.setLocal({ privacyMode: v }); };
    const nav = async (url, n) => { bg.commit(7, { documentId: `doc-${n}`, url }); for (let i = 0; i < 20; i++) await tick(); };
    return { bg, port, rows, hash, release, cover, nav, row: () => rows().get(hash) };
}
/** Everything that crossed to a client so far (a hub client's sink is sent the same updates, the server row above). */
const crossed = (w) => JSON.stringify(w.port.messages.filter((m) => m.type === "index"));
/** The rows of `hash` the chat page's port was sent (in a snapshot or an upsert), in order. */
const sentRows = (w, from = 0) => w.port.messages.slice(from).filter((m) => m.type === "index").flatMap((m) => (m.update.type === "snapshot" ? m.update.sessions : m.update.type === "upsert" ? [m.update.session] : [])).filter((s) => s.id.hash === w.hash);

/** Every row of `hash` the port was sent (in a snapshot or an upsert), in order; the last is the copy a client holds. */
const listedIn = (port, hash) => port.messages.filter((m) => m.type === "index").flatMap((m) => (m.update.type === "snapshot" ? m.update.sessions : m.update.type === "upsert" ? [m.update.session] : [])).filter((s) => s.id.hash === hash);
const lastOf = (port, hash) => listedIn(port, hash).at(-1);
/** Let every microtask already queued run: one macrotask, after an event the test waited for. */
const drained = () => new Promise((r) => setImmediate(r));
/** Resolve once `pred()` holds, checked now and at every message `port` is sent: an event. One that never comes FAILS
 *  the row after 5 s (a bound on failure, not a wait for success). */
function onPort(port, pred, what) {
    return new Promise((done, fail) => {
        let over = false;
        const bound = setTimeout(() => { if (!over) { over = true; fail(new Error(`${what} never happened`)); } }, 5_000);
        const check = () => { if (!over && pred()) { over = true; clearTimeout(bound); done(); } };
        port.onMessage(check);
        check();
    });
}
/** `check()` true, read again after each macrotask; FAILS naming `what` after 5 s. For what has no event of its own here:
 *  a write landing in IndexedDB. */
async function eventually(check, what) {
    const end = Date.now() + 5_000;
    for (;;) {
        if (await check()) return;
        if (Date.now() > end) throw new Error(`${what} never happened`);
        await drained();
    }
}
let cmdIds = 0;
/** Send a session command over the port, as the chat page does; resolves with its result. */
function cmd(port, command) {
    const id = 9000 + ++cmdIds;
    const answered = onPort(port, () => port.messages.some((m) => m.type === "result" && m.id === id), `the answer to ${command.type}`);
    port.send({ type: "cmd", id, command });
    return answered.then(() => port.messages.find((m) => m.type === "result" && m.id === id).result);
}
/** A barrier on the store: rename `hash` (a saved session) and wait until the new title is on disk. The store writes
 *  one batch at a time, in order, so every write queued before it (a rewrite of any row) has landed too. */
async function storeSettled(port, idb, hash) {
    const runtime = port.messages.find((m) => m.type === "index" && m.update.type === "snapshot")?.update.runtime ?? "local";
    const title = `barrier ${++cmdIds}`;
    const r = await cmd(port, { type: "session.rename", runtime, session: { runtime, hash }, title });
    assert.equal(r?.ok, true, JSON.stringify(r));
    await eventually(async () => (await storedRow(idb, hash))?.summary?.title === title, "the barrier's write landing");
}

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
    await onPort(w.port, () => w.row()?.page?.url === SITE, "the row sent as the switch says");
    const sentBefore = w.port.messages.length;
    // A copy now: the harness's port keeps the objects it was posted, as a real port's serialization would not.
    const was = structuredClone(w.row());
    await w.cover(thisTab(7));
    await onPort(w.port, () => w.row()?.page?.url === "", "the row sent as the switch says");
    assert.equal(w.row().page.title, undefined);
    assert.equal(w.row().page.tabId, 7, "it is still on its tab");
    assert.equal(w.row().currentPage, undefined);
    const sent = sentRows(w, sentBefore).at(-1);
    assert.ok(sent, "the client is sent the new row, which replaces its copy");
    assert.equal(sent.page.url, "");
    assert.doesNotMatch(JSON.stringify(sent), /site\.example|Site title/);
    for (const k of Object.keys(sent)) assert.ok(k in was, `the row sent on cover adds no field: ${k}`);
    assert.deepEqual(Object.keys(sent.page).sort(), ["tabId", "url"]);
    w.release();
});

test("covered, then navigated: no address is recorded, sent to a client, or stored", T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const w = await live({ indexedDB });
    await onPort(w.port, () => w.row()?.page?.url === SITE, "the row naming its page while uncovered");
    w.bg.setLocal({ privacyMode: thisTab(7) });
    await onPort(w.port, () => w.row()?.page?.url === "", "the row sent hidden once covered");
    await w.nav(SECRET, 2);
    await w.bg.sameDocumentNav?.(7, { kind: "history", url: `${SECRET}#more` });
    await w.nav(`${SECRET}&again`, 3);
    assert.equal(w.row().currentPage, undefined);
    assert.equal(w.row().page.url, "");
    assert.doesNotMatch(crossed(w), /bank\.example|SECRET123/);
    // Every write queued before the barrier's has landed: the store writes in order (storeSettled).
    await storeSettled(w.port, indexedDB, w.hash);
    const stored = JSON.stringify((await storedRow(indexedDB, w.hash)).summary);
    assert.doesNotMatch(stored, /bank\.example|SECRET123/, "the address the covered tab moved to is never stored");
    assert.match(stored, /site\.example\/page/, "the page it started on is stored as it was: nothing is rewritten");
    w.release();
});

test("uncovered again: the row is sent again naming its page, and the address the covered tab moved to never comes back", T, async () => {
    const w = await live();
    await onPort(w.port, () => w.row()?.page?.url === SITE, "the row naming its page while uncovered");
    w.bg.setLocal({ privacyMode: thisTab(7) });
    await onPort(w.port, () => w.row()?.page?.url === "", "the row sent hidden once covered");
    await w.nav(SECRET, 2);
    w.bg.setLocal({ privacyMode: off });
    await onPort(w.port, () => w.row()?.page?.url === SITE, "the row naming its page again once the cover ended");
    assert.equal(w.row().page.title, "Site title", "its title too");
    assert.equal(w.row().page.tabId, 7);
    assert.equal(w.row().currentPage?.url ?? "", "", "the covered navigation was recorded with no address, so nothing names it");
    await w.nav(AFTER, 3);
    await onPort(w.port, () => w.row()?.currentPage?.url === AFTER, "the next navigation recorded");
    assert.equal(w.row().page.url, SITE);
    assert.doesNotMatch(crossed(w), /bank\.example|SECRET123/);
    w.release();
});

test("all tabs: the row on a tab loses its page, and a navigation records no address", T, async () => {
    const w = await live();
    await onPort(w.port, () => w.row()?.page?.url === SITE, "the row sent as the switch says");
    await w.cover(ALL);
    await onPort(w.port, () => w.row()?.page?.url === "", "the row sent as the switch says");
    await w.nav(SECRET, 2);
    assert.equal(w.row().currentPage, undefined);
    assert.doesNotMatch(crossed(w), /bank\.example|SECRET123/);
    w.release();
});

test("a switch that cannot be read counts as covered: the row loses its page and a navigation records no address", T, async () => {
    const w = await live();
    await onPort(w.port, () => w.row()?.page?.url === SITE, "the row sent as the switch says");
    await w.cover("not a switch");                     // stored, but not the switch's shape (parsePrivacy: on everywhere)
    await onPort(w.port, () => w.row()?.page?.url === "", "the row sent as the switch says");
    await w.nav(SECRET, 2);
    assert.equal(w.row().currentPage, undefined);
    assert.doesNotMatch(crossed(w), /bank\.example|SECRET123/);
    w.release();
});

test("control: with the switch off, a navigation is recorded as the current page", T, async () => {
    const w = await live();
    await onPort(w.port, () => w.row()?.page?.url === SITE, "the row sent as the switch says");
    await w.nav(AFTER, 2);
    await onPort(w.port, () => w.row()?.currentPage?.url === AFTER, "the row sent as the switch says");
    assert.equal(w.row().page.url, SITE);
    w.release();
});

// --- a restarted worker: rows restored from the store, judged by its start pass, nothing stored rewritten ---

const OPEN = "https://open.example/doc";
const SALT = "0123456789abcdef0123456789abcdef0123";
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
/** "this tab" on tab 9, holding SECRET's URL by hash: a row naming SECRET is covered by its URL, whatever tab. */
const holdingSecret = { all: false, tabs: [9], urls: { 9: hashOf(SECRET) }, pending: [] };
/** A saved row as the store keeps it. */
const seeded = (hash, page, currentPage) => ({ id: { runtime: "local", hash }, kind: "agent", status: "done", task: `task ${hash}`, createdTs: 1, lastTs: Date.now(), pendingApprovals: 0, saved: true, ...(page ? { page } : {}), ...(currentPage ? { currentPage } : {}) });
/** The covered row (last on SECRET) and the control (on OPEN), each as a worker before this one stored it. */
const COV = (hash) => seeded(hash, { url: SITE, title: "Site title" }, { url: SECRET });
const CTL = (hash) => seeded(hash, { url: OPEN, title: "Open doc" });

/** A store holding `rows`, written by the store's own code. */
async function seed(rows) {
    const { IDBFactory } = require("fake-indexeddb");
    const indexedDB = new IDBFactory();
    const store = new SessionStore(indexedDbBackend(indexedDB));
    for (const r of rows) await store.restoreSession(r, [], null, Date.now());
    return indexedDB;
}

/** A new worker over `indexedDB`, its stored switch `privacyMode`, a chat page's port attached before its rows are
 *  restored (so it is sent every row the start sends). The browser session is one the switch has seen. */
function boot(indexedDB, privacyMode) {
    const bg = loadBackground({ indexedDB, local: { privacyModeSalt: SALT, privacyMode }, session: { privacyModeSession: true },
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        openTabs: [{ id: 7, windowId: 3, active: true, url: SECRET, title: "Bank" }], onFetch: async () => jsonResponse({}) });
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" });
    port.send({ type: "sessions" });
    return { bg, port };
}

/** Wait for the start to have sent its restored rows (the control is listed), then for what it queued: an event. */
async function restoredSent(port, ctl) {
    await onPort(port, () => listedIn(port, ctl).length > 0, "the restored rows being sent");
    await drained();
}

/** The stored summary of `hash`, as text: compared byte for byte. */
const storedSummary = async (idb, hash) => JSON.stringify((await storedRow(idb, hash))?.summary ?? null);

test("a restart under \"this tab\": a stored row naming a page the switch holds never leaves naming it, nothing stored is rewritten, and it names its page once the switch is off", T, async () => {
    const idb = await seed([COV("rtt00001"), CTL("rtt00002")]);
    const before = await storedSummary(idb, "rtt00001");
    assert.match(before, /SECRET123/, "the fixture: the stored row names the covered page");
    const w = boot(idb, holdingSecret);
    await restoredSent(w.port, "rtt00002");
    assert.equal(lastOf(w.port, "rtt00002").page.url, OPEN, "control: the uncovered row names its page");
    assert.doesNotMatch(JSON.stringify(listedIn(w.port, "rtt00001")), /bank\.example|SECRET123|site\.example|Site title/, "never sent naming a page, not even first");
    await storeSettled(w.port, idb, "rtt00002");
    assert.equal(await storedSummary(idb, "rtt00001"), before, "the stored row is byte-equal");
    w.bg.setLocal({ privacyMode: off });
    await onPort(w.port, () => lastOf(w.port, "rtt00001")?.currentPage?.url === SECRET, "the row naming its pages once the cover ended");
    assert.deepEqual(lastOf(w.port, "rtt00001").page, { url: SITE, title: "Site title" });
    await storeSettled(w.port, idb, "rtt00002");
    assert.equal(await storedSummary(idb, "rtt00001"), before, "and after the cover: byte-equal");
});

/** A restart whose switch hides every row's page (`privacyMode`: "all tabs", or one that cannot be read): no row is
 *  sent naming a page, nothing stored changes, and with the switch off every row names its page again. */
async function everyRowHidden(privacyMode, a, b) {
    const idb = await seed([COV(a), CTL(b)]);
    const before = { [a]: await storedSummary(idb, a), [b]: await storedSummary(idb, b) };
    const w = boot(idb, privacyMode);
    await restoredSent(w.port, b);
    for (const h of [a, b]) {
        assert.ok(listedIn(w.port, h).length > 0, `${h} is listed`);
        for (const r of listedIn(w.port, h)) { assert.equal(r.page?.url ?? "", "", `${h} sent with no page`); assert.equal(r.currentPage, undefined); assert.equal(r.page?.title, undefined); }
    }
    assert.doesNotMatch(JSON.stringify(w.port.messages), /bank\.example|site\.example|open\.example/);
    await storeSettled(w.port, idb, b);
    assert.equal(await storedSummary(idb, a), before[a], "the covered row's stored summary is byte-equal");
    w.bg.setLocal({ privacyMode: off });
    await onPort(w.port, () => lastOf(w.port, a)?.currentPage?.url === SECRET && lastOf(w.port, b)?.page?.url === OPEN, "every row naming its page once the switch is off");
    assert.deepEqual(lastOf(w.port, a).page, { url: SITE, title: "Site title" });
}

test("a restart under \"all tabs\": every row, with a tab or not, leaves with no page; nothing stored is rewritten; off, each names its page", T, () => everyRowHidden(ALL, "rta00001", "rta00002"));

test("upgrade, a switch that cannot be read at the restart: read as \"all tabs\", every row's page is hidden and nothing stored is rewritten", T, () => everyRowHidden({ all: "yes", tabs: [7] }, "rtf00001", "rtf00002"));

test("upgrade: a row an older worker REWROTE (stored with no address) stays \"address not known\" after the switch goes off", T, async () => {
    // What the code before the mask stored for a covered row: `withholdPages` then `putSummary`: the page keeps only its
    // tab (an empty url, no title), and no current page.
    const old = seeded("rto00001", { url: "", tabId: 7 });
    const idb = await seed([old, COV("rto00002"), CTL("rto00003")]);
    const before = await storedSummary(idb, "rto00001");
    assert.match(before, /"page":\{"url":"","tabId":7\}/, "the fixture: stored as the old code wrote it");
    const w = boot(idb, holdingSecret);
    await restoredSent(w.port, "rto00003");
    w.bg.setLocal({ privacyMode: off });
    await onPort(w.port, () => lastOf(w.port, "rto00002")?.currentPage?.url === SECRET, "the masked row naming its page once the switch is off");
    const row = lastOf(w.port, "rto00001");
    assert.equal(row.page?.url ?? "", "", "the rewritten row names no address: nothing brings one back");
    assert.equal(row.page?.title, undefined);
    assert.equal(row.currentPage, undefined);
    await storeSettled(w.port, idb, "rto00003");
    // The restore voids a tab id this browser session did not give the row (row-tabs.ts) and writes that: the address
    // is what this row is about, and nothing writes one back.
    const stored = (await storedRow(idb, "rto00001")).summary;
    assert.equal(stored.page?.url ?? "", "", "its stored row names no address either");
    assert.equal(stored.page?.title, undefined);
    assert.equal(stored.currentPage, undefined);
});

// --- a worker's start: rows leave closed until its own pass has installed the mask ---

test("a new worker over a stored row naming a covered page lists it with no page while its pass is held, never sends it naming the page, and leaves the stored row byte-equal", T, async () => {
    const { webcrypto } = require("node:crypto");
    const idb = await seed([COV("sth00001"), CTL("sth00002")]);
    const before = await storedSummary(idb, "sth00001");
    // Every digest waits on a gate the row lets go only after it has read what a page is sent while the pass is held.
    let open;
    const gate = new Promise((r) => { open = r; });
    let digests = 0;
    const real = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: { subtle: { digest: async (a, d) => { digests++; await gate; return webcrypto.subtle.digest(a, d); } }, getRandomValues: (a) => webcrypto.getRandomValues(a), randomUUID: () => webcrypto.randomUUID() } });
    let w;
    try { w = boot(idb, holdingSecret); } finally { Object.defineProperty(globalThis, "crypto", { configurable: true, value: real }); }
    const ports = [w.port];
    try {
        // Restored into the index, the pass waiting on its digest: a panel's snapshot lists the row closed. The port
        // attached at the boot is sent the restore's upserts; each one asked here is answered with a snapshot.
        const asked = () => { const port = w.bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" }); ports.push(port); port.send({ type: "sessions" }); return listedIn(port, "sth00001"); };
        await eventually(async () => asked().length > 0 && digests > 0, "the restored row listed while the pass is held");
        assert.doesNotMatch(JSON.stringify(ports.map((p) => p.messages)), /bank\.example|SECRET123|site\.example|open\.example/, "listed with no page while its pass is held");
    } finally { open(); }
    await onPort(w.port, () => lastOf(w.port, "sth00002")?.page?.url === OPEN, "the control naming its page once the pass has ended");
    await drained();
    assert.doesNotMatch(JSON.stringify(ports.map((p) => p.messages)), /bank\.example|SECRET123|site\.example/, "no port was ever sent the covered row naming a page: not by the restore, not after");
    await storeSettled(w.port, idb, "sth00002");
    assert.equal(await storedSummary(idb, "sth00001"), before, "the stored row is byte-equal");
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
