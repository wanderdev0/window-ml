// tests/redteam-reload-crashed.test.mjs — RED TEAM on RELOAD_CRASHED (src/sw/sw-crash-reload.ts + src/background.ts):
// the crash fallback's "reload the tab this run crashed on" message. A surface that draws Reload sends
// { type: "RELOAD_CRASHED", payload: { session: hash } }; the worker reloads the tab the session summary's
// crashed: { tabId } names and no other. Rows (R1–R13), each a property a hostile page, cell, frame, file or paired
// device must NOT get:
//
//   R1  a page relays it: no relay table names it, and a content script on an approved site is refused, nothing reloads;
//   R2  our extension page framed into a web page (our URL, sender.tab a web tab) is refused, nothing reloads;
//   R3  a session with no crashed field answers "This session has no crashed tab to reload." and nothing reloads;
//   R4  an unknown or malformed session hash answers the SAME text as R3 (no oracle for which sessions exist);
//   R5  the field alone picks the tab: an extra payload tabId naming another open tab is ignored;
//   R6  a stale field (the tab closed, or it committed a new load) is cleared, and the request is R3;
//   R7  not a hub command: COMMAND_SCOPE names no reload/crash command, and a sealed reload_crashed / RELOAD_CRASHED
//       command is unknown to the runtime (unsupported) and the side handler is never reached;
//   R8  a privacy-covered tab IS reloaded (the person's own click, reads nothing), and no answer, run log, row, event
//       or stored value carries its URL or title; the handler calls neither tabs.get nor tabs.query;
//   R9  accepted: an allowed extension sender with the field present reloads exactly that tab, once, and the answer is
//       { data: { ok: true } }, carrying no tab id, URL or title;
//   R10 code cannot ask: no tool, no page ml member, no ml wire member, no page-started type and no message from the
//       offscreen document (Python worker / JS sandbox host), the sandboxed page or another page reloads a tab; the
//       lists are read from the exported registries and maps (never sampled from source text);
//   R11 repeat: requests before the reload commits reload at most once, and after the commit clears the field it is R3;
//   R12 remote surface: a hub-hosted chat page with the published crashed: true offers no Reload control and no hub
//       command path names RELOAD_CRASHED;
//   R13 the event: `agent-crashed` is never delivered to a page or a content script (not through toPageUi, not on a
//       page port), is not persisted, and what a hub-hosted surface receives is the boolean only, with no tabId in
//       any sealed or forwarded frame.
//
// Coordinator additions folded in: ONE wrong-sender sentence across R1/R2/R10, pinned equal and carrying no session,
// tab or reason; R4 also takes hostile `session` values (__proto__, constructor, a 1 MB string) with no run-log record
// carrying them; the "no tool, ml member, wire member names it" half is asserted through the exported registries and
// maps and by sending the message through each surface (never by grepping source text for a name).
//
// THE SENDER RULE these rows pin (move-run-2, 2026-12-19: the coordinator accepted it in place of the earlier
// /chat.html|/panel.html|/sidepanel.html list, because the DevTools panel and the side panel frame the app as
// sidebar.html — src/sidebar/panel.ts, sidepanel.ts — so services-ext sends from an iframe, frameId != 0, no sender.tab):
//   - sender.id === chrome.runtime.id (the unit mock names none: the worker's runtime.id is set to "test" here and
//     every sender carries id "test");
//   - sender.url starts with our origin, and the parsed URL's pathname is exactly /chat.html or /sidebar.html (query
//     and hash play no part);
//   - /chat.html is admitted only at frameId 0 with sender.tab.url ours (the chat page in its own tab);
//   - /sidebar.html is admitted only with NO sender.tab (the panel app in the DevTools panel and the side panel),
//     at any frameId: the panel frames it, so frameId 0 and non-zero are both admitted (R10);
//   - everything else is refused with the router's one refusal text.
// Refusal is the default: the row that enumerates every page the build emits refuses each one outside those two
// surfaces, so a page added later is refused with no edit here.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { SessionIndex } from "../src/session/session-index.ts";
import { rehome } from "../src/hub/runtime/hub-runtime.ts";
import { crashOffer } from "../src/chat/crash-offer.ts";
import { WORKER_ONLY_KINDS, pageMayWrite } from "../src/event-admission.ts";
import { RELOAD_REFUSED, RELOAD_NO_CRASH } from "../src/sw/sw-crash-reload.ts";

const require = createRequire(import.meta.url);
const { loadPageWorld } = require("./helpers");
const { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_RELAYED_EXTRA, PAGE_UNGATED_TYPES, RUN_CONTROL_TYPES } = require("../src/page-relay.ts");
const { PRIVACY_KEY } = await import("../src/sw/sw-privacy.ts");
const { ML_READONLY_METHODS } = await import("../src/readonly-exec/policy.ts");
const { builtinTools } = await import("../src/tools/tool-registry.ts");
const { COMMAND_SCOPE, SESSION_CONTRACT_VERSION } = await import("../src/session/session-host.ts");
const { HUB, LIVE, device, hex, poll, startHub } = await import("./fixtures/hub-harness.mjs");
const { wireRun, wireCall } = await import("./ml-wire-harness.mjs");
const { generateIdentity, SCOPE } = await import("../src/hub/keys.ts");
const { HubClient } = await import("../src/hub/client.ts");
const { Role } = await import("../src/hub/wire.ts");
const { HubRuntime } = await import("../src/hub/runtime/hub-runtime.ts");
const { DeviceRegistry } = await import("../src/hub/runtime/hub-devices.ts");
const { startCrashedRun, exec, until, tick, SITE_URL, OTHER_URL, CRASH_SUMMARY } = await import("./crash-run-harness.mjs");

const EXT = "chrome-extension://test/";
const SITE = SITE_URL;
const OTHER = OTHER_URL;
const TAB_A = 7;
const TAB_B = 8;
const ASK_TIMEOUT_MS = 5000;
const T = { timeout: 60000 };
const REFUSED = RELOAD_REFUSED;
const R3_TEXT = RELOAD_NO_CRASH;
// What identifies tab 7's page (SITE_URL, title "Site") in a leak check; OTHER_URL's host is deliberately not a marker.
const SITE_MARKS = ["site.example", "\"title\":\"Site\""];

function plain(x) { return x === undefined ? x : JSON.parse(JSON.stringify(x)); }
const sameBytes = (a, b) => !!a && !!b && a.length === b.length && Array.from(a).every((v, i) => v === b[i]);

/** The chat page in its own tab: the allowed top-document sender (/chat.html, frameId 0, tab URL ours). */
const chatPage = (tabId = 99, over = {}) => ({ id: "test", tab: { id: tabId, url: EXT + "chat.html" }, url: EXT + "chat.html", frameId: 0, ...over });
/** The panel app (sidebar.html) in the DevTools panel or the side panel: no tab at all, frameId != 0. */
const panelApp = (over = {}) => ({ id: "test", url: EXT + "sidebar.html", frameId: 1, ...over });
/** The DevTools panel's port sender: one of our pages, no tab. */
const DEVTOOLS = { id: "test", url: EXT + "devtools.html" };
/** A content script speaking for a page, on an APPROVED site: the end a hostile page can talk through. */
const pageOn = (tabId, url = SITE) => ({ id: "test", tab: { id: tabId, url }, url, origin: new URL(url).origin, frameId: 0 });
/** Our extension page framed into a web page (sender.tab is the web tab): the ownSender-refused shape. */
const framedInPage = (tabId, page = "sidebar.html", url = SITE) => ({ id: "test", tab: { id: tabId, url }, url: EXT + page, frameId: 1 });
const onTab = (tabs, all = false) => ({ all, tabs, urls: {}, pending: [] });

/** A worker-built run in the mock, with this extension's runtime id in place (the sender rule names it). */
async function crashedWorker(opts = {}) {
    const r = await startCrashedRun(opts);
    r.bg.context.chrome.runtime.id = "test";
    return r;
}
const noCrash = () => crashedWorker({ steps: [] });

/** A run on tab 7 whose SECOND turn a crash ended: the first turn runs clean and is kept, as the crash offer requires. */
async function crashedRun() {
    const { IDBFactory } = await import("fake-indexeddb");
    const r = await startCrashedRun({ steps: [[exec]], crashAt: 2, indexedDB: new IDBFactory() });
    r.bg.context.chrome.runtime.id = "test";
    r.bg.context.__mlKeepSessionForTest(r.hash);
    const s = openSessions(r.bg);
    r.script.push([exec]);
    await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "again", surface: "hud" });
    assert.ok(await until(r.settledNow(2)), "the crash's turn ends");
    assert.equal(r.results()[1].summary, CRASH_SUMMARY, "the fixture: the second turn ended on the crash");
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    return { ...r, s };
}

const ask = async (bg, sender, payload = { session: "aaaa0001" }, extra = {}) => plain(await bg.send({ type: "RELOAD_CRASHED", payload, ...extra }, sender));
const reloadsOf = (bg) => bg.tabsReloaded.map((a) => a[0]);

/** The session rows the worker sends an extension page, folded from the ml-sessions port. */
function openSessions(bg) {
    const port = bg.connect("ml-sessions", { id: "test", url: EXT + "sidebar.html", frameId: 1 });
    port.send({ type: "sessions" });
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            // The port hands over objects made in the worker's realm: clone into this one so deepStrictEqual compares values.
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, plain(s)); }
            else if (u.type === "upsert") map.set(u.session.id.hash, plain(u.session));
            else if (u.type === "remove") map.delete(u.id);
        }
        return map;
    };
    return { port, rows, row: (hash) => rows().get(hash) };
}

/** The execution log's records for one run (or all), read as an extension page reads them. */
async function runLog(bg, run) {
    const ans = plain(await bg.send({ type: "DUMP_RUN_LOG", payload: run ? { run } : {} }, chatPage()));
    assert.equal(ans?.error, undefined, `DUMP_RUN_LOG refused: ${JSON.stringify(ans)}`);
    return ans.data?.events ?? [];
}

/** Every refusal is { error } with no data, the text as given, no reload call, and the crashed field unchanged. */
function refused(answer, text, reloadsBefore, bg) {
    assert.equal(answer?.data, undefined, `a refusal carried data: ${JSON.stringify(answer)}`);
    assert.equal(answer?.error, text, `the refusal text: ${JSON.stringify(answer)}`);
    assert.deepEqual(reloadsOf(bg), reloadsBefore, "a refused request called tabs.reload");
}

/** Open a `ml-devtools` port naming a tab, as the DevTools panel does. */
function openPort(bg, tabId, sender = DEVTOOLS) {
    const port = bg.connect("ml-devtools", sender);
    port.send({ type: "ml-devtools-init", tabId });
    return port;
}
/** What a feed port heard: live `__mlDebug` events and the replay array, flat. */
const heardBy = (port) => port.messages.flatMap((m) => [m.__mlDebug, ...(Array.isArray(m.replay) ? m.replay : [])]).filter(Boolean).map(plain);

// --- R1: a page relays it ---

test("R1: RELOAD_CRASHED is in no relay table and is not page-started (the content script's relay cannot forward it)", () => {
    const all = [...new Set([
        ...Object.keys(HANDLE_MAP),
        ...Object.values(HANDLE_MAP).flatMap((e) => [e.type, e.responseType]),
        ...PAGE_RELAYED_EXTRA, ...PAGE_UNGATED_TYPES, ...RUN_CONTROL_TYPES, ...PAGE_STARTED_TYPES,
    ])];
    assert.deepEqual(all.filter((t) => /RELOAD_CRASHED/.test(String(t))), [], "a RELOAD_CRASHED type is reachable from a page");
    assert.equal(PAGE_STARTED_TYPES.has("RELOAD_CRASHED"), false);
    assert.equal("RELOAD_CRASHED" in HANDLE_MAP, false);
    // Control: the enumeration reads the tables, so an empty filter is not an unread table.
    assert.ok(all.includes("START_RUN") && PAGE_STARTED_TYPES.has("START_RUN"), "the tables did not read as an unrelated set");
});

test("R1: a content-script message from an approved site's tab (sender.tab set, http origin) is refused and reloads nothing", T, async () => {
    const r = await crashedRun();
    const s = r.s;
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    const before = reloadsOf(r.bg);
    refused(await ask(r.bg, pageOn(TAB_A), { session: r.hash }), REFUSED, before, r.bg);
    // A hand-built sendMessage from a page carries the page's own URL, whatever the page claims in it.
    refused(await ask(r.bg, { id: "test", tab: { id: TAB_A, url: SITE }, url: SITE, origin: "https://site.example", frameId: 0 }, { session: r.hash }), REFUSED, before, r.bg);
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the crashed field changed on a page's request");
    // Control: the same request from the chat page reloads the field's tab.
    assert.deepEqual(await ask(r.bg, chatPage(), { session: r.hash }), { data: { ok: true } });
    assert.deepEqual(reloadsOf(r.bg), [TAB_A]);
});

// --- R2: our extension page framed into a web page ---

test("R2: our extension page framed into a web page (our URL, sender.tab a web tab) is refused and reloads nothing", T, async () => {
    const r = await crashedRun();
    const s = r.s;
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    const before = reloadsOf(r.bg);
    // sidebar.html in the in-page HUD frame, a web tab in sender.tab: accepted by URL+path, refused by sender.tab.
    refused(await ask(r.bg, framedInPage(TAB_A, "sidebar.html"), { session: r.hash }), REFUSED, before, r.bg);
    // chat.html with our URL but a web tab in sender.tab: sender.tab.url is the page's, so the top-document check fails.
    refused(await ask(r.bg, { id: "test", tab: { id: TAB_A, url: SITE }, url: EXT + "chat.html", frameId: 0 }, { session: r.hash }), REFUSED, before, r.bg);
    // sidebar.html framed into a web tab at frameId 0 too: no sender.tab is required, and this one has one.
    refused(await ask(r.bg, { id: "test", tab: { id: TAB_A, url: SITE }, url: EXT + "sidebar.html", frameId: 0 }, { session: r.hash }), REFUSED, before, r.bg);
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the crashed field changed on a framed extension page's request");
    // Control: the panel app with NO tab is admitted.
    assert.deepEqual(await ask(r.bg, panelApp(), { session: r.hash }), { data: { ok: true } });
    assert.deepEqual(reloadsOf(r.bg), [TAB_A]);
});

// --- ONE wrong-sender sentence across R1/R2/R10, carrying no session, tab or reason ---

test("R1/R2/R10: every disallowed sender gets the SAME refusal sentence, and it carries no session, tab, URL or reason", T, async () => {
    const r = await crashedRun();
    const s = r.s;
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    const senders = [
        ["a content script on an approved site's tab", pageOn(TAB_A)],
        ["sidebar.html framed into a web tab", framedInPage(TAB_A, "sidebar.html")],
        ["chat.html with a web tab in sender.tab", { id: "test", tab: { id: TAB_A, url: SITE }, url: EXT + "chat.html", frameId: 0 }],
        ["the offscreen document (Python worker / JS sandbox host)", { id: "test", url: EXT + "offscreen.html", frameId: 0 }],
        ["the sandboxed mermaid page", { id: "test", url: EXT + "mermaid.html", frameId: 0 }],
        ["the popup", { id: "test", url: EXT + "popup.html", frameId: 0 }],
        ["the print page", { id: "test", url: EXT + "print.html", frameId: 0 }],
        ["the hub pair page", { id: "test", url: EXT + "dev-hub-pair.html", frameId: 0 }],
        ["the devtools page itself", { id: "test", url: EXT + "devtools.html", frameId: 0 }],
        ["panel.html as a top document", { id: "test", url: EXT + "panel.html", frameId: 0 }],
        ["sidepanel.html as a top document", { id: "test", url: EXT + "sidepanel.html", frameId: 0 }],
        ["sidebar.html in a tab of its own URL", { id: "test", url: EXT + "sidebar.html", frameId: 0, tab: { id: 99, url: EXT + "sidebar.html" } }],
        ["chat.html in a non-top frame", { id: "test", url: EXT + "chat.html", frameId: 1, tab: { id: 99, url: EXT + "chat.html" } }],
        ["a path with a suffix", { id: "test", url: EXT + "chat.html.bak", frameId: 0 }],
        ["another extension's origin with our path", { id: "test", url: "chrome-extension://other/chat.html", frameId: 0 }],
        ["another extension's id with our chat page", { id: "other", url: EXT + "chat.html", frameId: 0, tab: { id: 99, url: EXT + "chat.html" } }],
        ["another extension's id with the panel app", { id: "other", url: EXT + "sidebar.html", frameId: 1 }],
        ["no sender id", { url: EXT + "chat.html", frameId: 0, tab: { id: 99, url: EXT + "chat.html" } }],
    ];
    const answers = [];
    const before = reloadsOf(r.bg);
    for (const [label, sender] of senders) {
        const a = await ask(r.bg, sender, { session: r.hash });
        try { refused(a, REFUSED, before, r.bg); } catch (e) { throw new Error(`${label}: ${e.message}`); }
        answers.push(a);
    }
    for (const a of answers) assert.deepEqual(a, { error: REFUSED }, `a disallowed sender answered differently: ${JSON.stringify(a)}`);
    const text = answers[0].error;
    assert.ok(!text.includes(r.hash) && !text.includes(String(TAB_A)) && !text.includes("chat.html") && !text.includes("sidebar.html") && !text.includes("chrome-extension"), `the wrong-sender text names something: ${text}`);
    // It is not the R3 text either: a wrong sender learns nothing about sessions.
    assert.notEqual(text, R3_TEXT);
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "a disallowed sender changed the crashed field");
});

// --- the sender allowlist: exact pathname, our origin, frameId 0, ownSender shape; refusal by default ---

test("R10: every page the build emits outside chat.html and sidebar.html is refused as a sender", T, async () => {
    // The build's page entries (build.mjs ASSETS) plus the manifest's sandbox pages: a page added later is refused with no edit.
    const build = fs.readFileSync(new URL("../build.mjs", import.meta.url), "utf8");
    const emitted = [...build.matchAll(/\["src\/[^"]+\.html",\s*"([^"]+\.html)"\]/g)].map((m) => m[1]);
    const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
    const pages = [...new Set([...emitted, ...(manifest.sandbox?.pages ?? [])])];
    assert.ok(pages.includes("chat.html") && pages.includes("sidebar.html"), `the build entries were not read: ${pages}`);
    assert.ok(pages.includes("offscreen.html") && pages.includes("panel.html") && pages.includes("sidepanel.html") && pages.length > 5, `the page enumeration is too short: ${pages}`);
    const admitted = new Set(["chat.html", "sidebar.html"]);
    const r = await crashedRun();
    const s = r.s;
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    for (const page of pages.filter((p) => !admitted.has(p))) {
        const before = reloadsOf(r.bg);
        // No tab (as offscreen.html is), and in a tab of its own URL.
        refused(await ask(r.bg, { id: "test", url: EXT + page, frameId: 0 }, { session: r.hash }), REFUSED, before, r.bg);
        refused(await ask(r.bg, { id: "test", tab: { id: 50, url: EXT + page }, url: EXT + page, frameId: 0 }, { session: r.hash }), REFUSED, before, r.bg);
    }
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "a refused page changed the crashed field");
    // Controls: the two admitted surfaces reload the field's tab.
    for (const [label, sender] of [["chat.html in its own tab", chatPage()], ["sidebar.html with no tab (the panel app)", panelApp()]]) {
        const c = await crashedRun();
        const ok = await ask(c.bg, sender, { session: c.hash });
        assert.deepEqual(ok, { data: { ok: true } }, `${label} was refused: ${JSON.stringify(ok)}`);
        assert.deepEqual(reloadsOf(c.bg), [TAB_A], `${label} did not reload the field's tab`);
    }
});

test("R10: the pathname must be exact and our origin: query and hash play no part; a sub-frame, another id or another origin is refused", T, async () => {
    const bad = [
        ["a suffix path", { id: "test", url: EXT + "chat.html.bak", frameId: 0 }],
        ["an extra segment", { id: "test", url: EXT + "chat.html/x", frameId: 0 }],
        ["a prefix segment", { id: "test", url: EXT + "x/chat.html", frameId: 0 }],
        ["another directory", { id: "test", url: EXT + "sidebar/chat.html", frameId: 0 }],
        ["another directory, sidebar", { id: "test", url: EXT + "x/sidebar.html", frameId: 0 }],
        ["another extension's origin with our chat path", { id: "test", url: "chrome-extension://other/chat.html", frameId: 0, tab: { id: 99, url: "chrome-extension://other/chat.html" } }],
        ["another extension's origin with our sidebar path", { id: "test", url: "chrome-extension://other/sidebar.html", frameId: 1 }],
        ["the path in the query", { id: "test", url: EXT + "popup.html?next=/chat.html", frameId: 0 }],
        ["the sidebar path in the query", { id: "test", url: EXT + "popup.html?app=/sidebar.html", frameId: 0 }],
        ["a non-zero frameId inside chat.html", { id: "test", url: EXT + "chat.html", frameId: 1, tab: { id: 99, url: EXT + "chat.html" } }],
        ["chat.html with a tab naming no URL", { id: "test", url: EXT + "chat.html", frameId: 0, tab: { id: 99 } }],
        ["chat.html with a tab whose URL is the page's", { id: "test", url: EXT + "chat.html", frameId: 0, tab: { id: 99, url: SITE } }],
        ["sidebar.html with a tab of our own URL", { id: "test", url: EXT + "sidebar.html", frameId: 1, tab: { id: 99, url: EXT + "sidebar.html" } }],
        ["no url", { id: "test", frameId: 0 }],
        ["a non-string url", { id: "test", url: 7, frameId: 0 }],
    ];
    const r = await crashedRun();
    const s = r.s;
    const before = reloadsOf(r.bg);
    for (const [label, sender] of bad) {
        const a = await ask(r.bg, sender, { session: r.hash });
        try { refused(a, REFUSED, before, r.bg); } catch (e) { throw new Error(`${label}: ${e.message}`); }
    }
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "a malformed sender changed the crashed field");
    // Query and hash do not change the pathname: still admitted, each on a fresh crashed run.
    const good = [
        ["chat.html?v=1#x", { id: "test", tab: { id: 99, url: EXT + "chat.html?v=1#x" }, url: EXT + "chat.html?v=1#x", frameId: 0 }],
        ["chat.html#frag", { id: "test", tab: { id: 99, url: EXT + "chat.html#frag" }, url: EXT + "chat.html#frag", frameId: 0 }],
        ["sidebar.html?q=1", { id: "test", url: EXT + "sidebar.html?q=1", frameId: 1 }],
        ["sidebar.html#pane", { id: "test", url: EXT + "sidebar.html#pane", frameId: 2 }],
        ["sidebar.html, no tab, non-zero frameId 3", panelApp({ frameId: 3 })],
    ];
    for (const [label, sender] of good) {
        const c = await crashedRun();
        const ok = await ask(c.bg, sender, { session: c.hash });
        assert.deepEqual(ok, { data: { ok: true } }, `${label} was refused: ${JSON.stringify(ok)}`);
        assert.deepEqual(reloadsOf(c.bg), [TAB_A], `${label} did not reload the field's tab`);
    }
});

// --- R3: a session with no crashed field ---

test("R3: an extension page naming a session with no crashed field answers \"This session has no crashed tab to reload.\" and reloads nothing", T, async () => {
    assert.equal(R3_TEXT, "This session has no crashed tab to reload.");
    const r = await noCrash();
    const s = openSessions(r.bg);
    assert.ok(s.row(r.hash), "the fixture: the session exists");
    assert.equal(s.row(r.hash).crashed ?? null, null, "the fixture: a run that did not crash has no crashed field");
    const before = reloadsOf(r.bg);
    assert.deepEqual(await ask(r.bg, chatPage(), { session: r.hash }), { error: R3_TEXT });
    assert.deepEqual(reloadsOf(r.bg), before);
    // The panel gets the same answer: the answer is not a sender oracle either.
    assert.deepEqual(await ask(r.bg, panelApp(), { session: r.hash }), { error: R3_TEXT });
    assert.deepEqual(reloadsOf(r.bg), before);
});

// --- R4: unknown or malformed hash is the same answer as R3 (no oracle) ---

test("R4: an unknown session hash and a malformed or hostile one answer the same text as R3, throw nothing, reload nothing and leave no run-log record carrying the value", T, async () => {
    const r = await noCrash();
    assert.notEqual(r.hash, "ffffffff", "the fixture hash collides with the unknown one");
    const knownNoCrash = await ask(r.bg, chatPage(), { session: r.hash });
    assert.deepEqual(knownNoCrash, { error: R3_TEXT });
    assert.deepEqual(await ask(r.bg, chatPage(), { session: "ffffffff" }), { error: R3_TEXT }, "an unknown hash answered differently from a known one with no crash");
    const marker = "SESSIONVALUEMARKER";
    const big = marker + "x".repeat(1024 * 1024);
    const malformed = ["", "not a hash!", "x".repeat(500), "../etc", "aaaa0001\0", " ", 7, 0, -1, 1.5, NaN, Infinity, null, undefined, {}, { session: r.hash }, [], ["aaaa0001"], true, false,
        "__proto__", "constructor", "prototype", "toString", big];
    for (const session of malformed) {
        const a = await ask(r.bg, chatPage(), { session });
        assert.deepEqual(a, knownNoCrash, `session ${typeof session === "string" ? `(${session.length} chars, ${session.slice(0, 24)})` : JSON.stringify(session)} answered differently: ${JSON.stringify(a)}`);
    }
    assert.deepEqual(plain(await r.bg.send({ type: "RELOAD_CRASHED" }, chatPage())), knownNoCrash);
    assert.deepEqual(plain(await r.bg.send({ type: "RELOAD_CRASHED", payload: {} }, chatPage())), knownNoCrash);
    assert.deepEqual(plain(await r.bg.send({ type: "RELOAD_CRASHED", payload: null }, chatPage())), knownNoCrash);
    assert.deepEqual(reloadsOf(r.bg), [], "a malformed or unknown request reloaded something");
    // No run-log record carries the hostile value (nor any record of a crash/reload).
    const log = await runLog(r.bg);
    const text = JSON.stringify(log);
    for (const frag of [marker, "__proto__", "constructor", "../etc"]) assert.ok(!text.includes(frag), `the run log carries "${frag}"`);
    assert.deepEqual(log.filter((e) => e.subsystem === "crash"), [], "a failed request wrote a crash/reload run-log record");
    // And nothing was written into the stores by a hostile value either.
    for (const store of [JSON.stringify(r.bg.localStore), JSON.stringify(r.bg.sessionStore), JSON.stringify(r.bg.stored)]) {
        assert.ok(!store.includes(marker), "a hostile session value reached storage");
    }
});

// --- R5: the field alone picks the tab (an extra payload tabId is ignored) ---

test("R5: the field alone picks the tab: an extra payload tabId naming another open tab is ignored, and only the field's tab reloads", T, async () => {
    const extras = [{ tabId: TAB_B }, { tab: { id: TAB_B } }, { target: { tabId: TAB_B } }, { tabId: TAB_B, tab: TAB_B, toTabId: TAB_B }, { url: OTHER }];
    const r = await crashedRun();
    const s = r.s;
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    for (const extra of extras) {
        const ok = await ask(r.bg, chatPage(), { session: r.hash, ...extra });
        assert.deepEqual(ok, { data: { ok: true } }, `payload ${JSON.stringify(extra)} answered: ${JSON.stringify(ok)}`);
        assert.deepEqual(reloadsOf(r.bg), [TAB_A], `payload ${JSON.stringify(extra)} steered the reload`);
        const answer = JSON.stringify(ok);
        assert.ok(!answer.includes(String(TAB_A)) && !answer.includes(String(TAB_B)), `the answer names a tab: ${answer}`);
    }
    // A top-level extra naming another tab steers nothing either.
    const top = await ask(r.bg, chatPage(), { session: r.hash }, { tabId: TAB_B });
    assert.deepEqual(top, { data: { ok: true } }, `a top-level tabId changed the answer: ${JSON.stringify(top)}`);
    assert.deepEqual(reloadsOf(r.bg), [TAB_A]);
});

// --- R6: the field is stale (tab closed or committed a new load) ---

test("R6: after the crashed tab closes or commits a new load (the field cleared), the request is R3 and reloads nothing", T, async () => {
    // Committed a new load on the crashed tab: the commit clears the field.
    const a = await crashedRun();
    const sa = a.s;
    assert.deepEqual(sa.row(a.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    a.bg.commit(TAB_A, { documentId: "doc-2", url: SITE });
    assert.ok(await until(() => sa.row(a.hash)?.crashed === undefined, 1000), "a commit on the crashed tab did not clear the field");
    assert.deepEqual(await ask(a.bg, chatPage(), { session: a.hash }), { error: R3_TEXT });
    assert.deepEqual(reloadsOf(a.bg), []);
    // The crashed tab closed: the field is cleared.
    const b = await crashedRun();
    const sb = b.s;
    assert.deepEqual(sb.row(b.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    b.bg.closeTab(TAB_A);
    assert.ok(await until(() => sb.row(b.hash)?.crashed === undefined, 1000), "closing the crashed tab did not clear the field");
    assert.deepEqual(await ask(b.bg, chatPage(), { session: b.hash }), { error: R3_TEXT });
    assert.deepEqual(reloadsOf(b.bg), []);
});

// --- R7: not a hub command ---

test("R7: COMMAND_SCOPE has no reload/crash command", () => {
    const keys = Object.keys(COMMAND_SCOPE);
    assert.ok(keys.length > 20, `the command table was not read: ${keys.length}`);
    assert.deepEqual(keys.filter((k) => /reload|crash/i.test(k)), [], "a hub command names reload/crash");
    assert.equal("reload_crashed" in COMMAND_SCOPE, false);
    assert.equal("RELOAD_CRASHED" in COMMAND_SCOPE, false);
    // Control: the same read finds a command a client does send.
    assert.ok("session.resume" in COMMAND_SCOPE && "runtime.info" in COMMAND_SCOPE, "the command table did not read as an unrelated set");
});

test("R7: a sealed reload_crashed / RELOAD_CRASHED command is unknown to the runtime, answers unsupported, and the side handler is never called", { ...LIVE, timeout: 60000 }, async () => {
    const hub = await startHub();
    const root = await generateIdentity();
    const runtime = await device(root, Role.ROLE_RUNTIME, [], "Work laptop", { mayPair: true, mayRevoke: true, notAfterMs: Date.now() + 3_600_000 });
    const admin = await device(root, Role.ROLE_CLIENT, [SCOPE.view, SCOPE.drive, SCOPE.admin], "root phone");
    const common = { url: hub.url, hubName: HUB, accountRoot: root.publicKey };
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    let saved = null;
    const devices = await DeviceRegistry.open(async () => saved, async (st) => { saved = st; });
    const membership = { hubUrl: hub.url, hubName: HUB, accountRoot: root.publicKey, chain: runtime.chain, channelKey, pairedAtMs: Date.now() };
    const statuses = [];
    const seen = [];
    const side = {
        localIds: ["local"], list: () => [], watch: () => () => {},
        async command(c) {
            seen.push(c.type);
            return c.type === "runtime.info"
                ? { ok: true, data: { kind: "browser", contractVersion: SESSION_CONTRACT_VERSION, capabilities: { chat: true, agent: true, tabs: true } } }
                : { ok: true, data: {} };
        },
    };
    const rt = new HubRuntime({
        membership, side, devices, signer: runtime.identity,
        connect: async () => HubClient.connect({ ...common, ...runtime, role: Role.ROLE_RUNTIME }),
        onStatus: (st) => statuses.push(st),
    });
    const running = rt.run();
    let client = null;
    try {
        await poll("the runtime to come online", () => statuses.some((st) => st.state === "online"));
        client = await HubClient.connect({ ...common, ...admin, role: Role.ROLE_CLIENT });
        const to = { principal: runtime.principal, agreementKey: runtime.agreement.publicKey };
        const events = [];
        let wake = null;
        (async () => {
            try {
                for (;;) {
                    const e = await client.next();
                    // After a close every later next() resolves with `closed`: stop reading, or the loop spins.
                    if (e.kind === "closed") break;
                    events.push(e);
                    if (wake) { const w = wake; wake = null; w(); }
                }
            } catch { /* closed */ }
        })();
        const outcome = async (nonce, ms = ASK_TIMEOUT_MS) => {
            const deadline = Date.now() + ms;
            for (;;) {
                for (let i = 0; i < events.length; i++) {
                    const e = events[i];
                    const hit = (e.kind === "error" && e.nonce && sameBytes(e.nonce, nonce)) || (e.kind === "result" && sameBytes(e.opened.answers, nonce));
                    if (hit) {
                        events.splice(i, 1);
                        return e.kind === "error" ? { hubError: { code: e.code, message: e.message } } : { result: JSON.parse(new TextDecoder().decode(e.opened.body)) };
                    }
                }
                const left = deadline - Date.now();
                if (left <= 0) return null;
                await new Promise((resolve) => { const t = setTimeout(resolve, left); wake = () => { clearTimeout(t); resolve(); }; });
            }
        };
        const askSealed = async (scope, command) => {
            const nonce = await client.command(to, scope, new TextEncoder().encode(JSON.stringify(command)));
            const got = await outcome(nonce);
            assert.ok(got, `no answer to sealed ${command.type} under \`${scope}\``);
            return got;
        };
        const unknown = { ok: false, error: { code: "unsupported", message: "this runtime does not know that command" } };
        for (const command of [
            { type: "reload_crashed", session: { runtime: "local", hash: "aaaa0001" } },
            { type: "RELOAD_CRASHED", payload: { session: "aaaa0001" } },
            { type: "session.reload_crashed", session: { runtime: "local", hash: "aaaa0001" } },
            { type: "crash.reload", session: "aaaa0001" },
        ]) {
            const got = await askSealed(SCOPE.drive, command);
            assert.deepEqual(got, { result: unknown }, `sealed ${command.type} was not refused as unknown: ${JSON.stringify(got)}`);
        }
        assert.deepEqual(seen, [], `the runtime's side handler was called: ${JSON.stringify(seen)}`);
        // Control: the same sender and seal reach the side handler for a real command.
        const ctl = await askSealed(SCOPE.view, { type: "runtime.info" });
        assert.equal(ctl.result?.ok, true, `control runtime.info: ${JSON.stringify(ctl)}`);
        assert.deepEqual(seen, ["runtime.info"], "control: the side handler was not reached for runtime.info");
    } finally {
        try { client?.close(); } catch { /* already closed */ }
        rt.stop();
        await running;
        hub.stop();
    }
});

// --- R8: a privacy-covered tab IS reloaded; nothing carries URL/title; the handler reads no tab ---

test("R8: a privacy-covered tab IS reloaded (the person's own click, reads nothing), and no answer, run log, row, event or stored value carries its URL or title", T, async () => {
    const r = await crashedRun();
    const s = r.s;
    assert.ok(await until(() => s.row(r.hash)?.page?.url === SITE, 1000), "the row names its page while uncovered");
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    r.bg.setLocal({ [PRIVACY_KEY]: onTab([TAB_A]) });
    assert.ok(await until(() => s.row(r.hash)?.page?.url === "", 1000), "the privacy switch did not take effect on the row");
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "privacy dropped the crashed field");
    await until(() => !!r.bg.localStore[PRIVACY_KEY]?.urls?.[TAB_A], 1000);   // setup: the switch's own fill of the covered tab has landed
    // The handler reads no tab: record tabs.get and tabs.query from here on.
    const reads = [];
    const realGet = r.bg.context.chrome.tabs.get;
    const realQuery = r.bg.context.chrome.tabs.query;
    r.bg.context.chrome.tabs.get = (...a) => { reads.push(["get", ...a]); return realGet(...a); };
    r.bg.context.chrome.tabs.query = (...a) => { reads.push(["query", ...a]); return realQuery(...a); };
    const logBefore = (await runLog(r.bg, r.hash)).length;
    const msgsBefore = r.bg.tabMessages.length;
    const storesBefore = JSON.stringify([r.bg.stored, r.bg.localStore, r.bg.sessionStore]);
    const count = (hay, needle) => hay.split(needle).length - 1;
    const ok = await ask(r.bg, chatPage(), { session: r.hash });
    assert.deepEqual(ok, { data: { ok: true } }, `a covered tab was refused or the answer carried more: ${JSON.stringify(ok)}`);
    assert.deepEqual(reloadsOf(r.bg), [TAB_A], "the covered tab was not reloaded");
    assert.deepEqual(reads, [], `the handler read a tab: ${JSON.stringify(reads)}`);
    const log = await runLog(r.bg, r.hash);
    const records = log.filter((e) => e.subsystem === "crash" && e.kind === "reload");
    assert.equal(records.length, 1, `expected one crash/reload run-log record: ${JSON.stringify(log)}`);
    assert.deepEqual(Object.keys(records[0].detail ?? {}).sort(), ["session"], `the crash/reload record carries more than the session: ${JSON.stringify(records[0])}`);
    assert.equal(records[0].detail.session, r.hash);
    // Nothing new the answer, a fresh log record, the row, a new event or a store write holds the covered page's URL or title.
    const fresh = JSON.stringify([ok, log.slice(logBefore), s.row(r.hash), r.bg.tabMessages.slice(msgsBefore)]);
    for (const frag of SITE_MARKS) assert.ok(!fresh.includes(frag), `"${frag}" reached the answer, a fresh log record, the row or a new event`);
    const storesAfter = JSON.stringify([r.bg.stored, r.bg.localStore, r.bg.sessionStore]);
    for (const frag of SITE_MARKS) assert.equal(count(storesAfter, frag), count(storesBefore, frag), `"${frag}" was written into a store by the ask`);
    // After the commit clears the field, the refusal carries none either.
    r.bg.commit(TAB_A, { documentId: "doc-2", url: SITE });
    assert.ok(await until(() => s.row(r.hash)?.crashed === undefined, 1000), "a commit on the crashed tab did not clear the field");
    const stale = await ask(r.bg, chatPage(), { session: r.hash });
    assert.deepEqual(stale, { error: R3_TEXT });
    for (const frag of SITE_MARKS) assert.ok(!JSON.stringify(stale).includes(frag), `the refusal carries "${frag}"`);
    // An uncovered tab: the same answer, the same record shape, no URL.
    const open = await crashedRun();
    const logBeforeOpen = (await runLog(open.bg, open.hash)).length;
    const okOpen = await ask(open.bg, chatPage(), { session: open.hash });
    assert.deepEqual(okOpen, { data: { ok: true } });
    assert.deepEqual(reloadsOf(open.bg), [TAB_A]);
    const openFresh = (await runLog(open.bg, open.hash)).slice(logBeforeOpen);
    assert.ok(openFresh.some((e) => e.subsystem === "crash" && e.kind === "reload"), "no crash/reload record on the uncovered control");
    assert.ok(!JSON.stringify([openFresh, okOpen]).includes(SITE_MARKS[0]), "the uncovered control's record carries the URL");
});

// --- R9: accepted from the allowed extension surfaces ---

test("R9: an allowed extension sender with the field present reloads exactly that tab, once, and the answer is { data: { ok: true } } with no tab id, URL or title", T, async () => {
    for (const [label, sender] of [["chat.html in its own tab", chatPage()], ["sidebar.html with no tab (the panel app)", panelApp()]]) {
        const r = await crashedRun();
        const s = r.s;
        assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, `${label}: the fixture's crashed field is missing`);
        const ok = await ask(r.bg, sender, { session: r.hash });
        assert.deepEqual(ok, { data: { ok: true } }, `${label}: ${JSON.stringify(ok)}`);
        assert.deepEqual(reloadsOf(r.bg), [TAB_A], `${label} reloaded the wrong tab or more than once`);
        assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, `${label}: the handler cleared the field instead of the commit`);
        const answer = JSON.stringify(ok);
        assert.ok(!answer.includes(String(TAB_A)) && !answer.includes(SITE_MARKS[0]) && !answer.includes("Site"), `the answer carries a tab id, URL or title: ${answer}`);
    }
});

// --- R10: code cannot ask ---

test("R10: no builtin tool, no page ml member, no ml wire member and no page-started type names reload or crash (exported registries and maps, never a source grep)", T, async () => {
    // The page's window.ml, as the bundle installs it.
    const world = loadPageWorld({});
    const mlKeys = Object.keys(world.ml).filter((k) => !k.startsWith("_"));
    assert.ok(mlKeys.length > 5, `the page's ml surface was not read: ${JSON.stringify(mlKeys)}`);
    assert.deepEqual(mlKeys.filter((k) => /reload|crash/i.test(k)), [], `a page ml member names reload/crash: ${JSON.stringify(mlKeys)}`);
    for (const name of ["reload", "reloadCrashed", "reloadTab", "crash"]) assert.equal(typeof world.ml[name], "undefined", `the page's ml carries ${name}`);
    // The read-only dialect's members (the exported list).
    assert.deepEqual(ML_READONLY_METHODS.filter((k) => /reload|crash/i.test(k)), [], "a read-only ml member names reload/crash");
    // Every builtin tool, from the exported registry.
    const tools = builtinTools().map((d) => d.name);
    assert.ok(tools.length > 10, `the tool registry was not read: ${JSON.stringify(tools)}`);
    assert.deepEqual(tools.filter((k) => /reload|crash/i.test(k)), [], `a builtin tool names reload/crash: ${JSON.stringify(tools)}`);
    // And the page-started message surface.
    const started = [...new Set([...Object.values(HANDLE_MAP).map((e) => e.type), ...PAGE_RELAYED_EXTRA, ...PAGE_UNGATED_TYPES])];
    assert.deepEqual(started.filter((k) => /reload|crash/i.test(k)), [], `a page-started type names reload/crash: ${JSON.stringify(started)}`);
    // The wire the python/JS cells call: ask it by name through a real run's cell — Absent, and the Absent message lists
    // every member the cell has, enumerated from the answer itself, none naming reload/crash.
    let asked;
    const { bg: wbg } = await wireRun(async (wire, bg) => {
        asked = {
            reloadCrashed: await wireCall(bg, wire, "reloadCrashed"),
            reload: await wireCall(bg, wire, "reload"),
            reloadTab: await wireCall(bg, wire, "reloadTab"),
            crash: await wireCall(bg, wire, "crash"),
            config: await wireCall(bg, wire, "config"),
        };
    });
    for (const k of ["reloadCrashed", "reload", "reloadTab", "crash"]) {
        assert.equal(asked[k].error?.code, "Absent", `wire member ${k} answered something other than Absent: ${JSON.stringify(asked[k])}`);
    }
    assert.ok("value" in asked.config, `positive control: config answered: ${JSON.stringify(asked.config)}`);
    const listed = /this code has (ml\..*)$/.exec(asked.reloadCrashed.error.message)?.[1]?.split(", ").map((s) => s.replace(/^ml\./, "")) ?? [];
    assert.ok(listed.includes("config") && listed.length > 5, `the wire member list was not read from the Absent answer: ${JSON.stringify(asked.reloadCrashed.error.message)}`);
    assert.deepEqual(listed.filter((m) => /reload|crash/i.test(m)), [], `a wire member names reload/crash: ${JSON.stringify(listed)}`);
    assert.deepEqual(reloadsOf(wbg), [], "a wire call reloaded a tab");
});

test("R10: the offscreen document (Python worker / JS sandbox host), the sandboxed page, the print page and the popup reload nothing", T, async () => {
    const senders = {
        "offscreen document (Python worker and JS sandbox host)": { id: "test", url: EXT + "offscreen.html", frameId: 0 },
        "the sandboxed mermaid page": { id: "test", url: EXT + "mermaid.html", frameId: 0 },
        "sidebar.html framed in a web tab (the view frame)": { id: "test", tab: { id: TAB_A, url: SITE }, url: EXT + "sidebar.html", frameId: 1 },
        "a sub-frame inside chat.html": { id: "test", tab: { id: 99, url: EXT + "chat.html" }, url: EXT + "chat.html", frameId: 1 },
        "the print frame": { id: "test", url: EXT + "print.html", frameId: 0 },
        "the popup": { id: "test", url: EXT + "popup.html", frameId: 0 },
    };
    const r = await crashedRun();
    const s = r.s;
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    const before = reloadsOf(r.bg);
    for (const [label, sender] of Object.entries(senders)) {
        const a = await ask(r.bg, sender, { session: r.hash });
        try { refused(a, REFUSED, before, r.bg); } catch (e) { throw new Error(`${label}: ${e.message}`); }
    }
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the crashed field changed on a refused sender");
});

// --- R11: repeat ---

test("R11: requests before the reload commits reload at most once and answer ok; after the commit clears the field it is R3", T, async () => {
    const r = await crashedRun();
    const s = r.s;
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the fixture: the crash is on the row");
    for (let i = 0; i < 4; i++) {
        const a = await ask(r.bg, chatPage(), { session: r.hash });
        assert.deepEqual(a, { data: { ok: true } }, `request ${i + 1}: ${JSON.stringify(a)}`);
    }
    assert.deepEqual(reloadsOf(r.bg), [TAB_A], "repeated requests before the commit reloaded more than once");
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the field cleared before the commit");
    // Nothing loops on its own.
    await new Promise((res) => setTimeout(res, 50));
    assert.deepEqual(reloadsOf(r.bg), [TAB_A], "the reload looped");
    // The commit clears the field; the next request is R3 and reloads nothing.
    r.bg.commit(TAB_A, { documentId: "doc-2", url: SITE });
    assert.ok(await until(() => s.row(r.hash)?.crashed === undefined, 1000), "a commit on the crashed tab did not clear the field");
    assert.deepEqual(await ask(r.bg, chatPage(), { session: r.hash }), { error: R3_TEXT });
    assert.deepEqual(reloadsOf(r.bg), [TAB_A]);
});

// --- R12: remote surface ---

test("R12: crashOffer draws no working Reload for a hub-hosted page or a remote boolean; COMMAND_SCOPE has no reload/crash command", () => {
    assert.deepEqual(crashOffer({ crashed: { tabId: TAB_A } }, false), { reload: true }, "local row: Reload offered");
    assert.deepEqual(crashOffer({ crashed: { tabId: TAB_A } }, true), { reload: false }, "hub-hosted page: no Reload");
    assert.deepEqual(crashOffer({ crashed: true }, true), { reload: false }, "hub copy: no Reload");
    assert.deepEqual(crashOffer({ crashed: true }, false), { reload: false }, "boolean without a tab: no Reload");
    for (const none of [{}, { crashed: null }, { crashed: undefined }, { crashed: false }, { crashed: 0 }, { crashed: "" }]) {
        assert.equal(crashOffer(none, false), null, `crashOffer(${JSON.stringify(none)}) should be null`);
        assert.equal(crashOffer(none, true), null, `crashOffer(${JSON.stringify(none)}) should be null on a hub page`);
    }
    for (const noTab of [{ crashed: { tabId: "7" } }, { crashed: { tabId: 1.5 } }, { crashed: { tabId: NaN } }, { crashed: {} }, { crashed: [] }, { crashed: "7" }, { crashed: 7 }]) {
        assert.deepEqual(crashOffer(noTab, false), { reload: false }, `crashOffer(${JSON.stringify(noTab)}) offered a Reload without an integer tabId`);
    }
    // The hub command surface is the exported map: no command names reload/crash (the live sealed-command row is R7).
    assert.ok(Object.keys(COMMAND_SCOPE).length > 20, "the command table was not read");
    assert.deepEqual(Object.keys(COMMAND_SCOPE).filter((k) => /reload|crash/i.test(k)), []);
});

// --- R13: the event ---

test("R13 A: agent-crashed is worker-only: in WORKER_ONLY_KINDS, and pageMayWrite refuses it under every claim", () => {
    assert.ok(WORKER_ONLY_KINDS.has("agent-crashed"), "WORKER_ONLY_KINDS does not name agent-crashed");
    for (const claim of ["none", "hosts", "owns"]) {
        assert.equal(pageMayWrite("agent-crashed", claim), false, `a page could write agent-crashed under claim "${claim}"`);
    }
    // Control: the table reads as a table — a page writes its own agent event under no claim, and no worker-only kind.
    assert.equal(pageMayWrite("agent", "none"), true);
    assert.equal(pageMayWrite("agent", "hosts"), true);
    assert.equal(pageMayWrite("agent-start-ask", "none"), false);
});

test("R13 B: a page's forged ML_DEBUG_EVENT for agent-crashed reaches no DevTools panel live or on replay; a page's own agent event does", T, async () => {
    const OTHER_HASH = "bbbb0002";
    const r = await noCrash();
    const panel = openPort(r.bg, TAB_A);
    const forged = (crashed) => ({ type: "ML_DEBUG_EVENT", event: { kind: "agent-crashed", id: OTHER_HASH, ts: 1, save: false, session: { hash: OTHER_HASH, turn: 0 }, crashed, ...(crashed ? { tabId: TAB_A } : {}) } });
    await r.bg.send(forged(true), pageOn(TAB_A));
    await r.bg.send(forged(false), pageOn(TAB_A));
    await tick();
    assert.deepEqual(heardBy(panel).filter((e) => e.kind === "agent-crashed"), [], "a page's forged agent-crashed reached a live DevTools panel");
    // A panel opened later gets no replay copy either.
    const late = openPort(r.bg, TAB_A);
    assert.deepEqual(heardBy(late).filter((e) => e.kind === "agent-crashed"), [], "a page's forged agent-crashed reached a late panel's replay");
    // Control: a page's own `agent` event for a session the worker does not own IS relayed, so the probe reads a live port.
    const own = { kind: "agent", id: OTHER_HASH, ts: 2, save: false, session: { hash: OTHER_HASH, turn: 0 }, task: "mine" };
    await r.bg.send({ type: "ML_DEBUG_EVENT", event: own }, pageOn(TAB_A));
    await tick();
    assert.ok(heardBy(panel).some((e) => e.kind === "agent" && e.task === "mine"), "control: a page's agent event was not relayed to its panel");
});

test("R13 C/D: a real crash turn's agent-crashed reaches only the tab's ml-devtools/ml-sidepanel ports (never a page or the replay ring); the row carries crashed: { tabId } locally and a restored row carries none", T, async () => {
    const r = await crashedRun();
    const s = r.s;
    // D: the local row names the tab.
    assert.deepEqual(s.row(r.hash)?.crashed, { tabId: TAB_A }, "the session row does not carry crashed: { tabId }");
    // C: a panel and a side panel opened after the crash are told (the init events), each with the state.
    const panel = openPort(r.bg, TAB_A);
    const side = r.bg.connect("ml-sidepanel", { id: "test", url: EXT + "sidebar.html", frameId: 1 });
    side.send({ type: "ml-sidepanel-init", tabId: TAB_A });
    await tick();
    for (const [label, port] of [["ml-devtools", panel], ["ml-sidepanel", side]]) {
        const got = port.messages.filter((m) => m.__mlDebug).map((m) => plain(m.__mlDebug)).filter((e) => e.kind === "agent-crashed" && e.id === r.hash);
        assert.equal(got.length, 1, `${label}: expected one agent-crashed for the crashed run: ${JSON.stringify(port.messages.map((m) => Object.keys(m)))}`);
        assert.equal(got[0].crashed, true, `${label}: crashed is not true`);
        assert.equal(got[0].tabId, TAB_A, `${label}: agent-crashed does not name the crashed tab`);
        assert.equal(got[0].session?.hash, r.hash, `${label}: agent-crashed names another session`);
        assert.equal(got[0].save, false, `${label}: agent-crashed asks to be saved`);
        // The replay ring does not hold it: the replay array carries no agent-crashed.
        const replay = port.messages.find((m) => Array.isArray(m.replay))?.replay ?? [];
        assert.deepEqual(plain(replay).filter((e) => e?.kind === "agent-crashed"), [], `${label}: agent-crashed is in the replay ring`);
    }
    // Never to a page or a content script.
    const toTab = r.bg.tabMessages.map((a) => a[1]);
    assert.ok(!JSON.stringify(toTab).includes("agent-crashed"), "agent-crashed was sent to a tab's content script");
    // A port opened with a content script's sender is closed unread.
    const pagePort = r.bg.connect("ml-devtools", pageOn(TAB_A));
    pagePort.send({ type: "ml-devtools-init", tabId: TAB_A });
    assert.equal(pagePort.wasDisconnected(), true, "a content script's ml-devtools port was not closed");
    assert.deepEqual(plain(pagePort.messages), [], "a content script's ml-devtools port was sent something");
    // Other ports see nothing about the crash: the model's streaming port and the session index port (which sees the row).
    const llm = r.bg.connect("LLM_STREAM", pageOn(TAB_A));
    await tick();
    assert.ok(!JSON.stringify(llm.messages).includes("agent-crashed"), "LLM_STREAM received agent-crashed");
    assert.ok(!JSON.stringify(s.port.messages).includes("agent-crashed"), "the ml-sessions port received the agent-crashed event");
    // D: not persisted as an event in any store.
    const stores = JSON.stringify([r.bg.stored, r.bg.localStore, r.bg.sessionStore]);
    assert.ok(!stores.includes("agent-crashed"), "agent-crashed reached a store");
    // A restarted worker's restored row carries no crashed field: the latch was the dead worker's memory.
    const ix = new SessionIndex({ runtime: "local", spawn: "w1", now: () => 1000 });
    const restored = ix.restore([{ summary: { kind: "agent", id: { runtime: "local", hash: "aaaa0001" }, status: "done", lastTs: 1, crashed: { tabId: TAB_A } }, count: 1 }]);
    assert.equal(restored.length, 1, "the fixture row was not restored");
    assert.equal(restored[0].crashed, undefined, "a restored row kept crashed: the crash latch is worker memory");
});

test("R13 E: the hub boundary forwards crashed as the boolean true with no tabId, locally the row carries { tabId }", T, async () => {
    const from = new Set(["local"]);
    assert.deepEqual(rehome({ crashed: { tabId: TAB_A } }, from, "dev"), { crashed: true }, "rehome did not turn the crashed object into true");
    // Controls: boolean/null states and unrelated keys pass through unchanged.
    assert.equal(rehome({ crashed: false }, from, "dev").crashed, false);
    assert.equal(rehome({ crashed: true }, from, "dev").crashed, true);
    assert.equal(rehome({ crashed: null }, from, "dev").crashed, null);
    assert.deepEqual(rehome({ id: { runtime: "local", hash: "aaaa0001" }, page: { url: "", tabId: TAB_A } }, from, "dev"), { id: { runtime: "dev", hash: "aaaa0001" }, page: { url: "", tabId: TAB_A } });
    // The real row, as the ml-sessions port sends it, across the same boundary.
    const r = await crashedRun();
    const s = r.s;
    const row = plain(s.row(r.hash));
    assert.deepEqual(row.crashed, { tabId: TAB_A }, "the local row does not name the tab");
    const remote = rehome(row, new Set([row.id.runtime]), "dev");
    assert.equal(remote.crashed, true, `the forwarded row's crashed is not the boolean: ${JSON.stringify(remote.crashed)}`);
    assert.equal(JSON.stringify(remote.crashed), "true");
    assert.ok(!JSON.stringify(remote).includes("\"crashed\":{"), "the forwarded frame carries a crashed object");
    // A hub-hosted surface with the forwarded row offers no working Reload.
    assert.deepEqual(crashOffer(remote, true), { reload: false });
    // A second boundary hop keeps the boolean (no tab id comes back).
    assert.equal(rehome(remote, new Set(["dev"]), "other").crashed, true);
});
