// current-focus.test.mjs — `ml.current.focus` (src/sw/sw-focus.ts): where the person is, from the same decision as
// `chat_metadata`'s line, and nothing at all wherever that line is not printed.
import { test } from "node:test";
import assert from "node:assert/strict";

const CHAT = "chrome-extension://abc/chat.html";
let stored = {}, win = null, asked = 0;
const area = { get: async (d) => (d && typeof d === "object" && !Array.isArray(d) ? { ...d, ...stored } : { ...stored }), set: async () => {}, remove: async () => {} };
const on = { addListener() {}, removeListener() {} };
globalThis.chrome = {
    storage: { sync: area, local: area, session: area, onChanged: on },
    runtime: { getURL: (p) => `chrome-extension://abc/${p}`, onMessage: on, id: "abc" },
    windows: { getLastFocused: async () => { asked++; if (win instanceof Error) throw win; return win; } },
    tabs: { get: async (id) => win?.tabs?.find((t) => t.id === id), onRemoved: on, onUpdated: on },
};
const { focusWhere, userFocusLine } = await import("../src/sw/user-focus.ts");
const { focusLineFor, namesFocus, withFocus } = await import("../src/sw/sw-focus.ts");
const { snapshotCurrent } = await import("../src/agent/current-context.ts");

const at = new Date(2026, 8, 19, 11, 52, 3).getTime();
const HASH = "5e6f7a80";
const snap = () => snapshotCurrent({ run: { id: HASH, model: "m", step: 1, maxSteps: 5, startedTs: 1 }, messages: [{ role: "user", content: "t" }], recorded: [], now: 2 });
const window_ = (tab, over = {}) => ({ focused: true, incognito: false, tabs: [{ id: 9, active: true, url: "https://other.example/p?token=SECRET", title: "Other", ...tab }], ...over });

// --- one decision, two forms ---

/** Every focus state: the snapshot, the coarse line (null for none) and the field's value (null for no key). */
const STATES = [
    ["no answer", null, null, null],
    ["own tab", { browserFocused: true, tab: { tabId: 7, url: "https://a.example/", title: "", incognito: false }, at }, null, null],
    ["away", { browserFocused: false, at }, "away from the browser", "away"],
    ["no tab", { browserFocused: true, at }, "no tab in view", "no-tab"],
    ["chat, this session", { browserFocused: true, tab: { tabId: 9, url: `${CHAT}#s=local%3A${HASH}`, title: "", incognito: false }, at }, "the chat page, reading this conversation", "chat-this-session"],
    ["chat, another", { browserFocused: true, tab: { tabId: 9, url: `${CHAT}#s=local%3Adeadbeef`, title: "", incognito: false }, at }, "the chat page, not on this conversation", "chat-other"],
    ["chat, no session", { browserFocused: true, tab: { tabId: 9, url: CHAT, title: "", incognito: false }, at }, "the chat page, not on this conversation", "chat-other"],
    ["another site", { browserFocused: true, tab: { tabId: 9, url: "https://b.example/", title: "B", incognito: false }, at }, "another tab", "other-tab"],
    ["a private window", { browserFocused: true, tab: { tabId: 9, url: "https://b.example/", title: "B", incognito: true }, at }, "another tab", "other-tab"],
    ["a browser page", { browserFocused: true, tab: { tabId: 9, url: "chrome://settings", title: "", incognito: false }, at }, "another tab", "other-tab"],
];

test("every focus state gives the tool's line and the field the same answer", () => {
    const ctx = { agentTabId: 7, runHash: HASH, chatPageUrl: CHAT };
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
        "covered tab": [{ privacyMode: true }, window_({}, { incognito: true })],
        "no answer": [{}, new Error("no window")],
    };
    for (const [name, [cfg, w]] of Object.entries(cases)) {
        stored = cfg; win = w;
        assert.equal(await focusLineFor(HASH, 7, "coarse"), null, `${name}: the tool prints no line`);
        assert.deepEqual(await withFocus(base, HASH, 7, true), base, name);
    }
    stored = {}; win = window_();
    assert.equal((await withFocus(base, HASH, 7, true)).focus.where, "other-tab", "the control: the same tab, uncovered, is told");
});
