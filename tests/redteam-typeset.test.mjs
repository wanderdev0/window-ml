// redteam-typeset.test.mjs — what a hostile formula must NOT get from typesetting (src/sidebar/typeset.ts and the math
// path of markdown() in src/sidebar/format.ts). A formula is model-written or cited text, so it is untrusted: it must
// not get HTML outside the tags KaTeX draws a formula with, an address in a style whatever its spelling, one formula's
// drawn result returned for another through the kept map or from the other display mode, a formula past
// FORMULA_MAX_CHARS, past MESSAGE_FORMULA_CHARS of one text or drawn past MESSAGE_HTML_CHARS of one text typeset (the
// kept result no way around a text's bound).
// Where a formula is not typeset its source stands as escaped text only: no element, link, emphasis or formula inside
// it, and none of our own placeholders read as anything but text.
//
// Rows:
//   D1 a command that would carry an address or an attribute is refused, directly or nested.
//   D2 a text-like command's content is escaped text, never an element.
//   D3 a defining command is refused however it is spelled (nested, through an expander, a prefix, an argument, inside
//      or around a \verb span whose delimiter may be a backslash or a newline).
//   D4 onlyDrawn refuses any other element, attribute or address spelling in a style.
//   D5 onlyDrawn refuses an address in a style written with character references.
//   K1 a formula's drawing is its own: the two display modes and lookalike sources each draw themselves.
//   K2 a repeat is the kept drawing with no KaTeX call, and a trimmed source is the same source.
//   K3 the length and defining limits are checked before the kept map and before KaTeX.
//   K4 the kept map is bounded by total HTML length: the oldest is drawn again, the newest is kept.
//   K5 a text's character bound holds even for a formula already kept: the formula past it shows its source.
//   K6 a text's HTML bound (MESSAGE_HTML_CHARS) holds: a formula past what is left shows its source and takes nothing
//      of it, and a later small formula that fits is drawn.
//   S1 a refused formula shows its escaped source, delimiters included, in each delimiter in a sentence.
//   S2 a refused display formula alone on its lines is a code block of escaped text; beside text or in a table cell
//      it is inline code.
//   S3 a formula inside a refused source is source too, and a drawn formula's placeholder spelled in a refused source
//      is not filled in.
//   S4 a refused source that spells one of our code placeholders stands as written, not as another block's HTML.
//   P1 a reply whose text spells the streaming citation placeholder by a dropped address-link label is drawn as text.
//   P2 the same through a msg or file link's label, and a label naming another token's number draws no citation there.
//   P3 while streaming, a half-written link unwrapped to its label cannot spell the citation placeholder either.
//   P4 control: a reply that names TOK, or a placeholder with no token kept, stays text.
//
// guards: src/sidebar/typeset.ts defines
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import katex from "katex";

const { typeset, typesetter, onlyDrawn, FORMULA_MAX_CHARS, MESSAGE_FORMULA_CHARS, MESSAGE_HTML_CHARS, KEPT_HTML_CHARS } = await import("../src/sidebar/typeset.ts");
const { markdown } = await import("../src/sidebar/format.ts");
const { setAsideTokens } = await import("../src/sidebar/transcript/streaming-md.tsx");
const { linkTipFor } = await import("../src/sidebar/links.ts");

/** KaTeX with the options src/sidebar/typeset.ts draws with. */
const direct = (src, display) => katex.renderToString(src, { displayMode: display, output: "html", trust: false, throwOnError: true, errorColor: "#c0dead", maxExpand: 1000, maxSize: 50, macros: {} });

/** KaTeX as this file and as typeset.ts load it: the loader may give each its own copy. */
const COPIES = [...new Set([katex, createRequire(import.meta.url)("katex"), createRequire(import.meta.url)("katex").default])].filter(Boolean);
/** How often `run` called KaTeX. */
function calls(run) {
    const was = COPIES.map((k) => k.renderToString);
    let n = 0;
    COPIES.forEach((k, i) => { k.renderToString = (...a) => { n++; return was[i].apply(k, a); }; });
    try { run(); } finally { COPIES.forEach((k, i) => { k.renderToString = was[i]; }); }
    return n;
}

/** The five characters escapeHtml writes, spelled independently here. */
const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// --- D: what a drawn formula may hold ---

test("D1: a command that would carry an address or an attribute is refused, directly or nested", () => {
    const hostile = ["\\href{javascript:alert(1)}{x}", "\\href{https://evil.example}{x}", "\\url{javascript:alert(1)}", "\\includegraphics{x.png}",
        "\\htmlClass{c}{x}", "\\htmlId{i}{x}", "\\htmlStyle{background:url(x)}{y}", "\\htmlData{a=b}{x}",
        "\\mbox{\\href{javascript:alert(1)}{y}}", "\\text{\\href{javascript:alert(1)}{y}}", "\\mathbf{\\href{javascript:x}{y}}",
        "\\color{red}{\\href{x}{y}}", "\\sqrt{\\href{x}{y}}", "\\xrightarrow{\\href{x}{y}}{z}", "\\begin{matrix}\\href{x}{y}\\end{matrix}",
        "\\rule{1em}{\\href{javascript:x}{y}}", "\\smash{\\href{x}{y}}"];
    for (const t of hostile) assert.equal(typeset(t, true), null, t);
    // Any HTML that IS returned is KaTeX's own: onlyDrawn's tags and attributes, no element or address of a link.
    for (const t of ["\\sqrt{\\vec{x}}", "\\frac{a}{b}", "\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}", "\\color{red}{x}"]) {
        const html = typeset(t, true);
        assert.ok(html, `control: ${t} draws`);
        assert.ok(onlyDrawn(html), t);
        assert.ok(!/<a[\s>]|<iframe|<script|<img/i.test(html) && !/href\s*=|javascript\s*:/i.test(html), t);
    }
});

test("D2: a text-like command's content is escaped text, never an element", () => {
    for (const t of ["\\text{<img src=x onerror=y>}", "\\verb|<img src=x onerror=y>|", "\\tag{<script>alert(1)</script>} x", "\\textcolor{red}{\\text{<a href=\"https://evil.example\">x</a>}}"]) {
        const html = typeset(t, true);
        assert.ok(html, `control: ${t} draws`);
        assert.ok(onlyDrawn(html), t);
        assert.ok(!/<img|<script|<a[\s>]/i.test(html), `${t} drew an element: ${html.slice(0, 200)}`);
        assert.ok(html.includes("&lt;"), `${t} kept its text (escaped)`);
    }
});

test("D3: a defining command is refused however it is spelled", () => {
    const hostile = ["\\csname def\\endcsname\\a{x}\\a", "\\expandafter\\def\\csname a\\endcsname{x}", "\\let\\a\\b", "\\global\\let\\a\\b",
        "\\def\\a#1{#1}\\a{x}", "\\providecommand\\a{x}\\a", "\\renewcommand\\alpha{x}\\alpha", "\\futurelet\\a\\b\\c",
        "\\long\\def\\a{x}\\a", "{\\global\\def\\a{x}}\\a", "x % \\def\\a{y}", "x \\% \\def\\a{y}", "x + \\gdef\\a{y}"];
    for (const t of hostile) assert.equal(typeset(t, true), null, t);
    assert.ok(typeset("\\begin{matrix}a\\\\def\\end{matrix}", true), "control: a line break and the letters def");
});

test("D3 a defining command hidden by \\verb (which takes any character as its delimiter: a backslash, a newline) is still refused: the formula is shown as source, not typeset", () => {
    const hostile = [
        "\\verb\\x\\\\def\\a{ZQ}\\a",           // \verb\x\ ends at the next backslash; the \\def after it is a real definition
        "\\verb\\x\\\\gdef\\a{ZQ}\\a",
        "\\verb\\x\\\\edef\\a{ZQ}",
        "\\verb\\x\\\\xdef\\a{ZQ}",
        "\\verb\\x\\\\newcommand\\a{ZQ}",
        "\\verb\\x\\\\renewcommand\\alpha{ZQ}",
        "\\verb\\x\\\\providecommand\\a{ZQ}",
        "\\verb\\x\\\\futurelet\\a\\b\\c",
        "\\verb\\x\\\\global\\def\\a{ZQ}\\a",
        "\\verb\\x\\\\long\\def\\a{ZQ}\\a",
        "\\verb|x|\\\\def\\a{ZQ}\\a",           // any delimiter of \verb: a pipe, a star, an at-sign
        "\\verb*|x|\\\\def\\a{ZQ}\\a",
        "\\verb@x@\\\\def\\a{ZQ}\\a",
        "x %\\verb\n\\def\\a{ZQ}\\a\n",          // a comment ending in \verb: the newline ends it, the \def is real
        "x %\\verb\n\\\\def\\a{ZQ}\\a\n",
        "\\\\def\\a{ZQ}\\a \\verb|x|",          // the \verb is after the name it would hide
    ];
    for (const t of hostile) {
        assert.equal(typeset(t, true), null, t);
        const display = markdown(`say\n\n\\[${t}\\]\n\nend`, { math: true });
        assert.ok(!display.includes('class="katex"'), `${t} was typeset: ${display.slice(0, 200)}`);
        assert.ok(display.includes("tex-source") && display.includes("\\verb"), `${t} did not show its source: ${display.slice(0, 200)}`);
    }
    // Inline too, for the spellings that draw without \verb.
    for (const t of ["\\verb\\x\\\\def\\a{ZQ}\\a", "\\verb|x|\\def\\a{ZQ}\\a"]) {
        const inline = markdown(`say \\(${t}\\) end`, { math: true });
        assert.ok(!inline.includes('class="katex"') && inline.includes('<code class="tex-source">'), `${t}: ${inline}`);
    }
    // Controls: \verb itself is not a definition; an even run with no \verb in the formula is a line break and a word.
    for (const t of ["\\verb|x|", "\\verb*|x|", "\\text{\\verb|x|}", "\\begin{matrix}a\\\\def\\end{matrix}"])
        assert.ok(typeset(t, true), `control: ${t} draws`);
});

test("D4: onlyDrawn refuses any other element, attribute or address spelling in a style", () => {
    for (const h of ["<img src=x>", "<a href='x'>x</a>", "<script>x</script>", "<iframe src=x></iframe>", "<svg><use href=\"#x\"/></svg>",
        "<span onclick=\"x\">x</span>", "<span id=\"x\">x</span>", "<span data-x=\"y\">y</span>", "<div>y</div>", "<span", "a < b", "a > b",
        "<span style=background:url(x)>y</span>", "<span style=\"background:URL(x)\">y</span>", "<span style=\"background:Url(x)\">y</span>",
        "<span style=\"width:expression(x)\">y</span>", "<span style=\"width:EXPRESSION(x)\">y</span>",
        "<span style=\"background:u\\72l(x)\">y</span>", "<span style=\"x>y\" style=\"a\">y</span>", "</span >",
        "<span style=\"background:url(x);color:red\" title=\"t\">y</span>"])
        assert.equal(onlyDrawn(h), false, h);
    for (const h of ["<span class=\"katex\">x</span>", "<span style=\"height:0.8141em;\"></span>", "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1\" height=\"1\" viewBox=\"0 0 1 1\"><path d=\"M0 0L1 1\"/></svg>", "a &lt; b"])
        assert.equal(onlyDrawn(h), true, `control: ${h}`);
});

test("D5: onlyDrawn refuses an address in a style written with character references", () => {
    // The browser decodes an attribute's character references before CSS reads it: these styles ARE url(...).
    for (const h of ["<span style=\"background:&#117;rl(x)\">y</span>", "<span style=\"background:u&#114;l(x)\">y</span>",
        "<span style=\"background:url&#40;x&#41;\">y</span>", "<span style=\"width:expr&#101;ssion(x)\">y</span>"])
        assert.equal(onlyDrawn(h), false, h);
});

// --- K: one formula's result is its own ---

test("K1: a formula's drawing is its own: the two display modes and lookalike sources each draw themselves", () => {
    const inline = typeset("rt_k1 + z", false), display = typeset("rt_k1 + z", true);
    assert.equal(inline, direct("rt_k1 + z", false));
    assert.equal(display, direct("rt_k1 + z", true));
    assert.notEqual(inline, display, "the inline mode's drawing was returned for display");
    assert.ok(!inline.includes("katex-display") && display.includes("katex-display"));
    // A source whose key begins with the display prefix is still an inline source; lookalike sources stay apart.
    const named = typeset("Drt_k1 + z", false);
    assert.equal(named, direct("Drt_k1 + z", false));
    assert.notEqual(named, typeset("rt_k1 + z", true));
    const sources = ["rt_k1+q", "rt_k1 + w", "rt_k1 + zz", "rT_k1 + z", "rt_k1 + z + 1", "rt_k1-z"];
    const seen = new Set([inline, display, named]);
    for (const src of sources) {
        const html = typeset(src, false);
        assert.equal(html, direct(src, false), src);
        assert.ok(!seen.has(html), `${src} was given an earlier formula's drawing`);
        seen.add(html);
    }
});

test("K2: a repeat is the kept drawing with no KaTeX call, and a trimmed source is the same source", () => {
    assert.equal(calls(() => typeset("rt_k2^2", false)), 1, "control: first draw");
    let again;
    assert.equal(calls(() => { again = typeset("rt_k2^2", false); }), 0, "the kept drawing was not used");
    assert.equal(again, direct("rt_k2^2", false));
    let padded;
    assert.equal(calls(() => { padded = typeset("  rt_k2^2  ", false); }), 0);
    assert.equal(padded, again, "space around a formula does not make another formula");
    assert.equal(calls(() => typeset("rt_k2^2 ", true)), 1, "the other display mode is drawn on its own");
    assert.equal(calls(() => typeset("\\nosuch_rt_k2", false)), 1, "a refused formula is asked of KaTeX once (control)");
    assert.equal(calls(() => typeset("\\nosuch_rt_k2", false)), 0, "and its refusal is kept");
});

test("K3: the length and defining limits are checked before the kept map and before KaTeX", () => {
    const of = (n) => "k+".repeat(n).slice(0, n - 1) + "y";
    const long = of(FORMULA_MAX_CHARS + 1), atLimit = of(FORMULA_MAX_CHARS);
    for (let i = 0; i < 2; i++) {
        assert.equal(calls(() => typeset(long, false)), 0, "an over-long formula reached KaTeX");
        assert.equal(typeset(long, false), null);
        assert.equal(calls(() => typeset(long, true)), 0);
        assert.equal(typeset(long, true), null);
    }
    assert.equal(calls(() => typeset("\\def\\rt_k3{a}\\rt_k3", false)), 0, "a defining formula reached KaTeX");
    assert.equal(typeset("\\def\\rt_k3{a}\\rt_k3", false), null);
    assert.equal(typeset("\\def\\rt_k3{a}\\rt_k3", false), null);
    // Control: exactly at the limit is drawn, kept, and read from the constant.
    assert.equal(calls(() => assert.ok(typeset(atLimit, false))), 1);
    assert.equal(calls(() => assert.ok(typeset(atLimit, false))), 0);
});

test("K4: the kept map is bounded by total HTML length: the oldest is drawn again, the newest is kept", () => {
    const big = (i) => "\\sqrt{".repeat(250) + "rt_k4" + "}".repeat(250) + "q" + i;   // ~258k chars of HTML from 1.7k of source
    assert.ok(big(0).length <= FORMULA_MAX_CHARS);
    const first = typeset(big(0), true);
    assert.ok(first, "control: the big formula draws");
    const n = Math.ceil(KEPT_HTML_CHARS / first.length) + 3;
    for (let i = 1; i < n; i++) assert.ok(typeset(big(i), true), `big(${i}) draws`);
    let old;
    assert.equal(calls(() => { old = typeset(big(0), true); }), 1, "the oldest formula was still kept past the HTML bound");
    assert.equal(old, first, "drawn again, it is the same HTML");
    assert.equal(calls(() => { typeset(big(n - 1), true); }), 0, "the newest formula was evicted");
    assert.equal(calls(() => { typeset(big(0), true); }), 0, "and what was just drawn again is kept");
});

test("K5: a text's character bound holds even for a formula already kept: the formula past it shows its source", () => {
    const f = "\\text{" + "x".repeat(993) + "}";   // 1000 chars, drawn small, so only the character bound can refuse it
    const fits = Math.floor(MESSAGE_FORMULA_CHARS / f.length);
    assert.ok(fits > 0 && (fits + 1) * f.length > MESSAGE_FORMULA_CHARS);
    const html0 = typeset(f, false);
    assert.ok(html0, "control: the formula draws and is kept");
    assert.ok((fits + 1) * html0.length <= MESSAGE_HTML_CHARS, "the HTML bound is nowhere near reached");
    const draw = typesetter();
    for (let i = 0; i < fits; i++) assert.ok(draw(f, false), `formula ${i} within the bound`);
    let past;
    assert.equal(calls(() => { past = draw(f, false); }), 0, "the formula past the bound reached KaTeX");
    assert.equal(past, null, "the kept formula was drawn past the text's bound");
    const html = markdown(Array(fits + 1).fill(`$${f}$`).join("\n\n"), { math: true });
    assert.equal(html.split('class="katex"').length - 1, fits, "drawn formulas in the text");
    assert.equal(html.split(`<code class="tex-source">$${f}$</code>`).length - 1, 1, "the last formula shows its source");
});

test("K6: a text's HTML bound holds: a formula past what is left shows its source and takes nothing of it, and later small ones that fit are drawn", () => {
    const big = "z+".repeat(499) + "yz";   // 1001 chars, 164001 chars of HTML
    const over = "z+".repeat(449) + "yz";  // 900 chars, within the character bound; its HTML does not fit what is left
    const small = "x";                     // 206 chars of HTML
    const bigHtml = typeset(big, false), overHtml = typeset(over, false), smallHtml = typeset(small, false);
    assert.ok(bigHtml && overHtml && smallHtml, "control: each formula draws alone");
    const fits = Math.floor(MESSAGE_HTML_CHARS / bigHtml.length);
    assert.ok(fits >= 1, "the constant is smaller than one formula's HTML");
    assert.ok(fits * big.length + over.length <= MESSAGE_FORMULA_CHARS, "the character bound leaves room: `over` is refused by the HTML bound");
    const room = MESSAGE_HTML_CHARS - fits * bigHtml.length;
    assert.ok(room >= smallHtml.length, "a small formula fits what is left");
    assert.ok(room < overHtml.length, "`over` does not fit what is left");
    const draw = typesetter();
    let drawn = 0, n = 0;
    for (let i = 0; i < fits; i++) { const h = draw(big, false); assert.ok(h, `big formula ${i} within the bound`); drawn += h.length; n++; }
    let past;
    assert.equal(calls(() => { past = draw(over, false); }), 0, "the formula past what is left reached KaTeX");
    assert.equal(past, null, "the formula past what is left was drawn");
    const smalls = Math.floor(room / smallHtml.length);
    for (let i = 0; i < smalls; i++) { const h = draw(small, false); assert.ok(h, `small formula ${i} after a refusal that takes nothing`); drawn += h.length; n++; }
    assert.ok(drawn <= MESSAGE_HTML_CHARS, `drawn ${drawn} past the text's HTML bound ${MESSAGE_HTML_CHARS}`);
    assert.equal(calls(() => { past = draw(small, false); }), 0, "the small formula past the bound reached KaTeX");
    assert.equal(past, null, "the small formula past the bound was drawn");
    const html = markdown([...Array(fits).fill(big), over, ...Array(smalls).fill(small)].map((x) => `$${x}$`).join("\n\n"), { math: true });
    assert.equal(html.split('class="katex"').length - 1, n, "drawn formulas in the text");
    assert.ok(html.includes(`<code class="tex-source">$${over}$</code>`), "`over` shows its source");
});

// --- S: a source that is not typeset is text ---

const HOSTILE = "\\def\\a{</code></pre><script>alert(1)</script>} **b** [e](https://evil.example) `d` <img src=x onerror=y> & \"q\" 'r'";

test("S1: a refused formula shows its escaped source, delimiters included, in each delimiter in a sentence", () => {
    for (const [o, c] of [["$$", "$$"], ["\\[", "\\]"], ["\\(", "\\)"], ["$", "$"]]) {
        const html = markdown(`say ${o}${HOSTILE}${c} end`, { math: true });
        assert.equal(html, `<p>say <code class="tex-source">${esc(o + HOSTILE + c)}</code> end</p>`, o);
        assert.ok(!/<script|<img|<strong|<em>|<a[\s>]/i.test(html), `${o} made an element`);
    }
});

test("S2: a refused display formula alone on its lines is a code block of escaped text; beside text or in a table cell it is inline code", () => {
    const block = `<pre class="code tex-source"><code class="hljs">$$${esc(HOSTILE)}$$</code></pre>`;
    const alone = `say\n\n$$${HOSTILE}$$\n\nend`;
    const html = markdown(alone, { math: true });
    assert.ok(html.includes(block), html.slice(0, 400));
    assert.ok(!/<script|<img|<strong|<em>|<a[\s>]/i.test(html), "the block made an element");
    assert.equal(html.split("<pre").length - 1, 1, "one block, no nested pre");
    const beside = markdown(`say $$\\def\\a{x}$$ end`, { math: true });
    assert.equal(beside, `<p>say <code class="tex-source">$$\\def\\a{x}$$</code> end</p>`);
    const table = markdown("| a | b |\n|---|---|\n| $$\\def\\a{x}$$ | 1 |", { math: true });
    assert.ok(!table.includes("<pre") && table.includes('<code class="tex-source">$$\\def\\a{x}$$</code>'));
});

test("S3: a formula inside a refused source is source too, and a drawn formula's placeholder spelled in a refused source is not filled in", () => {
    const inline = markdown("\\( \\def\\a{x} $$<b>y</b>$$ \\)", { math: true });
    assert.equal(inline, `<p><code class="tex-source">\\( \\def\\a{x} $$&lt;b&gt;y&lt;/b&gt;$$ \\)</code></p>`);
    assert.ok(!inline.includes("<b>") && !inline.includes("katex"));
    const display = markdown("say $$\\def\\a{$y^2$}$$", { math: true });
    assert.equal(display, `<p>say <code class="tex-source">$$\\def\\a{$y^2$}$$</code></p>`);
    assert.ok(!display.includes("katex"), "the single-dollar formula inside the source was drawn");
    const drawn = markdown("$x^2$ then $$\\def\\a{@@MATH0@@}$$", { math: true });
    assert.equal(drawn.split('class="katex"').length - 1, 1, "one drawn formula");
    assert.ok(drawn.includes('<code class="tex-source">$$\\def\\a{@@MATH0@@}$$</code>'), "the literal placeholder stayed text");
});

test("S4: a refused source that spells one of our code placeholders stands as written, not as another block's HTML", () => {
    // In a sentence the source is put back before our code blocks are restored, so a literal @@CODEn@@ is read as one.
    assert.equal(markdown("say $\\def\\a{@@CODE0@@}$ end", { math: true }),
        `<p>say <code class="tex-source">$\\def\\a{@@CODE0@@}$</code> end</p>`, "no block: the placeholder became undefined");
    const withFence = markdown("```js\nlet a = 1;\n```\n\nsay $\\def\\a{@@CODE0@@}$ end", { math: true });
    assert.ok(!/class="tex-source">\$\\def\\a\{<pre/.test(withFence), `a block's HTML was put inside the source: ${withFence.slice(-260)}`);
    assert.ok(withFence.includes('<code class="tex-source">$\\def\\a{@@CODE0@@}$</code>'), "the literal placeholder stayed text");
});

// --- P: the streaming citation placeholder is text ---

const TOKEN_A = "![A](@tool:abc1234:out)", TOKEN_B = "![B](@tool:def5678:out)";
/** How many citation spans the pair rendered. */
const tokenSpans = (html) => html.split('<span class="tok-streaming').length - 1;
/** A reply drawn as StreamingMd draws it: tokens set aside, then markdown with the address, msg and file linkers. */
const drawn = (src, live = false, opts = {}) => {
    const { md, restore } = setAsideTokens(src, undefined, live);
    return restore(markdown(md, { math: true, addr: linkTipFor, msg: () => false, file: () => "label", ...opts }));
};

test("P1: text that spells the token placeholder through a dropped address-link label stays text", () => {
    // An address that does not resolve shows only its label, so the label's text joins the `@@T` before it and the
    // result spells the placeholder setAsideTokens numbered (from 0, as the reply has no TOK) for the real token.
    for (const live of [false, true]) {
        const html = drawn(`${TOKEN_A} @@T[OK0@@](window-ml:nope)`, live);
        assert.equal(tokenSpans(html), 1, `a citation span was drawn for hostile text (live=${live}): ${html}`);
        assert.ok(html.includes("@@TOK0@@"), `the hostile text was not kept as text (live=${live}): ${html}`);
    }
});

test("P2: a label naming another token's number draws no citation there, through msg or file link as well", () => {
    const html = drawn(`${TOKEN_A} ${TOKEN_B} @@T[OK1@@](window-ml:nope)`);
    assert.equal(tokenSpans(html), 2, `token B's span was drawn a second time: ${html}`);
    assert.ok(html.includes("@@TOK1@@"), html);
    for (const tail of ["@@T[OK0@@](msg:-1)", "@@T[OK0@@](/files/agent/x)"]) {
        const h = drawn(`${TOKEN_A} ${tail}`);
        assert.equal(tokenSpans(h), 1, `${tail} drew a citation span: ${h}`);
        assert.ok(h.includes("@@TOK0@@"), `${tail}: the label was not kept as text: ${h}`);
    }
});

test("P3: while streaming, a half-written link unwrapped to its label cannot spell the token placeholder", () => {
    for (const tail of ["@@T[OK0@@", "@@T[OK0@@](window-ml:n]", "@@T[OK0@@](https://e"]) {
        const html = drawn(`${TOKEN_A} ${tail}`, true);
        assert.equal(tokenSpans(html), 1, `${tail} drew a citation span: ${html}`);
        assert.ok(html.includes("@@TOK0@@"), `${tail}: the text was not kept as text: ${html}`);
    }
});

test("P4: a reply that names TOK, or a placeholder with no token kept, stays text", () => {
    const html = drawn(`${TOKEN_A} TOKEN @@T[OK0@@](window-ml:nope)`);
    assert.equal(tokenSpans(html), 1, html);
    assert.ok(html.includes("@@TOK0@@"), html);
    const alone = drawn("say @@TOK0@@ end");
    assert.equal(tokenSpans(alone), 0, alone);
    assert.ok(alone.includes("say @@TOK0@@ end"), alone);
});
