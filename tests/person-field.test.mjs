// person-field.test.mjs — whether the page's focus is in a field the person is using (src/sidebar/person-field.ts). The
// real events, and what the card does with the answer, are in tests/e2e/card-focus.spec.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const { personField } = await import("../src/sidebar/person-field.ts");

/** A page of `html` with the watch on it; `at(sel)` focuses an element and `field` is told of events by hand. */
function page(html) {
    const doc = new JSDOM(`<body>${html}</body>`).window.document;
    const s = { doc, held: false, at: (sel) => { doc.querySelector(sel).focus(); } };
    s.field = personField(() => doc.activeElement, () => s.held);
    return s;
}

// --- a field the person used ---

for (const sign of ["keydown", "keyup", "compositionstart", "input", "paste", "pointerup"])
    test(`a field is theirs once a ${sign} of theirs came while it had the focus`, () => {
        const s = page("<input id=a>");
        s.at("#a");
        assert.equal(s.field.theirs(), false, "a field the page focused is not");
        s.field.saw(sign);
        assert.equal(s.field.theirs(), true);
    });

test("a press makes the field it focuses theirs before the button is up", () => {
    const s = page("<input id=a>");
    s.field.saw("pointerdown");
    s.at("#a");
    s.field.saw("focusin");
    assert.equal(s.field.theirs(), true);
});

test("a focus that moves with no press of theirs is the page's", () => {
    const s = page("<input id=a><input id=b>");
    s.field.saw("pointerdown"); s.field.saw("pointercancel");
    s.at("#a"); s.field.saw("focusin");
    assert.equal(s.field.theirs(), false);
    s.field.saw("keydown");
    s.at("#b"); s.field.saw("focusin");
    assert.equal(s.field.theirs(), false, "using one field says nothing of the next");
    s.at("#a");
    assert.equal(s.field.theirs(), true, "and the one they used is still theirs when the focus is back");
});

test("what the worker sends while it types or clicks makes nothing theirs", () => {
    const s = page("<input id=a>");
    s.at("#a");
    s.held = true;
    for (const t of ["pointerdown", "focusin", "pointerup", "keydown", "input", "keyup"]) s.field.saw(t);
    s.held = false;
    s.field.saw("focusin");
    assert.equal(s.field.theirs(), false);
});

// --- what counts as a field ---

/** What has the focus, and whether it is theirs [with no event of theirs, after a key of theirs]. */
const KINDS = {
    "a text input": ["<input id=a>", [false, true]],
    "a textarea": ["<textarea id=a></textarea>", [false, true]],
    "a list": ["<select id=a><option>1</select>", [false, true]],
    "an editable element": ["<div id=a contenteditable tabindex=0></div>", [false, true]],
    "a canvas": ["<canvas id=a tabindex=0></canvas>", [false, true]],
    "a custom element": ["<x-editor id=a tabindex=0></x-editor>", [false, true]],
    "an input of a kind not known here": ["<input id=a type=later>", [false, true]],
    "a frame": ["<iframe id=a tabindex=0></iframe>", [true, true]],
    "a button": ["<button id=a></button>", [false, false]],
    "a link": ["<a id=a href=x>x</a>", [false, false]],
    "a checkbox": ["<input id=a type=checkbox>", [false, false]],
};
for (const [what, [html, want]] of Object.entries(KINDS))
    test(`${what}: ${want[0] ? "always theirs" : want[1] ? "theirs once they used it" : "never a field"}`, () => {
        const s = page(html);
        s.at("#a");
        assert.equal(s.doc.activeElement.id, "a", "it has the focus");
        const before = s.field.theirs();
        s.field.saw("keydown");
        assert.deepEqual([before, s.field.theirs()], want);
    });

test("with nothing focused there is no field, whatever was pressed", () => {
    const s = page("<input id=a>");
    s.field.saw("keydown");
    assert.equal(s.field.theirs(), false);
});

test("a page that is one editor is theirs once they used it", () => {
    const s = page("");
    Object.defineProperty(s.doc, "designMode", { value: "on" });
    assert.equal(s.field.theirs(), false);
    s.field.saw("keydown");
    assert.equal(s.field.theirs(), true);
});
