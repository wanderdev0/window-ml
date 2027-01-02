"use strict";
// A formula in the print document is drawn inside its own block: every pixel outside the formula's block is the same
// as in the same document with a harmless formula in a block of the same height, for every admitted TeX command that
// moves or sizes. docs/dev/export.md.
import { test } from "node:test";
import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below
const { sessionToHtml } = await import("../src/sidebar/export/export.ts");
const { typeset } = await import("../src/sidebar/typeset.ts");
const { chromium } = await import("@playwright/test");
/** The unit job has no browser; a machine with Playwright's Chromium runs this file. */
const HAVE_BROWSER = existsSync(chromium.executablePath());

const ROOT = path.resolve(import.meta.dirname, "..");
const KATEX_DIST = path.join(ROOT, "node_modules/katex/dist");
const KATEX_CSS = readFileSync(path.join(KATEX_DIST, "katex.min.css"), "utf8");

// --- every admitted TeX command that moves or sizes -----------------------------------------------------------------

// One formula per admitted command that takes a length or a size class, changes the font size or the math style, or
// moves or reserves space: fixed spaces, lengths, line-break space, font sizes, math styles, raise/smash/lap/tag/
// vcenter, strut and phantom, rule, box padding, stacking, delimiters.
const MOVES_AND_SIZES = [
    // fixed horizontal spaces
    ["\\,", "x\\,y"],
    ["\\:", "x\\:y"],
    ["\\;", "x\\;y"],
    ["\\!", "x\\!y"],
    ["\\>", "x\\>y"],
    ["\\enspace", "x\\enspace y"],
    ["\\enskip", "x\\enskip y"],
    ["\\quad", "x\\quad y"],
    ["\\qquad", "x\\qquad y"],
    ["\\thinspace", "x\\thinspace y"],
    ["\\medspace", "x\\medspace y"],
    ["\\thickspace", "x\\thickspace y"],
    ["\\negthinspace", "x\\negthinspace y"],
    ["\\negmedspace", "x\\negmedspace y"],
    ["\\negthickspace", "x\\negthickspace y"],
    ["\\space", "x\\space y"],
    ["\\nobreakspace", "x\\nobreakspace y"],
    ["~", "x~y"],
    // lengths
    ["\\hspace", "x\\hspace{-32em}\\text{leak}"],
    ["\\hspace*", "x\\hspace*{-32em}\\text{leak}"],
    ["\\kern", "x\\kern -32em \\text{leak}"],
    ["\\mkern", "x\\mkern -1000mu \\text{leak}"],
    ["\\mskip", "x\\mskip -1000mu \\text{leak}"],
    ["\\hskip", "x\\hskip -32em \\text{leak}"],
    // line breaks, with and without vertical space
    ["\\\\", "x\\\\y"],
    ["\\\\*", "x\\\\*y"],
    ["\\\\[d]", "x\\\\[-9em]\\text{leak}"],
    ["\\\\*[d]", "x\\\\*[-9em]\\text{leak}"],
    ["\\newline", "x\\newline y"],
    // font sizes
    ["\\Huge", "\\Huge x"],
    ["\\huge", "\\huge x"],
    ["\\LARGE", "\\LARGE x"],
    ["\\Large", "\\Large x"],
    ["\\large", "\\large x"],
    ["\\normalsize", "\\normalsize x"],
    ["\\small", "\\small x"],
    ["\\footnotesize", "\\footnotesize x"],
    ["\\scriptsize", "\\scriptsize x"],
    ["\\tiny", "\\tiny x"],
    // math styles
    ["\\displaystyle", "\\displaystyle x"],
    ["\\textstyle", "\\textstyle x"],
    ["\\scriptstyle", "\\scriptstyle x"],
    ["\\scriptscriptstyle", "\\scriptscriptstyle x"],
    // raise, smash, lap, tag, vcenter
    ["\\raisebox", "\\raisebox{6em}{\\text{raise}}"],
    ["\\raisebox[opt]", "\\raisebox{-6em}[9em][9em]{\\text{x}}"],
    ["\\smash", "\\Huge\\smash{\\text{tall text that has no height at all}}"],
    ["\\smash[t]", "\\smash[t]{\\rule{1em}{9em}}"],
    ["\\smash[b]", "\\smash[b]{\\rule{1em}{9em}}"],
    ["\\rlap", "\\rlap{\\text{a very long text that hangs far to the right of its box}}"],
    ["\\llap", "\\llap{\\text{a very long text that hangs far to the left of its box}}"],
    ["\\mathrlap", "\\mathrlap{\\text{a very long text that hangs far to the right of its box}}"],
    ["\\mathllap", "\\mathllap{\\text{a very long text that hangs far to the left of its box}}"],
    ["\\mathclap", "\\mathclap{\\text{a very long text that hangs far to the left and right of its box}}"],
    ["\\clap", "\\clap{\\text{a very long text that hangs far to both sides of its box}}"],
    ["\\tag", "x\\tag{" + "a very long tag text ".repeat(8) + "}"],
    ["\\tag*", "x\\tag*{" + "a very long tag text ".repeat(8) + "}"],
    ["\\vcenter", "\\vcenter{\\text{x}}"],
    ["\\vcenter[tall]", "\\vcenter{\\rule{1em}{9em}}"],
    // strut, phantom, rule
    ["\\mathstrut", "\\mathstrut x"],
    ["\\phantom", "\\phantom{\\text{x}}x"],
    ["\\hphantom", "\\hphantom{\\text{wide text}}x"],
    ["\\vphantom", "\\vphantom{\\text{tall}}x"],
    ["\\rule", "x\\rule{2em}{1em}"],
    ["\\rule[raise]", "\\rule[9em]{2em}{1em}"],
    ["\\rule[-raise]", "\\rule[-9em]{2em}{1em}"],
    // stacking
    ["\\overset", "\\overset{\\rule{1em}{9em}}{a}"],
    ["\\underset", "\\underset{\\rule{1em}{9em}}{a}"],
    ["\\stackrel", "\\stackrel{\\rule{1em}{9em}}{=}"],
    ["\\substack", "\\sum_{\\substack{a\\\\[9em]b}}"],
    ["\\limits", "\\sum\\limits_a^b"],
    ["\\nolimits", "\\sum\\nolimits_a^b"],
    ["\\genfrac", "\\genfrac{}{}{2em}{}{a}{b}"],
    ["\\above", "a\\above{2em}b"],
    ["\\atop", "a\\atop b"],
    ["\\choose", "a\\choose b"],
    // box padding
    ["\\boxed", "\\boxed{\\rule{1em}{9em}}"],
    ["\\fbox", "\\fbox{\\rule{1em}{9em}}"],
    ["\\colorbox", "\\colorbox{yellow}{x}"],
    ["\\fcolorbox", "\\fcolorbox{red}{yellow}{x}"],
    // delimiters sized by an explicit size class
    ["\\left", "\\left(\\rule{1em}{9em}\\right)"],
    ["\\right", "\\left(\\rule{1em}{9em}\\right)"],
    ["\\middle", "\\left(x\\middle|y\\right)"],
    ["\\big", "\\big("],
    ["\\Big", "\\Big("],
    ["\\bigg", "\\bigg("],
    ["\\Bigg", "\\Bigg("],
    ["\\bigl", "\\bigl("],
    ["\\bigr", "\\bigr)"],
    ["\\bigm", "\\bigm|"],
    ["\\Bigl", "\\Bigl("],
    ["\\Bigr", "\\Bigr)"],
    ["\\Bigm", "\\Bigm|"],
    ["\\biggl", "\\biggl("],
    ["\\biggr", "\\biggr)"],
    ["\\biggm", "\\biggm|"],
    ["\\Biggl", "\\Biggl("],
    ["\\Biggr", "\\Biggr)"],
    ["\\Biggm", "\\Biggm|"],
];
const tokenOf = (name) => name.split(/[\s[]/)[0];

// --- the print document, as pixels in a real browser ----------------------------------------------------------------

const CITED = "![](@tool:abc1234:out)";
const run = (over = {}) => ({
    hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok",
    turns: [], task: "t", steps: [], answers: [], summary: "done", ...over,
});
const cited = (value) => run({
    summary: `ZZTOP ${CITED} ZZEND`,
    steps: [{
        step: 1, seq: 1, ts: 1, tool: "python_exec", token: "abc1234", arguments: {}, result: value,
        renderOut: { type: "python-out", latex: true, value },
    }],
});
/** The print document with KaTeX's own stylesheet before the print rules; `control` takes the clip rule out. */
function printDoc(value, control) {
    const html = sessionToHtml(cited(value), "run");
    const parts = html.split("<style></style>");
    assert.equal(parts.length, 3, "the print document has the two stub stylesheet placeholders (highlight theme, KaTeX)");
    let doc = `${parts[0]}<style></style><style>${KATEX_CSS}</style>${parts[2]}`;
    if (control) doc = doc.replace("</head>", () => "<style>.katex-display { overflow: visible !important; }</style></head>");
    return doc;
}

// A minimal PNG decoder (8-bit, non-interlaced, RGB or RGBA), enough for Chromium's screenshots.
function decodePng(buf) {
    assert.equal(buf.readUInt32BE(0), 0x89504e47, "screenshot is a PNG");
    let p = 8, w = 0, h = 0, ct = 0, bd = 0, il = 0;
    const idat = [];
    while (p < buf.length) {
        const len = buf.readUInt32BE(p), type = buf.toString("ascii", p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
        if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; il = data[12]; }
        else if (type === "IDAT") idat.push(data);
        else if (type === "IEND") break;
        p += 12 + len;
    }
    assert.ok(bd === 8 && il === 0 && (ct === 2 || ct === 6), `PNG shape bd=${bd} ct=${ct} il=${il}`);
    const bpp = ct === 6 ? 4 : 3, raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), o = y * stride;
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? out[o + x - bpp] : 0, b = y > 0 ? out[o - stride + x] : 0, c = x >= bpp && y > 0 ? out[o - stride + x - bpp] : 0;
            let v = src[x];
            if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
            else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
            else assert.equal(f, 0, `PNG filter ${f}`);
            out[o + x] = v & 255;
        }
    }
    return { w, h, bpp, data: out };
}

/** Pixels that differ between two screenshots outside the rect [x0, x1) x [y0, y1); a shape difference is one too. */
function diffOutside(A, B, rect) {
    if (A.w !== B.w || A.h !== B.h) return { shape: `${A.w}x${A.h} vs ${B.w}x${B.h}`, count: -1, first: null };
    let count = 0, first = null;
    for (let y = 0; y < A.h; y++) {
        const inY = y >= rect.y0 && y < rect.y1;
        for (let x = 0; x < A.w; x++) {
            if (inY && x >= rect.x0 && x < rect.x1) continue;
            const i = (y * A.w + x) * A.bpp, j = (y * B.w + x) * B.bpp;
            if (A.data[i] !== B.data[j] || A.data[i + 1] !== B.data[j + 1] || A.data[i + 2] !== B.data[j + 2]) {
                count++;
                if (!first) first = { x, y };
            }
        }
    }
    return { count, first };
}
const blockRect = (a, b) => ({
    x0: Math.floor(Math.min(a.x, b.x)), x1: Math.ceil(Math.max(a.x + a.w, b.x + b.w)),
    y0: Math.floor(Math.min(a.y, b.y)), y1: Math.ceil(Math.max(a.y + a.h, b.y + b.h)),
});

// --- the enumeration and the property -------------------------------------------------------------------------------

test("the enumeration covers every admitted TeX command that moves or sizes, and is not empty", () => {
    assert.ok(MOVES_AND_SIZES.length > 0, "no command is enumerated");
    const seen = new Set();
    for (const [name, tex] of MOVES_AND_SIZES) {
        assert.ok(tex.includes(tokenOf(name)), `${name}: the formula does not use the command: ${tex}`);
        assert.ok(typeset(tex, true) !== null, `${name}: the formula is not admitted: ${tex}`);
        seen.add(name);
    }
    assert.ok(seen.size > 0);
});

test("a formula in the print document is drawn inside its own block", { skip: !HAVE_BROWSER && "no Playwright Chromium here" }, async () => {
    const HARMLESS = typeset("1", false);
    assert.ok(HARMLESS, "the harmless formula is typeset");
    // A harmless formula in a block of the same height: centered and kept inside the block's box.
    const HARMLESS_IN_BLOCK = `<span style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;overflow:hidden">${HARMLESS}</span>`;
    let current = "";
    const server = http.createServer((req, res) => {
        if (req.url === "/doc") {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end(current);
            return;
        }
        const m = /^\/fonts\/([\w.-]+)$/.exec(req.url || "");
        if (m) {
            const f = path.join(KATEX_DIST, "fonts", m[1]);
            if (existsSync(f)) {
                res.writeHead(200, { "content-type": "font/woff2" });
                res.end(readFileSync(f));
                return;
            }
        }
        res.writeHead(404);
        res.end("no");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 900, height: 1600 } });
        await page.emulateMedia({ media: "print" });

        /** Renders the formula, screenshots, replaces it with the harmless formula in a block of the same height, screenshots again. */
        async function compare(value, control) {
            current = printDoc(value, control);
            await page.goto(`${origin}/doc`, { waitUntil: "load" });
            await page.evaluate(() => document.fonts.ready);
            const before = await page.evaluate(() => {
                const blocks = document.querySelectorAll(".katex-display");
                if (blocks.length !== 1) return { blocks: blocks.length };
                const el = blocks[0], r = el.getBoundingClientRect();
                return {
                    blocks: 1, errors: document.querySelectorAll(".katex-error").length,
                    rect: { x: r.x, y: r.y, w: r.width, h: r.height },
                };
            });
            if (before.blocks !== 1 || before.errors) return { bad: `blocks=${before.blocks} errors=${before.errors}` };
            const shotA = decodePng(await page.screenshot({ fullPage: true }));
            // Second assertion: above and below the block, the point hits no node of the formula.
            const hit = await page.evaluate(() => {
                const el = document.querySelector(".katex-display"), r = el.getBoundingClientRect();
                for (const y of [r.top - 2, r.bottom + 2]) for (const x of [r.left + 2, r.left + r.width / 2, r.right - 2]) {
                    if (y < 0 || y > innerHeight || x < 0 || x > innerWidth) continue;
                    const n = document.elementFromPoint(x, y);
                    if (n && (n === el || el.contains(n))) return { x, y, node: `${n.tagName}.${String(n.className).slice(0, 40)}` };
                }
                return null;
            });
            const after = await page.evaluate(([harmless, h]) => {
                const el = document.querySelector(".katex-display");
                el.innerHTML = harmless;
                el.style.height = `${h}px`;
                const r = el.getBoundingClientRect();
                return { x: r.x, y: r.y, w: r.width, h: r.height };
            }, [HARMLESS_IN_BLOCK, before.rect.h]);
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            const shotB = decodePng(await page.screenshot({ fullPage: true }));
            return { before: before.rect, after, shotA, shotB, hit };
        }

        const bad = [];
        for (const [name, tex] of MOVES_AND_SIZES) {
            const r = await compare(tex, false);
            assert.ok(!r.bad, `${name}: ${r.bad}`);
            assert.equal(r.after.h, r.before.h, `${name}: block heights differ; the comparison is void`);
            assert.equal(r.after.x, r.before.x, `${name}: block x moved; the comparison is void`);
            assert.equal(r.after.y, r.before.y, `${name}: block y moved; the comparison is void`);
            assert.equal(r.after.w, r.before.w, `${name}: block width differs; the comparison is void`);
            assert.equal(r.hit, null, `${name}: elementFromPoint above or below the block hits the formula: ${JSON.stringify(r.hit)}`);
            const d = diffOutside(r.shotA, r.shotB, blockRect(r.before, r.after));
            if (d.shape || d.count !== 0) bad.push(`${name}: ${d.shape ? `document shape ${d.shape}` : `${d.count} pixels differ outside the block, first at ${JSON.stringify(d.first)}`}`);
        }
        assert.deepEqual(bad, [], `pixels outside the formula's block:\n${bad.join("\n")}`);

        // Control: with the clip rule taken out of the document's style, the same comparison differs for an input.
        const moved = [];
        for (const [name, tex] of MOVES_AND_SIZES) {
            const r = await compare(tex, true);
            assert.ok(!r.bad, `control ${name}: ${r.bad}`);
            assert.equal(r.after.h, r.before.h, `control ${name}: block heights differ; the comparison is void`);
            const d = diffOutside(r.shotA, r.shotB, blockRect(r.before, r.after));
            if (d.shape || d.count !== 0) moved.push(`${name}: ${d.shape || `${d.count} pixels`}`);
        }
        assert.ok(moved.length > 0, "with the clip rule out of the document's style no input differs; the comparison cannot tell a clip from an input that moves nothing");
    } finally {
        await browser.close();
        server.close();
    }
});
