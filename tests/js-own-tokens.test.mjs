// js-own-tokens.test.mjs — the JavaScript drawn for a script has the script's own tokens, or the script is drawn as written (src/sidebar/code/js-tokens.ts), and each line its engine ends is a drawn line (line-ends.ts).

import test from "node:test";
import assert from "node:assert/strict";
import { Parser } from "acorn";
import { beautifyJs } from "../src/sidebar/format.ts";
import { displaySource } from "../src/sidebar/code-block.tsx";
import { sameScript } from "../src/sidebar/code/js-tokens.ts";
import { lineEndBreaks, spanWithBreaks, withBreaks } from "../src/sidebar/code/line-ends.ts";
import { EXEC_PARSE } from "../src/pointers/pointer-macro.ts";

const shown = (code) => displaySource(code, "javascript", true);
/** A script's tokens by acorn alone, apart from the module under test. */
const tokens = (code) => [...Parser.tokenizer(code, EXEC_PARSE)].map((t) => [t.type.label, code.slice(t.start, t.end).replace(/\r\n/g, "\n")]);

// --- the guard: each thing a reflow must keep ---

test("a reflow that moves only white space is the same script", () => {
    assert.equal(sameScript("if(a){b();c()}// n", "if (a) {\n  b();\n  c()\n} // n"), true);
    assert.equal(sameScript("a()\n/* x\n      y */\nb()\n", "a()\n/* x\n y */\nb()"), true, "a block comment's lines may be indented anew, and the last line end may go");
    assert.equal(sameScript("a();\r\nb()", "a();\nb()"), true, "CRLF is one line end");
});

const DIFFERS = {
    "a string with one more blank": ["f('a b')", "f('a  b')"],
    "a string in other quotes": ["f('a')", 'f("a")'],
    "a template with one more blank": ["f(`a b`)", "f(`a  b`)"],
    "a regex literal changed": ["f(/a b/)", "f(/a  b/)"],
    "a number written another way": ["f(10)", "f(1e1)"],
    "a token dropped": ["f(a);", "f(a)"],
    "a token added": ["f(a)", "f(a);"],
    "two tokens joined": ["a+ +b", "a++b"],
    "two tokens swapped": ["a+b", "b+a"],
    "a comment moved past a token": ["a(/* x */); b()", "a(); /* x */ b()"],
    "a comment dropped": ["a() // x", "a()"],
    "a comment's words changed": ["a() // x y", "a() // x  y"],
    "a comment of the other kind": ["a() // x", "a() /* x*/"],
    "a statement end removed after return": ["return\nx", "return x"],
    "a statement end added after return": ["return x", "return\nx"],
    "an increment that changes its side": ["a\n++b", "a++\nb"],
    "a marked character dropped between tokens": ["a();\ufeffb()", "a(); b()"],
    "a marked character dropped from a comment": ["a() // x\u200by", "a() // xy"],
    "a marked character moved past a token": ["a();\ufeffb();c()", "a();b();\ufeffc()"],
    "a source that does not parse": ["f((", "f( ("],
    "a reflow that does not parse": ["f()", "f("],
};
for (const [name, [code, reflowed]] of Object.entries(DIFFERS)) test(`not the same script: ${name}`, () => {
    assert.equal(sameScript(code, reflowed), false);
});

test("a script is the same as itself, parsed or not", () => {
    for (const code of ["f((", "a()", ""]) assert.equal(sameScript(code, code), true);
});

// --- what is drawn ---

test("an ordinary script is reflowed", () => {
    assert.equal(shown("if(a){b();c()}"), "if (a) {\n  b();\n  c()\n}");
});

test("a pointer is one name", () => {
    assert.equal(sameScript("f(@tool:ab12)", "f( @tool:ab12 )"), true);
    assert.equal(sameScript("f(@tool:ab12)", "f(@tool: ab12)"), false);
    assert.equal(shown("const r=@tool:ab12.length;return r"), "const r=@tool:ab12.length;return r");
});

test("a script the parser does not read is drawn as written", () => {
    for (const code of ["if(a){b(", "const a=<p>x</p>;f(a)", "let a:number=1;f(a)"]) assert.equal(shown(code), code);
});

const ENDS = { CR: "\r", "U+2028": "\u2028", "U+2029": "\u2029" };
/** Where a line end changes what follows it: the code round the character, and whether a line ends there. */
const PLACES = {
    "after a // comment": (c) => [`a(); // note${c}b()`, true],
    "between two statements with no semicolon": (c) => [`a()${c}b()`, true],
    "after return": (c) => [`if(a)return${c}b()`, true],
    "in a block comment": (c) => [`a(); /* x${c}y */ b()`, true],
    "in a template": (c) => ["f(`x" + c + "y`);b()", true],
    "in a quoted string": (c) => [`f('x${c}y');b()`, c === "\r"],
    "in a string in double quotes": (c) => [`f("x${c}y");b()`, c === "\r"],
    "in a regex literal": (c) => [`f(/x${c}y/);b()`, true],
};
test("a line its engine ends is a drawn line, and nothing else of the script moves", () => {
    let seen = 0;
    for (const [end, c] of Object.entries(ENDS)) for (const [place, make] of Object.entries(PLACES)) {
        const [code, ends] = make(c), at = code.indexOf(c) + 1;
        assert.equal(shown(code), ends ? code.slice(0, at) + "\n" + code.slice(at) : code, `${end} ${place}`);
        seen++;
    }
    assert.equal(seen, 24);
});

test("CRLF is one line end", () => {
    assert.deepEqual(lineEndBreaks("a()\r\nb()", "javascript"), []);
    assert.deepEqual(lineEndBreaks("a()\r\r\nb()", "javascript"), [4]);
});

test("a line end in each language that has it", () => {
    const text = "a\rb\u2028c\u2029d";
    assert.deepEqual(lineEndBreaks(text, "javascript"), [2, 4, 6]);
    assert.deepEqual(lineEndBreaks(text, "typescript"), [2, 4, 6]);
    assert.deepEqual(lineEndBreaks(text, "python"), [2]);
    for (const lang of ["bash", "json", "text", undefined]) assert.deepEqual(lineEndBreaks(text, lang), [], String(lang));
});

test("a script still being written has its line ends, and a string's text stays whole", () => {
    assert.equal(displaySource("f('x\u2028y'); // n\u2028g(", "javascript"), "f('x\u2028y'); // n\u2028\ng(");
});

test("every one of the marked characters, between two tokens, is drawn", () => {
    let seen = 0;
    const codes = [...Array(32).keys(), 0x7f, 0x85, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2028, 0x2029, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff].filter((n) => n !== 9 && n !== 10);
    for (const n of codes) for (const code of [`a();${String.fromCharCode(n)}b()`, `a()// x${String.fromCharCode(n)}y\nb()`, `f('${String.fromCharCode(n)}');b()`]) {
        assert.ok(shown(code).includes(String.fromCharCode(n)), `U+${n.toString(16)} in ${JSON.stringify(code)}`);
        seen++;
    }
    assert.equal(seen, 49 * 3);
});

// --- generated scripts ---

test("generated scripts are drawn with their own tokens", () => {
    let s = 20270101;
    const rnd = (n) => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    const PARTS = ["a", "b()", "'x  y'", "\"q\"", "`t ${a} u`", "/r  s/g", "1.50", "return", "if(a)", "{", "}", "(", ")", ";", ",", "+", "++", "-", "/", "=>", "=", "?", ":", "[", "]", ".", "// c", "/* d\n   e */", "\n", " ", "\t", "\r\n", "\ufeff", "\u200b", "\u2028", "\r", "await ", "typeof "];
    const seen = new Set();
    let parsed = 0, moved = 0;
    for (let i = 0; i < 6000; i++) {
        const code = Array.from({ length: 2 + rnd(9) }, () => PARTS[rnd(PARTS.length)]).join("");
        if (seen.has(code)) continue;
        seen.add(code);
        const drawn = beautifyJs(code);
        let own;
        try { Parser.parse(code, EXEC_PARSE); own = tokens(code); } catch { assert.equal(drawn, code); continue; }
        parsed++;
        if (drawn !== code) { moved++; assert.deepEqual(tokens(drawn), own, JSON.stringify(code)); }
    }
    assert.ok(parsed > 100 && moved > 40, `${seen.size} distinct, ${parsed} parsed, ${moved} reflowed`);
});

// --- a mark's place ---

test("a span keeps its text when a line end before it, in it or at its edge is drawn", () => {
    const text = "a\u2028bcd\u2028e\u2028f", breaks = lineEndBreaks(text, "javascript"), out = withBreaks(text, breaks);
    for (const [start, end] of [[0, 1], [2, 5], [2, 6], [6, 7], [3, 9], [0, text.length]]) {
        const m = spanWithBreaks({ start, end }, breaks);
        assert.equal(out.slice(m.start, m.end).replace(/\n/g, ""), text.slice(start, end));
        assert.ok(!out.slice(m.start, m.end).startsWith("\n") && !out.slice(m.start, m.end).endsWith("\n"));
    }
});
