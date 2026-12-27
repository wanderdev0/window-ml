// peek-row.test.mjs — the session menu's "look at the page" row, by WHO shows it (src/chat/row-menu.tsx `usePeek`):
// the browser that OWNS the run (`store.isLocal`) goes to the tab with `tab.focus`, through the store's send and so the
// worker, never `chrome.*`; a surface attached from elsewhere keeps the screenshot. Both keep a reason when disabled.
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
const w = dom.window;
Object.assign(globalThis, { window: w, document: w.document, getComputedStyle: w.getComputedStyle, HTMLElement: w.HTMLElement, Node: w.Node, Event: w.Event });
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const { h, render } = createRequire(import.meta.url)("preact");

let SessionActions, usePeek;
before(async () => { ({ SessionActions, usePeek } = await import("../src/chat/row-menu.tsx")); });

const ID = { runtime: "rt", hash: "abc" };
const grants = (...scopes) => scopes.map((scope) => ({ scope }));
const rt = (over = {}) => ({ id: "rt", name: "Laptop", kind: "browser", online: true, contractVersion: 1, capabilities: { tabs: true, screenshots: true }, grants: grants("drive", "screen", "write"), ...over });
const summary = (tabId = 7) => ({ id: ID, kind: "agent", title: "t", page: tabId == null ? undefined : { tabId, url: "https://x.test/" } });
const store = (local) => {
    const sent = [];
    return { sent, isLocal: () => local, host: { self: { id: "me" } }, send: async (c) => { sent.push(c); return { ok: true, data: { image: "data:image/png;base64,AA" } }; } };
};

let root;
beforeEach(() => { document.body.innerHTML = ""; root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => render(null, root));

const peekOf = (st, r, s) => {
    let got;
    const Probe = () => { got = usePeek(st, ID, r, "rt:abc", s); return null; };
    render(h(Probe, null), root);
    return got;
};

// --- the run's own browser: go to the tab ---

test("on the run's own browser the row goes to the tab: tab.focus, labelled for it", () => {
    const st = store(true);
    const p = peekOf(st, rt(), summary(7));
    assert.equal(p.label, "Open current tab");
    assert.equal(p.local, true);
    assert.equal(p.why, undefined);
    p.peek();
    assert.deepEqual(st.sent, [{ type: "tab.focus", runtime: "rt", tabId: 7 }], "no screenshot, and nothing but the session command");
});

// --- attached from elsewhere: the screenshot ---

test("attached from elsewhere the row keeps the screenshot", () => {
    const st = store(false);
    const p = peekOf(st, rt(), summary(7));
    assert.equal(p.label, "Look at the page");
    assert.equal(p.local, false);
    assert.equal(p.why, undefined);
    p.peek();
    assert.equal(st.sent[0].type, "tab.screenshot");
    assert.deepEqual(st.sent[0].target, { session: ID });
});

// --- the reasons a row is disabled ---

test("a run with no tab keeps its reason on either surface", () => {
    assert.match(peekOf(store(true), rt(), summary(null)).why, /not on a tab/);
    assert.match(peekOf(store(false), rt(), summary(null)).why, /not on a tab/);
});

test("local: a runtime without tabs, or a device that may not drive it, says why", () => {
    assert.match(peekOf(store(true), rt({ capabilities: {} }), summary()).why, /cannot bring a tab forward/);
    assert.match(peekOf(store(true), rt({ grants: grants("screen") }), summary()).why, /may only watch/);
});

test("local: the screenshot's own conditions do not apply", () => {
    assert.equal(peekOf(store(true), rt({ capabilities: { tabs: true } }), summary()).why, undefined);
});

test("remote: offline, no screenshots and no scope each still say why", () => {
    assert.match(peekOf(store(false), rt({ online: false }), summary()).why, /offline/);
    assert.match(peekOf(store(false), rt({ capabilities: { tabs: true } }), summary()).why, /screenshots/);
    assert.match(peekOf(store(false), rt({ grants: grants("write") }), summary()).why, /may only watch/);
});

// --- the menu row itself ---

test("the menu row reads the same: label, and a disabled reason as the row's description", () => {
    const mk = (local, tabId) => {
        render(h(SessionActions, { store: store(local), s: summary(tabId), rt: rt(), title: "t", onPicked() {} }), root);
        return [...root.querySelectorAll("button")].find((b) => /Open current tab|Look at the page/.test(b.textContent));
    };
    assert.match(mk(true, 7).textContent, /Open current tab/);
    assert.match(mk(false, 7).textContent, /Look at the page/);
    const off = mk(true, null);
    assert.equal(off.getAttribute("aria-disabled"), "true");
    assert.match(document.getElementById(off.getAttribute("aria-describedby")).textContent, /^This run is not on a tab\.$/);
});

// --- the menu's groups ---

const drawn = () => [...root.children].filter((c) => c.matches('button, [role="separator"]')).map((c) => (c.matches('[role="separator"]') ? "-" : c.querySelector(".chat-menu-label").firstChild.textContent));
const menuFor = (r, extra = {}) => { render(h(SessionActions, { store: store(false), s: summary(7), rt: r, title: "t", onPicked() {}, ...extra }), root); return drawn(); };

test("every right: four groups with a rule between each", () => {
    const r = rt({ grants: grants("drive", "screen", "write", "view"), capabilities: { tabs: true, screenshots: true } });
    assert.deepEqual(menuFor(r, { files: { detail: "2", toggle() {} }, onExport() {} }),
        ["Summary", "Files", "Look at the page", "-", "Pin to the top", "Rename…", "-", "Export chat…", "Copy session id", "-", "Delete…"]);
});

test("no delete, no rename, no export: no rule is doubled or left at an end", () => {
    const rows = menuFor(rt({ grants: grants("view") }));
    assert.deepEqual(rows, ["Summary", "Look at the page", "-", "Pin to the top", "-", "Copy session id"]);
});
