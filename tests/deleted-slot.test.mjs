// deleted-slot.test.mjs — which message entry a deleted attached file belongs to (src/session/deleted-slot.ts), and the id a new entry carries.
// Spec: docs/spec/FILE_MANAGE.md, "A deleted attachment that history still shows".

import { test } from "node:test";
import assert from "node:assert/strict";
import { slotDeleted, deletedLine } from "../src/session/deleted-slot.ts";
import { fileInfo } from "../src/attached-files.ts";

const kept = (id, over = {}) => ({ id, name: "a.csv", size: 3, turn: 1, ...over });
const gone = (id, over = {}) => ({ ...kept(id), at: 5, by: "person", ...over });
/** An entry as a message stored before entries had ids holds it. */
const old = (over = {}) => ({ name: "a.csv", type: "text/csv", bytes: 3, lines: 1, ...over });

// --- an entry with an id ---

test("an entry with an id is matched by the id alone, on any turn and under any name", () => {
    const d = gone("c9e3851");
    assert.equal(slotDeleted(old({ id: "c9e3851" }), 1, [], [d]), d);
    assert.equal(slotDeleted(old({ id: "c9e3851", name: "shown.csv", bytes: 9 }), 4, [], [d]), d, "the same bytes sent again are the same file");
    assert.equal(slotDeleted(old({ id: "0000001" }), 1, [], [d]), undefined, "a lookalike with another id is another file");
    assert.equal(slotDeleted(old({ id: "0000001" }), 1, [kept("0000001")], [d]), undefined);
});

// --- an entry stored before entries had ids (the upgrade) ---

test("an older entry gets the record only when exactly one file of its turn, name and size exists and it is deleted", () => {
    const d = gone("c9e3851");
    assert.equal(slotDeleted(old(), 1, [], [d]), d);
    assert.equal(slotDeleted(old(), 1, [kept("0000001", { name: "b.csv" })], [d]), d, "another file is no doubt");
    for (const [what, entry, turn] of [["turn", old(), 2], ["name", old({ name: "b.csv" }), 1], ["size", old({ bytes: 4 }), 1]])
        assert.equal(slotDeleted(entry, turn, [], [d]), undefined, `another ${what}`);
});

test("an older entry two files fit gets no record: one held and one deleted, or two deleted", () => {
    assert.equal(slotDeleted(old(), 1, [kept("0000001")], [gone("c9e3851")]), undefined);
    assert.equal(slotDeleted(old(), 1, [], [gone("0000001"), gone("c9e3851")]), undefined);
    assert.equal(slotDeleted(old(), 1, [kept("0000001")], []), undefined);
});

test("lists that are not whole match by id only: the file an older entry would be confused with may be the one left out", () => {
    const d = gone("c9e3851");
    assert.equal(slotDeleted(old(), 1, [], [d], true), undefined);
    assert.equal(slotDeleted(old({ id: "c9e3851" }), 1, [], [d], true), d);
});

// --- what is stored and said ---

test("a new entry carries its pointer's id, whichever way the file was sent; a file with no pointer carries none", () => {
    const pointer = "@file:c9e3851";
    assert.equal(fileInfo({ name: "a.txt", type: "text/plain", text: "a", pointer }).id, "c9e3851");
    assert.equal(fileInfo({ name: "a.txt", type: "text/plain", bytes: 9, lines: 1, body: "", escaped: 0, pointer }).id, "c9e3851");
    assert.equal(fileInfo({ name: "a.pdf", type: "application/pdf", bytes: 9, pages: 1, body: "", escaped: 0, pointer }).id, "c9e3851");
    assert.equal("id" in fileInfo({ name: "a.txt", type: "text/plain", text: "a" }), false);
});

test("the line says when, in local time, and by whom", () => {
    const at = new Date(2026, 11, 25, 15, 3).getTime();
    const line = deletedLine({ at });
    assert.match(line, /^Deleted .*2026.* by you\.$/);
    assert.match(line, /0?3[:.]03|15[:.]03/);
});
