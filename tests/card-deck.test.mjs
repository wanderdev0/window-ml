// card-deck.test.mjs — CardDeck (src/sidebar/ui-kit.tsx): its head ("i of m" between previous and next) is drawn only with two or more cards.

import { test } from "node:test";
import assert from "node:assert/strict";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "MouseEvent", "getComputedStyle"]) globalThis[k] ??= dom.window[k];
const { h, render } = createRequire(import.meta.url)("preact");
const { CardDeck } = await import("../src/sidebar/ui-kit.tsx");

const draw = (props) => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    render(h(CardDeck, { index: 0, onMove() {}, label: "Cards", prevLabel: "Previous card", nextLabel: "Next card", cls: "x-deck", ...props }, "the card"), root);
    return root;
};

// --- the head only at two or more cards ---

test("one card: no head, no buttons, no count, no has-head; the card still draws", () => {
    const root = draw({ count: 1 });
    sameNode(root.querySelector(".card-deck-head"), null);
    sameNode(root.querySelector("button"), null);
    sameNode(root.querySelector(".card-deck-count"), null);
    assert.ok(!root.querySelector(".card-deck").classList.contains("has-head"));
    assert.match(root.textContent, /the card/);
});

test("two cards: the head has both buttons and '1 of 2', and the root carries has-head and the caller's class", () => {
    const root = draw({ count: 2 });
    const deck = root.querySelector(".card-deck");
    assert.ok(deck.classList.contains("has-head") && deck.classList.contains("x-deck"));
    assert.ok(root.querySelector(".card-deck-head.x-deck-head"));
    assert.equal(root.querySelectorAll(".card-deck-head button").length, 2);
    assert.equal(root.querySelector(".card-deck-count").textContent, "1 of 2");
});
