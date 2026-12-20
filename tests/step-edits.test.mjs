// STEP EDITS (src/session/step-edits.ts; FILE_ATTACHMENTS.md, "A cell's edits as diffs"): the cut a cell's edits take once,
// when the step is stored, into the `edits` field the person's row reads. Rows are bounded in bytes (the UTF-8 of their
// JSON), in count and in files; entries in count. Every boundary is computed from the constants. Pure: no store.
import test from "node:test";
import assert from "node:assert/strict";
import { stepEdits, STEP_EDITS_ROWS_MAX_BYTES, STEP_EDITS_ROW_FILES_MAX, STEP_EDITS_ROWS_MAX, STEP_EDITS_ENTRIES_MAX } from "../src/session/step-edits.ts";

const enc = new TextEncoder();
const bytesOf = (rows) => enc.encode(JSON.stringify(rows)).length;
/** One file with rows: `n` add rows of `text`. */
const withRows = (path, n = 1, text = "x") => ({ path, change: "edited", before: 10, after: 20, model: { added: n, removed: 0 }, rows: Array.from({ length: n }, (_, i) => ({ kind: "add", text, b: i + 1 })) });
/** One add row whose rows serialize to exactly `bytes` bytes (ASCII text). */
function rowsOfBytes(path, bytes) {
    const overhead = bytesOf([{ kind: "add", text: "", b: 1 }]);
    const f = withRows(path, 1, "x".repeat(bytes - overhead));
    assert.equal(bytesOf(f.rows), bytes, "the fixture is the size it claims");
    return f;
}
const statOnly = (path, stat = "binary") => ({ path, change: "edited", before: 10, after: 20, stat });
const p = (i) => `agent/f${String(i).padStart(4, "0")}.txt`;

// --- what the stored field is ---

test("no edits, or none that changed anything, store no field", () => {
    assert.equal(stepEdits(undefined), undefined);
    assert.equal(stepEdits({ files: [] }), undefined);
});

test("the model's counts are not stored: the person's row counts its own rows", () => {
    const out = stepEdits({ files: [withRows("agent/a.py", 3), statOnly("agent/b.bin")] });
    for (const f of out.files) assert.ok(!("model" in f), `entry ${f.path} kept the model's counts`);
    assert.equal(out.files[0].rows.length, 3);
    assert.deepEqual(out.files[1], statOnly("agent/b.bin"), "a stat-only entry is stored as it came");
});

test("entries keep the order they came in (masked-path order, the line's)", () => {
    const files = ["agent/c", "agent/a", "agent/b"].map((x) => withRows(x));
    assert.deepEqual(stepEdits({ files }).files.map((f) => f.path), ["agent/c", "agent/a", "agent/b"]);
});

// --- the byte bound, over the UTF-8 of the rows' JSON ---

test("BOUNDARY: rows of exactly STEP_EDITS_ROWS_MAX_BYTES are kept; one byte more and the file reads too long, with its sizes", () => {
    const at = stepEdits({ files: [rowsOfBytes("agent/a", STEP_EDITS_ROWS_MAX_BYTES)] }).files[0];
    assert.ok(at.rows, "at the bound the rows are kept");
    const over = stepEdits({ files: [rowsOfBytes("agent/a", STEP_EDITS_ROWS_MAX_BYTES + 1)] }).files[0];
    assert.equal(over.rows, undefined, "past the bound no row is kept");
    assert.equal(over.stat, "long");
    assert.equal(over.before, 10); assert.equal(over.after, 20); assert.equal(over.change, "edited");
});

test("the bound counts UTF-8 bytes, not characters: a 3-byte character counts three", () => {
    const overhead = bytesOf([{ kind: "add", text: "", b: 1 }]);
    const chars = Math.floor((STEP_EDITS_ROWS_MAX_BYTES - overhead) / 3) + 1;   // fits in characters, not in bytes
    assert.ok(chars < STEP_EDITS_ROWS_MAX_BYTES - overhead);
    const f = stepEdits({ files: [withRows("agent/e", 1, "€".repeat(chars))] }).files[0];
    assert.equal(f.stat, "long");
});

test("the bound is the step's: a file that would cross it reads too long, and a later file that fits still keeps its rows", () => {
    const half = Math.floor(STEP_EDITS_ROWS_MAX_BYTES * 0.6);
    const out = stepEdits({ files: [rowsOfBytes("agent/a", half), rowsOfBytes("agent/b", half), rowsOfBytes("agent/c", STEP_EDITS_ROWS_MAX_BYTES - half)] });
    assert.deepEqual(out.files.map((f) => f.stat ?? "rows"), ["rows", "long", "rows"]);
});

// --- the row and file counts ---

test("BOUNDARY: STEP_EDITS_ROWS_MAX rows in all are kept; the file that brings one more reads too long", () => {
    const n = STEP_EDITS_ROWS_MAX / 2;
    const at = stepEdits({ files: [withRows("agent/a", n), withRows("agent/b", n)] });
    assert.deepEqual(at.files.map((f) => f.rows?.length), [n, n]);
    const over = stepEdits({ files: [withRows("agent/a", n), withRows("agent/b", n + 1)] });
    assert.equal(over.files[1].rows, undefined);
    assert.equal(over.files[1].stat, "long");
});

test("BOUNDARY: STEP_EDITS_ROW_FILES_MAX files keep their rows; the next file with rows shows sizes only", () => {
    const files = Array.from({ length: STEP_EDITS_ROW_FILES_MAX + 1 }, (_, i) => withRows(p(i)));
    const out = stepEdits({ files });
    assert.equal(out.files.filter((f) => f.rows).length, STEP_EDITS_ROW_FILES_MAX);
    const last = out.files.at(-1);
    assert.equal(last.rows, undefined);
    assert.equal(last.stat, "many");
    assert.equal(last.before, 10); assert.equal(last.after, 20);
});

test("a stat-only file does not use up one of the files that keep rows", () => {
    const files = [statOnly("agent/a"), ...Array.from({ length: STEP_EDITS_ROW_FILES_MAX }, (_, i) => withRows(p(i)))];
    assert.equal(stepEdits({ files }).files.filter((f) => f.rows).length, STEP_EDITS_ROW_FILES_MAX);
});

// --- the entry count ---

test("BOUNDARY: STEP_EDITS_ENTRIES_MAX entries are stored; past it the rest are a count", () => {
    const at = stepEdits({ files: Array.from({ length: STEP_EDITS_ENTRIES_MAX }, (_, i) => statOnly(p(i))) });
    assert.equal(at.files.length, STEP_EDITS_ENTRIES_MAX);
    assert.equal(at.more, undefined);
    const over = stepEdits({ files: Array.from({ length: STEP_EDITS_ENTRIES_MAX + 1 }, (_, i) => statOnly(p(i))) });
    assert.equal(over.files.length, STEP_EDITS_ENTRIES_MAX);
    assert.equal(over.more, 1);
    assert.equal(over.files.at(-1).path, p(STEP_EDITS_ENTRIES_MAX - 1), "the first entries are kept, in order");
});

test("the constants are the ruled figures", () => {
    assert.equal(STEP_EDITS_ROWS_MAX_BYTES, 128 * 1024);
    assert.equal(STEP_EDITS_ROW_FILES_MAX, 10);
    assert.equal(STEP_EDITS_ROWS_MAX, 2000);
    assert.equal(STEP_EDITS_ENTRIES_MAX, 100);
});
