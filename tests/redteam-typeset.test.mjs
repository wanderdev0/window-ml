// redteam-typeset.test.mjs — what a hostile formula must NOT get from typesetting (src/sidebar/typeset.ts and the math
// path of markdown() in src/sidebar/format.ts). A formula is model-written or cited text, so it is untrusted: it must
// not get HTML outside the tags KaTeX draws a formula with, an address in a style whatever its spelling, one formula's
// drawn result returned for another (nothing drawn is kept), a formula past FORMULA_MAX_CHARS, past the tokens, HTML
// or depth of one formula, past MESSAGE_FORMULA_CHARS, MESSAGE_FORMULA_TOKENS or MESSAGE_HTML_CHARS of one text
// typeset, a command defined by a formula that was refused, or a command of one text's definition that outlives it.
// Where a formula is not typeset its source stands as escaped text only: no element, link, emphasis or formula inside
// it, and none of our own placeholders read as anything but text.
//
// Rows:
//   D1 a command that would carry an address or an attribute is refused, directly or nested.
//   D2 a text-like command's content is escaped text, never an element.
//   D3 a defining command the count does not take (gdef, edef, xdef, let, futurelet, global, long) is refused before
//      KaTeX however it is spelled (nested, through an expander, a prefix, an argument) and defines nothing.
//   D3 a DEFINING name hidden by \verb (whose delimiter may be a backslash or a newline) is still refused before KaTeX:
//      the formula is shown as source.
//   D4 onlyDrawn refuses any other element, attribute or address spelling in a style.
//   D5 onlyDrawn refuses an address in a style written with character references.
//   K1 a formula's drawing is its own: the two display modes and lookalike sources each draw themselves, and a repeat
//      is drawn again.
//   K3 the length limit and an uncounted definer are refused before KaTeX, and an over-long formula takes no
//      characters from its text.
//   K5 a text's character bound holds with no drawing kept: the formula past it shows its source and reaches no KaTeX.
//   K6 a text's HTML bound holds: a formula past what is left shows its source, takes none of the room, and later small
//      formulas that fit are drawn.
//   B1 at each bound of one formula (characters, HTML, tokens, depth) the formula is drawn, and one past shows source.
//   B2 900 uses of one command are drawn while they fit the token bound, and the text is charged for them.
//   B3 a definition inside a body is taken and charged; one that overflows shows its source.
//   B4 a command that calls itself or another back shows its source and leaves the text working.
//   B5 a formula refused for any reason defines nothing, whatever command it holds.
//   C1 a redefinition between two formulas of one reply holds from the formula that makes it; a refused one changes
//      nothing; another text has none of these commands.
//   C2 a KaTeX builtin redefined holds for later formulas of that text only.
//   C3 the count's start command cannot be defined again, nor reached through a body, and the token bound holds after
//      every attempt.
//   C4 DeclareMathOperator's body defines nothing and is counted, and its name holds for the text's later formulas only.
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

const { typeset, typesetter, onlyDrawn, FORMULA_MAX_CHARS, FORMULA_MAX_TOKENS, FORMULA_HTML_CHARS, FORMULA_DEPTH, MESSAGE_FORMULA_CHARS, MESSAGE_FORMULA_TOKENS, MESSAGE_HTML_CHARS, DEFINERS, DEFINING } = await import("../src/sidebar/typeset.ts");
const { markdown } = await import("../src/sidebar/format.ts");
const { setAsideTokens } = await import("../src/sidebar/transcript/streaming-md.tsx");
const { linkTipFor } = await import("../src/sidebar/links.ts");

/** KaTeX with the options src/sidebar/typeset.ts draws a formula's source with (no macros, no counting). */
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

/** KaTeX's own drawing of a formula, and how many tokens it writes while it expands the commands. */
function counted(tex) {
    let written = 0;
    const html = katex.renderToString(`\\count@tokens ${tex}`, { output: "html", strict: "ignore", maxExpand: Infinity, macros: { "\\count@tokens": (ctx) => {
        const push = ctx.pushTokens;
        ctx.pushTokens = function (tokens) { written += tokens.length; push.call(this, tokens); };
        return "";
    } } });
    return { html, written };
}
/** A formula drawn in `n` characters of HTML exactly. */
function sized(n) {
    const row = (k, x) => `\\begin{smallmatrix}${"&".repeat(k)}\\end{smallmatrix}\\text{${"x".repeat(x)}}`;
    const at = (k) => counted(row(k, 1)).html.length;
    const cell = (at(200) - at(100)) / 100, k = Math.floor((n - at(1)) / cell) - 1;
    return row(k, 1 + n - at(k));
}
/** A formula that writes `n` tokens and draws little: its command's argument is dropped. */
const writes = (n) => {
    const each = 100, times = Math.floor(n / each), rest = n - times * each;
    return `\\def\\b#1{}\\def\\a{\\b{${"x".repeat(each - 3)}}}\\def\\c{${"y".repeat(rest)}}${"\\a".repeat(times)}\\c z`;
};
/** The nesting depth of an HTML string, and a formula that draws at nest depth `n`. */
const depth = (html) => { let d = 0, most = 0; for (const [t] of html.matchAll(/<[^>]*>/g)) { if (t[1] === "/") d--; else if (!t.endsWith("/>")) most = Math.max(most, ++d); } return most; };
const flat = depth(counted("{x}").html) - 1, deep = (n) => `${"{".repeat(n - flat)}x${"}".repeat(n - flat)}`;
/** The text of KaTeX's HTML for a formula (no tags), or null. */
const text = (html) => html == null ? null : html.replace(/<[^>]*>/g, "");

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

test("D3: a defining command the count does not take — gdef, edef, xdef, let, futurelet, global, long — is refused before KaTeX, however it is spelled, and defines nothing", () => {
    for (const n of ["gdef", "edef", "xdef", "let", "futurelet", "global", "long"]) assert.ok(DEFINING.has(n), n);
    for (const n of ["def", "newcommand", "renewcommand", "providecommand", "DeclareMathOperator"]) assert.ok(!DEFINING.has(n), `control: ${n} is taken by the count`);
    const hostile = ["\\gdef\\a{x}\\a", "\\edef\\a{x}\\a", "\\xdef\\a{x}\\a", "\\let\\a\\b", "\\global\\let\\a\\b", "\\futurelet\\a\\b\\c", "\\long\\def\\a{x}\\a", "{\\global\\def\\a{x}}\\a",
        "\\expandafter\\gdef\\csname a\\endcsname{x}", "\\global\\edef\\a{x}", "\\global\\futurelet\\a\\b\\c", "x \\global\\long\\let\\a\\b", "\\let\\a\\frac\\a", "x + \\gdef\\a{y}"];
    for (const t of hostile) {
        assert.equal(calls(() => assert.equal(typeset(t, true), null, t)), 0, `${t} reached KaTeX`);
        const draw = typesetter();
        assert.equal(draw(t, false), null, t);
        assert.equal(draw("\\a", false), null, `a refused definer defined \\a: ${t}`);
        assert.ok(draw("x", false), `the text after ${t} does not draw`);
    }
    // A name computed at run time reaches KaTeX and is refused there; it defines nothing either.
    for (const t of ["\\csname def\\endcsname\\a{x}\\a", "\\csname gdef\\endcsname\\a{x}\\a"]) {
        const draw = typesetter();
        assert.equal(draw(t, true), null, t);
        assert.equal(draw("\\a", false), null, t);
    }
    // Counted definers are taken: drawn and charged.
    for (const t of ["\\def\\a{x}\\a", "\\newcommand{\\a}{x}\\a", "\\renewcommand{\\alpha}{x}\\alpha", "\\providecommand{\\a}{x}\\a", "\\DeclareMathOperator{\\Tr}{Tr}\\Tr"])
        assert.ok(typeset(t, true), `control: ${t} draws`);
    assert.ok(typeset("\\begin{matrix}a\\\\def\\end{matrix}", true), "control: a line break and the letters def");
});

test("D3 a DEFINING name hidden by \\verb (which takes any character as its delimiter: a backslash, a newline) is still refused before KaTeX: the formula is shown as source, not typeset", () => {
    const hostile = [];
    for (const name of ["gdef", "edef", "xdef", "let", "futurelet", "global", "long"]) {
        hostile.push(`\\verb\\x\\\\${name}\\a{ZQ}\\a`, `\\verb|x|\\\\${name}\\a{ZQ}\\a`, `\\verb*|x|\\${name}\\a{ZQ}`);
    }
    hostile.push("\\\\gdef\\a{ZQ}\\a \\verb|x|", "x \\verb|x| \\gdef\\a{ZQ}\\a", "x %\\verb\n\\def\\a{ZQ}\\gdef\\b{YQ}\\a\n");
    for (const t of hostile) {
        assert.equal(calls(() => assert.equal(typeset(t, true), null, t)), 0, `${t} reached KaTeX`);
        // The source stands as escaped text: no formula, no element, delimiters included.
        const display = markdown(`say\n\n\\[${t}\\]\n\nend`, { math: true });
        assert.ok(!display.includes('class="katex"'), `${t} was typeset`);
        assert.ok(display.includes("tex-source") && display.includes("\\verb"), `${t}: ${display.slice(0, 200)}`);
    }
    // Controls: \verb itself is not a definition; a counted definer after \verb is not a gate refusal; an even run of
    // backslashes with no DEFINING name is a line break and a word.
    for (const t of ["\\verb|x|", "\\verb*|x|", "\\text{\\verb|x|}", "\\verb|x|\\def\\a{x}\\a", "\\begin{matrix}a\\\\def\\end{matrix}"])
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

// --- K: one formula's result is its own, and every bound holds before or after KaTeX ---

test("K1: a formula's drawing is its own: the two display modes and lookalike sources each draw themselves, and a repeat is drawn again", () => {
    const inline = typeset("rt_k1 + z", false), display = typeset("rt_k1 + z", true);
    assert.equal(inline, direct("rt_k1 + z", false));
    assert.equal(display, direct("rt_k1 + z", true));
    assert.notEqual(inline, display, "the inline mode's drawing was returned for display");
    assert.ok(!inline.includes("katex-display") && display.includes("katex-display"));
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
    // No drawing is kept: the same source is drawn again by KaTeX.
    assert.equal(calls(() => typeset("rt_k1 + z", false)), 1, "a repeat was answered from a kept drawing");
    assert.equal(calls(() => typeset("rt_k1 + z", true)), 1, "the other display mode was answered from a kept drawing");
});

test("K3: the length limit and an uncounted definer are refused before KaTeX, and an over-long formula takes no characters from its text", () => {
    const at = (n) => "\\text{" + "x".repeat(n - 7) + "}";
    const long = at(FORMULA_MAX_CHARS + 1), atLimit = at(FORMULA_MAX_CHARS);
    assert.equal(atLimit.length, FORMULA_MAX_CHARS);
    for (const display of [false, true]) {
        assert.equal(calls(() => assert.equal(typeset(long, display), null)), 0, "an over-long formula reached KaTeX");
        assert.equal(calls(() => assert.ok(typeset(atLimit, display))), 1, "control: exactly at the limit is drawn");
        const md = markdown(`$${long}$`, { math: true });
        assert.ok(md.includes("tex-source") && !md.includes('class="katex"'), "the over-long formula shows its source");
    }
    for (const t of ["\\gdef\\rt_k3{a}\\rt_k3", "\\let\\a\\b", "\\edef\\a{x}", "\\xdef\\a{x}", "\\global\\a", "\\long\\a", "\\futurelet\\a\\b\\c"])
        assert.equal(calls(() => assert.equal(typeset(t, false), null)), 0, `a definer reached KaTeX: ${t}`);
    // In a text: a formula past FORMULA_MAX_CHARS takes no characters; one past what is left of the text reaches no
    // KaTeX either.
    const draw = typesetter();
    assert.ok(draw(atLimit, false), "control: one at the limit consumes its characters");
    assert.equal(calls(() => assert.equal(draw(long, false), null)), 0, "over-long in a text");
    assert.ok(draw(at(MESSAGE_FORMULA_CHARS - FORMULA_MAX_CHARS), false), "the over-long formula left the rest of the characters");
    assert.equal(calls(() => assert.equal(draw("x", false), null)), 0, "a formula past the text's characters reached KaTeX");
});

test("K5: a text's character bound holds with no drawing kept: the formula past it shows its source and reaches no KaTeX", () => {
    const f = "\\text{" + "x".repeat(993) + "}";
    const fits = Math.floor(MESSAGE_FORMULA_CHARS / f.length);
    assert.equal(fits, 20, "control: the bound and the formula");
    assert.equal(fits * f.length, MESSAGE_FORMULA_CHARS);
    const draw = typesetter();
    for (let i = 0; i < fits; i++) assert.ok(draw(f, false), `formula ${i}`);
    let past;
    assert.equal(calls(() => { past = draw(f, false); }), 0, "the formula past the bound reached KaTeX");
    assert.equal(past, null);
    const html = markdown(Array(fits + 1).fill(`$${f}$`).join("\n\n"), { math: true });
    assert.equal(html.split('class="katex"').length - 1, fits, "drawn formulas in the text");
    assert.equal(html.split(`<code class="tex-source">$${f}$</code>`).length - 1, 1, "the one past the bound shows its source");
});

test("K6: a text's HTML bound holds: a formula past what is left shows its source, takes none of the room, and later small ones that fit are drawn", () => {
    const big = "z+".repeat(499) + "yz", over = "z+".repeat(449) + "yz", small = "x";
    const bigHtml = typeset(big, false), overHtml = typeset(over, false), smallHtml = typeset(small, false);
    assert.ok(bigHtml && overHtml && smallHtml, "control: each draws alone");
    const fits = Math.floor(MESSAGE_HTML_CHARS / bigHtml.length);
    const room = MESSAGE_HTML_CHARS - fits * bigHtml.length;
    const smalls = Math.floor(room / smallHtml.length);
    assert.ok(overHtml.length > room && overHtml.length <= FORMULA_HTML_CHARS && smalls >= 2, `control: fits ${fits}, room ${room}`);
    assert.ok(fits * big.length + over.length + smalls * small.length <= MESSAGE_FORMULA_CHARS, "control: the character bound leaves room");
    assert.ok(fits * big.length + over.length + (smalls + 1) * small.length <= MESSAGE_FORMULA_CHARS);
    const draw = typesetter();
    for (let i = 0; i < fits; i++) assert.ok(draw(big, false), `big ${i}`);
    assert.equal(draw(over, false), null, "the formula past what is left was drawn");
    for (let i = 0; i < smalls; i++) assert.ok(draw(small, false), `small ${i} after a refusal that takes no room`);
    assert.equal(draw(small, false), null, "the small formula past the bound was drawn");
    const html = markdown([...Array(fits).fill(big), over, ...Array(smalls).fill(small)].map((x) => `$${x}$`).join("\n\n"), { math: true });
    assert.equal(html.split('class="katex"').length - 1, fits + smalls, "drawn formulas in the text");
    assert.ok(html.includes(`<code class="tex-source">$${over}$</code>`), "`over` shows its source");
});

// --- B: the bounds of one formula and of one reply, reached exactly ---

test("B1: at each bound of one formula — characters, HTML, tokens, depth — the formula is drawn, and one past shows its source", () => {
    const at = (n) => "\\text{" + "x".repeat(n - 7) + "}";
    assert.equal(counted(sized(FORMULA_HTML_CHARS)).html.length, FORMULA_HTML_CHARS, "control: the exact size");
    assert.ok(typeset(sized(FORMULA_HTML_CHARS), false));
    assert.equal(typeset(sized(FORMULA_HTML_CHARS + 1), false), null);
    assert.equal(counted(writes(FORMULA_MAX_TOKENS)).written, FORMULA_MAX_TOKENS, "control: the exact tokens");
    assert.ok(typeset(writes(FORMULA_MAX_TOKENS), false));
    assert.equal(typeset(writes(FORMULA_MAX_TOKENS + 1), false), null);
    assert.deepEqual([FORMULA_DEPTH, FORMULA_DEPTH + 1].map((n) => depth(counted(deep(n)).html)), [FORMULA_DEPTH, FORMULA_DEPTH + 1], "control: the exact depths");
    assert.ok(typeset(deep(FORMULA_DEPTH), false));
    assert.equal(typeset(deep(FORMULA_DEPTH + 1), false), null);
    assert.equal(at(FORMULA_MAX_CHARS).length, FORMULA_MAX_CHARS);
    assert.ok(typeset(at(FORMULA_MAX_CHARS), false));
    assert.equal(typeset(at(FORMULA_MAX_CHARS + 1), false), null);
});

test("B2: 900 uses of one command are drawn while they fit the token bound, and the text is charged for them", () => {
    const uses = (n) => `\\def\\a{${"x".repeat(n)}}${"\\a".repeat(900)}`;
    const fits = uses(22), past = uses(23);
    assert.equal(counted(fits).written, 19_800, "control: 900 uses of 22 tokens");
    assert.equal(counted(past).written, 20_700, "control: 900 uses of 23 tokens");
    assert.ok(fits.length <= FORMULA_MAX_CHARS && past.length <= FORMULA_MAX_CHARS, "control: both within the length limit");
    const html = typeset(fits, false);
    assert.ok(html && text(html) === "x".repeat(19_800), "control: 900 uses of the 22-character body draw their text");
    assert.equal(typeset(past, false), null, "one token past the bound");
    assert.equal(calls(() => typeset(past, false)), 1, "the token bound is KaTeX's own count, not a pre-check");
    const draw = typesetter();
    assert.ok(draw(fits, false)); assert.ok(draw(fits, false));    // 39,600 of 40,000 tokens
    assert.equal(draw(fits, false), null, "the text's tokens are past");
    assert.equal(draw(uses(1), false), null, "a token-writing formula after the text's tokens are past");
    assert.ok(draw("x^2", false), "a formula that writes no token is still drawn");
});

test("B3: a definition inside a body is taken and charged; one that overflows the token bound shows its source", () => {
    assert.equal(text(typeset("\\def\\out{\\def\\in#1{[#1]}\\in{a}}\\out", false)), "[a]");
    assert.equal(text(typeset("\\def\\out{\\def\\in##1{[##1]}\\in{a}}\\out", false)), "[a]");
    // \a defines \c afresh on every use, and each \c writes a 40-character argument that \b drops.
    const grown = (n) => `\\def\\b#1{}\\def\\a{\\def\\c{\\b{${"x".repeat(40)}}}\\c}${"\\a".repeat(n)}\\b{}z`;
    let fits = 0, over = 1;
    while (counted(grown(over)).written <= FORMULA_MAX_TOKENS) over *= 2;
    while (over - fits > 1) { const mid = (fits + over) >> 1; if (counted(grown(mid)).written <= FORMULA_MAX_TOKENS) fits = mid; else over = mid; }
    assert.ok(fits > 100 && grown(fits).length <= FORMULA_MAX_CHARS, `control: ${fits} uses fit and are short enough`);
    assert.ok(typeset(grown(fits), false), `fits at ${fits} uses`);
    assert.equal(typeset(grown(over), false), null, `past the bound at ${over} uses`);
});

test("B4: a command that calls itself or another back shows its source, and leaves the text working", () => {
    const hostile = ["\\def\\a{\\a}\\a", "\\def\\a{x\\a}\\a", "\\def\\a{\\a\\a}\\a", "\\def\\a{\\b}\\def\\b{\\a}\\a", "\\def\\a#1{\\a{#1#1}}\\a x", "\\def\\a{\\def\\a{\\a}\\a}\\a",
        "\\newcommand{\\a}{\\b}\\newcommand{\\b}{\\a}\\a", "\\DeclareMathOperator{\\A}{\\A}\\A", "\\DeclareMathOperator{\\A}{\\B}\\DeclareMathOperator{\\B}{\\A}\\A"];
    for (const tex of hostile) {
        const draw = typesetter();
        assert.equal(draw(tex, false), null, tex);
        const md = markdown(`$${tex}$`, { math: true });
        assert.ok(md.includes("tex-source") && !md.includes('class="katex"'), `${tex} shows its source`);
        assert.ok(draw("x", false), `the text after ${tex} draws`);
    }
    assert.ok(typeset("\\def\\a{x}\\a", false), "control: a plain definition draws");
});

test("B5: a formula refused for any reason defines nothing, whatever command it holds", () => {
    const refused = [
        "\\def\\a{x}\\nosuch",
        `\\def\\a{x}${writes(FORMULA_MAX_TOKENS + 1)}`,
        `\\def\\a{x}${sized(FORMULA_HTML_CHARS + 1)}`,
        `\\def\\a{x}${deep(FORMULA_DEPTH + 1)}`,
        "\\def\\a{x}\\let\\b\\c",
        "\\def\\a{x}\\def\\wml@start{y}",
        "\\def\\a{x}\\DeclareMathOperator{\\b}{\\b}\\b",
        "\\def\\a{x}\\def\\b{\\b}\\b",
        "\\def\\a{x}\\newcommand{\\frac}{\\frac}\\frac",
    ];
    for (const tex of refused) {
        assert.ok(tex.length <= FORMULA_MAX_CHARS, `control: length ${tex.length}`);
        const draw = typesetter();
        assert.equal(draw(tex, false), null, tex.slice(0, 40));
        assert.equal(draw("\\a", false), null, `defined \\a: ${tex.slice(0, 40)}`);
        assert.ok(draw("x", false), "the text still draws");
        assert.ok(draw("\\frac{1}{2}", false), `control: \\frac is not broken by ${tex.slice(0, 40)}`);
    }
});

// --- C: a command defined by one formula and the next of one reply ---

test("C1: a redefinition between two formulas of one reply holds from the formula that makes it, and a refused one changes nothing", () => {
    const draw = typesetter();
    assert.equal(text(draw("\\def\\a{1}\\a", false)), "1");
    assert.equal(text(draw("\\renewcommand{\\a}{2}\\a", false)), "2");
    assert.equal(text(draw("\\a", false)), "2");
    assert.equal(draw("\\renewcommand{\\a}{3}\\nosuch", false), null, "control: the redefinition is in a formula that fails");
    assert.equal(text(draw("\\a", false)), "2", "the refused formula's redefinition did not take");
    const html = markdown("$$\\def\\b{1}\\b$$\n\n$$\\renewcommand{\\b}{2}\\b$$\n\n$$\\b$$", { math: true });
    assert.equal(html.split('class="katex"').length - 1, 3, "all three formulas are drawn");
    assert.equal(html.includes("tex-source"), false);
    assert.equal(text(typesetter()("\\a", false)), null, "another text has none of these commands");
    assert.ok(markdown("$\\b$", { math: true }).includes("tex-source"), "nor does a later text");
});

test("C2: a KaTeX builtin redefined holds for later formulas of that text only", () => {
    const draw = typesetter();
    assert.equal(text(draw("\\renewcommand{\\frac}[2]{#1/#2}", false)), "");
    assert.equal(text(draw("\\frac{1}{2}", false)), "1/2");
    assert.notEqual(text(typesetter()("\\frac{1}{2}", false)), "1/2", "the next text has KaTeX's own \\frac");
});

test("C3: the count's start command cannot be defined again, nor reached through a body, and the token bound holds after every attempt", () => {
    const START = Object.keys(DEFINERS).find((k) => k.startsWith("\\wml@"));
    assert.ok(START && Object.hasOwn(DEFINERS, START), "control: the count registers its start command");
    const attempts = [
        `\\renewcommand{${START}}{}`, `\\renewcommand${START}{}`, `\\newcommand{${START}}{}`, `\\newcommand*{${START}}{}`,
        `\\providecommand{${START}}{}`, `\\def${START}{}`, `\\def${START}#1{}`, `\\DeclareMathOperator{${START}}{}`, `\\DeclareMathOperator*{${START}}{x}`,
        `\\def\\out{\\def${START}{x}}\\out`, `\\let${START}\\a`, `\\edef${START}{x}`, `\\gdef${START}{x}`, `\\xdef${START}{x}`,
    ];
    const past = writes(FORMULA_MAX_TOKENS + 1);
    for (const tex of attempts) {
        assert.equal(typeset(tex, false), null, tex);
        const draw = typesetter();
        assert.equal(draw(tex, false), null, tex);
        assert.equal(draw(past, false), null, `the token bound held after ${tex}`);
        assert.ok(draw("x", false), `the text after ${tex} draws`);
    }
    assert.ok(typeset(`${START} x`, false), "control: the start command itself is a command a formula may write");
    assert.equal(typeset(`\\def\\a{${START}}\\a ${past}`, false), null, "reached through a body, the over-bound formula is still refused");
    assert.ok(typeset(`\\def\\a{${START}}\\a x`, false), "control: through a body, a small formula draws");
});

test("C4: DeclareMathOperator's body defines nothing and is counted, and its name holds for the text's later formulas only", () => {
    const op = (src, display) => katex.renderToString(src, { displayMode: display, output: "html", trust: false, throwOnError: true, errorColor: "#c0dead", maxExpand: 1000, maxSize: 50, macros: {} });
    assert.equal(typeset("\\DeclareMathOperator{\\Tr}{Tr}\\Tr A", true), op("\\operatorname{Tr} A", true));
    assert.equal(typeset("\\DeclareMathOperator*{\\am}{arg\\,min}\\am_x f", true), op("\\operatorname*{arg\\,min}_x f", true));
    for (const tex of ["\\DeclareMathOperator{\\a}{\\def\\b{x}}\\a", "\\DeclareMathOperator{\\a}{\\newcommand{\\b}{x}}\\a", "\\DeclareMathOperator{\\a}{\\let\\b\\c}\\a", "\\DeclareMathOperator{\\a}{\\gdef\\b{x}}\\a", "\\DeclareMathOperator{\\a}{\\a}\\a"])
        assert.equal(typeset(tex, false), null, tex);
    const draw = typesetter();
    assert.equal(draw("\\DeclareMathOperator{\\A}{\\def\\b{x}}\\A", false), null);
    assert.equal(draw("\\A", false), null, "the refused operator defined its name");
    // A body that expands past the token bound shows its source; emptied, the same uses draw.
    const uses = (body, n) => `\\def\\w{${"\\,".repeat(15)}}\\DeclareMathOperator{\\A}{${body}}${"\\A".repeat(n)}`;
    assert.ok(typeset(uses("\\w", 30), false), "control: 30 uses fit");
    assert.equal(typeset(uses("\\w", 40), false), null, "the body's expansion is counted");
    assert.ok(typeset(uses("", 40), false), "control: without the body's expansion, 40 uses draw");
    assert.ok(typeset(uses("a", 40), false), "control: a body writing one letter draws at 40 uses");
    const d = typesetter();
    assert.ok(d("\\DeclareMathOperator{\\Tr}{Tr}", false));
    assert.ok(d("\\Tr A", false), "the name holds for the text's later formulas");
    assert.equal(typesetter()("\\Tr A", false), null, "and for no other text");
});

// --- S: a source that is not typeset is text ---

const HOSTILE = "\\gdef\\a{</code></pre><script>alert(1)</script>} **b** [e](https://evil.example) `d` <img src=x onerror=y> & \"q\" 'r'";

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
    const beside = markdown(`say $$\\gdef\\a{x}$$ end`, { math: true });
    assert.equal(beside, `<p>say <code class="tex-source">$$\\gdef\\a{x}$$</code> end</p>`);
    const table = markdown("| a | b |\n|---|---|\n| $$\\gdef\\a{x}$$ | 1 |", { math: true });
    assert.ok(!table.includes("<pre") && table.includes('<code class="tex-source">$$\\gdef\\a{x}$$</code>'));
});

test("S3: a formula inside a refused source is source too, and a drawn formula's placeholder spelled in a refused source is not filled in", () => {
    const inline = markdown("\\( \\gdef\\a{x} $$<b>y</b>$$ \\)", { math: true });
    assert.equal(inline, `<p><code class="tex-source">\\( \\gdef\\a{x} $$&lt;b&gt;y&lt;/b&gt;$$ \\)</code></p>`);
    assert.ok(!inline.includes("<b>") && !inline.includes("katex"));
    const display = markdown("say $$\\gdef\\a{$y^2$}$$", { math: true });
    assert.equal(display, `<p>say <code class="tex-source">$$\\gdef\\a{$y^2$}$$</code></p>`);
    assert.ok(!display.includes("katex"), "the single-dollar formula inside the source was drawn");
    const drawn = markdown("$x^2$ then $$\\gdef\\a{@@MATH0@@}$$", { math: true });
    assert.equal(drawn.split('class="katex"').length - 1, 1, "one drawn formula");
    assert.ok(drawn.includes('<code class="tex-source">$$\\gdef\\a{@@MATH0@@}$$</code>'), "the literal placeholder stayed text");
});

test("S4: a refused source that spells one of our code placeholders stands as written, not as another block's HTML", () => {
    // In a sentence the source is put back before our code blocks are restored, so a literal @@CODEn@@ is read as one.
    assert.equal(markdown("say $\\gdef\\a{@@CODE0@@}$ end", { math: true }),
        `<p>say <code class="tex-source">$\\gdef\\a{@@CODE0@@}$</code> end</p>`, "no block: the placeholder became undefined");
    const withFence = markdown("```js\nlet a = 1;\n```\n\nsay $\\gdef\\a{@@CODE0@@}$ end", { math: true });
    assert.ok(!/class="tex-source">\$\\gdef\\a\{<pre/.test(withFence), `a block's HTML was put inside the source: ${withFence.slice(-260)}`);
    assert.ok(withFence.includes('<code class="tex-source">$\\gdef\\a{@@CODE0@@}$</code>'), "the literal placeholder stayed text");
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
