// task-ask-code-cut.test.mjs — cutting one highlighted line to a window of its columns (src/sidebar/code-block.tsx `cutLineHtml`),
// for the excerpt a task card draws: the line is highlighted whole, so what the window keeps is coloured as in the whole
// cell, and the cut never leaves markup that is open, split or crossed.

import { test } from "node:test";
import assert from "node:assert/strict";

const { cutLineHtml } = await import("../src/sidebar/code-block.tsx");
const await_format = await import("../src/sidebar/format.ts");
const { highlight } = await_format;

const spans = (h) => ({ open: (h.match(/<span[ >]/g) || []).length, close: (h.match(/<\/span>/g) || []).length });
const plainOf = (h) => h.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&");
const LINE = `value = "<a & b>" + 'x&y' + f(1, 2)  # tail < & end`;

// --- the window's text, the ellipses, the balance of the tags ---

test("a window keeps the text between its columns, with an ellipsis at each cut end and nothing at an end that was not cut", () => {
    const h = highlight(LINE, "python");
    assert.equal(plainOf(cutLineHtml(h, 6, 14)), "…" + LINE.slice(6, 14) + "…");
    assert.equal(plainOf(cutLineHtml(h, 0, 14)), LINE.slice(0, 14) + "…");
    assert.equal(plainOf(cutLineHtml(h, 6, LINE.length)), "…" + LINE.slice(6));
    assert.equal(plainOf(cutLineHtml(h, 0, LINE.length)), LINE);
});

test("a cut inside a highlighted token leaves the tags balanced, and the kept text keeps the token's class", () => {
    const h = highlight(`s = "${"abcdefghij".repeat(10)}" + 1`, "python");
    const cut = cutLineHtml(h, 20, 50);
    assert.deepEqual(spans(cut).open, spans(cut).close);
    assert.match(cut, /<span class="hljs-string">[^<]*abcdefghij/, "the text inside the string is still in the string's span");
});

test("a cut at every column pair keeps tags balanced and entities whole, with < and & at the boundary", () => {
    const h = highlight(LINE, "python");
    for (let s = 0; s < LINE.length; s++) for (let w = 1; w < 12; w++) {
        const cut = cutLineHtml(h, s, Math.min(LINE.length, s + w));
        const sp = spans(cut);
        assert.equal(sp.open, sp.close, `s=${s} w=${w}`);
        assert.ok(!/&(?!(lt|gt|amp|quot|#x27|#39);)/.test(cut.replace(/<[^>]*>/g, "")), `s=${s} w=${w}: a split entity in ${cut}`);
        const want = (s > 0 ? "…" : "") + LINE.slice(s, Math.min(LINE.length, s + w)) + (s + w < LINE.length ? "…" : "");
        assert.equal(plainOf(cut), want, `s=${s} w=${w}`);
    }
});

test("a line whose string opens above it, highlighted with the lines around it, is cut with the string's class still on its text", () => {
    const { htmlLines } = await_format;
    const lines = htmlLines(highlight(['d = """', "still in the string", "and ' here"].join("\n"), "python"));
    const cut = cutLineHtml(lines[1], 3, 11);
    assert.match(cut, /^…<span class="hljs-string">[^<]*<\/span>…$/);
    assert.equal(plainOf(cut), "…ll in the…".slice(0, 0) + "…" + "still in the string".slice(3, 11) + "…");
    assert.equal(spans(cut).open, spans(cut).close);
});

// --- the same in JavaScript: a token that spans lines keeps its class on every kept row ---

test("JS: a long template literal cut on its first row leaves the rows after it coloured as the whole cell colours them", () => {
    const { htmlLines } = await_format;
    const code = ["const n = 1;", "const s = `" + "long note ".repeat(40) + "`;", "const r = await ml.fetch('https://example.com/');", "console.log(r, n);"].join("\n");
    const whole = htmlLines(highlight(code, "javascript"));
    const cut = cutLineHtml(whole[1], 0, 200);
    assert.equal(spans(cut).open, spans(cut).close);
    assert.ok(plainOf(cut).endsWith("…"));
    // rows after the cut row are the whole cell's own rows, untouched: `await` is a keyword, the call is not in a string
    assert.match(whole[2], /<span class="hljs-keyword">await<\/span>/);
    assert.ok(!/hljs-string[^>]*>[^<]*console/.test(whole[3]), "console.log is not inside a string");
});

test("JS: a template literal and a block comment opened above a row keep their class on the row's cut", () => {
    const { htmlLines } = await_format;
    const code = ["const t = `first", "still in the template ${n} & <more>", "end`;", "/* a comment", "still in the comment & <x>", "*/ const z = 2;"].join("\n");
    const rows = htmlLines(highlight(code, "javascript"));
    const inTpl = cutLineHtml(rows[1], 3, 15);
    assert.match(inTpl, /^…<span class="hljs-string">/, "the template's class is reopened at the window's head");
    assert.equal(plainOf(inTpl), "…" + "still in the template ${n} & <more>".slice(3, 15) + "…");
    const inCom = cutLineHtml(rows[4], 6, 26);
    assert.match(inCom, /^…<span class="hljs-comment">/, "the comment's class is reopened at the window's head");
    assert.equal(plainOf(inCom), "…" + "still in the comment & <x>".slice(6, 26));
    for (const c of [inTpl, inCom]) assert.equal(spans(c).open, spans(c).close);
});

// --- a block split into its lines ---

test("a block split into lines keeps every tag, closed at each line's end and opened again on the next", () => {
    const html = '<span class="a">x <code>y\nz</code> &lt;b&gt;</span>\nw';
    assert.deepEqual(await_format.htmlLines(html), ['<span class="a">x <code>y</code></span>', '<span class="a"><code>z</code> &lt;b&gt;</span>', "w"]);
});
