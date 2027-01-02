// menu-item-off.test.mjs — a menu row that cannot be used (src/chat/menu.tsx `MenuItem` with `off`): where there is a
// pointer its reason is the row's TOOLTIP and the row stays one line; where there is no hover (`(hover: none)`) it stays
// a visible second line. Either way the row is aria-disabled (not `disabled`), keeps its place in the tab order, ignores
// a click, and has the reason as its `aria-describedby`.
import { test, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";
import { sameNode } from "./same-node.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true, url: "http://localhost/" });
const w = dom.window;
Object.assign(globalThis, { window: w, document: w.document, getComputedStyle: w.getComputedStyle, HTMLElement: w.HTMLElement, Node: w.Node, Event: w.Event });
const { h, render } = createRequire(import.meta.url)("preact");

let MenuItem, cursorTip;
before(async () => {
    ({ MenuItem } = await import("../src/chat/menu.tsx"));
    ({ cursorTip } = await import("../src/sidebar/ui-kit.tsx"));
});

const WHY = "This run is not on a tab — there is no page to look at.";
let root, picked;
const setHover = (none) => { globalThis.matchMedia = (q) => ({ matches: none && q === "(hover: none)", addEventListener() {}, removeEventListener() {} }); };
beforeEach(() => { picked = []; document.body.innerHTML = ""; root = document.createElement("div"); document.body.appendChild(root); if (cursorTip) cursorTip.value = null; });
afterEach(() => { render(null, root); });

const mount = (props) => {
    render(h(MenuItem, { icon: null, label: "Look at the page", onPick: () => picked.push("pick"), ...props }), root);
    return root.querySelector("button");
};
const wait = () => new Promise((r) => setTimeout(r, 20));

// --- a pointer surface: the reason is a tooltip ---

test("pointer: a disabled row's reason is a tip, not a visible second line", async () => {
    setHover(false);
    const b = mount({ off: true, note: WHY });
    await wait();
    const note = b.querySelector(".chat-menu-note");
    assert.ok(note.classList.contains("tip"), "the sub-line is the visually hidden description, not drawn");
    b.dispatchEvent(new w.MouseEvent("pointermove", { bubbles: true, clientX: 5, clientY: 5 }));
    assert.equal(cursorTip.value?.text, WHY, "hovering raises the panel's tip with the reason");
    assert.equal(cursorTip.value?.plain, true, "as plain text, never markdown");
    assert.equal(b.hasAttribute("title"), false, "never the browser's title");
});

test("pointer: a disabled row is aria-disabled, focusable, described, and ignores a click", async () => {
    setHover(false);
    const b = mount({ off: true, note: WHY });
    await wait();
    assert.equal(b.getAttribute("aria-disabled"), "true");
    assert.equal(b.hasAttribute("disabled"), false, "`disabled` would drop hover and focus");
    assert.notEqual(b.tabIndex, -1);
    b.focus();
    sameNode(document.activeElement, b);
    assert.equal(document.getElementById(b.getAttribute("aria-describedby")).textContent, WHY);
    b.click();
    assert.deepEqual(picked, []);
});

test("pointer: an enabled row still picks and has no tip", async () => {
    setHover(false);
    const b = mount({});
    await wait();
    assert.equal(b.hasAttribute("data-tip"), false);
    assert.equal(b.hasAttribute("aria-describedby"), false);
    b.click();
    assert.deepEqual(picked, ["pick"]);
});

// --- a surface with no hover: the reason stays on screen ---

test("touch: the reason stays a visible second line, with no tip handlers", async () => {
    setHover(true);
    const b = mount({ off: true, note: WHY });
    await wait();
    const note = b.querySelector(".chat-menu-note");
    assert.equal(note.textContent, WHY);
    assert.equal(note.classList.contains("tip"), false, "drawn, because a tap is the only way to learn it");
    assert.equal(b.hasAttribute("data-tip"), false);
    b.click();
    assert.deepEqual(picked, [], "a tap on a disabled row does nothing but leave its reason in view");
});

// --- the keyboard: the same tip on focus ---

test("pointer: keyboard focus on a disabled row raises its reason's tip, and leaving takes it down", async () => {
    setHover(false);
    const b = mount({ off: true, note: WHY });
    await wait();
    // jsdom keeps no input modality, so say what a browser says of a keyboard's focus.
    b.matches = (sel) => sel === ":focus-visible";
    b.focus();
    assert.equal(cursorTip.value?.text, WHY);
    assert.equal(cursorTip.value?.plain, true);
    b.blur();
    assert.equal(cursorTip.value, null);
});
