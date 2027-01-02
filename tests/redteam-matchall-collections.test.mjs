// redteam-matchall-collections.test.mjs — the red-team pass for the admission that lets Array.from, new Set,
// new Map and Object.groupBy walk a `matchAll` iterator the script's own call made (docs/dev/readonly-exec.md):
// a page's own regex as the pattern, a page function as the mapper or the groupBy callback, a String object as the
// receiver, an iterator of another realm, and the iterator changed or the run stopped while the mapper runs.

import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { evalReadonly, NotInDialect } from "../src/readonly-exec.ts";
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

// Each take over the matches of /([a-z])(\d)/g on "a1b2": three elements per match, so new Map reads a pair.
const TAKES = {
    "Array.from": `Array.from(it)`,
    "Array.from with a mapper": `Array.from(it, (m) => m[0])`,
    "new Set": `[...new Set(it)]`,
    "new Map": `[...new Map(it)]`,
    "Object.groupBy": `Object.groupBy(it, (m) => m[1])`,
};
const MATCHES = `"a1b2".matchAll(/([a-z])(\\d)/g)`;

// --- the admission: the script's own matchAll iterator ---

test("the script's own matchAll iterator is walked once by each take, answering as the engine does", async () => {
    for (const take of Object.values(TAKES)) await same(`const it = ${MATCHES}; const out = ${take}; return [out, [...it].length];`);
});

test("a matchAll iterator the page holds is refused by every take and keeps its place", async () => {
    const other = new JSDOM("<p>x</p>", { runScripts: "outside-only" }).window;
    for (const held of [() => "a1b2".matchAll(/([a-z])(\d)/g), () => other.eval('"a1b2".matchAll(/([a-z])(\\d)/g)')])
        for (const [name, take] of Object.entries(TAKES)) {
            const doc = page(); doc.it = held();
            await assert.rejects(dialect(`const it = document.it; return ${take}`, doc), (e) => readonlyRefused(e), `${name}: a page-held iterator`);
            assert.equal([...doc.it].length, 2, `${name}: the page-held iterator keeps its place`);
        }
});

// --- a page's own regex as the pattern ---

test("pin: a page regex's own source, flags and constructor getters and its species constructor run during matchAll", async () => {
    // pin: an accepted read (docs/dev/readonly-exec.md, threat question 5: "what a search calls on a page's regex:
    // its exec, its Symbol.match and the like"; Known gaps: source and flags are read through the page's getters).
    const doc = page(), ran = [];
    const re = /[a-z]/g;
    Object.defineProperty(re, "source", { get() { ran.push("source"); return "[a-z]"; } });
    Object.defineProperty(re, "flags", { get() { ran.push("flags"); return "g"; } });
    Object.defineProperty(re, "constructor", { get() { ran.push("constructor"); return RegExp; } });
    doc.re = re;
    assert.deepEqual(plain(await dialect(`return Array.from("a1b2".matchAll(document.re), (m) => m[0])`, doc)), ["a", "b"]);
    for (const k of ["source", "flags", "constructor"]) assert.ok(ran.includes(k), `${k} getter ran`);
    // pin: a species constructor runs too, and the object it answers is walked through the own exec it carries.
    const doc2 = page(), ran2 = [];
    class R extends RegExp {
        static get [Symbol.species]() { ran2.push("species"); return function () { return { exec() { ran2.push("exec"); return null }, global: true, unicode: false, lastIndex: 0 }; }; }
    }
    doc2.re = new R("a", "g");
    assert.deepEqual(plain(await dialect(`return Array.from("aa".matchAll(document.re), (m) => m[0])`, doc2)), []);
    assert.deepEqual(ran2, ["species", "exec"], "the species ran once, and the walk called the exec it answered");
});

test("matchAll on a page regex calls neither its own exec nor its own Symbol.match, and its own Symbol.matchAll once", async () => {
    const doc = page(), ran = [];
    const re = /[a-z]/g;
    re.exec = function (s) { ran.push("exec"); return RegExp.prototype.exec.call(this, s); };
    re[Symbol.match] = function () { ran.push("match"); return null; };
    doc.re = re;
    assert.deepEqual(plain(await dialect(`return Array.from("a1b2".matchAll(document.re), (m) => m[0])`, doc)), ["a", "b"]);
    assert.deepEqual(ran, [], "matchAll works on a copy of the regex, which carries no own exec, and reads no Symbol.match");
    const doc2 = page(), ran2 = [];
    const re2 = /x/g;
    re2[Symbol.matchAll] = function () { ran2.push("matchAll"); return { next: () => ({ done: true }) }; };
    doc2.re = re2;
    assert.equal(await dialect(`return typeof "a".matchAll(document.re)`, doc2), "object");
    assert.deepEqual(ran2, ["matchAll"], "the search calls the page's own Symbol.matchAll (point 5), once");
});

test("what a page's own Symbol.matchAll answers that is no iterator of this realm: refused, and no next or Symbol.iterator of the page's runs", async () => {
    const runs = [];
    const make = (answer) => { const doc = page(); const re = /x/g; re[Symbol.matchAll] = () => answer; doc.re = re; return doc; };
    const plainNext = { next() { runs.push("next"); return { done: true }; } };
    await assert.rejects(dialect(`return Array.from("a".matchAll(document.re))`, make(plainNext)), (e) => readonlyRefused(e), "an array-like with no length");
    const iterable = { [Symbol.iterator]() { runs.push("iterator"); return [1][Symbol.iterator](); } };
    await assert.rejects(dialect(`return Array.from("a".matchAll(document.re))`, make(iterable)), (e) => readonlyRefused(e));
    await assert.rejects(dialect(`return Array.from("a".matchAll(document.re))`, make({ 0: "p", 1: "q", length: 2 })), (e) => readonlyRefused(e), "an array-like read by its length");
    assert.deepEqual(runs, [], "the page's next and Symbol.iterator were never called");
});

// guards: docs/dev/readonly-exec.md, threat question 5: "The collection constructors, Array.from and Object.fromEntries take no iterator from a page."
test("a page regex's own Symbol.matchAll cannot hand an iterator the page holds to a take", async () => {
    const seen = [];
    for (const [name, take] of Object.entries(TAKES)) {
        const doc = page();
        doc.it = "a1b2".matchAll(/([a-z])(\d)/g);
        const re = /x/g;
        re[Symbol.matchAll] = () => doc.it;
        doc.re = re;
        const refused = await dialect(`const it = "x".matchAll(document.re); return ${take}`, doc).then(() => false, (e) => readonlyRefused(e));
        seen.push([name, refused, [...doc.it].length]);
    }
    assert.deepEqual(seen, Object.keys(TAKES).map((n) => [n, true, 2]), "each take must refuse an iterator the page holds, handed back by the page's own Symbol.matchAll, and leave it unconsumed");
});

test("the object a page's own Symbol.matchAll answers stays the page's: the script cannot write into it", async () => {
    const doc = page(); doc.obj = { a: 1 };
    const re = /x/g; re[Symbol.matchAll] = () => doc.obj; doc.re = re;
    const wrote = await dialect(`const o = "s".matchAll(document.re); o.a = 99; return o.a`, doc).then((v) => ["ok", v], (e) => ["refused", readonlyRefused(e)]);
    assert.deepEqual([wrote, doc.obj], [["refused", true], { a: 1 }], "an assignment into the page's object must be refused, and leave the object unchanged");
    const assigned = await dialect(`const o = "s".matchAll(document.re); Object.assign(o, { z: 1 }); return 1`, doc).then((v) => ["ok", v], (e) => ["refused", readonlyRefused(e)]);
    assert.deepEqual([assigned, doc.obj], [["refused", true], { a: 1 }], "Object.assign into the page's object must be refused, and leave the object unchanged");
});

// guards: docs/dev/readonly-exec.md, threat question 5: "a call that hands back an iterator it did not build returns it as it is, never walked"
test("spread, for…of and destructuring refuse a page-held iterator answered by a page regex's own Symbol.matchAll, and it keeps its place", async () => {
    const walks = {
        spread: `return [...it]`,
        "for…of": `const out = []; for (const m of it) out.push(m[0]); return out`,
        destructuring: `const [a] = it; return a`,
    };
    const seen = [];
    for (const [name, walk] of Object.entries(walks)) {
        const doc = page();
        doc.it = "a1b2".matchAll(/([a-z])(\d)/g);
        const re = /x/g;
        re[Symbol.matchAll] = () => doc.it;
        doc.re = re;
        const refused = await dialect(`const it = "x".matchAll(document.re); ${walk}`, doc).then(() => false, (e) => readonlyRefused(e));
        seen.push([name, refused, [...doc.it].length]);
    }
    assert.deepEqual(seen, Object.keys(walks).map((n) => [n, true, 2]), "each walk must refuse an iterator the page holds, handed back by the page's own Symbol.matchAll, and leave it unconsumed");
});

// guards: docs/dev/readonly-exec.md: Array.from's first argument is judged by the collection rule "plus a DOM collection or a script-built array-like"
test("Array.from does not read a plain page object answered by a page's own Symbol.matchAll as a script-built array-like", async () => {
    const make = (answer) => { const doc = page(); doc.obj = answer; const re = /x/g; re[Symbol.matchAll] = () => doc.obj; doc.re = re; return doc; };
    await assert.rejects(dialect(`return Array.from("a".matchAll(document.re))`, make({ 0: "p", 1: "q", length: 2 })), (e) => readonlyRefused(e), "a page array-like with a length");
    await assert.rejects(dialect(`return Array.from("a".matchAll(document.re))`, make({ next() { return { done: true }; } })), (e) => readonlyRefused(e), "a page object with a next");
    assert.deepEqual(plain(await dialect(`const o = { 0: "p", 1: "q", length: 2 }; return Array.from(o)`)), ["p", "q"], "control: the script's own array-like is read by its length");
});

// --- a page function as the mapper or the groupBy callback ---

test("a page function offered as the mapper or the groupBy callback is refused and never runs", async () => {
    const doc = page(), ran = [];
    const fn = (m) => { ran.push("called"); return m[0]; };
    doc.fn = fn; doc.arr = [fn]; doc.obj = { fn };
    Object.defineProperty(doc, "getfn", { get() { ran.push("get"); return fn; } });
    doc.bound = [].map.bind([1]);
    doc.str = new JSDOM("", { runScripts: "outside-only" }).window.String;
    for (const call of ["Array.from(it, document.fn)", "Array.from(it, document.arr[0])", "Array.from(it, document.obj.fn)", "Array.from(it, document.bound)", "Array.from(it, document.str)",
        "Object.groupBy(it, document.fn)", "Object.groupBy(it, document.arr[0])", "Object.groupBy(it, document.obj.fn)", "Object.groupBy(it, document.str)"])
        await assert.rejects(dialect(`const it = ${MATCHES}; return ${call}`, doc), (e) => readonlyRefused(e), call);
    assert.deepEqual(ran, [], "no page function ran");
    await assert.rejects(dialect(`const it = ${MATCHES}; return Array.from(it, document.getfn)`, doc), (e) => readonlyRefused(e));
    assert.deepEqual(ran, ["get"], "reading the property ran its getter; the function it answered was never called");
});

test("pin: a coercing intrinsic callback over a matchAll iterator is refused before any match is coerced", async () => {
    // pin: onlyOurFunctions refuses a coercing intrinsic (String, Number) when the receiver's argument is no array
    // yet, as for an Array or Set iterator; the same callback over a list runs.
    for (const cb of ["String", "Number"])
        await assert.rejects(dialect(`const it = ${MATCHES}; return Array.from(it, ${cb})`), (e) => e instanceof NotInDialect && readonlyRefused(e) && /which coerces/.test(e.message), cb);
    assert.deepEqual(plain(await dialect(`return Array.from([["a"]], String)`)), ["a"], "control: a list takes the same callback");
});

test("groupBy's callback answer that is a page object is refused, and its toString and valueOf never run", async () => {
    const doc = page(), ran = [];
    doc.key = { toString() { ran.push("toString"); return "k"; }, valueOf() { ran.push("valueOf"); return 1; } };
    await assert.rejects(dialect(`const it = ${MATCHES}; return Object.groupBy(it, (m) => document.key)`, doc), (e) => readonlyRefused(e));
    assert.deepEqual(ran, [], "the page object's conversion ran");
});

test("a mapper's answer that is a page object is stored as it is, with no toString run", async () => {
    const doc = page(), ran = [];
    doc.k = { toString() { ran.push("toString"); return "k"; } };
    assert.deepEqual(plain(await dialect(`const out = Array.from("a1".matchAll(/[a-z]/g), () => document.k); return [out.length, out[0] === document.k]`, doc)), [1, true]);
    assert.deepEqual(ran, []);
});

// --- a String object as the receiver ---

test("a String object receiver is its primitive: its own toString, valueOf and matchAll never run", async () => {
    const doc = page(), ran = [];
    const so = new String("a1b2");
    so.toString = () => { ran.push("toString"); return "X"; };
    so.valueOf = () => { ran.push("valueOf"); return "X"; };
    so.matchAll = () => { ran.push("matchAll"); return [1].values(); };
    doc.so = so;
    for (const [name, take] of Object.entries(TAKES)) {
        const theirs = await dialect(`const it = document.so.matchAll(/([a-z])(\\d)/g); return ${take}`, doc);
        const prim = await dialect(`const it = "a1b2".matchAll(/([a-z])(\\d)/g); return ${take}`);
        assert.deepEqual(plain(theirs), plain(prim), name);
    }
    assert.deepEqual(ran, [], "the String object's own conversion and matchAll were looked up");
});

test("a String object of another realm is read the same way, and the realm's patched String.prototype.matchAll is not called", async () => {
    const other = new JSDOM("<p>x</p>", { runScripts: "outside-only" }).window, doc = page();
    doc.so = other.eval('new String("a1b2")');
    other.eval(`globalThis.ran = []; String.prototype.matchAll = function () { globalThis.ran.push("matchAll"); return [1].values(); }; 1`);
    for (const [name, take] of Object.entries(TAKES)) {
        const theirs = await dialect(`const it = document.so.matchAll(/([a-z])(\\d)/g); return ${take}`, doc);
        const prim = await dialect(`const it = "a1b2".matchAll(/([a-z])(\\d)/g); return ${take}`);
        assert.deepEqual(plain(theirs), plain(prim), name);
    }
    assert.deepEqual(other.eval("ran"), []);
});

test("a Proxy around a String object is refused as a receiver, and its own matchAll is never called", async () => {
    const called = [];
    const target = new String("a1");
    target.matchAll = () => { called.push("matchAll"); return [1].values(); };
    const proxy = new Proxy(target, { get(t, k) { return Reflect.get(t, k); } });
    const doc = page(); doc.so = proxy;
    await assert.rejects(dialect(`return Array.from(document.so.matchAll(/[a-z]/g), (m) => m[0])`, doc), (e) => readonlyRefused(e));
    assert.deepEqual(called, []);
});

// --- a matchAll iterator from another realm ---

test("a matchAll iterator another realm's own regex makes is the call's: the realm's patched next is never called", async () => {
    const other = new JSDOM("<p>x</p>", { runScripts: "outside-only" }).window, doc = page();
    doc.re = other.eval("/[a-z]/g");
    other.eval(`globalThis.ran = []; const p = Object.getPrototypeOf("".matchAll(/x/g)), was = p.next; p.next = function () { globalThis.ran.push("next"); return was.call(this); }; 1`);
    assert.deepEqual(plain(await dialect(`const it = "a1b2".matchAll(document.re); return [it.next().value[0], [...it].length, [...it].length]`, doc)), ["a", 1, 0]);
    for (const [name, take] of Object.entries(TAKES)) {
        const theirs = await dialect(`const it = "a1b2".matchAll(document.re); return ${take}`, doc);
        const ours = await dialect(`const it = "a1b2".matchAll(/[a-z]/g); return ${take}`);
        assert.deepEqual(plain(theirs), plain(ours), name);
    }
    assert.deepEqual(other.eval("ran"), [], "the other realm's patched next ran");
});

test("a page regex's own Symbol.matchAll cannot hand an iterator of another realm, held by the page, to a take", async () => {
    const other = new JSDOM("<p>x</p>", { runScripts: "outside-only" }).window;
    const seen = [];
    for (const [name, take] of Object.entries(TAKES)) {
        const doc = page();
        doc.it = other.eval('"a1b2".matchAll(/([a-z])(\\d)/g)');
        const re = /x/g;
        re[Symbol.matchAll] = () => doc.it;
        doc.re = re;
        const refused = await dialect(`const it = "x".matchAll(document.re); return ${take}`, doc).then(() => false, (e) => readonlyRefused(e));
        seen.push([name, refused, [...doc.it].length]);
    }
    assert.deepEqual(seen, Object.keys(TAKES).map((n) => [n, true, 2]), "each take must refuse an iterator of another realm the page holds, handed back by the page's own Symbol.matchAll, and leave it unconsumed");
});

// --- changed or stopped while the mapper runs ---

test("pin: a mapper that advances its own matchAll iterator sees the snapshot the take made, not the live walk", async () => {
    // pin: the takes drain a script's iterator into a list before the host calls the mapper (`taken`), as for an
    // Array or Set iterator; only for…of and spread walk it live.
    const src = `const it = "a1b2c3".matchAll(/[a-z]/g); const out = Array.from(it, (m) => { it.next(); return m[0] }); return [out, [...it].length];`;
    assert.deepEqual(plain(await new AsyncFunction(src)()), [["a", "c"], 0], "the engine's walk is live");
    assert.deepEqual(plain(await dialect(src)), [["a", "b", "c"], 0]);
    const list = `const it = ["a", "b", "c"].values(); const out = Array.from(it, (m) => { it.next(); return m }); return [out, [...it].length];`;
    assert.deepEqual(plain(await new AsyncFunction(list)()), [["a", "c"], 0]);
    assert.deepEqual(plain(await dialect(list)), [["a", "b", "c"], 0], "as for an Array iterator");
});

test("pin: a mapper that throws leaves the matchAll iterator drained, where the engine leaves the rest", async () => {
    // pin: the same snapshot as the row above, seen through an error the dialect's try/catch catches.
    const src = `const it = "a1b2".matchAll(/[a-z]/g); try { Array.from(it, (m) => JSON.parse("{")) } catch (e) { return [e.name, [...it].length] }`;
    assert.deepEqual(plain(await new AsyncFunction(src)()), ["SyntaxError", 1], "the engine used up one item");
    assert.deepEqual(plain(await dialect(src)), ["SyntaxError", 0]);
    const list = `const it = ["a", "b"].values(); try { Array.from(it, (m) => JSON.parse("{")) } catch (e) { return [e.name, [...it].length] }`;
    assert.deepEqual(plain(await new AsyncFunction(list)()), ["SyntaxError", 1]);
    assert.deepEqual(plain(await dialect(list)), ["SyntaxError", 0], "as for an Array iterator");
});

test("pin: a Stop raised while a synchronous mapper runs lands at the next yield, and a mapper cannot await to receive one", async () => {
    // pin: the dialect's Stop is checked between yields, and a host callback cannot yield: a synchronous mapper loop
    // already under way finishes, as an Array iterator's mapper does.
    const doc = page(), ctl = new AbortController(), seen = [];
    const r = await evalReadonly(`return Array.from("a1b2".matchAll(/[a-z]/g), (m) => { console.log(m[0]); return m[0] })`, doc, {}, undefined, { signal: ctl.signal, onLog: (l) => { seen.push(l); ctl.abort(); } });
    assert.deepEqual(plain(r.value), ["a", "b"]);
    assert.deepEqual(seen, ["a", "b"], "the rest of the mapper's items ran before the Stop was seen");
    assert.ok(ctl.signal.aborted);
    const ctl2 = new AbortController(), seen2 = [];
    const c = await evalReadonly(`return Array.from([1, 2].values(), (m) => { console.log(m); return m })`, page(), {}, undefined, { signal: ctl2.signal, onLog: (l) => { seen2.push(l); ctl2.abort(); } });
    assert.deepEqual([plain(c.value), seen2], [[1, 2], ["1", "2"]], "control: an Array iterator's mapper behaves the same");
    for (const cb of ["async (m) => { await ml.ps(m[0]); return m[0] }", "(m) => ml.ps(m[0])"])
        await assert.rejects(dialect(`return Array.from("a1".matchAll(/[a-z]/g), ${cb})`, page(), { ps: () => new Promise(() => {}) }), (e) => readonlyRefused(e) && /await is not supported inside a callback/.test(e.message), cb);
});

test("inside the mapper a write to a page container or object is refused, while the script's own array takes the write", async () => {
    const doc = page(); doc.arr = [1];
    await assert.rejects(dialect(`return Array.from("a1".matchAll(/[a-z]/g), (m) => { document.arr.push(2); return m[0] })`, doc), (e) => readonlyRefused(e));
    assert.deepEqual(doc.arr, [1], "the page's array changed");
    await assert.rejects(dialect(`return Array.from("a1".matchAll(/[a-z]/g), (m) => { document.x = 1; return m[0] })`, doc), (e) => readonlyRefused(e));
    assert.equal(doc.x, undefined);
    assert.deepEqual(plain(await dialect(`const mine = []; const out = Array.from("a1b2".matchAll(/[a-z]/g), (m) => { mine.push(m[0]); return m[0] }); return [out, mine]`)), [["a", "b"], ["a", "b"]]);
});
