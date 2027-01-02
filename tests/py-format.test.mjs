// The Python pretty-printer for the RENDERED view.
//
// A model writes dense one-liners on purpose — that is the right trade for the thing paying per token, and
// the wrong one for the person reading the step. So the rendered view reflows and the model's own text is
// left exactly as it was.
//
// Two invariants make that safe rather than a second source of truth, and most of this file is about them:
// the TOKENS never change (so the displayed code always runs the same as the code that ran), and the line
// MAP says where each original line went (so a traceback still points somewhere true).
import test from "node:test";
import assert from "node:assert/strict";
import { pyFormat, drawnOrSource, tokenizePy, deepestUserLine, lineChanged } from "../src/python/py-format.ts";
import { askSiteIn } from "../src/ask-site.ts";
import { askValuesIn, valueNamesIn } from "../src/ask-values.ts";
import { tableLiterals } from "../src/python/table-literals.ts";

/** Every token, in order, with all whitespace gone. Two sources with the same signature are the same code. */
const sig = (src) => (tokenizePy(src) || []).filter((t) => t.kind !== "space" && t.kind !== "nl").map((t) => t.text).join(" ");

test("the tokens are never changed — only the whitespace between them", () => {
    const src = [
        "df = tables['df']",
        "out = pd.DataFrame({'metric':['Grand total','Per quarter']+['Top rep: '+rep.index[0]],'value':[grand, dict(per_q), int(rep.iloc[0])]})",
        "print(rep.to_string()); print(region.to_string())",
        "return out",
    ].join("\n");
    const r = pyFormat(src);
    assert.ok(r.changed, "this is exactly the shape that needed reflowing");
    // THE invariant. Anything that renames, reorders, drops or merges a token would show up here, and it is
    // what lets the rendered code be trusted as the code that ran.
    assert.equal(sig(r.text), sig(src));
});

test("a long call opens out at its arguments, and short lines are left alone", () => {
    const src = "qs = ['Q1','Q2','Q3','Q4']\nout = f(aaaaaaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbbbbbbbb, cccccccccccccccccccccccccc, dddddddddddddddddddddd)";
    const lines = pyFormat(src).text.split("\n");
    assert.equal(lines[0], "qs = ['Q1', 'Q2', 'Q3', 'Q4']", "short: spacing only, still one line");
    assert.equal(lines[1], "out = f(");
    assert.match(lines[2], /^ {4}aaaaaaaaaaaaaaaaaaaaaaaa,$/, "one argument per line, indented, comma trailing");
    assert.equal(lines.at(-1), ")");
});

test("a single-argument call still breaks the thing INSIDE it", () => {
    // `pd.DataFrame({...})` has no top-level comma, and skipping past a group with no separators left the
    // dict it wraps on one 180-character line — the exact case this was written for.
    const src = "out = pd.DataFrame({'a': [1, 2, 3], 'b': [4, 5, 6], 'ccccccccccccccc': [7, 8, 9], 'ddddddddddddddd': [10, 11, 12]})";
    const text = pyFormat(src).text;
    assert.match(text, /^out = pd\.DataFrame\(\{$/m);
    assert.match(text, /^ {4}'a': \[1, 2, 3\],$/m);
    assert.equal(sig(text), sig(src));
});

test("PEP8 spacing: after a comma and after a dict colon — but never inside a subscript", () => {
    const r = pyFormat("x = {'a':1,'b':2}\ny = z[1:2]\nw = df[qs].sum(axis=1)");
    const lines = r.text.split("\n");
    assert.equal(lines[0], "x = {'a': 1, 'b': 2}");
    // A slice and an annotation are indistinguishable without a parser and PEP8 wants them spaced
    // differently, so leaving it is always right and spacing it sometimes is not.
    assert.equal(lines[1], "y = z[1:2]", "a slice colon is untouched");
    assert.equal(lines[2], "w = df[qs].sum(axis=1)", "a keyword = stays tight, as PEP8 asks");
});

// --- a dot that reads an attribute ---

test("a chain written over several lines is drawn with no space before its dots", () => {
    for (const [src, want] of [
        ["(df\n .head()\n .to_csv('a'))", "(df.head().to_csv('a'))"],
        ["x = (rows[0]\n     .name)", "x = (rows[0].name)"],
        ["x = (', '\n     .join(a))", "x = (', '.join(a))"],
        ["x = ({'a': 1}\n     .get('a'))", "x = ({'a': 1}.get('a'))"],
        ["x = (df2\n     .head())", "x = (df2.head())"],
    ]) {
        const out = pyFormat(src);
        assert.equal(out.text, want);
        assert.equal(out.text.replace(/\s/g, ""), src.replace(/\s/g, ""), "only whitespace moved");
        assert.ok(src.split("\n").every((_, n) => out.map[n + 1] === 1), "every line of the chain maps to the drawn one");
    }
});

test("a dot that needs its space keeps it: after a number, in a float, an ellipsis, a relative import", () => {
    for (const src of ["x = (1 .real)", "x = (0x1f .real)", "x = (1_000 .real)", "x = (a if b else .5)", "x = (a and .5)", "x = [1, .5]",
        "x = (a or ...)", "from .mod import f", "from . import f", "from ..mod import f"]) {
        assert.equal(pyFormat(src).text, src);
    }
    assert.equal(pyFormat("x = (1\n     .real)").text, "x = (1 .real)", "joined, `1.real` would be no Python");
});

// --- joining the lines of a bracket ---

test("joining two lines never makes one token of two, with an indent and without", () => {
    const pairs = [
        ["a", "and b"], ["not", "ready"], ["a if b", "else c"],             // two words
        ["a and", "1"], ["1", "if a else b"], ["a if b else", ".5"],        // a word and a number
        ["a in", "'bc'"], ["'bc'", "in a"], ["b or", "r'x'"],               // a word and a string
        ["''", "'b'"], ["'a'", "'b'"], ['""', '"b"'],                       // two strings
        ["a", "+ b"], ["a <", "-b"],                                        // an operator
    ];
    for (const [one, two] of pairs) {
        for (const gap of ["\n", "\n    ", "\n\t", " \n", "\n\n", "\r\n"]) {
            for (const [open, close] of ["()", "[]", "{}"]) {
                const src = `x = ${open}${one}${gap}${two}${close}`;
                const out = pyFormat(src).text;
                assert.equal(out, `x = ${open}${one} ${two}${close}`, JSON.stringify(src));
                assert.equal(sig(out), sig(src), JSON.stringify(src));
            }
        }
    }
});

test("a comment between two joined lines does not join their words either", () => {
    assert.equal(pyFormat("x = (a# why\nor b)").text, "x = (a or b)  # why");
});

test("a line too long for the panel keeps its words apart where it was joined", () => {
    const long = "x".repeat(60);
    const src = `f(${long}\nif ${long}\nelse\n1, not\nready)`;
    const out = pyFormat(src).text;
    assert.ok(out.includes("\n"), "the line is broken again");
    assert.equal(sig(out), sig(src));
});

test("no space is drawn after an opening bracket whose first element stood on the next line", () => {
    for (const [src, want] of [["print(\n    x\n)", "print(x)"], ["print(\nx\n)", "print(x)"], ["y = [\n    1,\n    2\n]", "y = [1, 2]"],
        ["d = {\n    'a': 1\n}", "d = {'a': 1}"]]) assert.equal(pyFormat(src).text, want);
});

test("a comment on a line of its own keeps its own indent, and one inside a bracket follows the statement it is in", () => {
    for (const [src, text] of [
        ["a=1\n# note\nb=2", "a=1\n# note\nb=2"],
        ["# first\na=1", "# first\na=1"],
        ["def f():\n    a=1\n    # in the body\n    b=2\n# out\nc=3", "def f():\n    a=1\n    # in the body\n    b=2\n# out\nc=3"],
        ["if a:\n    b=1\n        # deeper\n    c=2", "if a:\n    b=1\n        # deeper\n    c=2"],
        ["a=1 # tail", "a=1  # tail"],
        ["if a:\n    x=f(\n        1,\n        # inside\n        2)\n    y=3", "if a:\n    x=f(1, 2)  # inside\n    y=3"],
        ["x=[\n  # one\n  1,\n  2, # two\n]", "x=[1, 2,]  # one  # two"],
    ]) assert.equal(pyFormat(src).text, text, JSON.stringify(src));
});

test("strings and comments are copied byte for byte", () => {
    const src = "s = 'a,b:c'   # a comment, with: punctuation\nt = \"keep  the   spaces\"";
    const r = pyFormat(src);
    assert.match(r.text, /'a,b:c'/, "no spacing applied inside a string");
    assert.match(r.text, /# a comment, with: punctuation/);
    assert.match(r.text, /"keep {2}the {3}spaces"/);
});

test("a triple-quoted string is left entirely alone", () => {
    // It carries its own newlines, so re-joining the statement would change the string VALUE.
    const src = 'doc = """line one\n  line two\n"""\nx = 1';
    const r = pyFormat(src);
    assert.match(r.text, /"""line one\n {2}line two\n"""/);
    assert.equal(sig(r.text), sig(src));
});

// --- the cell's own tokens, or the cell as written ---

const QUOTES = ["'", '"', "'''", '"""'];
const PREFIXES = ["", "r", "b", "f", "R", "rb", "Br", "fr", "rF"];
/** A string's text with a backslash before a line break at each place, `⏎` standing for the break. */
const BROKEN = {
    "on its first line": "\\⏎ab",
    "after text on its first line": "ab\\⏎cd",
    "on a middle line": "ab\\⏎cd\\⏎ef",
    "on its last line": "ab\\⏎",
    "two in a row": "ab\\⏎\\⏎cd",
    "after an escaped backslash": "ab\\\\\\⏎cd",
};
/** The same beside a plain line break, which only a triple-quoted string holds. */
const MIXED = { "after a plain break": "ab⏎cd\\⏎ef", "before a plain break": "\\⏎ab⏎cd", "an escaped backslash before a plain break": "ab\\\\⏎cd" };

/** Every string of the table, as `[name, literal, line break]`. */
function brokenStrings() {
    const out = [];
    for (const nl of ["\n", "\r\n"]) for (const q of QUOTES) for (const p of PREFIXES) {
        for (const [where, body] of Object.entries(q.length === 3 ? { ...BROKEN, ...MIXED } : BROKEN)) {
            out.push([`${p}${q} ${where} ${JSON.stringify(nl)}`, p + q + body.replaceAll("⏎", nl) + q, nl]);
        }
    }
    return out;
}
/** The line `needle` stands on in `src`, from 1. */
const lineOf = (src, needle) => { const at = src.indexOf(needle); assert.ok(at >= 0, needle); return src.slice(0, at).split("\n").length; };

test("a string over several lines, in every kind of string: the cell's tokens, their lines and the map", () => {
    const cases = brokenStrings();
    assert.equal(cases.length, 2 * PREFIXES.length * (2 * 6 + 2 * 9));
    for (const [name, lit, nl] of cases) {
        const src = ["first(1)", `held = ${lit}; second(2)`, "", "call(", "    third,", `    ${lit}, fourth)`, "fifth={'a':1}"].join(nl);
        const toks = tokenizePy(src);
        assert.ok(toks, name);
        assert.equal(toks.map((t) => t.text).join(""), src, name);
        let at = 0;
        for (const t of toks) { assert.equal(t.line, src.slice(0, at).split("\n").length, `${name}: ${JSON.stringify(t.text)}`); at += t.text.length; }
        const r = pyFormat(src);
        assert.equal(sig(r.text), sig(src), name);
        assert.ok(r.changed, `${name}: the last line is still reflowed`);
        const drawn = r.text.split("\n");
        for (const word of ["first", "held", "second", "call", "fifth"]) {
            assert.ok(drawn[r.map[lineOf(src, word)] - 1].includes(word), `${name}: ${word} maps to the line it is drawn on`);
        }
        assert.equal(r.map.length - 1, src.split("\n").length, name);
        for (let n = 1; n < r.map.length; n++) assert.ok(r.map[n] >= 1 && r.map[n] <= drawn.length, `${name}: line ${n}`);
    }
});

test("a call after such a string keeps its place, its names and its table", () => {
    const cases = brokenStrings();
    assert.ok(cases.length > 0);
    for (const [name, lit, nl] of cases) {
        const src = [`held = ${lit}`, `ml.table("https://example.com/a.csv")`, `ml.fetch(address + 1, ${lit}, other.path)`].join(nl);
        const lines = src.split("\n"), line = lineOf(src, "ml.fetch");
        const site = { line, col: 0, endLine: lines.length, endCol: lines.at(-1).length };
        assert.deepEqual(askSiteIn(src, { ...site, call: "ml.fetch" }), site, name);
        assert.deepEqual(valueNamesIn(src, site), ["address", "other"], name);
        assert.deepEqual(tableLiterals(src), [{ src: "https://example.com/a.csv", opts: {} }], name);
    }
});

test("a call in a cell whose f-string the formatter cannot close has no place and no names", () => {
    const call = "ml.fetch(address + 1)", at = { line: 2, col: 0, endLine: 2, endCol: call.length };
    for (const [lit, place, names] of [["f'{a}'", at, ["address"]], ['f"{d["a,b"]}"', undefined, []]]) {
        const src = `x = ${lit}\n${call}`;
        assert.deepEqual(askSiteIn(src, { ...at, call: "ml.fetch" }), place);
        assert.deepEqual(place ? valueNamesIn(src, place) : askValuesIn(src, place, [{ name: "address", text: "'a'" }]) ?? [], names);
    }
});

test("a reflow whose tokens are not the cell's gives the cell as written, with an identity map", () => {
    const src = "a = f(b, 'c')\nd = df.head()  # note";
    const as = (text) => drawnOrSource(src, { text, map: [undefined, 2, 1], changed: true });
    const written = { text: src, map: [undefined, 1, 2], changed: false };
    for (const [what, text] of [
        ["one dropped", "a = f('c')\nd = df.head()"], ["one added", "a = f(b, 'c')\nd = df.head()\nd"], ["the last dropped", "a = f(b, 'c')\nd = df.head("],
        ["two swapped", "a = f('c', b)\nd = df.head()"], ["two made one", "a = f(b, 'c')\nd = df.headd()"], ["one made two", "a = f(b, 'c')\nd = d f.head()"],
        ["another string", "a = f(b, 'c ')\nd = df.head()"], ["a statement in a comment", "a = f(b, 'c')  # d = df.head()"], ["no Python", "a = f(b, 'c\nd = df.head()"], ["nothing", ""],
    ]) {
        const out = as(text);
        assert.equal(out.text, written.text, what);
        assert.deepEqual([...out.map], written.map, what);
        assert.equal(out.changed, false, what);
    }
    for (const text of ["a = f(\n    b,\n    'c'\n)\nd = df.head()", "a = f(b, 'c')\nd = df .head()", src]) assert.equal(as(text).text, text, "whitespace, a comment and a chain's join may change");
});

test("a dot that is no attribute's is a token of its own", () => {
    for (const [src, text] of [["x = (1 .real)", "x = (1.real)"], ["from .a import b", "from.a import b"], ["x = (a or .5)", "x = (a or.5)"], ["x = (a or ...)", "x = (a or...)"]]) {
        assert.equal(drawnOrSource(src, { text, map: [undefined, 1], changed: true }).text, src);
    }
});

/** A line the reflow opens up, beside each cell below: a cell drawn as written leaves it alone. */
const DENSE = "z={'a':1}";

test("a cell with a backslash outside its strings is drawn as written", () => {
    for (const first of ["x = (1 + \\\n2)", "x = 1 + \\\n    2", "x = 1 + \\ \n2", "x = f(a, \\\r\n  b)", "x = \\", "x = [a,\\b]"]) {
        const src = `${first}\n${DENSE}`, r = pyFormat(src);
        assert.equal(r.text, src);
        assert.equal(r.changed, false);
        assert.deepEqual(r.map.slice(1), src.split("\n").map((_, n) => n + 1));
    }
    assert.ok(pyFormat(`x = 'a\\b'  # \\\n${DENSE}`).changed, "one in a string or a comment is no such backslash");
});

test("an f-string or t-string is read to the quote that ends it, or the cell is drawn as written", () => {
    const written = ['f"{d["a,b"]}"', 't"{d["a,b"]}"', 'rf"{d["a#b"]}"', "f'{d['a']}'", 'f"\\{d["a,b"]}"', 'f"{{{d["a,b"]}}}"', 'f"{x:{d["a,b"]}}"', "f\"{x:'>3}{d['}\"a,b\"']}\"",
        "f\"{f'{d['a,b']}'}\"", 'f"{a', 'f"}"', 'f"{a)}"', 'f"{a\\}"', 'f"""{a # b\n}"""', 'f"""{a:\n}"""', 'f"{(a}"'];
    for (const lit of written) {
        const src = `x = ${lit}\n${DENSE}`, r = pyFormat(src);
        assert.equal(r.text, src);
        assert.equal(r.changed, false);
    }
    const read = ["f'a'", 'f"{a}"', "f\"{d['a,b']}\"", "f\"{d['}']}\"", 'f"{{a}}"', 'f"{{"', 'f"{ {1:2}[1] }"', 'f"{a:>{w}}"', 'f"{a!r:>3}"', 'f"{f(a,b)[1:2]}"', 'f"\\N{BULLET}"', 'f"\\"{a}"', 'f"\\{a}"', 'f"""{d["a,b"]}"""',
        "f\"{f'{a}'}\"", "t\"{d['a']}\"", '"{"', 'b"}"', "f\"{'{'}\"", "f\"{'''a,b'''}\"", "f\"{'''it's'''}\"", "f\"{'\\'}'}\""];
    for (const lit of read) assert.equal(pyFormat(`x = ${lit}\n${DENSE}`).text, `x = ${lit}\nz={'a': 1}`);
});

test("a cell with a control character other than a tab and a line break is drawn as written", () => {
    const controls = [...Array(32).keys(), 127].map((n) => String.fromCharCode(n)).filter((c) => !"\t\n\r".includes(c));
    assert.equal(controls.length, 30);
    for (const c of controls) for (const first of [`x =${c} 1`, `if a:\n    b\n${c}    x = 1`, `if a:\n${c}\tx = 1`, `    ${c}x = 1`, `x = 'p${c}q'`, `x = """p\n${c}q"""`, `x = 1  # ${c}`]) {
        const src = `${first}\n${DENSE}`, r = pyFormat(src);
        assert.equal(r.text, src, JSON.stringify(src));
        assert.equal(r.changed, false);
        assert.deepEqual(r.map.slice(1), src.split("\n").map((_, n) => n + 1));
    }
    assert.ok(pyFormat(`if a:\r\n\tx = 1\r\n${DENSE}`).changed, "a tab and a line break are read");
});

test("a lone carriage return is the line break Python reads, in code and in a string", () => {
    for (const [src, want, map] of [
        ["a = 1\rb = 2", "a = 1\nb = 2", [1, 2]],
        ["a = 1  # note\rb = 2", "a = 1  # note\nb = 2", [1, 2]],
        ['x = """p\rq"""\nraise a\nz=[1,2]', 'x = """p\nq"""\nraise a\nz=[1, 2]', [1, 2, 3, 4]],
        ["x = 'p\\\rq'; a\rb", "x = 'p\\\nq'; a\nb", [1, 2, 3]],
    ]) {
        const r = pyFormat(src);
        assert.equal(r.text, want);
        assert.deepEqual(r.map.slice(1), map);
        assert.equal(r.changed, true);
    }
});

test("a reflow that gives the cell back has each line mapped to itself", () => {
    const src = `out = f(\n    ${"a".repeat(50)},\n    ${"b".repeat(50)}\n)`;
    const r = pyFormat(src);
    assert.equal(r.text, src);
    assert.equal(r.changed, false);
    assert.deepEqual(r.map.slice(1), [1, 2, 3, 4]);
});

test("pyFormat itself answers through that check", () => {
    const src = `f(${"a".repeat(50)}, , ${"b".repeat(50)})`;
    const r = pyFormat(src);
    assert.equal(r.text, src);
    assert.equal(r.changed, false);
});

test("blank lines and indentation survive", () => {
    const src = "def f():\n    a = 1\n\n    return a\n";
    const r = pyFormat(src);
    assert.equal(r.text.replace(/\n$/, ""), "def f():\n    a = 1\n\n    return a");
    assert.equal(r.changed, false, "nothing here was worth moving");
});

// The line map. Reflowing moves line numbers, and a traceback's entire content is a line number. A renderer
// showing reformatted code beside an unmapped traceback is worse than one that never reformats.

test("the map says where each original line went", () => {
    const src = [
        "a = 1",
        "out = f(aaaaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbbbb, cccccccccccccccccccccc, dddddddddddddddddddd)",
        "b = 2",
    ].join("\n");
    const r = pyFormat(src);
    const shown = r.text.split("\n");
    assert.equal(r.map[1], 1);
    assert.equal(shown[r.map[2] - 1], "out = f(", "line 2 starts where its statement starts");
    assert.equal(shown[r.map[3] - 1], "b = 2", "and the line after it followed the shift");
});

test("a statement that spanned several original lines maps them all to where it starts", () => {
    // Python reports the statement line for a multi-line statement, so this is the honest answer rather
    // than a convenience.
    const src = "out = f({'a': 1,\n         'b': 2})\nz = 3";
    const r = pyFormat(src);
    assert.equal(r.map[1], r.map[2], "both original lines belong to one statement");
    assert.equal(r.text.split("\n")[r.map[3] - 1], "z = 3");
});

test("the map is total: every original line has an answer", () => {
    const src = "a = 1\n\n\nb = {'x': 1,\n\n     'y': 2}\nc = 3\n";
    const r = pyFormat(src);
    for (let n = 1; n <= src.split("\n").length; n++) {
        assert.equal(typeof r.map[n], "number", `line ${n} has no mapping`);
        assert.ok(r.map[n] >= 1);
    }
});

// Declining is a feature. A formatter that is WRONG is worse than one that does nothing: the reader would be
// looking at code that is not what ran, with no way to tell.

test("code it cannot account for comes back untouched, with an identity map", () => {
    for (const bad of ["x = 'unterminated", "y = (1, 2", "z = 'no\nclose'"]) {
        const r = pyFormat(bad);
        assert.equal(r.text, bad, `should have declined: ${JSON.stringify(bad)}`);
        assert.equal(r.changed, false);
        assert.equal(r.map[1], 1);
    }
});

test("an unbalanced bracket inside an otherwise fine file does not mangle the file", () => {
    const r = pyFormat("a = 1\nb = f(1, 2\nc = 3");
    assert.equal(r.text, "a = 1\nb = f(1, 2\nc = 3");
});

// Which line the failure was ON, and whether saying so needs a caveat.

test("deepestUserLine: the deepest USER frame, not the call path and not the prelude", () => {
    const tb = [
        "Traceback (most recent call last):",
        '  File "<exec>", line 170, in <module>',          // the prelude's own call site
        '  File "<python_exec>", line 5, in _user',        // the call path
        '  File "<python_exec>", line 3, in total',        // where it broke
        '  File "/lib/python3.14/site-packages/pandas/core/frame.py", line 4378, in __getitem__',
        "KeyError: 'nope'",
    ].join("\n");
    assert.equal(deepestUserLine(tb), 3);
    assert.equal(deepestUserLine("no frames here"), null, "and nothing to point at is null, not a guess");
});

test("lineChanged: only the lines the formatter actually moved", () => {
    const src = "a = 1\nout = f(aaaaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbbbbbbbbbbbbb, cccccccccccccccccccccc, dddddddddddddddddddd)";
    const out = pyFormat(src);
    assert.equal(lineChanged(src, out, 1), false, "an untouched line needs no caveat");
    assert.equal(lineChanged(src, out, 2), true, "the reflowed one does");
    // Nothing moved at all ⇒ never a caveat, whatever line is asked about.
    const same = pyFormat("a = 1\nb = 2");
    assert.equal(lineChanged("a = 1\nb = 2", same, 2), false);
});
