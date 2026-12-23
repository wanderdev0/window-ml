// CELL EDITS (src/session/cell-edits.ts; FILE_ATTACHMENTS.md, "A cell's edits as diffs"): what a cell changed, built from the
// store's two sides, each masked WHOLE. The common prefix and suffix lines are set aside, and DIFF_MAX_LINES applies to the
// differing middle. Pure: no store, no channel.
import test from "node:test";
import assert from "node:assert/strict";
import { cellEdits } from "../src/session/cell-edits.ts";
import { DIFF_MAX_LINES, diffLines, collapse, diffStat } from "../src/diff.ts";
import { sessionFakeKey, deriveFakes, fakeSecretBytes } from "../src/secret-fake.ts";
import { maskSecretBytes, maskName } from "../src/secret-mask.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();
const SECRET = "hunter2-very-secret-value";
const key = await sessionFakeKey(new Uint8Array(32).fill(7), "sess");
const [FORM] = await deriveFakes(key, [{ name: "PW", index: 0, find: SECRET, marker: "[REDACTED:PW]", put: "[REDACTED:PW]" }]);
const SHORT = { name: "TINY", index: 0, find: "abc", marker: "[REDACTED:TINY]", put: "[REDACTED:TINY]" };   // under FAKE_MIN: reads `*`
const forms = [FORM];
const none = () => false;

const side = (text) => ({ existed: true, size: enc.encode(text).length, bytes: enc.encode(text) });
const absent = { existed: false, size: 0 };
const input = (path, before, after, shared = false) => ({ path, before, after, shared });
const run = (inputs, o = {}) => cellEdits(inputs, { forms, hidden: none, ...o });
const only = (r) => { assert.equal(r.files.length, 1, JSON.stringify(r)); return r.files[0]; };
const lines = (n, f = (i) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i)).join("\n") + "\n";

// --- classification ---

test("a file in after only is new, in before only is deleted, in both and changed is edited", () => {
    const r = run([input("agent/n.txt", absent, side("hi\n")), input("agent/d.txt", side("bye\n"), absent), input("agent/e.txt", side("a\n"), side("b\n"))]);
    assert.deepEqual(Object.fromEntries(r.files.map((f) => [f.path, f.change])), { "agent/n.txt": "new", "agent/d.txt": "deleted", "agent/e.txt": "edited" });
});

test("sizes are the side that exists: new has after, deleted has before, edited both", () => {
    const r = run([input("agent/n", absent, side("12345")), input("agent/d", side("123"), absent), input("agent/e", side("12"), side("1234567"))]);
    const m = Object.fromEntries(r.files.map((f) => [f.path, f]));
    assert.equal(m["agent/n"].after, 5);
    assert.equal(m["agent/n"].before, undefined);
    assert.equal(m["agent/d"].before, 3);
    assert.equal(m["agent/d"].after, undefined);
    assert.equal(m["agent/e"].before, 2);
    assert.equal(m["agent/e"].after, 7);
});

test("CONTROL (passes on the stubs): an unchanged file is omitted", () => {
    assert.deepEqual(run([input("agent/same", side("x\n"), side("x\n"))]).files, []);
});

test("CONTROL (passes on the stubs): a file that existed on neither side is omitted", () => {
    assert.deepEqual(run([input("agent/ghost", absent, absent)]).files, []);
});

test("files come in path order", () => {
    const r = run([input("agent/z", absent, side("1")), input("agent/a", absent, side("1")), input("agent/m", absent, side("1"))]);
    assert.deepEqual(r.files.map((f) => f.path), ["agent/a", "agent/m", "agent/z"]);
});

test("a new empty file is new, with its size and no diff rows", () => {
    const f = only(run([input("agent/e", absent, side(""))]));
    assert.equal(f.change, "new");
    assert.equal(f.after, 0);
});

// --- the diff: model counts and the person's rows ---

test("an edit gives the model's counts and the person's rows", () => {
    const f = only(run([input("agent/a.py", side("one\ntwo\nthree\n"), side("one\n2\nthree\nfour\n"))]));
    assert.equal(f.stat, undefined);
    assert.deepEqual(f.model, { added: 2, removed: 1 });
    assert.ok(Array.isArray(f.rows));
    assert.ok(f.rows.some((r) => r.kind === "del" && r.text === "two"));
    assert.ok(f.rows.some((r) => r.kind === "add" && r.text === "2"));
});

test("a new file's counts are all added; a deleted file's all removed", () => {
    const m = Object.fromEntries(run([input("agent/n", absent, side("a\nb\nc\n")), input("agent/d", side("a\nb\n"), absent)]).files.map((f) => [f.path, f]));
    assert.deepEqual(m["agent/n"].model, { added: 3, removed: 0 });
    assert.deepEqual(m["agent/d"].model, { added: 0, removed: 2 });
});

// --- the line cap applies to the differing middle ---

test("one edit in a 5,000-line file gets a diff: rows present, model {added:1, removed:1}", () => {
    const f = only(run([input("agent/big", side(lines(5000)), side(lines(5000, (i) => (i === 2999 ? "changed" : `line ${i}`))))]));
    assert.equal(f.stat, undefined);
    assert.deepEqual(f.model, { added: 1, removed: 1 });
    assert.ok(Array.isArray(f.rows) && f.rows.length > 0);
    assert.ok(f.rows.length < 50, "collapsed, not 5,000 rows");
});

test("an edit at line 1 and one at the last line of a 500-line file: the middle is the whole file, over the cap, so stat-only", () => {
    const n = DIFF_MAX_LINES + 100;
    const f = only(run([input("agent/wide", side(lines(n)), side(lines(n, (i) => (i === 0 || i === n - 1 ? "changed" : `line ${i}`))))]));
    assert.equal(f.stat, "lines");
    assert.equal(f.rows, undefined);
    assert.equal(f.model, undefined);
});

test("a middle over the cap on one side only (a 500-line block replaced by one line) is stat-only", () => {
    const head = lines(3), tail = lines(3, (i) => `tail ${i}`);
    const f = only(run([input("agent/one-sided", side(head + lines(DIFF_MAX_LINES + 100, (i) => `mid ${i}`) + tail), side(head + "x\n" + tail))]));
    assert.equal(f.stat, "lines");
});

test("a one-line file replaced by more than DIFF_MAX_LINES lines is stat-only 'lines', not an unbounded row list", () => {
    const f = only(run([input("agent/a", side("old\n"), side(lines(3000)))]));
    assert.equal(f.stat, "lines");
    assert.equal(f.rows, undefined);
    assert.equal(f.model, undefined);
});

test("a middle of exactly DIFF_MAX_LINES lines on each side still diffs", () => {
    const head = lines(10), tail = lines(10, (i) => `tail ${i}`);
    const a = lines(DIFF_MAX_LINES, (i) => `old ${i}`), b = lines(DIFF_MAX_LINES, (i) => `new ${i}`);
    const f = only(run([input("agent/edge", side(head + a + tail), side(head + b + tail))]));
    assert.equal(f.stat, undefined);
    assert.deepEqual(f.model, { added: DIFF_MAX_LINES, removed: DIFF_MAX_LINES });
});

test("the rows carry the FILE's line numbers, not the middle's: one edit at line 3000 of 5,000 gives del a===3000 and add b===3000", () => {
    const f = only(run([input("agent/big", side(lines(5000)), side(lines(5000, (i) => (i === 2999 ? "changed" : `line ${i}`))))]));
    const del = f.rows.find((r) => r.kind === "del"), add = f.rows.find((r) => r.kind === "add");
    assert.ok(del && add, "a del and an add row");
    assert.equal(del.a, 3000);
    assert.equal(add.b, 3000);
    assert.equal(del.text, "line 2999");
    assert.equal(add.text, "changed");
    const same = f.rows.find((r) => r.kind === "same");
    assert.ok(same && same.a >= 2998 && same.a <= 3002, "context rows are numbered by the file too");
});

test("a CRLF file with one edit still diffs, the changed line carrying its \\r", () => {
    const crlf = (n, edit) => Array.from({ length: n }, (_, i) => (i === edit ? "changed" : `line ${i}`)).join("\r\n") + "\r\n";
    const f = only(run([input("agent/win.txt", side(crlf(600, -1)), side(crlf(600, 300)))]));
    assert.equal(f.stat, undefined);
    assert.deepEqual(f.model, { added: 1, removed: 1 });
});

test("a file whose only difference is a missing final newline diffs with a tiny middle, and is not stat-only", () => {
    const body = lines(1000);
    const f = only(run([input("agent/nl", side(body), side(body.slice(0, -1)))]));
    assert.equal(f.stat, undefined);
    assert.ok(f.model.added + f.model.removed <= 2, JSON.stringify(f.model));
    assert.ok(f.model.added + f.model.removed >= 1);
    const g = only(run([input("agent/nl", side(body.slice(0, -1)), side(body))]));
    assert.equal(g.stat, undefined);
});

// --- secrets: each side masked WHOLE; counts from the fake form, rows from the `*` form ---

test("a registered value in the after side only never appears in any output field", () => {
    const f = only(run([input("agent/c", side("a=1\n"), side(`a=1\nkey=${SECRET}\n`))]));
    assert.ok(!JSON.stringify(f).includes(SECRET));
    assert.ok(!JSON.stringify(f).includes(SECRET.slice(0, 12)));
});

test("a registered value in the before side only never appears in any output field", () => {
    const f = only(run([input("agent/c", side(`key=${SECRET}\nb=2\n`), side("b=2\n"))]));
    assert.ok(!JSON.stringify(f).includes(SECRET));
});

test("a value on a line the cell edited: the person's rows show it as `*`, never the fake or the value", () => {
    const f = only(run([input("agent/c", side(`token=${SECRET}\nn=1\n`), side(`token=${SECRET}\nn=2\n`))]));
    const out = JSON.stringify(f.rows);
    assert.ok(!out.includes(SECRET));
    assert.ok(!out.includes(FORM.fake), "the person's rows are the `*` form, not the model's fake");
    assert.ok(out.includes("token=" + "*".repeat(SECRET.length)));
});

test("the model's counts are of the fake-masked sides", () => {
    const f = only(run([input("agent/c", side(`token=${SECRET}\nn=1\n`), side(`token=${SECRET}\nn=2\n`))]));
    assert.deepEqual(f.model, { added: 1, removed: 1 });
    assert.ok(!JSON.stringify(f.model).includes(SECRET));
});

test("the model's counts come from the fake form, not the star form: one registered value replaced by another of the same length is a change to the model", async () => {
    const OTHER = "hunter3-very-secret-value";
    assert.equal(OTHER.length, SECRET.length);
    const [F1, F2] = await deriveFakes(key, [
        { name: "PW", index: 0, find: SECRET, marker: "[REDACTED:PW]", put: "[REDACTED:PW]" },
        { name: "PW2", index: 1, find: OTHER, marker: "[REDACTED:PW2]", put: "[REDACTED:PW2]" },
    ]);
    const f = only(run([input("agent/c", side(`token=${SECRET}\n`), side(`token=${OTHER}\n`))], { forms: [F1, F2] }));
    assert.deepEqual(f.model, { added: 1, removed: 1 }, "the fakes differ");
    assert.ok(!f.rows.some((r) => r.kind === "add" || r.kind === "del"), "the person's `*` form reads both as the same stars");
    assert.ok(!JSON.stringify(f).includes(SECRET) && !JSON.stringify(f).includes(OTHER));
});

test("a form under FAKE_MIN reads `*` in both forms, so a change of only that value is still a change", () => {
    const f = only(run([input("agent/c", side("x=abc\n"), side("x=abd\n"))], { forms: [{ ...SHORT }] }));
    assert.deepEqual(f.model, { added: 1, removed: 1 });
});

test("a value split across an edit boundary is masked whole on its side before the diff, so no piece of it is shown", () => {
    const half = SECRET.slice(0, 12);
    const f = only(run([input("agent/c", side(`k=${SECRET}\n`), side(`k=${half}\n`))]));
    assert.ok(!JSON.stringify(f).includes(SECRET));
    const del = f.rows.find((r) => r.kind === "del");
    assert.equal(del.text, "k=" + "*".repeat(SECRET.length));
});

test("a value written on two lines of the after side is masked in both, and the output carries neither the value nor its fake", () => {
    const f = only(run([input("agent/c", absent, side(`a=${SECRET}\nb=${SECRET}\n`))]));
    const out = JSON.stringify(f);
    assert.ok(!out.includes(SECRET));
    assert.ok(!out.includes(FORM.fake));
});

test("a value that holds newlines, on one side only: no line or fragment of it is in any field; counts equal the fake-masked diff and rows the `*`-masked diff", async () => {
    const MULTI = "-----BEGIN KEY-----\nabc123secret\n-----END KEY-----";
    const [mf] = await deriveFakes(key, [{ name: "KEY", index: 0, find: MULTI, marker: "[REDACTED:KEY]", put: "[REDACTED:KEY]" }]);
    assert.ok(mf.fake, "long enough to have a fake");
    const before = `head 1\nhead 2\nold=1\nmid\nfoot 1\n`;
    const after = `head 1\nhead 2\nnew=2\nmid\ncert=${MULTI}\nfoot 1\n`;
    const f = only(run([input("agent/k.pem", side(before), side(after))], { forms: [mf] }));
    const out = JSON.stringify(f);
    for (const piece of [...MULTI.split("\n"), "abc123secret"]) assert.ok(!out.includes(piece), `no ${piece}`);
    // What each form's masked text comes to, computed here from the masks themselves.
    const masked = (text, mask) => { const b = enc.encode(text); mask(b); return dec.decode(b); };
    const fakeOf = (t) => masked(t, (b) => fakeSecretBytes(b, [mf]));
    const starOf = (t) => masked(t, (b) => maskSecretBytes(b, [mf]));
    assert.deepEqual(f.model, diffStat(diffLines(fakeOf(before), fakeOf(after))));
    assert.deepEqual(f.rows, collapse(diffLines(starOf(before), starOf(after))));
    // (c) the two forms are allowed to differ: nothing asserted about them against each other.
});

test("a value inside a name is masked by maskName in the shown path", () => {
    const f = only(run([input(`agent/${SECRET}.txt`, absent, side("x\n"))]));
    assert.ok(!f.path.includes(SECRET));
    assert.ok(!JSON.stringify(f).includes(SECRET));
    assert.ok(f.path.startsWith("agent/"));
    assert.ok(f.path.includes("[REDACTED:PW]"));
});

// --- hidden ---

test("a hidden path is omitted whole: no row, no name, no size", () => {
    const r = run([input("agent/.env", side("K=1\n"), side("K=2\n")), input("agent/ok.txt", absent, side("hi\n"))], { hidden: (p) => p === "agent/.env" || p === ".env" });
    assert.deepEqual(r.files.map((f) => f.path), ["agent/ok.txt"]);
    assert.ok(!JSON.stringify(r).includes(".env"));
});

test("the hide rule is asked the path relative to /files/ (`agent/x.txt`)", () => {
    const asked = [];
    run([input("agent/x.txt", absent, side("1"))], { hidden: (p) => { asked.push(p); return false; } });
    assert.ok(asked.includes("agent/x.txt"), JSON.stringify(asked));
});

test("a hide rule that throws hides the path (anything but false is hidden)", () => {
    const r = run([input("agent/x.txt", absent, side("1"))], { hidden: () => { throw new Error("rule down"); } });
    assert.deepEqual(r.files, []);
});

// --- stat-only: shared, binary, large, budget ---

test("a shared file shows sizes only, stat 'shared', with no rows and no counts", () => {
    const f = only(run([input("agent/s", side("a\n"), side("b\n"), true)]));
    assert.equal(f.stat, "shared");
    assert.equal(f.rows, undefined);
    assert.equal(f.model, undefined);
    assert.equal(f.before, 2);
    assert.equal(f.after, 2);
});

test("a binary side (a NUL byte) gives sizes only, stat 'binary'", () => {
    const bin = { existed: true, size: 4, bytes: Uint8Array.from([1, 0, 2, 3]) };
    const f = only(run([input("agent/b", bin, side("text\n"))]));
    assert.equal(f.stat, "binary");
    assert.equal(f.rows, undefined);
    assert.equal(f.model, undefined);
    assert.equal(only(run([input("agent/b", absent, bin)])).stat, "binary");
});

test("a side that is not valid UTF-8 gives sizes only, stat 'binary'", () => {
    const bad = { existed: true, size: 3, bytes: Uint8Array.from([0x61, 0xff, 0xfe]) };
    const f = only(run([input("agent/b", side("a\n"), bad)]));
    assert.equal(f.stat, "binary");
    assert.equal(f.rows, undefined);
});

test("a side whose bytes were not read ('large') gives sizes only, stat 'large'", () => {
    const f = only(run([input("agent/L", { existed: true, size: 5_000_000, why: "large" }, side("small\n"))]));
    assert.equal(f.stat, "large");
    assert.equal(f.before, 5_000_000);
    assert.equal(f.rows, undefined);
});

test("a side the close's budget did not cover ('budget') gives sizes only, stat 'budget'", () => {
    const f = only(run([input("agent/B", side("a\n"), { existed: true, size: 700_000, why: "budget" })]));
    assert.equal(f.stat, "budget");
    assert.equal(f.after, 700_000);
    assert.equal(f.model, undefined);
});

test("a stat-only file still hides a value in its name", () => {
    const f = only(run([input(`agent/${SECRET}.bin`, side("a\n"), side("b\n"), true)]));
    assert.ok(!JSON.stringify(f).includes(SECRET));
});

test("a shared file with the same length and different bytes is still listed, as edited", () => {
    const f = only(run([input("agent/s", side("aa\n"), side("bb\n"), true)]));
    assert.equal(f.change, "edited");
});

// --- order: by the MASKED path, never the real one ---

test("files come in MASKED path order: the real order would leak where a secret sorts", () => {
    const r = run([input("agent/b", absent, side("1")), input(`agent/${SECRET}.txt`, absent, side("1"))]);
    const masked = [maskName(`agent/${SECRET}.txt`, forms), "agent/b"].sort();
    assert.notDeepEqual(masked, ["agent/b", maskName(`agent/${SECRET}.txt`, forms)], "the fixture: the two orders differ");
    assert.deepEqual(r.files.map((f) => f.path), masked);
});

test("two paths with the same masked form are never ordered by the real path: the sort is stable on the masked key", async () => {
    const OTHER = "hunter3-very-secret-value";
    const two = await deriveFakes(key, [
        { name: "PW", index: 0, find: SECRET, marker: "[REDACTED:PW]", put: "[REDACTED:PW]" },
        { name: "PW", index: 1, find: OTHER, marker: "[REDACTED:PW]", put: "[REDACTED:PW]" },
    ]);
    const r = run([input(`agent/${OTHER}.txt`, absent, side("22")), input(`agent/${SECRET}.txt`, absent, side("1"))], { forms: two });
    assert.equal(r.files[0].path, r.files[1].path, "the fixture: one masked name");
    assert.deepEqual(r.files.map((f) => f.after), [2, 1], "input order kept");
    const r2 = run([input(`agent/${SECRET}.txt`, absent, side("1")), input(`agent/${OTHER}.txt`, absent, side("22"))], { forms: two });
    assert.deepEqual(r2.files.map((f) => f.after), [1, 2], "and the reverse input order is kept too");
});
