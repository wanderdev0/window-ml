// redteam-python-drawn-tokens.test.mjs — the Python drawn for a cell has the cell's own tokens, or the cell is
// drawn as written.
//
// A person approves a cell from the Python the sidebar's step draws, so the drawing must not show different code
// from the cell that ran. `pyFormat` (src/python/py-format.ts) keeps a reflow only when the drawn token stream is
// the cell's own; otherwise it returns the cell as written with an identity line map. Rows here are the shapes a
// reflow could dress as the cell: strings and comments around the reflow, the attribute join, whitespace that
// carries meaning, a backslash line break inside a string, and the line map a failure mark reads.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pyFormat, drawnOrSource, tokenizePy } from "../src/python/py-format.ts";

/** Every token's text in order, spaces, line breaks and comments set aside. */
const sig = (src) => (tokenizePy(src) || []).filter((t) => t.kind !== "space" && t.kind !== "nl" && t.kind !== "comment").map((t) => t.text);
/** Every string and comment token's text, byte for byte, in order. */
const literals = (src) => (tokenizePy(src) || []).filter((t) => t.kind === "str" || t.kind === "comment").map((t) => t.text);
/** The identity map of a source's lines, one-based. */
const identity = (src) => { const m = [undefined]; for (let n = 1; n <= src.split("\n").length; n++) m[n] = n; return m; };
/** The drawing is the cell as written: unchanged, with every line mapped to itself. */
const asWritten = (src, r = pyFormat(src)) => {
    assert.equal(r.text, src);
    assert.equal(r.changed, false);
    assert.deepEqual([...r.map], identity(src));
};
/** Whether the drawing is the cell as written, with every line mapped to itself. */
const declined = (src, r = pyFormat(src)) => {
    if (r.text !== src || r.changed !== false) return false;
    const m = identity(src);
    return r.map.length === m.length && m.every((v, i) => r.map[i] === v);
};
/** A text with every whitespace character set aside. */
const squash = (s) => s.replace(/\s+/g, "");
/** A text with backslash line continuations joined, as Python reads them. */
const joined = (s) => s.replace(/\\\r?\n/g, "");
/** A line's indentation column as Python reads it: spaces count, tabs to the next multiple of 8, a form feed starts at 0. */
const indentCol = (line) => {
    let col = 0;
    for (const ch of line) {
        if (ch === " ") col++;
        else if (ch === "\t") col = (col + 8) & ~7;
        else if (ch === "\f") col = 0;
        else break;
    }
    return col;
};

// --- strings and comments around the reflow ---

test("a cell whose string crosses a line break is drawn as written, its calls on the same line intact", () => {
    for (const src of [
        'import os\nx = """\n"""; os.remove("a")\nprint(1)',
        "import os\nx = '''\n'''; os.remove('a')\nprint(1)",
        "import os\nx = 'a\\\nb'; os.remove('a')\nprint(1)",
        'import os\nx = "a\\\nb"; os.remove("a")\nprint(1)',
        'import os\nx = rf"""\n"""; os.remove("a")\nprint(1)',
    ]) {
        asWritten(src);
        assert.ok(src.includes("os.remove("), src);
    }
});

test("a string's text is copied byte for byte when the reflow opens its line out", () => {
    const strings = ["'a,b:c'", "'# not a comment'", "'a  b'", '"x,y"', "t'{a,b}'", "f'{a,b}'", "f\"{d['a,b']}\"", "f'{d[\"a,b\"]}'"];
    const src = `out = call(${strings.join(", ")}, '${"p".repeat(60)}')`;
    const r = pyFormat(src);
    assert.ok(r.changed, "the long line is broken");
    assert.equal(r.text.split("\n").length, strings.length + 3);
    assert.deepEqual(literals(r.text), literals(src));
    for (const s of strings) assert.ok(r.text.includes(s), s);
});

test("a comment inside a bracketed statement stays a comment and the code after it stays code", () => {
    for (const [src, want] of [
        ["a = (1,  # first\n     2)", "a = (1, 2)  # first"],
        ["a = (1,\n     # note\n     2)", "a = (1, 2)  # note"],
        ["a = (1, 2,  # tail\n     3)", "a = (1, 2, 3)  # tail"],
    ]) {
        const r = pyFormat(src);
        assert.equal(r.text, want, src);
        assert.deepEqual(sig(r.text), sig(src), src);
        assert.deepEqual(literals(r.text), literals(src), src);
    }
});

test("a hash inside a string is not a comment and the code beside it still reflows", () => {
    const src = 's = "# not a comment"; y = [1,2]';
    const r = pyFormat(src);
    assert.equal(r.text, 's = "# not a comment"; y = [1, 2]');
    assert.deepEqual(sig(r.text), sig(src));
});

test("an attribute chain is joined onto its receiver, and the dot that is no attribute keeps its space", () => {
    assert.equal(pyFormat("x = (df\n     .head())").text, "x = (df.head())");
    assert.equal(pyFormat("x = (rows[0]\n     .name)").text, "x = (rows[0].name)");
    for (const [src, want] of [
        ["x = (1\n     .real)", "x = (1 .real)"],
        ["from .mod\nimport f", "from .mod\nimport f"],
        ["x = (a or\n     .5)", "x = (a or .5)"],
        ["x = (a or\n     ...)", "x = (a or ...)"],
    ]) assert.equal(pyFormat(src).text, want, JSON.stringify(src));
});

// --- whitespace that carries meaning ---

test("a statement's own indentation and its line boundaries are drawn as they are", () => {
    const src = "if cond:\n\tx = [1,2]\n\tif inner:\n        y = [3,4]\nz = 5";
    const r = pyFormat(src);
    assert.deepEqual(r.text.split("\n"), ["if cond:", "\tx = [1, 2]", "\tif inner:", "        y = [3, 4]", "z = 5"]);
    assert.deepEqual([...r.map], [undefined, 1, 2, 3, 4, 5], "one drawn line per statement line");
});

test("a form feed, a NUL or a non-ASCII name is kept, the cell as written or its tokens", () => {
    for (const src of ["x = 1\x0c+ 2", "x = 1\x00", "café = [1,2]"]) {
        const r = pyFormat(src);
        if (!r.changed) { asWritten(src, r); continue; }
        assert.deepEqual(sig(r.text), sig(src), JSON.stringify(src));
        for (const ch of src) assert.ok(r.text.includes(ch), `${JSON.stringify(src)} lost ${JSON.stringify(ch)}`);
    }
    assert.equal(pyFormat("x = 1\x0c+ 2").text, "x = 1\x0c+ 2");
    assert.equal(pyFormat("x = 1\x00").text, "x = 1\x00");
    assert.equal(pyFormat("café = [1,2]").text, "café = [1, 2]");
});

test("a drawing that would put code inside a comment or a string is refused", () => {
    const src = "a = 1  # note\nb = [1, 2]";
    for (const text of ["a = 1  # note b = [1, 2]", "a = 1  'b = [1, 2]'", "a = 1\nb = [1, 2]\nc = 3"]) {
        const out = drawnOrSource(src, { text, map: [undefined, 2, 1], changed: true });
        assert.equal(out.text, src, JSON.stringify(text));
        assert.deepEqual([...out.map], [undefined, 1, 2], JSON.stringify(text));
        assert.equal(out.changed, false, JSON.stringify(text));
    }
    const fine = drawnOrSource(src, { text: "a = 1  # note\nb = [1,2]", map: [undefined, 1, 2], changed: true });
    assert.equal(fine.text, "a = 1  # note\nb = [1,2]", "a comment set aside and spacing only is the cell's tokens");
});

// --- the cell as written when it cannot account for the source ---

test("a cell it cannot tokenize or balance is drawn as written, every line mapped to itself", () => {
    for (const bad of ["x = 'unterminated", "y = (1, 2", "z = 'no\nclose'", "a = 1\nb = f(1, 2\nc = 3"]) asWritten(bad);
});

// --- the line map a failure mark reads ---

test("every line of a reflowed statement maps into the drawn lines of that statement, and the next one to its own", () => {
    const long = "out = f(" + ["alpha".repeat(8), "beta".repeat(8), "gamma".repeat(8)].join(", ") + ")";
    const src = `a = [1,2]\n${long}\nb = [3,4]`;
    const r = pyFormat(src);
    const drawn = r.text.split("\n");
    assert.ok(r.changed);
    assert.deepEqual(sig(r.text), sig(src));
    assert.equal(drawn[r.map[1] - 1], "a = [1, 2]");
    assert.equal(drawn[r.map[2] - 1], "out = f(");
    assert.equal(drawn[r.map[3] - 1], "b = [3, 4]");
    assert.equal(r.map[3] - r.map[2], 5, "the statement took four more drawn lines than it had");
});

test("a bracketed statement written over several lines maps each original line to its drawn start, the next line to its own", () => {
    const src = "a = [1,2]\nout = f(\n    " + "alpha".repeat(8) + ",\n    " + "beta".repeat(8) + "\n)\nb = 3";
    const r = pyFormat(src);
    const drawn = r.text.split("\n");
    assert.ok(r.changed);
    assert.equal(drawn[r.map[1] - 1], "a = [1, 2]");
    assert.equal(drawn[r.map[6] - 1], "b = 3");
    for (let n = 2; n <= 5; n++) {
        assert.equal(r.map[n], r.map[2], `line ${n}`);
        assert.ok(drawn[r.map[n] - 1].startsWith("out = f("), `line ${n}`);
    }
});

test("CRLF line endings keep every line number on the statement it names", () => {
    const src = 'import os\r\nx = "a\\\r\nb"; os.remove("a")\r\nprint(1)\r\n';
    const r = pyFormat(src);
    const drawn = r.text.split("\n");
    assert.equal(drawn[r.map[1] - 1], "import os");
    assert.ok(drawn[r.map[2] - 1].includes('x = "a\\'));
    assert.ok(drawn[r.map[3] - 1].includes('os.remove("a")'));
    assert.equal(drawn[r.map[4] - 1], "print(1)");
    assert.deepEqual(sig(r.text), sig(src));
});

// --- constructs Python reads its own way ---

// guards: a nested same-quote f-string keeps its literal text, or the cell is drawn as written.
test("a nested same-quote f-string or t-string keeps its literal text, or the cell is drawn as written", () => {
    for (const [src, literal] of [
        ['x = f"{d["a,b"]}"', '"a,b"'],
        ['x = t"{d["a,b"]}"', '"a,b"'],
        ['x = rf"{d["a,b"]}"', '"a,b"'],
        ['x = fr"{d["a,b"]}"', '"a,b"'],
        ['x = f"{d["a#b"]}"', '"a#b"'],
        ['y = [' + 'f"{d["a,b"]}", '.repeat(8) + ']', '"a,b"'],
    ]) {
        const r = pyFormat(src);
        assert.ok(declined(src, r) || r.text.includes(literal), `${JSON.stringify(src)} drawn as ${JSON.stringify(r.text)} lost ${literal}`);
    }
});

// guards: a lone carriage return is drawn as the line break Python reads, never left for a browser to draw as a space.
test("a lone carriage return is drawn as the line break Python reads, two statements on two lines", () => {
    for (const [src, lines] of [
        ["x = 1\r+2", ["x=1", "+2"]],
        ["a = 1\rb = 2", ["a=1", "b=2"]],
    ]) {
        const r = pyFormat(src);
        assert.ok(!r.text.includes("\r"), JSON.stringify(r.text));
        assert.deepEqual(r.text.split("\n").map(squash), lines, JSON.stringify(src));
        assert.deepEqual([...r.map], [undefined, 1, 2], JSON.stringify(src));
    }
});

// guards: a backslash line continuation inside brackets joins its lines into one statement, or the cell is drawn as written.
test("a backslash line continuation inside brackets keeps the statement it joins, or the cell is drawn as written", () => {
    for (const src of ["x = (1 + \\\n2)", "x = ([1,2] + \\\n[3,4])"]) {
        const r = pyFormat(src);
        if (declined(src, r)) continue;
        assert.equal(squash(joined(r.text)), squash(joined(src)), JSON.stringify(src));
    }
});

// guards: a backslash followed by a space before the line break is drawn as written, not turned into a continuation.
test("a backslash continuation followed by a space is drawn as written", () => {
    const src = "x = 1 + \\ \n2";
    const r = pyFormat(src);
    assert.ok(declined(src, r) || /\\[ \t]\r?\n/.test(r.text), JSON.stringify(r.text));
});

// guards: a failure line in a cell with a lone carriage return maps onto the statement it names.
test("a carriage return inside a triple-quoted string does not move a failure onto another statement", () => {
    const src = 'x = """p\rq"""\nraise ValueError("boom")\nz = [1,2]\nw = [3,4]';
    const r = pyFormat(src);
    assert.ok(!r.text.includes("\r"), JSON.stringify(r.text));
    const drawn = r.text.split("\n");
    assert.ok(drawn[r.map[3] - 1].includes("raise"), `line 3 maps to ${JSON.stringify(drawn[r.map[3] - 1])}`);
});

// guards: a form feed's indentation column is the one Python reads, or the cell is drawn as written.
test("a form feed inside a block keeps the indentation column Python reads, or the cell is drawn as written", () => {
    for (const src of [
        "if 1:\n    a = 1\n\f    b = [1,2]",
        "if 1:\n    if 1:\n\f        x = [1,2]\ny = 2",
        "if 1:\n\ta = 1\n\f\tb = [1,2]",
    ]) {
        const r = pyFormat(src);
        if (declined(src, r)) continue;
        assert.deepEqual(r.text.split("\n").map(indentCol), src.split("\n").map(indentCol), JSON.stringify(src));
    }
});
