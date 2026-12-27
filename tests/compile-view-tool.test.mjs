// compile-view-tool.test.mjs — the `compile_view` tool (compile-view-tool.ts): its argument shape (exactly one bare
// handle, or one sentence), the same answer as `ml.view.compile` for the same arguments, its descriptor and registry
// entry, and the run's exports carrying the step (docs/spec/PROVENANCE_TEMPLATES.md, "The function form", "The compile
// step", "State"). The whole-run rows, the host's answer and the not-offered path, are in compile-view-host.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stubbed before its import below

const { compileViewTool, compileViewArgs, COMPILE_VIEW_NO_TEMPLATE, COMPILE_VIEW_ONE_HANDLE, COMPILE_VIEW_BARE_HANDLE, COMPILE_VIEW_PAGE_RUN, COMPILE_VIEW_NOT_RUN } = await import("../src/tools/compile-view-tool.ts");
const { compileView, compileAnswerText } = await import("../src/sw/sw-view-compile.ts");
const { defineTool } = await import("../src/ml/ml-tool-factories.ts");
const { builtinTool } = await import("../src/tools/tool-registry.ts");
const { toolToken } = await import("../src/util.ts");
const { ACCEPTED } = await import("./fixtures/view/accepted.mjs");
const { serializeSession } = await import("../src/sidebar/export/export.ts");
const { serializeSessionJson } = await import("../src/sidebar/export/export-json.ts");

const RUN = "runT";
const MINT = { runHash: RUN, seq: 3, n: 0 };
const T = `({ data }) => <Text>{data.a}</Text>`;
const ptrId = toolToken(RUN, 1);
const HANDLE = `@tool:${ptrId}`;

/** The run's held values over one JSON pointer holding `value`. */
const heldOver = (value) => {
    const p = { id: ptrId, tool: "fetch_url", kind: "json", t: 0, step: 1, out: JSON.stringify(value) };
    return { pointer: (id) => (id === ptrId ? p : null), readStored: async () => { throw new Error("none"); }, forms: async () => [] };
};
/** The tool as the run host builds it for one call: the shared compile at `MINT` over `value`, counting its calls. */
const toolOver = (value) => {
    const calls = [];
    const held = heldOver(value);
    const tool = compileViewTool(defineTool, { compile: (t, h) => { calls.push([t, h]); return compileView(t, h, MINT, held); } });
    return { tool, calls, held };
};

// --- the arguments: one bare handle, or one sentence ---

test("compileViewArgs takes a template and exactly one bare handle, and refuses every other shape with its one sentence", () => {
    assert.deepEqual(compileViewArgs({ template: T, tokens: [HANDLE] }), { template: T, handle: HANDLE });
    const cases = [
        [{ tokens: [HANDLE] }, COMPILE_VIEW_NO_TEMPLATE, "no template"],
        [{ template: "", tokens: [HANDLE] }, COMPILE_VIEW_NO_TEMPLATE, "an empty template"],
        [{ template: "  \n", tokens: [HANDLE] }, COMPILE_VIEW_NO_TEMPLATE, "a blank template"],
        [{ template: 7, tokens: [HANDLE] }, COMPILE_VIEW_NO_TEMPLATE, "a template that is not text"],
        [{ template: T }, COMPILE_VIEW_ONE_HANDLE, "no tokens"],
        [{ template: T, tokens: [] }, COMPILE_VIEW_ONE_HANDLE, "tokens of length 0"],
        [{ template: T, tokens: [HANDLE, HANDLE] }, COMPILE_VIEW_ONE_HANDLE, "tokens of length 2"],
        [{ template: T, tokens: HANDLE }, COMPILE_VIEW_ONE_HANDLE, "tokens as a bare string"],
        [{ template: T, tokens: { 0: HANDLE, length: 1 } }, COMPILE_VIEW_ONE_HANDLE, "an array-like object"],
        [{ template: T, tokens: [7] }, COMPILE_VIEW_BARE_HANDLE, "a number"],
        [{ template: T, tokens: [null] }, COMPILE_VIEW_BARE_HANDLE, "null"],
        [{ template: T, tokens: [{ token: HANDLE }] }, COMPILE_VIEW_BARE_HANDLE, "an object carrying a handle"],
        [{ template: T, tokens: [[HANDLE]] }, COMPILE_VIEW_BARE_HANDLE, "a nested list"],
        [{ template: T, tokens: [`${HANDLE} | head -3`] }, COMPILE_VIEW_BARE_HANDLE, "a handle with a pipe"],
        [{ template: T, tokens: [`${HANDLE}|head`] }, COMPILE_VIEW_BARE_HANDLE, "a handle with a pipe and no space"],
        [{ template: T, tokens: [`@view:${ptrId}`] }, COMPILE_VIEW_BARE_HANDLE, "a view id"],
        [{ template: T, tokens: [ptrId] }, COMPILE_VIEW_BARE_HANDLE, "an id with no @tool:"],
        [{ template: T, tokens: [` ${HANDLE}`] }, COMPILE_VIEW_BARE_HANDLE, "a handle with a leading space"],
        [{ template: T, tokens: ["@tool:\"d\""] }, COMPILE_VIEW_BARE_HANDLE, "a label reference"],
    ];
    for (const [args, error, why] of cases) assert.deepEqual(compileViewArgs(args), { error }, why);
});

test("compileViewArgs takes `@tool:<tool name>` as written, for the compile to bind; a label, a pipe or a slot after a name is still refused", () => {
    for (const handle of ["@tool:python_exec", "@tool:exec", "@tool:fetch_url"]) assert.deepEqual(compileViewArgs({ template: T, tokens: [handle] }), { template: T, handle }, handle);
    for (const handle of ["@tool:python_exec | head", "@tool:python_exec:out", "@tool:\"python_exec\"", "@tool:9lives", "@tool:python-exec"])
        assert.deepEqual(compileViewArgs({ template: T, tokens: [handle] }), { error: COMPILE_VIEW_BARE_HANDLE }, handle);
});

test("COMPILE_VIEW_BARE_HANDLE is the one sentence naming both forms", () => {
    assert.equal(COMPILE_VIEW_BARE_HANDLE, "Error: tokens[0] must be one @tool:<id> handle, as a step's result names it, or @tool:<tool name> for that tool's latest output, with no pipe; a @view: id is not a handle.");
});

test("a refused call compiles nothing: the tool answers the sentence and never calls the compile", async () => {
    const { tool, calls } = toolOver({ a: "x" });
    for (const args of [{ template: T, tokens: [] }, { template: T, tokens: [HANDLE, HANDLE] }, { template: T, tokens: [7] }, { template: T, tokens: [`${HANDLE} | head`] }, { tokens: [HANDLE] }])
        assert.match(await tool.run(args), /^Error: /, JSON.stringify(args));
    assert.equal(calls.length, 0);
});

test("the refusal sentences are model-facing: each is one line, names compile_view or tokens, and carries no double space", () => {
    for (const s of [COMPILE_VIEW_NO_TEMPLATE, COMPILE_VIEW_ONE_HANDLE, COMPILE_VIEW_BARE_HANDLE, COMPILE_VIEW_PAGE_RUN, COMPILE_VIEW_NOT_RUN]) {
        assert.ok(s.startsWith("Error: "), s);
        assert.ok(!s.includes("\n") && !s.includes("  "), s);
        assert.match(s, /compile_view|tokens/, s);
    }
});

test("NO ORACLE: a shape refusal is the same whether the handle exists, and nothing is looked up for it", async () => {
    const shapes = [(h) => ({ template: T, tokens: [] }), (h) => ({ template: T, tokens: [h, h] }), (h) => ({ template: T, tokens: [`${h} | head`] }),
        (h) => ({ tokens: [h] }), (h) => ({ template: T, tokens: [`@view:${h.slice(6)}`] })];
    const forged = `@tool:${toolToken("nobody", 4)}`;
    for (const shape of shapes) {
        const looked = [];
        const spy = (held) => ({ ...held, pointer: (id) => { looked.push(id); return held.pointer(id); } });
        const answer = async (h, held) => compileViewTool(defineTool, { compile: (t, hh) => compileView(t, hh, MINT, spy(held)) }).run(shape(h));
        const held = await answer(HANDLE, heldOver({ a: "x" })), none = await answer(forged, heldOver({ a: "x" }));
        assert.match(held, /^Error: /);
        assert.equal(held, none, `${JSON.stringify(shape(HANDLE))}: a held and a forged handle get the same refusal`);
        assert.deepEqual(looked, [], "a shape refusal looks nothing up");
    }
});

test("NO ORACLE: a forged handle, another run's and another session's all answer the compile's one unknown-handle text", async () => {
    const held = heldOver({ a: "x" });
    const tool = compileViewTool(defineTool, { compile: (t, h) => compileView(t, h, MINT, held) });
    const forms = [];
    for (const h of [`@tool:${toolToken("nobody", 4)}`, `@tool:${toolToken("runOther", 1)}`, `@tool:${toolToken("sessionOther:run", 1)}`, `@tool:${toolToken(RUN, 9)}`]) {
        const got = await tool.run({ template: T, tokens: [h] });
        assert.match(got, new RegExp(`unknown handle ${h}`), h);
        forms.push(got.split(h).join("<h>"));
    }
    assert.equal(new Set(forms).size, 1, `one text, but for the handle it names: ${forms.join(" | ")}`);
});

// --- the same answer as ml.view.compile ---

test("PARITY: for every accepted fixture the tool's answer is the function's result as text, at the same mint", async () => {
    for (const f of ACCEPTED) {
        const { tool, calls, held } = toolOver(f.value);
        const got = await tool.run({ template: f.template, tokens: [HANDLE] });
        assert.equal(got, compileAnswerText(await compileView(f.template, HANDLE, MINT, held)), f.name);
        assert.deepEqual(calls, [[f.template, HANDLE]], `${f.name}: one compile, of exactly the template and the handle`);
        assert.match(got, /^compiled @view:/, f.name);
    }
});

test("PARITY: an error answers the same text from both: a level-1 error, a level-2 mismatch, an unknown handle, a cut value", async () => {
    const other = `@tool:${toolToken(RUN, 9)}`;
    const cases = [
        ["({ data }) => <Text>{1+1}</Text>", HANDLE, { a: "x" }, "level 1"],
        ["({ data }) => <Text>{data.missing}</Text>", HANDLE, { a: "x" }, "level 2"],
        [T, other, { a: "x" }, "a handle the run does not hold"],
        [T, HANDLE, "not json {", "a value that is not one JSON value"],
    ];
    for (const [tpl, h, value, why] of cases) {
        const held = value === "not json {" ? { ...heldOver({}), pointer: (id) => (id === ptrId ? { id: ptrId, tool: "fetch_url", kind: "json", t: 0, step: 1, out: value } : null) } : heldOver(value);
        const tool = compileViewTool(defineTool, { compile: (t, hh) => compileView(t, hh, MINT, held) });
        const got = await tool.run({ template: tpl, tokens: [h] });
        assert.equal(got, compileAnswerText(await compileView(tpl, h, MINT, held)), why);
        assert.match(got, /^not compiled, \d+ errors?/, why);
    }
});

// --- the descriptor and its registry entry ---

test("the descriptor: never gated, its run refuses without the host's compile (after the shape check), and its registry entry", async () => {
    const d = compileViewTool(defineTool);
    assert.equal(d.name, "compile_view");
    assert.ok(!d.requiresApproval, "not gated: it reads only what the run holds and answers no value");
    assert.deepEqual(d.parameters.required, ["template", "tokens"]);
    assert.equal(await d.run({ template: T, tokens: [HANDLE] }), COMPILE_VIEW_NOT_RUN);
    assert.equal(await d.run({ template: T, tokens: [] }), COMPILE_VIEW_ONE_HANDLE, "the shape is checked first, wherever it runs");
    const entry = builtinTool("compile_view");
    assert.ok(entry, "declared in the tool registry");
    assert.deepEqual({ gated: entry.gated, citable: entry.citable, realm: entry.realm }, { gated: false, citable: false, realm: "worker" });
});

// --- the log and the exports carry what the model saw ---

test("EXPORTS: run.md and run.json carry a compile_view step's template, handle and compile answer", async () => {
    const { tool } = toolOver({ a: "x" });
    const answer = await tool.run({ template: T, tokens: [HANDLE] });
    const s = {
        hash: "cv1", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "show it",
        answers: [{ text: "done", ts: 3, atStep: 1, status: "ok" }],
        steps: [{ step: 1, localStep: 1, tool: "compile_view", arguments: { template: T, tokens: [HANDLE] }, result: answer }],
    };
    const { md } = serializeSession(s);
    const json = serializeSessionJson(s);
    const viewLine = answer.split("\n")[0];
    for (const [name, text] of [["run.md", md], ["run.json", json]]) {
        assert.ok(text.includes("data.a"), `${name}: the template`);
        assert.ok(text.includes(HANDLE), `${name}: the handle`);
        assert.ok(text.includes(viewLine), `${name}: the compile answer`);
    }
});

// --- the offer and the lists that pin it: one line each, kept in step ---

test("handover-offer's pinned withheld set holds compile_view whatever OFFER_COMPILE_VIEW says: a page-built run cannot use it", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
    const offer = /export const OFFER_COMPILE_VIEW = (true|false);/.exec(read("../src/sw/sw-run-start.ts"));
    assert.ok(offer, "positive control: the offer is one boolean constant in sw-run-start.ts");
    const withheld = /^const WITHHELD = (\[[^\]]*\]);$/m.exec(read("./handover-offer.test.mjs"));
    assert.ok(withheld, "positive control: handover-offer.test.mjs pins its withheld set on one line");
    const names = JSON.parse(withheld[1]);
    assert.ok(names.includes("read_pages"), "positive control: the parsed set is the pinned one");
    const { PAGE_RUN_UNUSABLE_BUILTINS } = await import("../src/sw/sw-runs.ts");
    assert.ok(PAGE_RUN_UNUSABLE_BUILTINS.has("compile_view"), "a page-built run drops compile_view (sw-runs.ts)");
    assert.ok(names.includes("compile_view"), `the offer is ${offer[1]}: a hand-over still withholds compile_view, so WITHHELD in tests/handover-offer.test.mjs must name it`);
});

// --- agent_api_docs: `view` asked for as a member ---

test("agent_api_docs answers view, by any of its spellings, with how to call it, and only for a run that has compile_view", async () => {
    const { apiDocsTool, VIEW_MEMBER_DOC } = await import("../src/tools/api-docs-tool.ts");
    const t = apiDocsTool((d) => d, { invocation: async () => null, config: async () => null });
    const ask = (members, has) => t.run({ members }, { hasTool: (n) => n === has, docsMemory: { sinceDocs: 0, shown: new Set() } });
    for (const name of ["view", "view.compile", "ml.view", "ml.view.compile"]) assert.equal(await ask([name], "compile_view"), `> ${VIEW_MEMBER_DOC}`, name);
    assert.match(await ask(["view"], "exec"), /Not found: view/);
});

test("agent_api_docs adds view's Python spelling only in a run the worker drives that has python_exec", async () => {
    const { apiDocsTool, VIEW_MEMBER_DOC, VIEW_MEMBER_CELL_DOC } = await import("../src/tools/api-docs-tool.ts");
    const ask = (jsNames, ...has) => apiDocsTool((d) => d, { invocation: async () => null, config: async () => null, jsNames: () => jsNames })
        .run({ members: ["view"] }, { hasTool: (n) => has.includes(n), docsMemory: { sinceDocs: 0, shown: new Set() } });
    assert.equal(await ask(true, "compile_view", "python_exec"), `> ${VIEW_MEMBER_DOC}. ${VIEW_MEMBER_CELL_DOC}`);
    assert.equal(await ask(true, "compile_view"), `> ${VIEW_MEMBER_DOC}`, "no python_exec");
    assert.equal(await ask(false, "compile_view", "python_exec"), `> ${VIEW_MEMBER_DOC}`, "a run its page drives");
});
