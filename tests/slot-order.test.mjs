// The composer slot's fixed order (src/chat/slot-order.ts), shared by the chat page and the phone app: order 1 on the
// composer, a higher order above it, items of one kind oldest on top, and an item that appears moving nothing nearer
// the box.
import test from "node:test";
import assert from "node:assert/strict";
import { SLOT_ORDER, slotTopDown } from "../src/chat/slot-order.ts";

const keys = (items) => slotTopDown(items).map((it) => it.key);

// --- the fixed places ---

test("the page chip is order 1 and held sends order 2: the chip sits on the composer", () => {
    assert.equal(SLOT_ORDER.page, 1);
    assert.equal(SLOT_ORDER.held, 2);
    assert.deepEqual(keys([{ key: "page", order: SLOT_ORDER.page }, { key: "h1", order: SLOT_ORDER.held, at: 5 }]), ["h1", "page"]);
});

test("the order comes from the item's number, never from where it was in the list", () => {
    const page = { key: "page", order: 1 }, h = { key: "h", order: 2, at: 1 };
    assert.deepEqual(keys([page, h]), keys([h, page]));
});

// --- several of one kind ---

test("held sends stack oldest on top, the newest nearest the chip", () => {
    assert.deepEqual(keys([{ key: "page", order: 1 }, { key: "new", order: 2, at: 30 }, { key: "old", order: 2, at: 10 }, { key: "mid", order: 2, at: 20 }]), ["old", "mid", "new", "page"]);
});

test("an item with no time sorts as the oldest of its kind; equal items fall back to key, so every render agrees", () => {
    assert.deepEqual(keys([{ key: "b", order: 2, at: 1 }, { key: "a", order: 2 }]), ["a", "b"]);
    assert.deepEqual(keys([{ key: "y", order: 2 }, { key: "x", order: 2 }]), ["x", "y"]);
    assert.deepEqual(keys([{ key: "y", order: 2, at: 4 }, { key: "x", order: 2, at: 4 }]), ["x", "y"]);
    // A missing time is older than even time 0: as 0 it would tie and the key would put "a" first.
    assert.deepEqual(keys([{ key: "a", order: 2, at: 0 }, { key: "z", order: 2 }]), ["z", "a"]);
});

// --- growing ---

test("an item that appears grows the slot upward: the chip stays the last row, on the composer", () => {
    const before = keys([{ key: "page", order: 1 }]);
    const after = keys([{ key: "page", order: 1 }, { key: "h", order: 2, at: 1 }]);
    assert.equal(before.at(-1), "page");
    assert.equal(after.at(-1), "page");
});

test("an empty slot is empty, and a key seen twice is drawn once (its first item)", () => {
    assert.deepEqual(slotTopDown([]), []);
    const out = slotTopDown([{ key: "page", order: 1, n: 1 }, { key: "page", order: 1, n: 2 }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].n, 1);
});

test("the input list is not reordered in place", () => {
    const items = [{ key: "page", order: 1 }, { key: "h", order: 2 }];
    slotTopDown(items);
    assert.deepEqual(items.map((i) => i.key), ["page", "h"]);
});
