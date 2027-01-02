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

// --- walked once: every position, every iterator ---

test("every walk of every iterator answers what the engine answers, and leaves what the engine leaves", async () => {
    let rows = 0, emptied = 0, left = 0;
    for (const make of Object.values(ITERATORS)) for (const code of Object.values(WALKS)) {
        const src = `const it = ${make}; let r; ${code}\n const after = [...it]; return { r, after, again: [...it] };`;
        // A match is an array with named fields, which JSON leaves out on both sides.
        const { after } = await same(src);
        rows++; if (after.length) left++; else emptied++;
    }
    assert.equal(rows, Object.keys(ITERATORS).length * Object.keys(WALKS).length);
    assert.ok(emptied > 0 && left > 0, `both outcomes are covered: ${emptied} used up, ${left} with items left`);
});

test("matchAll's iterator handed to what builds a collection: the groups are read, and the rest is left after a loop took some", async () => {
    await same(`return Array.from("a=1, b=2".matchAll(/(\\w)=(\\d)/g), (m) => [m[1], Number(m[2]), m.index]);`);
    await same(`return Array.from("a=1, b=2".matchAll(/(?<k>\\w)=(?<v>\\d)/g), (m) => m.groups.k + m.groups.v);`);
    await same(`const it = "a1b2c3".matchAll(/[a-z]/g); for (const m of it) break; return [Array.from(it, (m) => m[0]), Array.from(it).length];`);
    await same(`return [Array.from("abc".matchAll(/x/g)), new Set("abc".matchAll(/x/g)).size, Object.groupBy("abc".matchAll(/x/g), () => "k")];`);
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

test("a printed or returned iterator shows what it has left", async () => {
    const run = await evalReadonly(`const m = new Map([["a", 1], ["b", 2]]); console.log(m.keys()); console.log({ k: m.keys() }); const it = m.keys(); it.next(); console.log(it); return { m: m.values(), more: [1, 2].keys() };`, page(), {});
    assert.deepEqual(run.logs.map((l) => l.replace(/\s/g, "")), [`["a","b"]`, `{"k":["a","b"]}`, `["b"]`]);
    assert.deepEqual(run.value, { m: [1, 2], more: [0, 1] });
});

test("an ml member is given the list, as the page's own collections' iterators are", async () => {
    const seen = [];
    await dialect(`const s = new Set(["x", "y"]); await ml.capabilities(s.values()); await ml.capabilities({ s: s.values() });`, page(), { capabilities: (v) => { seen.push(v); return []; } });
    assert.deepEqual(plain(seen), [["x", "y"], { s: ["x", "y"] }]);
});

test("after it was shown an iterator goes on as the engine's does, and asks once the script wrote to its collection", async () => {
    const ml = { capabilities: () => [] };
    const USES = ["it.next().value", "[...it]", "Array.from(it)", "it", "{ it }", "(() => { for (const x of it) return x })()", "(() => { const [x] = it; return x })()", "await Promise.all(it)", "(() => { console.log(it); return 1 })()"];
    const MADE = { list: ["[1, 2, 3]", "a.values()"], keys: ["[1, 2, 3]", "a.keys()"], set: ["new Set([1, 2, 3])", "a.values()"], map: ["new Map([[1, 1], [2, 2], [3, 3]])", "a.entries()"] };
    const WRITES = { list: ["a.push(4)", "a[3] = 4", "a[0]++", "a.sort()", "a.pop()", "Object.assign(a, [7])"], keys: ["a.push(4)"], set: ["a.add(4)", "a.delete(3)", "a.clear()"], map: ["a.set(4, 4)", "a.set(3, 9)", "a.delete(3)"] };
    for (const show of ["console.log(it);", "console.log({ a: [it] });", "await ml.capabilities(it);"]) {
        for (const k of Object.keys(MADE)) for (const use of USES) {
            const made = `const other = [1]; const a = ${MADE[k][0]}; const it = ${MADE[k][1]}; it.next();`;
            const want = await dialect(`${made} return ${use}`, page(), ml);
            assert.deepEqual(plain(await dialect(`${made} ${show} other.push(2); ${show} return ${use}`, page(), ml)), plain(want), `${k}: ${show} ${use}`);
            for (const write of WRITES[k])
                await assert.rejects(dialect(`${made} ${show} ${write}; return ${use}`, page(), ml), (e) => e instanceof NotInDialect && readonlyRefused(e) && /after it was shown/.test(e.message), `${k}: ${show} ${write} ${use}`);
        }
        assert.deepEqual(await dialect(`const it = "a1b2".matchAll(/[a-z]/g); ${show} ${show} const first = it.next().value[0]; ${show} return [first, [...it].length, [...it].length]`, page(), ml), ["a", 1, 0]);
    }
    for (const src of ["const a = [1]; const it = a.values(); console.log(it); a.push(2); return [...it]", "const m = new Map([[1, 1], [2, 2]]); const it = m.keys(); console.log({ it }); m.delete(2); return [...it]",
        // Shown while the write is under way: in its own right-hand side, its argument, its comparator.
        "const a = [1]; const it = a.values(); a[1] = (() => { console.log(it); return 2 })(); return [...it]",
        "const a = [1]; const it = a.values(); a.push((() => { console.log(it); return 2 })()); return [...it]",
        "const a = [2, 1]; const it = a.values(); a.sort((x, y) => { console.log(it); return x - y }); return [...it]"])
        await assert.rejects(dialect(src), (e) => readonlyRefused(e) && /after it was shown/.test(e.message), src);
    for (const src of ["const a = [1]; const it = a.values(); a.push(2); return [...it]", "const m = new Map([[1, 1], [2, 2]]); const it = m.keys(); m.delete(2); return [...it]"]) await same(src);
});

// pin: a stated limit, not a goal: a change the page makes to its own collection between a showing and a later use is not seen.
test("a page's collection the page itself changes after the showing: a later use gives the items that were listed, and does not ask", async () => {
    for (const [make, it, want] of [[() => [1, 2], "document.c.values()", [1, 2]], [() => new Set([1, 2]), "document.c.values()", [1, 2]], [() => new Map([[1, 1], [2, 2]]), "document.c.keys()", [1, 2]]]) {
        const doc = page(); doc.c = make();
        const ps = () => { const c = doc.c; if (Array.isArray(c)) c.push(3); else if (c instanceof Set) c.add(3); else c.set(3, 3); return []; };
        assert.deepEqual(plain(await dialect(`const it = ${it}; console.log(it); await ml.ps(); return [...it]`, doc, { ps })), want);
        assert.equal(Array.isArray(doc.c) ? doc.c.length : doc.c.size, 3, "the page did change it");
    }
});

test("an iterator is listed wherever it stands: in another's items, however deep, however many, and in a list that holds itself", async () => {
    for (const [src, want] of [
        ["return [['a'].values()].values()", [["a"]]],
        ["return new Map([[1, ['a'].values()]]).values()", [["a"]]],
        ["return [['a'].values()]", [["a"]]],
        ["return [[[['a'].values()].values()].values()].values()", [[[["a"]]]]],
    ]) assert.deepEqual(plain(await dialect(src)), want, src);
    const many = await dialect("return Array.from({ length: 9000 }, () => ({ c: ['a'].values() }))");
    assert.equal(many.length, 9000);
    assert.ok(many.every((r) => Array.isArray(r.c) && r.c[0] === "a"), "every row past 20,000 values too");
    let deep = await dialect("let o = ['a'].values(); for (let i = 0; i < 300; i++) o = { o }; return o");
    for (let i = 0; i < 300; i++) deep = deep.o;
    assert.deepEqual(plain(deep), ["a"]);
    const self = await dialect("const a = [1]; a.push(a, ['x'].values()); return a");
    assert.equal(self[1], self, "the copy holds the copy");
    assert.deepEqual(plain(self[2]), ["x"]);
    const twice = await dialect("const row = { c: ['x'].values() }, rest = [1]; return [row, row, rest]");
    assert.equal(twice[0], twice[1], "one object in two places stays one");
    assert.deepEqual(plain(await dialect("const row = { c: ['x'].values() }; return [{ row }, { row }]")), [{ row: { c: ["x"] } }, { row: { c: ["x"] } }], "one object two others hold is listed in both");
});

test("showing looks at no property of an object the script did not build, and its walk is charged", async () => {
    const doc = page(); let read = 0;
    doc.theirs = { get secret() { read++; return 1; } };
    const run = await evalReadonly("const it = ['a'].values(); return { it, held: [document.theirs].values(), direct: document.theirs }", doc, {});
    assert.equal(read, 0, "the page's getter was not run by the showing");
    assert.equal(run.value.held[0], doc.theirs);
    await assert.rejects(dialect("const rows = []; for (let i = 0; i < 1000; i++) rows.push({ i }); const it = [1].values(); for (let i = 0; i < 60; i++) console.log(rows, [1].values()); return 1", page(), {}, { stepBudget: 50_000 }), (e) => e instanceof ResourceStop);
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
    const prints = (n, stepBudget) => { const doc = page(); doc.m = big; return dialect(`const it = document.m.keys(); ${"console.log(document.m.keys()); ".repeat(n)}return 1`, doc, {}, { stepBudget }); };
    // Ten prints of 200000 keys are 2 million parts; the calls alone are some tens of steps.
    await assert.rejects(prints(10, 15_000), (e) => e instanceof ResourceStop);
    assert.equal(await prints(0, 15_000), 1, "control: making it costs nothing like that");
});

test("CAPS: an iterator over more than a collection may hold is stopped by each walk that makes a list of it", async () => {
    // The page's list, since the script may not build one so long.
    const doc = page(); doc.big = Array(MAX_COLLECTION + 1);
    const walks = ["[...it]", "Array.from(it)", "new Set(it)", "it", "{ a: [it] }", "(() => { console.log(it); return 1 })()", "await Promise.all(it)", "(() => { const [...all] = it; return 1 })()", "(() => { const [a, ...rest] = it; return a })()"];
    for (const walk of walks) await assert.rejects(dialect(`const it = document.big.keys(); return ${walk}`, doc), (e) => e instanceof ResourceStop && e.kind === "collection", walk);
    assert.equal(await dialect(`const it = document.big.keys(); const [a, b] = it; return b + it.next().value`, doc), 3, "control: what takes a few of it runs");
});

test("CAPS and HALTS: matchAll's iterator given to Array.from, a Set, a Map or groupBy is held to the collection cap and the step budget", { timeout: 60000 }, async () => {
    const takes = ["Array.from(it)", "Array.from(it, (m) => m[0])", "new Set(it)", "new Map(it)", "Object.groupBy(it, (m) => m[0])"];
    for (const take of takes) {
        await assert.rejects(dialect(`const it = "a".repeat(${MAX_COLLECTION + 1}).matchAll(/a/g); ${take}; return 1`), (e) => e instanceof ResourceStop && e.kind === "collection", take);
        const src = `const s = "a".repeat(20000); for (let i = 0; i < 1000; i++) { const it = s.matchAll(/a/g); ${take} } return 1`;
        await assert.rejects(dialect(src, page(), {}, { stepBudget: 20_000 }), (e) => e instanceof ResourceStop && e.kind !== "collection", take);
    }
});

test("PAGE CODE: matchAll's iterator given to what builds a collection reaches no next or Symbol.iterator of the page's", async () => {
    const proto = Object.getPrototypeOf("".matchAll(/x/g)), root = Object.getPrototypeOf(Object.getPrototypeOf([].values())), ran = [];
    const was = Object.getOwnPropertyDescriptor(proto, "next"), self = Object.getOwnPropertyDescriptor(root, Symbol.iterator);
    const done = [];
    for (const take of ["Array.from(it)", "Array.from(it, (m) => m[0])", "new Set(it)", "new Map(it)", "Object.groupBy(it, (m) => m[0])", "[...it]"]) {
        Object.defineProperty(proto, "next", { ...was, value() { ran.push("next"); return was.value.call(this); } });
        Object.defineProperty(root, Symbol.iterator, { ...self, value() { if (Object.getPrototypeOf(this) === proto) ran.push("iterator"); return this; } });
        // A survey that waits for nothing has run to its end when the call returns, so the patches are off before any other code.
        try { done.push([take, dialect(`const it = "a1b2".matchAll(/([a-z])(\\d)/g); ${take}; return [...it].length`)]); }
        finally { Object.defineProperty(proto, "next", was); Object.defineProperty(root, Symbol.iterator, self); }
    }
    for (const [take, answer] of done) assert.equal(await answer, 0, `${take} used it up`);
    assert.deepEqual(ran, []);
});

test("a matchAll iterator the PAGE holds is refused by each of them, and keeps its place", async () => {
    for (const take of ["Array.from(document.it)", "new Set(document.it)", "new Map(document.it)", "Object.groupBy(document.it, () => 1)", "Array.from([document.it].at(0))"]) {
        const doc = page(); doc.it = "a1b2".matchAll(/[a-z]/g);
        await assert.rejects(dialect(take, doc), (e) => readonlyRefused(e), take);
        assert.equal([...doc.it].length, 2, `${take}: nothing was taken`);
    }
});

test("an iterator that a replaced String.prototype.matchAll answers is never walked: every take asks, and it keeps its place", async () => {
    const native = String.prototype.matchAll;
    for (const take of ["[...it]", "Array.from(it)", "new Set(it)", "new Map(it)", "Object.groupBy(it, () => 'k')", "(() => { for (const x of it) return x })()"]) {
        const held = native.call("a1b2", /([a-z])(\d)/g);
        let run;
        // The dialect reads the method before its first await, so the replacement is in place for the call alone.
        String.prototype.matchAll = () => held;
        try { run = dialect(`const it = "xx".matchAll(/x/g); return ${take}`).then(() => null, (e) => e); }
        finally { String.prototype.matchAll = native; }
        const e = await run;
        assert.ok(e && readonlyRefused(e), `${take}: ${e}`);
        assert.equal([...held].length, 2, take);
    }
});

test("matchAll answers as the engine does for every kind of pattern, and for a regex of the page or of a frame", async () => {
    for (const p of ["/b/g", "'b'", "'.'", "undefined", "null", "", "1", "new RegExp('B', 'gi')", "/(?:)/g"]) await same(`return [..."abc1null".matchAll(${p})].map((m) => [m[0], m.index]);`);
    for (const p of ["/b/", "new RegExp('b')"]) await assert.rejects(dialect(`return "abc".matchAll(${p})`), (e) => !readonlyRefused(e) && /non-global/.test(e.message), p);
    const doc = page(), frame = new JSDOM("<p>x</p>", { runScripts: "outside-only" }).window;
    class Sub extends RegExp {}
    for (const re of [/b/g, new Sub("b", "g"), frame.eval("/b/g")]) { doc.re = re; assert.equal(await dialect(`return [..."abcb".matchAll(document.re)].length`, doc), 2); assert.equal(re.lastIndex, 0); }
    doc.re = Object.assign(/b/g, { lastIndex: 2 });
    assert.deepEqual([await dialect(`return [..."abcb".matchAll(document.re)].map((m) => m.index)`, doc), doc.re.lastIndex], [[3], 2], "it starts where the regex stands, and leaves it there");
});

test("a matcher that answers two ways is judged by the one that ran: a getter that gives the engine's once, then the page's", async () => {
    const native = RegExp.prototype[Symbol.matchAll];
    for (const first of [true, false]) {
        const doc = page(), held = "a1b2".matchAll(/[a-z]/g); let reads = 0;
        doc.re = Object.defineProperty(/x/g, Symbol.matchAll, { get() { return (reads++ === 0) === first ? native : () => held; } });
        const ran = await dialect(`return [..."xx".matchAll(document.re)].length`, doc).then((n) => n, (e) => { assert.ok(readonlyRefused(e), String(e)); return "asked"; });
        assert.deepEqual([ran, reads, [...held].length], [first ? 2 : "asked", 1, 2]);
    }
    for (const text of ["function [Symbol.matchAll]() { [native code] }"]) {
        const doc = page(), held = "a1b2".matchAll(/[a-z]/g), fake = Object.assign(() => held, { toString: () => text });
        Object.defineProperty(fake, "name", { value: "[Symbol.matchAll]" });
        for (const own of [fake, fake.bind(null), new Proxy(fake, {}), new Proxy(native, { apply: () => held })]) {
            doc.re = Object.assign(/x/g, { [Symbol.matchAll]: own });
            await assert.rejects(dialect(`return [..."xx".matchAll(document.re)]`, doc), (e) => readonlyRefused(e));
        }
        assert.equal([...held].length, 2);
    }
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

test("ANOTHER REALM: an iterator of a frame's Map, Set or list is the script's, walked once from where it stands", async () => {
    const other = new JSDOM("<p>x</p>", { runScripts: "outside-only" }).window, doc = page();
    doc.m = other.eval("new Map([['a', 1], ['b', 2], ['c', 3]])"); doc.s = other.eval("new Set(['a', 'b', 'c'])"); doc.l = other.eval("['a', 'b', 'c']");
    for (const it of ["document.m.keys()", "document.s.values()", "document.l.values()"])
        assert.deepEqual(plain(await dialect(`const it = ${it}; const first = it.next().value; return [first, [...it], [...it]]`, doc)), ["a", ["b", "c"], []], it);
});

test("an iterator the script did not make is refused by every walk, and keeps its place", async () => {
    for (const walk of [`[...document.it]`, `for (const x of document.it) break`, `const [a] = document.it`, `await Promise.all(document.it)`, `Array.from(document.it)`, `new Set(document.it)`, `Object.fromEntries(document.it)`, `document.it.next()`, `[document.it].at(0).next()`]) {
        const doc = page(); doc.it = [["a", 1], ["b", 2]].values();
        await assert.rejects(dialect(walk, doc), (e) => readonlyRefused(e), walk);
        assert.equal([...doc.it].length, 2, `${walk}: nothing was taken`);
    }
});
