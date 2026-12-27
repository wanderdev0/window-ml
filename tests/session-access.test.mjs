// session-access.test.mjs — the summary page's Access tab (src/chat/session-access.tsx): a session's rules as read-only
// rows, one rule alone when an address names it, and the unknown and still-reading states, which never read as "none".
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import { sameNode } from "./same-node.mjs";

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true, url: "https://chat.test/" });
for (const k of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle", "localStorage", "matchMedia"]) {
    const v = k === "window" ? dom.window : dom.window[k];
    if (v !== undefined) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}

// The same copy of preact the component's source loads (CommonJS): a second copy has its own hooks.
const require = createRequire(import.meta.url);
const { h, render } = require("preact");
const { act } = require("preact/test-utils");
const { AccessTab } = await import("../src/chat/session-access.tsx");

const host = document.getElementById("root");
afterEach(() => { act(() => render(null, host)); });

const row = (layer, id, over = {}) => {
    const { consumer = "fetch", wins = true, ...entry } = over;
    return { consumer, layer, wins, overrides: [], overriddenBy: [], entry: { id, label: `rule ${id}`, source: `(c) => c.host === "${id}.example"`, effect: "allow", ...entry } };
};
const ROWS = [
    row("default", "builtin", { effect: "ask", wins: false, source: "(c) => false" }),
    row("global", "g1", { effect: "deny" }),
    row("global", "g2", { consumer: "sh", wins: false }),
    row("session", "s1"),
    row("session", "s2", { consumer: "sh", effect: "ask" }),
];
const draw = (props) => { act(() => render(h(AccessTab, { onAll() {}, ...props }), host)); };
const $ = (sel) => host.querySelector(sel);
const $$ = (sel) => [...host.querySelectorAll(sel)];
const ids = (rows) => rows.map((r) => r.dataset.policyId);
const chips = (id) => [...$(`[data-policy-id="${id}"] .row-chips`).children].map((c) => c.textContent);
const said = () => $$(".sum-empty").map((p) => p.textContent);
const button = () => $$("button").find((b) => b.getAttribute("aria-label") === "Show all policies") ?? null;
const count = () => $(".sum-access-count span")?.textContent ?? null;

// --- the full list ---

test("this session's rules come first, then those of all sessions, then the built-in ones under one closed fold", () => {
    draw({ rows: ROWS });
    assert.deepEqual(ids($$(".sum-access > .pol-row")), ["s1", "s2", "g1", "g2"]);
    const fold = $(".sum-access > .disc");
    assert.equal(fold.querySelector(".disc-head").getAttribute("aria-expanded"), "false");
    assert.equal(fold.querySelector(".disc-label").textContent, "Built-in policies");
    assert.equal(fold.querySelector(".disc-note").textContent, "1");
    assert.deepEqual(ids([...fold.querySelectorAll(".pol-row")]), ["builtin"]);
    sameNode(button(), null, "nothing is filtered, so there is no way back");
    assert.deepEqual(said(), []);
});

test("a row says what it does, what it is about and where it applies; it claims nothing of which policy would win", () => {
    draw({ rows: ROWS });
    assert.deepEqual(chips("s1"), ["allows", "web requests", "This session"]);
    assert.deepEqual(chips("s2"), ["asks", "commands", "This session"]);
    assert.deepEqual(chips("g1"), ["refuses", "web requests", "All sessions"]);
    assert.deepEqual(chips("g2"), ["allows", "commands", "All sessions"]);
    assert.deepEqual(chips("builtin"), ["asks", "web requests", "Built-in"]);
});

test("a hiding rule says hides, and its source is a path", () => {
    draw({ rows: [row("global", "f1", { consumer: "files", effect: "hide", source: "/home/me/.env" })] });
    assert.deepEqual(chips("f1"), ["hides", "files", "All sessions"]);
    assert.equal($(".pol-row .disc-label").textContent, "Path");
    assert.equal($(".pol-row pre").textContent, "/home/me/.env");
});

test("each row's source is folded away, and nothing on a row removes or edits it", () => {
    draw({ rows: ROWS });
    const folds = $$(".sum-access > .pol-row .disc-head");
    assert.equal(folds.length, 4);
    assert.deepEqual(folds.map((b) => b.getAttribute("aria-expanded")), ["false", "false", "false", "false"]);
    assert.equal($(`[data-policy-id="s1"] pre`).textContent, `(c) => c.host === "s1.example"`);
    assert.deepEqual($$("button").filter((b) => !b.classList.contains("disc-head")).map((b) => b.textContent), []);
});

// --- one rule, named by an address ---

test("a focused rule is drawn alone with its source open, and the button asks for all of them", () => {
    let asked = 0;
    draw({ rows: ROWS, focus: "g1", onAll: () => asked++ });
    assert.deepEqual(ids($$(".pol-row")), ["g1"]);
    assert.equal($(".pol-row .disc-head").getAttribute("aria-expanded"), "true");
    assert.deepEqual(said(), []);
    assert.equal(count(), `1 of ${ROWS.length} policies`);
    assert.equal(button().textContent, "Show all");
    act(() => button().click());
    assert.equal(asked, 1);
});

test("a source is open when its rule is focused after the list was drawn", () => {
    draw({ rows: ROWS });
    draw({ rows: ROWS, focus: "s1" });
    assert.equal($(".pol-row .disc-head").getAttribute("aria-expanded"), "true");
});

test("a focused rule that was deleted says so in place, with the same way back", () => {
    let asked = 0;
    draw({ rows: ROWS, focus: "gone", onAll: () => asked++ });
    assert.equal($$(".pol-row").length, 0);
    assert.deepEqual(said(), ["This policy no longer exists."]);
    assert.equal(count(), `0 of ${ROWS.length} policies`);
    act(() => button().click());
    assert.equal(asked, 1);
});

// --- none of its own ---

test("a session with no rules of its own says so and still lists the others", () => {
    draw({ rows: ROWS.filter((r) => r.layer !== "session") });
    assert.deepEqual(said(), ["This session has no policies of its own."]);
    assert.deepEqual(ids($$(".sum-access > .pol-row")), ["g1", "g2"]);
});

test("an empty list still says the built-in rules apply", () => {
    draw({ rows: [] });
    assert.deepEqual(said(), ["This session has no policies of its own.", "Built-in policies still apply."]);
});

// --- a broken rule ---

test("a broken rule says why on its row, and only that row", () => {
    draw({ rows: [row("session", "ok"), row("session", "bad", { broken: "the call has no field 'uurl'" })] });
    assert.equal($$(".warn-card").length, 1);
    const card = $(`[data-policy-id="bad"] .warn-card`);
    assert.equal(card.querySelector(".warn-title").textContent, "Problem: this policy is broken");
    assert.equal(card.querySelector(".warn-body").textContent, "It may not be applied: the call has no field 'uurl'");
});

// --- unknown and still reading ---

test("rows that cannot be known say so, never that there are none", () => {
    for (const focus of [undefined, "s1"]) {
        draw({ rows: null, focus });
        assert.deepEqual(said(), ["Not known. This session's policies could not be read."]);
        assert.equal($$(".pol-row, .disc").length, 0);
        assert.equal(!!button(), !!focus);
        assert.equal(count(), null, "no number is claimed of rules that were not read");
    }
});

test("rows still being read say so, and a focused rule is not yet called deleted", () => {
    for (const focus of [undefined, "s1"]) {
        draw({ focus });
        assert.deepEqual(said(), ["Reading the policies…"]);
        assert.equal($$(".pol-row, .disc").length, 0);
        assert.equal(!!button(), !!focus);
        assert.equal(count(), null, "no number is claimed of rules that were not read");
    }
});

// --- text from outside ---

test("a label, a source and a reason holding HTML are drawn as text, and hidden characters are marked", () => {
    const html = `<img src=x onerror=alert(1)><b>hi</b>`;
    draw({ rows: [row("session", "x", { label: `${html}\u202e`, source: `"${html}\u200b"`, broken: html })] });
    assert.equal($$("img, b").length, 0);
    assert.equal($(".row-name").textContent, `${html}⟨U+202E⟩`);
    assert.equal($(".pol-row pre").textContent, `"${html}⟨U+200B⟩"`);
    assert.equal($(".warn-body").textContent, `It may not be applied: ${html}`);
    assert.equal($$(".ctl-mark").length, 2);
});
