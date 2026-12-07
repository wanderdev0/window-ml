import { test } from "node:test";
import assert from "node:assert";
// verbatim: render-panel.tsx:1189-1196 (scrollerY) and transcript-window.tsx:79-85 (scrollerOf)
const DOC = { id: "doc" };
globalThis.document = { scrollingElement: DOC };
function scrollerY(from) {
    for (let el = from.parentElement; el; el = el.parentElement) {
        if (el.scrollHeight <= el.clientHeight + 1) continue;
        const ov = typeof getComputedStyle === "function" ? getComputedStyle(el).overflowY : "auto";
        if (ov === "auto" || ov === "scroll") return el;
    }
    return document.scrollingElement ?? null;
}
function scrollerOf(el) {
    for (let p = el?.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p;
    }
    return null;
}
const stubStyle = (p) => ({ overflowY: p.ov });
globalThis.getComputedStyle = stubStyle;
// Plain objects stand in for elements: jsdom would add nothing, since layout (scrollHeight/clientHeight) is stubbed either way.
const chain = (...ps) => { let parent = null; const out = []; for (const p of ps.reverse()) { const e = { ...p, parentElement: parent }; parent = e; out.unshift(e); } return out[0]; };
// ancestors run nearest-first: leaf(inner, outer).
const leaf = (...ancestors) => ({ parentElement: chain(...ancestors) });
const box = (ov, scrollHeight, clientHeight, id) => ({ ov, scrollHeight, clientHeight, id });

// --- where the two finders agree ---
test("a scrolling ancestor is found by both", () => {
    const l = leaf(box("auto", 900, 500, "S"));
    assert.equal(scrollerY(l).id, "S");
    assert.equal(scrollerOf(l).id, "S");
});
test("overflow: scroll counts for both", () => {
    const l = leaf(box("scroll", 900, 500, "S"));
    assert.equal(scrollerY(l).id, "S");
    assert.equal(scrollerOf(l).id, "S");
});
test("2px of overflow is a scroller for both", () => {
    const l = leaf(box("auto", 502, 500, "S"));
    assert.equal(scrollerY(l).id, "S");
    assert.equal(scrollerOf(l).id, "S");
});
test("nested: an inner box that fits is skipped, the outer scroller wins in both", () => {
    const l = leaf(box("auto", 400, 400, "IN"), box("auto", 900, 500, "OUT"));
    assert.equal(scrollerY(l).id, "OUT");
    assert.equal(scrollerOf(l).id, "OUT");
});

// --- the fallback: document for the find reveal, null for the observer root and holdPosition ---
test("no scrolling ancestor: scrollerY falls back to document.scrollingElement, scrollerOf returns null", () => {
    const l = leaf(box("visible", 500, 500));
    assert.equal(scrollerY(l), DOC);
    assert.equal(scrollerOf(l), null);
});
test("no ancestor at all: same split", () => {
    const l = { parentElement: null };
    assert.equal(scrollerY(l), DOC);
    assert.equal(scrollerOf(l), null);
});
test("scrollerOf takes null (holdPosition's no-element case) and returns null; scrollerY has no such input", () => {
    assert.equal(scrollerOf(null), null);
    assert.throws(() => scrollerY(null), TypeError);
});
test("scrollerY's own fallback is null when the document has no scrollingElement", () => {
    const saved = document.scrollingElement;
    document.scrollingElement = undefined;
    try { assert.equal(scrollerY(leaf(box("visible", 500, 500))), null); } finally { document.scrollingElement = saved; }
});
test("overflow hidden or overlay with real overflow is no scroller for either: document vs null", () => {
    for (const ov of ["hidden", "overlay"]) {
        const l = leaf(box(ov, 900, 500));
        assert.equal(scrollerY(l), DOC, ov);
        assert.equal(scrollerOf(l), null, ov);
    }
});

// --- the 1px tolerance ---
test("1px of overflow: scrollerOf counts it, scrollerY skips it and falls back to the document", () => {
    const l = leaf(box("auto", 501, 500, "S"));
    assert.equal(scrollerOf(l).id, "S");
    assert.equal(scrollerY(l), DOC);
});
test("1px tolerance boundary is scrollHeight = clientHeight + 1 for scrollerY, clientHeight + 1 for scrollerOf's first hit", () => {
    assert.equal(scrollerY(leaf(box("auto", 500, 500, "S"))), DOC);
    assert.equal(scrollerOf(leaf(box("auto", 500, 500, "S"))), null);
    assert.equal(scrollerY(leaf(box("auto", 501, 500, "S"))), DOC);
    assert.equal(scrollerOf(leaf(box("auto", 501, 500, "S"))).id, "S");
    assert.equal(scrollerY(leaf(box("auto", 502, 500, "S"))).id, "S");
});
test("1px of overflow on the inner box: scrollerY passes it to the outer scroller, scrollerOf stops at the inner", () => {
    const l = leaf(box("auto", 501, 500, "IN"), box("auto", 900, 500, "OUT"));
    assert.equal(scrollerY(l).id, "OUT");
    assert.equal(scrollerOf(l).id, "IN");
});

// --- scrollerY only: no getComputedStyle means "assume auto" ---
test("scrollerY without getComputedStyle trusts the overflow measurement (overflow: hidden is then accepted); scrollerOf would throw", () => {
    const saved = globalThis.getComputedStyle;
    delete globalThis.getComputedStyle;
    try {
        const l = leaf(box("hidden", 900, 500, "H"));
        assert.equal(scrollerY(l).id, "H");
        assert.throws(() => scrollerOf(l), ReferenceError);
    } finally { globalThis.getComputedStyle = saved; }
});
