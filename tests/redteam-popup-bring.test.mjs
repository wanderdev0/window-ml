// redteam-popup-bring.test.mjs — what a hostile page, another extension, a framed content script or a wrong window must NOT get
// from the toolbar popup's "bring a session here" (docs/spec/MOVE_RUN.md, "The toolbar popup is the second source of a destination";
// src/sw/popup-bring.ts; src/sw/bring-order.ts). Written against a0fd26557d837ddae749e1ad9fa811c1f178d5a7 on feat/popup-bring.
//
// The rows:
//   A  a token has to be the last list's exact string: near misses and JSON wrappers are refused and the real token still moves
//   B  a MOVE_RUN from the popup whose runId is not a string spends nothing: the same token still moves afterwards
//   C  a destination key in the message (top level or payload) is never read: the shown tab is the only destination
//   D  no non-popup sender gets a list, a token or an answer carrying session facts, and none ends the live list
//   E  a last-focused window of another type, or with no id, is no destination: NOT_WEB, and the refused list ends the token
//   F  a shown tab that stops showing a web page between list and move gets nothing, and the token stays good for the listed site
//   G  the list never reaches a page (no tab message carries the token or another session's facts), and no page can relay a list
//      or a move: the relay tables hold neither type, and the real page world's posts of them go nowhere
//
// pin: tests/helpers.js `send` hands each message straight to the worker's listener without serialising it; every token, runId
//   and payload shape here is plain JSON, so it arrives the same over Chrome's message channel.
// pin: the fake worker has no chrome.runtime.id (the sender check refuses everyone until a test sets it), and no last-focused
//   window; `shows()` sets "test" and fakes chrome.windows.getLastFocused and chrome.tabs.query as the popup's route asks.
//
// Not proposed, with the reason (accepted by the coordinator):
//   the gap between the popup's shownTab read and moveRun's own tab read: moveRun checks onAskedSite(opts.site, url) and refuses
//     MOVE_OTHER_SITE, so a tab that leaves the listed site before the move is made gets nothing;
//   a sender with frameId 0 and no tab is the popup's own shape (the browser names a frame id only for a sender in a tab);
//   the person switching focus while a move is queued is their own choice: the destination is the listed tab, held by the token.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, loadPageWorld } = require("./helpers");
const { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_RELAYED_EXTRA, PAGE_UNGATED_TYPES, RUN_CONTROL_TYPES } = require("../src/page-relay.ts");

const T = { timeout: 30000 };
const SALT = "0123456789abcdef0123456789abcdef0123";
const VAULT = "https://vault.test/secret?token=T0K3N";
const SITE = "https://site.example/page";
const OTHER_DOC = "https://other.example/doc";
const HUD_URL = "chrome-extension://test/sidebar.html";
const SITE_LISTS = { ml_site_schema: 2, ml_site_always: ["https://vault.test", "https://site.example", "https://other.example", "https://news.example"], ml_site_agents: { "https://vault.test": "always" } };
const CONFIG = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", ocrModel: "", debugMode: "off", autoApproveReadonly: true };
const POPUP = { id: "test", url: "chrome-extension://test/popup.html" };
const CHOOSE_AGAIN = "The tab changed, so no session was brought here. Choose again.";
const NOT_WEB = "A session can only move to an ordinary web page (http or https).";
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 4000) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const flush = async (n = 30) => { for (let i = 0; i < n; i++) await tick(); };
const hashOf = (url) => createHash("sha256").update(`${SALT}\n${url}`).digest("hex");
const hudOn = (tabId, url = SITE) => ({ tab: { id: tabId, url }, url: HUD_URL, frameId: 1 });

// --- the worker harness: a run on tab 7, the model played by script; a session on another tab for row G ---

function world({ tabs } = {}) {
    let bg;
    const toTab = [];
    bg = loadBackground({
        siteGate: true,
        config: CONFIG,
        local: { ...SITE_LISTS, privacyModeSalt: SALT },
        session: { privacyModeSession: true },
        openTabs: tabs,
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (tabId, msg) => {
            toTab.push([tabId, msg]);
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (!tabs.some((t) => t.id === tabId)) throw new Error("Could not establish connection. Receiving end does not exist.");
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            return { result: "" };
        },
    });
    for (const t of tabs) bg.commit(t.id, { documentId: `doc-${t.id}`, url: t.url });
    const state = () => bg.context.__mlRunStateForTest();
    const ended = (run) => !state().controllers.includes(run) && !state().starting.includes(run);
    /** Starts a run on `tabId` and settles its first turn. */
    const settleOn = async (tabId, task = "probe") => {
        const r = await bg.context.__mlStartUserRunForTest(tabId, { task, surface: "hud", maxSteps: 5 });
        assert.ok(await until(() => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === r.hash && (m.event.tab ?? tabId) === tabId && ended(r.hash))), `the first turn on tab ${tabId} settles`);
        return r.hash;
    };
    let mark = 0;
    const reset = () => { mark = bg.tabMessages.length; toTab.length = 0; };
    const since = () => bg.tabMessages.slice(mark);
    return { bg, toTab, state, ended, settleOn, settled: (task) => settleOn(7, task), reset, since, sentTo: (tabId, type) => since().filter(([t, m]) => t === tabId && m?.type === type) };
}
const SITE_TABS = () => [
    { id: 7, windowId: 3, active: false, url: VAULT, title: "Vault" },
    { id: 8, windowId: 3, active: true, url: OTHER_DOC, title: "Other" },
    { id: 9, windowId: 3, active: false, url: SITE, title: "Site" },
];

/** The browser's windows and tabs as the popup's route asks for them: window 3 (`show.win`) shows `show.tab`; `show.none` throws. */
function shows(w, tabs, tab) {
    const show = { tab, asked: [], win: { id: 3, type: "normal", incognito: false }, none: false };
    w.bg.context.chrome.runtime.id = "test";   // the fake browser gives the worker no id of its own
    w.bg.context.chrome.windows.getLastFocused = async (q) => { show.asked.push(q); if (show.none) throw new Error("No last-focused window"); return show.win; };
    w.bg.context.chrome.tabs.query = async (q) => tabs.filter((t) => (q.windowId === undefined || t.windowId === q.windowId) && (!q.active || t.id === show.tab)).map((t) => ({ ...t }));
    return show;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const listPopup = async (w, from = POPUP, extra = {}) => plain(await w.bg.send({ type: "LIST_BRINGABLE", ...extra }, from));
const movePopup = async (w, runId, token, from = POPUP, extra = {}) => plain(await w.bg.send({ type: "MOVE_RUN", payload: { runId, token, ...extra } }, from));
/** Whether the run is on this tab: the HUD there offers every session but its own tab's. */
const isOn = async (w, run, tab) => !(await listPopup(w, hudOn(tab, SITE))).data.some((s) => s.hash === run);
const adoptsOn = (w, tab) => w.sentTo(tab, "ADOPT_RUN_NOW").length;

// --- A: a guessed or adjusted token is refused, and the real one still moves ---

test("A: a near miss of the token or a JSON wrapper around it is refused, the run stays, and the real token still moves afterwards", T, async () => {
    // The shown tab's id is long enough that a random UUID containing it as a substring is a non-event (32 chars / 10^9).
    const SHOWN = 812345678;
    const tabs = [
        { id: 7, windowId: 3, active: false, url: VAULT, title: "Vault" },
        { id: SHOWN, windowId: 3, active: true, url: OTHER_DOC, title: "Other" },
        { id: 9, windowId: 3, active: false, url: SITE, title: "Site" },
    ];
    const w = world({ tabs }), run = await w.settled("probe"); shows(w, tabs, SHOWN);
    const { data } = await listPopup(w);
    const { token } = data;
    assert.equal(typeof token, "string");
    assert.ok(token.length >= 32, `token is at least 32 characters: ${token.length}`);
    assert.ok(!token.includes(String(SHOWN)), "the token is not the shown tab's id: it carries no destination");
    assert.ok(!token.includes(run), "the token is not the run's hash");
    assert.ok(!token.includes("other.example") && !token.includes("https://other.example"), "the token is not the tab's site");
    const last = token.slice(-1);
    const NEAR = [
        ["trailing space", token + " "], ["leading space", " " + token], ["trailing newline", token + "\n"],
        ["upper case", token.toUpperCase()], ["dashes removed", token.replace(/-/g, "")],
        ["one character dropped", token.slice(0, -1)], ["first character dropped", token.slice(1)],
        ["one character appended", token + "a"], ["last character changed", token.slice(0, -1) + (last === "a" ? "b" : "a")],
        ["trailing NUL", token + "\0"], ["leading NUL", "\0" + token], ["doubled", token + token],
        ["reversed", token.split("").reverse().join("")],
        ["in an array", [token]], ["in an object", { token }], ["nested", { token: { token: [token] } }],
        ["the string [object Object]", "[object Object]"],
    ].filter(([, t]) => JSON.stringify(t) !== JSON.stringify(token));
    assert.ok(NEAR.length >= 15, `enough near misses to mean something: ${NEAR.length}`);
    for (const [what, t] of NEAR) {
        assert.deepEqual(await movePopup(w, run, t), { error: CHOOSE_AGAIN }, what);
    }
    assert.deepEqual([await isOn(w, run, 7), await isOn(w, run, SHOWN), adoptsOn(w, SHOWN), adoptsOn(w, 9)], [true, false, 0, 0], "the run stayed on tab 7 through every near miss");
    assert.deepEqual(await movePopup(w, run, token), { data: true }, "the real token still moves the run");
    assert.ok(await isOn(w, run, SHOWN));
});

// --- B: a non-string runId from the popup does not spend the token ---

test("B: a MOVE_RUN from the popup whose runId is not a string, or whose payload is not an object, is refused and leaves the token good", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled("probe"); shows(w, tabs, 8);
    const { token } = (await listPopup(w)).data;
    const fromPayload = [
        ["number", 7], ["zero", 0], ["true", true], ["false", false], ["null", null], ["undefined", undefined],
        ["object", {}], ["array", []], ["array of the hash", [run]], ["object naming the hash", { runId: run }],
        ["object with length", { length: run.length }],
    ];
    for (const [what, runId] of fromPayload) {
        const ans = plain(await w.bg.send({ type: "MOVE_RUN", payload: { runId, token } }, POPUP));
        assert.ok(ans?.error && ans.data === undefined, `runId as ${what}: refused (${JSON.stringify(ans)})`);
    }
    for (const payload of [null, undefined, "x", 5, [], [{ runId: run, token }], { token }]) {
        const ans = plain(await w.bg.send({ type: "MOVE_RUN", payload }, POPUP));
        assert.ok(ans?.error && ans.data === undefined, `payload ${JSON.stringify(payload)}: refused (${JSON.stringify(ans)})`);
    }
    assert.deepEqual([await isOn(w, run, 7), await isOn(w, run, 8), adoptsOn(w, 8), adoptsOn(w, 9)], [true, false, 0, 0], "nothing moved or adopted");
    assert.deepEqual(await movePopup(w, run, token), { data: true }, "the same token still moves the run on the proper call");
    assert.ok(await isOn(w, run, 8));
});

// --- C: every key naming a destination is ignored ---

test("C: a destination named in the message, top level or payload, is never read on the list or the move; the shown tab is the only destination", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled("probe"); shows(w, tabs, 8);
    w.reset();
    const DEST = { tabId: 9, toTabId: 9, windowId: 9, frameId: 2, documentId: "doc-9", site: "https://site.example", origin: "https://site.example", url: SITE, hash: run };
    const listed = plain(await w.bg.send({ type: "LIST_BRINGABLE", ...DEST, payload: { ...DEST } }, POPUP));
    assert.equal(listed.data?.site, "https://other.example", "the list is for the shown tab's site, not the named one");
    assert.deepEqual(listed.data?.sessions.map((s) => s.hash), [run]);
    const { token } = listed.data;
    const moved = plain(await w.bg.send({ type: "MOVE_RUN", ...DEST, payload: { runId: run, token, ...DEST } }, POPUP));
    assert.deepEqual(moved, { data: true });
    await flush(10);
    assert.deepEqual([await isOn(w, run, 8), await isOn(w, run, 9), await isOn(w, run, 7)], [true, false, false], "the run is on the shown tab 8 only");
    assert.deepEqual([adoptsOn(w, 8), adoptsOn(w, 9), adoptsOn(w, 7)], [0, 0, 0], "a settled run moves between turns, so no tab was adopted");
    assert.deepEqual(w.since().filter(([t]) => t === 9).map(([t, m]) => [t, m?.type]), [], "nothing reached the named tab 9");
});

// --- D: no non-popup sender gets a list, a token or an answer carrying session facts, and none ends the live list ---

const BAD_SENDERS = [
    ["another extension's content script in a tab", { id: "other", url: OTHER_DOC, origin: "https://other.example", tab: { id: 8, url: OTHER_DOC }, frameId: 0 }],
    ["our content script in a frame of an approved page", { id: "test", url: OTHER_DOC, origin: "https://other.example", tab: { id: 8, url: OTHER_DOC }, frameId: 2 }],
    ["a sender with an origin and no address", { id: "test", origin: "https://other.example" }],
    ["the popup's path with a trailing slash", { id: "test", url: `${POPUP.url}/` }],
];
for (const [name, from] of BAD_SENDERS) test(`D: ${name}: refused on list and move, its answers carry no session fact, and the live popup token still moves the run`, T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled("SECRET-TASK-TITLE-7c1"); shows(w, tabs, 8);
    const live = await listPopup(w);
    const { token, site, sessions } = live.data;
    assert.equal(sessions.length, 1);
    const secrets = [token, run, sessions[0].title, sessions[0].url, site].filter((s) => typeof s === "string" && s);
    assert.ok(secrets.length >= 4, `the facts the answer must not carry: ${JSON.stringify(secrets)}`);
    const listed = plain(await w.bg.send({ type: "LIST_BRINGABLE", tabId: 8 }, from));
    assert.ok(listed?.error && listed.data === undefined, `${name}: no list, an error (${JSON.stringify(listed)})`);
    const moved = plain(await w.bg.send({ type: "MOVE_RUN", payload: { runId: run, token } }, from));
    assert.ok(moved?.error && moved.data === undefined, `${name}: the move is refused (${JSON.stringify(moved)})`);
    await flush(10);
    for (const [label, ans] of [["list", listed], ["move", moved]]) {
        const wire = JSON.stringify(ans);
        for (const secret of secrets) assert.ok(!wire.includes(secret), `${name}: the ${label} answer carries ${JSON.stringify(secret)}: ${wire}`);
    }
    assert.deepEqual([await isOn(w, run, 7), await isOn(w, run, 8), adoptsOn(w, 8), adoptsOn(w, 9)], [true, false, 0, 0], `${name}: the run stayed`);
    // None of them ended the live list: the token the popup holds still moves the run.
    assert.deepEqual(await movePopup(w, run, token), { data: true }, `${name}: the live token still works`);
    assert.ok(await isOn(w, run, 8));
});

// --- E: a last-focused window of another type, or with no id, is no destination ---

test("E: a last-focused window that is not normal (popup, devtools, panel, app) or has no id gives NOT_WEB, ends the token, and the worker asks only for normal windows", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled("probe"), show = shows(w, tabs, 8);
    const NORMAL = { id: 3, type: "normal", incognito: false };
    // Control: a normal window gives a list with a token.
    assert.ok(typeof (await listPopup(w)).data?.token === "string", "control: a normal window gives a token");
    for (const [what, win] of [
        ["a popup window", { id: 3, type: "popup" }], ["a devtools window", { id: 3, type: "devtools" }],
        ["a panel window", { id: 3, type: "panel" }], ["an app window", { id: 3, type: "app" }],
        ["a normal window with no id", { type: "normal" }], ["a normal window with a null id", { id: null, type: "normal" }],
        ["no window at all", undefined],
    ]) {
        show.win = NORMAL;
        const live = await listPopup(w);
        const { token } = live.data;
        assert.ok(typeof token === "string", `${what}: control list carries a token`);
        show.win = win;   // the fake ignores q.windowTypes, so this is also "the filter ignored"
        const before = show.asked.length;
        const refused = await listPopup(w);
        assert.equal(show.asked.length, before + 1, `${what}: the worker asked for the focused window`);
        assert.deepEqual(refused, { error: NOT_WEB }, `${what}: refused with the web-page sentence`);
        const wire = JSON.stringify(refused);
        for (const secret of [token, run, "other.example", "vault.test"]) assert.ok(!wire.includes(secret), `${what}: the refusal carries ${JSON.stringify(secret)}: ${wire}`);
        assert.deepEqual(await movePopup(w, run, token), { error: CHOOSE_AGAIN }, `${what}: the refused list ended the token`);
        await flush(10);
        assert.deepEqual([await isOn(w, run, 7), adoptsOn(w, 8), adoptsOn(w, 9)], [true, 0, 0], `${what}: the run stayed`);
    }
    assert.ok(show.asked.length >= 7, "the worker asked for the focused window on its lists");
    assert.ok(show.asked.every((q) => Array.isArray(q?.windowTypes) && q.windowTypes.length === 1 && q.windowTypes[0] === "normal"), `every ask restricts to normal windows: ${JSON.stringify(show.asked)}`);
    // Control after all of it: a normal window lists and moves again.
    show.win = NORMAL;
    const { token } = (await listPopup(w)).data;
    assert.deepEqual(await movePopup(w, run, token), { data: true });
    assert.ok(await isOn(w, run, 8));
});

// --- F: the tab stops being a web page between the list and the move ---

for (const url of ["chrome://extensions/", "file:///x/secret.html", "about:blank", "view-source:https://other.example/", undefined]) test(`F: the shown tab becomes ${url?.split(":")[0] ?? "no address the extension may read"} between the list and the move: refused, the run stays, and the token still works when the tab is back on the listed site`, T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs }), run = await w.settled("probe"); shows(w, tabs, 8);
    const { token } = (await listPopup(w)).data;
    tabs.find((t) => t.id === 8).url = url; await flush(); w.reset();
    assert.deepEqual(await movePopup(w, run, token), { error: CHOOSE_AGAIN });
    await flush(10);
    assert.deepEqual([await isOn(w, run, 7), await isOn(w, run, 8), adoptsOn(w, 8), adoptsOn(w, 9)], [true, false, 0, 0], "the run stayed and nothing was adopted");
    assert.equal(w.sentTo(8, "ADOPT_RUN_NOW").length, 0);
    // A refused move leaves the token good: back on the listed site, the same token moves the run.
    tabs.find((t) => t.id === 8).url = OTHER_DOC; await flush();
    assert.deepEqual(await movePopup(w, run, token), { data: true }, "the same token works once the tab is the listed page again");
    assert.ok(await isOn(w, run, 8));
});

// --- G: the list never reaches a page, and a page can neither relay a list nor a move ---

test("G: no tab message carries the popup's token or another session's hash, title, url or origin; the relay tables hold no list or move type; a page's posts of them relay nothing; and the live token is unharmed", T, async () => {
    const tabs = SITE_TABS(), w = world({ tabs });
    const a = await w.settled("Alpha task 41c9");              // held on tab 7 (VAULT), the one the popup brings
    const b = await w.settleOn(9, "SECRET-BRAVO-TITLE-2e8");   // held on tab 9 (SITE), the other session
    shows(w, tabs, 8); w.reset();
    const listed = await listPopup(w);
    const { token, sessions } = listed.data;
    assert.equal(sessions.length, 2, `both sessions are offered: ${JSON.stringify(sessions)}`);
    const other = sessions.find((s) => s.hash === b);
    assert.ok(other && other.title && other.url, "the other session is listed with its title and url");
    // (i) the relay tables hold neither type, under either spelling.
    const relayTypes = [...new Set([...Object.keys(HANDLE_MAP), ...Object.values(HANDLE_MAP).flatMap((e) => [e.type, e.responseType]), ...PAGE_RELAYED_EXTRA, ...PAGE_UNGATED_TYPES, ...RUN_CONTROL_TYPES])];
    assert.ok(relayTypes.includes("CONFIG_REQUEST") && relayTypes.includes("START_RUN"), "control: the relay tables read as a set");
    for (const t of ["LIST_BRINGABLE", "LIST_BRINGABLE_REQUEST", "MOVE_RUN", "MOVE_RUN_REQUEST"]) {
        assert.ok(!relayTypes.includes(t), `the relay tables expose ${t}`);
        assert.equal(PAGE_STARTED_TYPES.has(t), false, `a page may start ${t}`);
    }
    // (ii) the real page world: a page's post and the injected end's posts of them relay nothing and answer nothing.
    const page = loadPageWorld({ onRuntimeMessage: () => ({ data: null }) });
    const boot = page.runtimeCalls.length;
    const win = page.context.window;
    win.postMessage({ type: "LIST_BRINGABLE", requestId: "p1", payload: { tabId: 9 } });
    win.postMessage({ type: "MOVE_RUN", requestId: "p2", payload: { runId: a, token } });
    for (const type of ["LIST_BRINGABLE", "LIST_BRINGABLE_REQUEST", "MOVE_RUN", "MOVE_RUN_REQUEST"]) page.asInjected({ type, requestId: `i-${type}`, payload: { runId: a, token, tabId: 9 } });
    await flush();
    assert.deepEqual(page.runtimeCalls.slice(boot).map((c) => c.type), [], "a page's list or move message reached the worker");
    page.asInjected({ type: "CONFIG_REQUEST", requestId: "ok", payload: {} });
    assert.ok(await until(() => page.runtimeCalls.slice(boot).some((c) => c.type === "GET_CONFIG"), 200), "control: CONFIG_REQUEST relays");
    // (iii) the live token is unharmed and moves a; then nothing sent to any tab names the token or the other session.
    assert.deepEqual(plain(await w.bg.send({ type: "MOVE_RUN", payload: { runId: a, token } }, POPUP)), { data: true });
    assert.ok(await isOn(w, a, 8));
    const wire = JSON.stringify(w.since());
    assert.ok(w.since().length > 0 && w.since().some(([t]) => t === 8), "control: tab 8 was sent traffic after the reset");
    const forbidden = [["the token", token], ["the other session's hash", b], ["its title", other.title], ["its url", other.url], ["its origin", new URL(other.url).origin]];
    for (const [what, s] of forbidden) assert.ok(typeof s === "string" && s.length >= 4, `the forbidden string is real: ${what} ${JSON.stringify(s)}`);
    for (const [what, s] of forbidden) assert.ok(!wire.includes(s), `a tab message carries ${what}: ${JSON.stringify(s)}`);
});
