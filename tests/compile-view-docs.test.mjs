// compile-view-docs.test.mjs — what a model reads about compile_view (tool-details.ts `compile_view`, api-docs-tool.ts
// `viewsSection`): the worked example's two answers are the compiler's own, every template in the served text compiles at
// level 1, no run of two spaces anywhere in it, and none of it is served to a run that does not have the tool
// (docs/spec/PROVENANCE_TEMPLATES.md, "How the model learns of it"; the whole-run rows are in compile-view-host.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";

const { TOOL_DETAILS, VIEW_DOCS_EXAMPLE, toolDetailsSection } = await import("../src/tools/tool-details.ts");
const { viewsSection, VIEWS_GLOSS } = await import("../src/tools/api-docs-tool.ts");
const { compileViewTool } = await import("../src/tools/compile-view-tool.ts");
const { defineTool } = await import("../src/ml/ml-tool-factories.ts");
const { compileView, compileAnswerText } = await import("../src/sw/sw-view-compile.ts");
const { checkTemplate } = await import("../src/view/view-compile.ts");
const { toolToken } = await import("../src/util.ts");

const SHOWN = "@tool:3c9e41a";
/** The example's fixture: a run "r", its pointer at seq 1 holding the example's value, compiled at seq 2. */
async function compileExample(template) {
    const id = toolToken("r", 1), h = `@tool:${id}`;
    const held = { pointer: (x) => (x === id ? { id, tool: "fetch_url", kind: "json", t: 0, step: 1, out: JSON.stringify(VIEW_DOCS_EXAMPLE.value) } : null), readStored: async () => "", forms: async () => [] };
    return compileAnswerText(await compileView(template, h, { runHash: "r", seq: 2, n: 0 }, held)).replaceAll(h, SHOWN);
}
const served = () => toolDetailsSection("compile_view", () => true);

// --- the worked example is the compiler's own answer ---

test("the example's wrong template answers exactly the error line the docs show, and the fixed one the compiled lines", async () => {
    assert.equal(await compileExample(VIEW_DOCS_EXAMPLE.bad), VIEW_DOCS_EXAMPLE.badAnswer);
    assert.equal(await compileExample(VIEW_DOCS_EXAMPLE.bad.replace("h.link", "h.url")), VIEW_DOCS_EXAMPLE.goodAnswer);
    for (const a of [VIEW_DOCS_EXAMPLE.badAnswer, VIEW_DOCS_EXAMPLE.goodAnswer]) assert.ok(served().includes(a), "the served text carries the answer as compiled");
});

test("every template the served text gives as a template argument passes level 1, and each is the example's", () => {
    const templates = [...served().matchAll(/template: ("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
    assert.ok(templates.length >= 1, "the example's template is found");
    for (const t of templates) {
        assert.deepEqual(checkTemplate(t).errors, [], t);
        assert.equal(t, VIEW_DOCS_EXAMPLE.bad);
    }
});

// --- model-facing text: no padding ---

test("no run of two spaces in the compile_view section, the Views section, its gloss, or the tool's own texts", () => {
    const d = compileViewTool(defineTool);
    const texts = { section: served(), details: TOOL_DETAILS.compile_view, views: viewsSection(() => true), gloss: VIEWS_GLOSS, description: d.description, params: JSON.stringify(d.parameters) };
    for (const [name, t] of Object.entries(texts)) {
        assert.ok(t.length > 0, name);
        assert.ok(!/ {2}/.test(t), `${name} has a run of two spaces: ${JSON.stringify(t.match(/.{0,30} {2}.{0,30}/)?.[0])}`);
    }
});

// --- served only to a run that has the tool ---

test("without the tool: no compile_view reference and an empty Views body; with it, both", () => {
    const without = toolDetailsSection("compile_view", (n) => n !== "compile_view");
    assert.match(without, /^No tool reference for `compile_view`\./);
    assert.ok(!without.includes("A view is"), "none of the reference's text");
    assert.equal(viewsSection(() => false), "");
    assert.match(served(), /^## Tool reference: `compile_view`/);
    assert.match(viewsSection((n) => n === "compile_view"), /^## Views\n/);
});
