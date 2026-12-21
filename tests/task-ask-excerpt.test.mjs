// task-ask-excerpt.test.mjs — the lines of a cell around a detached task's call, for the waiting ask's card (src/task-asks.ts
// `taskAskExcerpt`): two lines either side of the span, clamped to the code, with the validated span to mark; nothing when
// the site cannot be held to the code. DISPLAY ONLY: the same convention as `askSiteOf` and `askSiteIn` (lines from 1,
// columns from 0, the end exclusive).

import { test } from "node:test";
import assert from "node:assert/strict";

const { taskAskExcerpt } = await import("../src/task-asks.ts");

const CODE = ["import os", "a = 1", "b = 2", "r = await ml.sh.run(['git', 'status'])", "c = 3", "d = 4", "e = 5", "print(r)"].join("\n");
const L = CODE.split("\n");
const site = (line, col, endLine, endCol) => ({ line, col, endLine, endCol });
/** The excerpt without its `cuts`, which have their own rows. */
const plain = ({ cuts, ...rest }) => rest;

// --- the lines around the call ---

test("a call on a middle line: two lines before and two after, first is the number of the first, the mark is the site", () => {
    const s = site(4, 10, 4, 38);
    assert.deepEqual(plain(taskAskExcerpt(CODE, s)), { first: 2, lines: L.slice(1, 6), mark: s });
});

test("a call on line 1: no lines before it, first is 1, two after", () => {
    const s = site(1, 0, 1, 9);
    assert.deepEqual(plain(taskAskExcerpt(CODE, s)), { first: 1, lines: L.slice(0, 3), mark: s });
});

test("a call on the last line: two before it and none after", () => {
    const s = site(8, 0, 8, 8);
    assert.deepEqual(plain(taskAskExcerpt(CODE, s)), { first: 6, lines: L.slice(5, 8), mark: s });
});

test("a call over several lines: two before its first line and two after its last", () => {
    const s = site(3, 4, 5, 3);
    assert.deepEqual(plain(taskAskExcerpt(CODE, s)), { first: 1, lines: L.slice(0, 7), mark: s });
});

test("the mark is a fresh object of the four numbers, whatever else the site carried", () => {
    const s = { ...site(4, 10, 4, 38), call: "ml.sh.run", n: 2 };
    const got = taskAskExcerpt(CODE, s);
    assert.deepEqual(got.mark, site(4, 10, 4, 38));
    assert.notEqual(got.mark, s);
});

// --- nothing to show ---

test("no site, a malformed site, a line past the end, an end before the start and empty code each give undefined", () => {
    const cases = {
        "no site": [CODE, undefined],
        "null site": [CODE, null],
        "an array": [CODE, [4, 10, 4, 38]],
        "a string line": [CODE, { line: "4", col: 10, endLine: 4, endCol: 38 }],
        "a fractional line": [CODE, { line: 4.5, col: 10, endLine: 4, endCol: 38 }],
        "line 0 (lines are 1-based)": [CODE, site(0, 0, 1, 3)],
        "a negative column": [CODE, site(4, -1, 4, 38)],
        "a missing end": [CODE, { line: 4, col: 10 }],
        "line past the end": [CODE, site(9, 0, 9, 3)],
        "endLine past the end": [CODE, site(8, 0, 9, 1)],
        "endLine before line": [CODE, site(5, 0, 4, 3)],
        "end column before start on one line": [CODE, site(4, 20, 4, 10)],
        "a column past its line": [CODE, site(4, 99, 4, 100)],
        "an end column past its line": [CODE, site(4, 10, 4, 99)],
        "an end column past the end line, over several lines": [CODE, site(3, 0, 5, 99)],
        "empty code": ["", site(1, 0, 1, 3)],
        "absent code": [undefined, site(1, 0, 1, 3)],
    };
    for (const [name, [code, s]] of Object.entries(cases)) assert.equal(taskAskExcerpt(code, s), undefined, name);
});

// --- the cap on a drawn line: 240 characters, the cut is display only and the mark follows it ---

const CAP = 240;
const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** A cell of `lines`, the call on 1-based `at`; the excerpt with a span `[col, endCol)` on that line. */
const excerptOf = (lines, at, col, endCol) => taskAskExcerpt(lines.join("\n"), site(at, col, at, endCol));
/** The drawn line a mark is on, and the text it boxes. */
const boxed = (ex) => ex.lines[ex.mark.line - ex.first].slice(ex.mark.col, ex.mark.endCol);

test("a line of exactly 240 characters is drawn whole, context and call line alike, and a line of 241 is cut", () => {
    const whole = "x".repeat(CAP), over = "y".repeat(CAP + 1);
    const a = excerptOf(["p", whole, whole, "q"], 3, 0, 5);
    assert.deepEqual(a.lines, ["p", whole, whole, "q"]);
    assert.deepEqual(a.mark, site(3, 0, 3, 5));
    const b = excerptOf(["p", over, "q"], 1, 0, 1);
    assert.equal(b.lines[1], "y".repeat(CAP - 1) + "…", "a context line is cut from its start: its end goes");
    const c = excerptOf([over, "q"], 1, 0, 3);
    assert.equal(c.lines[0].length, CAP, "the drawn line holds the cap, the ellipsis included");
    assert.ok(c.lines[0].endsWith("…") && !c.lines[0].startsWith("…"));
    assert.deepEqual(c.mark, site(1, 0, 1, 3));
});

test("no drawn line is longer than 240, whatever the line and the span", () => {
    for (const n of [241, 300, 479, 480, 481, 5000]) for (const [col, endCol] of [[0, 3], [n - 3, n], [100, 105], [0, n], [50, n - 50]]) {
        const ex = excerptOf(["a", "b".repeat(n), "c"], 2, col, endCol);
        for (const l of ex.lines) assert.ok(l.length <= CAP, `n=${n} span ${col}-${endCol}: ${l.length}`);
    }
});

test("a mark at the far end of a long line is in view, with its text intact", () => {
    const line = "a".repeat(480) + "TARGET()" + "b".repeat(12);
    const ex = excerptOf(["x", line, "y"], 2, 480, 488);
    assert.equal(boxed(ex), "TARGET()");
    assert.ok(ex.lines[1].startsWith("…"), "the start went");
    assert.ok(ex.lines[1].length <= CAP);
});

test("a mark in the middle of a long line is in view with its text intact, ellipses at both ends", () => {
    const line = "a".repeat(400) + "TARGET()" + "b".repeat(400);
    const ex = excerptOf([line], 1, 400, 408);
    assert.equal(boxed(ex), "TARGET()");
    assert.ok(ex.lines[0].startsWith("…") && ex.lines[0].endsWith("…"));
    assert.ok(ex.lines[0].length <= CAP);
});

test("a short mark in the middle of a long line is drawn in a window about it: context kept on both sides", () => {
    const line = "a".repeat(300) + "T()" + "b".repeat(297);
    const ex = excerptOf([line], 1, 300, 303);
    assert.equal(boxed(ex), "T()");
    assert.ok(ex.mark.col > 100, `text before the mark: ${ex.mark.col}`);
    assert.ok(ex.lines[0].length - ex.mark.endCol > 100, `text after the mark: ${ex.lines[0].length - ex.mark.endCol}`);
});

test("a mark near the start of a long line keeps the line's start", () => {
    const ex = excerptOf(["r = await ml.sh.run(['x'])" + "z".repeat(400)], 1, 10, 26);
    assert.equal(boxed(ex), "ml.sh.run(['x'])");
    assert.ok(ex.lines[0].startsWith("r = await ") && ex.lines[0].endsWith("…"));
});

test("a mark longer than the cap shows its start and ends in an ellipsis", () => {
    const line = "p = " + "m".repeat(400) + "tail";
    const ex = excerptOf([line], 1, 4, 404);
    assert.ok(ex.lines[0].length <= CAP);
    const text = boxed(ex);
    assert.ok(text.startsWith("mmmm"), "the start of the mark is shown");
    assert.ok(text.endsWith("…"), "the box ends in the ellipsis");
    assert.equal(ex.mark.endCol, ex.lines[0].length, "the box runs to the end of the drawn line");
    assert.ok(ex.mark.col < ex.mark.endCol);
});

test("a mark that begins past the cap on a line cut at the start too shows its start and ends in an ellipsis", () => {
    const line = "a".repeat(300) + "m".repeat(400) + "z";
    const ex = excerptOf([line], 1, 300, 700);
    assert.ok(ex.lines[0].startsWith("…") && ex.lines[0].endsWith("…"));
    assert.ok(boxed(ex).startsWith("mmm") && boxed(ex).endsWith("…"));
    assert.ok(ex.lines[0].length <= CAP);
});

test("a multi-line span clips each of its lines and keeps the mark inside the drawn ones", () => {
    const l1 = "a".repeat(300) + "START(", l3 = "z".repeat(10) + ")" + "q".repeat(400);
    const s = site(1, 300, 3, 11);
    const ex = taskAskExcerpt([l1, "mid", l3].join("\n"), s);
    assert.equal(ex.lines.length, 3);
    for (const l of ex.lines) assert.ok(l.length <= CAP);
    assert.equal(ex.lines[0].slice(ex.mark.col), "START(");
    assert.ok(ex.mark.endCol <= ex.lines[2].length && ex.mark.endCol >= 11);
});

test("no cut lands inside a surrogate pair, on a call line or a context line, whatever the offset", () => {
    for (const pre of ["", "a"]) {
        const line = pre + "😀".repeat(300);
        for (const at of [0, 1, 2, 7, 200, 201, 301, 399, 400, 500]) {
            const col = pre.length + (at - (at % 2));   // the span starts on a pair's boundary
            const ex = excerptOf([line, line, line], 2, Math.min(col, line.length - 2), Math.min(col, line.length - 2) + 2);
            for (const l of ex.lines) assert.ok(!lone.test(l), `pre=${JSON.stringify(pre)} at=${at}: a lone surrogate`);
            for (const l of ex.lines) assert.ok(l.length <= CAP);
            assert.ok(!lone.test(boxed(ex)));
        }
    }
});

test("the whole-cell form draws every line whole, with the validated mark as it was", () => {
    const long = "w".repeat(900);
    const code = ["a", long, `r = ${"c".repeat(300)}`, "d"].join("\n");
    const s = site(3, 4, 3, 304);
    assert.deepEqual(plain(taskAskExcerpt(code, s, true)), { first: 1, lines: code.split("\n"), mark: s });
    assert.equal(taskAskExcerpt(code, site(9, 0, 9, 1), true), undefined, "a site that does not hold is none there too");
});

// --- the window each drawn line was cut to, for the card to cut the HIGHLIGHTED line by ---

test("cuts holds each drawn line's window of the raw line: the drawn text is the window with an ellipsis at each cut end", () => {
    const long = "k".repeat(300);
    const ex = excerptOf(["a", long, "b"], 2, 100, 110);
    assert.equal(ex.cuts.length, ex.lines.length);
    ex.lines.forEach((d, i) => {
        const raw = ["a", long, "b"][ex.first - 1 + i], { s, e } = ex.cuts[i];
        assert.equal(d, (s > 0 ? "…" : "") + raw.slice(s, e) + (e < raw.length ? "…" : ""), `line ${i}`);
    });
    assert.deepEqual(ex.cuts[0], { s: 0, e: 1 });
});
