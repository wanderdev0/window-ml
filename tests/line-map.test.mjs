// Mapping line numbers across a whitespace-only reformat, for ANY formatter.
//
// Every pretty-printer we show code through moves line numbers, and a stack trace's entire content is a line
// number. The Python formatter builds its own map as it goes; js-beautify gives nothing back. Deriving the
// map from the two TEXTS covers both — and refuses when they are not the same code, because a map derived
// from a mismatch points confidently at the wrong line, which is worse than an un-mapped number the reader
// could at least distrust.
import test from "node:test";
import assert from "node:assert/strict";
import { lineMapBetween, siteInFormatted } from "../src/line-map.ts";

test("a line that moved down maps to where it went", () => {
    const before = "a = 1\nb = f(x, y)\nc = 3";
    const after = "a = 1\nb = f(\n    x,\n    y\n)\nc = 3";
    const map = lineMapBetween(before, after);
    assert.deepEqual([map[1], map[2], map[3]], [1, 2, 6]);
});

test("identical text maps to itself", () => {
    const src = "one\ntwo\nthree";
    assert.deepEqual(lineMapBetween(src, src).slice(1), [1, 2, 3]);
});

test("a line JOINED onto the one above maps to it", () => {
    // The other direction: a formatter that pulls a wrapped call back onto one line.
    const map = lineMapBetween("f(\n  a,\n  b\n)", "f(a, b)");
    assert.deepEqual([map[1], map[2], map[3], map[4]], [1, 1, 1, 1]);
});

test("blank lines take the mapping of the next line with code on it", () => {
    // They have no character to anchor on, and the next real line is where a reader looking for them lands.
    const map = lineMapBetween("a\n\n\nb", "a\nb");
    assert.equal(map[1], 1);
    assert.equal(map[4], 2);
    assert.equal(map[2], 2, "a blank line points forward, not at nothing");
    assert.equal(map[3], 2);
});

test("a trailing blank run takes the last real line rather than falling off the end", () => {
    const map = lineMapBetween("a\nb\n\n\n", "a\nb\n");
    for (let n = 1; n <= 5; n++) assert.equal(typeof map[n], "number", `line ${n} has no mapping`);
    assert.equal(map[3], 2);
});

test("indentation alone is not a change", () => {
    const map = lineMapBetween("if x:\nreturn 1", "if x:\n    return 1");
    assert.deepEqual([map[1], map[2]], [1, 2]);
});

test("it REFUSES when the two are not the same code", () => {
    // The whole safety property. A formatter that renamed, dropped or reordered anything cannot be mapped,
    // and guessing would put the marker on an innocent line.
    assert.equal(lineMapBetween("a = 1\nb = 2", "a = 1\nb = 3"), null, "a changed token");
    assert.equal(lineMapBetween("a = 1\nb = 2", "a = 1"), null, "a dropped line");
    assert.equal(lineMapBetween("a = 1", "a = 1\nb = 2"), null, "an added one");
});

test("what it CANNOT see: whitespace inside a string literal", () => {
    // Said plainly rather than pretended away. `'a  b'` and `'a b'` strip to the same characters, so a
    // formatter that re-spaced a string would be mapped as though nothing happened. Telling them apart needs
    // a tokenizer per language — the thing this exists to avoid — and both formatters using it copy strings
    // byte-for-byte (py-format asserts exactly that). This test exists so the gap is a known one.
    assert.notEqual(lineMapBetween("s = 'a  b'", "s = 'a b'"), null, "not caught — by design, see line-map.ts");
});

test("every line has an answer, so a lookup can never return undefined", () => {
    const map = lineMapBetween("\n\na = 1\n\nb = 2\n\n", "a = 1\nb = 2\n");
    for (let n = 1; n <= 7; n++) assert.equal(typeof map[n], "number", `line ${n}`);
});

// --- a span in the original, drawn on the reformatted text (an approval site, src/ask-site.ts) ---

/** The text a span covers in `text`: 1-based lines, 0-based columns, the end exclusive. */
function sliceOf(text, s) {
    const lines = text.split("\n");
    const at = (l, c) => lines.slice(0, l - 1).reduce((n, x) => n + x.length + 1, 0) + c;
    return text.slice(at(s.line, s.col), at(s.endLine, s.endCol));
}
const squash = (t) => t.replace(/[ \t\r\n]/g, "");
const ORIGINAL = "a = 1\nr = await ml.sh.run(['echo', 'aaaaaaaaaa', 'bbbbbbbbbb'])\nz = 2";
const REFLOWED = "a = 1\nr = await ml.sh.run([\n    'echo',\n    'aaaaaaaaaa',\n    'bbbbbbbbbb'\n])\nz = 2";
const CALL = { line: 2, col: 10, endLine: 2, endCol: 57 };

test("a span on text that was not reflowed maps to itself", () => {
    assert.deepEqual(siteInFormatted(ORIGINAL, ORIGINAL, CALL), CALL);
    assert.equal(sliceOf(ORIGINAL, CALL), "ml.sh.run(['echo', 'aaaaaaaaaa', 'bbbbbbbbbb'])");
});

test("a span on a line the formatter broke up covers the same tokens, now over several lines", () => {
    const s = siteInFormatted(ORIGINAL, REFLOWED, CALL);
    assert.ok(s);
    assert.equal(squash(sliceOf(REFLOWED, s)), squash(sliceOf(ORIGINAL, CALL)));
    assert.deepEqual([s.line, s.col, s.endLine, s.endCol], [2, 10, 6, 2]);
});

test("a span that starts in range and ends past the code is clamped to the code's end", () => {
    const s = siteInFormatted(ORIGINAL, ORIGINAL, { line: 3, col: 0, endLine: 9, endCol: 40 });
    assert.deepEqual(s, { line: 3, col: 0, endLine: 3, endCol: 5 });
    const t = siteInFormatted(ORIGINAL, ORIGINAL, { line: 3, col: 2, endLine: 3, endCol: 99 });
    assert.deepEqual(t, { line: 3, col: 2, endLine: 3, endCol: 5 }, "a column past the line's end stops at it");
});

test("a span that starts outside the code, or covers nothing, draws nothing", () => {
    for (const s of [{ line: 9, col: 0, endLine: 9, endCol: 3 }, { line: 3, col: 40, endLine: 3, endCol: 45 }, { line: 0, col: 0, endLine: 1, endCol: 2 },
        { line: 2, col: 4, endLine: 2, endCol: 4 }, { line: 2, col: 9, endLine: 1, endCol: 0 }, { line: 1.5, col: 0, endLine: 2, endCol: 1 }])
        assert.equal(siteInFormatted(ORIGINAL, ORIGINAL, s), null, JSON.stringify(s));
});

test("two texts that are not the same code give no span", () => {
    assert.equal(siteInFormatted(ORIGINAL, ORIGINAL.replace("echo", "ecko"), CALL), null);
});
