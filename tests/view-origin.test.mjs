// view-origin.test.mjs — the class of a view's leaves comes from the ORIGIN of the bound pointer: VERBATIM only for a
// direct tool call's output, COMPUTED for everything else (docs/spec/PROVENANCE_TEMPLATES.md, "A value the run's code
// made"). The one class function (`pointerOriginClass`), its use at compile (the worker's pointer) and at draw (the
// stored step), the note the model reads, and the export.
import { test } from "node:test";
import assert from "node:assert/strict";

const { pointerOriginClass, builtinTool, defineBuiltinTool } = await import("../src/tools/tool-registry.ts");
const { viewOriginOf, renderView } = await import("../src/view/view-render.ts");
const { drawViewEmbed, stepOrigin } = await import("../src/view/view-embed.ts");
const { checkTemplate } = await import("../src/view/view-compile.ts");
const { toolToken } = await import("../src/util.ts");
const { viewId } = await import("../src/view/view-id.ts");

const RUN = "runA";
const TPL = "({ data }) => <Stack><Text>{data.total}</Text><Link href={data.url}>{data.name}</Link></Stack>";
const VALUE = { total: "Refund approved", url: "https://example.com/a", name: "Ambra" };
const ptr = (seq, fields) => ({ id: toolToken(RUN, seq), tool: "fetch_url", kind: "json", t: 0, step: seq, seq, out: JSON.stringify(VALUE), ...fields });
const held = (pointers) => {
    const byId = new Map(pointers.map(p => [p.id, p]));
    return { pointer: (id) => byId.get(id) ?? null, readStored: async () => { throw new Error("none"); }, forms: async () => [] };
};
const compile = (p) => compileView(TPL, `@tool:${p.id}`, { runHash: RUN, seq: 9, n: 0 }, held([p]));
const cells = (n) => ("name" in n ? [...Object.values(n.attrs), ...n.children.flatMap(cells)] : [n]);
const classes = (d) => cells(d).filter((c) => c.cls !== "literal").map((c) => c.cls);
const tree = () => checkTemplate(TPL).tree;

// --- the one class function: a builtin is direct only where it says so ---

test("pointerOriginClass: a builtin is direct only where its declaration says direct; exec, python_exec and the tools that return no value of a call are computed", () => {
    for (const t of ["fetch_url", "findByText", "pageInfo", "agent_api_docs", "read_pages"]) {
        assert.equal(pointerOriginClass(t), "direct", t);
        assert.equal(builtinTool(t).direct, true, t);
    }
    // dereference reads a pointer the run holds, whatever minted it (an exec's included): its piped pointer is not a direct call's output.
    // look and locate answer a question the model wrote, so their text can be steered to any string: not a copy.
    for (const t of ["exec", "python_exec", "dereference", "look", "locate", "compile_view", "task", "answer", "click", "navigate", "change_setting"]) {
        assert.equal(pointerOriginClass(t), "computed", t);
        assert.notEqual(builtinTool(t)?.direct, true, t);
    }
});

test("pointerOriginClass: a builtin declared without `direct` fails closed; a tool that is not a builtin is a direct call; a missing name is computed", () => {
    defineBuiltinTool({ name: "test_undeclared_builtin", factories: ["src/tools/tools.ts"], gated: false, citable: true, realm: "worker", cardLine: null });
    assert.equal(pointerOriginClass("test_undeclared_builtin"), "computed");
    for (const t of ["some_site_tool", "mcp__server__fn", "Fetch_URL", "exec ", "__proto__", "constructor", "toString"]) assert.equal(pointerOriginClass(t), "direct", t);
    for (const t of ["", undefined, null, 5, {}]) assert.equal(pointerOriginClass(t), "computed", String(t));
});

test("viewOriginOf: VERBATIM for a direct call, otherwise COMPUTED carrying the tool and the step it came from", () => {
    assert.deepEqual(viewOriginOf("fetch_url", { step: 1 }), { cls: "verbatim" });
    assert.deepEqual(viewOriginOf("some_site_tool"), { cls: "verbatim" });
    assert.deepEqual(viewOriginOf("exec", { step: 3, seq: 6 }), { cls: "computed", from: { tool: "exec", step: 3, seq: 6 } });
    assert.deepEqual(viewOriginOf(undefined), { cls: "computed", from: {} });
});

// --- the compile answer the model reads says nothing of the class ---

test("compileAnswerText over any origin is the same three lines: no class word", async () => {
    const { compileView, compileAnswerText } = await import("../src/sw/sw-view-compile.ts");
    const run = async (tool) => {
        const p = { id: toolToken(RUN, 3), tool, kind: "json", t: 0, step: 3, out: JSON.stringify(VALUE) };
        const r = await compileView(TPL, `@tool:${p.id}`, { runHash: RUN, seq: 9, n: 0 }, { pointer: (id) => (id === p.id ? p : null), readStored: async () => "", forms: async () => [] });
        return compileAnswerText(r);
    };
    const [ex, fx] = [await run("exec"), await run("fetch_url")];
    assert.equal(ex.replace(/@view:\S+ for @tool:\S+/, ""), fx.replace(/@view:\S+ for @tool:\S+/, ""));
    assert.doesNotMatch(ex, /comput|verbatim|copied/i);
});

// --- the render and the embed draw: the class of every leaf and attribute ---

test("renderView: a direct origin draws VERBATIM leaves and attributes, a computed one COMPUTED, and no origin given draws COMPUTED", () => {
    assert.deepEqual(classes(renderView(tree(), VALUE, { cls: "verbatim" })), ["verbatim", "verbatim", "verbatim"]);
    const c = renderView(tree(), VALUE, viewOriginOf("exec", { step: 3, seq: 6 }));
    assert.deepEqual(classes(c), ["computed", "computed", "computed"]);
    assert.deepEqual(cells(c).filter((x) => x.cls === "computed").map((x) => x.from), Array(3).fill({ tool: "exec", step: 3, seq: 6 }));
    assert.deepEqual(classes(renderView(tree(), VALUE)), ["computed", "computed", "computed"]);
});

test("drawViewEmbed over a stored step: the class comes from the step's tool, and a missing step is computed", () => {
    const rec = { template: TPL, handle: "@tool:abcdef5", n: 0 };
    rec.view = viewId({ runHash: RUN, seq: 2, n: 0 }, TPL, rec.handle);
    const draw = (step) => drawViewEmbed(rec, rec.view.slice(6), JSON.stringify(VALUE), stepOrigin(step)).drawn;
    assert.deepEqual(classes(draw({ tool: "fetch_url", step: 1, seq: 1 })), ["verbatim", "verbatim", "verbatim"]);
    assert.deepEqual(classes(draw({ tool: "exec", step: 1, localStep: 4, seq: 1 })), ["computed", "computed", "computed"]);
    assert.deepEqual(cells(draw({ tool: "python_exec", step: 1, localStep: 4, seq: 7 }))[0].from, { tool: "python_exec", step: 4, seq: 7 });
    assert.deepEqual(classes(draw({ tool: "some_site_tool", step: 1 })), ["verbatim", "verbatim", "verbatim"]);
    assert.deepEqual(classes(draw({ step: 1 })), ["computed", "computed", "computed"]);
    assert.deepEqual(classes(draw(null)), ["computed", "computed", "computed"]);
});

// --- the export: a computed leaf is not called copied ---

test("the exports of a session whose view binds an exec output carry no copied mark: the output itself, as the step's result", async () => {
    await import("./stub-css.mjs");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    const handle = `@tool:${toolToken(RUN, 1)}`;
    const view = viewId({ runHash: RUN, seq: 2, n: 0 }, TPL, handle);
    const rec = { view, template: TPL, handle, n: 0 };
    const base = { hash: RUN, model: "m", tag: "session", kind: "agent", createdTs: 1, lastTs: 2, status: "done", config: { system: "s", tools: [] }, turns: [], task: "t" };
    const steps = [{ step: 1, seq: 1, tool: "exec", token: toolToken(RUN, 1), result: JSON.stringify(VALUE) }, { step: 2, seq: 2, tool: "compile_view", result: "compiled", views: [rec] }];
    const s = { ...base, steps, summary: `![h](@view:${view.slice(6)})` };
    const { md } = serializeSession(s);
    const json = JSON.stringify(sessionToJson(s));
    for (const out of [md, json]) assert.doesNotMatch(out, /copied|"cls"\s*:\s*"verbatim"|view-v\b/i);
});
