// file-goto.test.mjs — the one-shot "go to" signal an edits row sets and the files panel takes (src/sidebar/transcript/file-goto.ts;
// docs/spec/FILE_ATTACHMENTS.md, "Opening a changed file from its edits row").
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fileGoTo, requestFileGoTo, takeFileGoTo } from "../src/sidebar/transcript/file-goto.ts";

beforeEach(() => { fileGoTo.value = null; });

// --- the signal: taken once, only by the session it names ---

test("a request is taken once, by the session whose hash it names", () => {
    requestFileGoTo("aaaa0001", "agent/a.csv");
    assert.equal(takeFileGoTo("bbbb0002"), null, "another session's panel does not take it");
    assert.equal(fileGoTo.value?.path, "agent/a.csv", "and leaves it for its own");
    const r = takeFileGoTo("aaaa0001");
    assert.deepEqual({ hash: r.hash, path: r.path }, { hash: "aaaa0001", path: "agent/a.csv" });
    assert.equal(fileGoTo.value, null, "taken: cleared");
    assert.equal(takeFileGoTo("aaaa0001"), null, "one-shot");
});

test("the same file asked twice is two requests: the counter moves", () => {
    requestFileGoTo("aaaa0001", "agent/a.csv");
    const a = fileGoTo.value;
    requestFileGoTo("aaaa0001", "agent/a.csv");
    assert.ok(fileGoTo.value.n > a.n);
    assert.notEqual(fileGoTo.value, a);
});

test("a session key (runtime:hash) names the same session as its hash", () => {
    requestFileGoTo("rt:with:colon:aaaa0001", "agent/a.csv");
    assert.equal(fileGoTo.value.hash, "aaaa0001");
    assert.ok(takeFileGoTo("r:aaaa0001"));
});
