// step-edits-reduce.test.mjs — a python_exec step's stored `edits` (FILE_ATTACHMENTS.md, "A cell's edits as diffs", slice 3)
// in the client's reducer (src/sidebar/debug-reducer.ts): the step row the sidebar, the chat page and the phone draw from
// keeps the field whole, and a step stored before the field existed reduces as it did.

import test from "node:test";
import assert from "node:assert/strict";
import { onDebug, forgetSessionReduced } from "../src/sidebar/debug-reducer.ts";
import { sessionMap } from "../src/sidebar/store.ts";

const chat = (hash, n) => ({
    kind: "chat", id: `${hash}-${n}`, ts: 1000 * n, save: false, session: { hash, turn: n }, streaming: false,
    request: { model: "m", extend: null, messages: [{ role: "user", content: "q" }], images: null, toolIds: null, schema: false, think: null, maxTokens: null },
    config: { system: null, model: "m", think: null, schema: false, toolIds: null, maxTokens: null, save: false },
});
const pyStep = (hash, over = {}) => ({
    kind: "agent-step", id: `${hash}-1`, ts: 1101, save: false, session: { hash, turn: 1 }, step: 1, seq: 1, turn: `${hash}-1`,
    tool: "python_exec", arguments: { code: "open('a.py','w').write('x')" }, result: "None\n\n[files: edited '/files/agent/a.py' (+1 -1)]", ...over,
});
const EDITS = { files: [{ path: "agent/a.py", change: "edited", before: 3, after: 4, rows: [{ kind: "del", text: "old", a: 1 }, { kind: "add", text: "new", b: 1 }] }, { path: "agent/b.bin", change: "edited", before: 5, after: 6, stat: "binary" }], more: 2 };
const plain = (v) => JSON.parse(JSON.stringify(v));

// --- the step row keeps the person's edits ---

test("a python_exec step's `edits` reach the reduced step row whole", () => {
    const h = "sed00001";
    forgetSessionReduced(h);
    onDebug(chat(h, 1));
    onDebug(pyStep(h, { edits: EDITS }));
    const [st] = sessionMap.get(h).steps;
    assert.ok(st.edits, "the reduced step has no `edits`");
    assert.deepEqual(plain(st.edits), EDITS);
    assert.equal(st.result, pyStep(h).result, "the result the model read is unchanged beside it");
});

// --- a step stored before the field ---

test("UPGRADE: a step stored before slice 3 (no `edits`) reduces to the same row as before, with no `edits`", () => {
    const h = "sed00002";
    forgetSessionReduced(h);
    onDebug(chat(h, 1));
    onDebug(pyStep(h));
    const [st] = sessionMap.get(h).steps;
    assert.ok(!("edits" in plain(st)), JSON.stringify(plain(st)));
    assert.equal(st.result, pyStep(h).result);
    assert.equal(st.tool, "python_exec");
});
