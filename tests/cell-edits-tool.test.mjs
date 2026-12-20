// CELL EDITS IN python_exec's RESULT (src/sw/worker-tools.ts `pythonShape`, src/python/python-tool.ts `format`;
// FILE_ATTACHMENTS.md, "A cell's edits as diffs", slice 2): the offscreen answer's `edits` become one line at the end of the
// result's content, on every path, for an attached cell and a leased one's late result; an answer without `edits` reads as before.
// The built worker with a fake offscreen document (ml-wire-harness.mjs), and the tool over a fake `ml` for the late formatter.
import { test } from "node:test";
import assert from "node:assert/strict";
import { wireRun } from "./ml-wire-harness.mjs";
import { cellEditsLine } from "../src/sw/sw-cell-edits-line.ts";
import { buildPythonTool } from "../src/python/python-tool.ts";
import { defineTool } from "../src/ml/ml-tool-factories.ts";

const T = { timeout: 30000 };
const EDITS = { files: [{ path: "agent/a.py", change: "edited", before: 3, after: 4, model: { added: 3, removed: 1 } }] };
const LINE = "[files: edited '/files/agent/a.py' (+3 -1)]";
const PY = [{ name: "python_exec", args: { code: "print(1)" } }];
/** The python_exec tool message the model was handed. */
const toolText = (r) => r.toolResults.at(-1) ?? assert.fail("no tool result");

/** The offscreen document's answer to a PY_RUN: `edits` ride on it only when the message asked (`msg.edits === true`, src/offscreen.ts), as the real one does. */
const offscreenAnswer = (answer, edits = EDITS) => (msg) => (msg.edits === true ? { ...answer, edits } : answer);

/** python_exec over a fake `ml` whose pythonExec answers `answer`. */
function pyTool(answer) {
    const seen = {};
    const ml = { defineTool, _queryAll: () => [], pythonExec: async (code, opts) => { seen.opts = opts; return answer; }, _mintToken: async () => "@pt:abcdef12" };
    return { tool: buildPythonTool(ml), seen };
}

// --- the line at the end of the result ---

test("the pure line for the fixture is the one the rows below expect (guards the fixture)", () => {
    assert.equal(cellEditsLine(EDITS), LINE);
});

test("a worker python_exec whose offscreen answer carries edits: the content is the value, a blank line and the line, and no `edits` key is in the model's text, the step's stored result text or the args", T, async () => {
    const evs = [];
    const r = await wireRun(async () => {}, { calls: PY, onEvent: (e) => evs.push(e), pyAnswer: offscreenAnswer({ ok: true, value: 7, stdout: "" }) });
    const t = toolText(r);
    // The host appends its own notes (a cell outside the dialect says it asked) after the tool's content: the line follows the value.
    assert.ok(t.startsWith(`7\n\n${LINE}`), t);
    assert.ok(!t.includes('"edits"'), "the raw edits are not in what the model reads");
    assert.ok(!JSON.stringify(r.asked).includes('"edits"'));
    // The step's stored result (the `agent-step` event that carries it) is the text the model read: no key of the raw edits beside it.
    const done = evs.filter((e) => e?.kind === "agent-step" && e.tool === "python_exec" && e.result !== undefined);
    assert.equal(done.length, 1, "the fixture: one finished python_exec step");
    assert.equal(typeof done[0].result, "string");
    assert.ok(done[0].result.includes(LINE), "the fixture: the stored result is the one with the line");
    // The step's own `edits` field is the person's (slice 3); the result text beside it holds only the line.
    assert.ok(!done[0].result.includes('"edits"'), done[0].result);
});

test("a worker python_exec asks for its cell's edits: the PY_RUN carries `edits: true` (the answer reads edits only when asked, as offscreen does)", T, async () => {
    const r = await wireRun(async () => {}, { calls: PY, pyAnswer: offscreenAnswer({ ok: true, value: 7, stdout: "" }) });
    assert.equal(r.pyRuns.at(-1).edits, true);
    assert.ok(toolText(r).includes(LINE), "and so the line is there");
});

test("the same on the error path: `Python error: boom` and the line", T, async () => {
    const r = await wireRun(async () => {}, { calls: PY, pyAnswer: offscreenAnswer({ ok: false, error: "boom", stdout: "" }) });
    const t = toolText(r);
    assert.ok(t.startsWith("Python error: boom"), t);
    assert.ok(t.indexOf(`\n\n${LINE}`) > t.indexOf("boom"), t);
});

test("a None value, with edits, carries the line", T, async () => {
    const r = await wireRun(async () => {}, { calls: PY, pyAnswer: offscreenAnswer({ ok: true, value: null, stdout: "" }) });
    assert.ok(toolText(r).includes(`\n\n${LINE}`), toolText(r));
});

test("CONTROL (passes before the change): an answer with no `edits` gives content with no files line and no trailing blank lines", T, async () => {
    const r = await wireRun(async () => {}, { calls: PY, pyAnswer: () => ({ ok: true, value: 7, stdout: "", }) });
    const t = toolText(r);
    assert.ok(!t.includes("[files:"), t);
    assert.equal(t, t.trimEnd());
});

test("an answer whose edits name no file the model may be told of gives content byte-identical to one with no edits", T, async () => {
    const a = await wireRun(async () => {}, { calls: PY, pyAnswer: () => ({ ok: true, value: 7, stdout: "" }) });
    const b = await wireRun(async () => {}, { calls: PY, pyAnswer: offscreenAnswer({ ok: true, value: 7, stdout: "" }, { files: [] }) });
    assert.equal(toolText(b), toolText(a));
});

// --- the tool's own formatter ---

test("format appends the line to a value, to an error and to None, in the attached result", T, async () => {
    for (const answer of [{ ok: true, stdout: "", value: 5 }, { ok: true, stdout: "", value: null }, { ok: false, stdout: "", error: "boom" }]) {
        const { tool } = pyTool({ ...answer, filesLine: LINE });
        const out = await tool.run({ code: "x" });
        const text = typeof out === "string" ? out : out.content;
        assert.ok(text.endsWith(`\n\n${LINE}`), text);
    }
});

test("format with no filesLine, or an empty one, leaves the content untouched", T, async () => {
    const plain = await pyTool({ ok: true, stdout: "", value: 5 }).tool.run({ code: "x" });
    const empty = await pyTool({ ok: true, stdout: "", value: 5, filesLine: "" }).tool.run({ code: "x" });
    assert.deepEqual(empty, plain);
});

// --- a leased cell's late result ---

test("LEASED: a late result that carries a filesLine reads with the line at the end of its text", T, async () => {
    const { tool, seen } = pyTool({ detached: { text: "Detached: python_exec detached as task t000001" } });
    await tool.run({ code: "x" });
    const ok = await seen.opts.late({ ok: true, stdout: "hi\n", value: 42, filesLine: LINE });
    assert.equal(ok.status, "done");
    assert.ok(ok.text.endsWith(`\n\n${LINE}`), ok.text);
});

test("LEASED: a late Python error that carries a filesLine reads `Python error: ...` and the line", T, async () => {
    const { tool, seen } = pyTool({ detached: { text: "Detached: python_exec detached as task t000001" } });
    await tool.run({ code: "x" });
    const bad = await seen.opts.late({ ok: false, stdout: "", error: "boom", filesLine: LINE });
    assert.equal(bad.status, "failed");
    assert.match(bad.text, /Python error: boom/);
    assert.ok(bad.text.endsWith(`\n\n${LINE}`), bad.text);
});

test("LEASED: a late result with no filesLine is unchanged", T, async () => {
    const { tool, seen } = pyTool({ detached: { text: "Detached: python_exec detached as task t000001" } });
    await tool.run({ code: "x" });
    const ok = await seen.opts.late({ ok: true, stdout: "hi\n", value: 42 });
    assert.ok(!ok.text.includes("[files:"));
});

// --- the person's rows on the stored step (slice 3) ---

const CANARY = "ROWCANARY-7Qx";
const ROWS = [{ kind: "del", text: `old ${CANARY}`, a: 1 }, { kind: "add", text: `new ${CANARY}`, b: 1 }];
const WITH_ROWS = { files: [{ path: "agent/a.py", change: "edited", before: 3, after: 4, model: { added: 3, removed: 1 }, rows: ROWS }, { path: "agent/b.bin", change: "edited", before: 5, after: 6, stat: "binary" }] };
/** The finished python_exec `agent-step` events of a run. */
const pySteps = (evs) => evs.filter((e) => e?.kind === "agent-step" && e.tool === "python_exec" && e.result !== undefined);

test("the stored step carries the person's `edits`: every entry as the close gave it, rows and sizes, without the model's counts", T, async () => {
    const evs = [];
    await wireRun(async () => {}, { calls: PY, onEvent: (e) => evs.push(e), pyAnswer: offscreenAnswer({ ok: true, value: 7, stdout: "" }, WITH_ROWS) });
    const [st] = pySteps(evs);
    assert.ok(st, "the fixture: one finished python_exec step");
    // As plain data: the event's objects were made in the worker's realm.
    assert.deepEqual(JSON.parse(JSON.stringify(st.edits ?? null)), { files: [{ path: "agent/a.py", change: "edited", before: 3, after: 4, rows: ROWS }, { path: "agent/b.bin", change: "edited", before: 5, after: 6, stat: "binary" }] });
});

test("the rows never reach the model: no row text in any message of any model call, while the step stores them", T, async () => {
    const evs = [];
    const r = await wireRun(async () => {}, { calls: [...PY, ...PY], onEvent: (e) => evs.push(e), pyAnswer: offscreenAnswer({ ok: true, value: 7, stdout: "" }, WITH_ROWS) });
    assert.ok(JSON.stringify(pySteps(evs)).includes(CANARY), "the control: the stored step holds the rows");
    assert.ok(!JSON.stringify(r.asked).includes(CANARY), "a model call carried a row's text");
    for (const t of r.toolResults) assert.ok(!t.includes(CANARY), t);
});

test("the error path stores the rows too", T, async () => {
    const evs = [];
    await wireRun(async () => {}, { calls: PY, onEvent: (e) => evs.push(e), pyAnswer: offscreenAnswer({ ok: false, error: "boom", stdout: "" }, WITH_ROWS) });
    assert.equal(pySteps(evs)[0].edits?.files[0].rows.length, ROWS.length);
});

test("CONTROL: an answer with no edits, or with none, stores no `edits` field on the step", T, async () => {
    for (const edits of [undefined, { files: [] }]) {
        const evs = [];
        await wireRun(async () => {}, { calls: PY, onEvent: (e) => evs.push(e), pyAnswer: edits ? offscreenAnswer({ ok: true, value: 7, stdout: "" }, edits) : () => ({ ok: true, value: 7, stdout: "" }) });
        assert.ok(!("edits" in pySteps(evs)[0]), JSON.stringify(pySteps(evs)[0]));
    }
});

test("STATED LIMIT: a leased cell's late result carries the line in its text and no rows anywhere", T, async () => {
    const { tool, seen } = pyTool({ detached: { text: "Detached: python_exec detached as task t000001" } });
    await tool.run({ code: "x" });
    // The late answer as the worker hands it (pythonShape ran), with the person's rows on it as the step's carrier would be.
    const out = await seen.opts.late({ ok: true, stdout: "", value: 1, filesLine: LINE, stepEdits: { files: [{ path: "agent/a.py", change: "edited", rows: ROWS }] } });
    assert.ok(out.text.endsWith(LINE), out.text);
    assert.ok(!JSON.stringify(out).includes(CANARY), JSON.stringify(out));
});

