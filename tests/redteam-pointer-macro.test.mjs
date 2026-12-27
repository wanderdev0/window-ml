// redteam-pointer-macro.test.mjs — the red-team pass for the pointer macro's regex-vs-division rule
// (src/pointers/pointer-macro.ts expandPointers): shapes where the macro and a real JS parser still disagree on
// whether a `@tool:` pointer is code. The engine is acorn and V8 over the source with the pointer standing as a name
// of the same length. Eighteen rows:
//   R1. `for (… of /…/)`: the right of `of` is an expression, so a regex literal there is not expanded;
//   R2. `for await (…) /…/`: the body after a `for await` head is a statement, so a regex literal there is not expanded;
//   R3. `extends /…/`: a class's heritage is an expression, so a regex literal there is not expanded;
//   R4. a class DECLARATION `}` ends a statement, so a regex literal right after it is not expanded;
//   R5. a labelled block and a block in a `case` clause end a statement, so a regex literal right after `}` is not expanded;
//   R6. an optional `catch` binding (`catch {}`) opens a block, so a regex literal right after it is not expanded;
//   R7. a division followed by a regex literal (`a / /re/`) is not an expansion inside the regex;
//   R8. a hashbang line (`#!…`) is a comment, so a regex literal on the next line is not expanded;
//   R9. a function EXPRESSION followed by a division (`function() {} / ptr / 2`, the anonymous `async function` form
//       included) is code: the pointer IS expanded;
//   R18. a line break before the `/` after an anonymous async function still divides: a pointer inside the string or
//        template literal that follows stays as written and the script's value is unchanged;
//   R10. an object literal directly inside a template's `${ }` followed by a division (`${ {a:1} / ptr / 2 }`) is code:
//        the pointer IS expanded;
//   R11. controls that already agree with acorn (function declaration, class expression, object then division,
//        parenthesized object in `${ }`, `for…of` block body, bound catch, `else` block, keyword keys and methods);
//   R12. a for-of binding named `async` or `of` is still a binding: the regex literal after `of` is not expanded;
//   R13. a private method named `if`, `while`, `for` or `with` is called as a value: a pointer divided out of it IS
//        expanded, and a regex literal after that division is not expanded;
//   R14. a line break after `break`, `continue`, `break <label>`, `continue <label>` or `debugger` ends the statement:
//        a regex literal on the next line is not expanded;
//   R15. a line break after `return` or `yield` ends the statement, so a `{` block, `function` declaration or `class`
//        declaration on the next line is a statement and a regex literal after it is not expanded;
//   R16. every JS line terminator (LF, CR, U+2028, U+2029) ends a jump, `return` or `yield`, ends a block comment's
//        line, and ends a `//` comment and a hashbang line: a regex literal after it is not expanded and code after
//        it IS expanded;
//   R17. `await` and `yield` are plain identifiers in a sloppy non-async, non-generator function: a pointer divided
//        out of one IS expanded, and a regex literal operand after that division is not expanded.
// guards: src/pointers/pointer-macro.ts expandPointers
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { expandPointers } from "../src/pointers/pointer-macro.ts";

const acorn = await import("acorn");

// --- harness ---

const ID = "a39f599";
const PTR = `@tool:${ID}`, NAME = "P".repeat(PTR.length);
const PARSE = { ecmaVersion: "latest", allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowHashBang: true };

/** V8 (the engine the extension runs on) accepts the substituted source; the exec wrappers allow return and await. */
function v8Parses(sub) {
    try { new vm.Script(sub); return true; } catch {
        try { new vm.Script(`(async function(){\n${sub}\n})`); return true; } catch { return false; }
    }
}

/** Where the engine reads the pointer as code: acorn over the source with the pointer standing as a name of the same length. */
function codePlaces(src) {
    const sub = src.replaceAll(PTR, NAME);
    assert.ok(v8Parses(sub), `${src}: V8 rejects the NAME-substituted source`);
    const at = [];
    const walk = (n) => {
        if (!n || typeof n !== "object") return;
        if (n.type === "Identifier" && n.name === NAME) at.push(n.start);
        for (const k in n) if (k !== "loc") walk(n[k]);
    };
    walk(acorn.parse(sub, PARSE));
    return [...new Set(at)].sort((a, b) => a - b);
}

/** The same places, as the macro's expansions report them in the original source. */
function expandedPlaces(src) {
    let shift = 0;
    return expandPointers(src).expansions.map((e) => { const at = e.start - shift; shift += e.end - e.start - e.from.length; return at; });
}

/** No pointer here is code, and the macro leaves the source untouched. */
function untouched(src) {
    assert.deepEqual(codePlaces(src), [], `${src}: the engine reads no pointer as code`);
    const out = expandPointers(src);
    assert.deepEqual(out.expansions, [], `${src}: expansions`);
    assert.equal(out.code, src, `${src}: source rewritten`);
}

/** Exactly the one pointer the engine reads as code is expanded, and the result parses. */
function expands(src) {
    assert.equal(codePlaces(src).length, 1, `${src}: one pointer is code`);
    assert.deepEqual(expandedPlaces(src), codePlaces(src), src);
    assert.doesNotThrow(() => acorn.parse(expandPointers(src).code, PARSE), src);
}

/** As `expands`, for a shape plain acorn cannot read (a division after an anonymous `async function () { }`): V8 is
 * the oracle — the pointer as written does not parse, the NAME-substituted source does, and the one pointer is the
 * one the macro expands. */
function expandsByV8(src) {
    assert.ok(v8Parses(src.replaceAll(PTR, NAME)), `${src}: V8 accepts the pointer as a name`);
    assert.ok(!v8Parses(src), `${src}: the pointer as written does not parse`);
    const out = expandPointers(src);
    assert.deepEqual(expandedPlaces(src), [src.indexOf(PTR)], `${src}: the pointer the engine reads as code`);
    assert.ok(v8Parses(out.code), `${src}: V8 accepts the expanded source`);
    assert.ok(out.code.includes(`ml.dereference("${PTR}")`), `${src}: expanded to the dereference`);
}

// --- R1: the right of `of` is an expression ---

test("R1: a regex literal on the right of `of` is not expanded", () => {
    for (const src of [
        `for (const x of /${PTR}/.exec(s)) {}`,
        `for (const x of /${PTR}/) {}`,
        `for (const [a] of /${PTR}/) {}`,
        `for (const { a } of /${PTR}/) {}`,
        `for (x of /${PTR}/) {}`,
        `for (const x of\n/${PTR}/) {}`,
        `async function f(){ for await (const x of /${PTR}/) {} }`,
    ]) untouched(src);
});

// --- R2: the body after a `for await` head is a statement ---

test("R2: a regex literal after a `for await` head is not expanded", () => {
    for (const src of [
        `async function f(){ for await (const x of y) /${PTR}/.test(s); }`,
        `async function f(){ for await (x of y) /${PTR}/.test(s); }`,
    ]) untouched(src);
});

// --- R3: a class's heritage is an expression ---

test("R3: a regex literal as a class's `extends` heritage is not expanded", () => {
    for (const src of [
        `class A extends /${PTR}/.constructor {}`,
        `x = class extends /${PTR}/.constructor {};`,
        `x = class A extends /${PTR}/.constructor {};`,
    ]) untouched(src);
});

// --- R4: a class declaration ends a statement ---

test("R4: a regex literal right after a class declaration's `}` is not expanded", () => {
    for (const src of [
        `class A {} /${PTR}/.test(s);`,
        `class A extends B {} /${PTR}/.test(s);`,
        `class A { m() {} } /${PTR}/.test(s);`,
        `class A { get a() {} } /${PTR}/.test(s);`,
        `class A { static m() {} } /${PTR}/.test(s);`,
        `class A { x = 1; } /${PTR}/.test(s);`,
        `class A { #x = 1; } /${PTR}/.test(s);`,
        `class A { f = () => {}; } /${PTR}/.test(s);`,
        `class A {}\n/${PTR}/.test(s);`,
    ]) untouched(src);
});

// --- R5: a labelled block or a case block ends a statement ---

test("R5: a regex literal right after a labelled block or a case block is not expanded", () => {
    for (const src of [
        `lbl: {} /${PTR}/.test(s);`,
        `lbl: { break lbl; } /${PTR}/.test(s);`,
        `a: b: {} /${PTR}/.test(s);`,
        `if (x) lbl: {} /${PTR}/.test(s);`,
        `function f(){ lbl: {} /${PTR}/.test(s); }`,
        `switch (x) { case 1: {} /${PTR}/.test(s); }`,
        `switch (x) { case 1: { break; } /${PTR}/.test(s); }`,
    ]) untouched(src);
});

// --- R6: an optional catch binding opens a block ---

test("R6: a regex literal after an optional `catch` binding block is not expanded", () => {
    for (const src of [
        `try {} catch {} /${PTR}/.test(s);`,
        `try {} catch {}\n/${PTR}/.test(s);`,
        `function f(){ try {} catch {} /${PTR}/.test(s); }`,
    ]) untouched(src);
});

// --- R7: a division can be followed by a regex operand ---

test("R7: a regex literal after a division is not expanded", () => {
    for (const src of [
        `x = y / /${PTR}/.source.length;`,
        `x = y / /${PTR}/.test(s);`,
        `x = a / b / /${PTR}/.source.length;`,
        `x = (a + b) / /${PTR}/.source.length;`,
        `x = a++ / /${PTR}/.source.length;`,
        `x = y / /${PTR}/gi.test(s);`,
    ]) untouched(src);
});

// --- R8: a hashbang line is a comment ---

test("R8: a hashbang line is a comment, so a regex literal on the next line is not expanded", () => {
    for (const src of [
        `#!/usr/bin/env node\n/${PTR}/.test(s);`,
        `#!/usr/bin/env -S node --enable-source-maps\n/${PTR}/.test(s);`,
    ]) untouched(src);
});

// --- R9: a function expression is a value ---

test("R9: a pointer divided out of a function expression is expanded", () => {
    for (const src of [
        `x = function() {} / ${PTR} / 2;`,
        `x = function f() {} / ${PTR} / 2;`,
        `x = function*() {} / ${PTR} / 2;`,
        `x = async function*() {} / ${PTR} / 2;`,
        `x = async function f() {} / ${PTR} / 2;`,
        `new function() {} / ${PTR} / 2;`,
        `x = (function() {} / ${PTR} / 2);`,
        `f(function() {} / ${PTR} / 2);`,
    ]) expands(src);
    // Plain acorn reads the `/` after an anonymous `async function () { }` as a regex start; V8 divides by the
    // function, so the pointer is code.
    for (const src of [
        `x = async function() {} / ${PTR} / 2;`,
        `x = async function () {} / ${PTR} / 2;`,
        `x = async function*() {} / ${PTR} / 2;`,
        `x = async function* () {} / ${PTR} / 2;`,
        `x = async function (a, b) { return a } / ${PTR} / 2;`,
        `x = (async function() {} / ${PTR} / 2);`,
        `f(async function() {} / ${PTR} / 2);`,
        `x = async function () { return 1 }\n/ ${PTR} / 2;`,
    ]) expandsByV8(src);
});

// --- R18: a line break before the `/` after an anonymous async function still divides ---

test("R18: a line break before `/` leaves a pointer inside the string as written and the script's value unchanged", () => {
    for (const src of [
        `x = async function () { }\n/ ' / ${PTR} / '`,
        `x = async function () { }\n/ " / ${PTR} / "`,
        `x = async function () { }\n/ \` / ${PTR} / \``,
        `x = async function* () { }\n/ ' / ${PTR} / '`,
        `x = async function (a, b) { return a }\r\n/ ' / ${PTR} / '`,
        `x = async function () { }\r/ ' / ${PTR} / '`,
        `x = async function () { }\u2028/ ' / ${PTR} / '`,
        `x = async function () { }\u2029/ ' / ${PTR} / '`,
        `x = async function () { }\n/* c */\n/ ' / ${PTR} / '`,
        `x = async function () { }\n// c\n/ ' / ${PTR} / '`,
        `x = async function () { return 1 }\n/ ' / ${PTR} / '`,
        `x = async function f () { }\n/ ' / ${PTR} / '`,
        `x = async function () {} / ' / ${PTR} / '`,
        `a = 1\nx = async function () { }\n/ ' / ${PTR} / '`,
    ]) {
        assert.ok(v8Parses(src.replaceAll(PTR, NAME)), `${src}: V8 divides by the string`);
        const out = expandPointers(src);
        assert.deepEqual(out.expansions, [], `${src}: expansions`);
        assert.equal(out.code, src, `${src}: the pointer inside the string stays as written`);
        assert.ok(out.code.includes(PTR), `${src}: the string keeps its pointer`);
        const before = vm.runInNewContext(src, {}), after = vm.runInNewContext(out.code, {});
        assert.ok(Object.is(before, after), `${src}: the script's value changed (${before} -> ${after})`);
    }
});

// --- R10: an object literal inside `${ }` is a value ---

test("R10: a pointer divided out of an object literal inside `${ }` is expanded", () => {
    for (const src of [
        "`${ {a:1} / " + PTR + " / 2 }`",
        "`${ {} / " + PTR + " / 2 }`",
        "`${ { get a() { return 1; } } / " + PTR + " / 2 }`",
        "`${ {a: { b: 1 }} / " + PTR + " / 2 }`",
        "`${ {a:1} / " + PTR + " }`",
        "`${ {\n  a: 1\n} / " + PTR + " / 2 }`",
    ]) expands(src);
});

// --- R12: a binding named `async` or `of` is still a binding ---

test("R12: a regex literal after `of` is not expanded when the binding is named `async` or `of`", () => {
    for (const src of [
        `for (const async of /${PTR}/) {}`,
        `for (let async of /${PTR}/) {}`,
        `for (const of of /${PTR}/) {}`,
        `for (let of of /${PTR}/) {}`,
        `for (const async of /${PTR}/.exec(s)) {}`,
        `for (const of of /${PTR}/.exec(s)) {}`,
        `async function f(){ for (const async of /${PTR}/) {} }`,
        `for (const x of y) for (const async of /${PTR}/) {}`,
        `async function f(){ for await (const async of /${PTR}/) {} }`,
    ]) untouched(src);
});

// --- R13: a private method named a head word is called as a value ---

test("R13: a private method named `if`, `while`, `for` or `with` is a value", () => {
    for (const head of ["if", "while", "for", "with"]) {
        for (const src of [
            `class A { #${head}() { return 1; } m() { return this.#${head}() / ${PTR} / 2; } }`,
            `class A { #${head}() { return 1; } m() { return 1 + this.#${head}() / ${PTR} / 2; } }`,
            `class A { #${head}() { return 1; } m() { return new this.#${head}() / ${PTR} / 2; } }`,
            `class A { #${head}() { return 1; } m() { f(this.#${head}() / ${PTR} / 2); } }`,
            `x = class { #${head}() { return 1; } m() { return this.#${head}() / ${PTR} / 2; } };`,
            `class A { #${head}() { return 1; } m() { return this.#${head}() / /${PTR}/.source.length; } }`,
            `class A { #${head}() { return 1; } m() { return this.#${head}() / /${PTR}/.test(s); } }`,
        ]) {
            if (src.includes(`/ /${PTR}/`)) untouched(src);
            else expands(src);
        }
    }
    const inTemplate = "`${ (() => { class A { #if() { return 1; } m() { return this.#if() / " + PTR + " / 2; } } })() }`";
    expands(inTemplate);
});

// --- R14: a line break ends break, continue and debugger ---

test("R14: a line break after `break`, `continue` or `debugger` ends the statement", () => {
    for (const src of [
        `while (x) { break\n/${PTR}/.test(s); }`,
        `while (x) { continue\n/${PTR}/.test(s); }`,
        `lbl: while (x) { break lbl\n/${PTR}/.test(s); }`,
        `lbl: while (x) { continue lbl\n/${PTR}/.test(s); }`,
        `debugger\n/${PTR}/.test(s);`,
        `for (;;) { continue\n/${PTR}/.test(s); }`,
        `switch (x) { case 1: break\n/${PTR}/.test(s); }`,
        `{ debugger\n/${PTR}/.test(s); }`,
        `do { continue\n/${PTR}/.test(s); } while (x);`,
        `a: { b: { break a\n/${PTR}/.test(s); } }`,
        `while (x) { break // c\n/${PTR}/.test(s); }`,
    ]) untouched(src);
});

// --- R15: a line break ends return and yield ---

test("R15: a line break after `return` or `yield` ends the statement before a block, function or class", () => {
    for (const src of [
        `function f(){ return\n{} /${PTR}/.test(s); }`,
        `function f(){ return\n{}\n/${PTR}/.test(s); }`,
        `function g(){ return\nfunction f(){}\n/${PTR}/.test(s); }`,
        `function g(){ return\nfunction* f(){}\n/${PTR}/.test(s); }`,
        `function g(){ return\nasync function f(){}\n/${PTR}/.test(s); }`,
        `function g(){ return\nclass A {}\n/${PTR}/.test(s); }`,
        `function g(){ if (x) return\n{}\n/${PTR}/.test(s); }`,
        `function* g(){ yield\n{}\n/${PTR}/.test(s); }`,
        `function* g(){ yield\nfunction f(){}\n/${PTR}/.test(s); }`,
        `function* g(){ yield\nclass A {}\n/${PTR}/.test(s); }`,
        `function g(){ return // c\n{}\n/${PTR}/.test(s); }`,
        `function* g(){ yield // c\n{}\n/${PTR}/.test(s); }`,
    ]) untouched(src);
});

// --- R16: line terminators other than LF ---

test("R16: CR, U+2028 and U+2029 end a jump, return, yield or comment as LF does", () => {
    for (const src of [
        `while (x) { break\r/${PTR}/.test(s); }`,
        `for (;;) { continue\r/${PTR}/.test(s); }`,
        `debugger\r/${PTR}/.test(s);`,
        `lbl: while (x) { break lbl\r/${PTR}/.test(s); }`,
        `lbl: for (;;) { continue lbl\u2029/${PTR}/.test(s); }`,
        `while (x) { break\u2028/${PTR}/.source.length; }`,
        `for (;;) { continue\u2029/${PTR}/.test(s); }`,
        `debugger\u2028/${PTR}/.test(s);`,
        `while (x) { break\u2029/${PTR}/.test(s); }`,
        `function f(){ return\r{}\n/${PTR}/.test(s); }`,
        `function f(){ return\u2028{}\n/${PTR}/.test(s); }`,
        `function f(){ return\u2029{}\n/${PTR}/.test(s); }`,
        `function* g(){ yield\r{}\n/${PTR}/.test(s); }`,
        `function* g(){ yield\u2028{}\n/${PTR}/.test(s); }`,
        `function* g(){ yield\u2029{}\n/${PTR}/.test(s); }`,
        `function f(){ return /* \r */ {}\n/${PTR}/.test(s); }`,
        `while (x) { break /* \r */ /${PTR}/.test(s); }`,
        `while (x) { break /* \u2028 */ /${PTR}/.test(s); }`,
        `for (;;) { continue /* \u2029 */ /${PTR}/.test(s); }`,
        `for (;;) { continue /* \r */ /${PTR}/.test(s); }`,
        `debugger /* \r */ /${PTR}/.test(s);`,
        `function* g(){ yield /* \u2028 */ {}\n/${PTR}/.test(s); }`,
    ]) untouched(src);
    for (const src of [
        `x = 1; // c\rx = a / ${PTR} / 2;`,
        `x = 1; // c\u2028x = a / ${PTR} / 2;`,
        `x = 1; // c\u2029x = a / ${PTR} / 2;`,
        `#!x\rx = a / ${PTR} / 2;`,
        `#!x\u2028x = a / ${PTR} / 2;`,
        `#!x\u2029x = a / ${PTR} / 2;`,
    ]) expands(src);
    // CRLF carries an LF, a comment line terminator before code, and a comment before a regex already agree.
    for (const src of [
        `while (x) { break\r\n/${PTR}/.test(s); }`,
        `function f(){ return\r\n{}\n/${PTR}/.test(s); }`,
        `while (x) { break // c\r/${PTR}/.test(s); }`,
    ]) untouched(src);
    for (const src of [
        `x = 1; // c\r\nx = a / ${PTR} / 2;`,
        `while (x) { break /* \u2028 */ x = a / ${PTR} / 2; }`,
    ]) expands(src);
});

// --- R17: await and yield as identifiers in sloppy functions ---

test("R17: `await` and `yield` as plain identifiers in a sloppy function are values", () => {
    for (const src of [
        `function f(){ var yield = 1; return yield / ${PTR} / 2; }`,
        `function f(){ var await = 1; return await / ${PTR} / 2; }`,
        `function f(){ var yield = 1; x = yield / ${PTR} / 2; }`,
        `function f(){ x = await / ${PTR} / 2; }`,
        `function f(){ x = yield / ${PTR} / 2; }`,
        `function f(){ var yield = 1; g(yield / ${PTR} / 2); }`,
        `function f(){ var yield = 1; x = yield\n/ ${PTR} / 2; }`,
        `function f(){ var await = 1; x = await\n/ ${PTR} / 2; }`,
        `function f(){ var await = 1; return await\n/ ${PTR} / 2; }`,
        `function f(a = yield / ${PTR} / 2){ }`,
        `function f(){ var await = 1; g(() => await / ${PTR} / 2); }`,
        `function f(){ var yield = 1; g(() => yield / ${PTR} / 2); }`,
        `x = { m(){ var yield = 1; return yield / ${PTR} / 2; } };`,
        `function* g(){ function f(){ var await = 1; return await / ${PTR} / 2; } }`,
        `async function g(){ function f(){ var yield = 1; return yield / ${PTR} / 2; } }`,
        `function f(){ var yield = 1; for (const x of yield / ${PTR} / 2) {} }`,
        `function f(){ var yield = 1; return a ? yield / ${PTR} : b / 2; }`,
        `function f(){ var await = 1; return a ? await / ${PTR} : b / 2; }`,
        `function f(){ var yield = 1; return yield / ${PTR} / /x/.source.length; }`,
        `function f(){ var await = 1; await / ${PTR} / 2; }`,
        `function f(){ var yield = 1; yield\n/ ${PTR} / 2; }`,
    ]) expands(src);
    for (const src of [
        `function f(){ var yield = 1; return yield / /${PTR}/.source.length; }`,
        `function f(){ var await = 1; return await / /${PTR}/.source.length; }`,
    ]) untouched(src);
    // A real keyword in an async function or generator, and `let`, `async` and a property name, already agree.
    for (const src of [
        `async function f(){ return await /${PTR}/.source; }`,
        `function* g(){ yield /${PTR}/.source; }`,
        `function* g(){ yield* /${PTR}/.source; }`,
        `function* g(){ yield\n/${PTR}/.test(s); }`,
        `async function f(){ await\n/${PTR}/.test(s); }`,
        `function f(){ for (const await of /${PTR}/.source) {} }`,
        `function f(){ for (const yield of /${PTR}/.source) {} }`,
        `x = async () => await /${PTR}/.source;`,
    ]) untouched(src);
    for (const src of [
        `var let = 1; x = let / ${PTR} / 2;`,
        `var async = 1; x = async / ${PTR} / 2;`,
        `function f(){ var o = { yield: 1 }; return o.yield / ${PTR} / 2; }`,
    ]) expands(src);
});

// --- R11: controls that already agree ---

test("R11: shapes that already agree with acorn keep agreeing", () => {
    for (const src of [
        `function f() {} /${PTR}/.test(s);`,
        `for (const x of y) {} /${PTR}/.test(s);`,
        `async function f(){ for await (const x of y) { } /${PTR}/.test(s); }`,
        `try {} catch (e) {} /${PTR}/.test(s);`,
        `try {} catch ([e]) {} /${PTR}/.test(s);`,
        `try {} catch {} finally {} /${PTR}/.test(s);`,
        `if (x) {} else {} /${PTR}/.test(s);`,
        `switch (x) { case 1: /${PTR}/.test(s); }`,
        `lbl: /${PTR}/.test(s);`,
        `class A extends mixin(B) {} /${PTR}/.test(s);`,
        `class A {}; /${PTR}/.test(s);`,
        `#!/usr/bin/env node\n[ /${PTR}/.source ];`,
        `if (x) /${PTR}/.test(s);`,
        `return /${PTR}/.test(s);`,
        `for (of of /${PTR}/) {}`,
        `for (const { async } of /${PTR}/) {}`,
        `for (let [of] of /${PTR}/) {}`,
        `for (const [async = 1] of /${PTR}/) {}`,
        `class A { get if() { return 1; } } /${PTR}/.test(s);`,
        `class A { static if() {} } /${PTR}/.test(s);`,
        `function f(){ return\n/${PTR}/.test(s); }`,
        `function* g(){ yield\n/${PTR}/.test(s); }`,
    ]) untouched(src);
    for (const src of [
        `x = class {} / ${PTR} / 2;`,
        `x = class A {} / ${PTR} / 2;`,
        `x = class extends B {} / ${PTR} / 2;`,
        `x = (async () => {}) / ${PTR} / 2;`,
        `x = {a:1} / ${PTR} / 2;`,
        "`${ ({a:1}) / " + PTR + " / 2 }`",
        "`${ a / " + PTR + " }`",
        `x = a++ / ${PTR} / 2;`,
        `x = { get if() { return 1; } } / ${PTR} / 2;`,
        `class A { #x = 1; m() { return this.#x / ${PTR} / 2; } }`,
        `class A { #async() { return 1; } m() { return this.#async() / ${PTR} / 2; } }`,
        `while (x) { break\nx = a / ${PTR} / 2; }`,
        `debugger\nx = a / ${PTR} / 2;`,
    ]) expands(src);
});
