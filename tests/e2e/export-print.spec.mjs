// export-print.spec.mjs — how the print document (the PDF export's source) lays out on paper, in a real browser.
// It is the exporter itself with its own styles, bundled as the build bundles it. docs/dev/export.md.

import { build } from "esbuild";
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
