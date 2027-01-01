// exec-names.test.mjs — which names an exec declares, uses and deletes (src/sw/js-names.ts), the parse behind names that
// last across cells (docs/spec/ONE_EXECUTOR.md section 9). A name read wrongly here is kept, refused or shown wrongly.

import test from "node:test";
import assert from "node:assert/strict";
import { scriptNames, mayKeep } from "../src/sw/js-names.ts";

const declared = (code) => scriptNames(code).declared.map((d) => `${d.kind} ${d.name}`);
const uses = (code) => scriptNames(code).uses;

// --- what a script leaves for later ones ---

test("every top-level declaration is kept, patterns included", () => {
    assert.deepEqual(declared("const a = 1; let b; var c; function d() {} class E {}"),
        ["const a", "let b", "var c", "function d", "class E"]);
    assert.deepEqual(declared("const { x, y: [z, ...rest], w = 2, ...others } = o"),
        ["const x", "const z", "const rest", "const w", "const others"]);
    assert.deepEqual(declared("async function f() {} function* g() {}"), ["function f", "function g"]);
});

test("a var in a top-level block is kept; a block's const, let, class and function are not", () => {
    assert.deepEqual(declared("if (x) { var a = 1; const b = 2; let c; class D {} function e() {} }"), ["var a"]);
    assert.deepEqual(declared("for (var i = 0; i < 3; i++) {} for (let j of k) {}"), ["var i"]);
    assert.deepEqual(declared("try { var t = 1 } catch (err) { var u = 2 }"), ["var t", "var u"]);
});

test("a name inside a function or a class is not the script's", () => {
    assert.deepEqual(declared("function f() { var a; const b = 1 } const g = () => { var c }"), ["function f", "const g"]);
    assert.deepEqual(declared("class A { static { var s = 1 } m() { var t } }"), ["class A"]);
});

test("an assignment with no declaration keeps nothing and is a use", () => {
    const n = scriptNames("rows = 5");
    assert.deepEqual(n.declared, []);
    assert.deepEqual(n.uses, ["rows"]);
});

test("the wrapper's names, the page's roots and the language's built-ins stay local", () => {
    assert.deepEqual(declared("const ml = 1, state = 2, document = 3, Array = 4, Promise = 5, rows = 6"), ["const rows"]);
    for (const name of ["ml", "state", "console", "window", "document", "globalThis", "self", "location", "navigator", "Object", "undefined"])
        assert.equal(mayKeep(name), false, name);
    for (const name of ["name", "top", "fetch", "constructor", "__proto__"]) assert.equal(mayKeep(name), true, name);
});

test("a var and a function of one name are one name; a using resource is not kept", () => {
    assert.deepEqual(declared("var f; function f() {}"), ["function f"]);
    assert.deepEqual(declared("var a = 1; var a = 2"), ["var a"]);
    assert.deepEqual(declared("using r = open(); const s = rows"), ["const s"]);
    assert.deepEqual(uses("using r = open(); const s = rows; r"), ["open", "rows"]);
});

// --- what counts as using a name ---

test("a name in a string, a comment, a property or a label is not a use", () => {
    assert.deepEqual(uses("'rows'; /* rows */ x.rows; ({ rows: 1 }); y?.rows"), ["x", "y"]);
    assert.deepEqual(uses("rows: for (;;) { break rows }"), []);
    assert.deepEqual(uses("x[rows]; ({ [cols]: 1 }); ({ cells })"), ["x", "rows", "cols", "cells"]);
    assert.deepEqual(uses("class A { rows = 1; [key] = 2; get cols() { return 1 } }"), ["key"]);
});

test("a name the script declares in reach is not a use, wherever the declaration stands", () => {
    assert.deepEqual(uses("rows.push(1); const rows = []"), []);
    assert.deepEqual(uses("f(); function f() { return later } var later"), []);
    assert.deepEqual(uses("rows.map((rows) => rows)"), ["rows"]);
    assert.deepEqual(uses("const f = (rows, { a, b: [c] }) => rows + a + c"), []);
    assert.deepEqual(uses("try {} catch ({ message }) { message }"), []);
    assert.deepEqual(uses("const f = function self2() { return self2 }"), []);
    assert.deepEqual(uses("switch (a) { case 1: let b; b; }"), ["a"]);
});

test("a name declared only in an inner scope is a use outside it", () => {
    assert.deepEqual(uses("{ const rows = 1 } rows"), ["rows"]);
    assert.deepEqual(uses("for (const r of rows) {} r"), ["rows", "r"]);
    assert.deepEqual(uses("(() => { var rows })(); rows"), ["rows"]);
    // A function declared in a block is also seen outside it, in a script that is not strict.
    assert.deepEqual(uses("if (1) { function f() {} } f"), []);
});

test("a parameter's default sees the outer name, not a var of the body", () => {
    assert.deepEqual(uses("function f(a = rows) { var rows = 1 }"), ["rows"]);
});

test("a write, an update, a destructuring target and a template are uses", () => {
    assert.deepEqual(uses("n++; [a, b.c] = [1, 2]; ({ d, e: f = g } = h); `${i}`; j`x`"),
        ["n", "a", "b", "d", "f", "g", "h", "i", "j"]);
});

test("the names a script assigns are told apart from those it reads", () => {
    const writes = (code) => scriptNames(code).writes;
    assert.deepEqual(writes("a = b; c += d; e++; [f, g.h] = i; ({ j, k: l = m } = n); for (o of p) {}"), ["a", "c", "e", "f", "j", "l", "o"]);
    assert.deepEqual(writes("rows.push(1); rows.x = 2; const own = 1; (() => { let z; z = 1 })()"), []);
});

test("typeof alone is told apart from a use", () => {
    assert.deepEqual(scriptNames("typeof rows").typeofOnly, ["rows"]);
    assert.deepEqual(scriptNames("typeof rows === 'undefined' ? 0 : rows.length").typeofOnly, []);
    assert.deepEqual(scriptNames("typeof rows.length").typeofOnly, []);
});

test("a name whose typeof is asked is listed whether or not it is also used", () => {
    assert.deepEqual(scriptNames("typeof URL === 'undefined' ? 0 : new URL(a)").typeofAsked, ["URL"]);
    assert.deepEqual(scriptNames("new URL(a); typeof b.URL").typeofAsked, []);
});

// --- delete ---

test("delete of a bare name is a delete, not a use; of a property it is a use", () => {
    const n = scriptNames("delete rows; delete obj.key");
    assert.deepEqual(n.deletes, ["rows"]);
    assert.deepEqual(n.uses, ["obj"]);
});

test("delete of a name the script declares is reported; of an inner local it is not", () => {
    assert.deepEqual(scriptNames("const rows = 1; delete rows").deletes, ["rows"]);
    assert.deepEqual(scriptNames("(() => { delete rows })()").deletes, ["rows"]);
    assert.deepEqual(scriptNames("((rows) => { delete rows })(1)").deletes, []);
});

// --- the form it runs in ---

test("a script that declares nothing runs as an expression when it is one", () => {
    assert.equal(scriptNames("rows.length;").form, "expression");
    assert.equal(scriptNames("rows.length // how many").form, "expression");
    assert.deepEqual(scriptNames("{ a: rows, b: el }"), { form: "expression", strict: false, declared: [], uses: ["rows", "el"], writes: [], typeofOnly: [], typeofAsked: [], deletes: [], dynamic: false });
    assert.equal(scriptNames("a; b").form, "body");
    assert.equal(scriptNames("return rows").form, "body");
});

test("a lone function or class is a declaration, so it runs as a body and is kept", () => {
    for (const code of ["function f() {}", "class A {}", "async function g() {}"]) {
        assert.equal(scriptNames(code).form, "body", code);
        assert.equal(scriptNames(code).declared.length, 1, code);
    }
});

test("use strict is reported only as a directive", () => {
    assert.equal(scriptNames("'use strict'; const a = 1").strict, true);
    assert.equal(scriptNames("'other'; \"use strict\"; a").strict, true);
    assert.equal(scriptNames("a; 'use strict'; b").strict, false);
    assert.equal(scriptNames("('use strict'); b").strict, false);
});

test("eval and Function mark a script whose names the parse cannot see", () => {
    assert.equal(scriptNames("eval('rows')").dynamic, true);
    assert.equal(scriptNames("new Function('return rows')()").dynamic, true);
    assert.equal(scriptNames("x.eval('rows')").dynamic, false);
    assert.equal(scriptNames("((eval) => eval(1))(f)").dynamic, false);
});

test("a script that does not parse has no names", () => {
    assert.equal(scriptNames("const = 1"), null);
    assert.equal(scriptNames("}); (async () => { rows"), null, "a script that closes the function it is parsed in");
    assert.equal(scriptNames("'use strict'; delete rows"), null);
});
