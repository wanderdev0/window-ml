// redteam-dialect-pair-keys.test.mjs — a page object is refused before its toString runs, wherever a value becomes a
// property key.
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
// key methods, Map and Set lookups, Object.assign sources, Object.entries round trips). Every row runs in the page, the
// worker and the policy realm: page code does not run and the refusal is NotInDialect (or Denied for a handed
// generator). A policy is never handed a page's getter or Proxy, so the accessor and Proxy rows run in the page and the
// worker realms only; the policy realm has its own rows for the keys a policy can hold. Controls beside the rows assert
// the ordinary answer for data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { evalReadonly, NotInDialect, Denied } from "../src/readonly-exec.ts";
import { evalPolicy } from "../src/readonly-exec/policy-realm.ts";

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
