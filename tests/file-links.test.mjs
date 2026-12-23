// What a `[label](/files/…)` in a reply draws where its name or label carries characters the drawing itself uses (docs/spec/LINKS.md, "Slice 4a").
// Who may name what, and what a click may do, is tests/redteam-file-links.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
const { markdown } = await import("../src/sidebar/format.ts");
const { parseFileLink } = await import("../src/sidebar/transcript/file-links.ts");

const { installTooltipLayer } = await import("../src/sidebar/tooltip-layer.ts");

const { document } = new JSDOM("<body></body>", { pretendToBeVisual: true }).window;
/** The element a reply draws, read back as a browser parsed it, never as markup. */
const draw = (md) => { const d = document.createElement("div"); d.innerHTML = markdown(md, { math: true, file: parseFileLink }); return d; };
const PLAIN = ["class", "data-file", "data-tip", "type"];

// --- a name the drawing's own syntax could read ---

test("a name with quotes, angle brackets or an ampersand reads back whole, from the tip and the path", () => {
    for (const name of [`a"b.txt`, `a'b.txt`, "<b>x</b>", "a&amp;b", "a&b", `x"onmouseover="alert`, "&#64;&quot;", "**x**", "_a_.md", "[x].md", "a/b"]) {
        for (const written of [name.replace(/\//g, "%2F"), encodeURIComponent(name)]) {
            const btn = draw(`see [it](/files/agent/${written}) now`).querySelector("button.md-file");
            if (name.includes("/")) { assert.equal(btn, null, `${written}: an escaped slash is no name`); continue; }
            assert.ok(btn, written);
            assert.equal(btn.getAttribute("data-file"), `agent/${name}`, written);
            assert.equal(btn.getAttribute("data-tip"), `/files/agent/${name}`, written);
            assert.deepEqual(btn.getAttributeNames().sort(), PLAIN, written);
            assert.equal(btn.textContent, "it");
            assert.equal(btn.children.length, 0);
        }
    }
});

test("the tip a pointer draws shows such a name as text, markdown and HTML included", () => {
    const stop = installTooltipLayer(document, document);
    try {
        for (const name of [`a"b.txt`, `"><img src=x>.txt`, "<b>x<b>", "**x**", "`x`", "&lt;", "[x](msg:-1)"]) {
            const d = draw(`[it](/files/agent/${encodeURIComponent(name).replace(/\(/g, "%28").replace(/\)/g, "%29")})`);
            document.body.appendChild(d);
            d.querySelector("button.md-file").dispatchEvent(new document.defaultView.Event("pointerover", { bubbles: true }));
            const tip = document.querySelector(".tt-layer");
            assert.equal(tip.hidden, false, name);
            assert.equal(tip.textContent, `/files/agent/${name}`);
            assert.equal(tip.children.length, 0, `${name}: no element from the name`);
            d.remove();
        }
    } finally { stop(); }
});

test("a name that spells one of the renderer's placeholders is that name, never what the placeholder holds", () => {
    for (const ph of ["@@MATH0@@", "@@CODE0@@", "@@IS0@@"]) {
        const d = draw(`$x^2$ and \`code\` and [it](/files/agent/${encodeURIComponent(ph)})\n\n\`\`\`js\n1\n\`\`\``);
        const btn = d.querySelector("button.md-file");
        assert.equal(btn.getAttribute("data-file"), `agent/${ph}`);
        assert.equal(btn.getAttribute("data-tip"), `/files/agent/${ph}`);
        assert.deepEqual(btn.getAttributeNames().sort(), PLAIN);
    }
});

test("a target that a code span or math is drawn inside stays text; escaped, it is the name", () => {
    for (const [raw, escaped, name] of [["a`b`c", "a%60b%60c", "a`b`c"], ["$a$.txt", "%24a%24.txt", "$a$.txt"]]) {
        const d = draw(`[it](/files/agent/${raw})`);
        assert.equal(d.querySelector("button"), null, raw);
        assert.match(d.textContent, /^\[it\]\(\/files\/agent\//, raw);
        assert.equal(draw(`[it](/files/agent/${escaped})`).querySelector("button").getAttribute("data-file"), `agent/${name}`);
    }
});

// --- what a label holds ---

test("a citation written in a label is the label's text", () => {
    for (const cite of ["@tool:abc123", "@view:abc123", "[1](@tool:abc123)"]) {
        const btn = draw(`[see ${cite} here](/files/agent/x.csv)`).querySelector("button.md-file");
        assert.ok(btn, cite);
        assert.equal(btn.textContent, `see ${cite} here`);
        assert.equal(btn.children.length, 0);
    }
});
