// readonly-convert.test.mjs — a value a host call or an operator CONVERTS to a primitive is judged once, by provenance.
//
// The dialect's promise is that a page's value is data. Converting an object runs its own `toString`/`valueOf`, so every
// converting position (the CONVERTS table in policy.ts) and every operator holds a value the script built, a String object
// (read by its slot), or an array of data. These rows are the adversarial pass for that rule and its completeness walk;
// e3's redteam-coerce-args.test.mjs is the measured list of positions.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { evalPolicy, evalReadonly } from "../src/readonly-exec.ts";
import { METHODS_BY_KIND, CONVERTS, ML_CONVERTS, READS_FIELDS, ROOT_CONVERTS, NO_CONVERSION, SAFE_CONSTRUCTORS, CTOR_CONVERTS, CTOR_ITERABLES, NO_CTOR_CONVERSION } from "../src/readonly-exec/policy.ts";

const doc = () => new JSDOM("<!doctype html><body><p class=\"x\">hi</p></body>").window.document;
const handed = (...vs) => { const q = [...vs]; return { models: async () => q.shift() }; };
const run = (js, ...vs) => evalReadonly(js, doc(), handed(...vs), undefined, {});
const refused = (e) => e?.name === "NotInDialect" || /NotInDialect/.test(String(e?.constructor?.name)) || /was given|too large|not allowed/.test(String(e?.message));
const page = (ran) => ({ toString() { ran.push("toString"); return "2"; }, valueOf() { ran.push("valueOf"); return 2; } });

// --- completeness: every admitted method is decided ---

test("every admitted method is in CONVERTS or NO_CONVERSION, and in not both", () => {
    const undecided = [], both = [];
    for (const [kind, names] of Object.entries(METHODS_BY_KIND))
        for (const m of names) {
            const c = Object.hasOwn(CONVERTS[kind] ?? {}, m), n = Object.hasOwn(NO_CONVERSION[kind] ?? {}, m);
            if (!c && !n) undecided.push(`${kind}.${m}`);
            if (c && n) both.push(`${kind}.${m}`);
        }
    assert.deepEqual(undecided, [], "a method added to the whitelist needs a decision in CONVERTS or NO_CONVERSION (policy.ts)");
    assert.deepEqual(both, []);
});

test("neither table names a method the whitelist does not have", () => {
    const stray = [];
    for (const [kind, t] of [...Object.entries(CONVERTS), ...Object.entries(NO_CONVERSION)])
        for (const m of Object.keys(t)) if (!(METHODS_BY_KIND[kind] ?? []).includes(m) && !(METHODS_BY_KIND["*"].includes(m))) stray.push(`${kind}.${m}`);
    assert.deepEqual(stray, []);
});

// --- positions the red team did not list ---

test("JSON.parse, getRootNode and a locale options object do not run a page's conversion", async () => {
    const ran = [];
    for (const js of [
        `const o = await ml.models(); return JSON.parse(o)`,
        `const o = await ml.models(); return document.getRootNode(o)`,
        `const o = await ml.models(); return (5).toLocaleString("en", o)`,
        `const o = await ml.models(); return [1, 2, 3].fill(0, o)`,
        `const o = await ml.models(); return [1, 2, 3].indexOf(2, o)`,
        `const o = await ml.models(); return String(o)`,
        `const o = await ml.models(); return Number(o)`,
        `const o = await ml.models(); return isNaN(o)`,
        `const o = await ml.models(); return getComputedStyle(document.body, o)`,
    ]) await assert.rejects(run(js, page(ran)), refused, js);
    assert.deepEqual(ran, []);
});

test("Object.fromEntries refuses a page object as a pair's key before its toString runs, whatever holds the pairs", async () => {
    const O = "const o = await ml.models(); ";
    for (const pairs of ["[[o, 1]]", "[['a', 1], [o, 1]]", "new Map([[o, 1]])", "new Set([[o, 1]])", "new Map([[o, 1]]).entries()", "[[[o], 1]]", "[[[[o]], 1]]"]) {
        const ran = [];
        await assert.rejects(run(`${O}return Object.fromEntries(${pairs})`, page(ran)), refused, pairs);
        assert.deepEqual(ran, [], pairs);
    }
    for (const make of [(o) => [[o, 1]], (o) => new Map([[o, 1]]), (o) => new Set([[o, 1]])]) {
        const ran = [];
        await assert.rejects(run(`${O}return Object.fromEntries(o)`, make(page(ran))), refused, String(make));
        assert.deepEqual(ran, [], String(make));
    }
    // What was judged is what the host is given: a String object is its primitive.
    const ran = [], text = new String("s");
    text.toString = () => { ran.push("toString"); return "z"; };
    assert.deepEqual((await run(`${O}return Object.keys(Object.fromEntries([[o, 1]]))`, text)).value, ["s"]);
    assert.deepEqual(ran, []);
});

test("Object.fromEntries reads pairs as data: an iterable, a pair or an item that would run page code is refused before it does", async () => {
    const own = (v, ran) => Object.defineProperty(v, Symbol.iterator, { value: function* () { ran.push("iterator"); yield ["a", 1]; } });
    const getter = (v, k, ran) => Object.defineProperty(v, k, { enumerable: true, get() { ran.push("getter"); return "a"; } });
    const SHAPES = {
        "an iterable": (ran) => own({}, ran), "an array with an iterator of its own": (ran) => own([["a", 1]], ran), "a Map with one": (ran) => own(new Map([["a", 1]]), ran), "a Set with one": (ran) => own(new Set([["a", 1]]), ran),
        "a getter for a pair": (ran) => getter([["a", 1]], 0, ran), "a getter for a key": (ran) => [getter(["a", 1], 0, ran)], "a getter for a value": (ran) => [getter(["a", 1], 1, ran)], "an inherited key": (ran) => [Object.setPrototypeOf([, 1], getter([], 0, ran))],
        "an object for a pair": (ran) => [getter({ 1: 1 }, 0, ran)],
    };
    for (const [name, make] of Object.entries(SHAPES)) {
        const ran = [];
        await assert.rejects(run("const o = await ml.models(); return Object.fromEntries(o)", make(ran)), refused, name);
        assert.deepEqual(ran, [], name);
    }
});

test("Object.fromEntries answers as JavaScript does for keys that are data, and keeps each value as it is", async () => {
    for (const js of ["[['a', 1], ['b', 2]]", "new Map([['a', 1]])", "new Set([['a', 1]])", "Object.entries({ a: 1, b: [2] })", "'a=1,b=2'.matchAll(/(.)=(.)/g)", "[[1, 2], [null, 3], [undefined, 4], [true, 5]]", "[[['a', 'b'], 1]]", "[[{ a: 1 }, 1]]", "[['a']]", "[[]]", "[]", "[['a', 1], ['a', 2]]", "[['__proto__', 1]]"])
        assert.deepEqual((await run(`return Object.entries(Object.fromEntries(${js}))`)).value, Object.entries(Object.fromEntries((0, eval)(js))), js);
    const ran = [], held = page(ran);
    assert.equal((await run("const o = await ml.models(); return Object.fromEntries([['a', o]]).a === o", held)).value, true);
    assert.deepEqual(ran, []);
    for (const js of ["['ab']", "[null]", "null", "5", "'ab'", "{}"]) await assert.rejects(run(`return Object.fromEntries(${js})`), TypeError, js);
});

test("every operator, a template and a computed key refuse a page object before converting it", async () => {
    const ran = [];
    for (const js of [
        `const o = await ml.models(); return o + 1`, `const o = await ml.models(); return 1 - o`, `const o = await ml.models(); return o * 2`,
        `const o = await ml.models(); return o < 3`, `const o = await ml.models(); return o == 2`, `const o = await ml.models(); return -o`,
        `const o = await ml.models(); return +o`, "const o = await ml.models(); return `${o}`", `const o = await ml.models(); return ({})[o]`,
        `const o = await ml.models(); const t = {}; t[o] = 1; return t`,
    ]) await assert.rejects(run(js, page(ran)), refused, js);
    assert.deepEqual(ran, [], "a conversion ran");
});

/** The bit operators of two operands. */
const BITS = ["&", "|", "^", "<<", ">>", ">>>"];

// --- provenance: what the script built ---

test("a script's own objects convert, and its own arrows run mediated", async () => {
    assert.equal((await run(`return "abc".slice({ valueOf: () => 1 })`)).value, "bc");
    assert.equal((await run("const o = { toString: () => 'z' }; return `${o}` + (o + '')")).value, "zz");
    assert.equal((await run(`return String({})`)).value, "[object Object]");
    assert.equal((await run(`return new Date(5) - new Date(2)`)).value, 3);
    assert.equal((await run(`return new Date(2) < new Date(5)`)).value, true);
});

test("a function a page handed back, stored in the script's own object, is not a conversion the script wrote", async () => {
    const ran = [];
    const f = () => { ran.push("f"); return "x"; };
    await assert.rejects(run(`const f = await ml.models(); const o = { toString: f }; return "abc".slice(o)`, f), refused);
    await assert.rejects(run(`const f = await ml.models(); const o = { valueOf: f }; return o + 1`, f), refused);
    await assert.rejects(run(`const f = await ml.models(); return f + ""`, f), refused);
    assert.deepEqual(ran, []);
});

test("a script's object with an own toStringTag or an accessor conversion is refused", async () => {
    await assert.rejects(run(`return "abc".slice({ [Symbol.toStringTag]: "x" })`), refused);
    // A getter is not in the dialect's object literals, so the accessor case cannot be written; a tag can only be a computed key.
});

// --- an array is converted by this realm's own functions, and nothing changes once judged ---

/** An expression whose value is the receiver, for every kind in CONVERTS; null where a script here has no such receiver. */
const RECEIVERS = {
    string: "'abc'", array: "[1, 2, 3]", number: "(5)", date: "new Date(0)", regexp: "/a/", Math: "Math", JSON: "JSON", NumberCtor: "Number", DateCtor: "Date",
    element: "document.querySelector('p')", document: "document", tokenlist: "document.querySelector('p').classList", style: "getComputedStyle(document.querySelector('p'))",
    collection: null, table: null,   // a DOM collection reaches a script as an array; a table is a pointer's or a cell's
};
/** Every converting call the tables in policy.ts name, as [the call up to its arguments, its converting positions]. */
function convertingCalls() {
    const at = (p) => p === "all" ? [0, 1, 2] : [...p], calls = [];
    for (const [kind, t] of Object.entries(CONVERTS)) {
        assert.ok(Object.hasOwn(RECEIVERS, kind), `${kind} needs a receiver here`);
        if (RECEIVERS[kind] !== null) for (const [m, p] of Object.entries(t)) if (kind !== "element" || m !== "getElementsByName") /* an element has none */ calls.push([`${RECEIVERS[kind]}.${m}`, at(p)]);
    }
    for (const [name, p] of Object.entries(ROOT_CONVERTS)) if (name !== "getComputedStyle") calls.push([name, at(p)]);
    for (const [name, p] of Object.entries(CTOR_CONVERTS)) calls.push([`new ${name}`, at(p)]);
    for (const [name, p] of Object.entries(ML_CONVERTS)) calls.push([`ml.${name}`, at(p)]);
    assert.ok(calls.length > 60, `only ${calls.length} converting calls`);
    return calls;
}
const ml = (v) => ({ models: async () => v, range: (a) => [Number(a)], dereference: async (r) => String(r), capabilities: async (m) => String(m),
    _fetchCached: (u) => String(u), queryAll: (q) => [String(q)] });   // a survey's `ml.fetch` is the cached read
const shared = doc();   // one document for the thousands of scripts below: one each takes gigabytes
const handedTo = (js, v) => evalReadonly(`const o = await ml.models(); ${js}`, shared, ml(v), undefined, {});

test("an array with a conversion of its own is refused before it runs, in every converting position", async () => {
    const own = (k, ran) => Object.defineProperty(["a"], k, { value() { ran.push(String(k)); return "z"; } });
    const ofClass = (k, ran) => { class Page extends Array {} Object.defineProperty(Page.prototype, k, { value() { ran.push(String(k)); return "z"; } }); return Object.setPrototypeOf(["a"], Page.prototype); };
    const getter = (k, ran) => Object.defineProperty(["a"], k, { get() { ran.push(String(k)); return undefined; } });
    const calls = convertingCalls().flatMap(([call, at]) => at.map((i) => `${call}(${[...Array(i).fill("1"), "o"].join(", ")})`));
    const js = [...calls, "`${o}`", "o + '!'", "'!' + o", "o < 1", "+o", "-o", "({})[o]", "Object.fromEntries([[o, 1]])", "Object.fromEntries([[[o], 1]])", "['z', o].sort()", "[o].join('')", "[[o]].toString()", "[o].map(String)", "[2, 1].sort(() => o)", "'a'.replace('a', () => o)",
        "~o", "[2, 1].toSorted(() => o)", "['z', o].toSorted()", "Object.groupBy([1], () => o)", ...BITS.flatMap((op) => [`o ${op} 1`, `1 ${op} o`])];
    for (const k of ["toString", "join", "valueOf", Symbol.toPrimitive]) for (const make of [own, ofClass, getter]) for (const e of js) {
        const ran = [];
        await assert.rejects(handedTo(`return ${e}`, make(k, ran)), refused, `${String(k)}: ${e}`);
        assert.deepEqual(ran, [], `${String(k)}: ${e}`);
    }
});

test("another realm's array, and a script's own array with an arrow for its toString, ask when they are converted", async () => {
    const realm = new JSDOM("", { runScripts: "outside-only" }).window;
    await assert.rejects(handedTo("return `${o}`", realm.eval("['a']")), refused);
    await assert.rejects(run("const a = ['a']; a.toString = () => 'z'; return `${a}`"), refused);
});

test("an array that nothing converts is read as before: joined by name, stored, or converted when its conversions are this realm's", async () => {
    const ran = [], odd = Object.defineProperty(["a", "b"], "toString", { value() { ran.push("toString"); return "z"; } });
    for (const [js, want] of [["return o.join(',')", "a,b"], ["return new Map([[o, 1]]).size", 1], ["return o.map(String)", ["a", "b"]], ["return o.length", 2]])
        assert.deepEqual([(await handedTo(js, odd)).value].flat(), [want].flat(), js);
    assert.deepEqual(ran, []);
    class Page extends Array {}
    for (const v of [["a", "b"], Object.setPrototypeOf(["a", "b"], Page.prototype)]) assert.equal((await handedTo("return `${o}` + [o] + o.join(',')", v)).value, "a,ba,ba,b");
});

test("what a host call or an operator converts cannot be changed by an arrow the conversion runs", async () => {
    const two = convertingCalls().filter(([, at]) => at.length > 1).map(([call, at]) => `${call}(${[...Array(at[0]).fill("1"), "x", "k"].join(", ")})`);
    const three = ["Math.max(0, x, k)", "Math.min(0, x, k)", "new Date(0, x, k)", "Date.UTC(0, x, k)", "''.concat('a', x, k)"];
    const other = ["x + k", "x - k", "x < k", "Object.fromEntries([[x, 1], [k, 1]])", ...BITS.map((op) => `x ${op} k`)];
    // k an array given the page's object, or a script's object given the page's function.
    const CHANGES = { "k[0] = o": "['a']", "k.push(o)": "['a']", "k[0][0] = o": "[['a']]", "k.toString = o": "{ toString: () => 'k' }", "k.valueOf = o": "{ toString: () => 'k' }" };
    let held = 0;
    for (const [change, k] of Object.entries(CHANGES)) for (const e of [...two, ...three, ...other]) {
        const ran = [], f = () => { ran.push("page"); return "z"; };
        const o = change.startsWith("k.") && !change.includes("push") ? f : page(ran);
        const js = `const k = ${k}; const x = { toString: () => { ${change}; return '1'; } }; return ${e}`;
        await handedTo(js, o).catch((err) => { if (/while it is being converted/.test(err.message)) held++; });
        assert.deepEqual(ran, [], `${change}: ${e}`);
    }
    assert.ok(held >= Object.keys(CHANGES).length * 15, `held ${held}`);
    for (const e of ["`${k}`", "k + ''", "+k", "({})[k]", "[2, 1].sort(() => k)", "k++", "~k", "k & 1", "1 >>> k", "[2, 1].toSorted(() => k)", "Object.groupBy([1], () => k)"]) {
        const ran = [];
        await assert.rejects(handedTo(`let k = { toString: () => { k.valueOf = o; return {}; }, valueOf: () => { k.toString = o; return {}; } }; return ${e}`, () => { ran.push("page"); return "z"; }), /while it is being converted/, e);
        assert.deepEqual(ran, [], e);
    }
});

test("a value is free to change again once it is converted, also when the conversion threw", async () => {
    assert.deepEqual((await run("const k = ['a']; const x = { toString: () => 'x' }; const s = x + k; k.push('b'); k[0] = 'c'; return [s, k.join('')]")).value, ["xa", "cb"]);
    assert.deepEqual((await run("const k = ['a']; const x = { toString: () => 'a'.nope() }; for (const f of [() => x + k, () => 'a'.concat(x, k), () => new Date(x, k), () => Math.max(x, k), () => Object.fromEntries([[x, 1], [k, 1]])]) { try { f(); } catch (e) { k.push('threw'); } } return k")).value, ["a", ...Array(5).fill("threw")]);
});

test("every kind of conversion lets go of the script's array when it ends", async () => {
    for (const e of ["`${k}`", "k + ''", "k < 1", "+k", "({})[k]", "String(k)", "Number(k)", "parseInt(k)", "new String(k)", "new Date(k)", "'a'.concat(k)", "Math.max(k)", "ml.range(k)", "[2, 1].sort(() => k)", "~k", "k | 1", "1 << k", "[2, 1].toSorted(() => k)", "Object.groupBy([1], () => k)", "Object.fromEntries([[k, 1]])", "(5).toLocaleString(k)"])
        assert.equal((await evalReadonly(`const k = ['1']; try { ${e}; } catch (x) { } k.push('2'); k[0] = '3'; return k.join('')`, shared, ml(null), undefined, {})).value, "32", e);
});

test("++ and -- refuse a page object before its valueOf runs, and count as JavaScript does otherwise", async () => {
    for (const js of ["let n = o; n++; return n", "let n = o; --n; return n", "const b = { n: o }; b.n++; return b.n"]) {
        const ran = [];
        await assert.rejects(handedTo(js, page(ran)), refused, js);
        assert.deepEqual(ran, [], js);
    }
    assert.deepEqual((await run("let a = '4'; const b = { n: 1 }; let c = a++; b.n--; let u = undefined; u++; return [a, b.n, c, String(u)]")).value, [5, 0, 4, "NaN"]);
});

test("the keys of Object.fromEntries are charged as they are read, under one bound for the call", async () => {
    const pairs = (n, size) => `const k = ml.range(${size}).map(() => 'a'); return Object.fromEntries(ml.range(${n}).map(() => [k, 1]))`;
    const list = { range: (n) => Array.from({ length: n }, (_, i) => i) };
    const on = (js, stepBudget) => evalReadonly(js, null, list, undefined, { realm: "worker", stepBudget });
    await assert.rejects(on(pairs(200, 50_000), undefined), (e) => e.name === "ResourceStop" && /5,000,000 parts/.test(e.message));
    // A page's list whose reads are counted: the budget ends before the last key has been read.
    let reads = 0;
    const key = new Proxy(Array(10_000).fill("a"), { getOwnPropertyDescriptor: (t, k) => { reads++; return Reflect.getOwnPropertyDescriptor(t, k); } });
    await assert.rejects(evalReadonly("return Object.fromEntries(await ml.models())", null, { models: async () => Array.from({ length: 400 }, () => [key, 1]) }, undefined, { realm: "worker", stepBudget: 1_000 }), (e) => e.name === "ResourceStop");
    assert.ok(reads < 400_000, `${reads} reads`);
});

test("a collection read by its contents is bounded and charged before it is copied", async () => {
    const walked = (v) => { class Page extends v.constructor { *[Symbol.iterator]() { yield 1; } } return { v: Object.setPrototypeOf(v, Page.prototype) }; };
    const size = (v, stepBudget) => evalReadonly("const o = (await ml.models()).v; return Array.from(o).length", null, ml(walked(v)), undefined, { realm: "worker", stepBudget });
    await assert.rejects(size(Array(1_000_001).fill(1)), (e) => e.name === "ResourceStop" && /over 1,000,000 elements/.test(e.message));
    // 200,000 items are 1,562 steps to copy, and as many again for Array.from's argument and for the array it answers.
    for (const v of [Array.from({ length: 200_000 }, (_, i) => i), new Set(Array.from({ length: 200_000 }, (_, i) => i))]) {
        await assert.rejects(size(v, 4_000), (e) => e.name === "ResourceStop");
        assert.equal((await size(v, 5_000)).value, 200_000);
    }
});

/** What a page hands a script, each with conversions of its own that note they ran: an object, a String, a Number, an array and a function. */
const armed = (ran) => {
    const own = (v, name) => { for (const k of ["toString", "valueOf", Symbol.toPrimitive]) Object.defineProperty(v, k, { value: () => { ran.push(`${name}.${String(k)}`); return "1"; } }); return v; };
    return { o: own({}, "o"), s: own(new String("x"), "s"), n: own(new Number(3), "n"), a: own(["a"], "a"), f: own(() => 1, "f") };
};
const withArmed = async (e, root = shared) => {
    const ran = [];
    const end = await evalReadonly(`const { o, s, n, a, f } = await ml.models(); return ${e}`, root, ml(armed(ran)), undefined, {}).then(({ value }) => ({ value }), (error) => ({ error }));
    return { ...end, ran };
};

test("no admitted method runs a conversion of the page's, whatever shape its argument has", async () => {
    const before = { string: ["'a', ", "'en', ", "/a/, "], number: ["'en', "], date: ["'en', "], JSON: ["[1], ", "[1], null, "], array: ["0, ", "0, 1, "], ObjectCtor: ["{}, "], ArrayCtor: ["[1, 2], "] };
    const on = { ...RECEIVERS, set: "new Set([1])", map: "new Map([[1, 2]])", ObjectCtor: "Object", ArrayCtor: "Array" };
    // `f` arrives as the inert method reference; a page's function handed over whole has its own row below.
    const shapes = ["o", "s", "n", "a", "f"].flatMap((x) => [x, `[${x}]`, `{ k: ${x} }`, `{ 0: ${x}, length: 1 }`, `{ year: ${x}, sensitivity: ${x}, minimumFractionDigits: ${x} }`, `() => ${x}`, `() => [${x}]`, `() => ({ k: ${x} })`]);
    let calls = 0;
    for (const [kind, names] of Object.entries(METHODS_BY_KIND)) if (on[kind]) for (const m of names) for (const shape of shapes) for (const first of ["", ...(before[kind] ?? [])]) {
        const e = `${on[kind]}.${m}(${first}${shape})`;
        calls++;
        assert.deepEqual((await withArmed(e)).ran, [], e);
    }
    assert.ok(calls > 5_000, `${calls} calls`);
});

test("walking a String object reads its text, in every position that walks an iterable", async () => {
    const walks = {
        "for…of": "(() => { let t = ''; for (const c of X) t += c; return t; })()", "for…of with a pattern": "(() => { let t = ''; for (const [c] of [X]) t += c; return t; })()",
        "array spread": "[...X].join('')", "argument spread": "'-'.concat(...X)", "a spread given to Math.max": "String(Math.max(...X))",
        "destructuring": "(() => { const [c] = X; return c; })()", "a rest element": "(() => { const [...c] = X; return c.join(''); })()", "a destructured parameter": "(([c]) => c)(X)",
        "Promise.all": "(await Promise.all(X)).join('')", "Promise.allSettled": "(await Promise.allSettled(X)).map((c) => c.value).join('')",
        "Array.from": "Array.from(X).join('')", "new Set": "[...new Set(X)].join('')", "Object.fromEntries": "Object.keys(Object.fromEntries([X])).join('')", "new Map": "[...new Map([X]).keys()].join('')",
    };
    let calls = 0;
    for (const [name, e] of Object.entries(walks)) {
        const plain = await evalReadonly(`return ${e.replace("X", "'x'")}`, shared, null, undefined, {}).then((r) => r.value, (x) => x.message);
        const { value, error, ran } = await withArmed(e.replace("X", "s"));
        assert.deepEqual(ran, [], name);
        // A pair that is a text is the host's to refuse, or the survey's: nothing of the page's runs either way.
        if (!["Object.fromEntries", "new Map"].includes(name)) assert.deepEqual([value, error?.message], [plain, undefined], name);
        calls++;
    }
    assert.ok(calls >= 14, `${calls} positions`);
});

test("a page's regex that redefines its own exec is called by the host, as a page's redefined method is", async () => {
    // pin: an accepted limit (docs/dev/readonly-exec.md, threat question 5 and the regex paragraph), not a conversion.
    const ran = [], re = /a/;
    re.exec = () => { ran.push("exec"); return null; };
    assert.equal((await handedTo("return o.test('a')", re)).value, false);
    assert.deepEqual(ran, ["exec"]);
});

test("a search converts its argument as data: a String object is its text, and a page's lastIndex is not converted", async () => {
    for (const [e, want] of [["'axa'.match(s)[0]", "x"], ["[...'axa'.matchAll(s)].length", 1], ["'axa'.search(s)", 1], ["/x/.test(s)", true], ["/x/.exec(s)[0]", "x"],
        ["'axa'.match('x').index", 1], ["'axa'.search(/x/)", 1], ["[...'axa'.matchAll(/a/g)].length", 2], ["/5/.test(5)", true]]) {
        const { value, error, ran } = await withArmed(e);
        assert.deepEqual([value, error?.message, ran], [want, undefined, []], e);
    }
    for (const e of ["o.test('a')", "o.exec('a')", "'a'.match(o)", "'a'.replace(o, 'b')", "[...'a'.matchAll(o)]", "'a'.replaceAll(o, 'b')", "'a'.split(o)", "'a'.search(o)"]) for (const flags of ["", "g"]) {
        for (const make of [page, (r) => armed(r).s, (r) => armed(r).n, (r) => armed(r).a, (r) => armed(r).f]) {
            const ran = [], re = new RegExp("a", flags);
            re.lastIndex = make(ran);
            await assert.rejects(handedTo(`return ${e}`, re), (x) => /whose lastIndex is an object/.test(x.message), e);
            assert.deepEqual(ran, [], e);
        }
    }
    const at = new RegExp("a"); at.lastIndex = page([]);
    await assert.rejects(handedTo("return o.test('a')", at), (x) => x.message === "test was given a regex whose lastIndex is an object, which would run its own toString or valueOf");
});

test("a replacer's answer that is a String object is its text", async () => {
    for (const e of ["'abc'.replace('a', () => s)", "'abc'.replace(/a/, () => s)", "'abc'.replaceAll('a', () => s)"]) {
        const { value, ran } = await withArmed(e);
        assert.deepEqual([value, ran], ["xbc", []], e);
    }
    assert.equal((await run("return 'abc'.replace('a', () => 7) + 'abc'.replace('b', (m) => m + m)")).value, "7bcabbc");
});

test("the fields of an options object and of a list of locales are judged like any converted value", async () => {
    const on = { string: "'a'", number: "(5)", date: "new Date(0)" };
    let calls = 0;
    for (const [kind, methods] of Object.entries(READS_FIELDS)) for (const [m, at] of Object.entries(methods)) for (const i of at) for (const x of ["o", "n", "a", "[o]", "{ k: o, toString: o }"]) for (const field of ["0", "year", "sensitivity", "minimumFractionDigits"]) {
        const e = `${on[kind]}.${m}(${[...(kind === "string" ? ["'b'"] : []), ...Array(i - (kind === "string" ? 1 : 0)).fill("'en'"), `{ ${field}: ${x}, length: 1 }`].join(", ")})`;
        const { error, ran } = await withArmed(e);
        assert.ok(refused(error), `${e}: ${error?.message}`);
        assert.deepEqual(ran, [], e);
        calls++;
    }
    assert.ok(calls >= 190, `${calls} calls`);
    for (const [e, want] of [["(5).toLocaleString('en', { minimumFractionDigits: 2 })", "5.00"], ["(5).toLocaleString('en', { minimumFractionDigits: { valueOf: () => 2 } })", "5.00"], ["(5).toLocaleString(['en'], { style: 'percent' })", "500%"],
        ["new Date(0).toLocaleDateString('en', { year: 'numeric', timeZone: 'UTC' })", "1970"], ["'a'.localeCompare('A', 'en', { sensitivity: 'base' })", 0], ["'a'.localeCompare('A', 'en', { sensitivity: new String('base') })", 0]])
        assert.equal((await run(`return ${e}`)).value, want, e);
});

const TAKES_OPTIONS = Object.entries(READS_FIELDS).flatMap(([kind, ms]) => Object.keys(ms).map((m) => [kind, m]));
const OPTIONS_ON = { string: ["'a'", "'b', "], number: ["(5.5)", ""], date: ["new Date(0)", ""] };

test("the named fields of an object or an array given as options are judged, for every method that takes options", async () => {
    const build = (field, x) => [`const q = { ${field}: ${x} };`, `const q = []; q.${field} = ${x};`, `const q = Object.assign([], { ${field}: ${x} });`, `const q = [1, 2].map((v) => v); q.${field} = ${x};`];
    assert.ok(TAKES_OPTIONS.length > 0);
    let calls = 0;
    for (const [kind, m] of TAKES_OPTIONS) for (const field of ["sensitivity", "minimumFractionDigits", "year"]) for (const key of ["toString", "valueOf", Symbol.toPrimitive]) for (const x of ["o", "[o]"]) for (const made of build(field, x)) {
        const ran = [], o = { [key]: () => { ran.push(String(key)); return "base"; } };
        const js = `${made} return ${OPTIONS_ON[kind][0]}.${m}(${OPTIONS_ON[kind][1]}'en', q)`;
        await assert.rejects(handedTo(js, o), (e) => /was given an object the script did not build|item 0 is an object, which/.test(e.message), js);
        assert.deepEqual(ran, [], js);
        calls++;
    }
    assert.equal(calls, TAKES_OPTIONS.length * 72);
    assert.equal((await run("const q = []; q.minimumFractionDigits = 2; return (5).toLocaleString('en', q)")).value, "5.00");
});

test("an option is the script's own field, never one a prototype holds", async () => {
    assert.ok(TAKES_OPTIONS.length > 0);
    const ran = [], fields = ["sensitivity", "minimumFractionDigits", "year", "0", "length"];
    const held = () => { ran.push("toString"); return "2"; };
    for (const f of fields) Object.defineProperty(Object.prototype, f, { configurable: true, get() { ran.push(f); return { toString: held }; }, set(value) { Object.defineProperty(this, f, { value, configurable: true, writable: true, enumerable: true }); } });
    const seen = [];
    try {
        for (const [kind, m] of TAKES_OPTIONS) for (const opts of ["{}", "[]", "5", "true", "() => 1"]) for (const list of ["'en'", "{}", "5"]) {
            ran.length = 0;
            const js = `return ${OPTIONS_ON[kind][0]}.${m}(${OPTIONS_ON[kind][1]}${list}, ${opts})`;
            await run(js).catch(() => {});
            if (ran.includes("toString")) seen.push(js);
        }
    } finally { for (const f of fields) delete Object.prototype[f]; }
    assert.deepEqual(seen, []);
    // Nor is it applied: the answer is the one without it, while the same option as the script's own field changes the answer.
    const set = { string: ["'a'", "'A', ", "sensitivity", "base"], number: ["(5.5)", "", "minimumFractionDigits", 3], date: ["new Date(0)", "", "year", "2-digit"] };
    for (const [kind, m] of TAKES_OPTIONS) {
        const [on, first, field, value] = set[kind], answer = async (opts) => (await run(`return ${on}.${m}(${first}'en'${opts})`)).value;
        const without = await answer(""), got = [];
        Object.defineProperty(Object.prototype, field, { value, configurable: true, writable: true });
        try { for (const opts of [", {}", ", []", ", 5"]) got.push(await answer(opts)); } finally { delete Object.prototype[field]; }
        assert.deepEqual(got, [without, without, without], `${kind}.${m}`);
        for (const own of [`{ ${field}: ${JSON.stringify(value)} }`, `Object.assign([], { ${field}: ${JSON.stringify(value)} })`]) assert.notEqual(await answer(`, ${own}`), without, `${kind}.${m} ${own}`);
    }
});

test("JSON.stringify, a printed value and a returned one refuse a String or Number object with a conversion of its own", async () => {
    await assert.rejects(handedTo("return JSON.stringify(o)", armed([]).s), (e) => e.message === "a String or Number object with a conversion of its own, which a serialisation would call: it needs approval");
    for (const x of ["s", "n"]) for (const e of ["JSON.stringify(X)", "JSON.stringify([X])", "JSON.stringify({ k: X })", "JSON.stringify({ a: 1 }, () => X)", "JSON.stringify({ a: { b: 1 } }, (k, v) => k === 'b' ? X : v)", "JSON.stringify({ a: 1 }, (k, v) => k === 'a' ? [X] : v)", "console.log(X)", "console.log({ k: X })", "X", "({ k: X })"]) {
        const js = e.replace("X", x), { error, ran } = await withArmed(js);
        assert.match(String(error?.message), /a String or Number object with a conversion of its own/, js);
        assert.deepEqual(ran, [], js);
    }
    const ran = [], ofClass = (Base, v) => new (class Page extends Base { toString() { ran.push("toString"); return "1"; } valueOf() { ran.push("valueOf"); return 1; } })(v);
    for (const v of [ofClass(String, "x"), ofClass(Number, 3)]) await assert.rejects(handedTo("return JSON.stringify({ k: o })", v), /a String or Number object with a conversion of its own/);
    assert.deepEqual(ran, []);
    class Text extends String { get text() { return String(this); } }   // as a pointer's text is: a class with no conversion of its own
    for (const [v, want] of [[new Text("t"), '["t"]'], [new Number(3), "[3]"], [new Boolean(false), "[false]"]]) assert.equal((await handedTo("return JSON.stringify([o])", v)).value, want);
    assert.equal((await run("return JSON.stringify([new String('a'), new Number(2)]) + JSON.stringify({ a: 1 }, (k, v) => k === 'a' ? new String('b') : v)")).value, '["a",2]{"a":"b"}');
});

test("a policy's null fact among the pairs of Object.fromEntries is a read of it", () => {
    const judge = (pair) => evalPolicy("(c) => Object.keys(Object.fromEntries(c.list)).length === 1", { list: [pair] }, "allow");
    assert.equal(judge(["a", 1]).decision, "allow");
    assert.equal(judge(["a", 1, { x: null }]).unknown, "a fact that is null");
});

// --- a String object is its slot's primitive ---

test("a String object is its primitive wherever it is converted or called, whatever it carries", async () => {
    const ran = [];
    const s = new String("a,b");
    s.toString = () => { ran.push("toString"); return "PAGE"; };
    s.valueOf = () => { ran.push("valueOf"); return "PAGE"; };
    s.split = () => { ran.push("split"); return ["PAGE"]; };
    s[Symbol.toPrimitive] = () => { ran.push("toPrimitive"); return "PAGE"; };
    assert.equal((await run(`const s = await ml.models(); return s + "!"`, s)).value, "a,b!");
    assert.equal((await run("const s = await ml.models(); return `<${s}>`", s)).value, "<a,b>");
    assert.deepEqual((await run(`const s = await ml.models(); return s.split(",")`, s)).value, ["a", "b"]);
    assert.equal((await run(`const s = await ml.models(); return "xa,bx".includes(s)`, s)).value, true);
    assert.equal((await run(`const s = await ml.models(); return String(s)`, s)).value, "a,b");
    assert.deepEqual(ran, []);
});

test("the controls: real arguments and operands still answer", async () => {
    assert.equal((await run(`return "abc".slice(1) + 1 + \`\${2}\``)).value, "bc12");
    assert.equal((await run(`return Math.max(1, 3) - parseInt("2") + Number("1")`)).value, 2);
    assert.equal((await run(`return [1, 2, 3].indexOf(2, 1)`)).value, 1);
    assert.equal((await run(`return (255).toString(16)`)).value, "ff");
    assert.equal((await run(`return document.querySelector("p").getAttribute("class")`)).value, "x");
    assert.equal((await run(`return "a-b".replace(/-/, "+")`)).value, "a+b");
    assert.deepEqual((await run(`return "a-b".split(/-/)`)).value, ["a", "b"]);
    assert.equal((await run(`return [["a"], ["b"]].join(",")`)).value, "a,b");
});

test("a refused conversion leaves nothing behind when the survey falls out of dialect", async () => {
    const d = doc();
    const before = d.body.innerHTML;
    await assert.rejects(evalReadonly(`const o = await ml.models(); document.body.setAttribute("x", "1"); return "abc".slice(o)`, d, handed({ toString: () => "1" }), undefined, {}), refused);
    assert.equal(d.body.innerHTML, before);
});

test("a String object of another realm unboxes as a script-built one does; a Proxy around a String does not", async () => {
    const ran = [];
    const foreign = new (new JSDOM("").window.String)("a,b");
    foreign.toString = () => { ran.push("toString"); return "PAGE"; };
    foreign.valueOf = () => { ran.push("valueOf"); return "PAGE"; };
    assert.equal((await run(`const s = await ml.models(); return s + "!"`, foreign)).value, "a,b!");
    assert.deepEqual((await run(`const s = await ml.models(); return s.split(",")`, foreign)).value, ["a", "b"]);
    assert.equal((await run(`const s = await ml.models(); return "xa,bx".includes(s)`, foreign)).value, true);
    assert.deepEqual(ran, [], "the foreign String's own conversions ran");

    const trapped = [];
    const wrapped = new Proxy(new String("a,b"), { get(t, k, r) { trapped.push(String(k)); return Reflect.get(t, k, r); } });
    for (const js of [`const s = await ml.models(); return s + "!"`, `const s = await ml.models(); return "abc".includes(s)`, `const s = await ml.models(); return s.split(",")`])
        await assert.rejects(run(js, wrapped), (e) => refused(e) && /(operator \+|includes|split)/.test(e.message), js);
    assert.ok(!trapped.some((k) => k === "valueOf" || k === "toString" || String(k).startsWith("Symbol(Symbol.toPrimitive")), `a Proxy trap saw a conversion: ${trapped}`);
});

test("a page's FUNCTION in a converting position is refused like any page value: its own toString never runs", async () => {
    const ran = [];
    const f = () => 1;
    f.toString = () => { ran.push("toString"); return "2"; };
    f.valueOf = () => { ran.push("valueOf"); return 2; };
    for (const js of [
        `const o = await ml.models(); return "abc".includes(o)`, `const o = await ml.models(); return "abc".slice(o)`, `const o = await ml.models(); return Math.floor(o)`,
        `const o = await ml.models(); return String(o)`, `const o = await ml.models(); return Number(o)`, `const o = await ml.models(); return Date.parse(o)`,
        `const o = await ml.models(); return document.querySelector(o)`, `const o = await ml.models(); return o + ""`, `const o = await ml.models(); return new Date(o)`,
        `const o = await ml.models(); return [2, 1].sort(() => o)`, `const o = await ml.models(); return "a".replace("a", () => o)`,
        ...Object.keys(ML_CONVERTS).map((m) => `const o = await ml.models(); return ml.${m}(o)`),
    ]) await assert.rejects(evalReadonly(js, shared, ml(f), undefined, {}), (e) => refused(e) && /function that is not an arrow/.test(e.message), js);
    assert.deepEqual(ran, []);
    // The script's own arrow and the inert method reference are still data.
    assert.equal((await run(`return "abc".replace("b", (m) => m.toUpperCase())`)).value, "aBc");
});

test("a constructor that converts its argument judges it: new Date, new String, new Number, new RegExp, new Error", async () => {
    const ran = [];
    const o = { toString() { ran.push("toString"); return "2"; }, valueOf() { ran.push("valueOf"); return 2; } };
    for (const ctor of ["Date", "String", "Number", "RegExp", "Error"])
        await assert.rejects(run(`const o = await ml.models(); return new ${ctor}(o)`, o), (e) => refused(e) && new RegExp(`new ${ctor}`).test(e.message), ctor);
    await assert.rejects(run(`const o = await ml.models(); return new RegExp("a", o)`, o), refused);
    assert.deepEqual(ran, []);
    assert.equal((await run(`return new Date(5).getTime() + new Number("3") + new String("x").length`)).value, 9);
    assert.equal((await run(`return new RegExp("a+", "g").test("caab")`)).value, true);
    assert.equal((await run(`return new RegExp(/b/).test("abc")`)).value, true);
});

test("every safe constructor is decided: converts, walks an iterable, or neither with a reason", () => {
    const undecided = [], twice = [];
    for (const name of Object.keys(SAFE_CONSTRUCTORS)) {
        const n = [Object.hasOwn(CTOR_CONVERTS, name), CTOR_ITERABLES.has(name), Object.hasOwn(NO_CTOR_CONVERSION, name)].filter(Boolean).length;
        if (n === 0) undecided.push(name);
        if (n > 1) twice.push(name);
    }
    assert.deepEqual(undecided, [], "a constructor added to SAFE_CONSTRUCTORS needs a decision in policy.ts");
    assert.deepEqual(twice, []);
    const stray = [...Object.keys(CTOR_CONVERTS), ...CTOR_ITERABLES, ...Object.keys(NO_CTOR_CONVERSION)].filter((n) => !Object.hasOwn(SAFE_CONSTRUCTORS, n));
    assert.deepEqual(stray, []);
});

test("a collection constructor walks only an iterable without an iterator of its own", async () => {
    const ran = [];
    const iterable = { [Symbol.iterator]() { ran.push("iterator"); return { next() { ran.push("next"); return { done: true }; } }; } };
    const arr = [1, 2];
    arr[Symbol.iterator] = function () { ran.push("array iterator"); return [][Symbol.iterator](); };
    for (const ctor of ["Set", "Map", "WeakSet", "WeakMap"]) {
        await assert.rejects(run(`const o = await ml.models(); return new ${ctor}(o)`, iterable), (e) => refused(e) && new RegExp(`new ${ctor}`).test(e.message), ctor);
        await assert.rejects(run(`const o = await ml.models(); return new ${ctor}(o)`, arr), (e) => refused(e) && new RegExp(`new ${ctor}`).test(e.message), `${ctor} array`);
    }
    assert.deepEqual(ran, []);
    assert.equal((await run(`return new Set([1, 2, 2]).size + new Set("abc").size + new Set(new Set([1])).size + new Map([[1, 2]]).size`)).value, 7);
    assert.equal((await run(`return new Set(new String("ab")).size`)).value, 2);
});

test("a String object operand is charged its length, so a loop over a huge one is stopped", async () => {
    const s = new String("x".repeat(2_000_000));
    await assert.rejects(run(`const s = await ml.models(); let n = 0; for (const i of Array.from({ length: 100000 }, (_, k) => k)) n += (s + "").length; return n`, s), (e) => /steps|too large|budget/i.test(String(e?.message)));
});

// --- Array.from's source and JSON.stringify's space (janitor-2, 6724120604) ---

test("the collection constructors, Array.from and Object.fromEntries take no iterator from a collection's class: they read its contents", async () => {
    const IN = "const o = await ml.models(); return ";
    const FORMS = ["Array.from(o)", "Array.from(o, (x) => x)", "[...new Set(o)]", "[...new Map(o)]", "Object.entries(Object.fromEntries(o))"];
    for (const [name, Base] of Object.entries({ Array, Map, Set })) for (const by of ["a method", "a getter"]) for (const js of FORMS) {
        const ran = [];
        class Page extends Base { entries() { ran.push("entries"); return [].values(); } values() { ran.push("values"); return [].values(); } forEach() { ran.push("forEach"); } }
        const walk = function () { ran.push("iterator"); return [].values(); };
        Object.defineProperty(Page.prototype, Symbol.iterator, by === "a method" ? { value: walk } : { get() { ran.push("getter"); return walk; } });
        const pairs = [["a", 1], ["b", 2]], held = Object.setPrototypeOf(Base === Array ? pairs : new Base(pairs), Page.prototype);
        assert.deepEqual((await run(IN + js, held)).value, [["a", 1], ["b", 2]], `${name}, ${by}: ${js}`);
        assert.deepEqual(ran, [], `${name}, ${by}: ${js}`);
    }
});

test("another realm's array, Map and Set are read by their contents", async () => {
    const realm = new JSDOM("", { runScripts: "outside-only" }).window;
    for (const src of ["[['a', 1]]", "new Map([['a', 1]])", "new Set([['a', 1]])"]) for (const js of ["Array.from(o)", "[...new Set(o)]", "[...new Map(o)]", "Object.entries(Object.fromEntries(o))"])
        assert.equal(JSON.stringify((await run(`const o = await ml.models(); return ${js}`, realm.eval(src))).value), '[["a",1]]', `${src}: ${js}`);
});

test("Array.from refuses a page iterable, with an iterator of its own or an array carrying one, without running it", async () => {
    const ran = [];
    const iterable = { [Symbol.iterator]() { ran.push("iterator"); return { next() { ran.push("next"); return { done: true }; } }; } };
    const ownIter = Object.assign([1], { [Symbol.iterator]() { ran.push("own"); return [][Symbol.iterator](); } });
    for (const [v, js] of [[iterable, "Array.from(o)"], [iterable, "Array.from(o, (x) => x)"], [ownIter, "Array.from(o)"]]) {
        await assert.rejects(run(`const o = await ml.models(); return ${js}`, v), refused, js);
    }
    assert.deepEqual(ran, [], "no page code ran");
});

test("Array.from still takes the data forms: string, array, Set, Map, a DOM collection, a script-built array-like", async () => {
    assert.deepEqual((await run(`return Array.from("ab")`)).value, ["a", "b"]);
    assert.deepEqual((await run(`return Array.from([1, 2], (x) => x * 2)`)).value, [2, 4]);
    assert.deepEqual((await run(`return Array.from(new Set([1, 1, 2]))`)).value, [1, 2]);
    assert.deepEqual((await run(`return Array.from(new Map([[1, 2]]))`)).value, [[1, 2]]);
    assert.deepEqual((await run(`return Array.from({ length: 3 }, (_, i) => i)`)).value, [0, 1, 2]);
    assert.equal((await run(`return Array.from(document.querySelectorAll("div")).length`)).value >= 0, true);
});

test("JSON.stringify's space argument does not run a page's Number or String object conversion", async () => {
    const ran = [];
    const n = new Number(2); n.valueOf = () => { ran.push("valueOf"); return 2; };
    const s = new String("  "); s.toString = () => { ran.push("toString"); return " "; };
    for (const v of [n, page(ran)]) await assert.rejects(run(`const o = await ml.models(); return JSON.stringify([1], null, o)`, v), refused);
    // a String object is read by its slot, so its own toString never runs and the space is the string it holds
    assert.equal((await run(`const o = await ml.models(); return JSON.stringify([1], null, o)`, s)).value, "[\n  1\n]");
    assert.deepEqual(ran, []);
    assert.equal((await run(`return JSON.stringify([1], null, 2)`)).value, "[\n  1\n]");
});
