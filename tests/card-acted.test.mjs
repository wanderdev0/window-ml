// card-acted.test.mjs — what counts as the person acting in the corner card (src/sidebar/card/card-acted.ts). What the card
// does with it is in tests/card-keys.test.mjs and tests/e2e/card-focus.spec.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { fire } from "./trusted-window-ui-harness.mjs";

const win = new JSDOM("<body><button>b</button></body>").window;
Object.assign(globalThis, { window: win, document: win.document });
const { cardActed, cardFocused, cardInputHeld, cardReached, forgetActed, watchCardActs } = await import("../src/sidebar/card/card-acted.ts");

const key = (key, init = {}) => new win.KeyboardEvent("keydown", { key, bubbles: true, ...init });
const down = () => new win.MouseEvent("pointerdown", { bubbles: true });
/** Run `f` with the watch on and nothing remembered from the row before. */
const watched = (f) => () => { forgetActed(); cardInputHeld.value = false; const off = watchCardActs(); try { f(win.document.body); } finally { off(); } };

// --- what is an act ---

for (const [what, make, want] of [
    ["a pointer pressed", down, true], ["Tab", () => key("Tab"), true], ["Shift+Tab", () => key("Tab", { shiftKey: true }), true],
    ["Enter", () => key("Enter"), false], ["a letter", () => key("a"), false], ["Space", () => key(" "), false], ["Escape", () => key("Escape"), false],
    ["Ctrl+Tab", () => key("Tab", { ctrlKey: true }), false], ["Alt+Tab", () => key("Tab", { altKey: true }), false], ["Cmd+Tab", () => key("Tab", { metaKey: true }), false],
]) test(`${what} is ${want ? "" : "not "}acting in the card`, watched((el) => { fire(el, make()); assert.equal(cardActed.value, want); }));

test("an event a script made is no act", watched((el) => { el.dispatchEvent(down()); el.dispatchEvent(key("Tab")); assert.equal(cardActed.value, false); }));

test("the shortcut's word is an act", watched(() => { cardReached(); assert.equal(cardActed.value, true); }));

// --- what forgets it ---

test("the loss of the focus forgets it, and its return does not bring it back", watched((el) => {
    fire(el, down());
    win.dispatchEvent(new win.Event("focus"));
    assert.deepEqual([cardActed.value, cardFocused.value], [true, true], "the focus that follows a press leaves the press counted");
    win.dispatchEvent(new win.Event("blur"));
    assert.deepEqual([cardActed.value, cardFocused.value], [false, false]);
    win.dispatchEvent(new win.Event("focus"));
    assert.deepEqual([cardActed.value, cardFocused.value], [false, true]);
}));

test("while the worker types or clicks in the tab nothing is an act", watched((el) => {
    cardInputHeld.value = true;
    fire(el, down()); fire(el, key("Tab")); cardReached();
    assert.equal(cardActed.value, false);
}));
