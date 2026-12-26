// files-tile-name.test.mjs — a grid tile's name (src/chat/files-tile-name.tsx): the steps from two wrapped lines to a cut name, what a cut leaves on each line, and that no marker is halved or taken away, by given measurements.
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

const settle = () => new Promise((r) => setTimeout(r, 40));
/** A tile `chars` characters wide in a font of one width: words wrap badly (`slack` characters lost), anywhere loses none, and `mark` is what a marker overflows by. */
const tile = (chars, slack = 0, mark = 0) => (el) => {
    if (el.classList.contains("fp-name-end")) return { clientWidth: chars, scrollWidth: Math.max(chars, el.textContent.length) };
    if (!el.classList.contains("fp-name")) return {};
    if (el.dataset.fit === "cut") return { clientWidth: chars, scrollWidth: chars, clientHeight: 2, scrollHeight: 2 };
    const need = Math.ceil((el.textContent.length + (el.dataset.fit === "words" ? slack : 0)) / chars);
    return { clientWidth: chars, scrollWidth: chars + mark, clientHeight: Math.min(2, need), scrollHeight: need };
};
/** The two drawn lines of a cut name, and the name a screen reader reads. */
const lines = (n) => ({ start: n.querySelector(".fp-name-start"), end: n.querySelector(".fp-name-end"), whole: n.querySelector(".fp-name-whole") });
const draw = async (text, layout) => { size = layout; render(null, root); render(h(T.TileName, { key: text, text, tip: text }), root); await settle(); return root.querySelector(".fp-name"); };

// --- the steps: words, then anywhere, then cut ---

test("a name that fits two lines is drawn whole, and may break after _ and -, before a dot and around a marker, with no character added", async () => {
    const n = await draw("north_sales-draft\u202ev2.csv", tile(20));
    assert.equal(n.dataset.fit, "words");
    assert.equal(n.textContent, "north_sales-draft⟨U+202E⟩v2.csv");
    assert.equal(n.querySelector("bdi").innerHTML, 'north_<wbr>sales-<wbr>draft<wbr><span class="ctl-mark">⟨U+202E⟩</span><wbr>v2<wbr>.csv');
});

test("a name that fits two lines only when broken anywhere is drawn whole", async () => {
    const n = await draw("Quarterly report draft", tile(12, 6));
    assert.equal(n.dataset.fit, "anywhere");
    assert.equal(n.textContent, "Quarterly report draft");
});

test("a name too long for two lines keeps its start on the first and its ending, as much as fits, on the second", async () => {
    const name = "quarterly_revenue_by_region_and_product_2026_final_v3.xlsx";
    const n = await draw(name, tile(12));
    const { start, end, whole } = lines(n);
    assert.equal(n.dataset.fit, "cut");
    assert.equal(end.textContent, name.slice(-12));
    assert.equal(start.textContent, name.slice(0, -12), "the lines share no character");
    assert.equal(whole.textContent, name);
    for (const line of [start, end]) assert.ok(line.closest("[aria-hidden=true]"), "a screen reader reads the whole name once");
});

test("a marker wider than the tile, which makes no third line, cuts the name too", async () => {
    const n = await draw("a\u202eb", tile(9, 0, 3));
    assert.equal(n.dataset.fit, "cut");
});

// --- the cut: no half character, no half marker, no marker taken away ---

test("the ending never starts inside a character or a marker", async () => {
    const end = async (name, chars) => lines(await draw(name, tile(chars))).end;
    const FAMILY = "👩‍👩‍👧‍👦";
    assert.equal((await end(`${"a".repeat(40)}${FAMILY}.png`, FAMILY.length + 3)).textContent, ".png", "a picture that does not fit is left out whole");
    assert.equal((await end(`${"a".repeat(40)}e\u0301x`, 2)).textContent, "x", "an accent is not parted from its letter");
    assert.equal((await end(`${"a".repeat(40)}\u202e.exe`, 10)).textContent, ".exe", "nor is a marker halved");
    const marked = await end(`${"a".repeat(40)}\u202e.exe`, 13);
    assert.equal(marked.textContent, "a⟨U+202E⟩.exe".slice(-13));
    assert.deepEqual([...marked.querySelectorAll(".ctl-mark")].map((m) => m.textContent), ["⟨U+202E⟩"], "and it is an element of its own");
});

test("a marker in the middle of a cut name stays on the first line, whole, with what follows it left out", async () => {
    const n = await draw(`quarterly_\u202e${"revenue_".repeat(6)}.xlsx`, tile(12));
    const { start, end } = lines(n);
    assert.equal(start.textContent, "quarterly_⟨U+202E⟩…");
    assert.deepEqual([...start.children].map((c) => c.className), ["fp-name-cut", "ctl-mark", "fp-name-gap"], "the text before it is the part that gives way");
    assert.equal(end.textContent, "evenue_.xlsx");
});

test("a marker right before the ending is followed by no ellipsis", async () => {
    const n = await draw("invoice_of_the_year\u202etxt.exe", tile(9));
    assert.equal(lines(n).start.textContent, "invoice_of_the_year⟨U+202E⟩");
    assert.equal(lines(n).end.textContent, "txt.exe");
});

test("the ending is the end of the stored name, so a name that would read as another type shows its true extension last", async () => {
    // Drawn as written, the override turns this one into `..._summaryexe.docx`.
    const n = await draw("quarterly_results_and_summary\u202excod.exe", tile(9));
    const { start, end } = lines(n);
    assert.equal(end.textContent, "xcod.exe");
    assert.equal(start.textContent, "quarterly_results_and_summary⟨U+202E⟩", "and the character that would turn it is shown");
    assert.ok(!n.textContent.includes("\u202e"), "never drawn as itself");
});

test("the first line of a cut name takes its direction from the name, so a right-to-left one shows its start", async () => {
    const n = await draw("דוח רבעוני על ההכנסות לפי אזור ומוצר.pdf", tile(12));
    const { start } = lines(n);
    assert.equal(start.getAttribute("dir"), "auto");
    sameNode(start.querySelector("bdi, [dir]"), null, "dir=auto does not read the text of a <bdi>");
});

test("a tile that becomes wider draws the whole name again, and one that keeps its width measures nothing", async () => {
    const n = await draw("quarterly_revenue_by_region.xlsx", tile(12));
    assert.equal(n.dataset.fit, "cut");
    // The same width, in a layout the whole name would fit: only a tile that was not measured again stays cut.
    size = (el) => ({ ...tile(20)(el), clientWidth: 12, scrollWidth: 12 });
    for (const o of observers) o.fn();
    await settle();
    assert.equal(n.dataset.fit, "cut");
    size = tile(20);
    for (const o of observers) o.fn();
    await settle();
    assert.equal(n.dataset.fit, "words");
    assert.equal(n.textContent, "quarterly_revenue_by_region.xlsx");
});
