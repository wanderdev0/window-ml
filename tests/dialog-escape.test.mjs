// dialog-escape.test.mjs — a key pressed the moment a modal is on the page reaches it: the shared dialog
// (src/sidebar/dialog.tsx) and the sessions drawer (src/chat/sessions-drawer.tsx). Nothing here waits between the draw
// and the key: a frame between the two is the gap the rows are about.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, getComputedStyle: dom.window.getComputedStyle, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, Event: dom.window.Event, ShadowRoot: dom.window.ShadowRoot });
const { h, render } = createRequire(import.meta.url)("preact");
const { Dialog } = await import("../src/sidebar/dialog.tsx");
const { SessionsDrawer } = await import("../src/chat/sessions-drawer.tsx");

let root;
const draw = (C, props, ...children) => {
    if (!root) { root = document.createElement("div"); document.body.appendChild(root); }
    render(h(C, props, ...children), root);
};
afterEach(() => { if (root) render(null, root); root = null; document.body.innerHTML = ""; });

/** Escape, sent to whatever has the focus, as a browser sends it. */
const escape = () => (document.activeElement ?? document.body).dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

// --- a key in the step that draws the modal ---

test("Escape in the step that draws a dialog closes it, once", () => {
    let closed = 0;
    draw(Dialog, { onClose: () => { closed++; }, labelledBy: "t" }, h("h2", { id: "t" }, "Title"));
    assert.ok(document.querySelector(".chat-dialog"), "the card is on the page");
    escape();
    assert.equal(closed, 1);
});

test("a dialog has the focus in the step that draws it: its card, or the control the caller names", () => {
    draw(Dialog, { onClose() {}, labelledBy: "t" }, h("h2", { id: "t" }, "Title"));
    sameNode(document.activeElement, document.querySelector(".chat-dialog"));
    render(null, root);
    const field = { current: null };
    draw(Dialog, { onClose() {}, labelledBy: "t", initialFocus: field }, h("input", { ref: field }));
    assert.ok(field.current);
    sameNode(document.activeElement, field.current);
});

test("a dialog drawn again keeps the focus where the person put it, and hears Escape once", () => {
    let closed = 0;
    const props = { onClose: () => { closed++; }, labelledBy: "t" };
    draw(Dialog, props, h("button", { id: "b" }, "one"));
    document.getElementById("b").focus();
    draw(Dialog, props, h("button", { id: "b" }, "two"));
    sameNode(document.activeElement, document.getElementById("b"));
    escape();
    assert.equal(closed, 1);
});

test("a dialog taken away hears nothing more", () => {
    let closed = 0;
    draw(Dialog, { onClose: () => { closed++; }, labelledBy: "t" }, "x");
    render(null, root);
    sameNode(document.querySelector(".chat-dialog"), null);
    escape();
    assert.equal(closed, 0);
});

test("Escape in the step that opens the sessions drawer closes it, once", () => {
    let closed = 0;
    const onClose = () => { closed++; };
    draw(SessionsDrawer, { open: false, onClose }, h("button", {}, "a session"));
    escape();
    assert.equal(closed, 0, "a closed drawer does not take the key");
    draw(SessionsDrawer, { open: true, onClose }, h("button", {}, "a session"));
    assert.ok(document.querySelector(".chat-drawer"), "the drawer is on the page");
    escape();
    assert.equal(closed, 1);
});

test("the sessions drawer drawn closed hears nothing more", () => {
    let closed = 0;
    const onClose = () => { closed++; };
    draw(SessionsDrawer, { open: true, onClose }, h("button", {}, "a session"));
    draw(SessionsDrawer, { open: false, onClose }, h("button", {}, "a session"));
    escape();
    assert.equal(closed, 0);
});
