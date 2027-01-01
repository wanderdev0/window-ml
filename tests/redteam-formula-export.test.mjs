"use strict";
// What a hostile formula, cell value or stored session must NOT get from the export's typeset formula path: no KaTeX
// error text, no markup or request made of formula bytes, no fence break-out, no raw secret, and nothing outside the
// formula's own output changed. docs/dev/export.md; docs/dev/site-access.md.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { Marked } from "marked";
import { NO_GFM, readAsGitHub } from "./gfm-reader.mjs";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below
// The worker's chrome, as much of it as the scrub and the secret registry read (the record path's forStored).
const sync = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test-config-key" };
globalThis.chrome = {
    runtime: { id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p },
    storage: {
        local: { get: async (d) => ({ ...(d ?? {}) }), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => ({ ...(d ?? {}), ...sync }), set: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { listeners: [], addListener(f) { this.listeners.push(f); } },
    },
};
const { _setRegistryForTest } = await import("../src/sw/sw-secret-registry.ts");
const { forStored } = await import("../src/sw/sw-scrub.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");
const { fence, standsInSentence } = await import("../src/sidebar/export/export-text.ts");
const { typeset } = await import("../src/sidebar/typeset.ts");

const CITED = "![](@tool:abc1234:out)";
const LATEX = "![](@tool:abc1234:out | latex)";
const run = (over = {}) => ({ hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok", turns: [], task: "t", steps: [], answers: [], summary: "done", ...over });
const cited = (said, renderOut, result = renderOut?.value ?? "r") => run({ summary: said, steps: [{ step: 1, seq: 1, ts: 1, tool: "python_exec", token: "abc1234", arguments: {}, result, renderOut }] });
/** A cited Latex formula the way a python-out step hands one over (auto-latex). */
const formulaCited = (said, value) => cited(said, { type: "python-out", latex: true, value }, value);
/** What the export writes from the first mark to the last. */
const between = (file) => file.slice(file.indexOf("ZZTOP"), file.lastIndexOf("ZZEND", file.indexOf("raw (as the model")));
/** The print document, with the typesetter's warnings about a formula made of scraps kept out of the test output. */
const inPrint = (s) => { const { warn } = console; console.warn = () => {}; try { return sessionToHtml(s, "run"); } finally { console.warn = warn; } };
const parse = (md) => new JSDOM(new Marked().parse(md)).window.document;
const docOf = (html) => new JSDOM(html).window.document;
/** The JSON export with its export timestamp left out, so two exports of the same session compare byte for byte. */
const jsonOf = (s) => { const j = JSON.parse(serializeSessionJson(s)); assert.ok(typeof j.exportedAt === "string", "control: the JSON export is stamped"); delete j.exportedAt; return JSON.stringify(j); };

// --- a formula the typesetter refuses stays code, and no KaTeX error text reaches either file ---

// guards: src/sidebar/export/export.ts writeAnswer
test("a formula the typesetter refuses is the code block of the value, byte for byte, in both files and no KaTeX error text", () => {
    const nested = (n) => "\\frac{1}{".repeat(n) + "2" + "}".repeat(n);
    const values = [
        "\\frac{", "x$y", "\\gdef\\x{y}\\x", "\\global\\def\\a{1}\\a", "\\xdef\\a{1}\\a", "\\edef\\a{1}\\a",
        "\\let\\a\\b\\a", "\\futurelet\\a\\b\\c", "\\long\\def\\a{1}\\a", "\\input{x}",
        "\\href{https://evil.example/}{x}", "\\url{https://evil.example/}", "\\includegraphics{https://evil.example/p.png}",
        "\\color{red;background:url(https://evil.example/x)}",
        "{".repeat(1000) + "x" + "}".repeat(1000), nested(1000), nested(5000),
    ];
    for (const v of values) {
        const label = JSON.stringify(v.slice(0, 40));
        assert.equal(typeset(v, true), null, `control: the typesetter refuses ${label}`);
        assert.ok(!(standsInSentence(v) && /^[ -~]+$/.test(v)), `control: ${label} is not a plain value`);
        const s = formulaCited(`ZZTOP ${CITED} ZZEND`, v);
        let md, html;
        assert.doesNotThrow(() => { md = serializeSession(s).md; html = inPrint(s); }, `a throw escapes the export for ${label}`);
        assert.ok(md.includes(`\n\n${fence(v, "")}\n\n`), `${label}: the Markdown file writes the value in a plain fence`);
        assert.ok(!/`{3,}math\n/.test(between(md)), `${label}: no math fence is written`);
        const doc = docOf(html);
        assert.equal(doc.querySelectorAll(".katex, .katex-display, .katex-error").length, 0, label);
        assert.ok([...doc.querySelectorAll("pre.code code.hljs")].some((c) => c.textContent === v), `${label}: the print document writes the value as a code block`);
        const err = /katex-error|KaTeX parse error|ParseError|Undefined control sequence|Expected group/;
        assert.ok(!err.test(md), `${label}: error text in the Markdown file`);
        assert.ok(!err.test(html), `${label}: error text in the print document`);
    }
});

// --- what a formula's bytes make in the print document and in the Markdown file ---

/** The elements and attributes KaTeX draws with; anything else in a formula's output is not the typesetter's. */
const OK_TAGS = new Set(["span", "svg", "path", "line"]);
const OK_ATTRS = new Set(["class", "style", "aria-hidden", "xmlns", "width", "height", "viewBox", "preserveAspectRatio", "d", "x1", "x2", "y1", "y2", "stroke-width"]);
/** A drawn formula in the print document: a display block, and inside it only the elements and attributes above. */
function assertDrawnAllowed(doc, label) {
    const root = doc.querySelector(".katex-display");
    assert.ok(root, `${label}: a display formula is in the print document`);
    for (const e of [root, ...root.querySelectorAll("*")]) {
        assert.ok(OK_TAGS.has(e.localName), `${label}: <${e.localName}> in formula output`);
        for (const a of e.attributes) {
            assert.ok(OK_ATTRS.has(a.name), `${label}: ${a.name} on <${e.localName}>`);
            if (a.name === "style") assert.ok(!/url\(|expression\(|\\/.test(a.value), `${label}: style ${a.value}`);
            if (a.name !== "xmlns") assert.ok(!/https?:\/\/|www\./i.test(a.value), `${label}: ${a.name}=${a.value}`);
        }
    }
}

// guards: src/sidebar/typeset.ts onlyDrawn; src/sidebar/export/export.ts htmlSink formula
test("a hostile formula makes no node, attribute or Markdown of its bytes in either file, and a formula goes to neither Markdown reader", () => {
    const HOSTILE = [
        "\\text{\"><img src=x onerror=alert(1)>}",
        "\\text{<script>alert(1)</script>}",
        "\\text{</span><a href=https://evil.example/>x}",
        "\\text{&lt;b&gt;}",
        "\\color{red;background:url(https://evil.example/x)}",
        "x</code>",
        "x<script>alert(1)</script>",
        "@@MATH0@@",
        "**bold**",
        "$x$",
        "\\text{`x`}",
        "\\href{https://evil.example/}{x}",
        "\\url{https://evil.example/}",
        "\\includegraphics{https://evil.example/p.png}",
        "\\htmlStyle{color:red}{x}",
        "\\htmlClass{evil}{x}",
        "\\htmlId{evil}{x}",
    ];
    for (const v of HOSTILE) {
        const label = JSON.stringify(v.slice(0, 44));
        const drawn = typeset(v, true) !== null;
        const s = formulaCited(`ZZTOP ${CITED} ZZEND`, v);
        const { md } = serializeSession(s), html = inPrint(s), doc = docOf(html);
        assert.ok(md.includes(`\n\n${fence(v, drawn ? "math" : "")}\n\n`), `${label}: the file holds the value byte for byte`);
        assert.equal(doc.querySelectorAll(".katex-error").length, 0, label);
        assert.equal(doc.querySelectorAll("img, script, a, iframe, object, embed, link, video, audio, source, form, image, use").length, 0, label);
        for (const e of doc.querySelectorAll("*")) for (const a of e.attributes) {
            assert.ok(!/^on/i.test(a.name), `${label}: ${a.name} attribute on <${e.localName}>`);
            assert.ok(!/^(href|src|xlink:href|srcset|action|formaction|poster|data)$/i.test(a.name), `${label}: ${a.name} attribute on <${e.localName}>`);
            assert.ok(!/[<>]/.test(a.value), `${label}: ${a.name} holds markup ${JSON.stringify(a.value.slice(0, 30))}`);
        }
        if (drawn) {
            assertDrawnAllowed(doc, label);
            if (v === "@@MATH0@@") assert.ok(doc.querySelector(".katex-display").textContent.includes("@@MATH0@@"), "the placeholder stays the text of the formula");
            if (v === "**bold**") {
                assert.equal(doc.querySelectorAll("strong").length, 0, "no strong is made of a formula");
                assert.ok(doc.querySelector(".katex-display").textContent.includes("bold"), "the formula's words are drawn");
            }
        } else {
            assert.equal(doc.querySelectorAll(".katex, .katex-display").length, 0, label);
        }
        // The Markdown file read by a CommonMark parser: the value is one code block, and nothing of it is markup.
        const parsed = parse(between(md));
        assert.equal(parsed.querySelectorAll("img, script, a[href], strong, em, iframe, object, embed, link, h1, h2, li, table").length, 0, label);
        const codes = [...parsed.querySelectorAll("code")].map((c) => c.textContent);
        assert.ok(codes.includes(`${v}\n`), `${label}: the parsed file holds the value as code`);
        if (v === "@@MATH0@@") assert.ok(codes.some((c) => c.includes("@@MATH0@@")), "the placeholder is not resolved");
    }
    // A code span before the formula is a placeholder in the prose's Markdown, and the formula's own `@@MATH0@@` does not take it.
    const s = formulaCited("ZZTOP `x` " + CITED + " ZZEND", "@@MATH0@@");
    const doc = docOf(inPrint(s));
    assert.ok(doc.querySelector(".katex-display"), "control: the placeholder formula is drawn");
    assert.ok(doc.querySelector(".katex-display").textContent.includes("@@MATH0@@"), "the placeholder is the formula's text, not a code span's");
    assert.ok([...doc.querySelectorAll(".md code")].some((c) => c.textContent === "x"), "control: the prose's own code span is kept");
});

test("no formula output carries a link, an embed or a URL-bearing attribute, and a URL command is refused", () => {
    const refused = [
        "\\href{https://evil.example/}{x}", "\\url{https://evil.example/}", "\\includegraphics{https://evil.example/p.png}",
        "\\href{javascript:alert(1)}{x}", "\\url{javascript:alert(1)}",
    ];
    for (const v of refused) {
        const label = JSON.stringify(v.slice(0, 44));
        assert.equal(typeset(v, true), null, `control: refused ${label}`);
        const s = formulaCited(`ZZTOP ${CITED} ZZEND`, v);
        const { md } = serializeSession(s), html = inPrint(s), doc = docOf(html);
        assert.ok(md.includes(`\n\n${fence(v, "")}\n\n`), label);
        assert.equal(doc.querySelectorAll(".katex, .katex-display, .katex-error").length, 0, label);
        assert.equal(doc.querySelectorAll("a, img, image, use, iframe, object, embed, link, video, audio, source, form").length, 0, label);
        for (const e of doc.querySelectorAll("*")) for (const a of e.attributes) {
            assert.ok(!/^(href|src|xlink:href|action|formaction|poster|data)$/i.test(a.name), `${label}: ${a.name} on <${e.localName}>`);
        }
    }
    for (const v of ["\\text{https://evil.example/}", "\\text{www.evil.example}", "https://evil.example/", "www.evil.example"]) {
        const s = formulaCited(`ZZTOP ${CITED} ZZEND`, v), doc = docOf(inPrint(s));
        const formula = doc.querySelector(".katex-display");
        assert.ok(formula, `control: drawn ${v}`);
        assert.ok(formula.textContent.includes("evil.example"), `control: the address is text in the formula`);
        for (const e of [formula, ...formula.querySelectorAll("*")]) for (const a of e.attributes) {
            assert.ok(!/^(href|src|xlink:href|action|formaction|poster|data)$/i.test(a.name), `${v}: ${a.name} on <${e.localName}>`);
            if (a.name !== "xmlns") assert.ok(!/https?:\/\/|www\./i.test(a.value), `${v}: ${a.name}=${a.value}`);
        }
    }
    const html = inPrint(formulaCited(`ZZTOP ${CITED} ZZEND`, "\\frac{x}{2}"));
    for (const m of html.matchAll(/url\(\s*(["']?)([^)"']*)\1\s*\)/g)) assert.ok(/^(fonts\/KaTeX_[\w-]+\.woff2|data:)/.test(m[2]), `a url() of the print document: ${m[2]}`);
    assert.ok(!/@import/.test(html), "no @import in the print document");
});

// guards: src/sidebar/export/export.ts sessionToHtml
test("the print document makes no request for a formula: no request-making element or attribute names the hostile host", () => {
    const evil = "https://evil.example/p.png";
    const values = [
        `\\includegraphics{${evil}}`, "\\href{https://evil.example/}{x}", "\\url{https://evil.example/}",
        "\\text{http://evil.example/p.png}", `\\text{${evil}}`,
        `\\text{<img src=${evil}>}`, `\\text{<link rel=stylesheet href=${evil}>}`, `\\text{<iframe src=${evil}>}`,
        `\\text{<style>@import url(${evil})</style>}`, `\\text{<object data=${evil}></object>}`,
        `\\text{<embed src=${evil}>}`, `\\text{<video poster=${evil}></video>}`,
        `\\text{<svg><image href=${evil}/></svg>}`, `\\text{<svg><use href=${evil}/></svg>}`,
        `\\text{<div style="background:url(${evil})">x</div>}`,
    ];
    const REQ = "img[src], link[href], script[src], iframe[src], object[data], embed[src], video[poster], video[src], audio[src], source[src], source[srcset], input[type=image][src], svg image[href], svg image[xlink\\:href], svg use[href], svg use[xlink\\:href]";
    for (const v of values) {
        const label = JSON.stringify(v.slice(0, 44));
        const html = inPrint(formulaCited(`ZZTOP ${CITED} ZZEND`, v));
        const doc = docOf(html);
        assert.equal(doc.querySelectorAll(REQ).length, 0, `${label}: a request-making element is in the print document`);
        for (const e of doc.querySelectorAll("[style]")) {
            for (const m of e.getAttribute("style").matchAll(/url\(\s*(["']?)([^)"']*)\1\s*\)/g)) assert.ok(/^(fonts\/KaTeX_[\w-]+\.woff2|data:)/.test(m[2]), `${label}: style url(${m[2]})`);
            assert.ok(!/expression\(/.test(e.getAttribute("style")), `${label}: style ${e.getAttribute("style")}`);
        }
        for (const st of doc.querySelectorAll("style")) {
            assert.ok(!/@import/.test(st.textContent), `${label}: @import in a style block`);
            for (const m of st.textContent.matchAll(/url\(\s*(["']?)([^)"']*)\1\s*\)/g)) assert.ok(/^(fonts\/KaTeX_[\w-]+\.woff2|data:)/.test(m[2]), `${label}: style block url(${m[2]})`);
        }
        // A formula's text may spell a url(...) as characters; only style attributes and style blocks can fetch.
        // A plain regex over the markup: no tag names the hostile host. (jsdom does not fetch; the row reads the markup.)
        const tags = [...html.matchAll(/<[^>]*>/g)].map((m) => m[0]).filter((tag) => /evil\.example/i.test(tag));
        assert.deepEqual(tags, [], `${label}: a tag names the hostile host`);
    }
});

// --- no run of backticks or tildes ends a formula's fence ---

// guards: src/sidebar/export/export-text.ts fence
test("no run of backticks or tildes in a formula ends its fence, as marked and as cmark-gfm read it", () => {
    const values = [];
    for (let n = 1; n <= 12; n++) for (const at of ["^", "\n", "\r", "\r\n", "\n   "]) for (const after of ["", "\n# evil", "\n~~~"]) values.push({ v: `\\text{${at === "^" ? "" : at}${"`".repeat(n)}${after}}`, n });
    for (const n of [1, 3, 12]) for (const after of ["", "\n- evil", "\nx", "\n   "]) values.push({ v: `\\text{x${"`".repeat(n)}${after}}`, n });
    for (const v of ["~~~", "\\text{~~~}", "\\text{\n~~~\n}", "\\text{~~~```~~~}", "\\text{a\n```\n}", "\\text{a\n~~~\n}", "\\text{a\r\n```\r\n}"]) values.push({ v, n: Math.max(0, ...[...v.matchAll(/`+/g)].map((m) => m[0].length)) });
    const rows = values.map(({ v, n }) => {
        const drawn = typeset(v, true) !== null;
        const block = fence(v, drawn ? "math" : "");
        const { md } = serializeSession(formulaCited(`ZZTOP so ${CITED} ok ZZEND`, v));
        return { v, n, drawn, block, b: between(md) };
    });
    for (const { v, n, drawn, block, b } of rows) {
        const label = JSON.stringify(v.slice(0, 44));
        assert.ok(b.includes(`\n\n${block}\n\n`), `${label}: the fence holds the value byte for byte`);
        assert.equal(block.split("\n")[0], "`".repeat(Math.max(3, n + 1)) + (drawn ? "math" : ""), `${label}: the fence is one longer than the longest run`);
        const at = b.indexOf(`\n\n${block}\n\n`);
        assert.equal(b.slice(0, at), "ZZTOP so ", `${label}: the prose before is unchanged`);
        assert.equal(b.slice(at + (`\n\n${block}\n\n`).length), " ok ", `${label}: the prose after is unchanged`);
        const parsed = parse(b);
        const want = `${v.replace(/\r\n?/g, "\n")}\n`;
        const codes = [...parsed.querySelectorAll(drawn ? "code.language-math" : "pre code:not(.language-math)")];
        assert.ok(codes.some((c) => c.textContent === want), `${label}: marked reads one code block holding the value`);
        assert.equal(parsed.querySelectorAll("code.language-math").length, drawn ? 1 : 0, label);
        for (const e of parsed.querySelectorAll("h1, h2, h3, h4, h5, h6, li, a, strong, em, img, script")) assert.ok(!/evil/.test(e.textContent), `${label}: marked made <${e.localName}> of the value`);
    }
    if (!NO_GFM) {
        // GitHub's own reader: the same fence breaks nothing and holds the same content.
        const htmls = readAsGitHub(rows.map((r) => r.b));
        rows.forEach(({ v, drawn, block }, i) => {
            const label = JSON.stringify(v.slice(0, 44));
            const doc = docOf(htmls[i]);
            const want = `${v.replace(/\r\n?/g, "\n")}\n`;
            // cmark-gfm names a fenced block's language on the <pre> (lang="math"), not on the <code>.
            const codes = [...doc.querySelectorAll(drawn ? "pre[lang='math'] code" : "pre:not([lang]) code")];
            assert.ok(codes.some((c) => c.textContent === want), `${label}: cmark-gfm reads one code block holding the value`);
            assert.equal(doc.querySelectorAll("pre[lang='math']").length, drawn ? 1 : 0, label);
            for (const e of doc.querySelectorAll("h1, h2, h3, h4, h5, h6, li, a, strong, em, img, script")) assert.ok(!/evil/.test(e.textContent), `${label}: cmark-gfm made <${e.localName}> of the value`);
            assert.ok(!/evil/.test(doc.body.textContent.replace(codes.map((c) => c.textContent).join("\n"), "")), `${label}: cmark-gfm kept evil outside the code block`);
        });
    }
});

// --- a registered secret is masked before the typesetter ---

// guards: src/sw/sw-scrub.ts forStored — a value masked when recorded stays masked in both exports
test("a secret registered before a formula's result is masked when recorded, and neither file holds the raw value", async () => {
    const SECRET = "sk-Zq9test-secret-0042", NAME = "PW", MARK = `[REDACTED:${NAME}]`;
    _setRegistryForTest([{ name: NAME, value: SECRET }]);
    const routes = [
        ["auto-latex python-out", `ZZTOP ${CITED} ZZEND`, (raw) => ({ type: "python-out", latex: true, value: raw })],
        ["a `| latex` citation of an exec-out", `ZZTOP ${LATEX} ZZEND`, (raw) => ({ type: "exec-out", value: raw })],
        ["a python-out with no value, its result", `ZZTOP ${CITED} ZZEND`, () => ({ type: "python-out", latex: true })],
        ["a `| latex` citation with no value, its result", `ZZTOP ${LATEX} ZZEND`, () => ({ type: "exec-out" })],
    ];
    for (const [route, said, renderOf] of routes) for (const raw of [`\\frac{${SECRET}}{2}`, `\\text{${SECRET}}`]) {
        const label = `${route} ${JSON.stringify(raw.slice(0, 8))}`;
        // The record path: the tool's render and result, the secret registered before them, through forStored.
        const renderOut = await forStored(renderOf(raw)), result = await forStored(raw);
        assert.ok(!JSON.stringify(renderOut).includes(SECRET) && !result.includes(SECRET), `control: the record path masked ${label}`);
        assert.ok(JSON.stringify(renderOut).includes(MARK) || result.includes(MARK), `control: the marker is stored for ${label}`);
        const s = run({ summary: said, steps: [{ step: 1, seq: 1, ts: 1, tool: "python_exec", token: "abc1234", arguments: {}, result, renderOut }] });
        const { md } = serializeSession(s), html = inPrint(s), doc = docOf(html);
        assert.ok(md.includes("ZZTOP"), `${label}: control, the answer is exported`);
        assert.ok(!md.includes(SECRET), `${label}: the Markdown file holds the raw secret`);
        assert.ok(!html.includes(SECRET), `${label}: the print document markup holds the raw secret`);
        assert.ok(!doc.body.textContent.includes(SECRET), `${label}: the print document text holds the raw secret`);
        for (const e of doc.querySelectorAll("*")) for (const a of e.attributes) assert.ok(!a.value.includes(SECRET), `${label}: ${a.name} holds the raw secret`);
        // The masked marker is what the formula is written and drawn from.
        const masked = raw.replace(SECRET, MARK);
        assert.ok(typeset(masked, true) !== null, `control: the masked formula typesets for ${label}`);
        assert.ok(md.includes(`\n\n${fence(masked, "math")}\n\n`), `${label}: the masked marker is a math fence`);
        const kd = doc.querySelector(".katex-display");
        assert.ok(kd && kd.textContent.includes("REDACTED") && kd.textContent.includes("PW"), `${label}: the masked marker typesets`);
        assert.equal(doc.querySelectorAll(".katex-error").length, 0, label);
    }
});

// pin: the masked marker is what the scrub writes and what the typesetter draws
test("a masked marker in a cited formula typesets as the marker, in both routes", () => {
    const v = "\\frac{[REDACTED:PW]}{2}";
    const routes = [
        ["auto-latex python-out", formulaCited(`ZZTOP ${CITED} ZZEND`, v)],
        ["a `| latex` citation of an exec-out", cited(`ZZTOP ${LATEX} ZZEND`, { type: "exec-out", value: v }, v)],
    ];
    for (const [name, s] of routes) {
        const { md } = serializeSession(s), doc = docOf(inPrint(s));
        assert.ok(md.includes(`\n\n${fence(v, "math")}\n\n`), name);
        const kd = doc.querySelector(".katex-display");
        assert.ok(kd, name);
        assert.ok(kd.textContent.includes("REDACTED") && kd.textContent.includes("PW"), name);
        assert.equal(doc.querySelectorAll(".katex-error").length, 0, name);
    }
});

// guards: src/sw/sw-scrub.ts forStored; src/sidebar/export/export.ts writeAnswer — a masked marker named with underscores stays whole, and the value it hid stays out of print
test("a masked marker whose name has none, one or two underscores is byte for byte in the Markdown file and no character of its value is in print", async () => {
    const named = [["PW", "568568568568568"], ["API_KEY", "658658658658658"], ["A_B_C", "856856856856856"]];
    for (const [NAME, SECRET] of named) {
        _setRegistryForTest([{ name: NAME, value: SECRET }]);
        for (const raw of [`\\frac{${SECRET}}{2}`, `\\text{${SECRET}}`]) {
            for (const [route, said, renderOf] of [
                ["auto-latex python-out", `ZZTOP ${CITED} ZZEND`, (v) => ({ type: "python-out", latex: true, value: v })],
                ["a `| latex` citation of an exec-out", `ZZTOP ${LATEX} ZZEND`, (v) => ({ type: "exec-out", value: v })],
            ]) {
                const label = `${NAME} ${route} ${JSON.stringify(raw.slice(0, 8))}`;
                const renderOut = await forStored(renderOf(raw)), result = await forStored(raw);
                const masked = raw.replace(SECRET, `[REDACTED:${NAME}]`);
                assert.ok(!JSON.stringify(renderOut).includes(SECRET) && JSON.stringify(renderOut).includes(masked), `control: the record path masked ${label}`);
                const s = run({ summary: said, steps: [{ step: 1, seq: 1, ts: 1, tool: "python_exec", token: "abc1234", arguments: {}, result, renderOut }] });
                const { md } = serializeSession(s), html = inPrint(s), doc = docOf(html);
                // Byte for byte in the Markdown file: the one fence the typesetter's verdict picks.
                const drawn = typeset(masked, true) !== null;
                assert.ok(md.includes(`\n\n${fence(masked, drawn ? "math" : "")}\n\n`), `${label}: the masked formula is one fence, byte for byte`);
                assert.ok(md.includes(`\n${masked}\n`), `${label}: the masked formula line is whole`);
                assert.ok(!md.includes(SECRET), `${label}: the Markdown file holds the value`);
                // No character of the value in print: the answer region, since the print header carries its own digits.
                const clone = doc.body.cloneNode(true); clone.querySelectorAll("style, script").forEach((e) => e.remove());
                const text = clone.textContent, answer = text.slice(text.indexOf("Answer"));
                assert.ok(answer.includes("ZZTOP") && answer.includes("ZZEND"), `${label}: control, the answer region is read`);
                for (const ch of new Set(SECRET)) assert.ok(!answer.includes(ch), `${label}: ${JSON.stringify(ch)} of the value is in the printed answer`);
                assert.ok(!html.includes(SECRET), `${label}: the print document markup holds the value`);
                for (const e of doc.querySelectorAll("*")) for (const a of e.attributes) assert.ok(!a.value.includes(SECRET), `${label}: ${a.name} holds the value`);
                // The marker is what print shows: the drawn block when it draws, the code block when the typesetter refuses.
                if (drawn) {
                    const kd = doc.querySelector(".katex-display");
                    assert.ok(kd && kd.textContent.includes("REDACTED"), `${label}: the masked marker draws`);
                    assert.equal(doc.querySelectorAll(".katex-error").length, 0, label);
                } else {
                    assert.equal(doc.querySelectorAll(".katex-display").length, 0, label);
                    assert.ok([...doc.querySelectorAll("pre.code code")].some((c) => c.textContent === masked), `${label}: the masked formula is a code block`);
                }
            }
        }
    }
});

// --- the rest of an answer around a formula is unchanged, and the stored session is untouched ---

const c = (id) => `![](@tool:${id}:out)`;
const MIXED_SUMMARY = `ZZTOP Before ${c("abc1231")} one ${c("abc1232")} two ${c("abc1233")} three ${c("abc1234")} ZZEND`;
const MIXED = run({
    summary: MIXED_SUMMARY,
    steps: [
        { step: 1, seq: 1, ts: 1, tool: "python_exec", token: "abc1231", arguments: {}, result: "t", renderOut: { type: "python-out", df: { columns: ["a", "b"], rows: [["1", "2"], ["3", "4"]] } } },
        { step: 2, seq: 2, ts: 1, tool: "python_exec", token: "abc1232", arguments: {}, result: "\\frac{x^{2}}{2}", renderOut: { type: "python-out", latex: true, value: "\\frac{x^{2}}{2}" } },
        { step: 3, seq: 3, ts: 1, tool: "python_exec", token: "abc1233", arguments: {}, result: "\\frac{", renderOut: { type: "python-out", latex: true, value: "\\frac{" } },
        { step: 4, seq: 4, ts: 1, tool: "exec", token: "abc1234", arguments: {}, result: "ok" },
    ],
});

// guards: src/sidebar/export/export.ts writeAnswer
test("prose, table, a typeset formula, a refused formula and a plain inline citation in one answer: everything outside the formula output is unchanged and the JSON export is byte-identical", () => {
    const before = jsonOf(MIXED), stored = JSON.stringify(MIXED);
    const { md } = serializeSession(MIXED), html = inPrint(MIXED), doc = docOf(html);
    const b = between(md);
    assert.ok(b.startsWith("ZZTOP Before "), JSON.stringify(b.slice(0, 40)));
    assert.ok(b.includes(" one "), "the prose between the table and the formula is kept");
    assert.ok(b.includes(" two "), "the prose between the two formulas is kept");
    assert.ok(b.endsWith(" three `ok` "), "the prose and the plain inline citation after the formulas are kept");
    assert.ok(md.includes(`\n\n${fence("\\frac{x^{2}}{2}", "math")}\n\n`), "the typeset formula is a math fence");
    assert.ok(md.includes(`\n\n${fence("\\frac{", "")}\n\n`), "the refused formula is a plain fence");
    const parsed = parse(b);
    assert.deepEqual([...parsed.querySelectorAll("th")].map((x) => x.textContent), ["a", "b"]);
    assert.deepEqual([...parsed.querySelectorAll("td")].map((x) => x.textContent), ["1", "2", "3", "4"]);
    assert.deepEqual([...parsed.querySelectorAll("code.language-math")].map((x) => x.textContent), ["\\frac{x^{2}}{2}\n"]);
    assert.deepEqual([...parsed.querySelectorAll("pre code:not(.language-math)")].map((x) => x.textContent), ["\\frac{\n"]);
    assert.equal(doc.querySelectorAll(".katex-display").length, 1, "one display formula in the print document");
    assert.equal(doc.querySelectorAll(".katex-error").length, 0);
    assert.ok([...doc.querySelectorAll("pre.code code")].some((x) => x.textContent === "\\frac{"), "the refused formula is code in the print document");
    // The raw view keeps the model's literal answer, citations unresolved.
    assert.ok(md.includes(`<details><summary>Answer · raw (as the model wrote it)</summary>\n\n${fence(MIXED_SUMMARY, "")}\n\n</details>`), "the raw view holds the literal answer");
    // Nothing stored changed, and the JSON export is the same before and after writing both files.
    assert.equal(jsonOf(MIXED), before);
    assert.equal(JSON.stringify(MIXED), stored);
    assert.ok(before.includes(JSON.stringify("\\frac{x^{2}}{2}")), "the JSON export carries the stored value as stored");
    assert.ok(before.includes(JSON.stringify("\\frac{")), "the JSON export carries the refused value as stored");
    // Writing both files is deterministic.
    assert.equal(serializeSession(MIXED).md, md);
    assert.equal(inPrint(MIXED), html);
});

// --- a session an old build stored ---

// pin: a session on disk from before the typeset export holds these values in its cited results
test("a session an old build stored is written with each cited formula in both files, and nothing stored changes", () => {
    for (const v of ["\\hat{x}_{1} + \\hat{y}_{2}", "x − y", "a < b", "f^*", "~"]) {
        const s = JSON.parse(JSON.stringify(formulaCited(`ZZTOP ${CITED} ZZEND`, v)));
        const before = jsonOf(s), stored = JSON.stringify(s);
        const drawn = typeset(v, true) !== null;
        const { md } = serializeSession(s), html = inPrint(s), doc = docOf(html);
        assert.ok(drawn, `control: the typesetter draws ${JSON.stringify(v)}`);
        assert.ok(md.includes(`\n\n${fence(v, drawn ? "math" : "")}\n\n`), JSON.stringify(v));
        assert.equal(doc.querySelectorAll(drawn ? ".katex-display" : ".katex, .katex-display").length, drawn ? 1 : 0, JSON.stringify(v));
        assert.equal(doc.querySelectorAll(".katex-error").length, 0, JSON.stringify(v));
        assert.equal(jsonOf(s), before, "the JSON export is byte-identical after writing both files");
        assert.equal(JSON.stringify(s), stored, "nothing stored changes");
    }
    const plain = JSON.parse(JSON.stringify(formulaCited(`ZZTOP so ${CITED} ok ZZEND`, "x_i")));
    const { md } = serializeSession(plain), doc = docOf(inPrint(plain));
    assert.ok(md.includes("ZZTOP so  $x_i$  ok "), "the plain ASCII formula stays in the sentence");
    assert.equal(doc.querySelectorAll(".katex-display").length, 0);
    assert.equal(doc.querySelectorAll(".katex").length, 1);
});

// --- a plain formula stands inline wherever it stands ---

// pin: docs/dev/export.md — a plain ASCII formula stands in the sentence as `$…$`, also when it is the whole paragraph
test("a plain formula is `$…$` in the Markdown file and an inline formula in print wherever it stands; every other formula is a display block", () => {
    for (const v of ["x_i", "x", "42"]) {
        assert.ok(standsInSentence(v) && /^[ -~]+$/.test(v), `control: ${v} stands in a sentence`);
        for (const [name, said] of [["alone", `${CITED}`], ["its own paragraph", `ZZTOP\n\n${CITED}\n\nZZEND`], ["in a sentence", `ZZTOP so ${CITED} ok ZZEND`]]) {
            const label = `${JSON.stringify(v)} ${name}`;
            const s = formulaCited(said, v), { md } = serializeSession(s), doc = docOf(inPrint(s));
            const body = name === "alone" ? md : between(md);
            assert.ok(body.includes(` $${v}$ `), `${label}: inline $…$ in the Markdown file, got ${JSON.stringify(body.slice(0, 120))}`);
            assert.ok(!md.includes(fence(v, "math")), `${label}: no math fence`);
            assert.equal(doc.querySelectorAll(".katex-display").length, 0, `${label}: not display size in the print document`);
            assert.equal(doc.querySelectorAll(".katex").length, 1, `${label}: one inline formula`);
            assert.equal(doc.querySelectorAll(".katex-error").length, 0, label);
        }
    }
    for (const v of ["x + y", "a + b = c", "f^*", "a < b", "x − y"]) for (const [name, said] of [["alone", `${CITED}`], ["its own paragraph", `ZZTOP\n\n${CITED}\n\nZZEND`], ["in a sentence", `ZZTOP so ${CITED} ok ZZEND`]]) {
        const s = formulaCited(said, v), { md } = serializeSession(s), doc = docOf(inPrint(s));
        assert.ok(md.includes(`\n\n${fence(v, "math")}\n\n`), `${JSON.stringify(v)} ${name}: a math fence`);
        assert.equal(doc.querySelectorAll(".katex-display").length, 1, `${JSON.stringify(v)} ${name}: display size`);
    }
});
