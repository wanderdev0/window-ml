// pause-site-export.test.mjs — what of a paused call reaches an export: `values` does, `site` does not. `site` is not in either export, the export schema, or the
// event list a page's agent run reports (src/ml/ml-agent-run.ts), and no model reads it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import "./stub-css.mjs";   // export.ts imports a bundled .css: stub it before the import below

const { exportedAsks, sessionToJson } = await import("../src/sidebar/export/export-json.ts");
const { serializeSession, sessionToHtml } = await import("../src/sidebar/export/export.ts");

const SITE = { line: 2, col: 4, endLine: 2, endCol: 9 };
const ask = (state) => ({ id: "a1", kind: "sh", facts: { argv: ["ls"] }, state, raisedAt: 1, site: SITE });

// --- the site is in neither export ---

test("the JSON export's asks carry no site, waiting or answered, and keep what they carried", () => {
    const [waiting, done] = exportedAsks([ask("pending"), { ...ask("allowed"), answeredAt: 5 }]);
    assert.equal("site" in waiting, false);
    assert.equal("site" in done, false);
    assert.deepEqual([done.id, done.state, done.answeredAt, done.raisedAt], ["a1", "allowed", 5, 1]);
});

test("the export schema and the page-run event list do not name site", () => {
    assert.doesNotMatch(fs.readFileSync(new URL("../docs/spec/export.schema.json", import.meta.url), "utf8"), /"site"/);
    assert.doesNotMatch(fs.readFileSync(new URL("../src/ml/ml-agent-run.ts", import.meta.url), "utf8"), /\bsite\??:/);
});

// --- what the call's variables held: in both exports, under its label ---

const LABEL = "values the code reported at the call, not shown to the model";
const VALUES = [{ name: "urls", text: '["u0"]' }, { name: "s", text: '"a`b\n## not a heading <img src=x>\u202e"' }];
const session = (step, over = {}) => ({
    hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 2, status: "ok", turns: [], task: "t", answers: [],
    steps: [{ step: 1, seq: 1, ts: 1, tool: "python_exec", arguments: { code: "x" }, result: "0", approval: "user", ...step }], ...over,
});

test("the JSON export keeps an ask's values, waiting or answered, on a step and on a detached task", () => {
    const step = { asks: [{ ...ask("pending"), values: VALUES }, { ...ask("allowed"), id: "a2", values: VALUES }] };
    const doc = sessionToJson(session(step, { taskAsks: [{ ...ask("allowed"), id: "q1", values: VALUES, task: { id: "t1", step: 1, localStep: 1, detachedAt: 1 } }] }));
    for (const a of [...doc.session.steps[0].asks, ...doc.session.taskAsks]) assert.deepEqual(a.values, VALUES);
});

test("the Markdown export writes the values under their label, one line, with nothing that can break out", () => {
    for (const s of [
        session({ asks: [{ ...ask("allowed"), values: VALUES }] }),
        session({}, { taskAsks: [{ ...ask("allowed"), values: VALUES, task: { id: "t1", step: 1, localStep: 1, detachedAt: 1 } }] }),
    ]) {
        const { md } = serializeSession(s);
        const lines = md.split("\n").filter((l) => l.includes(LABEL));
        assert.equal(lines.length, 1, md);
        assert.ok(lines[0].includes('`urls = ["u0"]`'), lines[0]);
        assert.ok(lines[0].includes('``s = "a`b⟨U+000A⟩## not a heading <img src=x>⟨U+202E⟩"``'), lines[0]);
        assert.doesNotMatch(md, /^## not a heading/m);
        const html = sessionToHtml(s, "t");
        assert.ok(html.includes(LABEL));
        assert.doesNotMatch(html, /<img src=x/);
    }
});

test("an ask without values, or with values of another shape, exports as before", () => {
    const before = serializeSession(session({ asks: [ask("allowed")] })).md;
    assert.doesNotMatch(before, new RegExp(LABEL));
    for (const values of [[], "x", [null], [{ name: "i" }]]) {
        const { md } = serializeSession(session({ asks: [{ ...ask("allowed"), values }] }));
        assert.equal(md.replace(/Exported.*$/gm, ""), before.replace(/Exported.*$/gm, ""), JSON.stringify(values));
    }
    assert.equal("values" in exportedAsks([ask("allowed")])[0], false);
});
