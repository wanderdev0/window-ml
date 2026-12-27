// typeset.test.mjs — which formulas are typeset (src/sidebar/typeset.ts), and what stands where one is not
// (`markdown`, src/sidebar/format.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import katex from "katex";

const { typeset, typesetter, onlyDrawn, DEFINING, FORMULA_MAX_CHARS, MESSAGE_FORMULA_CHARS, MESSAGE_HTML_CHARS, KEPT_FORMULAS } = await import("../src/sidebar/typeset.ts");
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

// --- a formula is typeset only when it is short and defines no command ---

test("ENUMERATED: the defining commands are the ones KaTeX has", () => {
    assert.ok(COMMANDS.length > 800, `control: ${COMMANDS.length} commands read`);
    const uses = (c) => [`${c}\\zz{x}\\zz`, `${c}\\zz=x\\zz`, `${c}\\zz xy\\zz`, `${c}\\def\\zz{x}\\zz`];
    // `\zz` is no command of KaTeX's, so a formula using it is drawn only where the command before gave it a meaning.
    assert.equal(drawn("\\zz"), null, "control");
    const found = COMMANDS.filter((c) => c !== "\\verb" && uses(c).slice(0, 3).some((t) => /x/.test((drawn(t) ?? "").replace(/<[^>]*>/g, ""))));
    const prefixes = COMMANDS.filter((c) => !found.includes(c) && KATEX_SRC.includes(`"\\${c}"`) && /^\\(global|long|outer|protected)$/.test(c));
    // renewcommand takes only a name that has a meaning.
    assert.ok(drawn("\\renewcommand\\alpha{x}\\alpha"));
    assert.deepEqual([...new Set([...found, ...prefixes, "\\renewcommand"])].map((c) => c.slice(1)).sort(), [...DEFINING].sort());
});

test("a formula that defines a command is not typeset, wherever the command stands; a line break before the word is no command", () => {
    for (const c of DEFINING) for (const t of [`\\${c}\\a{x}\\a`, `x + \\${c} \\a{x}`, `{\\${c}\\alpha{x}}`]) assert.equal(typeset(t, false), null, t);
    assert.ok(typeset("\\begin{matrix}a\\\\def\\end{matrix}", true), "a line break and the letters def");
    assert.ok(typeset("\\Delta + \\leftarrow", false));
});

test("ENUMERATED: a formula with \\verb in it that defines a command is not typeset, whatever \\verb's delimiter; one that defines none is", () => {
    for (const verb of ["\\verb", "\\verb*"]) {
        for (const tex of [`${verb}\\x\\\\def\\a{ZQ}\\a`, `x %${verb}\n\\def\\a{ZQ}\\a\n`, `${verb}|x|\\def\\a{ZQ}\\a`, `${verb}\\x\\\\\\def\\a{ZQ}\\a`]) assert.equal(typeset(tex, false), null, JSON.stringify(tex));
        assert.ok(typeset(`${verb}|x|`, false), `${verb} alone`);
    }
});

test("a formula is typeset up to the length, and one character past it is not", () => {
    const of = (n) => "x+".repeat(n).slice(0, n - 1) + "y";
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
        if (html === null || html.includes("#c0dead") || DEFINING.has(c.slice(1))) continue;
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

// --- the source stands as it was written ---

test("ENUMERATED: in each delimiter, the source of a formula that is not typeset stands as code, delimiters included, read by no later pass", () => {
    const tex = "\\def\\a{x} **b** _c_ `d` [e](https://a.example) <img src=x onerror=y> &amp; https://b.example";
    const text = tex.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    for (const [o, c] of [["$$", "$$"], ["\\[", "\\]"], ["\\(", "\\)"], ["$", "$"]])
        assert.equal(markdown(`say ${o}${tex}${c} end`, { math: true }), `<p>say <code class="tex-source">${o}${text}${c}</code> end</p>`, o);
    for (const [o, c] of [["$$", "$$"], ["\\[", "\\]"]]) {
        const block = `<pre class="code tex-source"><code class="hljs">${o}\n${text}\n${c}</code></pre>`;
        assert.ok(markdown(`say\n\n  ${o}\n${tex}\n${c} \n\nend`, { math: true }).includes(block), `${o} on its own lines is a code block`);
        assert.equal(markdown(`| a | b |\n|---|---|\n| ${o}\\def\\a{x}${c} | 1 |`, { math: true }).includes("<pre"), false, `${o} in a table cell stays in it`);
    }
});

test("ENUMERATED: a display formula that is not typeset is a block when only white space shares its line, and stands in the line otherwise", () => {
    const f = "$$\\def\\a{x}$$";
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
    const html = markdown("\\( \\def\\a{x} $$y$$ \\)", { math: true });
    assert.equal(html, "<p><code class=\"tex-source\">\\( \\def\\a{x} $$y$$ \\)</code></p>");
});

test("a fence inside a formula that is not typeset is its source, and no placeholder shows", () => {
    const text = "$$\n\\def\\a{x}\n```js\nlet a = 1;\n```\n$$";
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
            ["a heading", `# ${p}`], ["an item", `- ${p}`], ["a quote", `> ${p}`], ["a cell", `| a |\n|---|\n| ${p} |`], ["a fence", `\`\`\`text\n${p}\n\`\`\``], ["a formula that is drawn", `$\\text{${p}}$`], ["one that is not", `$\\def\\a{${p}}$`]]) {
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

// --- a formula drawn again is not typeset again ---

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

test("a second draw of the same text calls KaTeX zero times, also for a formula it refuses", () => {
    const text = "one $k_1$, $$k_2$$ and \\(k_3\\), none $\\nosuch_k$";
    let first, second;
    assert.equal(calls(() => { first = markdown(text, { math: true }); }), 4, "control");
    assert.equal(calls(() => { second = markdown(text, { math: true }); }), 0);
    assert.equal(second, first);
    assert.equal(calls(() => typeset("k_1", true)), 1, "on a line of its own it is another drawing");
});

test("a streamed reply typesets each formula once", () => {
    const text = Array.from({ length: 20 }, (_, i) => `step ${i}: $s_{${i}}$ holds.`).join("\n\n");
    assert.equal(calls(() => { for (let n = 1; n <= text.length; n++) markdown(closeStreaming(text.slice(0, n)), { math: true }); }), 20);
});

test("the kept formulas are bounded: the longest unused one goes first", () => {
    typeset("b_{first}", false);
    typeset("b_{used}", false);
    for (let i = 0; i < KEPT_FORMULAS - 1; i++) { typeset(`b_{${i}}`, false); if (i % 500 === 0) typeset("b_{used}", false); }
    assert.equal(calls(() => typeset("b_{used}", false)), 0);
    assert.equal(calls(() => typeset("b_{first}", false)), 1);
});
