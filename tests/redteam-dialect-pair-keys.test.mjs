// redteam-dialect-pair-keys.test.mjs — a page object is refused before its toString runs, wherever a value becomes a
// property key or is converted.
//
// The dialect's promise is that a page's value is DATA (docs/dev/readonly-exec.md, "Threat questions answered" 5).
// Turning an object into a property key converts it: ToPropertyKey runs its own `toString`, `valueOf` or
// `Symbol.toPrimitive`. This file is the survey of every place a value becomes a key — `Object.fromEntries` and everything
// it iterates (a script array, Map, Set or iterator; a handed array, Map, Set or generator; pairs with an accessor, an
// inherited index or a non-array shape), the collection constructors and `Array.from` (a subclass or other-realm array
// answered by its contents; an own `Symbol.iterator` refused before it runs), every key kind (a page object, a Proxy, a
// function, an object with its own `toString` or `Symbol.toPrimitive`, an array holding a page object, a String object
// answering its primitive), and the other key positions the dialect reaches (computed member read, write, call and
// update, a template, `in`, a computed object key and destructuring, a computed delete, a tagged template, the Object
// key methods, Map and Set lookups, Object.assign sources, Object.entries round trips). It then surveys the other
// converting positions — a page array's own or class `valueOf` in operators and `new Date`, `++`/`--`/`+=` on a page
// object, what a sort comparator returns and what a JSON.stringify replacer returns, a boxed String or Number object
// with a conversion of its own in a string search position, a regex's `lastIndex`, an `Intl` locale or option field
// (an object's or an array's own fields, nothing read from a prototype),
// a value serialised, printed or returned, a String object with its own `Symbol.iterator` walked as its text, an
// iterable with its own `Symbol.iterator` refused by `Array.from`, `new Set` and `Object.fromEntries`, and the
// arguments `ml.range`, `ml.dereference`, `ml.capabilities`, `ml.fetch` and `ml.queryAll` convert — plus the real
// worker facade's members, of which thirteen return plain data and `dereference` returns the extension's own
// `DerefText` (two `// pin:` rows record the page-realm toJSON reads point 5 accepts). Every row runs in the page and
// worker realms, and the key rows in the
// policy realm too: page code does not run and the refusal is NotInDialect (or Denied for a handed generator, or
// NeedsPage where a page member defers in the worker). A policy is never handed a page's getter or Proxy, so the
// accessor and Proxy rows run in the page and the worker realms only; the policy realm has its own rows for the keys a
// policy can hold. Controls beside the rows assert the ordinary answer for data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { evalReadonly, NotInDialect, Denied, NeedsPage } from "../src/readonly-exec.ts";
import { evalPolicy } from "../src/readonly-exec/policy-realm.ts";
import { DEFAULT_CONFIG } from "../src/contract/contract-config.ts";

const doc = () => new JSDOM("<!doctype html><body><p class=\"x\">hi</p></body>").window.document;
const handed = (...vs) => { const q = [...vs]; return { models: async () => q.shift() }; };
const run = (js, value, realm = "page", d = null) =>
    evalReadonly(js, realm === "page" ? (d ?? doc()) : null, handed(value), undefined, realm === "page" ? {} : { realm });
const notInDialect = (e) => e instanceof NotInDialect;
const refused = (e) => e instanceof NotInDialect || e instanceof Denied;

/** A page's own object: `toString` and `valueOf` both answer "k" and record that they ran. */
const pageKey = (ran) => ({
    toString() { ran.push("toString"); return "k"; },
    valueOf() { ran.push("valueOf"); return "k"; },
});

/** A Proxy around {@link pageKey}. Converting it calls the target's own `toString` or `valueOf`, which record; a plain
 *  property read through the proxy (an accepted read, threat question 5) records nothing. */
const proxyKey = (ran) => new Proxy(pageKey(ran), {});

/** A window of its own V8 realm (the tests' `doc()` shares this realm, so its arrays are not other-realm). */
let foreignWindow = null;
const foreignRealm = () => (foreignWindow ??= new JSDOM("", { runScripts: "outside-only" }).window);

const KEYS = [
    ["page object", (d, ran) => pageKey(ran)],
    ["Proxy around a page object", (d, ran) => proxyKey(ran)],
    ["function with own toString", (d, ran) => { const f = function () {}; f.toString = () => { ran.push("toString"); return "k"; }; return f; }],
    ["object with own toString", (d, ran) => ({ toString() { ran.push("toString"); return "k"; } })],
    ["object with own Symbol.toPrimitive", (d, ran) => ({ [Symbol.toPrimitive](hint) { ran.push("toPrimitive:" + hint); return "k"; } })],
    ["array holding a page object", (d, ran) => [pageKey(ran)]],
];
const FROM_ENTRIES_JS = "const it = await ml.models(); return Object.fromEntries(it)";
const FROM_ENTRIES = [
    ["script array of pairs", "const o = await ml.models(); return Object.fromEntries([[o, 1]])", (d, key) => key],
    ["script Map of pairs", "const o = await ml.models(); return Object.fromEntries(new Map([[o, 1]]))", (d, key) => key],
    ["script Set of pairs", "const o = await ml.models(); return Object.fromEntries(new Set([[o, 1]]))", (d, key) => key],
    ["script array values() iterator", "const o = await ml.models(); return Object.fromEntries([[o, 1]].values())", (d, key) => key],
    ["script Map entries() iterator", "const o = await ml.models(); return Object.fromEntries(new Map([[o, 1]]).entries())", (d, key) => key],
    ["script Set values() iterator", "const o = await ml.models(); return Object.fromEntries(new Set([[o, 1]]).values())", (d, key) => key],
    ["handed array of pairs", FROM_ENTRIES_JS, (d, key) => [[key, 1]]],
    ["handed Map", FROM_ENTRIES_JS, (d, key) => new Map([[key, 1]])],
    ["handed Set of pairs", FROM_ENTRIES_JS, (d, key) => new Set([[key, 1]])],
];
const REALMS = ["page", "worker", "policy"];
const CALLS = [
    ["new Set", "const x = await ml.models(); return new Set(x).size"],
    ["new Map", "const x = await ml.models(); return new Map(x).size"],
    ["Array.from", "const x = await ml.models(); return Array.from(x).length"],
    ["Object.fromEntries", FROM_ENTRIES_JS],
];

// --- Object.fromEntries: every key kind, every container, every realm ---

test("Object.fromEntries refuses every kind of page key in every container and realm before its conversion runs", async () => {
    const d = doc();
    for (const realm of REALMS) {
        for (const [container, js, hand] of FROM_ENTRIES) {
            for (const [kind, makeKey] of KEYS) {
                if (realm === "policy" && kind === "Proxy around a page object") continue;
                const ran = [];
                const value = hand(d, makeKey(d, ran));
                const label = `${kind} in ${container}, ${realm} realm`;
                await assert.rejects(run(js, value, realm, d), notInDialect, label);
                assert.deepEqual(ran, [], `${label}: page code ran`);
            }
        }
    }
});

test("a String object key answers the primitive in its slot, and its own toString does not run", async () => {
    const ran = [];
    const s = new String("key");
    s.toString = () => { ran.push("toString"); return "page"; };
    s[Symbol.toPrimitive] = () => { ran.push("toPrimitive"); return "page"; };
    for (const realm of REALMS) {
        const r = await run("const it = await ml.models(); return Object.keys(Object.fromEntries([[it, 1]])).join(',')", s, realm);
        assert.equal(r.value, "key", realm);
    }
    assert.deepEqual(ran, []);
});

// --- controls: data keys convert to the ordinary property ---

test("data keys convert to the ordinary property", async () => {
    const r = await run("return Object.fromEntries([['a', 1], [2, 'b']])");
    assert.deepEqual(Object.keys(r.value), ["2", "a"]);
    assert.equal(r.value[2], "b");
    assert.equal(r.value.a, 1);
    const k = await run("const o = { toString: () => 'k' }; return Object.keys(Object.fromEntries([[o, 1]])).join(',')");
    assert.equal(k.value, "k");
    const ks = await run("const it = await ml.models(); return Object.keys(Object.fromEntries([[it, 1]])).join(',')", new String("key"));
    assert.equal(ks.value, "key");
});

test("a page object in the value position is stored as data and its conversion does not run", async () => {
    const ran = [];
    const o = pageKey(ran);
    for (const realm of REALMS) {
        const r = await run("const o = await ml.models(); const r = Object.fromEntries([['k', o]]); return r.k === o", o, realm);
        assert.equal(r.value, true, realm);
    }
    assert.deepEqual(ran, []);
});

// --- Object.fromEntries: the argument's iterable, the pairs and their shapes ---

test("Object.fromEntries refuses an own Symbol.iterator before it runs, in every realm", async () => {
    const makers = [
        ["plain object", (ran) => ({ [Symbol.iterator]() { ran.push("iter"); return [["k", 1]][Symbol.iterator](); } })],
        ["array", (ran) => { const a = [["k", 1]]; a[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["k", 1]; }; return a; }],
        ["Map", (ran) => { const m = new Map([["k", 1]]); m[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["k", 1]; }; return m; }],
        ["Set", (ran) => { const s = new Set([["k", 1]]); s[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["k", 1]; }; return s; }],
    ];
    for (const realm of REALMS) {
        for (const [name, make] of makers) {
            const ran = [];
            await assert.rejects(run(FROM_ENTRIES_JS, make(ran), realm), notInDialect, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: own iterator ran`);
        }
    }
});

test("a handed generator is refused before its body runs, and script generator syntax is outside the dialect", async () => {
    const ran = [];
    const gen = (function* () { ran.push("next"); yield ["k", 1]; })();
    for (const realm of REALMS) {
        await assert.rejects(run(FROM_ENTRIES_JS, gen, realm), refused, realm);
        const gen2 = (function* () { ran.push("next"); yield ["k", 1]; })();
        await assert.rejects(run(FROM_ENTRIES_JS, gen2, realm), refused, realm);
    }
    assert.deepEqual(ran, []);
    for (const realm of REALMS) {
        await assert.rejects(
            run("const o = await ml.models(); function* g() { yield [o, 1]; } return Object.fromEntries(g())", pageKey(ran), realm),
            notInDialect, realm);
    }
    assert.deepEqual(ran, []);
});

test("Object.fromEntries refuses a pair whose index is an accessor, inherited, or a non-array object, before anything runs", async () => {
    const rows = [
        ["pair own getter at 0",
            (ran) => { const p = []; Object.defineProperty(p, 0, { get() { ran.push("get0"); return "k"; }, enumerable: true }); Object.defineProperty(p, 1, { value: 1, enumerable: true }); p.length = 2; return p; },
            "const it = await ml.models(); return Object.fromEntries([it])"],
        ["pair own getter at 1",
            (ran) => { const p = ["k"]; Object.defineProperty(p, 1, { get() { ran.push("get1"); return 1; }, enumerable: true }); return p; },
            "const it = await ml.models(); return Object.fromEntries([it])"],
        ["pair inherited getter at 0",
            (ran) => { const p = [, 1]; Object.setPrototypeOf(p, { get 0() { ran.push("proto0"); return "k"; } }); return p; },
            "const it = await ml.models(); return Object.fromEntries([it])"],
        ["pair inherited getter at 1",
            (ran) => { const p = ["k"]; p.length = 2; Object.setPrototypeOf(p, { get 1() { ran.push("proto1"); return 1; } }); return p; },
            "const it = await ml.models(); return Object.fromEntries([it])"],
        ["list own getter at 0",
            (ran) => { const l = []; Object.defineProperty(l, 0, { get() { ran.push("get0"); return ["k", 1]; }, enumerable: true }); l.length = 1; return l; },
            FROM_ENTRIES_JS],
        ["list inherited getter at 0",
            (ran) => { const proto = Object.create(Array.prototype); Object.defineProperty(proto, 0, { get() { ran.push("proto0"); return ["k", 1]; } }); const l = []; l.length = 1; Object.setPrototypeOf(l, proto); return l; },
            FROM_ENTRIES_JS],
        ["handed non-array pair",
            (ran) => ({ 0: "k", 1: 1 }),
            "const it = await ml.models(); return Object.fromEntries([it])"],
        ["script non-array pair",
            null,
            "return Object.fromEntries([{ 0: 'k', 1: 1 }])"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, make, js] of rows) {
            const ran = [];
            const value = make ? make(ran) : undefined;
            await assert.rejects(run(js, value, realm), notInDialect, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page code ran`);
        }
    }
    // A policy can hold the script's own values: a script-built non-array pair is refused there too.
    const [, , scriptPair] = rows.find(([n]) => n === "script non-array pair");
    await assert.rejects(run(scriptPair, undefined, "policy"), notInDialect, "script non-array pair, policy");
});

test("Object.fromEntries refuses a non-iterable array-like before reading any index", async () => {
    const ran = [];
    const value = { 0: ["k", 1], length: 1, toString() { ran.push("toString"); return "x"; } };
    for (const realm of REALMS) {
        await assert.rejects(run(FROM_ENTRIES_JS, value, realm), (e) => refused(e) || e instanceof TypeError, realm);
    }
    assert.deepEqual(ran, []);
});

// --- collection constructors and Array.from: contents, subclasses, other realms, own iterators ---

test("a page subclass or other-realm array is read by its contents; its class iterator does not run", async () => {
    const fw = foreignRealm();
    const makeSubs = (ran) => {
        class SubArr extends Array {
            [Symbol.iterator]() { ran.push("iter"); return super[Symbol.iterator](); }
            entries() { ran.push("entries"); return super.entries(); }
        }
        class SubMap extends Map {
            [Symbol.iterator]() { ran.push("iter"); return super[Symbol.iterator](); }
            entries() { ran.push("entries"); return super.entries(); }
            forEach(cb) { ran.push("forEach"); return super.forEach(cb); }
        }
        class SubSet extends Set {
            [Symbol.iterator]() { ran.push("iter"); return super[Symbol.iterator](); }
            entries() { ran.push("entries"); return super.entries(); }
            forEach(cb) { ran.push("forEach"); return super.forEach(cb); }
        }
        const arr = new SubArr(); arr.push(["k", 1]);
        const map = new SubMap(); map.set("k", 1);
        const set = new SubSet(); set.add(["k", 1]);
        return [["Array subclass", arr], ["Map subclass", map], ["Set subclass", set], ["other-realm array", fw.eval("[['k', 1]]")]];
    };
    const CALLS_WITH_ANSWER = [
        ["new Set", "const x = await ml.models(); return new Set(x).size", 1],
        ["new Map", "const x = await ml.models(); return new Map(x).size", 1],
        ["Array.from", "const x = await ml.models(); return Array.from(x).length", 1],
        ["Object.fromEntries", "const x = await ml.models(); return Object.keys(Object.fromEntries(x)).join(',')", "k"],
    ];
    for (const realm of REALMS) {
        for (const [name, js, expected] of CALLS_WITH_ANSWER) {
            for (const [cname, value] of makeSubs([])) {
                const ran = [];
                const fresh = makeSubs(ran).find(([n]) => n === cname)[1];
                const r = await run(js, fresh, realm);
                assert.equal(r.value, expected, `${cname}, ${name}, ${realm}`);
                assert.deepEqual(ran, [], `${cname}, ${name}, ${realm}: class method ran`);
            }
        }
    }
});

test("Object.fromEntries still judges the key inside a subclass or other-realm array", async () => {
    for (const realm of REALMS) {
        const ran = [];
        const key = pageKey(ran);
        class Sub extends Array { [Symbol.iterator]() { ran.push("iter"); return super[Symbol.iterator](); } }
        const a = new Sub(); a.push([key, 1]);
        await assert.rejects(run(FROM_ENTRIES_JS, a, realm), notInDialect, `Array subclass, ${realm}`);
        assert.deepEqual(ran, [], `Array subclass, ${realm}`);
    }
});

test("a subclass or other-realm array with an accessor or inherited item is refused before the getter runs in the page and worker realms, in every iterating call", async () => {
    const fw = foreignRealm();
    const makeValues = (ran) => {
        class Sub extends Array { [Symbol.iterator]() { ran.push("iter"); return super[Symbol.iterator](); } }
        const ownGetter = new Sub();
        ownGetter.length = 1;
        Object.defineProperty(ownGetter, 0, { get() { ran.push("get0"); return ["k", 1]; }, enumerable: true });

        const proto = Object.create(Sub.prototype);
        Object.defineProperty(proto, 0, { get() { ran.push("proto0"); return ["k", 1]; } });
        const inherited = new Sub();
        Object.setPrototypeOf(inherited, proto);
        inherited.length = 1;

        const foreignGetter = fw.eval("[['k', 1]]");
        Object.defineProperty(foreignGetter, 0, { get() { ran.push("get0"); return ["k", 1]; }, enumerable: true });

        const foreignProto = fw.eval("Object.create(Array.prototype)");
        Object.defineProperty(foreignProto, 0, { get() { ran.push("proto0"); return ["k", 1]; } });
        const foreignInherited = new fw.Array();
        Object.setPrototypeOf(foreignInherited, foreignProto);
        foreignInherited.length = 1;

        return [
            ["Array subclass own getter item", ownGetter],
            ["Array subclass inherited item", inherited],
            ["other-realm array own getter item", foreignGetter],
            ["other-realm array inherited item", foreignInherited],
        ];
    };
    for (const realm of ["page", "worker"]) {
        for (const [name, js] of CALLS) {
            for (const [cname, value] of makeValues([])) {
                const ran = [];
                const fresh = makeValues(ran).find(([n]) => n === cname)[1];
                await assert.rejects(run(js, fresh, realm), notInDialect, `${cname}, ${name}, ${realm}`);
                assert.deepEqual(ran, [], `${cname}, ${name}, ${realm}: getter ran`);
            }
        }
    }
});

test("an own Symbol.iterator on a handed collection is refused in every iterating call before it runs", async () => {
    const makers = [
        ["plain object", (ran) => ({ [Symbol.iterator]() { ran.push("iter"); return [["k", 1]][Symbol.iterator](); } })],
        ["array", (ran) => { const a = [["k", 1]]; a[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["k", 1]; }; return a; }],
        ["Map", (ran) => { const m = new Map([["k", 1]]); m[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["k", 1]; }; return m; }],
        ["Set", (ran) => { const s = new Set([["k", 1]]); s[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["k", 1]; }; return s; }],
    ];
    for (const realm of REALMS) {
        for (const [name, js] of CALLS) {
            for (const [cname, make] of makers) {
                const ran = [];
                await assert.rejects(run(js, make(ran), realm), notInDialect, `${cname} own iterator, ${name}, ${realm}`);
                assert.deepEqual(ran, [], `${cname} own iterator, ${name}, ${realm}: iterator ran`);
            }
        }
    }
});

test("in the policy realm, Object.fromEntries answers the keys a policy can hold and refuses a facade object as a key", async () => {
    const facts = { name: "a", list: [1, 2], items: [{ a: 1 }], credential: "secret" };
    const allow = [
        ["primitive keys", `(c) => { const r = Object.fromEntries([[c.name, 1], [2, 'b']]); return r.a === 1 && r[2] === 'b'; }`],
        ["a String object key", `(c) => { const s = new String(c.name); return Object.fromEntries([[s, 1]]).a === 1; }`],
        ["a script-built object key", `(c) => { const k = { toString: () => 'k' }; return Object.fromEntries([[k, 1]]).k === 1; }`],
        ["an array of primitives key", `(c) => { const r = Object.fromEntries([[c.list, 1]]); return Object.keys(r)[0] === '1,2'; }`],
    ];
    for (const [name, src] of allow) assert.deepEqual(evalPolicy(src, facts, "allow"), { decision: "allow" }, name);
    const refused = [
        ["c itself as key", `(c) => { const r = Object.fromEntries([[c, 1]]); return true; }`, "Object.fromEntries was given an object"],
        ["a field of c as key", `(c) => { const r = Object.fromEntries([[c.items[0], 1]]); return true; }`, "Object.fromEntries was given an object"],
        ["an array holding an object as key", `(c) => { const r = Object.fromEntries([[c.items, 1]]); return true; }`, "item 0 is an object"],
        ["a script non-array pair", `(c) => { const r = Object.fromEntries([{}]); return true; }`, "pair that is not an array"],
    ];
    for (const [name, src, msg] of refused) {
        const r = evalPolicy(src, facts, "allow");
        assert.equal(r.decision, undefined, name);
        assert.ok(r.broken?.includes(msg), `${name}: ${r.broken}`);
        assert.equal(r.unknown, undefined, name);
        assert.equal(r.readCredential, undefined, name);
    }
});

// --- other key positions in the dialect ---

test("a computed member key refuses a page object before converting it, in every realm", async () => {
    const ran = [];
    const O = "const o = await ml.models(); ";
    const codes = [
        O + "return ({})[o]",
        O + "return [1, 2][o]",
        O + "return ({})?.[o]",
        O + "const t = {}; t[o] = 1; return t",
        O + "const t = { a: 1 }; t[o] += 1; return t",
        O + "const t = { a: 1 }; t[o]++; return t",
        O + "const a = { k: () => 1 }; return a[o]()",
        "const o = await ml.models(); return `${o}`",
    ];
    for (const realm of REALMS) {
        for (const code of codes) {
            await assert.rejects(run(code, pageKey(ran), realm), notInDialect, `${code} (${realm})`);
            assert.deepEqual(ran, [], `${code} (${realm}): conversion ran`);
        }
    }
});

test("the parser refuses a computed object key, in, computed destructuring, a computed delete, a tagged template and for-in", async () => {
    const ran = [];
    const O = "const o = await ml.models(); ";
    const codes = [
        O + "return ({ [o]: 1 })",
        O + "return o in {}",
        O + "const { [o]: x } = { k: 1 }; return x",
        O + "const a = { k: 1 }; return delete a[o]",
        "const o = await ml.models(); const tag = (s) => s[0]; return tag`a${o}b`",
        O + "let n = 0; for (const k in o) n++; return n",
    ];
    for (const realm of REALMS) {
        for (const code of codes) {
            await assert.rejects(run(code, pageKey(ran), realm), notInDialect, `${code} (${realm})`);
            assert.deepEqual(ran, [], `${code} (${realm}): page code ran`);
        }
    }
});

test("Object.hasOwn, hasOwnProperty and Object.getOwnPropertyNames are not admitted", async () => {
    const ran = [];
    const O = "const o = await ml.models(); ";
    const codes = [
        O + "return Object.hasOwn({}, o)",
        O + "return ({}).hasOwnProperty(o)",
        O + "return Object.getOwnPropertyNames(o)",
    ];
    for (const realm of REALMS) {
        for (const code of codes) {
            await assert.rejects(run(code, pageKey(ran), realm), notInDialect, `${code} (${realm})`);
            assert.deepEqual(ran, [], `${code} (${realm}): page code ran`);
        }
    }
});

test("Map and Set lookups compare keys by identity and never convert them", async () => {
    const ran = [];
    const cases = [
        ["const o = await ml.models(); return new Map([[o, 1]]).get(o)", 1],
        ["const o = await ml.models(); return new Map().set(o, 1).get(o)", 1],
        ["const o = await ml.models(); return new Set([o]).has(o)", true],
        ["const o = await ml.models(); return new Set([o]).delete(o)", true],
    ];
    for (const realm of REALMS) {
        for (const [code, expected] of cases) {
            const r = await run(code, pageKey(ran), realm);
            assert.equal(r.value, expected, `${code} (${realm})`);
            assert.deepEqual(ran, [], `${code} (${realm}): conversion ran`);
        }
    }
});

test("Object.assign copies data property names and converts no key", async () => {
    const ran = [];
    const O = "const o = await ml.models(); ";
    const rows = [
        ["array of pairs source", (r) => pageKey(r), O + "const r = Object.assign({}, [[o, 1]]); return Object.keys(r).join(',')", "0"],
        ["Map source", (r) => pageKey(r), O + "return Object.keys(Object.assign({}, new Map([[o, 1]]))).length", 0],
        ["Set source", (r) => pageKey(r), O + "return Object.keys(Object.assign({}, new Set([[o, 1]]))).length", 0],
        ["plain data object source", () => ({ a: 1, b: 2 }), O + "const r = Object.assign({}, o); return Object.keys(r).join(',')", "a,b"],
    ];
    for (const realm of REALMS) {
        for (const [name, make, code, expected] of rows) {
            const r = await run(code, make(ran), realm);
            assert.equal(r.value, expected, `${name}, ${realm}`);
        }
    }
    assert.deepEqual(ran, []);
});

test("Object.keys, values and entries of a page data object round-trip through Object.fromEntries without converting a key", async () => {
    const ran = [];
    const O = "const o = await ml.models(); ";
    for (const realm of REALMS) {
        const rt = await run(O + "return Object.keys(Object.fromEntries(Object.entries(o))).join(',')", { a: 1, b: 2 }, realm);
        assert.equal(rt.value, "a,b", realm);
        const ks = await run(O + "return Object.keys(o).join(',')", { a: 1, b: 2 }, realm);
        assert.equal(ks.value, "a,b", realm);
        const vs = await run(O + "return Object.values(o).length", { a: 1, b: 2 }, realm);
        assert.equal(vs.value, 2, realm);
    }
    assert.deepEqual(ran, []);
});

// --- pins: documented limits and accepted reads ---

test("pin: a Proxy around an array argument runs its read traps in Object.fromEntries as in join, and its key is still refused", async () => {
    for (const realm of REALMS) {
        const ran = [];
        const traps = [];
        const key = pageKey(ran);
        const arg = new Proxy([[key, 1]], {
            get(t, k, r) { traps.push("get:" + String(k)); return Reflect.get(t, k, r); },
            has(t, k) { traps.push("has:" + String(k)); return Reflect.has(t, k); },
            ownKeys(t) { traps.push("ownKeys"); return Reflect.ownKeys(t); },
            getOwnPropertyDescriptor(t, k) { traps.push("gopd:" + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
            getPrototypeOf(t) { traps.push("getProto"); return Reflect.getPrototypeOf(t); },
        });
        await assert.rejects(run(FROM_ENTRIES_JS, arg, realm), notInDialect, realm);
        assert.deepEqual(ran, [], `${realm}: key conversion ran`);
        assert.ok(traps.length > 0, `${realm}: no read trap ran`);
    }
});

// pin: a plain array, or an Array subclass with no iterator of its own, with an accessor ITEM keeps its getter run in
// new Set, new Map and Array.from, an accepted read (docs/dev/readonly-exec.md, "Threat questions answered" 5);
// Object.fromEntries refuses it (row above).
// pin: a plain object or array-like the SCRIPT built with no iterator (`Object.fromEntries({})`) gets the host's
// TypeError, not NotInDialect; a handed page object that is not iterable is refused or raises the same TypeError.
// pin: a policy is given no page value: its facts are copied deep into frozen plain data behind a strict facade and a
// rule cannot write a getter, so the accessor and Proxy key shapes are not run in the policy realm.
// pin: getter reads in Object.keys, spread and Object.assign, and Proxy traps in those sources, are accepted reads with
// no repair; their values are never converted to keys.
// pin: Symbol is not a root in the dialect, so a script cannot make a symbol key; Symbol.toPrimitive is only a
// conversion hook on an object, covered by the key rows above.
// pin: index arguments (at, slice, ...) convert by number or string, not to a property key; tests/redteam-coerce-args.test.mjs
// holds those positions.

// --- a page array's own or class conversion method ---

// guards: a page array carrying its own or class toString, join or Symbol.toPrimitive is refused before the method runs
// in a converting position, so the script asks.

test("a page array's own or class toString, join or Symbol.toPrimitive does not run in a converting position; the script asks", async () => {
    const methods = [
        ["own toString", (ran) => { const a = [1]; a.toString = () => { ran.push("toString"); return "PAGE"; }; return a; }],
        ["own join", (ran) => { const a = [1]; a.join = () => { ran.push("join"); return "PAGE"; }; return a; }],
        ["own Symbol.toPrimitive", (ran) => { const a = [1]; a[Symbol.toPrimitive] = () => { ran.push("toPrimitive"); return "PAGE"; }; return a; }],
        ["class toString", (ran) => { class A extends Array { toString() { ran.push("toString"); return "PAGE"; } } const a = new A(); a.push(1); return a; }],
        ["class join", (ran) => { class A extends Array { join() { ran.push("join"); return "PAGE"; } } const a = new A(); a.push(1); return a; }],
        ["class Symbol.toPrimitive", (ran) => { class A extends Array { [Symbol.toPrimitive]() { ran.push("toPrimitive"); return "PAGE"; } } const a = new A(); a.push(1); return a; }],
    ];
    const positions = [
        ["Object.fromEntries key", "const a = await ml.models(); return Object.keys(Object.fromEntries([[a, 1]])).join(',')"],
        ["nested in an array key", "const a = await ml.models(); return Object.keys(Object.fromEntries([[[a], 1]])).join(',')"],
        ["template", "const a = await ml.models(); return `${a}`"],
        ["+ with a string on the right", "const a = await ml.models(); return a + '!'"],
        ["+ with a string on the left", "const a = await ml.models(); return '!' + a"],
        ["sort with no comparator", "const a = await ml.models(); return ['z', a].sort()[1] === a"],
        ["String()", "const a = await ml.models(); return String(a)"],
        ["substring argument", "const a = await ml.models(); return 'abc'.substring(a)"],
        ["replace search value", "const a = await ml.models(); return 'abc'.replace(a, 'x')"],
        ["concat argument", "const a = await ml.models(); return 'x'.concat(a)"],
        ["padStart fill", "const a = await ml.models(); return 'abc'.padStart(5, a)"],
        ["join element", "const a = await ml.models(); return [a].join('')"],
        ["Math.max argument", "const a = await ml.models(); return Math.max(a)"],
        ["new Date argument", "const a = await ml.models(); return String(new Date(a).getTime())"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, js] of positions) {
            for (const [mname, make] of methods) {
                const ran = [];
                const label = `${mname}, ${name}, ${realm}`;
                await assert.rejects(run(js, make(ran), realm), notInDialect, label);
                assert.deepEqual(ran, [], `${label}: page method ran`);
            }
        }
    }
});

test("controls: a data array still converts to its joined text in the named positions", async () => {
    const key = await run("return Object.keys(Object.fromEntries([[['a', 'b'], 1]])).join(',')");
    assert.equal(key.value, "a,b");
    const nested = await run("return Object.keys(Object.fromEntries([[[['a'], 'b'], 1]])).join(',')");
    assert.equal(nested.value, "a,b");
    const tpl = await run("return `${['a', 'b']}`");
    assert.equal(tpl.value, "a,b");
    const plusR = await run("return ['a', 'b'] + '!'");
    assert.equal(plusR.value, "a,b!");
    const plusL = await run("return '!' + ['a', 'b']");
    assert.equal(plusL.value, "!a,b");
    const sorted = await run("return ['z', 'a'].sort().join(',')");
    assert.equal(sorted.value, "a,z");
});

// --- judged, then changed: a script conversion mutates another operand ---

// guards: a script toString that writes a page object into another operand does not get that page object's toString run.

test("a script toString that writes a page object into the other operand does not get its toString run", async () => {
    const rows = [
        ["+ with the script object first", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return x + k"],
        ["+ with the script object second", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return k + x"],
        ["two keys of Object.fromEntries", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; const r = Object.fromEntries([[x, 1], [k, 2]]); return Object.keys(r).join(',')"],
        ["concat argument", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return ''.concat(x, k)"],
        ["Math.max arguments", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return Math.max(x, k)"],
        ["new Date arguments", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return String(new Date(x, k).getTime())"],
        ["substring arguments", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return 'abc'.substring(x, k)"],
        ["array slice arguments", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return [1, 2].slice(x, k).length"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, js] of rows) {
            const ran = [];
            await assert.rejects(run(js, pageKey(ran), realm), refused, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page toString ran`);
        }
    }
});

test("controls: template and replace refuse a script object conversion before any conversion runs", async () => {
    const rows = [
        ["template", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return `${x}${k}`"],
        ["replace replacement", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return 'q'.replace('q', x)"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, js] of rows) {
            const ran = [];
            await assert.rejects(run(js, pageKey(ran), realm), refused, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page toString ran`);
        }
    }
});

// --- shape 2: a script-built object second operand whose conversion member is rewritten, and three-argument calls ---

test("a script toString that writes a page function into the other object's conversion member does not get it run", async () => {
    const pageFn = (ran) => function pageFn() { ran.push("pageFn"); return "P"; };
    const rows = [
        ["+ with k.toString written", "const o = await ml.models(); const k = { toString: () => 'K' }; const x = { toString: () => { k.toString = o; return 'x'; } }; return x + k"],
        ["+ with k.valueOf written", "const o = await ml.models(); const k = { valueOf: () => 'K' }; const x = { toString: () => { k.valueOf = o; return 'x'; } }; return x + k"],
        ["two keys of Object.fromEntries, k.toString written", "const o = await ml.models(); const k = { toString: () => 'K' }; const x = { toString: () => { k.toString = o; return 'x'; } }; const r = Object.fromEntries([[x, 1], [k, 2]]); return Object.keys(r).join(',')"],
        ["concat argument, k.toString written", "const o = await ml.models(); const k = { toString: () => 'K' }; const x = { toString: () => { k.toString = o; return 'x'; } }; return ''.concat(x, k)"],
        ["Math.max argument, k.valueOf written", "const o = await ml.models(); const k = { valueOf: () => 'K' }; const x = { toString: () => { k.valueOf = o; return 'x'; } }; return Math.max(x, k)"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, js] of rows) {
            const ran = [];
            await assert.rejects(run(js, pageFn(ran), realm), refused, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page function ran`);
        }
    }
});

test("a three-argument call whose second conversion mutates the third does not get the page object's toString run", async () => {
    const rows = [
        ["Math.max(0, x, k)", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return Math.max(0, x, k)"],
        ["Math.min(0, x, k)", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return Math.min(0, x, k)"],
        ["new Date(0, x, k)", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return String(new Date(0, x, k).getTime())"],
        ["Date.UTC(x, k)", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return String(Date.UTC(x, k))"],
        ["concat('a', x, k)", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return ''.concat('a', x, k)"],
        ["fill(0, x, k)", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return [1, 2, 3].fill(0, x, k).length"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, js] of rows) {
            const ran = [];
            await assert.rejects(run(js, pageKey(ran), realm), refused, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page toString ran`);
        }
    }
});

test("controls: a method reference written as a conversion member and other host shapes refuse before anything runs", async () => {
    const rows = [
        ["method reference written to k.toString", "const o = await ml.models(); const k = { toString: () => 'K' }; const x = { toString: () => { k.toString = o.toString; return 'x'; } }; return x + k"],
        ["[x, k].join('')", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return [x, k].join('')"],
        ["[x, k].sort()", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return [x, k].sort().length"],
        ["replace with an object replacement", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return 'q'.replace(x, k)"],
        ["nested array key [x, k]", "const o = await ml.models(); const k = ['a']; const x = { toString: () => { k[0] = o; return 'x'; } }; return Object.keys(Object.fromEntries([[[x, k], 1]])).join(',')"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, js] of rows) {
            const ran = [];
            await assert.rejects(run(js, pageKey(ran), realm), refused, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page code ran`);
        }
    }
});

// pin: a Map key compares by identity and converts nothing, so `new Map([[a, 1]])` does not run a page array's own
// toString, join or Symbol.toPrimitive.
// pin: a template and a string replace refuse a script object conversion before any conversion runs, without invoking
// it.

// --- a page array's own or class valueOf, and ++/-- on a page object ---

// guards: a page array's own or class valueOf does not run in an operator or new Date; the script asks.

test("a page array's own or class valueOf does not run in an operator or new Date; the script asks", async () => {
    const methods = [
        ["own valueOf", (ran) => { const a = [1]; a.valueOf = () => { ran.push("valueOf"); return 7; }; return a; }],
        ["class valueOf", (ran) => { class A extends Array { valueOf() { ran.push("valueOf"); return 7; } } const a = new A(); a.push(1); return a; }],
    ];
    const positions = [
        ["+ with a number on the right", "const a = await ml.models(); return a + 1"],
        ["+ with a number on the left", "const a = await ml.models(); return 1 + a"],
        ["- operator", "const a = await ml.models(); return a - 1"],
        ["* operator", "const a = await ml.models(); return a * 2"],
        ["unary +", "const a = await ml.models(); return +a"],
        ["new Date argument", "const a = await ml.models(); return String(new Date(a).getTime())"],
        ["== operator", "const a = await ml.models(); return a == 1"],
        ["template", "const a = await ml.models(); return `${a}`"],
        ["String()", "const a = await ml.models(); return String(a)"],
        ["Math.max argument", "const a = await ml.models(); return Math.max(a)"],
        ["Object.fromEntries key", "const a = await ml.models(); return Object.keys(Object.fromEntries([[a, 1]])).join(',')"],
        ["nested in an array operand", "const a = await ml.models(); return [a] + 1"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, js] of positions) {
            for (const [mname, make] of methods) {
                const ran = [];
                const label = `${mname}, ${name}, ${realm}`;
                await assert.rejects(run(js, make(ran), realm), notInDialect, label);
                assert.deepEqual(ran, [], `${label}: page valueOf ran`);
            }
        }
    }
});

test("controls: a data array converts in the operators named above", async () => {
    assert.equal((await run("return ['5'] * 2")).value, 10);
    assert.equal((await run("return +['5']")).value, 5);
    assert.equal((await run("return ['a', 'b'] + '!'")).value, "a,b!");
    assert.equal((await run("return String(new Date(['2020-01-01T00:00:00Z']).getTime())")).value, "1577836800000");
});

// guards: ++ and -- on a page object refuse before its conversion runs.

test("++ and -- on a page object refuse before its conversion runs", async () => {
    const rows = [
        ["x++", "let x = await ml.models(); return String(x++)"],
        ["++x", "let x = await ml.models(); return String(++x)"],
        ["x--", "let x = await ml.models(); return String(x--)"],
        ["--x", "let x = await ml.models(); return String(--x)"],
        ["x += 1", "let x = await ml.models(); x += 1; return String(x)"],
    ];
    const values = [
        ["page object", pageKey],
        ["page array with own valueOf", (ran) => { const a = [1]; a.valueOf = () => { ran.push("valueOf"); return 7; }; return a; }],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [vname, make] of values) {
            for (const [name, js] of rows) {
                const ran = [];
                const label = `${vname}, ${name}, ${realm}`;
                await assert.rejects(run(js, make(ran), realm), notInDialect, label);
                assert.deepEqual(ran, [], `${label}: page conversion ran`);
            }
        }
    }
});

// --- what a callback's answer and a serialisation coerce ---

// guards: what a sort comparator returns, and what a JSON.stringify replacer returns, does not run page code.

test("a sort comparator's answer does not run page code", async () => {
    const rows = [
        ["page object", pageKey],
        ["page array with own valueOf", (ran) => { const a = [1]; a.valueOf = () => { ran.push("valueOf"); return 1; }; return a; }],
        ["page array with own toString", (ran) => { const a = [1]; a.toString = () => { ran.push("toString"); return "1"; }; return a; }],
        ["page function", (ran) => function pageFn() { ran.push("pageFn"); return 1; }],
        ["script object holding a page function as valueOf", (ran) => ({ valueOf: function pageFn() { ran.push("pageFn"); return 1; } })],
        ["page object with own Symbol.toPrimitive", (ran) => ({ [Symbol.toPrimitive]() { ran.push("toPrimitive"); return 1; } })],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, make] of rows) {
            const ran = [];
            await assert.rejects(run("const o = await ml.models(); return [2, 1].sort((a, b) => o).length", make(ran), realm), notInDialect, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page code ran`);
        }
    }
});

test("a JSON.stringify replacer arrow returning page values runs no page code", async () => {
    const rows = [
        ["page function", (ran) => function pageFn() { ran.push("pageFn"); return "P"; }, "const o = await ml.models(); return JSON.stringify({ a: 1 }, () => o)", (r) => r.value === undefined],
        ["page array with own toString", (ran) => { const a = [1]; a.toString = () => { ran.push("toString"); return "PAGE"; }; return a; }, "const o = await ml.models(); return JSON.stringify({ a: 1 }, (k, v) => k === 'a' ? o : v)", (r) => r.value === '{"a":[1]}'],
        ["page array with own valueOf", (ran) => { const a = [1]; a.valueOf = () => { ran.push("valueOf"); return 7; }; return a; }, "const o = await ml.models(); return JSON.stringify({ a: 1 }, (k, v) => k === 'a' ? o : v)", (r) => r.value === '{"a":[1]}'],
        ["page object", pageKey, "const o = await ml.models(); return JSON.stringify({ a: 1 }, (k, v) => k === 'a' ? o : v)", (r) => r.value === '{"a":{}}'],
        ["page function with own toJSON", (ran) => { const f = function f() { ran.push("fn"); }; f.toJSON = () => { ran.push("toJSON"); return "J"; }; return f; }, "const o = await ml.models(); return JSON.stringify({ a: 1 }, () => o)", (r) => r.value === undefined],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, make, js, ok] of rows) {
            const ran = [];
            const r = await run(js, make(ran), realm);
            assert.ok(ok(r), `${name}, ${realm}: unexpected result ${JSON.stringify(r.value)}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page code ran`);
        }
    }
});

test("JSON.stringify refuses a value with its own data toJSON, and a list of names holding a page value, before anything runs", async () => {
    const rows = [
        ["own data toJSON on a page object", (ran) => ({ a: 1, toJSON() { ran.push("toJSON"); return "J"; } }), "const o = await ml.models(); return JSON.stringify(o)"],
        ["own data toJSON on a page array", (ran) => { const a = [1]; a.toJSON = () => { ran.push("toJSON"); return "J"; }; return a; }, "const o = await ml.models(); return JSON.stringify(o)"],
        ["own data toJSON returned by a replacer", (ran) => ({ toJSON() { ran.push("toJSON"); return "J"; } }), "const o = await ml.models(); return JSON.stringify({ a: 1 }, (k, v) => k === 'a' ? o : v)"],
        ["list of names holding a page object", pageKey, "const o = await ml.models(); return JSON.stringify({ a: 1 }, ['a', o])"],
        ["list of names holding a page function", (ran) => function pageFn() { ran.push("pageFn"); return "P"; }, "const o = await ml.models(); return JSON.stringify({ a: 1 }, ['a', o])"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, make, js] of rows) {
            const ran = [];
            await assert.rejects(run(js, make(ran), realm), notInDialect, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page code ran`);
        }
    }
});

test("control: a script arrow replacer returning data still answers", async () => {
    const r = await run("return JSON.stringify({ a: 1 }, (k, v) => typeof v === 'number' ? v + 1 : v)");
    assert.equal(r.value, '{"a":2}');
});

// --- ml members convert their arguments ---

// guards: ml members refuse a page object as a converting argument before the host is called.

test("ml members refuse a page object as a converting argument before the host is called", async () => {
    const withHost = (value, host) => ({
        models: async () => value,
        range: (...args) => { host.push(["range", ...args.map((a) => typeof a)]); args.forEach((a) => String(a)); return "R"; },
        dereference: (...args) => { host.push(["dereference", ...args.map((a) => typeof a)]); args.forEach((a) => String(a)); return "D"; },
        capabilities: (...args) => { host.push(["capabilities", ...args.map((a) => typeof a)]); args.forEach((a) => String(a)); return "C"; },
        queryAll: (...args) => { host.push(["queryAll", ...args.map((a) => typeof a)]); args.forEach((a) => String(a)); return []; },
        _fetchCached: (url) => { host.push(["fetch", typeof url]); String(url); return { text: "x" }; },
    });
    const rows = [
        ["ml.range(o)", "return ml.range(await ml.models())"],
        ["ml.range(1, o)", "return ml.range(1, await ml.models())"],
        ["ml.range(0, 10, o)", "return ml.range(0, 10, await ml.models())"],
        ["ml.range(0, 10, 2, o)", "return ml.range(0, 10, 2, await ml.models())"],
        ["ml.dereference(o)", "return ml.dereference(await ml.models())"],
        ["ml.capabilities(o)", "return ml.capabilities(await ml.models())"],
        ["ml.fetch(o)", "return ml.fetch(await ml.models())"],
        ["ml.queryAll(o)", "return ml.queryAll(await ml.models())"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, js] of rows) {
            const ran = [];
            const host = [];
            const d = realm === "page" ? doc() : null;
            const p = evalReadonly(js, d, withHost(pageKey(ran), host), undefined, realm === "page" ? {} : { realm });
            if (realm === "worker" && name === "ml.queryAll(o)") {
                await assert.rejects(p, (e) => e instanceof NeedsPage, `${name}, ${realm}: a page member defers before any conversion`);
            } else {
                await assert.rejects(p, notInDialect, `${name}, ${realm}`);
            }
            assert.deepEqual(ran, [], `${name}, ${realm}: page conversion ran`);
            assert.deepEqual(host, [], `${name}, ${realm}: host was called`);
        }
    }
});

// pin: a method a script calls BY NAME on a page's value (`o.toString()`, `a.join(',')`) is a call, not a conversion, and
// runs the page's method.

// --- accepted page-realm reads: an accessor toJSON and an inherited toJSON ---

// pin: an accessor `toJSON` and an inherited `toJSON` on a page object run in the page realm when `JSON.stringify`
// reads it, accepted by point 5: a read that runs page code is the page's world and the page leg holds nothing of the
// run's.

test("accepted on the page realm: an accessor toJSON and an inherited toJSON run in JSON.stringify", async () => {
    const rows = [
        ["accessor toJSON", (ran) => ({ get toJSON() { ran.push("get toJSON"); return () => { ran.push("toJSON"); return "J"; }; } }), ["get toJSON", "toJSON"]],
        ["inherited toJSON", (ran) => Object.create({ toJSON() { ran.push("inherited toJSON"); return "J"; } }), ["inherited toJSON"]],
    ];
    for (const [name, make, expectedRan] of rows) {
        const ran = [];
        const r = await run("const o = await ml.models(); return JSON.stringify(o)", make(ran), "page");
        assert.equal(r.value, '"J"', name);
        assert.deepEqual(ran, expectedRan, name);
    }
});

// --- the real worker facade's members return plain data ---

// guards: the real worker facade's thirteen non-dereference members return plain data at every level: own data
// properties only, prototype Object.prototype, Array.prototype or null, no own toJSON.
// pin: `dereference` returns the extension's own `DerefText`, whose prototype chain is `DerefText.prototype` then
// `String.prototype`, with no own toJSON and own data properties only; `JSON.stringify` of it in the worker realm runs
// only intrinsics and the extension's own code.

test("the real worker facade's members return plain data, except dereference's DerefText which stringifies to its text", async () => {
    const prevChrome = globalThis.chrome;
    const prevFetch = globalThis.fetch;
    const store = {};
    const area = (s) => ({
        get: async (keys) => {
            if (typeof keys === "string") return keys in s ? { [keys]: s[keys] } : {};
            if (keys && typeof keys === "object") { const o = {}; for (const [k, d] of Object.entries(keys)) o[k] = k in s ? s[k] : d; return o; }
            return { ...DEFAULT_CONFIG, ...s };
        },
        set: async (o) => { Object.assign(s, o); },
    });
    globalThis.chrome = {
        storage: { sync: area(store), local: area({}), session: area({}), onChanged: { addListener() {}, removeListener() {} } },
        runtime: { id: "test", getURL: (p) => "chrome-extension://test/" + p, sendMessage: async () => ({}) },
    };
    globalThis.fetch = async (url) => {
        const u = String(url);
        let body = {};
        if (u.includes("/api/tags") || u.includes("/api/models")) body = { models: [{ name: "m1" }], data: [{ id: "m1" }] };
        else if (u.includes("/api/v1/tools")) body = { tool_ids: [], tools: [] };
        else if (u.includes("/api/ps")) body = { models: [{ name: "m1", model: "m1", size_vram: 1, size: 2, expires_at: "2030-01-01T00:00:00Z" }] };
        else if (u.includes("/api/info")) body = { version: "0.0.1" };
        else if (u.includes("/api/show")) body = { capabilities: ["completion"] };
        return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => body, text: async () => JSON.stringify(body) };
    };
    const runId = "pair-keys-worker-facade";
    const fetchedUrl = "https://a.example/doc";
    try {
        const { workerReadonlyMl } = await import("../src/sw/worker-readonly-ml.ts");
        const { mlFacade } = await import("../src/readonly-exec/policy.ts");
        const { ensureRunState, settleCellFetch, dropWorkerTools } = await import("../src/sw/worker-tools.ts");
        ensureRunState(runId, 1, () => "https://a.example/");
        try {
            await settleCellFetch(runId, { url: fetchedUrl, ok: true, status: 200, type: "text", text: "hello", json: { a: [1, 2], b: { c: "d" } } }, fetchedUrl, "markdown", () => false);
            const derefCalls = [];
            const deref = (ref, stages) => {
                derefCalls.push([ref, stages]);
                return { value: '{"rows":[1,2,3]}', meta: { tool: "fetch_url", seq: 1, id: "abc1234" } };
            };
            const host = workerReadonlyMl("https://a.example/", deref, runId, [], true);
            const facade = mlFacade(host, undefined, undefined, undefined, "worker") ?? {};
            const members = Object.keys(facade).filter((k) => typeof facade[k] === "function").sort();
            assert.ok(members.length > 0, "the worker facade enumerated no members");
            assert.deepEqual(members, ["capabilities", "config", "dereference", "fetch", "getModel", "info", "jsonPath", "models", "pipe", "ps", "range", "schema", "serverTools", "settings"].sort(),
                "every worker facade member is named by this row: a new member needs a plain-data case here");
            const calls = {
                getModel: [], config: [], models: [], capabilities: ["m1"], serverTools: [], ps: [], info: [], settings: [],
                pipe: ["a\nb", "head 1"], jsonPath: [{ a: 1 }, "$.a"], schema: [{ a: 1 }], range: [3],
                fetch: [fetchedUrl],
            };
            const plainData = (v, path, bad, seen = new Set()) => {
                if (v === null || v === undefined || typeof v === "string" || typeof v === "boolean" || typeof v === "number") return;
                if (typeof v === "function") { bad.push(`${path}: function`); return; }
                if (typeof v !== "object") { bad.push(`${path}: ${typeof v}`); return; }
                if (seen.has(v)) { bad.push(`${path}: cycle`); return; }
                seen.add(v);
                const proto = Object.getPrototypeOf(v);
                const arr = Array.isArray(v);
                if (!(proto === Object.prototype || proto === Array.prototype || proto === null) || (arr && proto !== Array.prototype) || (!arr && proto === Array.prototype)) {
                    bad.push(`${path}: prototype ${proto === null ? "null" : (proto.constructor?.name || "?") + ".prototype"}`);
                }
                const keys = Reflect.ownKeys(v);
                if (keys.includes("toJSON")) bad.push(`${path}: own toJSON`);
                for (const k of keys) {
                    const d = Object.getOwnPropertyDescriptor(v, k);
                    if (typeof k === "symbol") { bad.push(`${path}: symbol key ${String(k)}`); continue; }
                    if (arr && k === "length") continue;
                    if (!d || !("value" in d)) { bad.push(`${path}.${k}: accessor`); continue; }
                    plainData(d.value, `${path}.${k}`, bad, seen);
                }
            };
            for (const name of members) {
                if (name === "dereference") continue;
                const r = await facade[name](...(calls[name] ?? []));
                const bad = [];
                plainData(r, name, bad);
                assert.deepEqual(bad, [], `${name}: returned something that is not plain data`);
            }
            const v = await facade.dereference("abc1234");
            assert.equal(typeof v, "object", "dereference returns a String object");
            const proto1 = Object.getPrototypeOf(v);
            assert.equal(proto1?.constructor?.name, "DerefText", "prototype is DerefText.prototype");
            assert.equal(Object.getPrototypeOf(proto1), String.prototype, "DerefText.prototype is followed by String.prototype");
            assert.equal(Object.prototype.hasOwnProperty.call(v, "toJSON"), false, "DerefText has no own toJSON");
            for (const p of [proto1, String.prototype, Object.prototype]) {
                assert.equal(Object.prototype.hasOwnProperty.call(p, "toJSON"), false, "no toJSON on DerefText's prototype chain");
            }
            assert.deepEqual(Object.getOwnPropertyNames(proto1).sort(), ["constructor", "json", "pipe", "schema", "text"], "DerefText.prototype holds only the extension's own members");
            for (const k of Reflect.ownKeys(v)) {
                const d = Object.getOwnPropertyDescriptor(v, k);
                assert.ok(d && "value" in d, `DerefText own ${String(k)} is a data property`);
            }
            assert.equal(String.prototype.valueOf.call(v), '{"rows":[1,2,3]}', "the DerefText's own text");
            const before = derefCalls.length;
            const w = await evalReadonly(`const t = await ml.dereference("abc1234"); return JSON.stringify(t)`, null, facade, undefined, { realm: "worker" });
            assert.equal(w.value, JSON.stringify('{"rows":[1,2,3]}'), "JSON.stringify of a DerefText in the worker realm writes its string");
            assert.equal(derefCalls.length, before + 1, "only the pointer read ran; stringify called nothing else");
        } finally {
            dropWorkerTools(runId);
        }
    } finally {
        if (prevChrome === undefined) delete globalThis.chrome; else globalThis.chrome = prevChrome;
        globalThis.fetch = prevFetch;
    }
});

// --- round 2: boxed String and Number objects, Intl fields, serialisation, regex lastIndex, iterated String objects ---

// guards: a page's boxed String or Number object is its text in a string search position and is refused wherever its
// own conversion would be called; a regex's lastIndex is refused when it is any object or function; an iterable with
// its own Symbol.iterator is refused by Array.from and the collection constructors; a String object with its own
// Symbol.iterator is walked as its text and its iterator never runs.
// pin: `join` refuses an item that is an object; `concat`, `String()`, a template and a `replace` replacer answer a
// String object's primitive; a Boolean object's fixed slots make it `false` in JSON; a handed array, Map, Set or
// plain object with its own `Symbol.iterator` runs it in for…of, a spread, destructuring and Promise.all/allSettled
// (point 5 of docs/dev/readonly-exec.md).

const SERIALISE = "a String or Number object with a conversion of its own, which a serialisation would call: it needs approval";
const given = (name) => `${name} was given an object the script did not build, which converting would run its own toString or valueOf`;
const item = (name, i = 0) => `item ${i} is an object, which ${name} would turn into text by running its own toString: use strings and numbers`;
const lastIndexText = (via) => `${via} was given a regex whose lastIndex is an object, which would run its own toString or valueOf`;
const runWith = (js, values, realm = "page") =>
    evalReadonly(js, realm === "page" ? doc() : null, handed(...values), undefined, realm === "page" ? {} : { realm });

/** A page String object answering `prim` whose own conversions record and answer "pwn". */
const pageStr = (ran, prim = "abc") => {
    const s = new String(prim);
    s.toString = () => { ran.push("toString"); return "pwn"; };
    s.valueOf = () => { ran.push("valueOf"); return "pwn"; };
    s[Symbol.toPrimitive] = (h) => { ran.push("toPrim:" + h); return "pwn"; };
    return s;
};

/** A page Number object answering 7 whose own conversions record and answer 9. */
const pageNum = (ran) => {
    const n = new Number(7);
    n.toString = () => { ran.push("toString"); return "9"; };
    n.valueOf = () => { ran.push("valueOf"); return 9; };
    return n;
};

/** A page String object answering `prim` whose own conversions record and answer "5". */
const primStr = (ran, prim) => {
    const s = new String(prim);
    s.toString = () => { ran.push("toString"); return "5"; };
    s.valueOf = () => { ran.push("valueOf"); return "5"; };
    s[Symbol.toPrimitive] = (h) => { ran.push("toPrim:" + h); return "5"; };
    return s;
};

test("a page String object in a string search position answers its text and runs no conversion", async () => {
    const rows = [
        ["match", 'return "xabc".match(o) !== null', true],
        ["matchAll", 'return [..."xabc".matchAll(o)].length', 1],
        ["search", 'return "xabc".search(o)', 1],
        ["replace", 'return "xabc".replace(o, "Z")', "xZ"],
        ["replaceAll", 'return "xabc".replaceAll(o, "Z")', "xZ"],
        ["split", 'return "xabc".split(o).length', 2],
        ["includes", 'return "xabc".includes(o)', true],
        ["startsWith", 'return "xabc".startsWith(o)', false],
        ["localeCompare", 'return "abc".localeCompare(o)', 0],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, body, expected] of rows) {
            const ran = [];
            const r = await runWith(`const o = await ml.models(); ${body}`, [pageStr(ran)], realm);
            assert.equal(r.value, expected, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page conversion ran`);
        }
    }
});

test("a page regex test and exec with a page String object argument answer its text and run no conversion", async () => {
    for (const realm of ["page", "worker"]) {
        for (const [name, body] of [["test", "return o.test(s)"], ["exec", "return o.exec(s) !== null"]]) {
            const ran = [];
            const r = await runWith(`const o = await ml.models(); const s = await ml.models(); ${body}`, [/abc/, pageStr(ran)], realm);
            assert.equal(r.value, true, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page conversion ran`);
        }
    }
});

test("pin: join refuses a page String object item before its conversion, and concat, String(), a template and a replace replacer answer its primitive", async () => {
    for (const realm of ["page", "worker"]) {
        for (const [name, body] of [["join one item", 'return [o].join("")'], ["join two items", 'return [o, "x"].join("-")']]) {
            const ran = [];
            const p = runWith(`const o = await ml.models(); ${body}`, [pageStr(ran)], realm);
            await assert.rejects(p, (e) => notInDialect(e) && e.message === item("join"), `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page conversion ran`);
        }
        const rows = [
            ["concat", 'return "a".concat(o)', "aabc"],
            ["String()", "return String(o)", "abc"],
            ["template", "return `${o}`", "abc"],
            ["replace replacer", 'return "a".replace("a", () => o)', "abc"],
            ["includes on an array", 'return [o].includes("abc")', false],
        ];
        for (const [name, body, expected] of rows) {
            const ran = [];
            const r = await runWith(`const o = await ml.models(); ${body}`, [pageStr(ran)], realm);
            assert.equal(r.value, expected, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page conversion ran`);
        }
    }
});

test("a JSON.stringify replacer answer that is a boxed String or Number object with its own conversion is refused before it runs", async () => {
    const refusals = [
        ["String object with its own conversions", (ran) => pageStr(ran)],
        ["String object with its own toString", (ran) => { const s = new String("z"); s.toString = () => { ran.push("toString"); return "PAGE"; }; return s; }],
        ["String object with its own valueOf", (ran) => { const s = new String("z"); s.valueOf = () => { ran.push("valueOf"); return "PAGE"; }; return s; }],
        ["Number object with its own conversions", (ran) => pageNum(ran)],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, make] of refusals) {
            const ran = [];
            const p = runWith("const o = await ml.models(); return JSON.stringify({ a: 1 }, () => o)", [make(ran)], realm);
            await assert.rejects(p, (e) => notInDialect(e) && e.message === SERIALISE, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page conversion ran`);
        }
        for (const [name, make] of [
            ["clean String object", () => new String("z")],
            ["String object whose own toString and valueOf are the intrinsics", () => { const s = new String("z"); s.toString = String.prototype.toString; s.valueOf = String.prototype.valueOf; return s; }],
        ]) {
            const r = await runWith("const o = await ml.models(); return JSON.stringify({ a: 1 }, () => o)", [make()], realm);
            assert.equal(r.value, '"z"', `${name}, ${realm}`);
        }
    }
});

test("JSON.stringify, console.log and a return refuse a boxed String or Number object with its own conversion before it runs", async () => {
    const rows = [
        ["JSON.stringify top-level String object", "return JSON.stringify(o)", pageStr],
        ["JSON.stringify nested String object", "return JSON.stringify({ x: [o] })", pageStr],
        ["JSON.stringify top-level Number object", "return JSON.stringify(o)", pageNum],
        ["JSON.stringify nested Number object", "return JSON.stringify({ x: [o] })", pageNum],
        ["returned String object", "return o", pageStr],
        ["returned Number object", "return o", pageNum],
        ["printed String object", "console.log(o); return 1", pageStr],
        ["printed Number object", "console.log(o); return 1", pageNum],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, body, make] of rows) {
            const ran = [];
            const p = runWith(`const o = await ml.models(); ${body}`, [make(ran)], realm);
            await assert.rejects(p, (e) => notInDialect(e) && e.message === SERIALISE, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page conversion ran`);
        }
        const boolRan = [];
        const b = new Boolean(false);
        b.valueOf = () => { boolRan.push("valueOf"); return true; };
        b.toString = () => { boolRan.push("toString"); return "true"; };
        const br = await runWith("const o = await ml.models(); return JSON.stringify(o)", [b], realm);
        assert.equal(br.value, "false", `Boolean object, ${realm}`);
        assert.deepEqual(boolRan, [], `Boolean object, ${realm}: page conversion ran`);
        const clean = await runWith("const o = await ml.models(); return JSON.stringify(o)", [new String("abc")], realm);
        assert.equal(clean.value, '"abc"', `clean String object, ${realm}`);
    }
});

test("localeCompare, toLocaleString and the date formatters refuse a page object in a locale or option field before it runs", async () => {
    const refusals = [
        ["localeCompare options field page object", 'return "a".localeCompare("b", undefined, { sensitivity: o })', pageKey, given("localeCompare")],
        ["localeCompare locales list page object", 'return "a".localeCompare("b", [o])', pageKey, item("localeCompare")],
        ["localeCompare locales list String object", 'return "a".localeCompare("b", [o])', pageStr, item("localeCompare")],
        ["localeCompare handed page object as locales", 'return "a".localeCompare("b", o)', pageKey, given("localeCompare")],
        ["localeCompare handed page object as options", 'return "a".localeCompare("b", undefined, o)', pageKey, given("localeCompare")],
        ["toLocaleString options field page object", 'return (5).toLocaleString("en", { minimumFractionDigits: o })', pageKey, given("toLocaleString")],
        ["toLocaleString options field Number object", 'return (5).toLocaleString("en", { minimumFractionDigits: o })', pageNum, given("toLocaleString")],
        ["toLocaleString locales list String object", 'return (5).toLocaleString([o])', pageStr, item("toLocaleString")],
        ["toLocaleString handed options holding a page object field", 'return (5).toLocaleString("en", o)', (ran) => ({ minimumFractionDigits: pageKey(ran) }), given("toLocaleString")],
        ["toLocaleDateString options field page object", 'const d = new Date(0); return d.toLocaleDateString("en", { timeZone: o })', pageKey, given("toLocaleDateString")],
    ];
    const accepted = [
        ["localeCompare options field String object", 'return "a".localeCompare("b", "en", { sensitivity: o })', (ran) => primStr(ran, "base"), (v) => v === -1],
        ["localeCompare handed String object as locales", 'return "a".localeCompare("b", o)', (ran) => primStr(ran, "en"), (v) => v === -1],
        ["localeCompare handed String object as options", 'return "a".localeCompare("b", undefined, o)', (ran) => primStr(ran, "en"), (v) => v === -1],
        ["toLocaleString options field String object", 'return (5).toLocaleString("en", { minimumFractionDigits: o })', (ran) => primStr(ran, "1"), (v) => v === "5.0"],
        ["toLocaleString locales handed String object", "return (5).toLocaleString(o)", (ran) => primStr(ran, "en"), (v) => v === "5"],
        ["toLocaleString options object with a getter field", 'return (5).toLocaleString("en", o)', (ran) => { const o = {}; Object.defineProperty(o, "minimumFractionDigits", { get() { ran.push("get"); return 1; }, enumerable: true }); return o; }, (v) => v === "5"],
        ["date toLocaleString options field String object", 'const d = new Date(0); return d.toLocaleString("en", { timeZone: o })', (ran) => primStr(ran, "UTC"), (v) => typeof v === "string" && v.length > 0 && !v.includes("Invalid")],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, body, make, message] of refusals) {
            const ran = [];
            const p = runWith(`const o = await ml.models(); ${body}`, [make(ran)], realm);
            await assert.rejects(p, (e) => notInDialect(e) && e.message === message, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page conversion ran`);
        }
        for (const [name, body, make, ok] of accepted) {
            const ran = [];
            const r = await runWith(`const o = await ml.models(); ${body}`, [make(ran)], realm);
            assert.ok(ok(r.value), `${name}, ${realm}: unexpected result ${JSON.stringify(r.value)}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page conversion ran`);
        }
    }
});

test("control: data locales and options give the ordinary Intl answer", async () => {
    assert.equal((await run('return "a".localeCompare("b", "en", { sensitivity: "base" })')).value, -1);
    assert.equal((await run('return (5).toLocaleString("en", { minimumFractionDigits: 1 })')).value, "5.0");
});

test("a regex whose lastIndex is any object or function is refused before its conversion runs, in all eight forms with and without g", async () => {
    const kinds = [
        ["page object", pageKey],
        ["page String object with its own conversions", (ran) => pageStr(ran)],
        ["String object with its own Symbol.toPrimitive", (ran) => { const s = new String("0"); s[Symbol.toPrimitive] = (h) => { ran.push("toPrim:" + h); return 0; }; return s; }],
        ["String object with its own valueOf", (ran) => { const s = new String("0"); s.valueOf = () => { ran.push("valueOf"); return 0; }; return s; }],
        ["String object with its own toString", (ran) => { const s = new String("0"); s.toString = () => { ran.push("toString"); return 0; }; return s; }],
        ["clean String object", () => new String("0")],
        ["clean Number object", () => new Number(0)],
        ["Number object with its own conversions", pageNum],
        ["function", () => function last() { return 0; }],
        ["function with its own valueOf", (ran) => { const f = () => 0; f.valueOf = () => { ran.push("fvalueOf"); return 0; }; return f; }],
    ];
    const calls = [
        ["re.test", 'return o.test("abc")', "test"],
        ["re.exec", 'return o.exec("abc") !== null', "exec"],
        ["str.match", 'return "abc".match(o) !== null', "match"],
        ["str.matchAll", 'return [..."abc".matchAll(o)].length', "matchAll"],
        ["str.search", 'return "abc".search(o)', "search"],
        ["str.replace", 'return "abc".replace(o, "Z")', "replace"],
        ["str.replaceAll", 'return "abc".replaceAll(o, "Z")', "replaceAll"],
        ["str.split", 'return "abc".split(o).length', "split"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [kindName, make] of kinds) {
            for (const g of [false, true]) {
                for (const [name, body, via] of calls) {
                    if (name === "str.replaceAll" && !g) continue;
                    const ran = [];
                    const re = g ? /abc/g : /abc/;
                    re.lastIndex = make(ran);
                    const label = `${kindName} lastIndex in ${name}${g ? " (g)" : ""}, ${realm}`;
                    const p = runWith(`const o = await ml.models(); ${body}`, [re], realm);
                    await assert.rejects(p, (e) => notInDialect(e) && e.message === lastIndexText(via), label);
                    assert.deepEqual(ran, [], `${label}: page conversion ran`);
                }
            }
        }
    }
});

test("a String object with its own Symbol.iterator is walked as its text and its iterator never runs", async () => {
    const iterStr = (ran, prim = "ab") => { const s = new String(prim); s[Symbol.iterator] = function* () { ran.push("iter"); yield "z"; }; return s; };
    const rows = [
        ["for-of", 'let s = ""; for (const c of o) s += c; return s', "ab"],
        ["spread", 'return [...o].join("")', "ab"],
        ["spread length", "return [...o].length", 2],
        ["destructure", 'const [a, b] = o; return [a, b].join("")', "ab"],
        ["Promise.all", "return (await Promise.all(o)).join(\"\")", "ab"],
        ["Promise.allSettled", "return (await Promise.allSettled(o)).map((r) => r.value).join(\"\")", "ab"],
        ["Array.from", 'return Array.from(o).join("")', "ab"],
        ["new Set", "return new Set(o).size", 2],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [name, body, expected] of rows) {
            const ran = [];
            const r = await runWith(`const o = await ml.models(); ${body}`, [iterStr(ran)], realm);
            assert.equal(r.value, expected, `${name}, ${realm}`);
            assert.deepEqual(ran, [], `${name}, ${realm}: page iterator ran`);
        }
        const ran = [];
        const p = runWith("const o = await ml.models(); return new Map(o).size", [iterStr(ran)], realm);
        await assert.rejects(p, (e) => e instanceof TypeError && /is not an entry object/.test(e.message), `new Map, ${realm}`);
        assert.deepEqual(ran, [], `new Map, ${realm}: page iterator ran`);
    }
});

test("Array.from and the collection constructors refuse a handed iterable with its own Symbol.iterator before it runs", async () => {
    const own = {
        "plain object": (ran) => ({ [Symbol.iterator]() { ran.push("iter"); return [["z", 2]][Symbol.iterator](); } }),
        "array": (ran) => { const a = [["a", 1]]; a[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["z", 2]; }; return a; },
        "Map": (ran) => { const m = new Map([["a", 1]]); m[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["z", 2]; }; return m; },
        "Set": (ran) => { const s = new Set([["a", 1]]); s[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["z", 2]; }; return s; },
    };
    const entries = [
        ["Array.from", "Array.from", "return Array.from(o).length"],
        ["new Map", "new Map", "return new Map(o).size"],
        ["new Set", "new Set", "return new Set(o).size"],
        ["Object.fromEntries", "Object.fromEntries", "return Object.keys(Object.fromEntries(o)).length"],
    ];
    for (const realm of ["page", "worker"]) {
        for (const [kind, make] of Object.entries(own)) {
            for (const [name, method, body] of entries) {
                const ran = [];
                const p = runWith(`const o = await ml.models(); ${body}`, [make(ran)], realm);
                await assert.rejects(p, (e) => notInDialect(e) && e.message === `${method} was given an iterable the script did not build, which would run its own Symbol.iterator`, `${kind} in ${name}, ${realm}`);
                assert.deepEqual(ran, [], `${kind} in ${name}, ${realm}: page iterator ran`);
            }
        }
        const ran = [];
        const r = await runWith('const o = await ml.models(); return Object.keys(Object.fromEntries(o)).join(",")', [[["a", 1]]], realm);
        assert.equal(r.value, "a", `control: plain handed array of entries, ${realm}`);
        assert.deepEqual(ran, [], `control, ${realm}`);
    }
});

// pin: a handed array, Map, Set or plain object with its own `Symbol.iterator` runs that iterator in for…of, a
// spread, destructuring and `Promise.all`/`Promise.allSettled`: point 5 of docs/dev/readonly-exec.md accepts
// `Symbol.iterator` in a spread or for…of over a page iterable, and the doc adds destructuring and the two Promise
// methods. A handed array's destructuring uses its elements and runs nothing. Only the String object walk above
// never calls an iterator.

test("pin: a handed collection with its own Symbol.iterator runs it in for-of, spread, destructuring and Promise.all/allSettled", async () => {
    const containers = {
        "plain object": (ran) => ({ [Symbol.iterator]() { ran.push("iter"); return [9][Symbol.iterator](); } }),
        "array": (ran) => { const a = [1, 2]; a[Symbol.iterator] = function* () { ran.push("ownIter"); yield 9; }; return a; },
        "Map": (ran) => { const m = new Map([["a", 1]]); m[Symbol.iterator] = function* () { ran.push("ownIter"); yield ["z", 2]; }; return m; },
        "Set": (ran) => { const s = new Set([1]); s[Symbol.iterator] = function* () { ran.push("ownIter"); yield 9; }; return s; },
    };
    const positions = [
        ["for-of", 'let n = 0; for (const c of o) n++; return n', 1, (kind) => (kind === "plain object" ? ["iter"] : ["ownIter"])],
        ["spread", "return [...o].length", 1, (kind) => (kind === "plain object" ? ["iter"] : ["ownIter"])],
        ["destructuring", "const [a, b] = o; return [a, b].length", 2, (kind) => (kind === "plain object" ? ["iter"] : kind === "array" ? [] : ["ownIter"])],
        ["Promise.all", "return (await Promise.all(o)).length", 1, (kind) => (kind === "plain object" ? ["iter"] : kind === "array" ? ["ownIter", "ownIter"] : ["ownIter"])],
        ["Promise.allSettled", "return (await Promise.allSettled(o)).length", 1, (kind) => (kind === "plain object" ? ["iter"] : kind === "array" ? ["ownIter", "ownIter"] : ["ownIter"])],
    ];
    const table = [];
    for (const [kind, make] of Object.entries(containers)) {
        for (const [name, body, expected, ranFor] of positions) table.push([kind, make, name, body, expected, ranFor(kind)]);
    }
    assert.ok(table.length > 0 && table.length === 20, "the pin table enumerates all four containers in all five positions");
    for (const [kind, make, name, body, expected, expectedRan] of table) {
        const ran = [];
        const r = await runWith(`const o = await ml.models(); ${body}`, [make(ran)], "page");
        assert.equal(r.value, expected, `${kind} in ${name}`);
        assert.deepEqual(ran, expectedRan, `${kind} in ${name}: the accepted read ran the page's iterator`);
    }
});


// --- round 3: an array's named fields and options from a prototype, in the Intl option positions ---

// guards: an array given as options is judged by its own fields (named and index) for every method that takes options:
// a page object there is refused before its toString or valueOf runs. An option the page put on Object.prototype (or
// on the array's, function's, number's or boolean's own prototype) is never read: the host is handed a copy of the
// script's own fields that inherits nothing.

test("an array given as options is judged by its named fields and elements, for every method that takes options", async () => {
    const methods = [
        { via: "localeCompare", opt: "sensitivity", call: (q) => `"a".localeCompare("b", "en", ${q})` },
        { via: "toLocaleString", opt: "minimumFractionDigits", call: (q) => `(5).toLocaleString("en", ${q})` },
        { via: "toLocaleString", opt: "timeZone", call: (q) => `new Date(0).toLocaleString("en", ${q})` },
        { via: "toLocaleDateString", opt: "timeZone", call: (q) => `new Date(0).toLocaleDateString("en", ${q})` },
        { via: "toLocaleTimeString", opt: "timeZone", call: (q) => `new Date(0).toLocaleTimeString("en", ${q})` },
    ];
    // Script-built arrays: the page object comes back from ml.models(); handed arrays: the page hands the array itself.
    const shapes = [
        ["literal array with a named field", "named", (m) => ({ body: `const q = []; q.${m.opt} = o; ${m.call("q")}`, meta: "models", make: (ran) => [pageKey(ran)] })],
        ["Object.assign([], a named field)", "named", (m) => ({ body: `const q = Object.assign([], { ${m.opt}: o }); ${m.call("q")}`, meta: "models", make: (ran) => [pageKey(ran)] })],
        ["mapped array with a named field", "named", (m) => ({ body: `const q = ["x"].map(() => 1); q.${m.opt} = o; ${m.call("q")}`, meta: "models", make: (ran) => [pageKey(ran)] })],
        ["array holding a page object", "item", (m) => ({ body: `${m.call("[o]")}`, meta: "models", make: (ran) => [pageKey(ran)] })],
        ["handed array with a named field", "named", (m) => ({ body: `const q = await ml.models(); ${m.call("q")}`, meta: "handed-named", make: (ran) => { const q = []; q[m.opt] = pageKey(ran); return [q]; } })],
        ["handed array holding a page object", "item", (m) => ({ body: `const q = await ml.models(); ${m.call("q")}`, meta: "handed-item", make: (ran) => [[pageKey(ran)]] })],
    ];
    const table = [];
    for (const m of methods) for (const [name, kind, build] of shapes) table.push([m, name, kind, build(m)]);
    assert.ok(table.length > 0 && table.length === 30, `the table enumerates 5 methods x 6 array shapes: ${table.length}`);
    for (const realm of ["page", "worker"]) {
        for (const [m, name, kind, { body, meta, make }] of table) {
            const ran = [];
            const js = meta === "models" ? `const o = await ml.models(); ${body}` : body;
            const p = runWith(js, make(ran), realm);
            const want = kind === "named" ? given(m.via) : item(m.via, 0);
            await assert.rejects(p, (e) => notInDialect(e) && e.message === want, `${name}, ${m.via}, ${meta}, ${realm}: wanted ${want}`);
            assert.deepEqual(ran, [], `${name}, ${m.via}, ${meta}, ${realm}: the page conversion ran`);
        }
    }
});

test("control: an array's named data fields and an empty array are options, as for a plain object", async () => {
    const cases = [
        ['const q = []; q.sensitivity = "base"; return "a".localeCompare("A", "en", q)', 0],
        ['const q = Object.assign([], { sensitivity: "base" }); return "a".localeCompare("A", "en", q)', 0],
        ['const q = ["x"].map(() => 1); q.sensitivity = "base"; return "a".localeCompare("A", "en", q)', 0],
        ['const q = []; q.minimumFractionDigits = 1; return (5).toLocaleString("en", q)', "5.0"],
        ['const q = []; q.timeZone = "Asia/Tokyo"; return new Date(Date.UTC(2020, 0, 1, 23, 30)).toLocaleDateString("en", q)', "1/2/2020"],
        ['return (5).toLocaleString("en", [])', "5"],
    ];
    for (const [js, want] of cases) assert.equal((await run(js)).value, want, js);
});

test("an option is the script's own field, never one a prototype holds", async () => {
    const methods = [
        { via: "localeCompare", opt: "sensitivity", value: "base", valueJs: '"base"', own: "variant", ownJs: '"variant"', call: (opt) => `"a".localeCompare("A", "en", ${opt})` },
        { via: "toLocaleString", opt: "minimumFractionDigits", value: 1, valueJs: "1", own: 2, ownJs: "2", call: (opt) => `(5).toLocaleString("en", ${opt})` },
        { via: "toLocaleDateString", opt: "timeZone", value: "Asia/Tokyo", valueJs: '"Asia/Tokyo"', own: "UTC", ownJs: '"UTC"', call: (opt) => `new Date(Date.UTC(2020, 0, 1, 23, 30)).toLocaleDateString("en", ${opt})` },
        { via: "toLocaleTimeString", opt: "timeZone", value: "Asia/Tokyo", valueJs: '"Asia/Tokyo"', own: "UTC", ownJs: '"UTC"', call: (opt) => `new Date(Date.UTC(2020, 0, 1, 23, 30)).toLocaleTimeString("en", ${opt})` },
        { via: "toLocaleString", opt: "timeZone", value: "Asia/Tokyo", valueJs: '"Asia/Tokyo"', own: "UTC", ownJs: '"UTC"', call: (opt) => `new Date(Date.UTC(2020, 0, 1, 23, 30)).toLocaleString("en", ${opt})` },
    ];
    // Each shape of options and every prototype it inherits from; the handed shapes hand the value in from the page.
    const shapes = [
        ["{}", "{}", null, [[Object.prototype, "Object.prototype"]]],
        ["[]", "[]", null, [[Array.prototype, "Array.prototype"], [Object.prototype, "Object.prototype"]]],
        ["a number", "5", null, [[Number.prototype, "Number.prototype"], [Object.prototype, "Object.prototype"]]],
        ["a boolean", "true", null, [[Boolean.prototype, "Boolean.prototype"], [Object.prototype, "Object.prototype"]]],
        ["an arrow", "() => 1", null, [[Function.prototype, "Function.prototype"], [Object.prototype, "Object.prototype"]]],
        ["a handed object", "o", () => [{}], [[Object.prototype, "Object.prototype"]]],
        ["a handed array", "o", () => [], [[Array.prototype, "Array.prototype"], [Object.prototype, "Object.prototype"]]],
    ];
    const bodyOf = (m, opt, values) => (values ? `const o = await ml.models(); return ${m.call(opt)}` : `return ${m.call(opt)}`);
    let checks = 0;
    for (const realm of ["page", "worker"]) {
        for (const m of methods) {
            const none = (await runWith(bodyOf(m, "undefined", null), [], realm)).value;
            const own = (await runWith(bodyOf(m, `{ ${m.opt}: ${m.valueJs} }`, null), [], realm)).value;
            const own2 = (await runWith(bodyOf(m, `{ ${m.opt}: ${m.ownJs} }`, null), [], realm)).value;
            assert.notEqual(own, own2, `${m.via}, ${realm}: the script's own option changes the answer`);
            // A getter on the prototype: never read in any shape of options.
            for (const [shape, expr, values, protos] of shapes) {
                for (const [proto, protoName] of protos) {
                    const ran = [];
                    const had = Object.getOwnPropertyDescriptor(proto, m.opt);
                    Object.defineProperty(proto, m.opt, { configurable: true, get() { ran.push("proto"); return m.value; } });
                    try {
                        const r = await runWith(bodyOf(m, expr, values), values ? values() : [], realm);
                        assert.equal(r.value, none, `${m.via}, ${realm}: ${shape} options read ${m.opt} from ${protoName}`);
                        assert.deepEqual(ran, [], `${m.via}, ${realm}: ${shape} options ran the ${protoName} getter`);
                        checks++;
                    } finally {
                        if (had) Object.defineProperty(proto, m.opt, had); else delete proto[m.opt];
                    }
                }
            }
            // A data property on Object.prototype: a script's own field still wins, the inherited one never fills a gap.
            {
                const ran = [];
                const had = Object.getOwnPropertyDescriptor(Object.prototype, m.opt);
                Object.defineProperty(Object.prototype, m.opt, { configurable: true, writable: true, value: m.value });
                try {
                    const mine = await runWith(bodyOf(m, `{ ${m.opt}: ${m.ownJs} }`, null), [], realm);
                    assert.equal(mine.value, own2, `${m.via}, ${realm}: the script's own field lost to Object.prototype`);
                    const bare = await runWith(bodyOf(m, "{}", null), [], realm);
                    assert.equal(bare.value, none, `${m.via}, ${realm}: {} options read ${m.opt} from Object.prototype`);
                    checks++;
                } finally {
                    if (had) Object.defineProperty(Object.prototype, m.opt, had); else delete Object.prototype[m.opt];
                }
                void ran;
            }
        }
    }
    assert.ok(checks > 0 && checks === 2 * 5 * 13, `every method, realm, shape and prototype was checked: ${checks}`);
});
