// files-selection.test.mjs — the files panel's selection rules (src/chat/files-selection.ts): keys for rows, click,
// Cmd-click, Shift-click, the arrows, and what a refresh that drops names leaves selected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_SELECTION, arrowTarget, moveSelection, pruneSelection, rangeTo, rowKeys, selectOne, toggleKey } from "../src/chat/files-selection.ts";

const ORDER = ["a", "b", "c", "d", "e"];
const keys = (s) => [...s.keys].sort();

// --- the key of a row ---

test("a row's key is its path; two entries with one name get different keys", () => {
    assert.deepEqual(rowKeys("", [{ name: "x", size: 1 }]), ["x"]);
    assert.deepEqual(rowKeys("agent", [{ name: "x", size: 1 }, { name: "y", size: 1 }]), ["agent/x", "agent/y"]);
    const twins = rowKeys("agent", [{ name: "d.csv", size: 10, mtimeMs: 5 }, { name: "d.csv", size: 20, mtimeMs: 6 }]);
    assert.equal(new Set(twins).size, 2);
    const same = rowKeys("agent", [{ name: "old", size: 0 }, { name: "old", size: 0 }]);
    assert.equal(new Set(same).size, 2, "even when nothing tells them apart");
});

test("when one of two same-named entries vanishes, the other does not inherit its selection", () => {
    const before = rowKeys("agent", [{ name: "d.csv", size: 10 }, { name: "d.csv", size: 20 }]);
    const after = rowKeys("agent", [{ name: "d.csv", size: 20 }]);
    assert.deepEqual(keys(pruneSelection(selectOne(before[0]), after)), []);
});

// --- clicks ---

test("a click selects one row and drops the rest", () => {
    assert.deepEqual(keys(selectOne("b")), ["b"]);
    assert.equal(selectOne("b").anchor, "b");
});

test("Cmd-click adds and removes one row, and moves the anchor to it", () => {
    let s = toggleKey(selectOne("a"), "c");
    assert.deepEqual(keys(s), ["a", "c"]);
    assert.equal(s.anchor, "c");
    s = toggleKey(s, "a");
    assert.deepEqual(keys(s), ["c"]);
    assert.equal(s.anchor, "a");
});

test("Shift-click selects from the anchor to the row, either way, and keeps the anchor", () => {
    let s = rangeTo(selectOne("b"), ORDER, "d");
    assert.deepEqual(keys(s), ["b", "c", "d"]);
    assert.equal(s.anchor, "b");
    s = rangeTo(s, ORDER, "a");
    assert.deepEqual(keys(s), ["a", "b"], "the range is replaced, not grown");
});

test("Shift-click with no anchor on screen selects the row alone", () => {
    assert.deepEqual(keys(rangeTo(NO_SELECTION, ORDER, "c")), ["c"]);
    assert.deepEqual(keys(rangeTo(selectOne("gone"), ORDER, "c")), ["c"]);
});

// --- the arrows ---

test("an arrow moves the selection; Shift extends it from the anchor and shrinks it back", () => {
    let s = moveSelection(selectOne("b"), ORDER, "b", "c", false);
    assert.deepEqual(keys(s), ["c"]);
    s = moveSelection(s, ORDER, "c", "d", true);
    s = moveSelection(s, ORDER, "d", "e", true);
    assert.deepEqual(keys(s), ["c", "d", "e"]);
    s = moveSelection(s, ORDER, "e", "d", true);
    assert.deepEqual(keys(s), ["c", "d"]);
});

test("Shift+arrow with nothing selected starts the range at the row the arrow left", () => {
    assert.deepEqual(keys(moveSelection(NO_SELECTION, ORDER, "b", "c", true)), ["b", "c"]);
});

test("in one column Up and Down step and stop at the ends; Left and Right do nothing", () => {
    const column = [0, 1, 2].map((i) => ({ top: i * 20, left: 0 }));
    assert.equal(arrowTarget(column, 0, "ArrowDown", false), 1);
    assert.equal(arrowTarget(column, 0, "ArrowUp", false), 0);
    assert.equal(arrowTarget(column, 2, "ArrowDown", false), 2);
    assert.equal(arrowTarget(column, 1, "ArrowLeft", false), 1);
    assert.equal(arrowTarget(column, 1, "ArrowRight", false), 1);
    assert.equal(arrowTarget(column, -1, "ArrowDown", false), 0, "from no row, the first");
    assert.equal(arrowTarget([], -1, "ArrowDown", false), -1);
});

test("in a grid Left and Right step, Up and Down go to the nearest tile of the next line", () => {
    // three on the first line, two on the second
    const grid = [{ top: 0, left: 0 }, { top: 0, left: 100 }, { top: 0, left: 200 }, { top: 90, left: 0 }, { top: 90, left: 100 }];
    assert.equal(arrowTarget(grid, 1, "ArrowRight", true), 2);
    assert.equal(arrowTarget(grid, 3, "ArrowLeft", true), 2);
    assert.equal(arrowTarget(grid, 1, "ArrowDown", true), 4);
    assert.equal(arrowTarget(grid, 2, "ArrowDown", true), 4, "under the last of a short line");
    assert.equal(arrowTarget(grid, 4, "ArrowUp", true), 1);
    assert.equal(arrowTarget(grid, 4, "ArrowDown", true), 4);
});

// --- a refresh ---

test("rows that vanished leave the selection; an untouched selection is the same object", () => {
    const s = rangeTo(selectOne("b"), ORDER, "d");
    assert.equal(pruneSelection(s, ORDER), s);
    const p = pruneSelection(s, ["a", "c", "d"]);
    assert.deepEqual(keys(p), ["c", "d"]);
    assert.equal(p.anchor, null, "the anchor vanished");
});
