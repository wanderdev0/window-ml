// exec-names-scope.test.mjs — names that last across execs in the run's isolated world (src/sw/js-scope.ts), run through
// the real wrapper in a vm context that stands in for the world (docs/spec/ONE_EXECUTOR.md section 9, "How").

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { scriptNames } from "../src/sw/js-names.ts";
import { namesBody, endNamesCode, clearNamesCode } from "../src/sw/js-scope.ts";
import { buildCopy, checkCopy, takeCopy } from "../src/readonly-exec/name-copy.ts";
import { isolatedWrapper, returnLastExpression } from "../src/sw/sw-isolated-exec.ts";

const KEY = "0123456789abcdef".repeat(4);

/** A world of one run: each `run` is one exec in it, scoped when it uses or deletes a name an earlier one left. */
function world() {
    const ctx = vm.createContext({ setTimeout, console: { log() {}, info() {}, warn() {}, error() {}, debug() {} } });
    vm.runInContext("globalThis.window = globalThis", ctx);
    let k = 0, held = [];
    const start = (js, { max = 256, give = [], drop = [] } = {}) => {
        const names = scriptNames(js), n = `n${++k}`;
        const call = { names, key: KEY, max, give, drop, scoped: [...names.uses, ...names.deletes].some((x) => held.includes(x) || give.some((g) => g.name === x)) };
        const source = names.form === "expression" ? js.trim().replace(/;\s*$/, "") : returnLastExpression(js);
        return { n, out: vm.runInContext(isolatedWrapper(namesBody(source, call, n), { reads: [], names: call }, n, ""), ctx) };
    };
    const run = async (js, o) => {
        const out = JSON.parse(JSON.stringify(await start(js, o).out));
        if (out.names) held = out.names.held;
        return out;
    };
    const page = (code) => vm.runInContext(code, ctx);
    // The scope itself, as the worker's own code opens it.
    const scope = () => page(endNamesCode("x", KEY).replace(/\?\.end.*/, "?.scope"));
    return { run, start, page, scope, value: async (js) => { const o = await run(js); assert.equal(o.threw, undefined, js); return o.v; } };
}

// --- a name is one variable, shared by every script that has it ---

test("a later exec reads, writes and calls what an earlier one declared", async () => {
    const w = world();
    assert.deepEqual((await w.run("let rows = [1, 2]; const add = (x) => { rows = [...rows, x]; }; class A { n = 1 }; function f() { return rows.length }")).names.kept,
        ["rows", "add", "A", "f"]);
    assert.equal(await w.value("add(3); rows.length"), "3");
    assert.equal(await w.value("rows = []; f()"), "0", "an earlier function sees a later write");
    assert.equal(await w.value("new A().n"), "1");
});

test("a const stays a const, and declaring it again replaces it", async () => {
    const w = world();
    await w.run("const a = 1; const get = () => a");
    assert.match((await w.run("a = 2")).threw, /TypeError/);
    assert.equal(await w.value("const a = 5; a"), "5");
    assert.equal(await w.value("a + get()"), "6", "the earlier function keeps the variable it closed over");
});

test("a lone function declaration is kept", async () => {
    const w = world();
    await w.run("function f() { return 7 }");
    assert.equal(await w.value("f()"), "7");
});

test("delete drops a name, and the report says what is left", async () => {
    const w = world();
    await w.run("const a = 1, b = 2");
    assert.deepEqual((await w.run("delete a")).names.held, ["b"]);
    assert.equal(w.page("typeof a"), "undefined");
});

// --- what a script leaves when it does not end well ---

test("a script that throws keeps what it had set, and not a name it never reached", async () => {
    const w = world();
    const out = await w.run("const a = 1; let b = 2; null.x; const c = 3");
    assert.match(out.threw, /TypeError/);
    assert.deepEqual(out.names.kept, ["a", "b"]);
});

test("a terminated script's names are taken from outside, once", async () => {
    const w = world();
    const { n } = w.start("const a = 1; await new Promise(() => {}); const b = 2");
    await null;
    assert.deepEqual(JSON.parse(JSON.stringify(w.page(endNamesCode(n, KEY)))), { kept: ["a"], full: [], held: ["a"], copies: [["a", takeCopy(1, 99).copy]] });
    assert.equal(w.page(endNamesCode(n, KEY)), undefined);
});

test("of two scripts that leave one name, the one that ends later holds it", async () => {
    const w = world();
    const slow = w.start("const who = 'slow'; await new Promise((r) => setTimeout(r, 20)); 0");
    await w.run("const who = 'quick'");
    assert.equal(await w.value("who"), "quick");
    await slow.out;
    assert.equal(await w.value("who"), "slow");
});

// --- the source runs as it was written ---

test("use strict stays a directive in front of our own statements", async () => {
    const w = world();
    assert.match((await w.run("'use strict'; const a = 1; undeclared = 2")).threw, /ReferenceError/);
    assert.equal(await w.value("'use strict'; a"), "1");
});

test("a script without the directive is not made strict by the wrapper", async () => {
    const w = world();
    assert.equal(await w.value("const a = 1; undeclared = 2; (function () { return this === undefined })()"), "false");
    assert.equal(w.page("undeclared"), 2);
    assert.equal(await w.value("a; undeclared = 3; undeclared"), "3", "nor inside the run's scope");
});

test("a name spelled like a setter's parameter, a prototype or a wrapper word is a name like another", async () => {
    const w = world();
    await w.run("let __proto__ = 1, scope = 2, keep = 3, value = 4, constructor = 5");
    assert.equal(await w.value("__proto__ = 6; value = 7; [__proto__, scope, keep, value, constructor].join()"), "6,2,3,7,5");
});

test("the scope has no names of its own: toString and hasOwnProperty are not found in it", async () => {
    const w = world();
    await w.run("const a = 1");
    assert.equal("toString" in w.scope(), false);
});

test("a script with no part in the names gets the wrapper it always had", () => {
    const names = scriptNames("document.title");
    const plain = isolatedWrapper("(document.title)", { reads: [] }, "n1", "");
    assert.equal(isolatedWrapper("(document.title)", { reads: [], names: { names, key: KEY, scoped: false, max: 256 } }, "n1", ""), plain);
    assert.doesNotMatch(plain, /__mlNames/);
});

// --- the bounds ---

test("a name past the bound is not kept and is reported; one held already is replaced", async () => {
    const w = world();
    await w.run("const a = 1, b = 2", { max: 2 });
    const out = await w.run("const b = 3, c = 4", { max: 2 });
    assert.deepEqual({ ...out.names, copies: undefined }, { kept: ["b"], full: ["c"], held: ["a", "b"], copies: undefined });
    assert.equal(await w.value("b"), "3");
});

test("emptying the scope drops every name", async () => {
    const w = world();
    await w.run("const a = 1; function f() {}");
    w.page(clearNamesCode(KEY));
    assert.equal(Object.keys(w.scope()).length, 0);
});

// --- read-only execs' names, and the copies they read ---

const given = (name, v, isConst = false) => ({ name, copy: takeCopy(v, 1e6).copy, isConst });

test("a read-only name a script is given is a variable of the world from then on", async () => {
    const w = world();
    const rows = given("rows", [1, 2]);
    assert.equal((await w.run("rows.push(3); rows.length", { give: [rows] })).v, "3");
    assert.equal(await w.value("rows.length"), "3");
    assert.equal((await w.run("rows.length", { give: [rows] })).v, "3", "given again while the world has it: the same variable");
    assert.equal((await w.run("rows.length", { give: [rows], drop: ["rows"] })).v, "2", "a survey replaced it since");
    assert.match((await w.run("n = 2", { give: [given("n", 1, true)] })).threw, /TypeError: Assignment to constant variable/);
    assert.equal((await w.run("k = k + 1; k", { give: [given("k", 1)] })).v, "2");
});

test("a name a read-only exec dropped is gone from the world before the script runs", async () => {
    const w = world();
    await w.run("const a = 1, b = 2");
    const out = await w.run("typeof a + b", { drop: ["a"] });
    assert.deepEqual([out.v, out.names.held], ["undefined2", ["b"]]);
});

test("a script's end reports a copy of every name that has one, as it is then", async () => {
    const w = world();
    const read = (out) => Object.fromEntries(out.names.copies.map(([n, c]) => [n, buildCopy(checkCopy(c))]));
    assert.deepEqual(read(await w.run("const rows = [{ a: 1 }], f = () => 1, when = new Date(5), m = new Map([[1, rows]])")), { rows: [{ a: 1 }], when: new Date(5), m: new Map([[1, [{ a: 1 }]]]) });
    assert.deepEqual(read(await w.run("rows[0].a = 2; const z = 0")).rows, [{ a: 2 }], "changed in place by a script that did not declare it");
    assert.deepEqual((await w.run("const big = 'x'.repeat(300000)")).names.copies.map(([n]) => n), ["rows", "when", "m", "z"], "over the bound: live, no copy");
    const o = await w.run("let read = 0; const g = { get x() { read++; return 1 } }");
    assert.equal(o.names.copies.some(([n]) => n === "g"), false);
    assert.equal(await w.value("read"), "0", "no getter ran");
});
