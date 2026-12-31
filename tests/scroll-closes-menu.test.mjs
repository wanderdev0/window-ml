// scroll-closes-menu.test.mjs — which scrolls close an open menu of the chat page: one of a box holding what the menu was
// opened on, where the menu would point at the wrong place; never its own, nor an unrelated box's (a reply growing).
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
const w = dom.window;
Object.assign(globalThis, { window: w, document: w.document, getComputedStyle: w.getComputedStyle, HTMLElement: w.HTMLElement, Node: w.Node, Event: w.Event, KeyboardEvent: w.KeyboardEvent, ShadowRoot: w.ShadowRoot, MutationObserver: w.MutationObserver, localStorage: w.localStorage, innerWidth: 1000, innerHeight: 800 });
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
globalThis.requestAnimationFrame = w.requestAnimationFrame.bind(w);
globalThis.cancelAnimationFrame = w.cancelAnimationFrame.bind(w);
globalThis.addEventListener = w.addEventListener.bind(w);
globalThis.removeEventListener = w.removeEventListener.bind(w);
globalThis.chrome = {
    runtime: { sendMessage: (_msg, cb) => cb?.({ data: { events: [{ run: "r1", t: 1, origin: "worker", subsystem: "page", kind: "held" }], runs: [] } }), lastError: undefined, onMessage: { addListener() {}, removeListener() {} } },
    storage: { local: { get: (_k, cb) => cb?.({}), set() {} }, sync: { get: (_k, cb) => cb?.({}), set() {} }, onChanged: { addListener() {}, removeListener() {} } },
};

const { h, render } = createRequire(import.meta.url)("preact");
const { RowMenu } = await import("../src/chat/row-menu.tsx");
const { GroupMenuButton } = await import("../src/chat/session-groups-ui.tsx");
const { FileRowMenu, SelectionMenu, RootMenu } = await import("../src/chat/files-menu.tsx");

let root;
/** A frame and more: every effect has run and every leaving copy is gone. */
const settled = () => new Promise((r) => setTimeout(r, 250));
const $ = (sel) => document.querySelector(sel);
const open = (sel) => !!$(sel) && !$(sel).classList.contains("leaving");
/** Which menu is open is a signal of the module, so it is closed (every menu here closes on the document's scroll) before the
 *  page is thrown away: left open, it would be drawn open by the next test's button and shut by its click. */
async function reset() {
    if (!root) return;
    document.dispatchEvent(new w.Event("scroll"));
    await settled();
    render(null, root);
    root = null;
    document.body.innerHTML = "";
}
afterEach(reset);

/** A box holding the menu's anchor (`.list > .box`), and another beside it that holds nothing of the menu's. */
function boxes() {
    document.body.innerHTML = '<div class="list"></div><div class="other"></div>';
    root = document.createElement("div");
    $(".list").appendChild(root);
}
const scrolled = async (target) => { target.dispatchEvent(new w.Event("scroll")); await settled(); };

// --- which scroll closes which menu ---

const rt = { id: "r", name: "R", kind: "browser", online: false, grants: [], capabilities: {} };
const file = { path: "agent/a.txt", name: "a.txt", kind: "file", size: 1 };
const MENUS = {
    "a session row's": { sel: ".chat-row-menu", node: () => h(RowMenu, { store: { isLocal: () => false }, s: { id: { runtime: "r", hash: "a" } }, rt, title: "t" }), show: () => $(".chat-row-more").click() },
    "a group's": { sel: ".chat-row-menu", node: () => h(GroupMenuButton, { group: { id: "g", name: "G", color: "blue", keys: [] } }), show: () => $(".sg-more").click() },
    "a file row's": { sel: ".fp-menu", node: () => h(FileRowMenu, { store: {}, sessionKey: "r:a", entry: file, label: "a.txt", action: null, onRename() {} }), show: () => $(".fp-more-btn").click() },
    "the path bar's folders": { sel: ".fp-root-menu", node: () => h(RootMenu, { roots: ["work"] }), show: () => $(".fp-root").click() },
};
/** The selection's menu is opened at a point on a row, which is its anchor. */
function selection() {
    boxes();
    const row = document.createElement("div");
    $(".list").appendChild(row);
    let closed = false;
    render(h(SelectionMenu, { at: { x: 5, y: 5 }, anchor: row, count: 2, onDelete() {}, onClose: () => { closed = true; render(null, root); } }), root);
    return () => closed;
}

for (const [whose, m] of Object.entries(MENUS)) {
    const up = async () => { boxes(); render(m.node(), root); await settled(); m.show(); await settled(); assert.ok(open(m.sel), "the menu is on the page"); };

    test(`${whose} menu stays open while an unrelated box scrolls, or the menu itself`, async () => {
        await up();
        await scrolled($(".other"));
        assert.ok(open(m.sel), "an unrelated box");
        await scrolled($(m.sel));
        assert.ok(open(m.sel), "its own scrolling");
    });

    test(`${whose} menu closes when a box holding its button scrolls, the document included`, async () => {
        for (const target of [() => $(".list"), () => document]) {
            await reset();
            await up();
            await scrolled(target());
            assert.ok(!open(m.sel));
        }
    });
}

test("the selection's menu stays open while an unrelated box scrolls, or the menu itself", async () => {
    const closed = selection();
    await settled();
    await scrolled($(".other"));
    await scrolled($(".fp-menu"));
    assert.equal(closed(), false);
});

test("the selection's menu closes when a box holding its row scrolls, the document included", async () => {
    for (const target of [() => $(".list"), () => document]) {
        await reset();
        const closed = selection();
        await settled();
        await scrolled(target());
        assert.equal(closed(), true);
    }
});
