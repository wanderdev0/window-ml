// toast.test.mjs — the note at the foot of a view (src/sidebar/toast.tsx): how long it stays, what holds it, and what closes it.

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
    const texts = () => [...slot.querySelectorAll(".toast .chat-notice > span")].map((n) => n.textContent);
    const show = async (text) => { showToast(text); await redraw(); await redraw(); };
    const pass = async (ms) => { t.mock.timers.tick(ms); await redraw(); };
    const over = (type) => card().dispatchEvent(new dom.window.Event(type));
    // Past its time AND past the collapse after it, whose timer is set only when the first one fires: one tick would
    // leave a card that nothing holds still on screen.
    const long = async () => { await pass(GONE); await pass(1000); };
    try { await run({ slot, other, card, texts, show, pass, over, redraw, long }); }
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

test("it stays while the pointer is over it, and has a while left once the pointer leaves", (t) => mounted(t, async ({ long, texts, show, pass, over }) => {
    await show("one");
    await pass(TOAST_MS - 1000);
    over("pointerenter");
    await long();
    assert.deepEqual(texts(), ["one"]);
    over("pointerleave");
    await pass(TOAST_AFTER_HOLD_MS - 100);
    assert.deepEqual(texts(), ["one"]);
    await pass(100); await pass(1000);
    assert.deepEqual(texts(), []);
}));

test("a move over it holds it too: after a leave replayed for the page, the browser sends no enter on the way back", (t) => mounted(t, async ({ long, texts, show, pass, over }) => {
    await show("one");
    over("pointerenter");
    over("pointerleave");
    over("pointermove");
    await long();
    assert.deepEqual(texts(), ["one"]);
    over("pointerleave");
    await long();
    assert.deepEqual(texts(), []);
}));

test("it stays while the focus is in it", (t) => mounted(t, async ({ long, slot, other, texts, show, pass }) => {
    await show("one");
    slot.querySelector('button[aria-label="Dismiss"]').focus();
    await long();
    assert.deepEqual(texts(), ["one"]);
    other.focus();
    await long();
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

test("one shown while the last is still collapsing stays", (t) => mounted(t, async ({ texts, show, pass }) => {
    await show("one");
    await pass(TOAST_MS);
    await show("two");
    assert.deepEqual(texts(), ["two"]);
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

// --- it stands clear of an approval card that is waiting ---

/** jsdom lays nothing out: an element's box is its `data-rect="top,bottom"`, the slot stands at FOOT, a toast is 60 tall. */
const FOOT = 600, TALL = 60 + 16;
function stubBoxes() {
    const proto = dom.window.HTMLElement.prototype, rect = proto.getBoundingClientRect;
    const tall = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
    proto.getBoundingClientRect = function () {
        const [top, bottom] = this.classList.contains("toast-slot") ? [FOOT, FOOT] : (this.dataset.rect ?? "0,0").split(",").map(Number);
        return { top, bottom, height: bottom - top, left: 0, right: 390, width: 390, x: 0, y: top };
    };
    Object.defineProperty(proto, "offsetHeight", { configurable: true, get() { return this.classList.contains("toast") ? 60 : 0; } });
    return () => { proto.getBoundingClientRect = rect; Object.defineProperty(proto, "offsetHeight", tall); };
}

/** A view holding `cards` (a transcript from 0 to FOOT) with the slot after it, a note raised: how far the toast is lifted. */
async function liftOver(cards) {
    const restore = stubBoxes(), around = document.createElement("div"), slot = document.createElement("div");
    around.innerHTML = `<div class="view" data-rect="0,${FOOT}"><div>${cards}</div></div>`;
    around.appendChild(slot);
    document.body.appendChild(around);
    const redraw = () => new Promise((r) => setTimeout(r, 40));
    try {
        render(h(ToastSlot, {}), slot);
        // The slot is read where `around` holds it, as a surface puts it: straight under its view.
        around.appendChild(slot.firstElementChild);
        showToast("one");
        await redraw(); await redraw();
        return around.querySelector(".toast-box").style.bottom;
    } finally { hideToast(); await redraw(); render(null, slot); around.remove(); restore(); }
}
const card = (rect, button, cls = "") => `<div class="astep-approve${cls}" data-rect="${rect}"><span>What is asked</span>${button ? `<button class="appr-btn" data-rect="${button}"></button>` : ""}</div>`;

for (const [what, cls] of [["a step's card", ""], ["an ask inside a running step", " ask"], ["the task deck's card", " ask task-ask-card"]])
    test(`over ${what} waiting at the foot, it stands above the whole card, its text included`, async () => {
        assert.equal(await liftOver(card("450,600", "560,590", cls)), `${FOOT - 450}px`);
    });

test("with no card waiting it stays at the foot: none at all, one higher up, one with no buttons, one on its way out", async () => {
    for (const cards of ["", card("100,300", "270,290"), card("450,600", null), card("450,600", "560,590", " ask leaving"), card("450,600", "560,590", " closing")])
        assert.equal(await liftOver(cards), "0px", cards);
});

test("with no room above the card it stands at the top edge of the transcript", async () => {
    assert.equal(await liftOver(card("40,600", "560,590")), `${FOOT - TALL}px`);
});

test("at the top edge it still leaves a button clear", async () => {
    assert.equal(await liftOver(card("0,50", "30,50") + card("60,600", "560,590")), `${FOOT - (50 + TALL)}px`);
});

test("a step that is waiting is cleared whole: the code above its approval box is what is being approved", async () => {
    assert.equal(await liftOver(`<div class="astep tool" data-rect="300,600"><pre>os.remove(name)</pre>${card("480,590", "560,585")}</div>`), `${FOOT - 300}px`);
});
