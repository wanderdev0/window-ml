// current-focus.test.mjs — `ml.current.focus` (src/sw/sw-focus.ts): where the person is, from the same decision as
// `chat_metadata`'s line, and nothing at all wherever that line is not printed.
import { test } from "node:test";
import assert from "node:assert/strict";

const CHAT = "chrome-extension://abc/chat.html";
let stored = {}, win = null, asked = 0, own = [];
const area = { get: async (d) => (d && typeof d === "object" && !Array.isArray(d) ? { ...d, ...stored } : { ...stored }), set: async () => {}, remove: async () => {} };
const on = { addListener() {}, removeListener() {} };
const storageHears = [];
/** Store the privacy switch as the person's click does: the worker's copy hears it from storage.onChanged. */
const cover = (tabs) => { const privacyMode = { all: false, tabs, urls: {}, pending: [] }; stored = { privacyMode }; for (const f of storageHears) f({ privacyMode: { newValue: privacyMode } }, "local"); };
globalThis.chrome = {
    storage: { sync: area, local: area, session: area, onChanged: { ...on, addListener: (f) => storageHears.push(f) } },
    runtime: { getURL: (p) => `chrome-extension://abc/${p}`, onMessage: on, id: "abc", ContextType: { TAB: "TAB" }, getContexts: async () => { if (own instanceof Error) throw own; return own; } },
    windows: { getLastFocused: async () => { asked++; if (win instanceof Error) throw win; return win; } },
    tabs: { get: async (id) => win?.tabs?.find((t) => t.id === id), onRemoved: on, onUpdated: on },
};
const { focusWhere, userFocusLine } = await import("../src/sw/user-focus.ts");
const { focusLineFor, namesFocus, withFocus } = await import("../src/sw/sw-focus.ts");
const { formatRoute } = await import("../src/chat/route.ts");
const { snapshotCurrent } = await import("../src/agent/current-context.ts");

const at = new Date(2026, 8, 19, 11, 52, 3).getTime();
const HASH = "5e6f7a80";
/** The chat page's address for a route, as the page itself writes it. */
const chatAt = (route) => CHAT + formatRoute(route);
const snap = () => snapshotCurrent({ run: { id: HASH, model: "m", step: 1, maxSteps: 5, startedTs: 1 }, messages: [{ role: "user", content: "t" }], recorded: [], now: 2 });
const window_ = (tab, over = {}) => ({ focused: true, incognito: false, tabs: [{ id: 9, active: true, url: "https://other.example/p?token=SECRET", title: "Other", ...tab }], ...over });

// --- one decision, two forms ---

const CHAT_WORDS = { "chat-this-session": "the chat page, reading this conversation", "chat-other": "the chat page, not on this conversation", "other-tab": "another tab" };
/** The chat page's addresses, each with the place it gives. */
const CHAT_PAGES = [
    ["chat, this session", chatAt({ session: `local:${HASH}` }), "chat-this-session"],
    ["chat, this session's summary", chatAt({ session: `local:${HASH}`, summary: "summary" }), "chat-this-session"],
    ["chat, a tab of this session's summary", chatAt({ session: `local:${HASH}`, summary: "tasks" }), "chat-this-session"],
    ["chat, this session under this browser's other id, one that needs encoding", chatAt({ session: `own/id 2:${HASH}` }), "chat-this-session"],
    ["chat, a copy of this session on another runtime", chatAt({ session: `lab/box 2:${HASH}` }), "chat-other"],
    ["chat, a copy on a runtime whose id holds this browser's", chatAt({ session: `x:local:${HASH}` }), "chat-other"],
    ["chat, this session's hash under no runtime", chatAt({ session: HASH }), "chat-other"],
    ["chat, another", chatAt({ session: "local:deadbeef" }), "chat-other"],
    ["chat, no session", CHAT, "chat-other"],
    ["chat, its search", chatAt({ main: "search" }), "chat-other"],
    ["chat, an address with a broken escape", `${CHAT}#/s/%E0%A4%A`, "chat-other"],
    ["an extension page whose name starts like the chat page's", `${CHAT}x#/s/local%3A${HASH}`, "other-tab"],
];

/** Every focus state: the snapshot, the coarse line (null for none) and the field's value (null for no key). */
const STATES = [
    ["no answer", null, null, null],
    ["own tab", { browserFocused: true, tab: { tabId: 7, url: "https://a.example/", title: "", incognito: false }, at }, null, null],
    ["away", { browserFocused: false, at }, "away from the browser", "away"],
    ["no tab", { browserFocused: true, at }, "no tab in view", "no-tab"],
    ...CHAT_PAGES.map(([name, url, where]) => [name, { browserFocused: true, tab: { tabId: 9, url, title: "", incognito: false }, at }, CHAT_WORDS[where], where]),
    ["another site", { browserFocused: true, tab: { tabId: 9, url: "https://b.example/", title: "B", incognito: false }, at }, "another tab", "other-tab"],
    ["a private window", { browserFocused: true, tab: { tabId: 9, url: "https://b.example/", title: "B", incognito: true }, at }, "another tab", "other-tab"],
    ["a browser page", { browserFocused: true, tab: { tabId: 9, url: "chrome://settings", title: "", incognito: false }, at }, "another tab", "other-tab"],
];

test("every focus state gives the tool's line and the field the same answer", () => {
    const ctx = { agentTabId: 7, runHash: HASH, ownsRuntime: (id) => ["local", "own/id 2"].includes(id), chatPageUrl: CHAT };
    for (const [name, f, words, where] of STATES) {
        assert.equal(userFocusLine(f, { ...ctx, detail: "coarse" }), words && `user focus: ${words} (as of 11:52:03)`, name);
        assert.equal(focusWhere(f, ctx), where, name);
    }
    assert.deepEqual([...new Set(STATES.map((s) => s[3]).filter(Boolean))].sort(), ["away", "chat-other", "chat-this-session", "no-tab", "other-tab"], "every value is reached");
});

// --- what the worker adds ---

test("focus is added on a copy, only for a script that names it, and holds the place alone", async () => {
    win = window_(); stored = {}; asked = 0;
    const before = snap();
    assert.equal(await withFocus(before, HASH, 7, false), before);
    assert.equal(asked, 0, "a script that does not name it costs no read");
    const got = await withFocus(before, HASH, 7, true);
    assert.deepEqual(got.focus, { where: "other-tab" });
    assert.equal("focus" in before, false);
    assert.doesNotMatch(JSON.stringify(got), /SECRET|other\.example|Other/);
});

test("a script that reads ml.current whole names no focus; one that spells the word does", () => {
    for (const [js, want] of [
        ["return ml.current.focus", true], ["const { focus } = ml.current; return focus", true], ["return ml.current['focus']", true],
        ["return { ...ml.current }", false], ["return JSON.stringify(ml.current)", false], ["const k = 'fo' + 'cus'; return ml.current[k]", false],
        ["return ml.current.run", false], ["document.activeElement.focused", false],
    ]) assert.equal(namesFocus(js), want, js);
    assert.equal(namesFocus(undefined), false);
});

test("the run's own tab, the setting off, a covered tab and a browser that does not answer give the same whole snapshot", async () => {
    const base = snap();
    const cases = {
        "own tab": [{}, window_({ id: 7 })],
        "setting off": [{ agentSeesFocus: false }, window_()],
        "covered tab": [null, window_()],
        "no answer": [{}, new Error("no window")],
    };
    for (const [name, [cfg, w]] of Object.entries(cases)) {
        if (cfg) stored = cfg; else cover([9]);
        win = w;
        assert.equal(await focusLineFor(HASH, 7, "coarse"), null, `${name}: the tool prints no line`);
        assert.deepEqual(await withFocus(base, HASH, 7, true), base, name);
    }
    cover([]); win = window_();
    assert.equal((await withFocus(base, HASH, 7, true)).focus.where, "other-tab", "the control: the same tab, uncovered, is told");
});

// --- a tab whose address the browser withholds ---

test("a tab with no address is looked up among the extension's own pages; when that fails there is no key", async () => {
    stored = {}; cover([]);
    const base = snap(), page = (url, frameId = 0) => ({ tabId: 9, frameId, documentUrl: url });
    const elsewhere = { tabId: 12, frameId: 0, documentUrl: chatAt({ session: `local:${HASH}` }) };
    for (const [name, list, where, words] of [
        ["listed, this session", [elsewhere, page(chatAt({ session: `local:${HASH}` }))], "chat-this-session", "the chat page, reading this conversation"],
        ["listed, another session", [elsewhere, page(chatAt({ session: "local:deadbeef" }))], "chat-other", "the chat page, not on this conversation"],
        ["listed, a copy of this session on another runtime", [page(chatAt({ session: `lab/box 2:${HASH}` }))], "chat-other", "the chat page, not on this conversation"],
        ["a frame inside the page is listed first", [page("chrome-extension://abc/frame.html", 4), page(chatAt({ session: `local:${HASH}` }))], "chat-this-session", "the chat page, reading this conversation"],
        ["only a frame inside the tab is listed", [page(chatAt({ session: `local:${HASH}` }), 4)], "other-tab", "another tab"],
        ["answered, and the tab is not listed", [elsewhere], "other-tab", "another tab"],
        ["the list is refused", new Error("unread"), null, null],
    ]) {
        win = window_({ url: undefined, title: undefined }); own = list;
        assert.deepEqual(await withFocus(base, HASH, 7, true), where ? { ...base, focus: { where } } : base, name);
        const line = await focusLineFor(HASH, 7, "coarse");
        if (words) assert.ok(line.startsWith(`user focus: ${words} (as of `), `${name}: ${line}`); else assert.equal(line, null, name);
    }
    win = window_(); own = new Error("unread");
    assert.deepEqual(await withFocus(base, HASH, 7, true), { ...base, focus: { where: "other-tab" } }, "a site's own address needs no list, so a refused one does not matter");
    win = window_({ url: undefined, title: undefined });
    own = [page(chatAt({ session: `local:${HASH}` }))]; cover([9]);
    assert.deepEqual(await withFocus(base, HASH, 7, true), base, "a covered tab is no key, whatever the list says");
    assert.equal(await focusLineFor(HASH, 7, "coarse"), null, "and no line");
    cover([]); own = [];
});

// --- a real run: a survey and an approved exec read the same fields ---

test("a survey in the worker and an approved exec in an isolated world both read usage, the route's label and focus", async () => {
    const { runOn, returnedValue } = await import("./isolated-harness.mjs");
    const named = () => "return JSON.stringify([ml.current.usage, ml.current.run.backend, ml.current.focus])";
    const whole = () => "return JSON.stringify([Object.keys(ml.current), JSON.stringify(ml.current).includes('http:' + '//host')])";
    const approved = (f) => () => `globalThis.wrote = 1; ${f()}`;
    for (const [path, wrap] of [["readonly", (f) => f], ["userScripts", approved], ["cdp", approved]]) {
        const { results } = await runOn(path, [wrap(named), wrap(whole)], { fetches: [] });
        const value = (r) => { const v = JSON.parse(returnedValue(r) ?? "null"); return typeof v === "string" ? JSON.parse(v) : v; };
        const [usage, backend, focus] = value(results[0]);
        assert.equal(usage.calls, 1, path);
        assert.deepEqual([usage.contextTokens, usage.inTokens, usage.outTokens], [null, null, null], `${path}: the server reported nothing`);
        assert.ok(usage.estimatedSystemTokens > 0 && usage.estimatedToolTokens > 0, path);
        assert.equal(backend, "OpenWebUI (server-side tools available)", path);
        assert.deepEqual(focus, { where: "away" }, path);
        const [keys, address] = value(results[1]);
        assert.ok(keys.includes("usage") && !keys.includes("focus"), `${path}: ${keys}`);
        assert.equal(address, false, `${path}: no server address anywhere in ml.current`);
    }
});
