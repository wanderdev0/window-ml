// files-edit-ask.test.mjs — what a person reads of a model's delete under attached/: the card's lines, the answered ask's subject and the export's line (src/session/files-edit-ask.ts). docs/spec/FILE_MANAGE.md, "The `files-edit` consumer".
import test from "node:test";
import assert from "node:assert/strict";
import "./stub-css.mjs";
import { cardFileName, filesEditCardLines, filesEditSubject } from "../src/session/files-edit-ask.ts";

const facts = (over = {}) => ({ kind: "files-edit", op: "delete", path: "attached/a000001/notes.txt", exists: true, referenced: false, attachedAt: "2026-12-01T10:00:00Z", size: 2048, lastRead: null, effects: [], ...over });

// --- the card's lines ---

test("the card names the file, its size and when it was attached, and warns only when the conversation still names it", () => {
    const lines = filesEditCardLines(facts());
    assert.deepEqual(lines.map((l) => l.label), ["file", "size", "attached"]);
    assert.equal(lines[0].value, "notes.txt");
    assert.deepEqual(filesEditCardLines(facts({ referenced: true })).at(-1), { label: "in use", value: "the conversation the model reads still names this file", warn: true });
    // What the worker could not tell is left out, never guessed.
    assert.deepEqual(filesEditCardLines(facts({ size: null, attachedAt: null, referenced: null })).map((l) => l.label), ["file"]);
    assert.deepEqual(filesEditCardLines(facts({ attachedAt: "soon" })).map((l) => l.label), ["file", "size"]);
});

test("facts of another shape give no lines and no subject, so the card draws them as they are", () => {
    for (const v of [undefined, {}, { path: 3 }, { path: "agent/x.txt" }, { path: "attached/a000001" }, { path: "attached/a/b/c" }]) {
        assert.equal(filesEditCardLines(v), undefined, JSON.stringify(v));
        assert.equal(filesEditSubject(v), "", JSON.stringify(v));
    }
});

// --- the name is text from outside ---

test("a file's name is one line on the card: breaks and direction controls are marked, a long one keeps its ending, markup stays characters", () => {
    for (const [name, drawn] of [
        ["a\nsize: 0 B.txt", "a⟨U+000A⟩size: 0 B.txt"], ["a\u202Efdp.txt", "a⟨U+202E⟩fdp.txt"],
        [`${"b".repeat(300)}.pdf`, `${"b".repeat(39)}…${"b".repeat(16)}.pdf`], ["<img src=x onerror=alert(1)>.txt", "<img src=x onerror=alert(1)>.txt"],
    ]) {
        assert.equal(cardFileName(name), drawn);
        assert.equal(filesEditCardLines(facts({ path: `attached/a000001/${name}` }))[0].value, drawn);
        assert.equal(filesEditSubject(facts({ path: `attached/a000001/${name}` })), drawn);
    }
});

// --- the export ---

test("the export's line names the file and how it was answered", async () => {
    const { askNote } = await import("../src/sidebar/export/export.ts");
    assert.equal(askNote({ id: "a1", kind: "files-edit", facts: facts(), state: "denied", raisedAt: 1000, answeredAt: 4000 }), "asked (files-edit: notes.txt): denied by user after 3 s");
});

test("upgrade: a resume line an earlier build wrote about ended rules is exported as it was written", async () => {
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const line = "its policies for deleting attached files, which end when a session is resumed: delete old CSVs";
    const s = { hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok", turns: [], task: "t", answers: [],
        resumes: [{ id: "r1", ts: 5, afterMs: 4, dropped: [line] }], steps: [{ step: 1, seq: 1, ts: 6, tool: "exec", arguments: { js: "x" }, result: "0" }] };
    assert.ok(serializeSession(s).md.includes(line));
});
