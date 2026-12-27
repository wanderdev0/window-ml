// blocked-line-ui.test.mjs — the line a paused cell's code marks (src/sidebar/code-block.tsx `lineMarksOf`): the one the
// cell is stopped on where its sandbox says, each waiting call's where it does not; and the block's own scroller following
// it, never the transcript's, and not while the person scrolls. The numbered boxes stay on the calls either way.
// The position's way from the sandbox to the ask: tests/blocked-line.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import "./stub-css.mjs";

const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "HTMLElement", "Element", "ShadowRoot", "Node", "Event", "MouseEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) globalThis[k] ??= dom.window[k];
const { h, render } = createRequire(import.meta.url)("preact");
const { CodeBlock, lineMarksOf, MARK_SCROLL_WAIT_MS, PAUSED_AT_LABEL } = await import("../src/sidebar/code-block.tsx");
const { pausedSites } = await import("../src/sidebar/transcript/ask-card.tsx");
const { taskPauseSites } = await import("../src/sidebar/transcript/task-ask-deck.tsx");

const CODE = ["import asyncio", "a = ml.sh.run(1)", "b = ml.sh.run(2)", "both = await asyncio.gather(", "    a, b)", "print(both)"].join("\n");
const A = { line: 2, col: 4, endLine: 2, endCol: 16 }, B = { line: 3, col: 4, endLine: 3, endCol: 16 }, GATHER = { line: 4, col: 7, endLine: 5, endCol: 9 };

// --- which line is marked ---

/** Draw the block and read its marks: the rows tinted, the rows with an arrow, and what each boxed call says. */
function drawn(pause, more = {}) {
    const root = document.createElement("div");
    document.body.append(root);
    render(h(CodeBlock, { text: CODE, lang: "python", pause, ...more }), root);
    const rows = [...root.querySelectorAll(".cline")];
    const out = { tint: rows.flatMap((r, i) => (r.classList.contains("cline-paused") ? [i + 1] : [])), arrows: rows.flatMap((r, i) => (r.querySelector(".cline-pause-arrow") ? [i + 1] : [])),
        boxes: [...root.querySelectorAll(".site-box-first")].length, badges: [...root.querySelectorAll(".pause-badge")].map((b) => b.textContent), says: root.querySelector(".cline-pause-arrow")?.getAttribute("aria-label") };
    render(null, root); root.remove();
    return out;
}
const two = (at) => [{ ...A, ask: "a", n: 1, of: 2, ...at }, { ...B, ask: "b", n: 2, of: 2, ...at }];

test("two calls waiting under one gather: the arrow and the tint are on the gather, the numbered boxes on the calls", () => {
    assert.deepEqual(drawn(two({ at: GATHER })), { tint: [4, 5], arrows: [4], boxes: 2, badges: ["1", "2"], says: PAUSED_AT_LABEL });
});

test("a running cell has boxes and no arrow; a sandbox that does not say draws each call's line, as before the field", () => {
    assert.deepEqual(drawn(two({ at: null })), { tint: [], arrows: [], boxes: 2, badges: ["1", "2"], says: undefined });
    assert.deepEqual(drawn(two({})), { tint: [2, 3], arrows: [2, 3], boxes: 2, badges: ["1", "2"], says: PAUSED_AT_LABEL });
});

test("a call that waits in place beside one that does not: one arrow, on the call in place", () => {
    const out = drawn([{ ...A, ask: "a", n: 1, of: 2, at: null }, { ...B, ask: "b", n: 2, of: 2, at: B }]);
    assert.deepEqual([out.tint, out.arrows, out.boxes], [[3], [3], 2]);
});

test("one line is marked however many places are told, and a place past the code marks nothing", () => {
    assert.equal(lineMarksOf([{ ...A, at: A }, { ...B, at: B }]).length, 1);
    assert.deepEqual(lineMarksOf([{ ...A, at: { line: 4, col: 0, endLine: 5, endCol: 0 } }]), [{ kind: "stopped", line: 4, endLine: 4 }]);
    assert.deepEqual(drawn([{ ...A, at: { ...A, line: 40, endLine: 40 } }]).arrows, []);
});

test("a slice of the code marks the place by the whole code's numbers, and nothing when the place is outside it", () => {
    const cut = (first, last) => ({ slice: { first, cuts: CODE.split("\n").slice(first - 1, last).map((l) => ({ s: 0, e: l.length })) } });
    assert.deepEqual(drawn([{ ...B, at: GATHER }], cut(3, 5)).arrows, [2], "the slice's second row is line 4");
    assert.deepEqual(drawn([{ ...A, at: GATHER }], cut(1, 3)).arrows, []);
});

// --- what the two surfaces read of an ask ---

test("the step's sites and a task's carry a checked place: four numbers, null for a bad one, absent where the ask has none", () => {
    const now = Date.now(), ask = (id, more) => ({ id, kind: "sh", facts: {}, state: "pending", raisedAt: now, site: A, ...more });
    const id = (n) => `a${String(n).padStart(24, "0")}`;
    const at = { ...GATHER, n: 9, html: "<b>" };
    const step = pausedSites({ step: 1, seq: 1, asks: [ask(id(1), { at }), ask(id(2), { at: "4:7" }), ask(id(3), {})] }, "h", true);
    assert.deepEqual(step.map((s) => s.at), [GATHER, null, undefined]);
    assert.ok(!("at" in step[2]));
    const task = (n, more) => ask(id(n), { task: { id: `t${n}`, seq: 1, step: 1, localStep: 1, detachedAt: now }, expiresAt: now + 60_000, ...more });
    const { sites } = taskPauseSites([task(4, { at }), task(5, { at: [4, 7] }), task(6, {})], { step: 1, seq: 1 }, "h", true, now, {});
    assert.deepEqual(sites.map((s) => s.at), [GATHER, null, undefined]);
});

// --- the block's own scroller follows the marked line ---

/** A block of 40 lines, 10 px each, in a 100 px box of its own (or one that is not limited), inside a transcript that must not move. */
function scroller(t, { limited = true } = {}) {
    const long = Array.from({ length: 40 }, (_, i) => `x${i} = ${i}`).join("\n");
    const transcript = document.createElement("div"), root = document.createElement("div");
    transcript.append(root); document.body.append(transcript);
    let now = 10_000;
    t.mock.method(Date, "now", () => now);
    const proto = dom.window.HTMLElement.prototype, rect = proto.getBoundingClientRect;
    const isPre = (el) => el.tagName === "PRE";
    const height = Object.getOwnPropertyDescriptor(dom.window.Element.prototype, "clientHeight"), full = Object.getOwnPropertyDescriptor(dom.window.Element.prototype, "scrollHeight");
    Object.defineProperty(dom.window.Element.prototype, "clientHeight", { configurable: true, get() { return isPre(this) && limited ? 100 : 400; } });
    Object.defineProperty(dom.window.Element.prototype, "scrollHeight", { configurable: true, get() { return 400; } });
    proto.getBoundingClientRect = function () {
        const top = isPre(this) ? 0 : ([...(this.parentElement?.children ?? [])].indexOf(this)) * 10 - (this.closest("pre")?.scrollTop ?? 0);
        const tall = isPre(this) ? (limited ? 100 : 400) : 10;
        return { top, bottom: top + tall, height: tall, left: 0, right: 100, width: 100 };
    };
    const at = async (line, slice) => { render(h(CodeBlock, { text: long, lang: "python", slice, pause: { line: 1, col: 0, endLine: 1, endCol: 2, at: line && { line, col: 0, endLine: line, endCol: 2 } } }), root); await new Promise((r) => setTimeout(r, 50)); };
    t.after(() => { render(null, root); transcript.remove(); proto.getBoundingClientRect = rect; Object.defineProperty(dom.window.Element.prototype, "clientHeight", height); Object.defineProperty(dom.window.Element.prototype, "scrollHeight", full); });
    return { at, pre: () => root.querySelector("pre"), transcript, pass: (ms) => { now += ms; } };
}

test("a marked line out of the box's view is brought to its middle, one in view moves nothing, and the transcript stays", async (t) => {
    const s = scroller(t);
    await s.at(30);
    assert.equal(s.pre().scrollTop, 290 - 45);
    await s.at(31);
    assert.equal(s.pre().scrollTop, 245, "in view already");
    await s.at(2);
    assert.equal(s.pre().scrollTop, 10 - 45);   // jsdom keeps a negative scrollTop, a browser stops at 0
    assert.equal(s.transcript.scrollTop, 0);
});

test("a block the person has just scrolled is left alone, and follows again once they have left it a while", async (t) => {
    const s = scroller(t);
    await s.at(1);
    s.pre().dispatchEvent(new dom.window.Event("wheel"));
    await s.at(30);
    assert.equal(s.pre().scrollTop, 0);
    s.pass(MARK_SCROLL_WAIT_MS);
    await s.at(32);
    assert.equal(s.pre().scrollTop, 310 - 45);
});

test("a slice from line 1 without the marked line, then the whole text: the line is brought into view when it is first drawn", async (t) => {
    const s = scroller(t);
    await s.at(30, { first: 1, cuts: Array.from({ length: 3 }, () => ({ s: 0, e: 7 })) });
    assert.equal(s.pre().scrollTop, 0);
    await s.at(30);
    assert.equal(s.pre().scrollTop, 290 - 45);
});

test("a block with no scroller of its own scrolls nothing", async (t) => {
    const s = scroller(t, { limited: false });
    await s.at(30);
    assert.deepEqual([s.pre().scrollTop, s.transcript.scrollTop], [0, 0]);
});
