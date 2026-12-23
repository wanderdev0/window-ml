// view-returned.test.mjs — a view over a step whose code returned JSON that our own lines surround in the model's copy:
// which part counts as the returned JSON, and that the compile (through the real loop's pointer) reads that same part
// (src/view/view-returned.ts; docs/spec/PROVENANCE_TEMPLATES.md, "Applying a compiled view"). The draw's rows are in
// sidebar-view-embed.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";

const { returnedJson } = await import("../src/view/view-returned.ts");
const { compileView, heldValues, compiled, viewPageWorld } = await import("../src/sw/sw-view-compile.ts");
const { runAgentLoop } = await import("../src/agent/agent-loop.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { PAGE_WORLD_HEAD } = await import("../src/agent/output-clip.ts");
const { MARKED_MODEL_LINE } = await import("../src/python/py-mark.ts");

const J = JSON.stringify({ hotels: [{ name: "Ambra", price: 89 }] });
const PRINTED = JSON.stringify({ hotels: [{ name: "Printed", price: 1 }] });
const py = (f = {}) => ({ type: "python-out", value: J, ...f });
const ex = (f = {}) => ({ type: "exec-out", value: J, ...f });
const TPL = "({ data }) => <Text>{data.hotels[0].name}</Text>";

/** One step run through the real loop, and the view compiled over the pointer it minted. */
async function throughLoop(tool, result, renderOut, madeBy = "worker") {
    const store = new TokenStore();
    let turn = 0;
    await runAgentLoop("t", { tools: [{ name: tool, description: "", parameters: { type: "object", properties: {} } }], maxSteps: () => 4, toolTokens: true, runHash: "runR", tokenStore: store }, {
        callModel: async () => turn++ === 0 ? { content: "", tool_calls: [{ id: "c1", name: tool, arguments: {} }] } : { content: "done", tool_calls: [] },
        runTool: async () => ({ result, renderOut, ...(madeBy ? { madeBy } : {}) }),
        autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, r) => m.push({ role: "tool", content: r }),
    });
    const [p] = store.all();
    assert.ok(p, "the step minted a pointer");
    const held = heldValues(store, async () => { throw new Error("nothing stored"); }, async () => []);
    return { p, r: await compileView(TPL, `@tool:${p.id}`, { runHash: "runR", seq: 9, n: 0 }, held) };
}

// --- what counts as the returned JSON ---

test("the returned JSON is the render's value, whatever our lines around it in the result", () => {
    for (const [why, render, result] of [
        ["the tables a cell read", py(), `[ml.table read] "current" (3×2).\n\n${J}`],
        ["why it asked", py(), `${J}\n\n${MARKED_MODEL_LINE}`],
        ["a cell that prints and returns", py({ stdout: PRINTED }), `stdout:\n${PRINTED}\n\n${J}`],
        ["an exec that prints and returns", ex({ stdout: PRINTED }), `console:\n${PRINTED}\n\nvalue: ${J}`],
        ["an array", ex({ value: "[1]" }), "console:\nx\n\nvalue: [1]"],
        ["a value the model was shown the start of", ex({ valueSeen: 10 }), `${J.slice(0, 10)}… [+30 truncated]`],
    ]) assert.equal(returnedJson(render, result, "worker"), render.value, why);
});

test("nothing counts as returned: no value, a scalar, text, a cut value, an error, a figure, a table, LaTeX, another tool", () => {
    for (const [why, render, result = J] of [
        ["no render", undefined],
        ["no value", { type: "exec-out", stdout: J }],
        ["a scalar", ex({ value: "12" }), "12"],
        ["a string that is not JSON", ex({ value: "[ml.table read] x" }), "[ml.table read] x"],
        ["a cut value", ex({ value: J.slice(0, -3) }), J],
        ["an error", ex({ error: "boom" })],
        ["a figure", py({ image: "data:image/png;base64,AA" })],
        ["a table", py({ df: { columns: ["a"], rows: [[1]] } })],
        ["LaTeX", py({ latex: true })],
        ["another tool's render", { type: "code", code: J }],
    ]) assert.equal(returnedJson(render, result, "worker"), undefined, why);
});

test("a value the model did not read is not the returned JSON: the result holds another, or no worker made it", () => {
    assert.equal(returnedJson(ex(), PRINTED, "worker"), undefined, "the result shows a different value");
    assert.equal(returnedJson(ex({ valueSeen: 30 }), `${PRINTED.slice(0, 30)}…`, "worker"), undefined, "the shown start differs");
    for (const madeBy of ["page", undefined]) for (const result of [J, `value: ${J}`, `${PAGE_WORLD_HEAD}\n${J}`])
        assert.equal(returnedJson(ex(), result, madeBy), undefined, `${madeBy}: ${result.slice(0, 20)}`);
});

// --- the compile over the pointer the real loop mints ---

test("a view compiles over a cell's returned JSON behind the tables line, and over an exec that prints and returns", async () => {
    for (const [tool, result, render] of [
        ["python_exec", `[ml.table read] "current" (3×2).\n\n${J}\n\n${MARKED_MODEL_LINE}`, py()],
        ["exec", `console:\n${PRINTED}\n\nvalue: ${J}`, ex({ stdout: PRINTED })],
        // The printed JSON is longer than the result, so it is the pointer's fuller copy: the returned one still binds.
        ["python_exec", `[ml.table read] "current" (3×2).\n\nstdout:\n[{"pr…\n\n${J}`, py({ stdout: JSON.stringify([{ printed: "x".repeat(900) }]) })],
    ]) {
        const { p, r } = await throughLoop(tool, result, render);
        assert.ok(compiled(r), `${tool}: ${JSON.stringify(r)}`);
        assert.equal(p.returned, J);
        assert.equal(p.out, result, "the pointer still reads as the model saw the output");
    }
});

test("an exec the host ran in the page's world never compiles, whatever its result, its head line and its render say", async () => {
    const forged = { columns: ["a"], rows: [[1]] };
    for (const [why, result, render] of [
        ["the head line as written", `${PAGE_WORLD_HEAD}\n${J}`, ex()],
        ["the head line stripped", J, ex()],
        ["another head line", `(Ran in an isolated world)\n\n${J}`, ex()],
        ["JSON shaped into the render", "ok", ex()],
        ["a Python render", J, py()],
        ["a table render", J, { type: "table", ...forged }],
    ]) {
        const { p, r } = await throughLoop("exec", result, render, "page");
        assert.deepEqual(r, { errors: [{ line: 0, col: 0, text: viewPageWorld(`@tool:${p.id}`) }], more: 0 }, why);
        assert.equal(p.returned, undefined, why);
    }
});

test("UPGRADE: a step saved before madeBy, which no side is recorded for, keeps no returned value and reads as before; a result that is the JSON alone keeps no second copy", async () => {
    const unknown = await throughLoop("exec", `console:\nx\n\nvalue: ${J}`, ex(), null);
    assert.equal(unknown.p.returned, undefined);
    assert.ok(!compiled(unknown.r));
    for (const madeBy of ["worker", null]) {
        const alone = await throughLoop("exec", J, ex(), madeBy);
        assert.ok(compiled(alone.r), String(madeBy));
        assert.equal(alone.p.returned, undefined);
    }
});
