// export-print.spec.mjs — how the print document (the PDF export's source) lays out on paper, in a real browser.
// It is the exporter itself with its own styles, bundled as the build bundles it. docs/dev/export.md.

import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { test, expect } from "./fake-log-fixture.mjs";

/** The print document of a run that answered `summary`, citing one formula. */
async function printed(summary, value) {
    const out = await build({ entryPoints: [new URL("../../src/sidebar/export/export.ts", import.meta.url).pathname], bundle: true, write: false, format: "esm", platform: "browser", jsx: "automatic", jsxImportSource: "preact", loader: { ".css": "text" }, logLevel: "silent" });
    const { sessionToHtml } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString("base64")}`);
    return sessionToHtml({ hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok", turns: [], answers: [], task: "t", summary, steps: [{ step: 1, seq: 1, ts: 1, tool: "python_exec", token: "abc1234", arguments: {}, result: value, renderOut: { type: "python-out", latex: true, value } }] }, "run");
}

// --- a wide formula on paper ---

// A4 less the margins of the print styles, at 96 pixels an inch.
const PAPER = 688;

test("a wide formula stands on more than one line of the print document and does not pass the page's edge", async ({ page }) => {
    await page.setViewportSize({ width: PAPER, height: 900 });
    await page.emulateMedia({ media: "print" });
    const sum = Array.from({ length: 60 }, (_, i) => `a_{${i + 1}}`).join("+");
    for (const [name, summary] of [["cited", "The sum is ![s](@tool:abc1234:out)."], ["the model's own", `The sum is\n\n$$${sum}$$`]]) {
        await page.setContent(await printed(summary, sum));
        const laid = await page.locator(".katex-display").evaluate((block) => {
            const parts = [...block.querySelectorAll(".katex-base")].map((e) => e.getBoundingClientRect());
            return { edge: block.getBoundingClientRect().right, parts: parts.length, lines: new Set(parts.map((r) => Math.round(r.top))).size, right: Math.max(...parts.map((r) => r.right)) };
        });
        expect(laid.parts, name).toBe(60);
        expect(laid.lines, name).toBeGreaterThan(1);
        expect(laid.right, name).toBeLessThanOrEqual(laid.edge + 0.5);
    }
});

test("a part too wide for the line is cut at the text's edge", async ({ page }) => {
    await page.setViewportSize({ width: PAPER + 400, height: 900 });
    await page.emulateMedia({ media: "print" });
    await page.setContent(await printed("It is ![s](@tool:abc1234:out).", `\\text{${"wide".repeat(60)}}+\\frac12`));
    await page.addStyleTag({ content: "body { padding-right: 400px !important; }" });   // room past the text, to look at
    const seen = await page.locator(".katex-display").evaluate((block) => {
        const box = block.getBoundingClientRect(), part = block.querySelector(".katex-base").getBoundingClientRect();
        const at = (x) => block.contains(document.elementFromPoint(x, (part.top + part.bottom) / 2));
        return { past: part.right - box.right, inside: at(box.right - 3), outside: at(box.right + 3) };
    });
    expect(seen.past).toBeGreaterThan(20);
    expect(seen.inside).toBe(true);
    expect(seen.outside).toBe(false);
});

// guards: src/sidebar/export/export.ts PRINT_CSS
test("a formula that begins with a line break stands below the words before it", async ({ page }) => {
    await page.setViewportSize({ width: PAPER, height: 900 });
    await page.emulateMedia({ media: "print" });
    await page.setContent(await printed("The words before it.\n\n![s](@tool:abc1234:out)\n\nThe words after it.", "\\\\[-9em]\\text{first}+1"));
    const at = await page.evaluate(() => {
        const block = document.querySelector(".katex-display"), words = [...document.querySelectorAll("p")].filter((p) => p.textContent.startsWith("The words")).map((p) => p.getBoundingClientRect());
        return { before: words[0].bottom, top: block.getBoundingClientRect().top, bottom: block.getBoundingClientRect().bottom, after: words[1].top };
    });
    expect(at.top).toBeGreaterThanOrEqual(at.before);
    expect(at.after).toBeGreaterThanOrEqual(at.bottom);
});

// --- a formula inside a sentence ---

// guards: src/sidebar/export/export.ts PRINT_CSS, src/sidebar/sidebar.css .tex-piece
test("a letter that a negative space pulls out of its box, at the very start of a formula in a sentence or at a place to break, is cut there, in the print document and on screen", async ({ page }) => {
    const sheet = readFileSync(new URL("../../src/sidebar/sidebar.css", import.meta.url), "utf8");
    await page.setViewportSize({ width: PAPER, height: 900 });
    for (const [name, tex, letter, side] of [["first", "\\negthickspace x", "x", -1], ["before a place to break", "a\\!\\allowbreak\\!b", "a", 1]]) for (const on of ["print", "screen"]) {
        // Large type: the space is a share of the letter's size and the reach is not, so the cut is whole pixels wide.
        const html = (await printed(`So \\(${tex}\\) here.`, "")).replace("</body>", "<style>.md { font-size: 30px !important; }</style></body>");
        // On screen the sidebar's own styles hold the piece, and not the print document's.
        await page.emulateMedia({ media: on });
        await page.setContent(on === "print" ? html : html.replace(/clip-path: inset[^;]*;/, "").replace("</head>", `<style>${sheet} body { height: auto; overflow: visible; }</style></head>`));
        const seen = await page.evaluate(([letter, side]) => {
            const at = [...document.querySelectorAll(".tex-piece span")].findLast((e) => !e.children.length && e.textContent === letter);
            for (const other of document.querySelectorAll(".tex-piece")) if (!other.contains(at)) other.style.pointerEvents = "none";   // the piece beside it is not what the points ask about
            const box = at.closest(".katex-base").getBoundingClientRect(), glyph = at.getBoundingClientRect(), y = (glyph.top + glyph.bottom) / 2;
            const edge = side < 0 ? box.left : box.right, shows = (d) => at.contains(document.elementFromPoint(edge + side * d, y));
            return { past: side < 0 ? box.left - glyph.left : glyph.right - box.right, near: shows(1), far: [4.5, 5].some(shows) };
        }, [letter, side]);
        expect(seen.past, `${name}, ${on}: the letter reaches past its box`).toBeGreaterThan(5.5);
        expect(seen.near, `${name}, ${on}: what is within the reach shows`).toBe(true);
        expect(seen.far, `${name}, ${on}: what is past it does not`).toBe(false);
    }
});

// guards: src/sidebar/sidebar.css .tex-piece in a heading
test("on screen, the formulas on two lines of a heading stand in boxes that do not meet, at every level", async ({ page }) => {
    const sheet = readFileSync(new URL("../../src/sidebar/sidebar.css", import.meta.url), "utf8");
    await page.setContent(`<style>${sheet} body { height: auto; overflow: visible; }</style><div class="md">${[1, 2, 3, 4, 5, 6].map((n) => `<h${n}>First \\(x\\)<br>then \\(y\\)</h${n}>`).join("")}</div>`);
    const piece = await printed("So \\(x\\) here.", "").then((html) => /<span class="tex-piece">.*?(?= here\.)/s.exec(html)[0]);
    const gaps = await page.evaluate((piece) => [...document.querySelectorAll(".md > *")].map((h) => {
        h.innerHTML = h.innerHTML.replace(/\\\([xy]\\\)/g, () => piece);
        const [a, b] = [...h.querySelectorAll(".tex-piece")].map((e) => e.getBoundingClientRect());
        return { level: h.localName, gap: b.top - a.bottom };
    }), piece);
    expect(gaps.map((g) => g.level)).toEqual(["h1", "h2", "h3", "h4", "h5", "h6"]);
    for (const { level, gap } of gaps) expect(gap, level).toBeGreaterThanOrEqual(-0.01);
});
