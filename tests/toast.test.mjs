// toast.test.mjs — the warning card at the foot of a view (src/sidebar/toast.tsx): how long it stays, what holds it, and what closes it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "MouseEvent", "getComputedStyle"]) globalThis[k] ??= dom.window[k];
const { h, render } = createRequire(import.meta.url)("preact");
const { ToastSlot, showToast, hideToast, TOAST_MS, TOAST_AFTER_HOLD_MS } = await import("../src/sidebar/toast.tsx");

// --- the toast's time, what holds it, and its x ---

/** A mounted slot under mocked timers. `pass` moves the clock and lets the view redraw. */
async function mounted(t, run) {
    const real = setTimeout;
    const redraw = () => new Promise((r) => real(r, 40));   // preact's effects run on a frame or a 35 ms fallback
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const slot = document.createElement("div"), other = document.createElement("button");
    document.body.append(other, slot);
    render(h(ToastSlot, {}), slot);
    const card = () => slot.querySelector(".toast");
    const texts = () => [...slot.querySelectorAll(".toast .warn-body")].map((n) => n.textContent);
    const show = async (text) => { showToast(text); await redraw(); await redraw(); };
    const pass = async (ms) => { t.mock.timers.tick(ms); await redraw(); };
    const over = (type) => card().dispatchEvent(new dom.window.Event(type));
    try { await run({ slot, other, card, texts, show, pass, over, redraw }); }
    finally { hideToast(); render(null, slot); slot.remove(); other.remove(); t.mock.timers.reset(); }
}
/** Past the time and past the collapse. */
const GONE = TOAST_MS + 1000;

test("it goes by itself after TOAST_MS, not before", (t) => mounted(t, async ({ texts, show, pass }) => {
    assert.equal(TOAST_MS, 6000);
    await show("one");
    await pass(TOAST_MS - 100);
    assert.deepEqual(texts(), ["one"]);
    await pass(100); await pass(1000);
    assert.deepEqual(texts(), []);
}));

test("it stays while the pointer is over it, and has a while left once the pointer leaves", (t) => mounted(t, async ({ texts, show, pass, over }) => {
    await show("one");
    await pass(TOAST_MS - 1000);
    over("pointerenter");
    await pass(GONE);
    assert.deepEqual(texts(), ["one"]);
    over("pointerleave");
    await pass(TOAST_AFTER_HOLD_MS - 100);
    assert.deepEqual(texts(), ["one"]);
    await pass(100); await pass(1000);
    assert.deepEqual(texts(), []);
}));

test("it stays while the focus is in it", (t) => mounted(t, async ({ slot, other, texts, show, pass }) => {
    await show("one");
    slot.querySelector('button[aria-label="Dismiss"]').focus();
    await pass(GONE);
    assert.deepEqual(texts(), ["one"]);
    other.focus();
    await pass(GONE); await pass(1000);
    assert.deepEqual(texts(), []);
}));

test("the x closes it and gives the focus back to where it came from", (t) => mounted(t, async ({ slot, other, texts, show, pass }) => {
    await show("one");
    other.focus();
    slot.querySelector('button[aria-label="Dismiss"]').focus();
    slot.querySelector('button[aria-label="Dismiss"]').click();
    await pass(1000);
    assert.deepEqual(texts(), []);
    sameNode(document.activeElement, other);
}));

test("a second one replaces the first and has its own full time; the text is text", (t) => mounted(t, async ({ slot, texts, show, pass }) => {
    await show("one");
    await pass(TOAST_MS - 100);
    await show("<b>two</b>");
    assert.deepEqual(texts(), ["<b>two</b>"]);
    sameNode(slot.querySelector("b"), null);
    await pass(TOAST_MS - 100);
    assert.deepEqual(texts(), ["<b>two</b>"]);
}));

test("with reduced motion it goes at its time with no animation", (t) => mounted(t, async ({ slot, texts, show, pass }) => {
    const had = globalThis.matchMedia;
    globalThis.matchMedia = () => ({ matches: true });
    let animated = 0;
    const animate = dom.window.HTMLElement.prototype.animate;
    dom.window.HTMLElement.prototype.animate = () => { animated++; };
    try {
        await show("one");
        await pass(TOAST_MS);
        assert.deepEqual(texts(), []);
        assert.equal(animated, 0);
    } finally { globalThis.matchMedia = had; dom.window.HTMLElement.prototype.animate = animate; }
}));

test("a slot that unmounts forgets its note, so it does not come back with the next one", (t) => mounted(t, async ({ slot, texts, show, redraw }) => {
    await show("one");
    render(null, slot); await redraw();
    render(h(ToastSlot, {}), slot); await redraw(); await redraw();
    assert.deepEqual(texts(), []);
}));
