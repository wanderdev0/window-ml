// plus-menu.test.mjs — the chat composer's "+" menu (src/chat/plus-menu.tsx): the two rows, the page row's words and
// reasons, the keyboard, a press outside, and that the upload runs inside the row's own click.
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { sameNode } from "./same-node.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
const w = dom.window;
Object.assign(globalThis, { window: w, document: w.document, getComputedStyle: w.getComputedStyle, HTMLElement: w.HTMLElement, Node: w.Node, Event: w.Event });
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const { h, render } = createRequire(import.meta.url)("preact");
const { act } = createRequire(import.meta.url)("preact/test-utils");

let PlusMenu;
before(async () => { ({ PlusMenu } = await import("../src/chat/plus-menu.tsx")); });

const PICK = { onTab: true, label: "Fare **search** <b>x</b>", busy: false, canPick: true, detachTab: true };
let root, did;
beforeEach(() => { did = []; document.body.innerHTML = ""; root = document.createElement("div"); document.body.appendChild(root); });
afterEach(() => act(() => render(null, root)));

const mount = async (page = PICK, uploadLabel = "Upload a file") => {
    await act(async () => { render(h(PlusMenu, { uploadLabel, page, upload: () => did.push("upload"), onPage: () => did.push("page") }), root); });
    return root.querySelector("button.chat-plus-btn");
};
const click = (el) => act(async () => { el.click(); });
const key = (k) => act(async () => { document.activeElement.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
const rows = () => [...root.querySelectorAll('[role="menuitem"]')];
const menu = () => root.querySelector('[role="menu"]:not(.leaving)');

// --- the rows ---

test("the + opens a menu with upload and the page's row, and says so to a reader", async () => {
    const plus = await mount();
    assert.equal(plus.getAttribute("aria-haspopup"), "menu");
    assert.equal(plus.getAttribute("aria-expanded"), "false");
    sameNode(menu(), null);
    await click(plus);
    assert.equal(plus.getAttribute("aria-expanded"), "true");
    assert.deepEqual(rows().map((r) => r.querySelector(".chat-menu-label").textContent), ["Upload a file", "Page"]);
    assert.equal(rows()[1].querySelector(".chat-menu-val").textContent, PICK.label, "the title is text: no markdown, no markup");
    sameNode(rows()[1].querySelector("b, strong"), null);
});

test("a run on no tab says No page; an images-only runtime says Upload an image", async () => {
    await click(await mount({ ...PICK, onTab: false, label: "none" }, "Upload an image"));
    assert.deepEqual(rows().map((r) => r.querySelector(".chat-menu-label").textContent), ["Upload an image", "No page"]);
    sameNode(rows()[1].querySelector(".chat-menu-val"), null);
});

test("each row runs its own act, closes the menu and leaves focus on the +", async () => {
    const plus = await mount();
    await click(plus);
    await click(rows()[0]);
    assert.deepEqual(did, ["upload"]);
    assert.equal(plus.getAttribute("aria-expanded"), "false");
    sameNode(document.activeElement, plus);
    await click(plus);
    await click(rows()[1]);
    assert.deepEqual(did, ["upload", "page"]);
    sameNode(document.activeElement, plus);
});

// --- the page row cannot be used ---

test("a turn going, and a device that may not resume, grey the page row with the reason", async () => {
    for (const [page, why] of [[{ ...PICK, busy: true }, /waits for the turn to end/], [{ ...PICK, canPick: false }, /may not resume this session/]]) {
        await act(() => render(null, root));
        await click(await mount(page));
        const row = rows()[1];
        assert.equal(row.getAttribute("aria-disabled"), "true");
        assert.match(document.getElementById(row.getAttribute("aria-describedby")).textContent, why);
        await click(row);
        assert.deepEqual(did, []);
        assert.ok(menu(), "the menu stays");
    }
});

test("where the reason is drawn under the label (no hover) the title leaves the row; with a pointer it stays", async () => {
    const was = globalThis.matchMedia;
    try {
        for (const [noHover, title] of [[true, null], [false, PICK.label]]) {
            await act(() => render(null, root));
            globalThis.matchMedia = w.matchMedia = (q) => ({ matches: noHover && q === "(hover: none)", addEventListener() {}, removeEventListener() {} });
            await click(await mount({ ...PICK, busy: true }));
            assert.equal(rows()[1].querySelector(".chat-menu-val")?.textContent ?? null, title, `no hover: ${noHover}`);
        }
        // A row that can be used keeps its title on a phone: there is no reason to make room for.
        await act(() => render(null, root));
        globalThis.matchMedia = w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
        await click(await mount());
        assert.equal(rows()[1].querySelector(".chat-menu-val").textContent, PICK.label);
    } finally { globalThis.matchMedia = was; delete w.matchMedia; }
});

// --- the keyboard and a press outside ---

test("arrows move between the rows, Escape closes and returns to the +", async () => {
    const plus = await mount();
    await click(plus);
    const [up, pg] = rows();
    sameNode(document.activeElement, up);
    await key("ArrowDown");
    sameNode(document.activeElement, pg);
    await key("ArrowDown");
    sameNode(document.activeElement, up);
    await key("ArrowUp");
    sameNode(document.activeElement, pg);
    await key("Home");
    sameNode(document.activeElement, up);
    await key("End");
    sameNode(document.activeElement, pg);
    await key("Escape");
    assert.equal(plus.getAttribute("aria-expanded"), "false");
    sameNode(document.activeElement, plus);
});

test("a press outside closes it; a press inside does not", async () => {
    const plus = await mount();
    await click(plus);
    await act(async () => { rows()[1].dispatchEvent(new w.Event("pointerdown", { bubbles: true })); });
    assert.equal(plus.getAttribute("aria-expanded"), "true");
    await act(async () => { document.body.dispatchEvent(new w.Event("pointerdown", { bubbles: true })); });
    assert.equal(plus.getAttribute("aria-expanded"), "false");
});
