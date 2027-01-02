// refused-at.test.mjs — where a dialect refusal stands (`AskWhy.at`): its shape, the worker's check against the cell's own
// text, which reasons may have one, and what a surface marks in the text it draws (src/refused-at.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { refusedAtOf, refusedAtIn, whyWithPlace, refusalMarkIn } from "../src/refused-at.ts";
import { withoutPageWhy } from "../src/event-admission.ts";

const CODE = "import os\nx = os.getcwd()\nprint(\n    x)";
const SPAN = { line: 2, col: 4, endLine: 2, endCol: 15 };
const WHY = { line: "Outside", detail: "d", cause: "outside-dialect" };

// --- the shape, which every surface checks ---

test("a line alone, or all four numbers, is a place, and nothing else of the object is kept", () => {
    assert.deepEqual(refusedAtOf({ line: 2, extra: "x" }), { line: 2 });
    assert.deepEqual(refusedAtOf({ ...SPAN, n: 3 }), SPAN);
    assert.deepEqual(refusedAtOf({ line: 3, col: 0, endLine: 4, endCol: 6 }), { line: 3, col: 0, endLine: 4, endCol: 6 });
});

const BAD = {
    "nothing": undefined, "null": null, "a string": "2", "an array": [2], "no line": { col: 1, endLine: 2, endCol: 3 },
    "line 0": { line: 0 }, "a negative line": { line: -1 }, "a fraction": { line: 1.5 }, "a text line": { line: "2" },
    "not a number": { line: NaN }, "no end to it": { line: Infinity }, "a column alone": { line: 2, col: 4 },
    "an end line alone": { line: 2, endLine: 2 }, "no end column": { line: 2, col: 4, endLine: 2 },
    "a null column": { line: 2, col: null, endLine: 2, endCol: 5 }, "a negative column": { ...SPAN, col: -1 },
    "a fractional column": { ...SPAN, endCol: 6.5 }, "an end before the start": { ...SPAN, endCol: 3 },
    "an end at the start": { ...SPAN, endCol: 4 }, "an end on an earlier line": { ...SPAN, endLine: 1 },
};
for (const [what, at] of Object.entries(BAD)) test(`${what} is no place, in the worker and on a surface`, () => {
    assert.equal(refusedAtOf(at), undefined);
    assert.equal(refusedAtIn(CODE, at), undefined);
    assert.equal(refusalMarkIn(CODE, at), undefined);
});

// --- the worker's check, against its own copy of the code ---

test("a place inside the code stays, up to the last line and the last column", () => {
    for (const at of [{ line: 1 }, { line: 4 }, SPAN, { line: 3, col: 0, endLine: 4, endCol: 6 }]) assert.deepEqual(refusedAtIn(CODE, at), at);
});

test("a place past the code is dropped: its line, its end line, or a column past its line", () => {
    for (const at of [{ line: 5 }, { line: 4, col: 0, endLine: 5, endCol: 1 }, { line: 1, col: 10, endLine: 2, endCol: 1 }, { ...SPAN, endCol: 16 }])
        assert.equal(refusedAtIn(CODE, at), undefined, JSON.stringify(at));
    assert.equal(refusedAtIn(undefined, { line: 1 }), undefined, "no code held");
});

test("columns count UTF-16 units", () => {
    const code = "s = '😀'; import os";
    assert.deepEqual(refusedAtIn(code, { line: 1, col: 10, endLine: 1, endCol: code.length }), { line: 1, col: 10, endLine: 1, endCol: 19 });
    assert.equal(refusedAtIn(code, { line: 1, col: 10, endLine: 1, endCol: code.length + 1 }), undefined);
});

// --- which reasons may have a place ---

test("only a cell outside the dialect has a place; a bad place leaves the reason", () => {
    const check = (v) => refusedAtIn(CODE, v);
    assert.deepEqual(whyWithPlace({ ...WHY, at: SPAN }, check), { ...WHY, at: SPAN });
    assert.deepEqual(whyWithPlace({ ...WHY, at: { line: 9 } }, check), WHY);
    assert.deepEqual(whyWithPlace({ ...WHY, at: undefined }, check), WHY);
    for (const cause of ["sandbox-marked", "auto-approval-off", "ask-policy", "broken-policy", "nav-only", "archived"])
        assert.deepEqual(whyWithPlace({ ...WHY, cause, at: SPAN }, check), { ...WHY, cause }, cause);
    assert.equal(whyWithPlace(WHY, check), WHY);
});

test("a page's own event keeps no place", () => {
    assert.equal(JSON.stringify(withoutPageWhy({ kind: "step", askWhy: { ...WHY, at: SPAN }, asks: [{ id: "1", why: { ...WHY, at: SPAN } }] })).includes("endCol"), false);
});

// --- what a surface marks in the text it draws ---

test("a span is marked as a span, a line alone as its line", () => {
    assert.deepEqual(refusalMarkIn(CODE, SPAN), SPAN);
    assert.deepEqual(refusalMarkIn(CODE, { line: 2 }), { line: 2, endLine: 2 });
});

test("a masked secret before the span's end marks the lines whole; one after it leaves the span", () => {
    assert.deepEqual(refusalMarkIn('f("[REDACTED:KEY]", os.x)', { line: 1, col: 9, endLine: 1, endCol: 13 }), { line: 1, endLine: 1 });
    assert.deepEqual(refusalMarkIn('os.x("[REDACTED:KEY]")', { line: 1, col: 0, endLine: 1, endCol: 9 }), { line: 1, endLine: 1 });
    assert.deepEqual(refusalMarkIn('os.x; y = "[REDACTED:KEY]"', { line: 1, col: 0, endLine: 1, endCol: 4 }), { line: 1, col: 0, endLine: 1, endCol: 4 });
    assert.deepEqual(refusalMarkIn('f(\n "[REDACTED:KEY]",\n 1)', { line: 1, col: 0, endLine: 3, endCol: 3 }), { line: 1, endLine: 3 });
});

test("a span the drawn text no longer holds marks the lines it has; a line it does not have, nothing", () => {
    assert.deepEqual(refusalMarkIn("ab\ncd", { line: 1, col: 5, endLine: 1, endCol: 9 }), { line: 1, endLine: 1 });
    assert.deepEqual(refusalMarkIn("ab\ncd", { line: 2, col: 0, endLine: 4, endCol: 1 }), { line: 2, endLine: 2 });
    assert.deepEqual(refusalMarkIn("ab\ncd", { line: 1, col: 5, endLine: 2, endCol: 0 }), { line: 1, endLine: 1 });
    assert.equal(refusalMarkIn("ab\ncd", { line: 3 }), undefined);
});

// --- no decision reads it ---

test("the modules that decide a call do not import the place's checks", () => {
    const src = new URL("../src/", import.meta.url);
    const deciding = readdirSync(src, { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f) && /(gate|polic|consent|routing|site-access|grants)/.test(f.split("/").pop()));
    assert.ok(deciding.length >= 8, `the list finds the deciding modules: ${deciding.join(", ")}`);
    for (const f of deciding) assert.doesNotMatch(readFileSync(new URL(f, src), "utf8"), /refused-at|RefusedAt|refusedAt/, f);
});
