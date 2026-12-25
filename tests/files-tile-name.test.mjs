// files-tile-name.test.mjs — a grid tile's name (src/chat/files-tile-name.tsx): which part of a long name its second line keeps, and the steps from two wrapped lines to a cut name, by given measurements.
import { test, before, after, afterEach } from "node:test";
import assert from "node:assert";
import { sameNode } from "./same-node.mjs";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);

let h, render, T, doc, root;
/** What the page's layout would answer, by element: set by each test. */
let size = () => ({});
const observers = new Set();

before(async () => {
    const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { pretendToBeVisual: true });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Node = dom.window.Node;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    globalThis.ResizeObserver = class { constructor(fn) { this.fn = fn; } observe() { observers.add(this); } disconnect() { observers.delete(this); } };
    for (const k of ["clientWidth", "clientHeight", "scrollWidth", "scrollHeight"])
        Object.defineProperty(dom.window.Element.prototype, k, { configurable: true, get() { return size(this)[k] ?? 0; } });
    doc = dom.window.document;
    root = doc.getElementById("root");
    ({ h, render } = require_("preact"));
    T = await import("../src/chat/files-tile-name.tsx");
});
afterEach(() => { render(null, root); size = () => ({}); });
after(() => { doc.defaultView.close(); delete globalThis.ResizeObserver; });

const settle = () => new Promise((r) => setTimeout(r, 30));
/** A tile `chars` characters wide in a font of one width: words wrap badly (`slack` characters lost), anywhere loses none. */
const tile = (chars, slack = 0) => (el) => {
    const lines = (n) => Math.ceil(n / chars);
    if (el.classList.contains("fp-name-end")) return { clientWidth: chars, scrollWidth: Math.max(chars, el.textContent.length) };
    if (!el.classList.contains("fp-name")) return {};
    const need = lines(el.textContent.length + (el.dataset.fit === "words" ? slack : 0));
    return { clientWidth: chars, clientHeight: Math.min(2, need), scrollHeight: el.dataset.fit === "cut" ? 2 : need };
};
const draw = async (text, layout) => { size = layout; render(h(T.TileName, { key: text, text, tip: text }), root); await settle(); return root.querySelector(".fp-name"); };

// --- the ending: which characters the second line keeps ---

test("the ending is the last characters as drawn, and never half of a character or of a marker", () => {
    const end = (text, keep) => { render(h(T.NameEnd, { text, keep }), root); return root.textContent; };
    assert.equal(end("report-final.xlsx", 5), ".xlsx");
    assert.equal(end("ab", 9), "ab", "a name shorter than the ending is whole");
    assert.equal(end("a👩‍👩‍👧‍👦.png", 5), "👩‍👩‍👧‍👦.png");
    assert.equal(end("ae\u0301x", 2), "e\u0301x", "a combining accent stays on its letter");
    assert.equal(end("txt\u202e.exe", 4), ".exe");
    assert.equal(end("txt\u202e.exe", 5), "⟨U+202E⟩.exe");
    assert.deepEqual([...root.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+202E⟩"], "the marker is still an element of its own");
});

// --- the steps: words, then anywhere, then cut ---

test("a name that fits two lines is drawn whole, broken between words", async () => {
    const n = await draw("Quarterly report.pdf", tile(12));
    assert.equal(n.dataset.fit, "words");
    assert.equal(n.textContent, "Quarterly report.pdf");
});

test("a name that fits two lines only when broken anywhere is drawn whole", async () => {
    const n = await draw("Quarterly report draft", tile(12, 6));
    assert.equal(n.dataset.fit, "anywhere");
    assert.equal(n.textContent, "Quarterly report draft");
});

test("a name too long for two lines keeps its whole text on the first and its ending, as much as fits, on the second", async () => {
    const name = "quarterly_revenue_by_region_and_product_2026_final_v3.xlsx";
    const n = await draw(name, tile(12));
    assert.equal(n.dataset.fit, "cut");
    assert.equal(n.querySelector(".fp-name-start").textContent, name);
    assert.equal(n.querySelector(".fp-name-end").textContent, name.slice(-12));
    assert.equal(n.querySelector(".fp-name-end").getAttribute("aria-hidden"), "true", "a screen reader reads the name once");
});

test("the first line of a cut name takes its direction from the name, so a right-to-left one shows its start", async () => {
    const n = await draw("דוח רבעוני על ההכנסות לפי אזור ומוצר.pdf", tile(12));
    const start = n.querySelector(".fp-name-start");
    assert.equal(start.getAttribute("dir"), "auto");
    sameNode(start.querySelector("bdi, [dir]"), null, "dir=auto does not read the text of a <bdi>");
});

test("a tile that becomes wider draws the whole name again, and one that keeps its width measures nothing", async () => {
    const n = await draw("quarterly_revenue_by_region.xlsx", tile(12));
    assert.equal(n.dataset.fit, "cut");
    for (const o of observers) o.fn();
    await settle();
    assert.equal(n.dataset.fit, "cut");
    size = tile(20);
    for (const o of observers) o.fn();
    await settle();
    assert.equal(n.dataset.fit, "words");
    assert.equal(n.textContent, "quarterly_revenue_by_region.xlsx");
});
