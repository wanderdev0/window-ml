// streaming-md.test.mjs — a streaming reply's words fade in (src/sidebar/transcript/streaming-md.tsx): which words are
// wrapped, how a burst is paced, and that a redraw continues each fade instead of restarting it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createRequire } from "node:module";
import { notSameNode, sameNode } from "./same-node.mjs";
import { markdown } from "../src/sidebar/format.ts";
import { closeStreaming } from "../src/sidebar/transcript/stream-close.ts";

const { document } = new JSDOM("<body></body>").window;
const { drawBlocks, fadeWords, FADE_STEP_MS, FADE_LAG_MS, setAsideTokens, noteLiveAnswer, continuesLiveAnswer, StreamingMd } = await import("../src/sidebar/transcript/streaming-md.tsx");

/** Draw `html`, mark it at `now`, and list each fading word with its delay. */
function mark(html, starts, now, live = true) {
    const root = document.createElement("div");
    root.innerHTML = html;
    fadeWords(root, starts, now, 380, live);
    return { root, fading: [...root.querySelectorAll(".w-in")].map((s) => [s.textContent.trim(), parseInt(s.style.animationDelay, 10)]) };
}

// --- which words fade, and when each starts ---

test("a burst is paced: each new word starts a step after the last, never more than the lag behind", () => {
    const starts = [];
    const { fading } = mark("<p>one two three four five six seven eight</p>", starts, 1000);
    assert.deepEqual(fading.slice(0, 3), [["one", 0], ["two", FADE_STEP_MS], ["three", 2 * FADE_STEP_MS]]);
    assert.ok(fading.every(([, d]) => d <= FADE_LAG_MS), "no word is held back past the lag");
});

test("a redraw continues each fade from where it is, and words past their fade are plain text", () => {
    const starts = [];
    mark("<p>alpha beta</p>", starts, 1000);
    const later = mark("<p>alpha <b>beta</b> gamma</p>", starts, 1200);
    assert.deepEqual(later.fading.map(([w]) => w), ["alpha", "beta", "gamma"]);
    assert.equal(later.fading[0][1], -200, "alpha is 200ms into its fade, not starting again");
    const done = mark("<p>alpha <b>beta</b> gamma</p>", starts, 5000);
    assert.deepEqual(done.fading, []);
    assert.equal(done.root.textContent, "alpha beta gamma", "the text itself is untouched");
});

// --- a box fades with its first word, not before it ---

test("a code span or block, a quote and a table arrive with their first word instead of standing empty ahead of it", () => {
    const starts = [];
    const { root } = mark("<p>use <code>npm test</code> now</p><pre><code>line one\nline two</code></pre><blockquote>quoted words</blockquote>", starts, 1000);
    const boxes = [...root.querySelectorAll(".b-in")].map((e) => e.tagName.toLowerCase());
    assert.deepEqual(boxes, ["code", "pre", "code", "blockquote"], "each element that draws a box of its own, the pre and its code both");
    const code = root.querySelector("p code");
    const words = [...code.querySelectorAll(".w-in")];
    assert.equal(code.style.animationDelay, words[0].style.animationDelay, "the box starts when ITS first word does");
    assert.equal(root.querySelector("p").classList.contains("b-in"), false, "a paragraph draws no box, so it is left alone");
});

test("a box whose first word has finished fading is not animated again by a redraw", () => {
    const starts = [];
    mark("<p><code>alpha beta</code></p>", starts, 1000);
    const later = mark("<p><code>alpha beta gamma delta</code></p>", starts, 1000 + 380 + 50);
    assert.equal(later.root.querySelector("code").classList.contains("b-in"), false, "alpha is already visible: the box was there");
    assert.ok(later.root.querySelectorAll(".w-in").length > 0, "the words that are new still fade");
});

test("a redraw continues a box's fade from where it is, like a word's", () => {
    const starts = [];
    mark("<p><code>alpha</code></p>", starts, 1000);
    const later = mark("<p><code>alpha beta</code></p>", starts, 1100);
    assert.equal(parseInt(later.root.querySelector("code").style.animationDelay, 10), -100, "100 ms into the fade, not restarted");
});

test("a settled reply redrawn (not live) draws its boxes at once", () => {
    const { root } = mark("<pre><code>settled text</code></pre>", [], 1000, false);
    assert.equal(root.querySelectorAll(".b-in").length, 0);
});

test("text that was already there when drawn (a settled reply redrawn) does not fade", () => {
    const { fading } = mark("<p>already here</p>", [], 1000, false);
    assert.deepEqual(fading, []);
});

test("whitespace is never wrapped, and words inside markup keep their markup", () => {
    const { root } = mark("<p>a <code>b c</code></p>", [], 1000);
    assert.equal(root.querySelector("code").textContent, "b c");
    assert.ok([...root.querySelectorAll(".w-in")].every((s) => /\S/.test(s.textContent)));
});

// --- an agent's answer while it streams ---

/** What the streaming renderer would draw for `md`, with `markdown()` stood in by a paragraph wrapper. */
const drawnWithTokens = (md) => { const { md: text, restore } = setAsideTokens(md); return restore(text.split(/\n\n+/).filter(Boolean).map((p) => `<p>${p}</p>`).join("")); };

test("a finished embed holds its place as its label, inline where a short value will settle, and a link draws as its label, until the answer settles", () => {
    assert.equal(drawnWithTokens("See ![the models](@tool:3f9a0c2) here"), '<p>See <span class="tok-streaming">the models</span> here</p>');
    assert.equal(drawnWithTokens("Per [the count](@tool:3f9a0c2), five."), '<p>Per <span class="tok-streaming-link">the count</span>, five.</p>');
});

test("a citation inside code is being mentioned, and a label is escaped", () => {
    assert.equal(drawnWithTokens("Write `![x](@tool:3f9a0c2)` to embed"), "<p>Write `![x](@tool:3f9a0c2)` to embed</p>");
    assert.match(drawnWithTokens("![<b>hi</b>](@tool:3f9a0c2)"), /&lt;b&gt;hi&lt;\/b&gt;/);
});

test("a citation after a backtick nothing closes yet is code while the reply arrives, and drawn once it has settled", () => {
    const { h, render } = createRequire(import.meta.url)("preact");
    const root = document.createElement("div"), had = globalThis.document;
    globalThis.document = document;   // preact creates its elements from the global one
    try {
        for (const live of [true, false, true]) {   // back and forth, in one bubble, so neither is only how it was first drawn
            render(h(StreamingMd, { content: "`a [y](@tool:f02f22a:out)", live }), root);
            const link = root.querySelector(".tok-streaming-link");
            assert.equal(root.querySelector("code")?.textContent ?? null, live ? "a [y](@tool:f02f22a:out)" : null, `live ${live}: ${root.innerHTML}`);
            assert.equal(link?.textContent ?? null, live ? null : "y", `live ${live}: ${root.innerHTML}`);
        }
        render(null, root);
    } finally { if (had === undefined) delete globalThis.document; else globalThis.document = had; }
});

test("a run's finished answer continues its live one only if that was drawn a moment ago", () => {
    noteLiveAnswer("abc", 10_000);
    assert.equal(continuesLiveAnswer("abc", 11_000), true);
    assert.equal(continuesLiveAnswer("abc", 13_000), false, "an answer long after the stream is an arrival");
    assert.equal(continuesLiveAnswer("other", 11_000), false);
    assert.equal(continuesLiveAnswer(undefined, 11_000), false);
});

// --- a finished block is kept while the rest arrives ---

/** A reply drawn update by update, as the component draws it: `at(html, ms)` draws and marks it at that time. */
function reply() {
    const root = document.createElement("div"), starts = [];
    let blocks = [];
    return { root, at(html, ms) {
        const d = drawBlocks(root, html, blocks);
        blocks = d.blocks;
        fadeWords(root, starts, ms, 380, true, d.blocks.slice(0, d.kept));
        return d.kept;
    } };
}
/** What is fading in `root`: each word and its delay, and each box. */
const fadingIn = (root) => [...root.querySelectorAll(".w-in, .b-in")].map((e) => [e.className, e.textContent, e.style.animationDelay]);

test("every prefix of a reply, drawn in order, is the HTML and the fades a whole draw gives", () => {
    const md = "# Title\n\nOne **bo**ld `code` and a [link](https://a.example/).\n\n- first\n- second\n\n```js\nconst a = 1;\n\nlet b;\n```\n\n> quoted\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nLast words here.\n";
    const r = reply(), starts = [];
    let keptMost = 0;
    for (let i = 1; i <= md.length; i++) {
        const html = markdown(closeStreaming(md.slice(0, i))), now = i * 40;
        keptMost = Math.max(keptMost, r.at(html, now));
        const whole = mark(html, starts, now).root;
        assert.equal(r.root.innerHTML, whole.innerHTML, `after ${i} characters`);
    }
    assert.ok(keptMost >= 4, `control: blocks were kept (${keptMost})`);
});

test("a block whose words have all faded in stays the same element while later text arrives, and one still fading does not", () => {
    const r = reply();
    r.at("<p>alpha</p>", 1000);
    const fading = r.root.firstChild;
    r.at("<p>alpha</p><p>beta</p>", 1100);
    notSameNode(r.root.firstChild, fading, "alpha was still fading");
    r.at("<p>alpha</p><p>beta</p>", 2000);
    const [alpha, beta] = r.root.childNodes;
    assert.equal(r.at("<p>alpha</p><p>beta gamma</p>", 2100), 1);
    sameNode(r.root.childNodes[0], alpha);
    notSameNode(r.root.childNodes[1], beta, "its HTML changed");
    assert.deepEqual(fadingIn(r.root), [["w-in", "gamma", "0ms"]]);
});

test("a kept block that was drawn over (a diagram in place of its code) keeps its drawing, and later words fade as they would have", () => {
    const r = reply();
    r.at("<div>graph one two</div><p>x</p>", 1000);
    r.at("<div>graph one two</div><p>x</p>", 2000);
    const drawn = r.root.firstChild;
    drawn.innerHTML = "<img alt=\"a diagram\">";   // three words fewer than it was drawn with
    r.at("<div>graph one two</div><p>x yy</p>", 2100);
    sameNode(r.root.firstChild, drawn);
    assert.equal(drawn.innerHTML, "<img alt=\"a diagram\">");
    assert.deepEqual(fadingIn(r.root), [["w-in", "yy", "0ms"]], "x has been there for a second");
});

test("a word in two parts counts as it did when drawn, so keeping its block moves no later word's fade", () => {
    const r = reply();
    r.at("<p>a<b>b</b></p><p>x</p>", 1000);
    r.at("<p>a<b>b</b></p><p>x</p>", 2000);
    assert.equal(r.at("<p>a<b>b</b></p><p>x yy</p>", 2100), 1);
    assert.deepEqual(fadingIn(r.root), [["w-in", "yy", "0ms"]]);
});

test("a reply that changes at its start, or gets shorter, is drawn from there on and leaves nothing of the old one", () => {
    const r = reply();
    r.at("<p>a</p><p>b</p><p>c</p>", 1000);
    r.at("<p>a</p><p>b</p><p>c</p>", 2000);
    assert.equal(r.at("<p>z</p><p>b</p><p>c</p>", 3000), 0);
    assert.equal(r.root.textContent, "zbc");
    assert.equal(r.at("<p>z</p>", 4000), 1);
    assert.equal(r.root.innerHTML, "<p>z</p>");
});

test("a block somebody else took out of the reply is drawn again", () => {
    const r = reply();
    r.at("<p>a</p><p>b</p>", 1000);
    r.at("<p>a</p><p>b</p>", 2000);
    r.root.firstChild.remove();
    assert.equal(r.at("<p>a</p><p>b</p>", 3000), 0);
    assert.equal(r.root.innerHTML, "<p>a</p><p>b</p>");
});

test("the bubble keeps its finished blocks between updates, and counts a kept one by the words it was drawn with", () => {
    const { h, render } = createRequire(import.meta.url)("preact");
    const root = document.createElement("div"), had = globalThis.document, hadStyle = globalThis.getComputedStyle, now = performance.now;
    let at = 0;
    globalThis.document = document;   // preact creates its elements from the global one
    globalThis.getComputedStyle = () => ({ getPropertyValue: (p) => p === "--word-fade-ms" ? "380" : "" });
    performance.now = () => at;
    const draw = (content, ms) => { at = ms; render(h(StreamingMd, { content, live: true }), root); };
    try {
        draw("one two three\n\nx", 1000);
        draw("one two three\n\nx y", 2000);
        const first = root.querySelector("p");
        first.textContent = "drawn";   // two words fewer than it was drawn with
        draw("one two three\n\nx y zz", 3000);
        sameNode(root.querySelector("p"), first);
        assert.equal(first.textContent, "drawn");
        assert.deepEqual(fadingIn(root), [["w-in", "zz", "0ms"]]);
    } finally {
        render(null, root);
        performance.now = now;
        if (hadStyle === undefined) delete globalThis.getComputedStyle; else globalThis.getComputedStyle = hadStyle;
        if (had === undefined) delete globalThis.document; else globalThis.document = had;
    }
});
