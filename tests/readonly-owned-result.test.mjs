// readonly-owned-result.test.mjs — a script that was not asked about changes only what it built.
//
// The result of an admitted call is the script's own to write only when that call BUILT it (BUILDS in result-marks.ts). A call
// that hands back something that already existed leaves the mark as it was (KEEPS_MARK). These rows are the completeness
// walk over the two tables, the page's object reached by every form, and the script's own values, which stay writable.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { evalReadonly, NotInDialect, Denied, ResourceStop } from "../src/readonly-exec.ts";
import { METHODS_BY_KIND, SAFE_CONSTRUCTORS, CALLABLE_ROOTS, ANSWER_METHODS, SH_READONLY_METHODS, mlFacade } from "../src/readonly-exec/policy.ts";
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
    ...METHODS_BY_KIND, ml: mlMembers(), answer: [...ANSWER_METHODS], sh: [...SH_READONLY_METHODS], effects: ["has", "uses"],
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
    assert.equal(buildsResult("array", "someLaterMethod", [], []), false);
    assert.equal(buildsResult("array", "constructor", [], []), false);
    assert.equal(buildsResult("someLaterKind", "map", [], []), false);
    assert.equal(buildsResult(null, "map", [], []), false);
    assert.equal(buildsResult("array", "map", [], []), true);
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
    "document.pmap.get('k')", "new Map([['k', l[0]]]).get('k')", "document.pmap.values()[0]", "document.pmap.entries()[0][1]", "document.pset.values()[0]",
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
