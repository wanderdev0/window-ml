// menu-escape.test.mjs — a key pressed the moment a menu or popover of the chat page is on the page reaches it, and one
// that takes the focus has it by then. Beside dialog-escape.test.mjs: nothing here runs a frame between the draw and the
// key, only the microtasks Preact draws in.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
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

// Our own keydown listeners on the document and the window (jsdom adds its own): what an open menu adds it must take back.
const keys = new Set();
for (const target of [w.document, w]) {
    const add = target.addEventListener.bind(target), remove = target.removeEventListener.bind(target);
    target.addEventListener = (type, fn, o) => { if (type === "keydown" && !new Error().stack.split("\n")[2].includes("node_modules")) keys.add(fn); add(type, fn, o); };
    target.removeEventListener = (type, fn, o) => { if (type === "keydown") keys.delete(fn); remove(type, fn, o); };
}

const { h, render } = createRequire(import.meta.url)("preact");
const { RowMenu, RenameDialog } = await import("../src/chat/row-menu.tsx");
const { GroupMenuButton, GroupDialog, openNewGroup } = await import("../src/chat/session-groups-ui.tsx");
const { GearMenu } = await import("../src/chat/nav.tsx");
const { DockFrame } = await import("../src/chat/dock.tsx");
const { SessionPane } = await import("../src/chat/chat-app.tsx");
const { ChatStore } = await import("../src/chat/chat-store.ts");
const { RunLogView } = await import("../src/sidebar/run-log-view.tsx");
const { ContextMenu, ctxMenu } = await import("../src/sidebar/ui-kit.tsx");
const { HoverCard } = await import("../src/sidebar/hover-card.tsx");
const { FoldBadges } = await import("../src/sidebar/resource/fold-badges.tsx");
const { PythonBench } = await import("../src/sidebar/vram-bench.tsx");
const { ModelPicker } = await import("../src/chat/model-picker.tsx");
const { FileRowMenu, SelectionMenu, RootMenu } = await import("../src/chat/files-menu.tsx");

let root;
const draw = (node) => {
    if (!root) { root = document.createElement("div"); document.body.appendChild(root); }
    render(node, root);
};
afterEach(() => { if (root) render(null, root); root = null; ctxMenu.value = null; document.body.innerHTML = ""; });

/** Preact draws a state change in microtasks; after these the node is on the page and no passive effect has run. */
const committed = async () => { for (let i = 0; i < 6; i++) await null; };
/** A frame and more: every effect has run and every leaving copy is gone. */
const settled = () => new Promise((r) => setTimeout(r, 250));
const $ = (sel) => document.querySelector(sel);
const open = (sel) => $(sel) && !$(sel).classList.contains("leaving");
const escape = () => {
    const e = new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(e);
    return e;
};
const elsewhere = () => { const b = document.createElement("button"); document.body.appendChild(b); b.focus(); return b; };

/**
 * Open a menu, press Escape in the step that draws it, then press it again.
 * @param sel the menu while it is open
 * @param show what opens it
 * @param opener where the focus goes on Escape; absent where the menu does not move it
 */
async function escapeAtOnce({ sel, show, opener }) {
    await settled();
    const before = keys.size;
    await show();
    await committed();
    assert.ok(open(sel), "the menu is on the page");
    escape();
    await committed();
    assert.ok(!open(sel), "the Escape closed it");
    if (opener) sameNode(document.activeElement, $(opener));
    await settled();
    sameNode($(sel), null);
    assert.equal(keys.size, before, "its key listener is gone");
    const other = elsewhere();
    const again = escape();
    await committed();
    assert.equal(again.defaultPrevented, false);
    sameNode(document.activeElement, other);
    sameNode($(sel), null);
}

// --- the session list and the page's own menus ---

const rt = { id: "r", name: "R", kind: "browser", online: false, grants: [], capabilities: {} };
const session = { id: { runtime: "r", hash: "a" } };

test("a session row's menu hears Escape in the step that draws it, and gives the focus back to its ⋮", async () => {
    draw(h(RowMenu, { store: { isLocal: () => false }, s: session, rt, title: "t" }));
    await escapeAtOnce({ sel: ".chat-row-menu", show: () => $(".chat-row-more").click(), opener: ".chat-row-more" });
});

test("a group's menu hears Escape in the step that draws it, and gives the focus back to its ⋮", async () => {
    draw(h(GroupMenuButton, { group: { id: "g", name: "G", color: "blue", keys: [] } }));
    await escapeAtOnce({ sel: ".chat-row-menu", show: () => $(".sg-more").click(), opener: ".sg-more" });
});

test("the gear's menu hears Escape in the step that draws it", async () => {
    draw(h(GearMenu, {}));
    await escapeAtOnce({ sel: ".chat-gear-menu", show: () => $(".chat-gear-btn").click() });
});

test("the open session's menu hears Escape in the step that draws it", async () => {
    const host = { self: { id: "me" }, list: () => () => {}, subscribe: () => () => {}, send: async () => ({ ok: false, error: { code: "unsupported" } }) };
    const store = new ChatStore(host);
    draw(h(SessionPane, { store, sessionKey: "r:a", narrow: false }));
    await escapeAtOnce({ sel: ".chat-head-menu", show: () => $(".chat-head-more").click() });
});

// --- a name typed in the step that draws its dialog ---

/** Type into the field as a person does: over what is selected, or at the caret. */
const type = (field, text) => {
    field.setRangeText(text, field.selectionStart, field.selectionEnd, "end");
    field.dispatchEvent(new w.Event("input", { bubbles: true }));
};

for (const renamed of [false, true]) test(`a session's new name typed at once is the one sent, over ${renamed ? "a name the person gave" : "the model's title"}`, async () => {
    const sent = [];
    const store = { isLocal: () => false, send: async (c) => { sent.push(c); return { ok: true }; } };
    const online = { ...rt, online: true, grants: [{ scope: "drive" }] };
    draw(h("div", {}, h(RowMenu, { store, s: { ...session, renamed }, rt: online, title: "Old name" }), h(RenameDialog, { store })));
    $(".chat-row-more").click();
    await committed();
    [...document.querySelectorAll('.chat-row-menu [role="menuitem"]')].find((b) => b.textContent.includes("Rename")).click();
    await committed();
    const field = $(".chat-dialog-field");
    sameNode(document.activeElement, field);
    assert.equal(field.value, renamed ? "Old name" : "");
    type(field, "New");
    await settled();
    type(field, " name");
    await settled();
    assert.equal(field.value, "New name");
    $("form.chat-dialog").dispatchEvent(new w.Event("submit", { bubbles: true, cancelable: true }));
    await settled();
    assert.deepEqual(sent.filter((c) => c.type === "session.rename").map((c) => c.title), ["New name"]);
    sameNode($(".chat-dialog"), null);
});

test("a group's name typed at once stays whole", async () => {
    draw(h(GroupDialog, {}));
    openNewGroup({}, "r:a");
    await committed();
    const field = $(".chat-dialog-field");
    type(field, "New");
    await settled();
    type(field, " group");
    assert.equal(field.value, "New group");
});

// --- the panels and what is in them ---

test("a dock panel's menu hears Escape in the step that draws it", async () => {
    draw(h(DockFrame, { panels: [{ id: "resource", title: "Resources", icon: null, body: h("div", null), close() {} }], narrow: false }, h("p", null)));
    await escapeAtOnce({ sel: ".dock-popup", show: () => $(".dock-menu button").click() });
});

test("the execution log's menu hears Escape in the step that draws it", async () => {
    draw(h(RunLogView, { run: "r1" }));
    await escapeAtOnce({ sel: ".runlog-menu .menu", show: () => $(".runlog-menu button").click() });
});

test("the right-click menu hears Escape in the step that draws it", async () => {
    draw(h(ContextMenu, {}));
    await escapeAtOnce({ sel: ".ctx-menu", show: () => { ctxMenu.value = { x: 1, y: 1, items: [{ label: "Copy", run() {} }] }; } });
});

test("a hover card hears Escape in the step that draws it", async () => {
    draw(h(HoverCard, { card: "more", inMs: 0 }, "text"));
    await escapeAtOnce({ sel: ".hc-card", show: async () => {
        $(".hc").dispatchEvent(new w.MouseEvent("pointerenter"));
        await new Promise((r) => setTimeout(r, 0));
    } });
});

test("the folded badges' popover hears Escape in the step that draws it, and gives the focus back to its chip", async () => {
    const own = ["clientWidth", "getBoundingClientRect"].map((k) => [k, Object.getOwnPropertyDescriptor(w.HTMLElement.prototype, k)]);
    Object.defineProperty(w.HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 30 });
    w.HTMLElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 10, width: 100, height: 10 });
    try {
        draw(h(FoldBadges, { label: "more", items: [{ key: "a", fold: 1, el: h("i", null, "a") }, { key: "b", fold: 1, el: h("i", null, "b") }] }));
        await settled();
        await escapeAtOnce({ sel: ".fold-pop.open", show: () => $(".fold-chip").click(), opener: ".fold-chip" });
    } finally {
        for (const [k, d] of own) if (d) Object.defineProperty(w.HTMLElement.prototype, k, d); else delete w.HTMLElement.prototype[k];
    }
});

test("the bench's environment panel hears Escape in the step that draws it", async () => {
    draw(h(PythonBench, {}));
    await escapeAtOnce({ sel: ".bench-env", show: () => $(".bench-env-btn").click() });
});

// --- menus that take the focus ---

test("a picker's filter has the focus in the step that draws its list, and Escape there gives it back to the pill", async () => {
    draw(h(ModelPicker, { models: [{ id: "a", default: true }, { id: "b" }], value: "", onChange() {} }));
    await settled();
    $(".tp-pill").click();
    await committed();
    assert.ok($(".tp-pop"), "the list is on the page");
    sameNode(document.activeElement, $(".tp-filter"));
    escape();
    await committed();
    sameNode($(".tp-pop"), null);
    sameNode(document.activeElement, $(".tp-pill"));
});

// --- the files panel's menus ---

const entry = { name: "f", kind: "file" };

test("a file row's menu hears Escape in the step that draws it, and gives the focus back to its ⋮", async () => {
    draw(h(FileRowMenu, { store: {}, sessionKey: "r:a", entry, label: "f", action: null, onDelete() {} }));
    await escapeAtOnce({ sel: ".fp-menu", show: () => $(".fp-more-btn").click(), opener: ".fp-more-btn" });
});

test("a selection's menu hears Escape in the step that draws it, once", async () => {
    let closed = 0;
    draw(h(SelectionMenu, { at: { x: 1, y: 1 }, count: 2, onClose: () => { closed++; } }));
    assert.ok($(".fp-menu"));
    escape();
    assert.equal(closed, 1);
    render(null, root);
    escape();
    assert.equal(closed, 1);
});

test("the folders menu has the focus on the current folder in the step that draws it, and Escape gives it back", async () => {
    draw(h(RootMenu, { roots: ["work"] }));
    await escapeAtOnce({ sel: ".fp-root-menu", opener: ".fp-root", show: async () => {
        $(".fp-root").click();
        await committed();
        sameNode(document.activeElement, $('.fp-root-menu [aria-checked="true"]'));
    } });
});
