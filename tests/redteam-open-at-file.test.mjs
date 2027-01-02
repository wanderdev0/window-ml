// redteam-open-at-file.test.mjs — the red-team rows of opening the chat page at a session's file (`OPEN_CHAT_PAGE`
// with `payload.file: { hash, path }`): a listed session and path open `chat.html#/s/<runtime:hash>` only, the path
// never enters a URL, a tab call, a storage write or a log record, and the worker sends the target once, unasked, as
// `{ type: "file", hash, path }` on the opened tab's own `ml-sessions` port and to no other port.
//
// Written against 40b1a12f, where every `file` path is a names-only stub: each refusal or absence row is paired with a
// positive control (a listed file target opens, the opened tab's chat port receives the frame) that is red until the
// feature is built. Rows not built, with their reason:
//   · none; the covered-tab row (g) opens the page and asserts none of the covered page's URL, title or token crosses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { jsonResponse, pageKey, loadBackground, runIdOf } = require("./helpers");

const T = { timeout: 10000 };
const CHAT = "chrome-extension://test/chat.html";
const CARD = { url: "chrome-extension://test/sidebar.html", tab: { id: 9 }, frameId: 3 };
const PAGE = { url: "https://evil.example/", origin: "https://evil.example", tab: { id: 9, url: "https://evil.example/" }, frameId: 0 };
const HASH = runIdOf("aaaa0001");
const PATH = "agent/a.txt";
const TARGET = { hash: HASH, path: PATH };
const URL_AT = `${CHAT}#/s/local:${HASH}`;
const FIRST_TAB = 4243;   // tests/helpers.js: a created tab's id is 4242 + its 1-based position in tabsCreated
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "" };
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const tab = (id, url = `https://site${id}.example/`) => ({ tab: { id, url, title: `Site ${id}` }, url });
const chatSender = (tabId, url = URL_AT) => ({ url, tab: { id: tabId } });
const fileFrames = (port) => port.messages.filter((m) => m.type === "file");
const errorFrames = (port) => port.messages.filter((m) => m.type === "error");
const startPayload = (runId) => ({
    runId, task: "look it up", systemPrompt: "sys", tools: [], model: "m", think: null,
    maxSteps: 5, autoApprovePython: false, autoApproveReadonly: false, surface: "off",
});
const plain = (v) => (v === undefined || v === null ? v : JSON.parse(JSON.stringify(v)));
const eq = (actual, expected, msg) => { const a = plain(actual), b = plain(expected); if (msg === undefined) assert.deepEqual(a, b); else assert.deepEqual(a, b, msg); };
/** Tab updates that move or focus a tab; the worker's own autoDiscardable bookkeeping on a run is not one. */
const moves = (bg) => bg.tabsUpdated.filter(([, p]) => p && ("url" in p || "active" in p));
const calls = (bg) => [bg.tabsCreated, bg.tabsUpdated, bg.tabsRemoved, bg.windowsUpdated, bg.tabMessages, bg.stored, bg.localStore, bg.sessionStore];

/** A fresh worker whose session index lists HASH, as a background run's own session is listed. */
async function listed(opts = {}) {
    const bg = loadBackground({
        config,
        onFetch: () => jsonResponse({ choices: [{ message: { content: "done" } }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }),
        ...opts,
    });
    const started = await bg.send({ type: "START_RUN", payload: startPayload(HASH) }, tab(7));
    assert.equal(started?.data?.summary, "done", "fixture: the session is listed");
    await flush();
    return bg;
}
const openAt = (bg, payload = { file: TARGET }, sender = CARD) => bg.send({ type: "OPEN_CHAT_PAGE", payload }, sender);

// --- the sender: no page's request opens the chat page at a file (rows a, b) ---

test("OPEN_CHAT_PAGE at a file is refused from every page shape; the card's own request opens it", T, async () => {
    const { HANDLE_MAP, PAGE_STARTED_TYPES } = await import("../src/page-relay.ts");
    const bg = await listed();
    const payload = { file: TARGET, url: URL_AT, href: URL_AT, hash: `#/s/local:${HASH}`, tabId: 7, windowId: 3 };
    eq(await bg.send({ type: "OPEN_CHAT_PAGE", payload }, PAGE), { error: "refused" });
    eq(await bg.send({ type: "OPEN_CHAT_PAGE", requestId: "r1", payload }, PAGE), { error: "refused" });
    // Every page-started type and relay shape a page can reach, with the file payload: none opens or moves our page.
    const shapes = [
        ...[...PAGE_STARTED_TYPES].flatMap((t) => [{ type: t, payload }, { type: t, requestId: "r1", payload }]),
        ...Object.entries(HANDLE_MAP).flatMap(([k, v]) => [{ type: k, requestId: "r1", payload }, { type: v.type, requestId: "r1", payload }]),
    ];
    for (const m of shapes) {
        try { await Promise.race([bg.send(m, PAGE), new Promise((r) => setTimeout(() => r(undefined), 5))]); }
        catch { /* a page's shape that throws is refused too */ }
    }
    eq(bg.tabsCreated, [], "a page's shape opened a tab");
    eq(moves(bg), [], "a page's shape moved a tab");
    assert.equal(JSON.stringify([bg.tabsCreated, bg.tabsUpdated, bg.windowsUpdated, bg.tabMessages, ...calls(bg).slice(5)]).includes(PATH), false,
        "a page's payload reached a tab call, an answer or storage");
    // Control: the card's own request opens the chat page at the listed session.
    eq(await openAt(bg), { data: true });
    eq(bg.tabsCreated.map((t) => t.url), [URL_AT]);
});

test("an approved page's tab is refused too; the extension's card iframe in a page tab is the accepted one", T, async () => {
    const SITE = "https://evil.example/";
    const bg = await listed({
        siteGate: true,
        local: { ml_site_schema: 2, ml_site_always: ["https://evil.example", "https://site7.example"], ml_site_agents: { "https://evil.example": "always", "https://site7.example": "always" } },
        openTabs: [{ id: 7, windowId: 3, url: "https://site7.example/", title: "Site 7", active: true }],
    });
    const approved = { url: SITE, origin: "https://evil.example", tab: { id: 7, url: SITE, title: "Site 7" }, frameId: 0 };
    eq(await bg.send({ type: "OPEN_CHAT_PAGE", payload: { file: TARGET } }, approved), { error: "refused" });
    eq(await bg.send({ type: "OPEN_CHAT_PAGE", requestId: "r1", payload: { file: TARGET } }, approved), { error: "refused" });
    // A sender naming our file in its URL, from a page: the URL is the sender's, not ours.
    eq(await bg.send({ type: "OPEN_CHAT_PAGE", payload: { file: TARGET } }, { url: "https://evil.example/sidebar.html", origin: "https://evil.example", tab: { id: 9, url: SITE } }), { error: "refused" });
    eq(bg.tabsCreated, []);
    eq(moves(bg), []);
    // Control: our card iframe (extension URL, page tab set) is accepted.
    eq(await openAt(bg, { file: TARGET }, { url: "chrome-extension://test/sidebar.html", tab: { id: 9, url: SITE, title: "Site 9" }, frameId: 3 }), { data: true });
    eq(bg.tabsCreated.map((t) => t.url), [URL_AT]);
});

// --- the URL: and nothing else, whatever else the payload names (rows c, d, e, i) ---

test("a listed session and path open exactly chat.html#/s/local:<hash>, and the port gets the target as plain data", T, async () => {
    const bg = await listed();
    const before = plain([bg.stored, bg.localStore, bg.sessionStore, bg.tabMessages]);
    const payload = { file: TARGET, url: "https://evil.example/x", href: `${CHAT}#/s/local:bbbb0002/file/agent%2Fa.txt`, hash: `#/s/local:bbbb0002`, tabId: 99, windowId: 99 };
    eq(await openAt(bg, payload), { data: true });
    eq(bg.tabsCreated, [{ url: URL_AT }], "the opened URL is ours, the listed session's hash only");
    eq([bg.stored, bg.localStore, bg.sessionStore, bg.tabMessages], before, "the click wrote no store and sent no tab message");
    eq(moves(bg), []);
    eq(bg.windowsUpdated, []);
    const json = JSON.stringify(calls(bg));
    for (const s of ["evil.example", "bbbb0002", "a.txt", "%2F"]) assert.equal(json.includes(s), false, `a tab call or storage held ${s}`);
    for (const t of bg.tabsCreated) for (const s of ["agent/a.txt", "a.txt", "%2F"]) assert.equal(t.url.includes(s), false, `a created tab URL held ${s}`);
    const port = bg.connect("ml-sessions", chatSender(FIRST_TAB));
    eq(fileFrames(port), [{ type: "file", hash: HASH, path: PATH }], "exactly the target frame, nothing more");
});

test("an open chat tab is focused and sent to the session in place, and its tab id is the one the target is held for", T, async () => {
    const bg = await listed({ extensionTabs: [{ tabId: 7, windowId: 3, documentUrl: `${CHAT}#/s/local:bbbb0002` }] });
    eq(await openAt(bg), { data: true });
    eq(bg.tabsCreated, [], "no second chat page");
    eq(moves(bg), [[7, { active: true, url: URL_AT }]]);
    eq(bg.windowsUpdated, [[3, { focused: true }]]);
    const port = bg.connect("ml-sessions", chatSender(7));
    eq(fileFrames(port), [{ type: "file", hash: HASH, path: PATH }]);
});

test("an unknown, namespaced or malformed file target opens nothing and never falls back to the bare page", T, async () => {
    const bg = await listed();
    const bad = [
        { hash: "zzzz9999", path: PATH }, { hash: `local:${HASH}`, path: PATH }, { hash: `all:${HASH}`, path: PATH },
        { hash: HASH }, { path: PATH }, { hash: 7, path: PATH }, { hash: HASH, path: 7 }, { hash: HASH, path: null },
        { hash: HASH, path: ["agent/a.txt"] }, {}, null, [], "agent/a.txt", 42,
    ];
    for (const file of bad) {
        eq(await openAt(bg, { file }), { error: "refused" }, JSON.stringify(file));
    }
    eq(bg.tabsCreated, [], "no tab opened for a refused target");
    eq(moves(bg), [], "no tab moved for a refused target");
    eq(bg.windowsUpdated, []);
    // Control: the listed hash opens.
    eq(await openAt(bg), { data: true });
    eq(bg.tabsCreated.map((t) => t.url), [URL_AT]);
});

test("the path never reaches a URL, a tab call, a storage write or a log record, and arrives unaltered on the port", T, async () => {
    const paths = [
        "agent/a#b", "agent/a?b=c", "//evil.example/x", "javascript:alert(1)", "agent/../../secret",
        "agent/%2e%2e/%2f%23%3f", 'agent/"onclick="x', "agent/<img src=x onerror=alert(1)>",
        "s/local:zzzz9999/file/agent/a.txt", "agent/a b",
    ];
    const tokens = ["evil.example", "javascript:", "onerror", "<img", "%2e", "%2f", "\\\"onclick", "../../", "#b", "?b=c", "file/agent", "a b"];
    const bg = await listed();
    for (let i = 0; i < paths.length; i++) {
        const path = paths[i];
        eq(await openAt(bg, { file: { hash: HASH, path } }), { data: true }, path);
        eq(bg.tabsCreated[i], { url: URL_AT }, `the opened URL for ${path}`);
        const port = bg.connect("ml-sessions", chatSender(FIRST_TAB + i));
        eq(fileFrames(port), [{ type: "file", hash: HASH, path }], `the port frame for ${path}`);
    }
    await flush();
    const panel = { url: "chrome-extension://test/panel.html" };
    const hk = await bg.send({ type: "DUMP_HOUSEKEEPING" }, panel);
    const runLog = await bg.send({ type: "DUMP_RUN_LOG", payload: { run: HASH } }, { url: CHAT });
    const everything = JSON.stringify([...calls(bg), hk, runLog]);
    for (const path of paths) assert.equal(everything.includes(path), false, `a call, storage or log record held the path ${path}`);
    for (const t of tokens) assert.equal(everything.includes(t), false, `a call, storage or log record held ${t}`);
    for (const u of bg.tabsCreated) assert.equal(u.url, URL_AT, "every opened URL is the bare session address");
});

test("a file target with an address is refused, and a malformed file never opens the bare page", T, async () => {
    const bg = await listed();
    const both = [
        { address: "setting/apiKey", file: TARGET },
        { address: "settings/extension/backup", file: TARGET },
        { address: "tasks", file: TARGET },
        { address: "settings/extension/backup", file: {} },
    ];
    for (const payload of both) eq(await openAt(bg, payload), { error: "refused" }, JSON.stringify(payload));
    for (const file of [{}, { hash: HASH }, { path: PATH }, null, "agent/a.txt", { hash: "zzzz9999", path: PATH }])
        eq(await openAt(bg, { file }), { error: "refused" }, JSON.stringify(file));
    eq(bg.tabsCreated, [], "nothing opened, and never the bare chat page");
    eq(moves(bg), []);
    // Controls: an address alone still opens its view, and a listed target opens at the session.
    eq(await openAt(bg, { address: "settings/extension/backup" }), { data: true });
    eq(bg.tabsCreated.map((t) => t.url), [`${CHAT}#/settings/extension/backup`]);
    eq(await openAt(bg), { data: true });
    eq(bg.tabsCreated.map((t) => t.url), [`${CHAT}#/settings/extension/backup`, URL_AT]);
});

// --- the port frame: once, to the opened tab's chat page and nowhere else (rows j, k, l, m, n, race) ---

test("the target is sent once: a second port from the same tab gets no file frame", T, async () => {
    const bg = await listed();
    eq(await openAt(bg), { data: true });
    const first = bg.connect("ml-sessions", chatSender(FIRST_TAB));
    eq(fileFrames(first), [{ type: "file", hash: HASH, path: PATH }], "control: the first port gets the frame");
    const second = bg.connect("ml-sessions", chatSender(FIRST_TAB));
    assert.equal(second.messages[0].type, "runtime", "the second port is attached and served");
    eq(fileFrames(second), [], "the target is not sent again");
    eq(errorFrames(second), []);
});

test("a port from another tab, a page or another extension page gets no file frame and does not use the target up", T, async () => {
    const bg = await listed();
    eq(await openAt(bg), { data: true });
    const otherTab = bg.connect("ml-sessions", chatSender(FIRST_TAB + 1));
    eq(fileFrames(otherTab), [], "another tab's chat page");
    const page = bg.connect("ml-sessions", { url: "https://evil.example/", origin: "https://evil.example", tab: { id: FIRST_TAB } });
    assert.equal(page.wasDisconnected(), true, "a page's port is refused");
    eq(page.messages, []);
    const sidebar = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar.html", tab: { id: FIRST_TAB }, frameId: 2 });
    assert.equal(sidebar.messages[0].type, "runtime", "an extension page's port attaches");
    eq(fileFrames(sidebar), [], "another extension page in the opened tab");
    const devtools = bg.connect("ml-sessions", { url: "chrome-extension://test/panel.html" });
    eq(fileFrames(devtools), [], "a tabless extension page");
    // The target is still held for the opened tab's chat page: none of the ports above consumed it.
    const chat = bg.connect("ml-sessions", chatSender(FIRST_TAB));
    eq(fileFrames(chat), [{ type: "file", hash: HASH, path: PATH }], "the right tab's chat port still gets the frame");
});

test("a tab that closed before the send keeps nothing, even for a later port on the same id", T, async () => {
    const bg = await listed();
    eq(await openAt(bg), { data: true });
    bg.closeTab(FIRST_TAB);
    await flush();
    const reused = bg.connect("ml-sessions", chatSender(FIRST_TAB));
    assert.equal(reused.messages[0].type, "runtime");
    eq(fileFrames(reused), [], "a closed tab's target is dropped");
    eq(errorFrames(reused), []);
    const another = bg.connect("ml-sessions", chatSender(FIRST_TAB + 1));
    eq(fileFrames(another), []);
    eq(errorFrames(another), []);
    // Control: without the close, the same port gets the frame.
    const fresh = await listed();
    eq(await openAt(fresh), { data: true });
    const port = fresh.connect("ml-sessions", chatSender(FIRST_TAB));
    eq(fileFrames(port), [{ type: "file", hash: HASH, path: PATH }]);
});

test("a worker evicted before the send leaves the page at the session with no file frame and no error frame", T, async () => {
    const bg = await listed();
    eq(await openAt(bg), { data: true }, "control: the open is answered");
    eq(bg.tabsCreated.map((t) => t.url), [URL_AT], "control: at the session's address");
    // A new worker world, as after MV3 eviction: its memory never held the target.
    const next = await listed();
    const port = next.connect("ml-sessions", chatSender(FIRST_TAB));
    port.send({ type: "sessions" });
    await flush();
    assert.equal(port.messages[0].type, "runtime", "the port is attached");
    eq(fileFrames(port), []);
    eq(errorFrames(port), []);
    const answers = port.messages.filter((m) => m.type === "result").map((m) => m.result?.error);
    assert.equal(answers.some((e) => e != null && /file|target/i.test(JSON.stringify(e))), false, "no error names a lost file");
});

test("an open chat page with its port already connected gets the frame on that live port, address unchanged", T, async () => {
    const bg = await listed({ extensionTabs: [{ tabId: 7, windowId: 3, documentUrl: URL_AT }] });
    const live = bg.connect("ml-sessions", chatSender(7));
    assert.equal(live.messages[0].type, "runtime");
    eq(fileFrames(live), [], "nothing before the open");
    eq(await openAt(bg), { data: true });
    eq(bg.tabsCreated, []);
    eq(moves(bg), [[7, { active: true, url: URL_AT }]]);
    eq(bg.windowsUpdated, [[3, { focused: true }]]);
    eq(fileFrames(live), [{ type: "file", hash: HASH, path: PATH }], "the already-connected port gets it, once");
    eq(errorFrames(live), []);
});

test("a port that attaches before tabs.create resolves still gets the frame, once", T, async () => {
    const bg = await listed();
    const realCreate = bg.context.chrome.tabs.create;
    let release;
    bg.context.chrome.tabs.create = (props) => {
        const p = realCreate(props);
        return new Promise((resolve, reject) => { release = () => p.then(resolve, reject); });
    };
    const answer = openAt(bg);
    await flush();
    assert.equal(bg.tabsCreated.length, 1, "control: the worker asked for the chat tab");
    assert.equal(bg.tabsCreated[0].url, URL_AT);
    const port = bg.connect("ml-sessions", chatSender(FIRST_TAB));
    assert.equal(port.messages[0].type, "runtime");
    eq(fileFrames(port), [], "no frame while the tab id is not yet known");
    release();
    eq(await answer, { data: true });
    await flush();
    eq(fileFrames(port), [{ type: "file", hash: HASH, path: PATH }], "the frame arrives once the open resolves");
    const later = bg.connect("ml-sessions", chatSender(FIRST_TAB));
    eq(fileFrames(later), [], "and is not sent a second time");
});

// --- a privacy-covered tab's click opens the page and leaks nothing of that tab (row g) ---

test("a click from a privacy-covered tab opens at the file, and the covered page's URL, title or id crosses nowhere", T, async () => {
    const SALT = "0123456789abcdef0123456789abcdef0123";
    const SECRET = "https://vault.test/secret?token=T0K3N";
    const TITLE = "Vault Secret Page";
    const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
    const bg = await listed({
        local: { privacyModeSalt: SALT, privacyMode: { all: false, tabs: [9], urls: { 9: hashOf(SECRET) }, pending: [] } },
        session: { privacyModeSession: true },
        openTabs: [{ id: 9, windowId: 3, url: SECRET, title: TITLE, active: true, status: "complete" }],
    });
    const messagesAtStart = plain(bg.tabMessages);
    const covered = { url: "chrome-extension://test/sidebar.html", tab: { id: 9, url: SECRET, title: TITLE }, frameId: 3 };
    const callsBefore = bg.calls.length;
    eq(await openAt(bg, { file: TARGET }, covered), { data: true }, "the cover does not refuse the click");
    eq(bg.tabsCreated, [{ url: URL_AT }], "the opened address is the session's, not the covered tab's");
    eq(moves(bg), []);
    eq(bg.windowsUpdated, []);
    assert.equal(bg.calls.length, callsBefore, "no model call, no run");
    const port = bg.connect("ml-sessions", chatSender(FIRST_TAB));
    eq(fileFrames(port), [{ type: "file", hash: HASH, path: PATH }], "the frame carries only the hash and path");

    await flush();
    const panel = { url: "chrome-extension://test/panel.html" };
    const hk = await bg.send({ type: "DUMP_HOUSEKEEPING" }, panel);
    eq(bg.tabMessages, messagesAtStart, "no tab message was sent by the click");
    assert.equal(bg.tabMessages.some(([id]) => id === 9), false, "no message was addressed to the covered tab");
    const snapshot = JSON.stringify([...calls(bg), hk, URL_AT, fileFrames(port)]);
    for (const s of ["vault.test", "T0K3N", TITLE]) assert.equal(snapshot.includes(s), false, `the covered tab's ${JSON.stringify(s)} crossed`);
    assert.equal(snapshot.includes(`${SECRET}`), false, "the covered tab's URL crossed nowhere");
    assert.equal(snapshot.includes(JSON.stringify(SECRET).slice(1, -1)), false);
});

// --- a click naming a page-built chat's raw hash, whose session is indexed under the page's key ---

test("a click naming a page's raw hash while its session is indexed under the page's key opens nothing and changes no store", T, async () => {
    const SITE = "https://site7.example/";
    const ORIGIN = "https://site7.example";
    const RAW = "cccc0003";
    const bg = await listed({
        siteGate: true,
        local: { ml_site_schema: 2, ml_site_always: [ORIGIN, "https://site7.example"], ml_site_agents: { [ORIGIN]: "always", "https://site7.example": "always" } },
        openTabs: [{ id: 7, windowId: 3, url: SITE, title: "Site 7", active: true }],
    });
    const pageTab = { url: SITE, origin: ORIGIN, tab: { id: 7, url: SITE, title: "Site 7" }, frameId: 0 };
    const start = { kind: "chat", id: RAW, ts: 1000, save: true, session: { hash: RAW, turn: 0 }, request: { model: "m", messages: [{ role: "user", content: "hi" }] }, config: {} };
    await bg.send({ type: "ML_SESSION_EVENT", event: start }, pageTab);
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 5));
    const PK = pageKey(ORIGIN, RAW);
    assert.notEqual(PK, RAW);
    // Fixture: the page's session is indexed under its origin's key, not under the raw hash the page named.
    const port = bg.connect("ml-sessions", { url: "chrome-extension://test/panel.html" });
    port.send({ type: "sessions" });
    await flush();
    const indexed = new Set();
    for (const m of port.messages) {
        if (m.type !== "index") continue;
        if (m.update.type === "snapshot") for (const s of m.update.sessions) indexed.add(s.id.hash);
        else if (m.update.type === "upsert") indexed.add(m.update.session.id.hash);
    }
    assert.equal(indexed.has(PK), true, "fixture: indexed under the page's key");
    assert.equal(indexed.has(RAW), false, "fixture: the raw hash is not indexed");
    const before = plain([bg.stored, bg.localStore, bg.sessionStore, bg.tabMessages]);
    const card = { url: "chrome-extension://test/sidebar.html", tab: { id: 7, url: SITE, title: "Site 7" }, frameId: 3 };
    eq(await openAt(bg, { file: { hash: RAW, path: PATH } }, card), { error: "refused" }, "the raw hash names no listed session");
    eq(bg.tabsCreated, [], "nothing opened");
    eq(moves(bg), [], "no tab moved");
    eq(bg.windowsUpdated, []);
    eq([bg.stored, bg.localStore, bg.sessionStore, bg.tabMessages], before, "no store changed and no tab message was sent");
});

// --- the link and route shapes: a file path stays a plain label, never an address (row h) ---

test("a /file/ link and #/s/<key>/file/<path> address stay session-only, and a file path is no link address", T, async () => {
    const { parseRoute } = await import("../src/chat/route.ts");
    const { parseAddress, parseViewAddress } = await import("../src/link-address.ts");
    const KEY = `local:${HASH}`;
    const ROUTE_AT_FILE = `#/s/${KEY}/file/${PATH}`;
    eq(parseRoute(ROUTE_AT_FILE), { session: KEY }, "the route is the session alone");
    assert.equal("file" in parseRoute(ROUTE_AT_FILE), false, "the route carries no file field");
    assert.equal(JSON.stringify(parseRoute(ROUTE_AT_FILE)).includes(PATH), false, "the path is not in the route");
    for (const hash of [`#/s/${KEY}/file/`, `#/s/${KEY}/file/${encodeURIComponent(PATH)}`, `#/s/${KEY}/file/x/y`, `#/s/${KEY}/file/../../../etc`]) {
        eq(parseRoute(hash), { session: KEY }, hash);
    }
    assert.equal(parseViewAddress(`s/${KEY}/file/${PATH}`), null, "a file suffix is not a view address");
    assert.equal(parseViewAddress(`s/${KEY}/file/${PATH}`)?.session, undefined);
    assert.equal(parseAddress(`s/${KEY}/file/${PATH}`), null, "a file suffix is not a panel address");
    assert.equal(parseAddress(`s/${KEY}`), null);
    // Control: the session address itself resolves to the session view.
    eq(parseViewAddress(`s/${KEY}`), { session: KEY });
    eq(parseViewAddress(`s/${KEY}/summary/tasks`), { session: KEY, summary: "tasks" });
    eq(parseRoute(`#/s/${KEY}/summary/tasks`), { session: KEY, summary: "tasks" });
    eq(parseRoute(`#/settings/extension/backup`), { main: "settings", tab: "extension", anchor: "backup" });
});
