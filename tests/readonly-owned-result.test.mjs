// readonly-owned-result.test.mjs — a script that was not asked about changes only what it built.
//
// The result of an admitted call is the script's own to write only when that call BUILT it (BUILDS in result-marks.ts). A call
// that hands back something that already existed leaves the mark as it was (KEEPS_MARK). These rows are the completeness
// walk over the two tables, the page's object reached by every form, and the script's own values, which stay writable.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { evalReadonly, NotInDialect, Denied, ResourceStop } from "../src/readonly-exec.ts";
import { METHODS_BY_KIND, SAFE_CONSTRUCTORS, CALLABLE_ROOTS, ANSWER_METHODS, SH_READONLY_METHODS, TASKS_READONLY_METHODS, VARS_READONLY_METHODS, FS_READONLY_METHODS, VIEW_READONLY_METHODS, mlFacade } from "../src/readonly-exec/policy.ts";
import { AnswerSet, makeAnswerFacade } from "../src/pointers/answer-set.ts";
import { BUILDS, KEEPS_MARK, buildsResult } from "../src/readonly-exec/result-marks.ts";

const asks = (e) => e instanceof Denied || e instanceof NotInDialect;

/** Every `ml` member a realm's facade makes callable, from a host that has any member it is asked for. */
function mlMembers() {
    const host = new Proxy({}, { get: (_, k) => k === "sh" ? { run() {}, read() {} } : typeof k === "string" ? () => 1 : undefined });
    const names = new Set();
    for (const realm of ["page", "worker", "policy"]) {
        const f = mlFacade(host, [], undefined, { charge() {} }, realm);
        for (const k of Object.keys(f)) if (typeof f[k] === "function") names.add(k);
    }
    return [...names];
}

/** Every callable the dialect admits, by the row it is decided under. */
const ADMITTED = {
    ...METHODS_BY_KIND, ml: mlMembers(), answer: [...ANSWER_METHODS], sh: [...SH_READONLY_METHODS], tasks: [...TASKS_READONLY_METHODS], vars: [...VARS_READONLY_METHODS], fs: [...FS_READONLY_METHODS], view: [...VIEW_READONLY_METHODS], effects: ["has", "uses"],
    new: Object.keys(SAFE_CONSTRUCTORS), call: [...CALLABLE_ROOTS],
};

// --- completeness: every admitted call is decided, once ---

test("every admitted method, member, constructor and root is in BUILDS or KEEPS_MARK, and in not both", () => {
    const undecided = [], both = [];
    for (const [kind, names] of Object.entries(ADMITTED))
        for (const m of names) {
            const b = Object.hasOwn(BUILDS[kind] ?? {}, m), k = Object.hasOwn(KEEPS_MARK[kind] ?? {}, m);
            if (!b && !k) undecided.push(`${kind}.${m}`);
            if (b && k) both.push(`${kind}.${m}`);
        }
    assert.deepEqual(undecided, [], "a call added to the whitelist needs a decision in BUILDS or KEEPS_MARK (result-marks.ts)");
    assert.deepEqual(both, []);
    assert.ok(ADMITTED.ml.includes("fetch") && ADMITTED.ml.includes("table") && ADMITTED.ml.includes("embed"), "the walk sees the members bound outside ML_READONLY_METHODS");
});

test("neither table names a call the whitelist does not have", () => {
    const stray = [];
    for (const [kind, t] of [...Object.entries(BUILDS), ...Object.entries(KEEPS_MARK)])
        for (const m of Object.keys(t)) if (!(ADMITTED[kind] ?? []).includes(m)) stray.push(`${kind}.${m}`);
    assert.deepEqual(stray, []);
});

test("a call in no table, or on no kind, does not mark its result", () => {
    assert.strictEqual(buildsResult("array", "someLaterMethod", [], []), false);
    // Names every object inherits: neither is a line of the table.
    assert.strictEqual(buildsResult("array", "constructor", [], []), false);
    assert.strictEqual(buildsResult("array", "toString", [], []), false);
    assert.strictEqual(buildsResult("someLaterKind", "map", [], []), false);
    assert.strictEqual(buildsResult(null, "map", [], []), false);
    assert.strictEqual(buildsResult("array", "map", [], []), true);
});

// --- a page's object stays the page's, by whatever call it came back ---

/** A page holding one object `held` in a list, a Map, a Set and a holder, and a getter that throws it. */
function page() {
    const d = new JSDOM("<!doctype html><body><p>hi</p></body>").window.document;
    const held = { n: "page", list: [1] };
    Object.assign(d, { held, l: [held], pmap: new Map([["k", held]]), pset: new Set([held]), holder: { a: held } });
    Object.defineProperty(d, "boom", { get() { throw held; } });
    return { d, held };
}
const ml = (held) => ({ getModel: async () => "m", _fetchCached: () => held, jsonPath: (v) => [v], models: async () => [held] });

/** Expressions that hand back the page's own object. */
const HANDS_BACK = [
    "l.at(0)", "l?.at(0)", "l.find(() => true)", "l.findLast(() => true)", "l.reduce((a, r) => r, null)", "l.reduce((a, r) => a)", "l.reduceRight((a, r) => r, null)",
    "l.slice().at(0)", "l.slice().pop()", "[...l].shift()", "[...l].splice(0, 1)[0]", "l.map((r) => r)[0]", "l.filter(() => true)[0]", "l.concat([])[0]", "[l].flat()[0]",
    "l.flatMap((r) => r)[0]", "[l].at(0)[0]", "[1].fill(l[0])[0]", "[l[0]].sort(() => 0)[0]", "[l[0]].reverse()[0]",
    "document.pmap.get('k')", "new Map([['k', l[0]]]).get('k')", "[...document.pmap.values()][0]", "[...document.pmap.entries()][0][1]", "[...document.pset.values()][0]",
    "new Map([['k', 1]]).set('k', l[0]).get('k')", "[...new Set().add(l[0])][0]",
    "Object.values(document.holder)[0]", "Object.entries(document.holder)[0][1]", "Object.fromEntries([['a', l[0]]]).a", "Object.assign({}, document.holder).a",
    "Array.from(l)[0]", "Array.of(l[0])[0]", "new Array(l[0], 1)[0]", "new Object(l[0])", "new Object(l).at(0)",
    "JSON.parse('1', () => l[0])", "JSON.parse('[1]', (k, v) => k === '' ? l[0] : v)", "JSON.parse('[1]', (k, v) => k === '' ? v : l[0]).at(0)",
    "(await Promise.all([l[0]]))[0]", "(await Promise.all(l)).at(0)", "(await Promise.allSettled(l)).at(0).value", "l[0].then((r) => r)",
    "await ml.fetch('https://a.example/')", "ml.jsonPath(l[0], '$').at(0)", "(await ml.models()).at(0)",
];

for (const form of HANDS_BACK) test(`a write to the page's object asks: ${form}`, async () => {
    for (const write of ['r.n = "W"', "r.list.push(2)", "Object.assign(r, { n: 'W' })"]) {
        const { d, held } = page();
        await assert.rejects(evalReadonly(`const l = document.l; const r = ${form}; ${write}; return 1`, d, ml(held)), asks, write);
        assert.deepEqual(held, { n: "page", list: [1] });
    }
    // The form itself is not what is refused: it reads.
    const { d, held } = page();
    assert.equal((await evalReadonly(`const l = document.l; const r = ${form}; return r.n`, d, ml(held))).value, "page");
});

test("what toString hands back is not the script's to write, though every object inherits the name", async () => {
    for (const write of ['r.n = "W"', "r.list.push(2)", "Object.assign(r, { n: 'W' })"]) {
        const { d, held } = page();
        d.nums = Object.assign([1], { toString: () => held });
        assert.equal((await evalReadonly("return document.nums.toString().n", d)).value, "page");
        await assert.rejects(evalReadonly(`const r = document.nums.toString(); ${write}; return 1`, d), asks, write);
        assert.deepEqual(held, { n: "page", list: [1] });
    }
});

test("a list of the page's handed back by a call is not one to push to or sort", async () => {
    for (const form of ["[document.l].at(0)", "new Map([['l', document.l]]).get('l')", "new Object(document.l)", "[document.l].find(() => true)"])
        for (const write of ["r.push(1)", "r.pop()", "r.sort(() => 0)", "r[0] = 1"]) {
            const { d, held } = page();
            await assert.rejects(evalReadonly(`const r = ${form}; ${write}; return 1`, d), asks, `${form} ${write}`);
            assert.ok(d.l.length === 1 && d.l[0] === held);
        }
});

test("what a page getter throws and the script catches is the page's", async () => {
    for (const r of ["e", "[e].at(0)", "new Object(e)"]) {
        const { d, held } = page();
        await assert.rejects(evalReadonly(`try { document.boom } catch (e) { const r = ${r}; r.n = "W" }\nreturn 1`, d), asks, r);
        assert.equal(held.n, "page");
    }
});

// --- what the script built stays its own ---

const OWN = {
    "a literal by .at": ["const a = [{ n: 1 }]; a.at(0).n = 2; return a[0].n", 2],
    "a literal by .find": ["const a = [{ n: 1 }]; a.find((x) => x.n === 1).n = 2; return a[0].n", 2],
    "a list in a Map": ["const m = new Map([['k', []]]); m.get('k').push(1); return m.get('k').length", 1],
    "a reduce accumulator": ["const o = ['a', 'b', 'a'].reduce((a, k) => { a[k] = (a[k] || 0) + 1; return a; }, {}); o.c = 9; return o", { a: 2, b: 1, c: 9 }],
    "a shifted literal": ["const q = [{ n: 1 }]; const x = q.shift(); x.n = 2; return x.n", 2],
    "Object.assign's target": ["const o = Object.assign({}, { a: 1 }); o.b = 2; return o", { a: 1, b: 2 }],
    "a sorted copy": ["const a = [2, 1].slice().sort((x, y) => x - y); a.push(3); return a", [1, 2, 3]],
    "new Object()": ["const o = new Object(); o.a = 1; return o", { a: 1 }],
    "new Object of a literal": ["const o = new Object({ b: 1 }); o.a = 1; return o", { b: 1, a: 1 }],
    "JSON.parse, its root": ["const o = JSON.parse('{\"a\":1}'); o.b = 2; return o", { a: 1, b: 2 }],
    "a reviver's own literal": ["const o = JSON.parse('1', () => ({ a: 1 })); o.b = 2; return o", { a: 1, b: 2 }],
    "a page list's copies": ["return [document.l.map((r) => r.n), document.l.filter(() => true), document.l.slice(), [document.l].flat(), document.l.concat([])].map((c) => { c.push(1); return c.length; })", [2, 2, 2, 2, 2]],
    "split and match": ["const a = 'a,b'.split(','); a.push('c'); const m = 'ab'.match(/a/); m.push('z'); return [a.length, m.length]", [3, 2]],
    "querySelectorAll's list": ["const a = document.querySelectorAll('p'); a.push(1); return a.length", 2],
    "ml.models' list": ["const a = await ml.models(); a.push(1); return a.length", 2],
};
for (const [name, [js, want]] of Object.entries(OWN)) test(`still written with no question: ${name}`, async () => {
    const { d, held } = page();
    assert.deepEqual((await evalReadonly(js, d, ml(held))).value, want);
    assert.equal(d.l.length, 1);
});

test("still written with no question: ml.answer.dump's list", async () => {
    const set = new AnswerSet();
    set.add({ kind: "text", text: "Total: 42" });
    const js = "const a = ml.answer.dump(); a.push(1); return a.length";
    assert.equal((await evalReadonly(js, page().d, ml({}), makeAnswerFacade(set, () => "x"))).value, 2);
    assert.equal(set.length, 1, "the list is a copy: the answer itself is as it was");
});

test("a nested value the script did not build asks, by a property and by a method alike", async () => {
    for (const js of ["JSON.parse('[{}]')[0].z = 1", "JSON.parse('[{}]').at(0).z = 1", "JSON.parse('[{}]').find(() => true).z = 1", "Object.entries({ a: 1 }).at(0).push(1)", "JSON.parse('[1]', (k, v) => v).push(2)"])
        await assert.rejects(evalReadonly(`${js}; return 1`, page().d), asks, js);
});

// --- the contract: halting, and the limit ---

test("a loop that hands an object back and writes to it is still stopped by the step budget", async () => {
    await assert.rejects(evalReadonly("const a = [{ n: 0 }]; for (const i of ml.range(100000)) { for (const j of ml.range(1000)) { a.at(0).n = a.at(0).n + 1; } }\nreturn 1", page().d, { getModel: async () => "m", range: (n) => Array.from({ length: n }, (_, i) => i) }), ResourceStop);
});

test("the limit: a page that replaced a listed method gets the object it returns back marked", async () => {
    const { d, held } = page();
    d.l.slice = () => held;
    await evalReadonly("document.l.slice().n = 'W'; return 1", d);
    assert.equal(held.n, "W", "stated in docs/dev/readonly-exec.md, Ownership: the page's own code chose the object");
});

// --- what a call writes: its receiver and its arguments ---

/** The iterators a page can hold, each with three items left. */
const ITERATORS = {
    array: () => [["a", 1], ["b", 2], ["c", 3]].values(), set: () => new Set([["a", 1], ["b", 2], ["c", 3]]).values(),
    map: () => new Map([["a", 1], ["b", 2], ["c", 3]]).entries(), string: () => "abc"[Symbol.iterator](),
    matchAll: () => "a1b2c3".matchAll(/[a-z]/g), generator: () => (function* () { yield ["a", 1]; yield ["b", 2]; yield ["c", 3]; })(),
};
const left = (it) => { let n = 0; while (!it.next().done) n++; return n; };
/** Evaluate `js` over a page whose `document` holds `props`: "ran", "asked", or "threw" for the script's own error. */
async function survey(js, props) {
    const d = Object.assign(new JSDOM("<!doctype html><body><p id=a class='x y'>hi</p><p>ho</p></body>").window.document, props);
    try { await evalReadonly(js, d, ml({})); return "ran"; } catch (e) { return asks(e) ? "asked" : "threw"; }
}

const USES_REGEX = ["document.re.test('baa')", "document.re.exec('baa')", "'baa'.match(document.re)", "'baa'.replace(document.re, 'z')",
    "'baa'.replace(document.re, () => 'z')", "'baa'.replaceAll(document.re, 'z')", "new String('baa').match(document.re)",
    "[document.re].at(0).test('baa')", "document.re?.test('baa')", "['baa'].map((t) => document.re.test(t))"];

for (const js of USES_REGEX) test(`a page's regex with the g or y flag asks, and keeps its lastIndex: ${js}`, async () => {
    for (const flags of ["g", "y", "gy", "gi"]) {
        const re = new RegExp("a", flags); re.lastIndex = 2;
        assert.equal(await survey(js, { re }), "asked", flags);
        assert.equal(re.lastIndex, 2, flags);
    }
    // Flags the object claims for itself decide nothing, either way.
    const lies = new RegExp("a", "g"); lies.lastIndex = 2;
    for (const k of ["flags", "global", "sticky"]) Object.defineProperty(lies, k, { value: k === "flags" ? "" : false });
    assert.equal(await survey(js, { re: lies }), "asked");
    assert.equal(lies.lastIndex, 2);
});

// `matchAll` and `split` work on a copy and `search` puts `lastIndex` back, so the page's regex is as it was: free with any flags.
for (const [js, flags] of [
    ["return 'baa'.search(document.re)", ["", "g", "y", "gy"]], ["return 'baa'.split(document.re)", ["", "g", "y", "gy"]],
    ["return [...'baa'.matchAll(document.re)].length", ["g", "gy"]], ["for (const m of 'baa'.matchAll(document.re)) { m.index; }", ["g", "gy"]],
]) test(`a page's regex is free as the pattern of a method that leaves its lastIndex as it was: ${js}`, async () => {
    for (const f of flags) for (const at of [0, 1, 2]) {
        const re = new RegExp("a", f); re.lastIndex = at;
        assert.equal(await survey(js, { re }), "ran", `${f} at ${at}`);
        assert.equal(re.lastIndex, at, `${f} at ${at}`);
    }
});

test("matchAll over a page's y regex without g is the script's own error, and leaves its lastIndex as it was", async () => {
    const re = /a/y; re.lastIndex = 2;
    assert.equal(await survey("return [...'baa'.matchAll(document.re)]", { re }), "threw");
    assert.equal(re.lastIndex, 2);
});

test("toString on a page's regex is free with any flags, and leaves its lastIndex as it was", async () => {
    for (const flags of ["g", "y", "gy"]) {
        const re = new RegExp("a", flags); re.lastIndex = 2;
        assert.equal(await survey("return document.re.toString()", { re }), "ran", flags);
        assert.equal(re.lastIndex, 2, flags);
    }
});

test("a page's regex with neither flag is free, and is not changed", async () => {
    for (const js of USES_REGEX.filter((f) => !/replaceAll/.test(f))) {
        const re = /a/i; re.lastIndex = 2;
        assert.equal(await survey(js, { re }), "ran", js);
        assert.equal(re.lastIndex, 2, js);
    }
});

test("the script's own regex keeps its place unasked, a literal and a copy of the page's alike", async () => {
    const value = async (js, props = {}) => (await evalReadonly(js, Object.assign(new JSDOM("").window.document, props), ml({}))).value;
    const count = "let n = 0; while (re.exec('baa')) n++; return n";
    assert.equal(await value(`const re = /a/g; ${count}`), 2);
    const page = /a/g; page.lastIndex = 2;
    assert.equal(await value(`const re = new RegExp(document.re); ${count}`, { re: page }), 2);
    assert.equal(await value("return 'baa'.replace(/a/g, 'z') + 'baa'.split(/a/g).length + ['a', 'b'].filter((s) => /a/y.test(s)).length"), "bzz31");
    assert.equal(page.lastIndex, 2);
});

test("a page's iterator is never used up unasked, by any form that walks one", async () => {
    for (const [name, make] of Object.entries(ITERATORS)) for (const js of [
        "[...document.it]", "Math.max(...document.it)", "for (const x of document.it) { x; }", "const [a] = document.it; return 1", "[document.it].map(([a]) => 1)",
        "for (const [a] of [document.it]) { a; }", "Array.from(document.it)", "new Set(document.it)", "new Map(document.it)", "Object.fromEntries(document.it)",
        "await Promise.all(document.it)", "await Promise.allSettled(document.it)",
    ]) {
        const it = make();
        assert.equal(await survey(js, { it }), "asked", `${name}: ${js}`);
        assert.equal(left(it), 3, `${name}: ${js}`);
    }
});

test("a page's iterator handed back by a call is handed back, not drained", async () => {
    for (const [name, make] of Object.entries(ITERATORS)) for (const js of [
        "[document.it].at(0)", "[document.it].find(() => true)", "[document.it].slice().pop()", "[document.it].reduce((a, r) => r, null)", "new Map([[1, document.it]]).get(1)",
        "new Object(document.it)", "JSON.parse('1', () => document.it)", "document.it.then((x) => x)", "document.it", "console.log(document.it)", "JSON.stringify([document.it])", "({ ...document.it })",
    ]) {
        const it = make();
        await survey(js, { it });
        assert.equal(left(it), 3, `${name}: ${js}`);
    }
});

test("the script's own iterators, and the page's collections, are walked unasked", async () => {
    const props = { l: [["a", 1]], m: new Map([["a", 1]]), s: new Set(["a"]) };
    for (const js of ["[...'a1b2'.matchAll(/[a-z]/g)]", "for (const m of 'a1b2'.matchAll(/[a-z]/g)) { m.index; }", "const it = 'a1'.matchAll(/a/g); const [x] = it; return x[0]",
        "[...Array(3).keys()]", "[...document.l.entries()]", "[...document.m]", "[...document.s]", "for (const [k, v] of document.m) { k; }", "Object.fromEntries(document.m)",
        "Object.fromEntries(document.l)", "await Promise.all(document.l)", "[...document.querySelectorAll('p')]", "[...document.querySelector('p').classList]", "[...document.querySelector('p').attributes]", "[...'ab']"])
        assert.equal(await survey(js, props), "ran", js);
});

/** One of each thing a page can hold that a call could change, and what it looks like from outside. */
const PAGE_HELD = () => {
    const re = /a/g; re.lastIndex = 2;
    const o = { re, it: [1, 2, 3].values(), arr: [3, 1, [2]], obj: { k: 1 }, map: new Map([["k", 1]]), set: new Set([1, 2]), date: new Date(5) };
    return { o, seen: () => ({ last: re.lastIndex, left: left(o.it), arr: o.arr, obj: o.obj, map: [...o.map], set: [...o.set], date: o.date.getTime() }) };
};

test("walk: no admitted method changes a page's object, as its receiver or as an argument", async () => {
    // A receiver of each kind: the script's own where it can build one, so nothing but the page's argument can be refused.
    const RECEIVER = { "*": "'baa'", array: "[1, 'a']", string: "'baa'", number: "(5)", date: "new Date(5)", regexp: "/a/g", set: "new Set([1])", map: "new Map([['k', 1]])",
        element: "document.querySelector('p')", document: "document", collection: "document.querySelector('p').attributes", tokenlist: "document.querySelector('p').classList",
        style: "getComputedStyle(document.querySelector('p'))", console: "console", Math: "Math", JSON: "JSON", ObjectCtor: "Object", ArrayCtor: "Array", PromiseCtor: "Promise", DateCtor: "Date", NumberCtor: "Number" };
    // Ours alone: a page cannot hold a table, an embedding or an `ml.fs` entry, and a promise has no method of its own.
    assert.deepEqual(Object.keys(METHODS_BY_KIND).filter((k) => !(k in RECEIVER)).sort(), ["embedding", "fsnode", "promise", "table"], "a new kind needs a receiver here");
    const ON_PAGE = { array: "arr", regexp: "re", set: "set", map: "map", date: "date" };
    const before = PAGE_HELD().seen(), outcomes = { ran: 0, asked: 0, threw: 0 };
    const html = () => new JSDOM("<!doctype html><body><p id=a class='x y'>hi</p></body>").window.document;
    const doc = html(), markup = doc.documentElement.outerHTML;
    const check = async (js) => {
        const { o, seen } = PAGE_HELD();
        Object.assign(doc, { o });
        try { await evalReadonly(js, doc, ml({})); outcomes.ran++; } catch (e) { outcomes[asks(e) ? "asked" : "threw"]++; }
        assert.deepEqual(seen(), before, js);
        assert.equal(doc.documentElement.outerHTML, markup, js);
    };
    for (const [kind, names] of Object.entries(METHODS_BY_KIND)) for (const m of names) {
        if (kind in ON_PAGE) for (const args of ["", "'baa'", "0, 1", "(a, b) => 1", "'k', 2"]) await check(`document.o.${ON_PAGE[kind]}.${m}(${args})`);
        if (kind in RECEIVER) for (const held of Object.keys(PAGE_HELD().o))
            for (const args of [`document.o.${held}`, `document.o.${held}, 'z'`, `1, document.o.${held}`, `...[document.o.${held}]`]) await check(`${RECEIVER[kind]}.${m}(${args})`);
    }
    for (const c of Object.keys(SAFE_CONSTRUCTORS)) for (const held of Object.keys(PAGE_HELD().o)) await check(`new ${c}(document.o.${held})`);
    for (const c of CALLABLE_ROOTS) for (const held of Object.keys(PAGE_HELD().o)) await check(`${c}(document.o.${held})`);
    assert.ok(outcomes.ran > 1000 && outcomes.asked > 100, `the walk ran calls and met refusals: ${JSON.stringify(outcomes)}`);
});
