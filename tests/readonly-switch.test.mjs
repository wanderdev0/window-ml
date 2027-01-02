// readonly-switch.test.mjs — `switch`, the bit operators, a rest in an object pattern, `Object.groupBy` and `toSorted` in the
// read-only dialect: each answers as V8 does or the script asks, nothing of a page's is converted, and every loop still halts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dialectAnswer, disagreement } from "./dialect-scripts.mjs";

const { readPolicy, readScript } = await import("../src/readonly-exec/read-script.ts");
const { clockScan } = await import("../src/readonly-exec/policy-time.ts");
const { HOST_COPY_ELEMENTS_PER_STEP, HOST_NAMED_ELEMENTS_PER_STEP, HOST_SCAN_CHARS_PER_STEP } = await import("../src/readonly-exec/limits.ts");
const { newCellMeter } = await import("../src/readonly-exec/evaluator.ts");
const { Denied, evalPolicy, evalReadonly, NotInDialect, ResourceStop } = await import("../src/readonly-exec.ts");

/** Every script runs and answers as V8 does. */
async function same(scripts) {
    assert.ok(scripts.length > 0);
    for (const src of scripts) {
        assert.equal(await disagreement(src), null);
        assert.equal((await dialectAnswer(src)).asks, undefined, src);
    }
}
/** A page's object whose every conversion counts itself. */
const pageObject = () => ({ ran: 0, toString() { this.ran++; return "1"; }, valueOf() { this.ran++; return 1; } });
const REALMS = ["page", "worker"];
/** The value of `src` with `p`, which the script did not build, in scope. */
async function withPage(src, p, realm = "page") {
    const ask = (js) => realm === "page" ? evalReadonly(`const p = document.p; ${js}`, { p }) : evalReadonly(`const p = await ml.models(); ${js}`, null, { models: async () => p }, undefined, { realm: "worker" });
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

// --- `switch` ---

test("a `switch` answers as V8 does", () => same([
    "switch (2) { case 1: return 'a'; case 2: return 'b'; } return 'c'",
    "const out = []; switch (1) { case 1: out.push(1); case 2: out.push(2); break; case 3: out.push(3); } return out",
    "const out = []; switch (9) { case 1: out.push(1); default: out.push('d'); case 2: out.push(2); } return out",
    "const out = []; switch (2) { case 1: out.push(1); default: out.push('d'); case 2: out.push(2); } return out",
    "switch (9) { case 1: return 1; } return 'none'", "switch (1) { } return 5", "switch ('1') { case 1: return 'n'; case '1': return 's'; }",
    "switch (NaN) { case NaN: return 1; default: return 2; }", "const a = []; switch (a) { case []: return 1; case a: return 2; }",
    "const out = []; const t = (x) => { out.push(x); return x; }; switch (t(2)) { case t(1): case t(2): case t(3): out.push('in'); } return out",
    "const out = []; for (const x of [1, 2, 3, 4]) { switch (x) { case 2: continue; case 3: break; default: out.push(x); } out.push('end' + x); } return out",
    "for (const x of [1, 2, 3]) { switch (x) { case 2: return x; } } return 0",
    "const out = []; let i = 0; while (i < 4) { i++; switch (i % 2) { case 0: continue; } out.push(i); } return out",
    "switch (1) { case 1: { const x = 5; return x; } case 2: { const x = 6; return x; } }",
    "const x = 1; switch (2) { case 2: switch (x) { case 1: break; } return 'after'; }",
    "const kind = (v) => { switch (typeof v) { case 'string': return 's'; case 'number': return 'n'; default: return '?'; } }; return [kind('a'), kind(1), kind(null)]",
]));

const IN_CASE = "a declaration directly in a `case` is not supported: put the case in braces, `case 1: { const x = …; break; }`";
test("a declaration directly in a `case` asks, whatever its word, skipped or not", () => {
    for (const d of ["const x = 1;", "let x = 1;", "let x;", "var x = 1;", "function x() { return 1 }"])
        for (const at of [1, 2]) assert.throws(() => readScript(`switch (${at}) { case 1: ${d} break; case 2: return typeof x; }`), (e) => e instanceof NotInDialect && e.message === IN_CASE, d);
    assert.throws(() => readScript("switch (1) { default: const x = 1; }"), (e) => e.message === IN_CASE);
});

test("a `break` in a `switch` is no exit of the loop around it, a `return` is, a `continue` is not", () => {
    for (const body of ["switch (x) { case 1: break; }", "switch (x) { case 1: continue; }", "switch (x) { default: for (const y of [1]) { break; } }"])
        for (const loop of [`while (true) { ${body} }`, `for (;;) { ${body} }`, `do { ${body} } while (true)`])
            assert.throws(() => readScript(`const x = 1; ${loop}`), (e) => e instanceof ResourceStop && e.kind === "loop", loop);
    assert.doesNotThrow(() => readScript("const x = 1; while (true) { switch (x) { case 1: return 1; } }"));
    assert.doesNotThrow(() => readScript("const x = 1; while (true) { switch (x) { case 1: break; } break; }"));
});

test("a `switch` that leaves its loop by nothing but the budget is stopped", async () => {
    await assert.rejects(evalReadonly("let t = true; while (t) { switch (1) { case 1: break; } }", {}), (e) => e instanceof ResourceStop);
});

test("a case compares as `===` does: no page object is converted, as the value or as a test", async () => {
    for (const src of ["switch (p) { case 1: return 'one'; case '1': return 'text'; default: return 'no' }", "switch (1) { case p: return 'one'; default: return 'no' }"]) {
        const p = pageObject();
        assert.equal(await withPage(src, p), "no");
        assert.equal(p.ran, 0);
    }
    const p = pageObject();
    assert.equal(await withPage("switch (p) { case p: return 'same' }", p), "same");
});

test("a refusal in a `switch` is not lost to its `break`", async () => {
    await assert.rejects(evalReadonly("switch (1) { case 1: try { document.title = 'x' } finally { break } } return 1", { title: "t" }), (e) => e instanceof Denied || e instanceof NotInDialect);
});

// --- a jump in a nested loop, and where an error is placed (rows #3167's review asked for) ---

test("a `break` in a `do…while` inside a loop leaves the inner one only", () => same([
    "const out = []; for (const a of [1, 2]) { let i = 0; do { i++; if (i === 2) break } while (i < 4); out.push([a, i]) } return out",
]));

test("an error a `finally` dropped with `break` does not place a later one", async () => {
    const at = async (src) => { try { await evalReadonly(src, {}); } catch (e) { return [e.message, e.mlLine, e.mlExcerpt]; } };
    const later = "JSON.parse('later')";
    const [message, line, piece] = await at(`for (const x of [1]) { try { JSON.parse('dropped') } finally { break } }\n\n${later}`);
    assert.match(message, /later/);
    assert.equal(line, 3, "the line is the later error's");
    assert.doesNotMatch(piece ?? "", /dropped/);
});

// --- the bit operators ---

const BITS = ["&", "|", "^", "<<", ">>", ">>>"];
const VALUES = ["0", "1", "-1", "5.9", "-5.9", "31", "32", "33", "2147483648", "4294967295", "-4294967297", "NaN", "Infinity", "'12'", "'x'", "''", "true", "null", "undefined", "[7]", "[]", "({})"];
test("a bit operator and its assignment answer as V8 does over every pair of values", async () => {
    for (const op of BITS) await same([
        `const v = [${VALUES}]; return v.map((a) => v.map((b) => a ${op} b))`,
        `const v = [${VALUES}]; return v.map((a) => v.map((b) => { let n = a; n ${op}= b; return n; }))`,
        `const o = { n: 13 }; o.n ${op}= 2; return o.n`,
    ]);
    await same([`return [${VALUES}].map((a) => ~a)`, "return ~~5.7", "return 1 + 2 << 3 & 255 | 1 ^ 6", "return -1 >>> 0 >> 1", "return 7 >> 1 > 2"]);
});

test("a page object is refused before a bit operator converts it, in either place", async () => {
    for (const op of BITS) for (const src of [`return p ${op} 1`, `return 1 ${op} p`, `let n = 1; n ${op}= p; return n`, `return [p] ${op} 1`]) await asksUntouched(src);
    await asksUntouched("return ~p");
});

test("a BigInt operand asks, and `>>>` on one is JavaScript's TypeError", async () => {
    const text = "a BigInt operand of a bit operator is not supported";
    for (const op of BITS) for (const src of [`return b ${op} b`, `return b ${op} 1`, `return 1 ${op} b`]) {
        if (op === ">>>") await assert.rejects(withPage(src.replaceAll("b", "p"), 5n), (e) => e instanceof TypeError, src);
        else await assert.rejects(withPage(src.replaceAll("b", "p"), 5n), (e) => e instanceof NotInDialect && e.message === text, src);
    }
    await assert.rejects(withPage("return ~p", 5n), (e) => e instanceof NotInDialect && e.message === text);
    assert.equal(await withPage("try { return p >>> 1 } catch (e) { return e.name }", 5n), "TypeError");
});

// --- a rest in an object pattern ---

test("an object pattern's rest answers as V8 does", () => same([
    "const { a, ...rest } = { a: 1, b: 2, c: 3 }; return [a, rest]", "const { ...all } = { a: 1 }; return all", "const { a, b, ...rest } = { a: 1 }; return [a, b, rest]",
    "const { length, ...rest } = [7, 8]; return [length, rest]", "const { ...r } = 'ab'; return r", "const { ...r } = 5; return r",
    "return [{ id: 1, n: 2 }, { id: 2, n: 3 }].map(({ id, ...rest }) => rest)", "for (const { a, ...r } of [{ a: 1, b: 2 }]) return r",
    "const o = { a: 1, b: { c: 1 } }; const { a, ...r } = o; r.d = 4; return [o, r, r.b === o.b]", "let { a, ...r } = { a: 1, b: 2 }; r = 5; return r",
    "try { const { ...r } = null; return r } catch (e) { return e.name }", "try { const { a, ...r } = undefined; return r } catch (e) { return e.name }",
]));

test("a rest reads a source as a spread does: own enumerable names, each by the member-read guard", async () => {
    const make = () => {
        const p = Object.create({ inherited: 1 }, { hidden: { value: 2, enumerable: false }, got: { get() { return 3; }, enumerable: true } });
        p.f = () => "page code"; p[Symbol("s")] = 4; p.a = 5;
        return p;
    };
    for (const src of ["const { a, ...r } = p; return [Object.keys(r), r.got]", "const { a, ...r } = { ...p }; return [Object.keys(r), r.got]"]) assert.deepEqual(await withPage(src, make()), [["got", "f"], 3], src);
    await assert.rejects(withPage("const { a, ...r } = p; return r.f()", make()), (e) => e instanceof NotInDialect || e instanceof Denied);
    for (const src of ["const { ...r } = p; return r", "return { ...p }"]) for (const key of ["__proto__", "constructor"])
        await assert.rejects(withPage(src, Object.defineProperty({}, key, { value: { x: 1 }, enumerable: true })), (e) => e instanceof NotInDialect || e instanceof Denied, `${src} ${key}`);
});

test("a rest and a spread give one answer on a Proxy of the page's, whatever its traps say", async () => {
    const make = () => new Proxy({ a: 1, b: 2 }, { ownKeys: () => ["a", "b"], get: (t, k) => k === "b" ? 7 : t[k] });
    assert.deepEqual(await withPage("const { a, ...r } = p; return r", make()), { b: 7 });
    assert.deepEqual(await withPage("const { a, ...r } = { ...p }; return r", make()), { b: 7 });
    const hostile = () => new Proxy({}, { ownKeys() { throw new Error("no") } });
    for (const src of ["const { ...r } = p; return r", "return { ...p }"]) await assert.rejects(withPage(src, hostile()), /no/, src);
});

test("a spread and a rest take a source's names once and ask for each again at its turn, as V8 does", async () => {
    const def = (o, k, enumerable) => Object.defineProperty(o, k, { value: k, enumerable, configurable: true });
    const SOURCES = {
        "deletes a later key": () => { const p = { ran: [], get a() { delete p.b; return 1; }, get b() { p.ran.push("b"); return 2; }, c: 3 }; return p; },
        "adds a key": () => { const p = { ran: [], get a() { p.z = 9; return 1; }, b: 2 }; return p; },
        "hides a later key": () => { const p = { ran: [], get a() { def(p, "b", false); return 1; }, b: 2 }; return p; },
        "shows a hidden key": () => { const p = def({ ran: [], get a() { def(p, "b", true); return 1; } }, "b", false); return p; },
        "deletes and adds one again": () => { const p = { ran: [], get a() { delete p.b; p.b = "new"; return 1; }, b: 2, c: 3 }; return p; },
        "a Proxy that gives a name it has no property for": () => new Proxy({ a: 1, b: 2, c: 3 }, { getOwnPropertyDescriptor: (t, k) => k === "b" ? undefined : Reflect.getOwnPropertyDescriptor(t, k) }),
    };
    const COPIES = [["return { ...p }", (p) => ({ ...p })], ["const { ...r } = p; return r", ({ ...r }) => r], ["const { c, ...r } = p; return r", ({ c, ...r }) => r], ["const { a, ...r } = p; return r", ({ a, ...r }) => r]];
    for (const [what, make] of Object.entries(SOURCES)) for (const [src, native] of COPIES) for (const realm of REALMS) {
        const ours = make(), theirs = make(), want = native(theirs), got = await withPage(src, ours, realm);
        assert.deepEqual(Object.entries(got).filter(([k]) => k !== "ran"), Object.entries(want).filter(([k]) => k !== "ran"), `${realm}, ${what}: ${src}`);
        assert.deepEqual(ours.ran, theirs.ran, `${realm}, ${what}: ${src}`);
    }
});

test("a rest is charged a step for each property, the ones left out too", async () => {
    const big = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i]));
    await assert.rejects(withPage("let n = 0; while (n >= 0) { const { k1, ...r } = p; n++; }", big), (e) => e instanceof ResourceStop && e.kind === "steps");
});

// --- `Object.groupBy` and `toSorted` ---

test("`Object.groupBy` answers as V8 does, and its groups are the script's own", () => same([
    "return Object.groupBy([1, 2, 3, 4], (x) => x % 2 ? 'odd' : 'even')", "return Object.groupBy('abca', (c) => c)", "return Object.groupBy([5, 6], (x, i) => i)", "return Object.groupBy([], (x) => x)",
    "return Object.groupBy(new Set([1, 1, 2]), (x) => x > 1)", "return Object.entries(Object.groupBy(new Map([['a', 1]]), ([k]) => k))", "return Object.groupBy([1, 2], () => [1, 2])",
    "const g = Object.groupBy([3, 1, 2], () => 'k'); g.k.sort(); g.k.push(9); g.n = [0]; return g", "return Object.keys(Object.groupBy([{ r: 'n' }, {}], (x) => x.r))",
    "try { return Object.groupBy(null, (x) => x) } catch (e) { return e.name }", "try { return Object.groupBy([1]) } catch (e) { return e.name }",
]));

test("`Object.groupBy` converts no page object and walks no page iterable; `__proto__` makes a group and sets no prototype", async () => {
    await asksUntouched("return Object.groupBy([1], () => p)");
    await asksUntouched("return Object.groupBy([p], (x) => x)");
    await asksUntouched("return Object.groupBy([1], () => [p])");
    await asksUntouched("return Object.groupBy(p, (x) => x)", () => ({ ran: 0, [Symbol.iterator]() { this.ran++; return [1][Symbol.iterator](); } }));
    await assert.rejects(withPage("return Object.groupBy([1], p.f)", { f: () => "page" }), (e) => e instanceof NotInDialect || e instanceof Denied);
    const g = await withPage("return Object.groupBy([{ polluted: 1 }], () => '__proto__')", null);
    assert.equal(Object.getPrototypeOf(g), null);
    assert.deepEqual(Object.keys(g), ["__proto__"]);
    assert.equal({}.polluted, undefined);
    await assert.rejects(evalReadonly("const a = [1]; return Object.groupBy(a, (x) => { a.push(x); return x; })", {}), Denied);
});

test("`toSorted` answers as V8 does and leaves its array alone, a page's too", async () => {
    await same([
        "const a = [3, 1, 2]; return [a.toSorted(), a]", "return [10, 9, 1].toSorted()", "return [10, 9, 1].toSorted((a, b) => a - b)", "return ['b', undefined, 'a'].toSorted()", "return [].toSorted()",
        "const a = [2, 1].toSorted(); a.push(3); return a", "return [3, 1].toSorted(undefined)", "try { return [1].toSorted(5) } catch (e) { return e.name }",
    ]);
    const p = [3, 1, 2];
    assert.deepEqual(await withPage("return p.toSorted((a, b) => a - b)", p), [1, 2, 3]);
    assert.deepEqual(p, [3, 1, 2]);
});

test("a sort with no comparator converts no page object, in place or as a copy", async () => {
    for (const src of ["return [p, 1].toSorted()", "return [p, 1].toSorted(undefined)", "return [[p], 1].toSorted()", "const a = [p, 1]; a.sort(); return a", "return [2, 1].toSorted(() => p)"]) await asksUntouched(src);
    await asksUntouched("return p.toSorted()", () => Object.assign([pageObject(), 2]), (p) => p[0].ran);
    await assert.rejects(evalReadonly("const a = [2, 1]; return a.toSorted((x, y) => { a.push(1); return x - y; })", {}), Denied);
});

/** How an object the script built converts: what its `valueOf` and its `toString` answer, and which are there. */
const CONVERSIONS = {
    "valueOf answers an object, toString text": "{ valueOf: () => ({}), toString: () => '-1' }", "valueOf answers an array": "{ valueOf: () => [5], toString: () => '-1' }",
    "toString answers an object, valueOf a number": "{ valueOf: () => -1, toString: () => ({}) }", "both answer an object": "{ valueOf: () => ({}), toString: () => ({}) }",
    "valueOf answers text": "{ valueOf: () => '-1', toString: () => '1' }", "valueOf answers text that is no number": "{ valueOf: () => 'x', toString: () => '-1' }", "valueOf answers undefined": "{ valueOf: () => undefined, toString: () => 'u' }",
    "valueOf answers null": "{ valueOf: () => null, toString: () => 'n' }", "valueOf answers true": "{ valueOf: () => true, toString: () => 't' }", "only toString": "{ toString: () => '-1' }", "only valueOf": "{ valueOf: () => -1 }", "neither": "{ a: 1 }",
    "valueOf throws": "{ valueOf: () => JSON.parse('v'), toString: () => '-1' }", "toString throws": "{ toString: () => JSON.parse('v') }", "valueOf converts another": "{ valueOf: () => -({ valueOf: () => ({}), toString: () => '1' }), toString: () => 'o' }",
    "valueOf sorts by another": "{ valueOf: () => [1, 2].sort(() => ({ valueOf: () => ({}), toString: () => '1' }))[0] - 2, toString: () => 'o' }", "an array": "[-1]", "an array of two": "[1, 2]", "an empty array": "[]",
};
const said = (js) => `try { ${js} } catch (e) { return e.name }`;
test("the answer of a comparator or a grouping function is converted as JavaScript converts it, where its methods answer with what the script made", async () => {
    for (const o of Object.values(CONVERSIONS)) await same([
        said(`return [1, 2, 3].sort(() => (${o}))`), said(`return [1, 2, 3].toSorted(() => (${o}))`), said(`return Object.groupBy([1, 2], () => (${o}))`),
        said(`const o = ${o}; let n = 0; const r = [3, 1, 2].sort((a, b) => { n++; return o; }); return [r, n]`),
    ]);
    // One function as the callback and as the answer's own conversion.
    await same(["sort", "toSorted"].map((m) => `let n = 0; const o = { toString: () => '1' }; const f = () => { n++; return o; }; o.valueOf = f; return [[1, 2].${m}(f), n]`));
    await same(["let n = 0; const o = { valueOf: () => 'v' }; const f = () => { n++; return n % 2 ? o : 'k'; }; o.toString = f; return [Object.groupBy([1, 2], f), n]"]);
});

test("a conversion method of the answer that answers with a page object asks, and nothing of it runs", async () => {
    const answers = ["{ valueOf: () => p, toString: () => '-1' }", "{ toString: () => p, valueOf: () => -1 }", "{ valueOf: () => p, toString: () => p }", "{ valueOf: () => ({}), toString: () => p }", "{ toString: () => ({}), valueOf: () => p }"];
    for (const [call, first] of [["[1, 2].sort(() => o)", "valueOf"], ["[1, 2].toSorted(() => o)", "valueOf"], ["Object.groupBy([1], () => o)", "toString"]]) for (const o of answers) {
        // The one JavaScript asks first, or the other when the first gives an object.
        const reached = new RegExp(`${first}: \\(\\) => (p|\\(\\{\\}\\))`).test(o);
        const src = `const o = ${o}; return ${call}`;
        if (reached) { await asksUntouched(src); await asksUntouched(`try { ${src} } catch (e) { return 1 }`); }
        else for (const realm of REALMS) { const p = pageObject(); await withPage(src, p, realm); assert.equal(p.ran, 0, `${realm}: ${src}`); }
    }
    for (const realm of REALMS) {
        // `Object.groupBy` asks the inherited `toString` first, so a `valueOf` alone is never called. A page's method is read as an inert reference.
        for (const [src, answer] of [["const o = { valueOf: () => p }; return Object.keys(Object.groupBy([1], () => o))", ["[object Object]"]], ["const o = { valueOf: () => p.toString, toString: () => '-1' }; return [1, 2].sort(() => o)", [2, 1]]]) {
            const p = pageObject();
            assert.deepEqual(await withPage(src, p, realm), answer, `${realm}: ${src}`);
            assert.equal(p.ran, 0);
        }
    }
});

test("a conversion method of the answer that answers with a function or a plain object the script did not make asks", async () => {
    const calls = (o) => [`[1, 2].sort(() => (${o}))`, `[1, 2].toSorted(() => (${o}))`, `Object.groupBy([1], () => (${o}))`];
    const both = "{ valueOf: () => p, toString: () => p }";
    for (const src of calls(both)) {
        let ran = 0;
        await assert.rejects(withPage(`return ${src}`, () => { ran++; return 1; }, "worker"), asked, src);
        assert.equal(ran, 0);
        for (const p of [{ a: 1 }, [7], new Date(0)]) await assert.rejects(withPage(`return ${src}`, p, "page"), asked, `${src}: ${JSON.stringify(p)}`);
    }
});

// pin: a value handed into the worker is a copy the worker counts as the script's own
test("in the worker a conversion method of the answer may answer with a handed-in plain object or array, and it is dropped as in JavaScript", async () => {
    for (const call of ["[1, 2].sort(() => o)", "[1, 2].toSorted(() => o)", "Object.groupBy([1], () => o)"]) for (const p of [{ a: 1 }, [7]]) for (const o of ["{ valueOf: () => p, toString: () => '-1' }", "{ toString: () => p, valueOf: () => -1 }"]) {
        const src = `const o = ${o}; return JSON.stringify(${call})`;
        assert.equal(await withPage(src, p, "worker"), new Function("p", src)(p), `${src}: ${JSON.stringify(p)}`);
    }
});

test("once a comparator or a grouping function has answered, a later callback may answer with a page object", async () => {
    for (const call of ["[1, 2].sort(() => ({ valueOf: () => 1 }))", "[1, 2].toSorted(() => ({ valueOf: () => 1 }))", "Object.groupBy([1], () => ({ toString: () => 'k' }))"]) for (const realm of REALMS) {
        const p = pageObject();
        assert.equal(await withPage(`${call}; return [1].map(() => p).length`, p, realm), 1, `${realm}: ${call}`);
        assert.equal(p.ran, 0);
    }
});

test("a grouping function that answers a symbol asks, and once the call has ended a conversion is an ordinary one", async () => {
    // The dialect has no `Symbol`, so the key is one the script is given.
    for (const realm of REALMS) await assert.rejects(withPage("return Object.groupBy([1, 2], () => p)", Symbol("k"), realm), (e) => e instanceof NotInDialect && /^Object\.groupBy with a symbol key/.test(e.message), realm);
    await same([
        "Object.groupBy([1], () => 'k'); const o = { valueOf: () => ({}), toString: () => '7' }; return [+o, `${o}`, o + 1, [2, 1].map((x) => x)]",
        "Object.groupBy([1], () => ({ toString: () => 'k' })); return Object.entries({ a: 1 }).map(([k]) => ({ k }))",
        "const o = { toString: () => ({}), valueOf: () => 3 }; const g = Object.groupBy([1], () => o); return [g, `${o}`, [1].map(() => ({ a: 1 }))]",
    ]);
});

test("what each of these does for an element, a name, a group or a case is charged", async () => {
    const spent = async (js) => { const meter = newCellMeter(); await evalReadonly(`${js}\nreturn 1`, null, {}, undefined, { realm: "worker", meter }); return meter.steps.used; };
    const n = 4000, list = `const a = Array.from({ length: ${n} }, (_, i) => i); const f = (x) => 'k'`;
    const named = `const o = Object.fromEntries(Array.from({ length: ${n} }, (_, i) => ['k' + i, i]))`;
    const grouped = (by) => `${list}; Object.groupBy(a, (x) => ${by})`;
    const key = (len) => `const k = 'x'.repeat(${len}); Object.groupBy([1, 2, 3, 4], () => k)`;
    const literals = Array.from({ length: 400 }, (_, i) => i);
    const less = [];
    // What the first script spends over the second, which does the rest of the same work.
    for (const [what, more, base, least] of [
        ["an element of the grouped list", `${list}; Object.groupBy(a, f)`, `${list}; a.map(f)`, n / HOST_NAMED_ELEMENTS_PER_STEP - n / HOST_COPY_ELEMENTS_PER_STEP],
        ["a group", grouped(`x % ${n}`), grouped("x % 1"), n - 1],
        ["a long key, each time it is made", key(640_000), key(64), 4 * 640_000 / HOST_SCAN_CHARS_PER_STEP],
        ["a name of a spread", `${named}; const c = { ...o }`, named, n],
        ["a name of a rest pattern", `${named}; const { k0, ...c } = o`, named, n],
        ["a case tried", `switch (-1) { ${literals.map((i) => `case ${i}:`).join(" ")} }`, `[${literals}]`, literals.length],
    ]) {
        const over = await spent(more) - await spent(base);
        if (over < least) less.push(`${what}: ${over}, not ${least}`);
    }
    assert.deepEqual(less, []);
});

test("a sort with no comparator converts its items as JavaScript converts them, or asks", async () => {
    for (const m of ["sort", "toSorted"]) for (const o of Object.values(CONVERSIONS)) assert.equal(await disagreement(said(`const o = ${o}; return ['b', o, '-2', 'a'].${m}().map((x) => x === o ? 'o' : x)`)), null, `${m}: ${o}`);
});

// --- in a policy ---

const SWITCH = "not allowed in a policy: `switch` is for scripts, not policies; write `if` and `else`, and answer with `return`";
test("a policy holding a `switch` is broken when parsed, and is told of the `switch` before its `break`", () => {
    for (const src of ["(c) => { switch (c.tool) { case 'exec': return 'allow'; } }", "(c) => { if (false) { switch (1) { case 1: break; } } return 'allow'; }"])
        assert.equal(evalPolicy(src, { tool: "exec" }, "allow").broken, SWITCH, src);
    assert.doesNotThrow(() => readPolicy("(c) => { switch (c.tool) { case 'exec': return 'allow'; } }"));
});

test("a policy reads the bit operators, a rest, `Object.groupBy` and `toSorted`, and converts no call's list of objects", () => {
    const facts = { tool: "exec", flags: 6, names: ["b", "a"] };
    for (const src of ["(c) => (c.flags & 2) === 2", "(c) => ~~c.flags === 6", "(c) => { const { tool, ...rest } = c; return rest.flags === 6 }", "({ tool, ...rest }) => rest.flags === 6",
        "(c) => Object.groupBy(c.names, (n) => n).a.length === 1", "(c) => c.names.toSorted()[0] === 'a'"])
        assert.deepEqual(evalPolicy(src, facts, "allow"), { decision: "allow" }, src);
    for (const src of ["(c) => (c & 1) === 0", "(c) => (c.names & 1) === 0 && (c & c.names) === 0"]) assert.match(evalPolicy(src, facts, "allow").broken, /^not allowed in a policy: /, src);
});

test("in a policy a rest reads what a spread of the call reads: no credential by name, and no time", () => {
    const facts = { host: "a.com", credential: "none" }, now = "2026-06-30T12:00:00Z";
    const read = (src) => { const { readCredential, readNow, broken } = evalPolicy(src, facts, "allow", { now }); assert.equal(broken, undefined, src); return [readCredential, readNow]; };
    const spread = read("(c) => { const o = { ...c }; return o.host === 'a.com' }");
    assert.equal(spread[0], undefined);
    for (const src of ["(c) => { const { ...o } = c; return o.host === 'a.com' }", "({ ...o }) => o.host === 'a.com'", "(c) => { const { host, ...o } = c; return host === 'a.com' }"]) assert.deepEqual(read(src), spread, src);
    for (const src of ["(c) => Object.assign({}, c).host === 'a.com'", "(c) => Object.assign({ n: 1 }, { m: 2 }, c).host === 'a.com'"]) assert.equal(read(src)[0], undefined, src);
    assert.equal(read("(c) => { const { credential, ...o } = c; return o.host === 'a.com' }")[0], true, "control: one the pattern names is read by name");
    assert.equal(read("(c) => { const named = c.credential === 'none'; return Object.assign({}, c).host === 'a.com' && named }")[0], true, "control: an assign does not take back a read by name");
});

test("in a policy, after a rest or a spread of the call, the scan for the times a rule names counts a key computed at run time as another read of the time", () => {
    for (const src of ["(c) => { const o = { ...c }; return o[c.host] === 1 }", "(c) => { const { ...o } = c; return o[c.host] === 1 }", "({ host, ...o }) => o[host] === 1"]) assert.equal(clockScan(src).other, true, src);
    for (const src of ["(c) => { const o = { a: 1 }; return o[c.host] === 1 }", "({ host }) => { const o = { a: 1 }; return o[host] === 1 }", "({ host, ...o }) => o.host === host"]) assert.equal(clockScan(src).other, false, `control: ${src}`);
});
