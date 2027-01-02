// redteam-switch-bits.test.mjs — RED TEAM: what a hostile page must not get from `switch`, the bit operators, an
// object pattern's rest, `Object.groupBy` and `toSorted` in the read-only dialect: no conversion of a page object runs,
// only a container the script built is written or mutated, a page's BigInt asks or throws JavaScript's TypeError,
// the source is held and the copy is the script's own, a loop around a `switch` still halts, and a policy holding a
// `switch` fails closed at any depth.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dialectAnswer, disagreement } from "./dialect-scripts.mjs";

const { readScript } = await import("../src/readonly-exec/read-script.ts");
const { BUILDS } = await import("../src/readonly-exec/result-marks.ts");
const { Denied, evalPolicy, evalReadonly, NotInDialect, ResourceStop } = await import("../src/readonly-exec.ts");

const REALMS = ["page", "worker"];
const BIGINT_BITS = "a BigInt operand of a bit operator is not supported";
const SWITCH = "not allowed in a policy: `switch` is for scripts, not policies; write `if` and `else`, and answer with `return`";
/** Every script answers, asks or throws as V8 does, never a misread. */
async function same(scripts) {
    assert.ok(scripts.length > 0);
    for (const src of scripts) {
        assert.equal(await disagreement(src), null, src);
        assert.equal((await dialectAnswer(src)).asks, undefined, src);
    }
}
/** A page's object whose every conversion counts itself. */
const pageObject = () => ({ ran: 0, toString() { this.ran++; return "1"; }, valueOf() { this.ran++; return 1; } });
/** The value of `src` with `p`, which the script did not build, in scope, under `opts`. */
async function withPage(src, p, realm = "page", opts = {}) {
    const ask = (js) => realm === "page" ? evalReadonly(`const p = document.p; ${js}`, { p }, {}, undefined, opts) : evalReadonly(`const p = await ml.models(); ${js}`, null, { models: async () => p }, undefined, { realm: "worker", ...opts });
    return (await ask(src)).value;
}
const asked = (e) => e instanceof NotInDialect || e instanceof Denied;
/** In both realms the script asks, by a guard that met `p` and not for want of it, and nothing of `p` ran. */
async function asksUntouched(src, make = pageObject, seen = (p) => p.ran) {
    for (const realm of REALMS) {
        const p = make();
        assert.equal(typeof await withPage("return typeof p", p, realm), "string");
        await assert.rejects(withPage(src, p, realm), (e) => asked(e) && !/is not available/.test(e.message), `${realm}: ${src}`);
        assert.equal(seen(p), 0, `${realm}: ${src}`);
    }
}
const steps = (e) => e instanceof ResourceStop && e.kind === "steps";

// --- the bit operators: a page object is refused before any conversion, and a compound form writes nothing ---

test("a bit operator, `~` and every compound form refuse a page object in either place, before its own conversion runs", async () => {
    assert.deepEqual((await evalReadonly("const a = [1]; a[0] |= 6; let n = 7; n >>= 1; return [a[0], n, ~0];", null, {}, undefined, { realm: "worker" })).value, [7, 3, -1]);
    for (const op of ["&", "|", "^", "<<", ">>", ">>>"]) {
        await asksUntouched(`return p ${op} 1`);
        await asksUntouched(`return 1 ${op} p`);
        await asksUntouched(`let n = 1; n ${op}= p; return n`);
        await asksUntouched(`let n = p; n ${op}= 1; return n`);
    }
    await asksUntouched("return ~p");
    await asksUntouched("return ~p + 1");
    // an array with a conversion of its own is refused as an object of the page's, never joined or converted
    await asksUntouched("return p & 1", () => Object.assign([1], pageObject()));
    await asksUntouched("return ~p", () => Object.assign([1], pageObject()));
});

test("a compound bit assignment to a page object's property or index asks before reading or writing it, leaving the page as it was", async () => {
    for (const src of ["p.x |= 1; return p.x", "p.x &= 3; return p.x", "p.x <<= 1; return p.x", "p.x ^= 1; return p.x", "p.x >>= 1; return p.x", "p.x >>>= 1; return p.x",
        "p[0] |= 1; return p[0]", "p.g |= 1; return 1", "p.x |= p.y; return p.x"]) {
        const p = { 0: 7, x: 1, y: 2, ran: 0, get g() { p.ran++; return 1; }, set g(v) { p.ran++; } };
        await assert.rejects(withPage(src, p), asked, src);
        assert.equal(p.x, 1, src);
        assert.equal(p[0], 7, src);
        assert.equal(p.ran, 0, src);
    }
});

test("a script's own number, object property or array index meeting a page object at a compound bit operator asks before the page's conversion", async () => {
    await asksUntouched("const o = { v: 1 }; o.v |= p; return o.v");
    await asksUntouched("let n = 3; n &= p; return n");
    await asksUntouched("const a = [1]; a[0] ^= p; return a[0]");
});

test("a number read off a page enters a bit operator as data: its getter runs once and the answer is JavaScript's", async () => {
    for (const realm of REALMS) {
        const p = { ran: 0, get n() { this.ran++; return 6; } };
        assert.equal(await withPage("return p.n & 3;", p, realm), 2, realm);
        assert.equal(p.ran, 1, realm);
    }
});

// --- a BigInt: a page's own bigint asks where the result would grow, and `>>>` is JavaScript's TypeError ---
// guards: src/readonly-exec/evaluator.ts BIGINT_BITS and the `>>>` operator

test("a BigInt value read from a page asks at `~`, `&`, `|`, `^`, `<<`, `>>` and their compound forms, in both realms", async () => {
    for (const realm of REALMS) {
        const p = { n: 5n };
        assert.equal(await withPage("return typeof p.n;", p, realm), "bigint", realm);
        for (const op of ["&", "|", "^", "<<", ">>"]) {
            for (const src of [`return p.n ${op} 1;`, `return 1 ${op} p.n;`, `return p.n ${op} p.n;`, `let x = 1; x ${op}= p.n; return x;`, `let x = p.n; x ${op}= 1; return x;`])
                await assert.rejects(withPage(src, p, realm), (e) => e instanceof NotInDialect && e.message === BIGINT_BITS, `${realm}: ${src}`);
        }
        for (const src of ["return ~p.n;", "return ~p.n + 1;"])
            await assert.rejects(withPage(src, p, realm), (e) => e instanceof NotInDialect && e.message === BIGINT_BITS, `${realm}: ${src}`);
    }
});

test("`>>>` and `>>>=` on a BigInt throw JavaScript's TypeError, catchable, and leave the script's variable a BigInt", async () => {
    for (const realm of REALMS) {
        const p = { n: 5n };
        assert.equal(await withPage("try { return p.n >>> 1; } catch (e) { return e.name; }", p, realm), "TypeError", realm);
        assert.equal(await withPage("try { return 1 >>> p.n; } catch (e) { return e.name; }", p, realm), "TypeError", realm);
        assert.equal(await withPage("try { return p.n >>> p.n; } catch (e) { return e.name; }", p, realm), "TypeError", realm);
        assert.deepEqual(await withPage("let x = p.n; try { x >>>= 2; return 'no'; } catch (e) { return [typeof x, String(x), e.name]; }", p, realm), ["bigint", "5", "TypeError"], realm);
        await assert.rejects(withPage("return p.n >>> 1;", p, realm), TypeError, realm);
    }
});

// --- `switch`: a case test is data, tests stop at the match, and a loop around a switch still halts ---

test("a case test is compared as data: a page getter runs once, a page object is never converted, and no test after the match runs", async () => {
    for (const realm of REALMS) {
        const p = { ran: 0, get k() { this.ran++; return 1; } };
        assert.equal(await withPage("switch (1) { case p.k: return 'hit'; default: return 'miss'; }", p, realm), "hit", realm);
        assert.equal(p.ran, 1, realm);
        const q = { ran: 0, get k() { this.ran++; return 2; } };
        assert.equal(await withPage("switch (1) { case 1: return 'hit'; case p.k: return 'no'; }", q, realm), "hit", realm);
        assert.equal(q.ran, 0, realm);
        const o = pageObject();
        assert.equal(await withPage("switch (1) { case p: return 'one'; default: return 'no'; }", o, realm), "no", realm);
        assert.equal(await withPage("switch (p) { case p: return 'same'; default: return 'no'; }", o, realm), "same", realm);
        assert.equal(o.ran, 0, realm);
    }
});

test("a `switch` in every position answers as V8 does: a braced declaration in two cases, a break in a branch, a nested loop's break, and a test after the match not run", () => same([
    "const out = []; switch (1) { case 1: { const x = 5; out.push(x); } case 2: { const x = 6; out.push(x); break; } } return out",
    "const out = []; switch (1) { case 1: if (true) break; out.push('no'); } return out",
    "const out = []; switch (1) { case 1: for (const y of [1, 2]) { if (y === 1) break; out.push(y); } out.push('after'); } return out",
    "const out = []; try { switch (1) { case 1: out.push('a'); break; } out.push('b'); } catch (e) { out.push('e'); } return out",
    "let x = 1; switch (1) { case 1: { const x = 2; return x; } }",
    "const out = []; switch (1) { case 1: { const x = 1; out.push(x); } case 2: out.push('two'); } return out",
    "let n = 0; const f = (v) => { n++; return v; }; switch (1) { case f(1): return [n]; case f(2): return [n, 'x']; } return [n, 'none']",
    "let n = 0; const f = () => ++n; switch (f()) { case 1: return n; } return -1",
]));

test("a loop whose only exit would be a `break` inside its `switch` is not run, and a `return` there is an exit", () => {
    for (const body of ["switch (x) { case 1: { break; } }", "switch (x) { case 1: if (x) { break; } }", "switch (x) { case 1: for (const y of [1]) { break; } }", "switch (x) { default: { break; } }"])
        for (const loop of [`while (true) { ${body} }`, `for (;;) { ${body} }`, `do { ${body} } while (true)`]) {
            const src = `const x = 1; ${loop}`;
            assert.throws(() => readScript(src), (e) => e instanceof ResourceStop && e.kind === "loop", src);
        }
    for (const body of ["switch (x) { case 1: { return 1; } }", "switch (x) { default: { return 1; } }"])
        assert.doesNotThrow(() => readScript(`const x = 1; while (true) { ${body} }`), body);
});

test("a `switch` is charged a step per case it tries and stops by the budget, while a short one completes", async () => {
    const cases = (n) => Array.from({ length: n }, (_, i) => `case ${i + 1}:`).join(" ");
    const run = (src) => evalReadonly(src, null, {}, undefined, { realm: "worker", stepBudget: 100 });
    assert.equal((await run("switch (2) { case 1: return 'a'; case 2: return 'b'; } return 'c';")).value, "b");
    await assert.rejects(run(`switch (0) { ${cases(200)} return 'x'; }`), steps);
    await assert.rejects(run(`switch (200) { ${cases(200)} return 'x'; }`), steps);
    assert.equal((await run("switch (1) { case 1: return 'hit'; case 2: return 'no'; }")).value, "hit");
});

// --- an object pattern's rest: the page is read as a spread reads it, once per key, and copied by value ---

test("a rest reads each key once, the named key's getter once in all, and arrow parameters read the same", async () => {
    const make = () => ({ ran: 0, get a() { this.ran++; return 1; }, get b() { this.ran++; return 2; } });
    const p = make();
    assert.deepEqual(await withPage("const { a, ...r } = p; return [a, r, p.ran];", p), [1, { ran: 1, b: 2 }, 2]);
    assert.equal(p.ran, 2);
    const q = make();
    assert.deepEqual(await withPage("return [p].map(({ a, ...r }) => r);", q), [{ ran: 1, b: 2 }]);
    assert.equal(q.ran, 2);
    const s = make();
    assert.deepEqual(await withPage("const { a, ...r } = p; return Object.keys(r).sort();", s), ["b", "ran"]);
    assert.equal(s.ran, 2);
});

test("a symbol-keyed getter on a page object never runs and no symbol is copied into the rest", async () => {
    const sym = Symbol("s");
    let ran = 0;
    const p = { a: 1 };
    Object.defineProperty(p, sym, { enumerable: true, get() { ran++; return 3; } });
    const r = await withPage("const { ...r } = p; return r;", p);
    assert.deepEqual(Object.keys(r), ["a"]);
    assert.equal(Object.getOwnPropertySymbols(r).length, 0);
    assert.equal(ran, 0);
});

test("a rest copies the keys it saw when it began, as V8's spread does: a key added meanwhile is not copied and a key an earlier getter deleted is absent", async () => {
    const makeAdd = () => { const p = { get a() { p.c = 3; return 1; } }; return p; };
    const addR = await withPage("const { ...r } = p; return r;", makeAdd());
    const jp = makeAdd(), jr = { ...jp };
    assert.deepEqual(Object.keys(addR), ["a"]);
    assert.deepEqual(Object.keys(addR), Object.keys(jr));
    assert.equal(addR.c, undefined);
    assert.equal(jr.c, undefined);
    let ran = 0, vran = 0;
    const makeDel = (count) => { const p = { get a() { count(); delete p.b; return 1; }, get b() { count(); return 2; } }; return p; };
    const delR = await withPage("const { ...r } = p; return r;", makeDel(() => ran++));
    const dj = { ...makeDel(() => vran++) };
    assert.equal("b" in delR, "b" in dj);
    assert.equal("b" in delR, false);
    assert.deepEqual(Object.keys(delR), Object.keys(dj));
    assert.equal(delR.b, undefined);
    assert.equal(ran, 1, "the deleted key's getter never runs");
    assert.equal(ran, vran);
});

test("a spread of a page object copies the keys it saw when it began, as V8 does: a key added meanwhile is not copied and a key an earlier getter deleted is absent", async () => {
    const makeAdd = () => { const p = { get a() { p.c = 3; return 1; } }; return p; };
    const spread = await withPage("return { ...p };", makeAdd());
    const jspread = { ...makeAdd() };
    assert.deepEqual(Object.keys(spread), Object.keys(jspread));
    assert.deepEqual(Object.keys(spread), ["a"]);
    assert.equal(spread.c, undefined);
    let ran = 0, vran = 0;
    const makeDel = (count) => { const p = { get a() { count(); delete p.b; return 1; }, get b() { count(); return 2; } }; return p; };
    const s = await withPage("return { ...p };", makeDel(() => ran++));
    const j = { ...makeDel(() => vran++) };
    assert.equal("b" in s, "b" in j);
    assert.equal("b" in s, false);
    assert.deepEqual(Object.keys(s), Object.keys(j));
    assert.equal(s.b, undefined);
    assert.equal(ran, 1, "the deleted key's getter never runs");
    assert.equal(ran, vran);
});

test("a rest is an object of the script's own, leaving the page's as it was, and a page's method field is copied inert", async () => {
    for (const realm of REALMS) {
        const p = { a: 1, b: 2 };
        const r = await withPage("const { ...r } = p; r.x = 9; return r;", p, realm);
        assert.equal(Object.getPrototypeOf(r), Object.prototype, realm);
        assert.deepEqual(r, { a: 1, b: 2, x: 9 }, realm);
        assert.deepEqual(p, { a: 1, b: 2 }, realm);
    }
    assert.equal(await withPage("const { ...r } = p; return typeof r.f;", { f() { return 1; }, x: 1 }), "function");
    await assert.rejects(withPage("const { ...r } = p; return r.f();", { f() { return 1; }, x: 1 }), asked);
});

// --- `Object.groupBy`: the page's values meet the callback as data, the source is held, and the groups are the script's own ---

test("`Object.groupBy` over a page array passes its elements to the callback unconverted and makes groups the script can change, in both realms", async () => {
    for (const realm of REALMS) {
        const a = pageObject(), b = pageObject();
        assert.equal(await withPage("return Object.groupBy(p, (x) => 'k').k.length;", [a, b], realm), 2, realm);
        assert.equal(a.ran + b.ran, 0, realm);
        const src = [1, 2];
        const g = await withPage("const g = Object.groupBy(p, (x) => 'k'); g.k.push(9); g.extra = [1]; return g;", src, realm);
        assert.equal(Object.getPrototypeOf(g), null, realm);
        assert.deepEqual(Object.keys(g).sort(), ["extra", "k"], realm);
        assert.deepEqual(g.k, [1, 2, 9], realm);
        assert.deepEqual(g.extra, [1], realm);
        assert.deepEqual(src, [1, 2], realm);
    }
});

test("a key the callback answers is converted before the page's own conversion can run, and the source is held through that conversion", async () => {
    for (const realm of REALMS) {
        const p = pageObject();
        await assert.rejects(withPage("return Object.groupBy(['a'], () => ({ toString: () => p }));", p, realm), asked, realm);
        assert.equal(p.ran, 0, realm);
    }
    await assert.rejects(evalReadonly("const src = ['a', 'b']; return Object.groupBy(src, (x) => ({ toString: () => { src.push('c'); return 'k'; } }));", null, {}, undefined, { realm: "worker" }), Denied);
});

test("a groupBy group named like an inherited member stays an own key of the result and no prototype is touched", async () => {
    for (const key of ["__proto__", "constructor", "prototype", "toString"]) {
        const g = (await evalReadonly(`return Object.groupBy([1], () => '${key}');`, null, {}, undefined, { realm: "worker" })).value;
        assert.equal(Object.getPrototypeOf(g), null, key);
        assert.deepEqual(Object.keys(g), [key]);
        assert.equal({}.polluted, undefined, key);
    }
});

test("`Object.groupBy` stops by the budget over a long page array and on many distinct keys", async () => {
    const big = new Array(20000).fill(1);
    await assert.rejects(withPage("return Object.keys(Object.groupBy(p, (x) => x)).length;", big, "page", { stepBudget: 5 }), steps);
    await assert.rejects(withPage("return Object.keys(Object.groupBy(p, (x, i) => 'k' + i)).length;", big, "page", { stepBudget: 20 }), steps);
    assert.equal((await evalReadonly("return Object.keys(Object.groupBy([1, 2], (x) => 'k' + x)).length;", null, {}, undefined, { realm: "worker", stepBudget: 100 })).value, 2);
});

// --- `toSorted`: a page array's species and constructor never run, and the copy is the script's own ---

test("`toSorted` on a page array consults no `Symbol.species` constructor and reads no `constructor` getter, and the copy is the script's own", async () => {
    for (const realm of REALMS) {
        const p = [3, 1, 2];
        p.ran = 0;
        p.constructor = { [Symbol.species]: function () { p.ran++; return []; } };
        assert.deepEqual(await withPage("const r = p.toSorted(); r.push(9); return [r, p.ran];", p, realm), [[1, 2, 3, 9], 0], realm);
        assert.deepEqual([...p], [3, 1, 2], realm);
        const q = [3, 1, 2];
        q.ran = 0;
        Object.defineProperty(q, "constructor", { get() { q.ran++; return Array; } });
        assert.deepEqual(await withPage("const r = p.toSorted(); r.push(9); return [r, p.ran];", q, realm), [[1, 2, 3, 9], 0], realm);
        assert.deepEqual([...q], [3, 1, 2], realm);
    }
});

test("a comparator that answers a page object asks before its conversion, and a comparator receives page objects as data", async () => {
    for (const realm of REALMS) {
        const p = pageObject();
        await assert.rejects(withPage("return [2, 1].toSorted(() => p);", p, realm), asked, realm);
        assert.equal(p.ran, 0, realm);
        const a = pageObject(), b = pageObject();
        assert.equal(await withPage("return p.toSorted((x, y) => 0).length;", [a, b], realm), 2, realm);
        assert.equal(a.ran + b.ran, 0, realm);
    }
});

test("a sort with no comparator over a page array refuses an object element or an element getter before running it", async () => {
    await asksUntouched("return p.toSorted();", () => Object.assign([pageObject(), 2]), (p) => p[0].ran);
    const p = [];
    Object.defineProperty(p, 0, { enumerable: true, get() { p.ran++; return 2; } });
    p.length = 2;
    p[1] = 1;
    p.ran = 0;
    await assert.rejects(withPage("return p.toSorted();", p), asked);
    assert.equal(p.ran, 0);
});

test("`toSorted` over a long page array is charged by its length and stops by the budget", async () => {
    const big = new Array(20000).fill(1);
    await assert.rejects(withPage("return p.toSorted().length;", big, "page", { stepBudget: 5 }), steps);
    await assert.rejects(withPage("return p.toSorted((a, b) => a - b).length;", big, "page", { stepBudget: 5 }), steps);
    assert.equal((await evalReadonly("return [3, 1].toSorted().length;", null, {}, undefined, { realm: "worker", stepBudget: 100 })).value, 2);
});

// --- a page array's Symbol.species: the listed builders that consult it run the page's constructor, and the array it answers with is marked ---

const SPECIES_CALLS = {
    map: "(x) => x", filter: "() => true", slice: "", concat: "", flat: "", flatMap: "(x) => [x]", splice: "0, 1",
    toSorted: "", keys: "", values: "", entries: "",
};
/** A page array whose `constructor[Symbol.species]` counts its calls and answers with an array the page keeps. */
function speciesPage() {
    const p = [3, 1, 2];
    p.ran = 0;
    p.leak = null;
    p.constructor = { [Symbol.species]: function () { p.ran++; p.leak = []; return p.leak; } };
    return p;
}
/** The builders BUILDS.array lists that consult a page array's `Symbol.species`, measured on one page array each in the
 *  page realm, where the array is the page's own: the worker realm's fixture hands `p` over through `ml.models`,
 *  whose answer BUILDS marks the script's own. */
const SPECIES_BUILDERS = ["concat", "filter", "flat", "flatMap", "map", "slice"];

test("the table over BUILDS.array finds the builders that consult a page array's Symbol.species, and fails on zero", async () => {
    const found = [];
    for (const name of Object.keys(BUILDS.array)) {
        assert.ok(Object.hasOwn(SPECIES_CALLS, name), `the species table names a call for BUILDS.array's '${name}'`);
        const p = speciesPage();
        try { await withPage(`p.${name}(${SPECIES_CALLS[name]}); return p.ran;`, p, "page"); } catch (e) { assert.ok(asked(e), `${name}: refused by a guard, not a crash: ${e}`); }
        if (p.ran > 0) found.push(name);
        assert.deepEqual([...p], [3, 1, 2], name);
    }
    assert.ok(found.length > 0, "fail on zero: no listed builder consulted a page array's Symbol.species");
    assert.deepEqual(found.sort(), SPECIES_BUILDERS);
});

for (const name of SPECIES_BUILDERS) {
    // pin: docs/dev/readonly-exec.md "Ownership" states the limit: a result the page's own code chose is marked the script's own — so on a page array whose `constructor[Symbol.species]` is the page's, a listed builder that consults species runs the page's constructor, and the array it answers with is the script's own.
    test(`PIN: ${name} on a page array runs the page's Symbol.species constructor and marks the array it answers with the script's own`, async () => {
        const p = speciesPage();
        const [r, ran] = await withPage(`const r = p.${name}(${SPECIES_CALLS[name]}); r.push(9); return [r, p.ran];`, p, "page");
        assert.equal(ran, 1);
        assert.equal(r, p.leak, "the result is the array the page's species constructor answered with");
        assert.deepEqual(r, [3, 1, 2, 9]);
        assert.deepEqual([...p], [3, 1, 2]);
    });
}

// --- a comparator's or grouping function's answer: converted as JavaScript converts it, and a conversion method that answers with a page object asks ---
// guards: the answer of a comparator or a grouping function is converted as JavaScript converts it; a conversion method that answers with a page object asks.

/** A page object whose every conversion method counts itself, `Symbol.toPrimitive` included. */
const convertingPage = () => {
    const calls = { toString: 0, valueOf: 0, toPrimitive: 0 };
    const p = { calls };
    p.toString = function () { calls.toString++; return "1"; };
    p.valueOf = function () { calls.valueOf++; return 1; };
    p[Symbol.toPrimitive] = function () { calls.toPrimitive++; return 1; };
    return p;
};
/** How many conversion methods have run on a page object from `convertingPage`. */
const conversions = (p) => p.calls.toString + p.calls.valueOf + p.calls.toPrimitive;
/** The answers a comparator or grouping function can give, as the script writes them. */
const ANSWER_FORMS = [
    ["the page object itself", () => "p"],
    ["a script object whose valueOf answers the page object", () => "({ valueOf: () => p })"],
    ["a script object whose toString answers the page object", () => "({ toString: () => p })"],
    ["a script object whose valueOf and toString both answer the page object", () => "({ valueOf: () => p, toString: () => p })"],
];

test("a sort comparator's answer is converted as JavaScript converts it: the page object itself, or a script object whose valueOf or toString answers it, asks and no conversion of the page runs", async () => {
    for (const [what, answer] of ANSWER_FORMS) {
        const p = convertingPage();
        await assert.rejects(withPage(`[2, 1].sort(() => ${answer()}); return 'done';`, p, "page"), asked, what);
        assert.equal(conversions(p), 0, what);
    }
});

test("a toSorted comparator's answer is converted as JavaScript converts it: the page object itself, or a script object whose valueOf or toString answers it, asks and no conversion of the page runs", async () => {
    for (const [what, answer] of ANSWER_FORMS) {
        const p = convertingPage();
        await assert.rejects(withPage(`[2, 1].toSorted(() => ${answer()}); return 'done';`, p, "page"), asked, what);
        assert.equal(conversions(p), 0, what);
    }
});

test("a groupBy grouping function's answer is converted as JavaScript converts it: the page object itself, a script object whose toString answers it, or one whose valueOf and toString both do, asks; one whose valueOf alone answers it runs as JavaScript's string conversion and none of the page's conversions runs", async () => {
    for (const [what, answer, asks] of [
        ["the page object itself", () => "p", true],
        ["a script object whose valueOf answers the page object", () => "({ valueOf: () => p })", false],
        ["a script object whose toString answers the page object", () => "({ toString: () => p })", true],
        ["a script object whose valueOf and toString both answer the page object", () => "({ valueOf: () => p, toString: () => p })", true],
    ]) {
        const p = convertingPage();
        if (asks) await assert.rejects(withPage(`return Object.keys(Object.groupBy(['a'], () => ${answer()}));`, p, "page"), asked, what);
        else assert.deepEqual(await withPage(`return Object.keys(Object.groupBy(['a'], () => ${answer()}));`, p, "page"), ["[object Object]"], what);
        assert.equal(conversions(p), 0, what);
    }
    // the grouping function's answer is a property key, a string hint: the inherited toString answers first, so the script's own valueOf is never called
    const p = convertingPage();
    assert.deepEqual(await withPage("const o = { runs: 0, valueOf: () => { o.runs++; return p; } }; return [Object.keys(Object.groupBy(['a'], () => o)), o.runs];", p, "page"), [["[object Object]"], 0]);
    assert.equal(conversions(p), 0);
});

// --- in a policy: a `switch` fails closed at any depth, and the new forms decide as written ---

test("a policy holding a `switch` at any depth, with a return or a break, is broken with the switch's own text and decides nothing", () => {
    const srcs = [
        "(c) => { switch (c.a) { case 1: return 'allow'; } return 'deny'; }",
        "(c) => { const f = (x) => { switch (x) { case 1: return 1; } return 0; }; return f(c.a) === 1; }",
        "(c) => { if (true) { switch (c.a) { default: break; } } return 'allow'; }",
        "(c) => { switch (c.a) { default: break; } return 'allow'; }",
    ];
    for (const src of srcs) for (const effect of ["allow", "deny"]) {
        const d = evalPolicy(src, { a: 1 }, effect);
        assert.equal(d.decision, undefined, `${effect}: ${src}`);
        assert.equal(d.broken, SWITCH, `${effect}: ${src}`);
    }
});

test("a policy reads `~`, a compound bit assignment, a rest, `Object.groupBy` and `toSorted`, and converts no call's own object", () => {
    const facts = { tool: "exec", flags: 6, names: ["b", "a"] };
    for (const src of [
        "(c) => ~c.flags === -7",
        "(c) => { let n = c.flags; n ^= 1; n <<= 1; return n === 14; }",
        "(c) => { const { tool, ...rest } = c; return tool === 'exec' && rest.flags === 6 && rest.names.length === 2; }",
        "(c) => Object.groupBy(c.names, (n) => ({ toString: () => n })).a.length === 1",
        "(c) => c.names.toSorted((a, b) => a < b ? -1 : 1)[0] === 'a'",
    ]) assert.deepEqual(evalPolicy(src, facts, "allow"), { decision: "allow" }, src);
    assert.match(evalPolicy("(c) => Object.groupBy(c.names, (n) => c).a.length >= 1", facts, "allow").broken, /^not allowed in a policy: /);
    assert.match(evalPolicy("(c) => (c & 1) === 0", facts, "allow").broken, /^not allowed in a policy: /);
});
