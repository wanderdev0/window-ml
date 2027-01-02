"use strict";
// readonly-iterators.test.mjs — an Array, Set or Map iterator a script made is used up by walking it, as in JavaScript
// (docs/dev/readonly-exec.md): every position that walks, against every iterator, each answer compared with the engine's own.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { evalReadonly, NotInDialect, ResourceStop } from "../src/readonly-exec.ts";
import { METHODS_BY_KIND } from "../src/readonly-exec/policy.ts";
import { MAX_COLLECTION } from "../src/readonly-exec/limits.ts";
import { Stopped } from "../src/readonly-exec.ts";
import { readonlyRefused } from "../src/agent/approval.ts";

const AsyncFunction = (async () => {}).constructor;
const page = (html = "<p class='a b'>x</p>") => new JSDOM(`<!doctype html><body>${html}</body>`).window.document;
const dialect = async (src, doc = page(), ml = {}, opts) => (await evalReadonly(src, doc, ml, undefined, opts)).value;
const plain = (v) => JSON.parse(JSON.stringify(v ?? null));
/** What the script answers in the dialect, held against the engine running the same text. */
async function same(src) {
    const engine = plain(await new AsyncFunction(src)());
    assert.deepEqual(plain(await dialect(src)), engine, src);
    return engine;
}

// The items are pairs, so one table serves the positions that read pairs and those that do not.
const ITERATORS = {
    "array.values": `[["a", 1], ["b", 2], ["c", 3]].values()`,
    "array.entries": `["a", "b", "c"].entries()`,
    "set.values": `new Set([["a", 1], ["b", 2], ["c", 3]]).values()`,
    "set.keys": `new Set([["a", 1], ["b", 2], ["c", 3]]).keys()`,
    "map.entries": `new Map([["a", 1], ["b", 2], ["c", 3]]).entries()`,
    "map.keys": `new Map([[["a", 1], 1], [["b", 2], 2], [["c", 3], 3]]).keys()`,
    "map.values": `new Map([[1, ["a", 1]], [2, ["b", 2]], [3, ["c", 3]]]).values()`,
    "matchAll": `"a1b2c3".matchAll(/([a-c])(\\d)/g)`,
};
// Each leaves its answer in `r`; what the iterator has left is read after it.
const WALKS = {
    "a spread in a list": `r = [...it].length`,
    "a spread in a call": `r = Math.max(...[...it].map((x) => x.length))`,
    "for…of": `r = []; for (const x of it) r.push(x)`,
    "for…of left by break": `r = []; for (const x of it) { r.push(x); break }`,
    "for…of left by return": `const f = () => { for (const x of it) return x }; r = [f(), f()]`,
    "for…of with continue": `r = 0; for (const x of it) { if (x[0] === "b") continue; r++ }`,
    "for…of with a pattern": `r = []; for (const [k] of it) r.push(k)`,
    "destructuring one": `const [a] = it; r = a`,
    "destructuring past a hole": `const [, b] = it; r = b`,
    "destructuring with a rest": `const [a, ...rest] = it; r = [a, rest]`,
    "destructuring more than there are": `const [a, b, c, d, e] = it; r = [a, e === undefined]`,
    "Promise.all": `r = await Promise.all(it)`,
    "Promise.allSettled": `r = await Promise.allSettled(it)`,
    "Array.from": `r = Array.from(it)`,
    "Array.from with a callback": `r = Array.from(it, (x, i) => [i, x])`,
    "new Set": `r = [...new Set(it)]`,
    "new Map": `r = [...new Map([...it].map((x) => [String(x[0]), x[1]]))]`,
    "new Map of it": `r = [...new Map(it)]`,
    "Object.fromEntries": `r = Object.fromEntries(it)`,
    "Object.groupBy": `r = Object.groupBy(it, (x) => x[0] === "a" ? "first" : "rest")`,
};
// `matchAll`'s iterator is taken by none of these: the script is put to the person.
const MATCH_ALL_ASKS = new Set(["Array.from", "Array.from with a callback", "new Set", "new Map of it", "Object.groupBy"]);

// --- walked once: every position, every iterator ---

test("every walk of every iterator answers what the engine answers, and leaves what the engine leaves", async () => {
    let rows = 0, emptied = 0, left = 0, asked = 0;
    for (const [what, make] of Object.entries(ITERATORS)) for (const [walk, code] of Object.entries(WALKS)) {
        const src = `const it = ${make}; let r; ${code}\n const after = [...it]; return { r, after, again: [...it] };`;
        if (what === "matchAll" && MATCH_ALL_ASKS.has(walk)) { await assert.rejects(dialect(src), NotInDialect, `${what}: ${walk}`); asked++; continue; }
        // A match is an array with named fields, which JSON leaves out on both sides.
        const { after } = await same(src);
        rows++; if (after.length) left++; else emptied++;
    }
    assert.equal(asked, MATCH_ALL_ASKS.size);
    assert.equal(rows + asked, Object.keys(ITERATORS).length * Object.keys(WALKS).length);
    assert.ok(emptied > 0 && left > 0, `both outcomes are covered: ${emptied} used up, ${left} with items left`);
});

test("one iterator walked from two places goes on where the other stopped", async () => {
    await same(`const it = [1, 2, 3, 4, 5].values(); const a = []; for (const x of it) { a.push(x); for (const y of it) { a.push(-y); break } } return a;`);
    await same(`const it = new Set([1, 2, 3]).values(), same = it; const [a] = it; return [a, [...same], [...it]];`);
    await same(`const a = [1, 2]; const it = a.values(); a.push(3); return [...it];`);
    await same(`const m = new Map([[1, 2], [3, 4]]); const it = m.keys(); m.delete(1); return [...it];`);
});

test("loops over one iterator inside each other share its place, whatever each leaves", async () => {
    for (const make of Object.values(ITERATORS)) {
        await same(`const it = ${make}; const seen = []; for (const x of it) { for (const y of it) seen.push([x, y]); seen.push(x) } return [seen, [...it]];`);
        await same(`const it = ${make}; const seen = []; for (const x of it) { for (const y of it) { seen.push([x, y]); break } } return [seen, [...it]];`);
        await same(`const it = ${make}; const seen = []; for (const x of it) { const [y] = it; seen.push([x, y === undefined ? null : y]); } return seen;`);
    }
});

// --- what the iterator is ---

test("it.next() answers as the engine does, to the end and past it", async () => {
    for (const make of Object.values(ITERATORS))
        await same(`const it = ${make}; const out = [it.next()]; for (const x of it) { out.push(x); break } let n; while (!(n = it.next()).done) out.push(n.value); return [out, it.next(), [...it]];`);
});

test("an iterator is no array: Array.isArray, length, an index, a list method it does not have", async () => {
    for (const make of Object.values(ITERATORS)) {
        await same(`const it = ${make}; return [Array.isArray(it), typeof it, it.length === undefined, it[0] === undefined, [...it].length];`);
        await same(`const it = ${make}; try { it.join(",") } catch (e) { return [e.name, [...it].length] }`);
        await same(`const it = ${make}; return [Object.keys(it), { ...it }, [it].concat(it).length];`);
    }
});

test("a method the engine's iterators have and the dialect does not is put to the person", async () => {
    for (const of of ["[1, 2].values()", "new Map([[1, 2]]).keys()", "new Set([1]).values()"]) {
        await assert.rejects(dialect(`return ${of}.map((x) => x + 1)`), NotInDialect, of);
        assert.ok((await dialect(`return [...${of}].map((x) => x + 1)`)).length, `${of}: spread first, it runs`);
    }
    for (const m of ["map((x) => x)", "filter(() => true)", "toArray()", "take(1)", "drop(1)", "forEach((x) => x)", "reduce((a) => a)"])
        await assert.rejects(dialect(`return [1, 2].values().${m}`), NotInDialect, m);
});

test("every method of the dialect that answers an iterator answers one the walks know", async () => {
    const doc = page();
    doc.params = new URLSearchParams("a=1");
    const samples = { array: "[1]", set: "new Set([1])", map: "new Map([[1, 1]])", collection: 'document.querySelectorAll("p")', tokenlist: 'document.querySelector("p").classList', string: '"a1"', ObjectCtor: "Object", ArrayCtor: "Array" };
    const args = { matchAll: "/a/g", from: "[1]", of: "1" };
    const found = [], unlisted = [];
    for (const [kind, methods] of Object.entries(METHODS_BY_KIND)) for (const m of methods) {
        if (!["keys", "values", "entries", "matchAll"].includes(m)) continue;
        if (!samples[kind]) { unlisted.push(`${kind}.${m}`); continue; }
        const call = `${samples[kind]}.${m}(${args[m] ?? (kind === "ObjectCtor" ? "{ a: 1 }" : "")})`;
        assert.equal(await dialect(`const it = ${call}; let n = 0; for (const x of it) n++; return n >= 1 && (Array.isArray(it) || [...it].length === 0)`, doc), true, call);
        found.push(`${kind}.${m}`);
    }
    assert.deepEqual(unlisted, [], "a kind with an iterator this table does not list: give it a sample");
    assert.ok(found.length >= 16, found.join(" "));
});

test("what only looks like such an iterator is put to the person when it is walked", async () => {
    const doc = page();
    const fake = Object.create(Object.getPrototypeOf([].values()));
    doc.list = Object.assign([1, 2], { values: () => fake });
    for (const walk of ["[...document.list.values()]", "for (const x of document.list.values()) x", "const [a] = document.list.values()", "document.list.values().next()"])
        await assert.rejects(dialect(walk, doc), (e) => readonlyRefused(e) && /walked as one/.test(e.message), walk);
});

// --- shown: printed, returned, given to an ml member ---

test("a printed or returned iterator shows what it has left, and showing it uses nothing up", async () => {
    const run = await evalReadonly(`const it = new Map([["a", 1], ["b", 2]]).keys(); console.log(it); console.log({ k: it }); it.next(); console.log(it); const all = [...it]; return { all, it, more: [1, 2].keys() };`, page(), {});
    assert.deepEqual(run.logs.map((l) => l.replace(/\s/g, "")), [`["a","b"]`, `{"k":["a","b"]}`, `["b"]`]);
    assert.deepEqual(run.value, { all: ["b"], it: [], more: [0, 1] });
});

test("an ml member is given the list, as the page's own collections' iterators are", async () => {
    const seen = [];
    await dialect(`const it = new Set(["x", "y"]).values(); await ml.capabilities(it); await ml.capabilities(it);`, page(), { capabilities: (v) => { seen.push(v); return []; } });
    assert.deepEqual(seen, [["x", "y"], ["x", "y"]]);
});

test("the page's own lists: their iterators are walked once too", async () => {
    assert.deepEqual(await dialect(`const it = document.querySelectorAll("p").values(); const n = [...it].length; return [n, [...it].length];`), [1, 0]);
    assert.deepEqual(await dialect(`const it = document.querySelector("p").classList.values(); return [it.next().value, [...it], [...it]];`), ["a", ["b"], []]);
});

// --- adversarial: halting, the size caps, and a page's own code ---

test("HALTS: a loop over a list's iterator that grows the list ends at the step budget, and so does next() in a while", { timeout: 20000 }, async () => {
    for (const src of [`const a = [1]; for (const x of a.values()) a.push(x); return a.length`, `const s = new Set([0]); let n = 0; for (const x of s.values()) s.add(++n); return n`,
        `const a = [1]; const it = a.values(); while (!it.next().done) a.push(1); return 1`, `const m = new Map([[0, 0]]); let n = 0; for (const x of m.keys()) m.set(++n, 0); return n`])
        await assert.rejects(dialect(src, page(), {}, { stepBudget: 50_000 }), (e) => e instanceof ResourceStop, src);
});

test("STOP in the middle of a walk: the script's iterators go with it, and the same script run again walks from the first item", { timeout: 10000 }, async () => {
    const src = `const it = document.nums.values(); const got = []; for (const x of it) { got.push(x); console.log(x); await ml.ps(); } return got;`;
    const doc = page(), ctl = new AbortController(), seen = [];
    doc.nums = [1, 2, 3];
    await assert.rejects(evalReadonly(src, doc, { ps: () => new Promise(() => {}) }, undefined, { signal: ctl.signal, onLog: (l) => { seen.push(l); setTimeout(() => ctl.abort(), 20); } }), (e) => e instanceof Stopped);
    assert.deepEqual(seen, ["1"]);
    assert.deepEqual(await dialect(src, doc, { ps: async () => [] }), [1, 2, 3]);
});

test("PRINTED: a large Map's iterator is charged by its length, each time it is printed", async () => {
    const big = new Map(Array.from({ length: 200_000 }, (_, i) => [i, i]));
    const prints = (n, stepBudget) => { const doc = page(); doc.m = big; return dialect(`const it = document.m.keys(); ${"console.log(it); ".repeat(n)}return 1`, doc, {}, { stepBudget }); };
    // Ten prints of 200000 keys are 2 million parts; the calls alone are some tens of steps.
    await assert.rejects(prints(10, 15_000), (e) => e instanceof ResourceStop);
    assert.equal(await prints(0, 15_000), 1, "control: making it costs nothing like that");
});

test("CAPS: an iterator over more than a collection may hold is stopped by each walk that makes a list of it", async () => {
    // The page's list, since the script may not build one so long.
    const doc = page(); doc.big = Array(MAX_COLLECTION + 1);
    const walks = ["[...it]", "Array.from(it)", "new Set(it)", "it", "await Promise.all(it)", "(() => { const [...all] = it; return 1 })()", "(() => { const [a, ...rest] = it; return a })()"];
    for (const walk of walks) await assert.rejects(dialect(`const it = document.big.keys(); return ${walk}`, doc), (e) => e instanceof ResourceStop && e.kind === "collection", walk);
    assert.equal(await dialect(`const it = document.big.keys(); const [a, b] = it; return b + it.next().value`, doc), 3, "control: what takes a few of it runs");
});

test("CHARGED: walking an iterator to a list costs at least what copying the list does", async () => {
    const cost = async (src) => {
        let low = 0, high = 1 << 22;
        while (high - low > 50) {
            const mid = (low + high) >> 1;
            const ok = await dialect(src, page(), {}, { stepBudget: mid }).then(() => true, (e) => { assert.ok(e instanceof ResourceStop, String(e)); return false; });
            if (ok) high = mid; else low = mid;
        }
        return high;
    };
    const walk = (what) => cost(`const a = Array.from({ length: 20000 }); let n = 0; for (let i = 0; i < 40; i++) n += ${what}; return n`);
    const none = await walk("a.length"), copy = await walk("[...a].length"), iterator = await walk("[...a.values()].length");
    assert.ok(copy - none > 40 * 20000 / 1024, `control: a copy is charged: ${copy} against ${none}`);
    // The list is made from the iterator, then spread: the walk itself is charged a copy more.
    assert.ok(iterator - copy > 0.9 * 40 * 20000 / 128, `${iterator} against ${copy}`);
});

test("PAGE CODE: no walk reaches a next, a Symbol.iterator or a toStringTag the page put on the iterators' prototypes", async () => {
    const proto = Object.getPrototypeOf([].values()), root = Object.getPrototypeOf(proto);
    const run = (src, doc = page()) => {
        const ran = [], theirs = new WeakSet(), undo = [];
        const patch = (o, k, d) => { const was = Object.getOwnPropertyDescriptor(o, k); undo.push(() => was ? Object.defineProperty(o, k, was) : delete o[k]); Object.defineProperty(o, k, { configurable: true, ...d }); };
        // Only the script says `.values()`, so the iterators it makes are told apart from the host's own walks.
        const { values } = Array.prototype, { next } = proto, self = root[Symbol.iterator];
        patch(Array.prototype, "values", { value: function () { const it = values.call(this); theirs.add(it); return it; } });
        patch(proto, "next", { value: function () { if (theirs.has(this)) ran.push("next"); return next.call(this); } });
        patch(root, Symbol.iterator, { value: function () { if (theirs.has(this)) ran.push("iterator"); return self.call(this); } });
        patch(proto, Symbol.toStringTag, { get() { if (theirs.has(this)) ran.push("tag"); return "Array Iterator"; } });
        // A survey that waits for nothing has run to its end when the call returns, so the patches are off before any other code.
        try { return { done: dialect(src, doc), ran }; } finally { while (undo.length) undo.pop()(); }
    };
    let rows = 0;
    for (const [walk, code] of Object.entries(WALKS)) {
        if (walk.startsWith("Promise")) continue;   // it waits
        const { done, ran } = run(`const it = [["a", 1], ["b", 2], ["c", 3]].values(); let r; ${code}\n return [it.next(), ...it].length`);
        assert.ok(await done, walk);
        assert.deepEqual(ran, [], walk);
        rows++;
    }
    assert.ok(rows > 15);
    const control = (() => { const it = [1].values(); const was = proto.next, seen = []; Object.defineProperty(proto, "next", { configurable: true, writable: true, value() { seen.push(1); return was.call(this); } }); try { return [...it], seen; } finally { Object.defineProperty(proto, "next", { configurable: true, writable: true, value: was }); } })();
    assert.ok(control.length > 0, "control: a host walk does reach the patched next");
});

test("an iterator the script did not make is refused by every walk, and keeps its place", async () => {
    for (const walk of [`[...document.it]`, `for (const x of document.it) break`, `const [a] = document.it`, `await Promise.all(document.it)`, `Array.from(document.it)`, `new Set(document.it)`, `Object.fromEntries(document.it)`, `document.it.next()`, `[document.it].at(0).next()`]) {
        const doc = page(); doc.it = [["a", 1], ["b", 2]].values();
        await assert.rejects(dialect(walk, doc), (e) => readonlyRefused(e), walk);
        assert.equal([...doc.it].length, 2, `${walk}: nothing was taken`);
    }
});
