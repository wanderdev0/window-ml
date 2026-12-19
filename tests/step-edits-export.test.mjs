// step-edits-export.test.mjs — a python_exec step's stored `edits` (FILE_ATTACHMENTS.md, "A cell's edits as diffs", slice 3)
// in both exports: the JSON export carries the field as stored, the published schema declares it, and the Markdown export
// shows each file the cell changed with its diff or its sizes, beside the `[files:]` line the model read (unchanged).

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSchema } from "../scripts/gen-export-schema.mjs";
import { validate } from "./helpers-validate.mjs";
import "./stub-css.mjs";   // export.ts imports a bundled .css (hljs theme): stubbed before the import below
const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession } = await import("../src/sidebar/export/export.ts");

const LINE = "[files: edited '/files/agent/a.py' (+1 -1); edited '/files/agent/b.bin' (binary)]";
const EDITS = { files: [
    { path: "agent/a.py", change: "edited", before: 9, after: 9, rows: [{ kind: "same", text: "keep", a: 1, b: 1 }, { kind: "del", text: "old = 1", a: 2 }, { kind: "add", text: "new = 2", b: 2 }] },
    { path: "agent/b.bin", change: "edited", before: 5, after: 6, stat: "binary" },
    { path: "agent/big.txt", change: "edited", before: 100, after: 200, stat: "long" },
], more: 3 };
const session = (edits) => ({
    hash: "sedx0001", kind: "agent", model: "m", tag: "session",
    createdTs: 1_700_000_000_000, lastTs: 1_700_000_009_000, status: "ok", config: {}, turns: [], task: "edit a file", maxSteps: 20,
    steps: [{ step: 1, seq: 1, ts: 1_700_000_001_000, tool: "python_exec", arguments: { code: "x" }, result: `None\n\n${LINE}`, ...(edits ? { edits } : {}) }],
    answers: [], summary: "",
});

// --- the JSON export ---

test("the JSON export carries a step's `edits` as stored", () => {
    const st = sessionToJson(session(EDITS)).session.steps[0];
    assert.deepEqual(st.edits, EDITS);
    assert.equal(st.result, `None\n\n${LINE}`, "the result the model read is unchanged beside it");
});

test("the published schema declares the step's `edits`, and an export with it validates", () => {
    const schema = buildSchema();
    const step = (schema.$defs ?? schema.definitions).ExportStep;
    assert.ok(step.properties.edits, "ExportStep has no `edits` property");
    assert.deepEqual(validate(sessionToJson(session(EDITS)), schema), []);
});

test("UPGRADE: a step stored before slice 3 (no `edits`) exports with no `edits` key, as before", () => {
    const st = sessionToJson(session()).session.steps[0];
    assert.ok(!("edits" in st), JSON.stringify(st));
});

// --- the Markdown export ---

test("the Markdown export shows each changed file: a diff for one with rows, its sizes and why for one without, and the count past the stored entries", () => {
    const { md } = serializeSession(session(EDITS));
    assert.match(md, /agent\/a\.py/);
    assert.match(md, /```diff\n[\s\S]*-old = 1\n\+new = 2[\s\S]*```/, "the diff of a.py, as a fenced diff");
    assert.match(md, /agent\/b\.bin[^\n]*5[^\n]*6/, "b.bin's sizes before and after");
    assert.match(md, /agent\/big\.txt[^\n]*too long to keep/, "big.txt says its diff was too long to keep");
    assert.match(md, /and 3 more/);
    assert.ok(md.includes(LINE), "the line the model read is still in the export");
});

test("UPGRADE: a step with no `edits` gives the Markdown it gave before slice 3", () => {
    const { md } = serializeSession(session());
    assert.ok(!/```diff/.test(md), md);
    assert.ok(!/too long to keep|and \d+ more/.test(md), md);
});

// --- a name the model chose, in the Markdown export ---

/** The Markdown export's `File:` line for the one stored file, as written. */
const fileLine = (md) => md.split("\n").find((l) => l.startsWith("**File:**")) ?? assert.fail(`no File line:\n${md}`);
/** The `File:` line's code span: its delimiter and its text. The span is one span only when no backtick run inside it is
 *  as long as its delimiter (CommonMark), so that is checked too. */
function span(line) {
    const m = /^\*\*File:\*\* (`+)(?!`)([\s\S]*?)(?<!`)\1$/.exec(line) ?? assert.fail(line);
    for (const run of m[2].match(/`+/g) ?? []) assert.notEqual(run.length, m[1].length, `a run inside closes the span early: ${line}`);
    return { delim: m[1], text: m[2] };
}
const one = (path) => serializeSession(session({ files: [{ path, change: "edited", before: 1, after: 2, stat: "binary" }] })).md;

test("a path holding backticks stays inside its code span: the delimiter is longer than its longest backtick run", () => {
    const line = fileLine(one("agent/a``b`.py"));
    const { delim, text } = span(line);
    assert.ok(delim.length > 2, `delimiter ${delim} is not longer than the path's run of 2: ${line}`);
    assert.ok(text.includes("a``b`.py"), line);
});

test("a path that would form a link stays text: no link outside the code span", () => {
    const line = fileLine(one("agent/`[x](https://evil.example)`.py"));
    assert.ok(span(line).text.includes("[x](https://evil.example)"), `the link text left the span: ${line}`);
});

test("a path holding a newline or a bidi control is written as its escape, the way the model's line quotes it, and forges no line", () => {
    const md = one("agent/x\n\n# FORGED\u202Egnp.py");
    assert.ok(!md.split("\n").some((l) => l.startsWith("# FORGED")), "the path started a heading of its own");
    const line = fileLine(md);
    assert.ok(line.includes("\\u{A}\\u{A}# FORGED\\u{202E}gnp.py"), line);
    assert.ok(!/[\u202E]/.test(md), "the bidi control is in the export raw");
});

test("a value with no backtick is one plain pair of backticks around it, byte for byte what the export wrote before", () => {
    const line = fileLine(serializeSession(session(EDITS)).md);
    assert.equal(line, "**File:** `'/files/agent/a.py' · 9 B → 9 B`");
});

/** The Markdown export of one python_install step whose card asked for `name`, its line that starts with `label`. The
 *  File line's value is a quoted path, so it never starts or ends with a backtick: the Install line, the same inline
 *  code, is where such a value reaches the export. */
function installLine(name, at) {
    const verdict = at === undefined ? { ok: true, files: [], totalBytes: 0, loaded: [] } : { ok: false, reason: "not-on-index", at };
    const st = { step: 1, seq: 1, ts: 1_700_000_001_000, tool: "python_install", arguments: { name }, result: "",
        renderIn: { type: "packages", ecosystem: "pypi", request: { name }, verdict } };
    const md = serializeSession({ ...session(), steps: [st] }).md;
    return md.split("\n").find((l) => /^\*\*Install( refused)?:\*\*/.test(l)) ?? assert.fail(`no Install line:\n${md}`);
}

test("a value starting or ending with a backtick gets a space inside each end, so its backtick is text and not part of the delimiter", () => {
    assert.equal(installLine("`a`"), "**Install:** `` `a` ``");
    assert.equal(installLine("`a", "x"), "**Install refused:** `` `a: not-on-index at x ``");
    assert.equal(installLine("a", "x`"), "**Install refused:** `` a: not-on-index at x` ``");
    assert.equal(installLine("a`b"), "**Install:** ``a`b``", "a backtick inside only: no pad");
});

// --- what the stored rows are ---

test("STATED LIMIT: a step's rows are a snapshot of what was visible at the close: the export carries them as stored, with no re-filter by the hide rule today", () => {
    // `agent/.env` is hidden by the built-in rule now; at the close of this cell it was not (a rule added since). The
    // export holds no hide predicate (FILE_ATTACHMENTS.md, "A cell's edits as diffs"): the person's own record keeps it.
    const edits = { files: [{ path: "agent/.env", change: "edited", before: 4, after: 5, rows: [{ kind: "add", text: "K=*****", b: 1 }] }] };
    assert.deepEqual(sessionToJson(session(edits)).session.steps[0].edits, edits);
});
