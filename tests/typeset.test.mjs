// typeset.test.mjs — which formulas are typeset (src/sidebar/typeset.ts), and what stands where one is not
// (`markdown`, src/sidebar/format.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import katex from "katex";
import { JSDOM } from "jsdom";

const { typeset, typesetter, onlyDrawn, DEFINING, DEFINERS, FORMULA_MAX_CHARS, FORMULA_MAX_TOKENS, FORMULA_HTML_CHARS, FORMULA_DEPTH, MESSAGE_FORMULA_CHARS, MESSAGE_FORMULA_TOKENS, MESSAGE_HTML_CHARS } = await import("../src/sidebar/typeset.ts");
const { markdown } = await import("../src/sidebar/format.ts");
const { setAsideTokens } = await import("../src/sidebar/transcript/streaming-md.tsx");
const { closeStreaming } = await import("../src/sidebar/transcript/stream-close.ts");

const KATEX_SRC = fs.readFileSync(new URL("../node_modules/katex/dist/katex.mjs", import.meta.url), "utf8");
/** Every command name KaTeX's source spells. */
const COMMANDS = [...new Set([...KATEX_SRC.matchAll(/["'](\\\\[a-zA-Z@]+)["']/g)].map((m) => m[1].slice(1)))];
/** KaTeX as the renderer called it before the module, refusing what it does not know. */
const drawn = (tex) => { try { return katex.renderToString(tex, { displayMode: false, output: "html", throwOnError: true, strict: "ignore", errorColor: "#c0dead" }); } catch { return null; } };

// --- one caller ---

test("typeset.ts is the only source file that imports KaTeX", () => {
    const callers = [];
    for (const root of ["src", "mobile"]) for (const f of fs.readdirSync(new URL(`../${root}`, import.meta.url), { recursive: true })) {
        if (/node_modules/.test(f) || !/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(f) || /\.gen\.ts$/.test(f)) continue;
        if (/(?:from|import|require)\s*\(?\s*["']katex(?:\/(?!dist\/katex\.min\.css)[^"']*)?["']/.test(fs.readFileSync(path.join(root, f), "utf8"))) callers.push(path.join(root, f));
    }
    assert.deepEqual(callers, ["src/sidebar/typeset.ts"]);
});

/** The defining commands of KaTeX's that are counted, so a formula may use them. */
const COUNTED = Object.keys(DEFINERS).map((c) => c.slice(1)).filter((c) => COMMANDS.includes(`\\${c}`));

// --- a formula is typeset while it stays within fixed limits of length and expansion ---

test("ENUMERATED: the defining commands, counted and refused, are the ones KaTeX has", () => {
    assert.ok(COMMANDS.length > 800, `control: ${COMMANDS.length} commands read`);
    const uses = (c) => [`${c}\\zz{x}\\zz`, `${c}\\zz=x\\zz`, `${c}\\zz xy\\zz`, `${c}\\def\\zz{x}\\zz`];
    // `\zz` is no command of KaTeX's, so a formula using it is drawn only where the command before gave it a meaning.
    assert.equal(drawn("\\zz"), null, "control");
    const found = COMMANDS.filter((c) => c !== "\\verb" && uses(c).slice(0, 3).some((t) => /x/.test((drawn(t) ?? "").replace(/<[^>]*>/g, ""))));
    const prefixes = COMMANDS.filter((c) => !found.includes(c) && KATEX_SRC.includes(`"\\${c}"`) && /^\\(global|long|outer|protected)$/.test(c));
    // renewcommand takes only a name that has a meaning.
    assert.ok(drawn("\\renewcommand\\alpha{x}\\alpha"));
    assert.deepEqual([...new Set([...found, ...prefixes, "\\renewcommand"])].map((c) => c.slice(1)).sort(), [...DEFINING, ...COUNTED].sort());
});

test("a formula with a defining command that is not counted is not typeset, wherever the command stands; a line break before the word is no command", () => {
    for (const c of DEFINING) for (const t of [`\\${c}\\a{x}\\a`, `x + \\${c} \\a{x}`, `{\\${c}\\alpha{x}}`]) assert.equal(typeset(t, false), null, t);
    assert.ok(typeset("\\begin{matrix}a\\\\let\\end{matrix}", true), "a line break and the letters let");
    assert.ok(typeset("\\Delta + \\leftarrow", false));
});

test("ENUMERATED: a formula with \\verb in it and a defining command that is not counted is not typeset, whatever \\verb's delimiter; one without is", () => {
    for (const verb of ["\\verb", "\\verb*"]) {
        for (const tex of [`${verb}\\x\\\\gdef\\a{ZQ}\\a`, `x %${verb}\n\\gdef\\a{ZQ}\\a\n`, `${verb}|x|\\gdef\\a{ZQ}\\a`, `${verb}\\x\\\\\\gdef\\a{ZQ}\\a`]) assert.equal(typeset(tex, false), null, JSON.stringify(tex));
        assert.ok(typeset(`${verb}|x|`, false), `${verb} alone`);
    }
});

test("a formula is typeset up to the length, and one character past it is not", () => {
    const of = (n) => `\\text{${"x".repeat(n - 7)}}`;
    assert.ok(typeset(of(FORMULA_MAX_CHARS), false));
    assert.equal(typeset(of(FORMULA_MAX_CHARS + 1), false), null);
    assert.ok(typeset(`  ${of(FORMULA_MAX_CHARS)}  `, false), "the space around it does not count");
});

test("one KaTeX does not take whole is not typeset: no parse, a refused command, nested too deep", () => {
    for (const t of ["\\frac{1}", "x^", "\\nosuch", "}", "\\href{https://a.example}{x}", "\\url{https://a.example}", "\\includegraphics{a.png}", "\\htmlId{a}{x}", "\\htmlClass{a}{x}", "\\htmlStyle{color:red}{x}", "\\htmlData{a=b}{x}", "x + \\text{\\url{a}}", "{".repeat(FORMULA_MAX_CHARS / 2)])
        assert.equal(typeset(t, true), null, t.slice(0, 60));
});

test("a size a formula asks for is held to 50 em", () => {
    const html = typeset("\\rule{9999em}{9999em}", true);
    const sizes = [...html.matchAll(/(\d+(?:\.\d+)?)em/g)].map((m) => +m[1]);
    assert.ok(sizes.length && Math.max(...sizes) <= 50, String(sizes));
});

test("ENUMERATED: every formula of one KaTeX command that KaTeX draws is typeset, as KaTeX draws it", () => {
    let n = 0;
    for (const c of COMMANDS) for (const t of [`${c}`, `${c} x`, `${c}{x}`, `${c}{x}{y}`, `a${c}{x}^2_i`]) {
        const html = drawn(t);
        if (html === null || html.includes("#c0dead") || DEFINING.has(c.slice(1)) || COUNTED.includes(c.slice(1))) continue;
        n++;
        assert.equal(typeset(t, false), html, t);
    }
    assert.ok(n > 2000, `control: ${n} drawn`);
});

test("only what KaTeX draws passes: another element, attribute or an address in a style does not", () => {
    assert.ok(onlyDrawn(katex.renderToString("\\sqrt{\\vec{x}}\\cancel{y}\\text{a<b \"c\"}", { output: "html" })));
    for (const h of ["<img src=x>", "<a href='x'>x</a>", "<span onclick=\"x\">x</span>", "<span id=\"x\">x</span>", "<span style=\"background:url(x)\">x</span>", "<span style=\"width:expression(x)\">x</span>", "<span", "a < b", "<script>x</script>", "<svg><use href=\"#x\"/></svg>"])
        assert.equal(onlyDrawn(h), false, h);
});

// --- a formula's own commands ---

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

test("ENUMERATED: a formula that defines commands is drawn as KaTeX draws it", () => {
    for (const tex of ["\\newcommand{\\RR}{\\mathbb{R}} x \\in \\RR^n", "\\newcommand\\RR{\\mathbb{R}}\\RR", "\\newcommand{\\norm}[1]{\\left\\lVert #1 \\right\\rVert}\\norm{x+y} \\le \\norm{x}+\\norm{y}",
        "\\newcommand{\\ip}[2]{\\langle #1, #2\\rangle}\\ip{a}{\\ip bc}", "\\renewcommand{\\epsilon}{\\varepsilon}\\epsilon", "\\providecommand{\\zz}{z}\\zz", "\\providecommand{\\alpha}{z}\\alpha",
        "\\def\\d{\\mathrm{d}}\\int f\\,\\d x", "\\def\\p#1#2{\\frac{\\partial #1}{\\partial #2}}\\p fx", "\\def\\out{\\def\\in#1{[#1]}\\in{a}}\\out", "\\def\\a{x}{\\def\\a{y}\\a}\\a",
        "\\def\\nine#1#2#3#4#5#6#7#8#9{#9#8#7#6#5#4#3#2#1}\\nine abcdefghi", "\\def\\a{\\frac}\\a{1}{2}", "\\def\\a{x}\\begin{aligned}\\a&=\\a\\end{aligned}"]) {
        assert.equal(typeset(tex, false), counted(tex).html, tex);
    }
    assert.equal(typeset("\\def\\out{\\def\\in##1{[##1]}\\in{a}}\\out", false), counted("[a]").html, "the parameter of a definition in a body, doubled as LaTeX has it");
    assert.equal(typeset("\\newcommand{\\alpha}{x}\\alpha", false).replace(/<[^>]*>/g, ""), "x", "a name that exists is defined again");
});

test("a definition that is not taken whole shows the source: a default, text between parameters, a parameter out of order or missing, a name that is none", () => {
    for (const tex of ["\\newcommand{\\a}[1][d]{#1}\\a", "\\def\\a#1,{#1}\\a x,", "\\def\\a#2{x}\\a y", "\\def\\a{#1}\\a", "\\newcommand{\\a}[x]{y}\\a", "\\newcommand{ab}{y}", "\\def x{y}x", "\\def\\{{y}", "\\def\\a", "\\newcommand{\\a}", "{\\def\\a{x}}\\a"])
        assert.equal(typeset(tex, false), null, tex);
});

test("ENUMERATED: a formula is drawn up to the bound on tokens and not one past it, by KaTeX's own count of them", () => {
    const shapes = {
        "a body": writes,
        "arguments": (n) => `\\def\\b#1{}\\def\\a#1{\\b{${"#1".repeat(9)}}}${`\\a{${"y".repeat(48)}}`.repeat(Math.floor(n / 435))}z`,
        "a definition in a body": (n) => `\\def\\b#1{}\\def\\a{\\def\\c{\\b{${"x".repeat(40)}}}\\c}${"\\a".repeat(Math.floor(n / 90))}\\b{}z`,
        "KaTeX's own commands": (n) => "\\neq".repeat(Math.floor(n / 40)),
    };
    for (const [what, shape] of Object.entries(shapes)) {
        let fits = 0, past = FORMULA_MAX_TOKENS * 2;
        while (past - fits > 1) { const mid = (fits + past) >> 1; if (counted(shape(mid)).written <= FORMULA_MAX_TOKENS) fits = mid; else past = mid; }
        for (const n of [fits, past]) {
            const tex = shape(n), { html, written } = counted(tex);
            if (tex.length > FORMULA_MAX_CHARS || html.length > FORMULA_HTML_CHARS) { assert.equal(what, "KaTeX's own commands", `control: ${what} meets another bound first`); continue; }
            assert.equal(typeset(tex, false) !== null, written <= FORMULA_MAX_TOKENS, `${what}: ${written} tokens`);
        }
    }
    assert.equal(counted(writes(FORMULA_MAX_TOKENS)).written, FORMULA_MAX_TOKENS, "control: the exact number");
    assert.ok(typeset(writes(FORMULA_MAX_TOKENS), false));
    assert.equal(typeset(writes(FORMULA_MAX_TOKENS + 1), false), null);
});

test("an expansion past the bound is refused before it is written: nothing is copied, and nothing is taken from the text", () => {
    const { flat } = Array.prototype;
    const third = Math.ceil((FORMULA_MAX_TOKENS + 1) / 3), nine = Math.ceil((FORMULA_MAX_TOKENS + 1) / 9);
    for (const tex of [`\\def\\a#1{#1#1#1}\\a{${"x".repeat(third)}}`, `\\def\\a#1{${"#1".repeat(9)}}\\a{${"x".repeat(nine)}}`]) {
        assert.ok(tex.length <= FORMULA_MAX_CHARS, "control");
        const draw = typesetter();
        let most = 0;
        Array.prototype.flat = function (...a) { const r = flat.apply(this, a); most = Math.max(most, r.length); return r; };
        try { assert.equal(draw(tex, false), null); } finally { Array.prototype.flat = flat; }
        assert.equal(most, 0, "tokens copied");
        const full = Array.from({ length: Math.floor(MESSAGE_FORMULA_TOKENS / FORMULA_MAX_TOKENS) }, (_, i) => draw(`${writes(FORMULA_MAX_TOKENS)}${i}`, false) !== null);
        assert.deepEqual(full, full.map(() => true), "the text's tokens are all there");
    }
});

test("ENUMERATED: a command that calls itself, or two that call each other, show the source", () => {
    for (const tex of ["\\def\\a{\\a}\\a", "\\def\\a{x\\a}\\a", "\\def\\a{\\a\\a}\\a", "\\def\\a{\\b}\\def\\b{\\a}\\a", "\\def\\a#1{\\a{#1#1}}\\a x", "\\def\\a{\\def\\a{\\a}\\a}\\a", "\\newcommand{\\frac}{\\frac}\\frac"])
        assert.equal(typeset(tex, false), null, tex);
});

test("a formula drawn in more HTML than its bound, or deeper, shows the source", () => {
    assert.equal(counted(sized(FORMULA_HTML_CHARS)).html.length, FORMULA_HTML_CHARS, "control: the exact size");
    assert.ok(typeset(sized(FORMULA_HTML_CHARS), false));
    assert.equal(typeset(sized(FORMULA_HTML_CHARS + 1), false), null);
    const depth = (html) => { let d = 0, most = 0; for (const [t] of html.matchAll(/<[^>]*>/g)) { if (t[1] === "/") d--; else if (!t.endsWith("/>")) most = Math.max(most, ++d); } return most; };
    const flat = depth(counted("{x}").html) - 1, deep = (n) => `${"{".repeat(n - flat)}x${"}".repeat(n - flat)}`;
    assert.deepEqual([FORMULA_DEPTH, FORMULA_DEPTH + 1].map((n) => depth(counted(deep(n)).html)), [FORMULA_DEPTH, FORMULA_DEPTH + 1], "control: the exact depths");
    assert.ok(typeset(deep(FORMULA_DEPTH), false));
    assert.equal(typeset(deep(FORMULA_DEPTH + 1), false), null);
});

test("a long derivation with the writer's own commands is typeset, and a reply of two", () => {
    const line = (i) => `\\norm{x_{${i}}}^2 &= \\ip{x_{${i}}}{x_{${i}}} + \\ip{Ax}{y} \\le \\frac{1}{N}\\sum_{i=1}^{N} \\E[f(x_i)],\\; x\\in\\RR^n \\\\ `;
    const defs = "\\newcommand{\\RR}{\\mathbb{R}}\\newcommand{\\ip}[2]{\\left\\langle #1, #2\\right\\rangle}\\newcommand{\\norm}[1]{\\left\\lVert #1\\right\\rVert}\\DeclareMathOperator{\\E}{E}";
    const draw = typesetter(), derivation = (head, from) => { let b = ""; for (let i = from; head.length + b.length < FORMULA_MAX_CHARS - 200; i++) b += line(i); return `${head}\\begin{aligned}${b}\\end{aligned}`; };
    assert.ok(draw(derivation(defs, 0), true));
    assert.ok(draw(derivation("", 100), true), "the second uses the first's commands");
});

test("\\DeclareMathOperator, plain and starred, names an operator as KaTeX's \\operatorname sets one; it is counted as a command's body is", () => {
    const text = (html) => html?.replace(/<[^>]*>/g, "") ?? null;
    for (const [tex, as] of [["\\DeclareMathOperator{\\Tr}{Tr}\\Tr A", "\\operatorname{Tr} A"], ["\\DeclareMathOperator\\Tr{Tr}\\Tr A", "\\operatorname{Tr} A"], ["\\DeclareMathOperator*{\\am}{arg\\,min}\\am_x f", "\\operatorname*{arg\\,min}_x f"],
        ["\\DeclareMathOperator{\\sin}{Sin}\\sin x", "\\operatorname{Sin} x"], ["\\DeclareMathOperator{\\a}{A}\\DeclareMathOperator{\\a}{B}\\a", "\\operatorname{B}"]])
        assert.equal(typeset(tex, true), katex.renderToString(as, { output: "html", displayMode: true }), tex);
    for (const tex of ["\\DeclareMathOperator{\\a}{\\a}\\a", "\\DeclareMathOperator{\\a}{x\\a}\\a", "\\DeclareMathOperator{\\a}", "\\DeclareMathOperator{ab}{x}", ...Object.keys(DEFINERS).map((c) => `\\DeclareMathOperator{\\a}{${c}\\b{x}}`)]) assert.equal(typeset(tex, false), null, tex);
    const big = Math.ceil(FORMULA_MAX_TOKENS / 9);
    assert.equal(typeset(`\\def\\w#1{${"#1".repeat(9)}}\\DeclareMathOperator{\\a}{\\w{${"x".repeat(big)}}}\\a`, false), null, "over the total");
    const draw = typesetter();
    assert.deepEqual(["\\DeclareMathOperator{\\Tr}{Tr}", "\\Tr"].map((t) => text(draw(t, false))), ["", "Tr"], "it holds for the text's later formulas");
    assert.equal(typesetter()("\\Tr", false), null);
});

// --- one text's formulas together ---

/** A formula of 1,000 characters that is drawn small, so a text of them meets the bound on characters first. */
const LONG_TEXT = `\\text{${"x".repeat(993)}}`;

test("a text's formulas are typeset until their characters add up to the bound, and the ones after show their source", () => {
    const f = LONG_TEXT, fits = MESSAGE_FORMULA_CHARS / f.length;
    const draw = typesetter();
    assert.deepEqual(Array.from({ length: fits + 2 }, () => draw(f, false) !== null), [...Array(fits).fill(true), false, false]);
    assert.equal(typesetter()("x".repeat(FORMULA_MAX_CHARS + 1), false), null);
    const html = markdown(Array(fits + 2).fill(`$${f}$`).join("\n\n"), { math: true });
    assert.equal(html.split('class="katex"').length - 1, fits);
    assert.equal(html.split(`<p><code class="tex-source">$${f}$</code></p>`).length - 1, 2);
    assert.ok(markdown(`$${f}$`, { math: true }).includes("katex"), "the next text has its own");
});

test("a text's bounds are met exactly, and one more is past each", () => {
    const text = (n) => `\\text{${"x".repeat(n - 7)}}`;
    const cases = { characters: [text, FORMULA_MAX_CHARS, MESSAGE_FORMULA_CHARS], tokens: [writes, FORMULA_MAX_TOKENS, MESSAGE_FORMULA_TOKENS], HTML: [sized, FORMULA_HTML_CHARS, MESSAGE_HTML_CHARS] };
    for (const [what, [of, each, all]] of Object.entries(cases)) for (const more of [0, 1]) {
        const draw = typesetter(), first = Math.floor(each / 2);
        let left = all;
        for (; left > first; left -= first) assert.ok(draw(of(first), false), `control: ${what}`);
        assert.equal(draw(of(left + more), false) !== null, more === 0, `${what}: ${left + more} with ${left} left`);
    }
});

test("a formula that shows its source is charged what it wrote: many just past the HTML bound write no more than the text's tokens, and the last ones none", () => {
    const { flat } = Array.prototype, draw = typesetter(), written = [];
    // Each differs, so none is one drawn before.
    const over = (i) => `\\def\\a#1{${"#1".repeat(8)}}\\begin{smallmatrix}\\a{${"&".repeat(480)}}\\end{smallmatrix}${i}`;
    assert.ok(counted(over(0)).html.length > FORMULA_HTML_CHARS && counted(over(0)).written < FORMULA_MAX_TOKENS, "control");
    const n = Math.floor(MESSAGE_FORMULA_CHARS / over(10).length);
    for (let i = 0; i < n; i++) {
        let copied = 0;
        Array.prototype.flat = function (...a) { const r = flat.apply(this, a); copied += r.length; return r; };
        try { assert.equal(draw(over(i), false), null); } finally { Array.prototype.flat = flat; }
        written.push(copied);
    }
    const all = written.reduce((a, b) => a + b, 0), fits = Math.floor(MESSAGE_FORMULA_TOKENS / counted(over(0)).written);
    assert.ok(n > fits + 5, `control: ${n} formulas, ${fits} of them within the tokens`);
    assert.ok(all > 0 && all <= MESSAGE_FORMULA_TOKENS, `${all} tokens`);
    assert.deepEqual(written.slice(fits), written.slice(fits).map(() => 0));
});

test("a formula past the length takes nothing from the ones after it", () => {
    const html = markdown(`$${"x".repeat(MESSAGE_FORMULA_CHARS)}$ and $a^2$`, { math: true });
    assert.equal(html.split('class="katex"').length - 1, 1);
});

/** A row of `n` matrix cells: a short source that is drawn large. */
const cells = (n) => `\\begin{smallmatrix}${"&".repeat(n)}\\end{smallmatrix}`;

test("a text's formulas are typeset while their HTML fits its bound; one that does not fit shows its source and takes nothing", () => {
    const f = cells(200), size = typeset(f, false).length, fits = Math.floor(MESSAGE_HTML_CHARS / size), n = fits + 2;
    assert.ok(fits >= 1 && f.length * n < MESSAGE_FORMULA_CHARS, "control: the characters of the source do not bound it");
    const html = markdown(Array(n).fill(`$${f}$`).join("\n\n") + "\n\nand $a^2$", { math: true });
    assert.equal(html.split('class="katex"').length - 1, fits + 1, "those that fit, and the small one at the end");
    assert.equal(html.split('class="tex-source"').length - 1, 2);
});

test("ENUMERATED: a formula that is drawn stays drawn as the text grows, whichever delimiter comes after it", () => {
    const wrap = { "$": (t) => `$${t}$`, "\\(": (t) => `\\(${t}\\)`, "$$": (t) => `$$${t}$$`, "\\[": (t) => `\\[${t}\\]` };
    const byHtml = cells(200), byChars = LONG_TEXT;
    for (const f of [byHtml, byChars]) {
        const fits = Math.min(Math.floor(MESSAGE_HTML_CHARS / typeset(f, true).length), Math.floor(MESSAGE_FORMULA_CHARS / f.length));
        for (const [first, a] of Object.entries(wrap)) for (const [then, b] of Object.entries(wrap)) {
            const drawn = (n) => [...markdown([...Array(fits).fill(a(f)), ...Array(n).fill(b(f))].join("\n\n"), { math: true }).matchAll(/class="(?:code )?(katex|tex-source)"/g)].map((m) => m[1]);
            assert.deepEqual(drawn(0), Array(fits).fill("katex"), `control: ${first}`);
            assert.deepEqual(drawn(2), [...Array(fits).fill("katex"), "tex-source", "tex-source"], `${first} then ${then}`);
        }
    }
});

test("a command holds for the later formulas of its text, redefined from where it is redefined, and for no other text", () => {
    const text = (html) => html?.replace(/<[^>]*>/g, "") ?? null, draw = typesetter();
    assert.deepEqual(["\\a", "\\def\\a{p}\\a", "\\a", "{\\def\\a{q}\\a}", "\\a", "\\newcommand{\\a}{r}\\a", "\\a"].map((t) => text(draw(t, false))), [null, "p", "p", "q", "p", "r", "r"]);
    assert.equal(typesetter()("\\a", false), null);
    assert.equal(typeset("\\a", false), null);
    const html = markdown("Let $\\newcommand{\\RR}{\\mathbb{R}}$ and\n\n$$x \\in \\RR^n$$", { math: true });
    assert.equal(html.includes("tex-source"), false, html);
    assert.ok(markdown("$\\RR$", { math: true }).includes("tex-source"), "the next text");
});

test("a formula that shows its source defines nothing", () => {
    for (const tex of ["\\def\\a{x}\\nosuch", "\\def\\a{x}\\frac{1}", `\\def\\a{x}${writes(FORMULA_MAX_TOKENS + 1)}`,
        `\\def\\a{x}\\begin{smallmatrix}${"&".repeat(FORMULA_MAX_CHARS / 2)}\\end{smallmatrix}`, `\\def\\a{x}${"\\sqrt{".repeat(250)}x${"}".repeat(250)}`]) {
        const draw = typesetter();
        assert.equal(draw(tex, false), null);
        assert.equal(draw("\\a", false), null, tex.slice(0, 40));
    }
});

test("a formula that is drawn, and does not fit in what is left of the text's HTML, defines nothing", () => {
    const draw = typesetter(), f = cells(200), size = typeset(f, false).length;
    let left = MESSAGE_HTML_CHARS;
    for (; left >= size; left -= size) assert.ok(draw(f, false), "control");
    const tex = `\\def\\a{x}${f}`;
    assert.ok(typeset(tex, false)?.length > left, "control: drawn by itself, and larger than what is left");
    assert.equal(draw(tex, false), null);
    assert.equal(draw("\\a", false), null);
    assert.ok(draw("x", false), "control: there is room for the command's formula");
});

test("a text's formulas are typeset while their tokens fit its bound; one that does not fit shows its source, and a plain one after it is drawn", () => {
    const f = writes(FORMULA_MAX_TOKENS), fits = Math.floor(MESSAGE_FORMULA_TOKENS / FORMULA_MAX_TOKENS), draw = typesetter();
    assert.ok(f.length * (fits + 1) < MESSAGE_FORMULA_CHARS, "control: the characters of the source do not bound it");
    assert.deepEqual(Array.from({ length: fits + 1 }, () => draw(f, false) !== null), [...Array(fits).fill(true), false]);
    assert.ok(draw("a^2", false));
    assert.ok(typesetter()(f, false), "the next text has its own");
    // In a group a formula leaves no command behind, so each of these is asked for under the same ones.
    const kept = `{${f}}1`, fresh = `{${f}}2`, again = typesetter();
    assert.deepEqual(Array.from({ length: fits + 1 }, () => again(kept, false) !== null), [...Array(fits).fill(true), false], "one drawn before counts too");
    assert.equal(again(fresh, false), null);
    assert.ok(typesetter()(fresh, false), "that refusal was the other text's");
});

test("ENUMERATED: no name the count registers is defined again or given another name, by any defining command, and writing one gains nothing", () => {
    const names = Object.keys(DEFINERS), past = writes(FORMULA_MAX_TOKENS + 1);
    assert.ok(names.length >= 6, "control");
    const ways = [...DEFINING, ...COUNTED, "DeclareMathOperator"].flatMap((c) => [(n) => `\\${c}${n}{x}`, (n) => `\\${c}{${n}}{x}`, (n) => `\\${c} ${n} x`, (n) => `\\${c}${n}=x`, (n) => `{\\${c}${n}{x}}`]);
    ways.push((n) => `\\let\\zz${n}\\zz`, (n) => `\\futurelet\\zz\\zz${n}`, (n) => `\\global\\let\\zz=${n}`, (n) => `\\global\\def${n}{x}`, (n) => `\\def\\zz{\\def${n}{x}}\\zz`, (n) => `\\DeclareMathOperator*{${n}}{x}`);
    for (const name of names) {
        for (const way of ways) {
            const tex = way(name), draw = typesetter();
            assert.equal(draw(tex, false), null, tex);
            assert.equal(draw(past, false), null, `after ${tex}`);
        }
        for (const tex of [name, `x${name}`, `${name.repeat(20)}x`, `${name} ${past}`, `\\def\\zz{${name}}\\zz ${past}`, `x{${name}}${past}`]) {
            const draw = typesetter();
            draw(tex, false);
            assert.equal(draw(past, false), null, `after ${tex.slice(0, 60)}`);
            if (tex.includes(past)) assert.equal(typeset(tex, false), null, tex.slice(0, 60));
        }
    }
});

// --- a formula inside a sentence that is wider than it ---

test("each unbreakable piece of a formula in a sentence is in a box of its own, and nothing else of it changes; one on its own lines has none", () => {
    const wide = `\\left(${Array.from({ length: 40 }, (_, i) => `x_{${i}}`).join("+")}\\right)`;
    for (const tex of ["x", "a+b=c", wide, `f(x)=${wide}+1`, "a\\\\b+c", "\\sqrt{\\frac{a}{b}}+\\widehat{xyz}", "\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}=\\underbrace{a+b}_{n}", "\\text{if $x>0$}", "",
        "x\\!y", "\\int\\!\\!\\int f\\,dx", "x\\!\\cdot\\!y", "a\\negthinspace b", "a\\negmedspace b", "a\\negthickspace b", "a\\kern-.2em b", "a=\\!b", "a\\!=\\!b", "\\!x+y", "a\\!\\allowbreak\\!b", "a\\mkern-3mu+\\mskip-3mu b"]) {
        const plain = typeset(tex, false), html = typesetter()(tex, false), n = plain.split('<span class="katex-base">').length - 1;
        const box = html.split('<span class="tex-piece"><span class="katex-base">').length - 1;
        assert.equal(box, n, tex);
        const doc = new JSDOM(html).window.document;
        for (const el of doc.querySelectorAll(".tex-piece")) { assert.equal(el.children.length, 1, tex); el.replaceWith(el.firstChild); }
        assert.equal(doc.body.innerHTML, new JSDOM(plain).window.document.body.innerHTML, tex);
        assert.equal(typesetter()(tex, true), typeset(tex, true), tex);
    }
});

// guards: src/sidebar/typeset.ts pieces
test("ENUMERATED: a line break in a sentence's formula moves the next line down or not at all, whichever command stands before it or around it", () => {
    const doc = new JSDOM("").window.document;
    /** Each line break that stands between pieces: its class list, and how far it moves the next line, in em. */
    const breaks = (html) => {
        const el = doc.createElement("div");
        el.innerHTML = html;
        return [...el.querySelectorAll(".katex-newline")].filter((b) => !b.parentElement.closest(".katex-base")).map((b) => ({ classes: b.className, down: parseFloat(b.style.marginTop) || 0 }));
    };
    const forms = [(c, s) => `${c} x\\\\[${s}]y`, (c, s) => `${c}{x\\\\[${s}]y}`, (c, s) => `${c}{x}\\\\[${s}]y`, (c, s) => `${c}{red}x\\\\[${s}]y`, (c, s) => `${c}{red}{x\\\\[${s}]y}`, (c, s) => `\\color{red}${c} x\\\\[${s}]y`];
    const shapes = new Set();
    let up = 0;
    for (const size of ["-9em", "-.5em"]) for (const c of ["", ...COMMANDS]) for (const form of forms) {
        const tex = form(c, size), own = typeset(tex, false);
        if (own === null || !own.includes("katex-newline")) continue;
        const was = breaks(own), is = breaks(typesetter()(tex, false));
        assert.deepEqual(is, was.map((b) => ({ ...b, down: Math.max(0, b.down) })), tex);
        for (const b of was) if (b.down < 0) { up++; shapes.add(b.classes); }
        const down = form(c, "2em"), kept = typeset(down, false);
        if (kept !== null) assert.deepEqual(breaks(typesetter()(down, false)), breaks(kept), down);
        assert.equal(typesetter()(tex, true), typeset(tex, true), `${tex} on its own lines`);
    }
    assert.ok(up > 0 && shapes.size > 1, `KaTeX's own breaks that move up: ${up}, in ${shapes.size} shapes`);
});

// --- the source stands as it was written ---

test("ENUMERATED: in each delimiter, the source of a formula that is not typeset stands as code, delimiters included, read by no later pass", () => {
    const tex = "\\gdef\\a{x} **b** _c_ `d` [e](https://a.example) <img src=x onerror=y> &amp; https://b.example";
    const text = tex.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    for (const [o, c] of [["$$", "$$"], ["\\[", "\\]"], ["\\(", "\\)"], ["$", "$"]])
        assert.equal(markdown(`say ${o}${tex}${c} end`, { math: true }), `<p>say <code class="tex-source">${o}${text}${c}</code> end</p>`, o);
    for (const [o, c] of [["$$", "$$"], ["\\[", "\\]"]]) {
        const block = `<pre class="code tex-source"><code class="hljs">${o}\n${text}\n${c}</code></pre>`;
        assert.ok(markdown(`say\n\n  ${o}\n${tex}\n${c} \n\nend`, { math: true }).includes(block), `${o} on its own lines is a code block`);
        assert.equal(markdown(`| a | b |\n|---|---|\n| ${o}\\gdef\\a{x}${c} | 1 |`, { math: true }).includes("<pre"), false, `${o} in a table cell stays in it`);
    }
});

test("ENUMERATED: a display formula that is not typeset is a block when only white space shares its line, and stands in the line otherwise", () => {
    const f = "$$\\gdef\\a{x}$$";
    for (const before of ["", "  ", "\t", "text\n", "text\n  ", "text ", "text"]) {
        for (const after of ["", "  ", "\t", "\ntext", "  \ntext", " text", "text"]) {
            const block = !before.split("\n").at(-1).trim() && !after.split("\n")[0].trim();
            assert.equal(markdown(before + f + after, { math: true }).includes("<pre"), block, JSON.stringify([before, after]));
        }
    }
});

test("a line of display formulas past the text's bound is read in proportion to its length: twice the text copies about twice the characters", () => {
    const { slice, split } = String.prototype;
    const copied = (n) => {
        const text = "$$a$$ ".repeat(n);
        let chars = 0;
        String.prototype.slice = function (...a) { const r = slice.apply(this, a); chars += r.length; return r; };
        String.prototype.split = function (...a) { chars += this.length; return split.apply(this, a); };
        try { markdown(text, { math: true }); } finally { Object.assign(String.prototype, { slice, split }); }
        return chars;
    };
    const one = copied(6000), two = copied(12000);
    assert.ok(two < one * 2.5, `${one} characters copied for the text, ${two} for twice the text`);
});

test("a formula inside a source that is not typeset is source too, and no placeholder shows", () => {
    const html = markdown("\\( \\gdef\\a{x} $$y$$ \\)", { math: true });
    assert.equal(html, "<p><code class=\"tex-source\">\\( \\gdef\\a{x} $$y$$ \\)</code></p>");
});

test("a fence inside a formula that is not typeset is its source, and no placeholder shows", () => {
    const text = "$$\n\\gdef\\a{x}\n```js\nlet a = 1;\n```\n$$";
    const html = markdown(text, { math: true });
    assert.ok(!/@@|undefined/.test(html), html);
    assert.ok(html.includes("```js\nlet a = 1;\n```"), html);
    assert.equal(html.split("<pre").length - 1, 1, html);
});

// --- no text names a placeholder ---

test("ENUMERATED: text that spells a placeholder stays text, wherever it stands", () => {
    const set = "```js\nlet a = 1;\n```\n\n`code` and $x^2$ and [l](https://a.example/b)\n\n", rest = markdown(set, { math: true });
    const visible = (html) => html.replace(/<[^>]*>/g, "");
    for (const kind of ["CODE", "MATH", "IS"]) for (const n of [0, 1, 2]) {
        const p = `@@${kind}${n}@@`;
        for (const [what, t] of [["prose", `say ${p} end`], ["bold", `**${p}**`], ["code", `\`${p}\``], ["a label", `[${p}](https://a.example/c)`], ["an address", `[c](https://a.example/${p})`],
            ["a heading", `# ${p}`], ["an item", `- ${p}`], ["a quote", `> ${p}`], ["a cell", `| a |\n|---|\n| ${p} |`], ["a fence", `\`\`\`text\n${p}\n\`\`\``], ["a formula that is drawn", `$\\text{${p}}$`], ["one that is not", `$\\gdef\\a{${p}}$`]]) {
            const html = markdown(set + t, { math: true });
            assert.ok(html.startsWith(rest), `${what}: ${p}`);
            const own = html.slice(rest.length);
            assert.ok((what === "an address" ? own : visible(own)).includes(p), `${what}: ${own}`);
            assert.ok(!/undefined|let a|code/.test(visible(own)), `${what}: ${own}`);
        }
    }
    for (const kind of ["CODE", "MATH", "IS"]) assert.match(visible(markdown(`\`k\` $x$${kind}0$y$`, { math: true })), new RegExp(`^k x${kind}0y$`), `${kind} between two formulas`);
});

test("the number a rendering starts from is chosen again while the text holds it", (t) => {
    const draws = [5, 5, 7], lead = (n) => String(1e9 + n);
    const random = t.mock.method(crypto, "getRandomValues", (a) => { a[0] = draws.shift(); return a; });
    const spelled = `@@CODE${lead(5)}000000@@`, html = markdown(`say ${spelled}\n\n\`\`\`js\nlet a = 1;\n\`\`\``);
    assert.equal(random.mock.callCount(), 3);
    assert.ok(html.startsWith(`<p>say ${spelled}</p>`), html);
    assert.equal(html.split("<pre").length - 1, 1, "the fence stands once, in its own place");
    draws.push(5, 7);
    const { md, restore } = setAsideTokens(`say @@TOK${lead(5)}000000@@ and ![a](@tool:abc1234:out)`, undefined, true);
    assert.ok(md.includes(`@@TOK${lead(7)}000000@@`), md);
    assert.ok(restore(md).startsWith(`say @@TOK${lead(5)}000000@@ and <span`), restore(md));
});

test("text that spells a citation's placeholder stays text while a reply streams", () => {
    for (const live of [true, false]) {
        const { md, restore } = setAsideTokens("say @@TOK0@@ and ![a](@tool:abc1234:out)", undefined, live), html = restore(md);
        assert.ok(html.startsWith("say @@TOK0@@ and <span"), html);
    }
    assert.equal(setAsideTokens("@@TOK3@@", undefined, true).restore("@@TOK3@@"), "@@TOK3@@");
});

// --- nothing of one text is found by another, nor by its own next draw ---

test("the same formula under other commands is another drawing", () => {
    const one = typesetter(), two = typesetter();
    one("\\def\\k{1}", false);
    two("\\def\\k{2}", false);
    assert.deepEqual([one, two, one].map((d) => d("\\k", false).replace(/<[^>]*>/g, "")), ["1", "2", "1"]);
});

test("a text drawn again is counted again in full: a formula repeated past a bound shows its source each time", () => {
    const body = "x".repeat(990), big = Array.from({ length: 15 }, (_, i) => `\\def\\r{${body}}${"\\r ".repeat(10)}_${String.fromCharCode(97 + i)}`);
    const all = () => { const draw = typesetter(); return big.map((tex) => draw(tex, false) !== null); };
    const first = all();
    assert.ok(first.includes(true) && first.includes(false), "control: some are drawn and some are past the bound");
    assert.deepEqual(all(), first);
    const same = typesetter(), one = Array.from({ length: 15 }, () => same(big[0], false) !== null);
    assert.deepEqual(one, first, "one formula repeated costs what as many different ones cost");
});

/** KaTeX as this file and as typeset.ts load it: the loader may give each its own copy. */
const COPIES = [...new Set([katex, createRequire(import.meta.url)("katex"), createRequire(import.meta.url)("katex").default])].filter(Boolean);
/** How often `draw` called KaTeX. */
function calls(draw) {
    const was = COPIES.map((k) => k.renderToString);
    let n = 0;
    COPIES.forEach((k, i) => { k.renderToString = (...a) => { n++; return was[i](...a); }; });
    try { draw(); } finally { COPIES.forEach((k, i) => { k.renderToString = was[i]; }); }
    return n;
}

test("nothing drawn is kept: each draw of the same reply calls KaTeX once for every formula, a repeated and a refused one too", () => {
    const text = "one $k_1$, again $k_1$, $$k_2$$ and \\(k_3\\), none $\\nosuch_k$", draw = () => calls(() => markdown(text, { math: true }));
    assert.deepEqual([draw(), draw(), draw()], [5, 5, 5]);
});
