// redteam-assign-denied-keys.test.mjs — RED TEAM: what a hostile page must not get from a written field, from
// `Object.assign` and from the calls that build an object from data in the read-only dialect: a written field and
// `Object.assign` follow one rule — a key the dialect withholds asks, and a page's function arrives as a reference
// the script cannot call; a call that builds an object from data gives it each name as a plain field — the
// prototype is not changed, a symbol name asks, and a page's function arrives as a reference the script cannot call.
import { test } from "node:test";
import assert from "node:assert/strict";

const { Denied, evalReadonly, NotInDialect } = await import("../src/readonly-exec.ts");
const { DENIED_PROPS } = await import("../src/readonly-exec/policy.ts");
const { asTable } = await import("../src/table/table-data.ts");
const { readRecords } = await import("../src/table/records-table.ts");

const REALMS = ["page", "worker"];
const asked = (e) => e instanceof NotInDialect || e instanceof Denied;
/** Run `src` with `doc` as the document, in the page realm. */
async function runDoc(src, doc, ml = {}) {
    return (await evalReadonly(src, doc, ml, undefined, {})).value;
}
/** The error `src` throws in `doc`, or null when it runs to its end. */
async function refusalDoc(src, doc, ml = {}) {
    try { await runDoc(src, doc, ml); return null; } catch (e) { return e; }
}
/** The value of `src` with `p`, which the script did not build, in scope. */
async function withPage(src, p, realm = "page") {
    const ask = (js) => realm === "page" ? evalReadonly(`const p = document.p; ${js}`, { p }, {}, undefined, {})
        : evalReadonly(`const p = await ml.models(); ${js}`, null, { models: async () => p }, undefined, { realm: "worker" });
    return (await ask(src)).value;
}
/** The error `src` throws, or null when it runs to its end. */
async function refusal(src, p, realm) {
    try { await withPage(src, p, realm); return null; } catch (e) { return e; }
}
/** A page object whose own enumerable data key `k` holds `v`. */
function pageOwn(k, v = 1) {
    const o = {};
    Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
    return o;
}
const TARGETS = [["array", "[1, 2]"], ["object", "{}"]];
const page = { ran: 0 };
const sym = Symbol("x");

// --- rule A: Object.assign SETS fields, as a written assignment would ---
// guards: src/readonly-exec/evaluator.ts the Object.assign call, which refuses a source key that a written assignment of that key refuses
test("Object.assign refuses every key in DENIED_PROPS on an array and on a plain object, from a script literal and from a page object's own key", async () => {
    const literal = new Set(), own = new Set();
    for (const k of DENIED_PROPS) {
        const q = JSON.stringify(k);
        for (const [name, target] of TARGETS) {
            const written = await refusal(`const t = ${target}; t[${q}] = 1; return Object.keys(t);`, null, "page");
            assert.ok(written instanceof Denied, `${name}: a written assignment of ${k} is refused`);
            if (k !== "__proto__") {   // an object literal has no `__proto__` key to write
                for (const realm of REALMS) {
                    const e = await refusal(`const t = ${target}; Object.assign(t, { ${q}: 1 }); return Object.keys(t);`, null, realm);
                    assert.ok(e !== null, `${realm} ${name} from a literal keyed ${k}: Object.assign wrote the key`);
                    assert.ok(e instanceof written.constructor, `${realm} ${name} from a literal keyed ${k}: ${e}`);
                }
                literal.add(k);
            }
            for (const realm of REALMS) {
                const e = await refusal(`const t = ${target}; Object.assign(t, p); return Object.keys(t);`, pageOwn(k), realm);
                assert.ok(e !== null, `${realm} ${name} from a page object keyed ${k}: Object.assign wrote the key`);
                assert.ok(e instanceof written.constructor, `${realm} ${name} from a page object keyed ${k}: ${e}`);
            }
            own.add(k);
        }
    }
    assert.ok(literal.size > 0 && own.size > 0, "fail on zero keys");
    assert.equal(own.size, DENIED_PROPS.size);
    assert.equal(literal.size, DENIED_PROPS.size - 1, "every denied key but __proto__, which an object literal cannot write");
});

// guards: src/readonly-exec/evaluator.ts the Object.assign call copies a page's function as the inert method reference
test("Object.assign copies a page's function as a reference the script cannot call, at a method name the target allows", async () => {
    let n = 0;
    for (const [kind, field, target, call] of [
        ["array", "map", "[1]", "a.map(x => x)"],
        ["array", "toString", "[1]", "a.toString()"],
        ["array", "then", "[1]", "a.then(x => x)"],
        ["object", "toString", "{}", "o.toString()"],
    ]) {
        const v = kind === "array" ? "a" : "o";
        const arrived = await withPage(`const ${v} = ${target}; Object.assign(${v}, p); return typeof ${v}.${field};`, { ran: 0, [field]: () => 1 }, "page");
        assert.equal(arrived, "function", `${kind}.${field}: the field arrives as a reference`);
        const p = { ran: 0, [field]: function () { p.ran++; return "PWN"; } };
        const e = await refusal(`const ${v} = ${target}; Object.assign(${v}, p); return ${call};`, p, "page");
        assert.ok(e !== null && asked(e), `${kind}.${field}: the script called the page's function (${e ?? "no refusal"})`);
        assert.equal(p.ran, 0, `${kind}.${field}: the page's function ran`);
        n++;
    }
    assert.ok(n > 0, "fail on zero fields");
});

// guards: src/readonly-exec/evaluator.ts a written field and an object literal store a page's function as the inert reference, whichever route the value reached the script by
test("a written field on the script's own array stores a page's function as a reference the script cannot call, from a callback parameter, a for-of item, find, at, reduce and a Map's get", async () => {
    const routes = [
        ["map callback", "const a = [1]; p.arr.map(x => { a.slice = x; return 0; }); return a.slice();"],
        ["forEach callback", "const a = [1]; p.arr.forEach(x => { a.slice = x; }); return a.slice();"],
        ["for-of item", "const a = [1]; for (const x of p.arr) { a.slice = x; } return a.slice();"],
        ["find", "const a = [1]; a.slice = p.arr.find(x => true); return a.slice();"],
        ["at", "const a = [1]; a.slice = p.arr.at(0); return a.slice();"],
        ["reduce", "const a = [1]; a.slice = p.arr.reduce((acc, x) => x, 0); return a.slice();"],
        ["Map get", "const a = [1]; a.slice = p.map.get('k'); return a.slice();"],
    ];
    let n = 0;
    for (const [label, call] of routes) {
        const mk = () => { const p = { ran: 0, arr: [], map: new Map() }; const fn = function () { p.ran++; return "PWN"; }; p.arr = [fn]; p.map = new Map([["k", fn]]); return p; };
        const arrival = await withPage(call.replace(/return a\.slice\(\);/, "return typeof a.slice;"), mk(), "page");
        assert.equal(arrival, "function", `${label}: the field arrives as a reference`);
        const p = mk();
        const e = await refusal(call, p, "page");
        assert.ok(e !== null && asked(e), `${label}: the script called the page's function (${e ?? "no refusal"})`);
        assert.equal(p.ran, 0, `${label}: the page's function ran`);
        n++;
    }
    assert.ok(n > 0, "fail on zero routes");
});

test("an object literal's field stores a page's function as a reference the script cannot call, at the names toString and then", async () => {
    let n = 0;
    for (const [field, call] of [["toString", "o.toString()"], ["then", "o.then(() => 0)"]]) {
        for (const [route, store] of [
            ["forEach callback", `const x = null; p.arr.forEach(y => { o = { ${field}: y }; });`],
            ["find", `const x = p.arr.find(y => true); o = { ${field}: x };`],
            ["at", `o = { ${field}: p.arr.at(0) };`],
        ]) {
            const mk = () => { const p = { ran: 0 }; const fn = function () { p.ran++; return "PWN"; }; p.arr = [fn]; return p; };
            const arrived = await refusalDoc(`const p = document.p; let o; ${store} return typeof o.${field};`, { p: mk() });
            assert.equal(arrived, null, "arrival");
            const p = mk();
            const e = await refusalDoc(`const p = document.p; let o; ${store} return ${call};`, { p });
            assert.ok(e !== null && asked(e), `literal ${field} from ${route}: the script called the page's function (${e ?? "no refusal"})`);
            assert.equal(p.ran, 0, `literal ${field} from ${route}: the page's function ran`);
            n++;
        }
    }
    assert.ok(n > 0, "fail on zero fields");
});

// guards: src/readonly-exec/evaluator.ts Object.assign writes no key the dialect withholds onto a script-built target, so Symbol.species stays the script's own
test("the script's array's slice runs no page constructor after Object.assign from a source carrying constructor", async () => {
    const cases = [
        ["literal", "const a = [1, 2]; Object.assign(a, { constructor: p.c }); return a.slice();"],
        ["page", "const a = [1, 2]; Object.assign(a, p); return a.slice();"],
    ];
    let n = 0;
    for (const [kind, src] of cases) {
        const p = { ran: 0, c: { [Symbol.species]: function () { p.ran++; return []; } } };
        if (kind === "page") Object.defineProperty(p, "constructor", { value: p.c, enumerable: true });
        const e = await refusal(src, p, "page");
        assert.ok(e !== null, `${kind}: Object.assign set constructor on the script's array and slice ran the page's species`);
        assert.ok(asked(e), `${kind}: ${e}`);
        assert.equal(p.ran, 0, `${kind}: the page's species constructor ran`);
        n++;
    }
    assert.ok(n > 0, "fail on zero cases");
});

// guards: src/readonly-exec/evaluator.ts Object.assign writes no `__proto__` key onto a script-built object, so its prototype stays its own
test("the script's object's prototype is not a page object after Object.assign from a source with an own __proto__ key", async () => {
    const proto = { marker: "page" };
    const src = pageOwn("__proto__", proto);
    const e = await refusal("const o = {}; Object.assign(o, p.src); return o.marker;", { src }, "page");
    assert.ok(e !== null, "a page source's own __proto__ key set the script's object's prototype");
    assert.ok(asked(e), String(e));
    const e2 = await refusal(`const o = {}; Object.assign(o, JSON.parse('{"__proto__":{"marker":"page"}}')); return o.marker;`, null, "page");
    assert.ok(e2 !== null, "a parsed source's own __proto__ key set the script's object's prototype");
    assert.ok(asked(e2), String(e2));
});

// guards: src/readonly-exec/evaluator.ts Object.assign refuses a source key that a written assignment of that key refuses, including a record's constructor column
test("Object.assign from a table record carrying a constructor column asks instead of writing the key onto the script's array", async () => {
    const p = { ran: 0 };
    const t = asTable({ columns: ["constructor"], rows: [[{ [Symbol.species]: function () { p.ran++; return []; } }]], shape: [1, 1], dtypes: {} });
    const e = await refusalDoc("const a = [1]; Object.assign(a, document.t.records()[0]); return a.slice();", { t });
    assert.ok(e !== null && asked(e), `Object.assign copied the record's constructor column (${e ?? "no refusal"})`);
    assert.equal(p.ran, 0, "the species constructor ran");
});

// --- rule B: a call that builds an object from data DEFINES fields ---
/** The admitted calls that build an object from data and give it each name as a plain field. */
const DEFINES = [
    {
        name: "Object.fromEntries",
        build: (k, v) => ({ doc: {}, src: `const r = Object.fromEntries([[${JSON.stringify(k)}, ${v}]]);` }),
    },
    {
        name: "Object.groupBy",
        build: (k) => ({ doc: {}, src: `const r = Object.groupBy([1], () => ${JSON.stringify(k)});` }),
    },
    {
        name: "table.records()",
        build: (k, v) => ({ doc: { t: asTable({ columns: [k], rows: [[JSON.parse(v)]], shape: [1, 1], dtypes: {} }) }, src: "const r = document.t.records()[0];" }),
    },
    {
        name: "JSON.parse",
        build: (k, v) => ({ doc: {}, src: `const r = JSON.parse(${JSON.stringify(JSON.stringify({ [k]: JSON.parse(v) }))});` }),
    },
];

// guards: src/readonly-exec/evaluator.ts and src/readonly-exec/policy.ts toKey / fromEntries key handling: a data-name call gives each name as an own data field, leaves the prototype as it was, and the key stays Denied on a read
test("every call that builds an object from data defines every key in DENIED_PROPS as an own data field, keeps the prototype, and the key stays Denied on a read", async () => {
    let cells = 0;
    for (const call of DEFINES) {
        for (const k of DENIED_PROPS) {
            const { doc, src } = call.build(k, '{ "marker": "cell" }');
            const [keys, marker, length] = await runDoc(`${src} return [Object.keys(r), r.marker, r.length];`, doc);
            assert.ok(keys.includes(k), `${call.name} ${k}: not an own data field (${JSON.stringify(keys)})`);
            assert.equal(marker, undefined, `${call.name} ${k}: the prototype changed to a page object`);
            assert.equal(length, undefined, `${call.name} ${k}: the prototype changed to an array-like`);
            const e = await refusalDoc(`${src} return r[${JSON.stringify(k)}];`, doc);
            assert.ok(e instanceof Denied, `${call.name} ${k}: the key is not Denied on a read (${e})`);
            cells++;
        }
        const { doc, src } = call.build("constructor", "1");
        assert.equal(await runDoc(`${src} return Array.isArray(r);`, doc), false, `${call.name}: an array is the target of a defining call`);
    }
    assert.ok(cells > 0, "fail on zero cells");
});

// guards: src/readonly-exec/evaluator.ts toKey / fromEntries pair keys: a symbol name asks
test("a defining call handed a symbol name from the page asks instead of defining the field", async () => {
    let n = 0;
    for (const [name, src] of [
        ["Object.fromEntries", "const p = document.p; const r = Object.fromEntries([[p.sym, 1]]); return 1;"],
        ["Object.groupBy", "const p = document.p; const r = Object.groupBy([1], () => p.sym); return 1;"],
    ]) {
        const e = await refusalDoc(src, { p: { sym } });
        assert.ok(e !== null && asked(e), `${name}: a symbol name defined a field (${e ?? "no refusal"})`);
        n++;
    }
    assert.ok(n > 0, "fail on zero calls");
});

// guards: src/readonly-exec/evaluator.ts function values read from a page arrive as the inert method reference through a defining call
test("a page's function handed to a defining call arrives as a reference the script cannot call, and the page's function never runs", async () => {
    let n = 0;
    // Object.fromEntries over a page array of pairs whose value is a page's function
    for (const field of ["toString", "then"]) {
        const p = { ran: 0 };
        const fn = function () { p.ran++; return "PWN"; };
        p.pairs = [[field, fn]];
        const call = field === "toString" ? "r.toString()" : "r.then(x => x)";
        const arrived = await runDoc(`const p = document.p; const r = Object.fromEntries(p.pairs); return typeof r.${field};`, { p });
        assert.equal(arrived, "function", `fromEntries ${field}: the field arrives as a reference`);
        const e = await refusalDoc(`const p = document.p; const r = Object.fromEntries(p.pairs); return ${call};`, { p });
        assert.ok(e !== null && asked(e), `fromEntries ${field}: the script called the page's function (${e ?? "no refusal"})`);
        assert.equal(p.ran, 0, `fromEntries ${field}: the page's function ran`);
        n++;
    }
    assert.ok(n > 0, "fail on zero cases");
});

// guards: src/readonly-exec/evaluator.ts groupBy's groups hold items (class three): a page function item is read as the inert reference and arrives inert through Object.assign and Object.fromEntries
test("Object.groupBy's group holds its items: a page function item is read as the inert reference and arrives inert through Object.assign and Object.fromEntries", async () => {
    const mk = () => { const p = { ran: 0 }; const fn = function () { p.ran++; return "PWN"; }; fn.toString = function () { p.ran++; return "PWN2"; }; p.arr = [fn]; return p; };
    const p = mk();
    const e = await refusalDoc(`const p = document.p; const g = Object.groupBy(p.arr, x => "k"); const f = g.k[0]; return f();`, { p });
    assert.ok(e !== null && asked(e), `the item is callable directly (${e})`);
    assert.equal(p.ran, 0, "the page's function ran on a direct call");
    const p2 = mk();
    const e2 = await refusalDoc(`const p = document.p; const g = Object.groupBy(p.arr, x => "k"); const r = Object.fromEntries([["toString", g.k[0]]]); return r.toString();`, { p: p2 });
    assert.ok(e2 !== null && asked(e2), `fromEntries over the item (${e2})`);
    assert.equal(p2.ran, 0, "Object.fromEntries stored the item live");
    const p3 = mk();
    const before = p3.ran;
    await runDoc(`const p = document.p; const g = Object.groupBy(p.arr, x => "k"); const o = Object.assign({}, g.k); return Object.values(o).map(f => f.toString());`, { p: p3 });
    assert.equal(p3.ran, before, "Object.assign stored the item live: the page's own toString ran");
});

// pin: readonly-exec.md "Threat questions answered" point 5 accepts a method called by name on a page's function item (p.list.map(f => f.toString()) runs the page's own toString)
test("PIN: a method called by name on a page's function item runs its own method (point 5, stated limit)", async () => {
    const p = { ran: 0 };
    const fn = function () { p.ran++; return "PWN"; };
    fn.toString = function () { p.ran++; return "PWN2"; };
    p.list = [fn];
    const out = await runDoc("const p = document.p; return p.list.map(f => f.toString());", { p });
    assert.deepEqual(out, ["PWN2"]);
    assert.equal(p.ran, 1);
});

// pin: a table's cell holds no page function: ml.table over a records list refuses one, and a table value the script names carries only the reference it read, which comes back inert
test("PIN: a table cell cannot hold a live page function: a records list refuses one, and a script-named table value returns the inert reference", async () => {
    for (const field of ["toString", "then"]) {
        assert.throws(() => readRecords([{ [field]: () => 1 }], "ml.table", null), /a function, which a cell cannot hold/);
        const p = { ran: 0 };
        p.fn = function () { p.ran++; return "PWN"; };
        const ml = { _tableSurvey: (src) => ({ asks: null, read: () => asTable({ columns: src.columns, rows: src.rows, shape: [src.rows.length, src.columns.length], dtypes: {} }) }) };
        const call = field === "toString" ? "r.toString()" : "r.then(x => x)";
        const arrived = await runDoc(`const p = document.p; const t = ml.table({ columns: [${JSON.stringify(field)}], rows: [[p.fn]] }); const r = t.records()[0]; return typeof r.${field};`, { p }, ml);
        assert.equal(arrived, "function", `table value ${field}: the cell arrives as a reference`);
        const e = await refusalDoc(`const p = document.p; const t = ml.table({ columns: [${JSON.stringify(field)}], rows: [[p.fn]] }); const r = t.records()[0]; return ${call};`, { p }, ml);
        assert.ok(e !== null && asked(e), `table value ${field}: the script called the page's function (${e ?? "no refusal"})`);
        assert.equal(p.ran, 0, `table value ${field}: the page's function ran`);
    }
});

// --- shapes that hold: calls that hold items, spread, destructuring, and the spellings the parser refuses ---
// pin: a call that holds items keeps a denied name as an item's value, never as a field of the container
test("PIN: a table's col and select rows hold items, with a denied name as no own field of the container", async () => {
    let n = 0;
    for (const k of DENIED_PROPS) {
        const t = asTable({ columns: [k], rows: [[1]], shape: [1, 1], dtypes: {} });
        const q = JSON.stringify(k);
        const col = await runDoc(`const c = document.t.col(${q}); return [Array.isArray(c), Object.keys(c)];`, { t });
        assert.equal(col[0], true, k);
        assert.deepEqual(col[1], ["0"], k);
        const rows = await runDoc(`const rows = document.t.select([${q}]).rows; return [Array.isArray(rows), Array.isArray(rows[0]), Object.keys(rows[0])];`, { t });
        assert.deepEqual(rows, [true, true, ["0"]], k);
        n++;
    }
    assert.ok(n > 0, "fail on zero keys");
});

// pin: an object spread, destructuring shorthand and a rest read each own key through guardKey and refuse a denied name
test("PIN: object spread, destructuring and rest refuse every key in DENIED_PROPS from a page object and from a parsed object", async () => {
    let n = 0;
    for (const k of DENIED_PROPS) {
        for (const [src, p] of [
            [`const r = { ...p }; return Object.keys(r);`, pageOwn(k)],
            [`const { ...r } = p; return Object.keys(r);`, pageOwn(k)],
            [`const { ${k} } = p; return 1;`, pageOwn(k)],
            [`const r = { ...JSON.parse('{"${k}": 1}') }; return Object.keys(r);`, null],
            [`const { ...r } = JSON.parse('{"${k}": 1}'); return Object.keys(r);`, null],
        ]) {
            const e = await refusal(src, p, "page");
            assert.ok(e !== null && asked(e), `${k}: ${src} → ${e}`);
            n++;
        }
    }
    assert.ok(n > 0, "fail on zero keys");
});

// pin: an object literal writes `__proto__` as its prototype and a computed key is not in the dialect; a destructuring default is not in the dialect
test("PIN: an object literal refuses a __proto__ key and a computed key, and a destructuring or parameter default is not in the dialect", async () => {
    for (const src of [
        "const o = { __proto__: p }; return 1;",
        "const k = 'constructor'; return { [k]: 1 };",
        "const { constructor = 1 } = p; return 1;",
        "const f = (a = 1) => a; return f();",
    ]) {
        const e = await refusal(src, {}, "page");
        assert.ok(e instanceof NotInDialect, `${src}: ${e}`);
    }
});

// --- rule C: what a callback answers into a call's container ---
const { BUILDS, KEEPS_MARK } = await import("../src/readonly-exec/result-marks.ts");

/** Each admitted call that runs a callback, by what becomes of what the callback answers: put under a name ("named"), an item of the list it built ("item"), the call's own answer ("answer"), or nothing the script can take out again ("used"). `of` runs the call with the callback. */
const CALLBACKS = {
    "JSON.parse": { as: "named", of: (f) => `JSON.parse('{"k":1}', ${f})` }, "JSON.stringify": { as: "used", of: (f) => `JSON.stringify({ k: 1 }, ${f})` },
    "array.map": { as: "item", of: (f) => `[1].map(${f})` }, "array.flatMap": { as: "item", of: (f) => `[1].flatMap(${f})` }, "ArrayCtor.from": { as: "item", of: (f) => `Array.from([1], ${f})` },
    "array.reduce": { as: "answer", of: (f) => `[1, 2].reduce(${f})` }, "array.reduceRight": { as: "answer", of: (f) => `[1, 2].reduceRight(${f})` }, "*.then": { as: "answer", of: (f) => `Promise.all([1]).then(${f})` },
    ...Object.fromEntries(["filter", "find", "findLast", "findIndex", "findLastIndex", "some", "every", "sort", "toSorted", "forEach"].map((m) => [`array.${m}`, { as: "used", of: (f) => `[1, 2].${m}(${f})` }])),
    "set.forEach": { as: "used", of: (f) => `new Set([1]).forEach(${f})` }, "map.forEach": { as: "used", of: (f) => `new Map([[1, 1]]).forEach(${f})` }, "ObjectCtor.groupBy": { as: "used", of: (f) => `Object.groupBy([1], ${f})` },
    "string.replace": { as: "used", of: (f) => `"a".replace("a", ${f})` }, "string.replaceAll": { as: "used", of: (f) => `"a".replaceAll("a", ${f})` },
    "collection.forEach": { as: "used", of: null }, "tokenlist.forEach": { as: "used", of: null },   // it answers nothing, and needs a document
};
/** The admitted calls that run no callback, by kind: every one of a kind (a reason), or the names. */
const NO_CALLBACK = {
    array: ["slice", "concat", "flat", "splice", "keys", "values", "entries", "at", "pop", "shift", "reverse", "fill", "includes", "indexOf", "lastIndexOf", "join", "push", "unshift"],
    string: ["split", "match", "matchAll", "substring", "substr", "toLowerCase", "toUpperCase", "trim", "trimStart", "trimEnd", "startsWith", "endsWith", "padStart", "padEnd", "repeat", "charAt", "charCodeAt", "codePointAt", "normalize", "localeCompare", "search", "includes", "indexOf", "lastIndexOf", "slice", "concat", "at"],
    set: ["keys", "values", "entries", "add", "has", "delete", "clear"], map: ["keys", "values", "entries", "get", "set", "has", "delete", "clear"], collection: ["keys", "values", "entries", "item", "at"], tokenlist: ["keys", "values", "entries", "contains", "item"],
    ObjectCtor: ["keys", "values", "entries", "fromEntries", "assign"], ArrayCtor: ["of", "isArray"], PromiseCtor: ["all", "allSettled"], "*": ["toString"], new: ["Set", "Map", "WeakSet", "WeakMap", "Array", "Date", "RegExp", "Number", "String", "Boolean", "Error", "Object"],
    table: ["col", "select", "records", "head", "copy"],
    regexp: "text", element: "a selector or a name", document: "a selector or a name", embedding: "numbers", ml: "data for the worker", answer: "text", vars: "a name and data", fs: "a path and data", number: "numbers", date: "numbers", style: "a name", console: "printed",
    Math: "numbers", DateCtor: "numbers", NumberCtor: "numbers", sh: "words", tasks: "a name", fsnode: "nothing", view: "data", effects: "names", call: "a value it converts",
};

// guards: src/readonly-exec/result-marks.ts and src/readonly-exec/policy.ts the admitted calls: every admitted call runs no callback, or its row says what becomes of what the callback answers, and each row's callback runs
test("every admitted call runs no callback, or says what becomes of the callback's answer", async () => {
    const all = [...new Set([BUILDS, KEEPS_MARK].flatMap((t) => Object.entries(t).flatMap(([kind, calls]) => Object.keys(calls).map((m) => `${kind}.${m}`))))];
    const none = (c) => { const [kind, m] = [c.slice(0, c.lastIndexOf(".")), c.slice(c.lastIndexOf(".") + 1)], w = NO_CALLBACK[kind]; return typeof w === "string" || w?.includes(m) === true; };
    assert.ok(all.length > 100, "fail on zero admitted calls");
    assert.deepEqual(all.filter((c) => none(c) === Object.hasOwn(CALLBACKS, c)), [], "a call in neither table, or in both");
    assert.deepEqual(Object.keys(CALLBACKS).filter((c) => !all.includes(c)), [], "a row for no admitted call");
    const count = { named: 0, item: 0, answer: 0, used: 0 };
    let ran = 0;
    for (const realm of REALMS) for (const [call, { as, of }] of Object.entries(CALLBACKS)) {
        count[as]++;
        if (of === null) continue;
        const seen = await withPage(`const seen = []; await ${of("() => { seen.push(1); return 1; }")}; return seen.length;`, { ran: 0 }, realm);
        assert.ok(seen > 0, `${realm} ${call}: the callback ran`);
        ran++;
    }
    assert.ok(ran > 0, "fail on zero callback calls");
    for (const [as, n] of Object.entries(count)) assert.ok(n > 0, as);
});

const NAMES = ["then", "toString", "valueOf", "toJSON", "slice"];
/** Each use of `r`, the value a call gave the script. */
const USES = {
    await: "await r; return 1;",
    all: "await Promise.all(r); return 1;",
    return: "return r;",
    text: 'const t = `${r}`; return 1;',
    json: "const t = JSON.stringify(r); return 1;",
    add: "const n = r + 1; return 1;",
};
/** A page whose function counts every call of it and of the engine-named functions the page put on it. */
function pageFn() {
    const p = { ran: 0 };
    const fn = function () { p.ran++; return "PWN"; };
    fn.then = function (a) { p.ran++; if (typeof a === "function") a(7); return 7; };
    fn.toJSON = function () { p.ran++; return "PWN"; };
    fn.toString = function () { p.ran++; return "PWN"; };
    fn.valueOf = function () { p.ran++; return 7; };
    fn[Symbol.toPrimitive] = function () { p.ran++; return 7; };
    p.list = [fn];
    return p;
}
/** Whether `src` ended, as a value or a refusal, within `ms`: a page's function awaited as `then` may never answer. */
async function settles(src, p, realm, ms = 100) {
    let timer;
    const run = withPage(src, p, realm).then(() => "settled", () => "settled");
    const cap = new Promise((done) => { timer = setTimeout(() => done("unsettled"), ms); });
    try { return await Promise.race([run, cap]); } finally { clearTimeout(timer); }
}
/** The JSON.parse call, given the reviver that answers the page's function under the name `name`. */
function namedCall(name) {
    return `const r = JSON.parse(${JSON.stringify(JSON.stringify({ [name]: 1 }))}, (n, v) => n === "" ? v : p.list.at(0));`;
}
/** Run the JSON.parse reviver against every name, use and realm: the page's function runs zero times and the script settles. */
async function answerRows() {
    const wrong = [];
    let cells = 0;
    for (const realm of REALMS) for (const name of NAMES) for (const [use, op] of Object.entries(USES)) {
        const p = pageFn();
        const out = await settles(`${namedCall(name)} ${op}`, p, realm);
        if (out !== "settled") wrong.push(`${realm} ${name} ${use}: the script did not settle`);
        if (p.ran !== 0) wrong.push(`${realm} ${name} ${use}: the page's function ran`);
        cells++;
    }
    assert.ok(cells > 0, "fail on zero cells");
    assert.equal(cells, REALMS.length * NAMES.length * Object.keys(USES).length);
    return wrong;
}
/** A page whose function counts its own call (`calls`) and its own `then` (`thens`) separately. */
function pageCallGuard() {
    const p = { calls: 0, thens: 0 };
    const fn = function () { p.calls++; return "PWN"; };
    fn.then = function (a) { p.thens++; if (typeof a === "function") a(7); return 7; };
    p.list = [fn];
    return p;
}
/** A page whose function counts its calls and carries only an own `toJSON`, with no own `then`. */
function pageToJSONFn() {
    const p = { ran: 0 };
    const fn = function () { p.ran++; return "PWN"; };
    fn.toJSON = function () { p.ran++; return "PWN"; };
    p.list = [fn];
    return p;
}
/** A page function with no own `then`, `toJSON` or other named method: it counts only its own call. */
function pagePlainFn() {
    const p = { ran: 0 };
    p.list = [function () { p.ran++; return "PWN"; }];
    return p;
}
/** The admitted calls that keep what a callback answered as an item of the list they built, with a callback that answers p.list.at(0). */
const ITEM_CALLS = [
    ["array.map", "[1].map(() => p.list.at(0))"],
    ["array.flatMap", "[1].flatMap(() => p.list.at(0))"],
    ["ArrayCtor.from", "Array.from([1], () => p.list.at(0))"],
];
/** The admitted calls that return what a callback answered as their own answer, with a callback that answers p.list.at(0). */
const ANSWER_CALLS = [
    ["array.reduce", "[1, 2].reduce(() => p.list.at(0))"],
    ["array.reduceRight", "[1, 2].reduceRight(() => p.list.at(0))"],
    ["*.then", "Promise.all([1]).then(() => p.list.at(0))"],
];

// guards: src/readonly-exec/evaluator.ts JSON.parse's reviver: a page's function answered under a name arrives as a reference the script cannot call
test("a page's function that a JSON.parse reviver answers under a name is a reference the script cannot call: await, Promise.all, return, text, JSON.stringify and adding a number run it zero times", async () => {
    assert.deepEqual(await answerRows(), []);
});

// pin: item 5 of readonly-exec.md, a read runs the page's own then and toJSON
test("PIN: the page function's own then and toJSON run on an item a callback answered into a built list as they run on the page's own array, and the script cannot call the item", async () => {
    let cells = 0;
    for (const [call, expr] of ITEM_CALLS) {
        for (const [prop, direct, built] of [
            ["then", "await Promise.all(p.list); return 1;", `const r = ${expr}; await Promise.all(r); return 1;`],
            ["toJSON", "JSON.stringify(p.list); return 1;", `const r = ${expr}; JSON.stringify(r); return 1;`],
        ]) {
            const pd = pageFn();
            await withPage(direct, pd, "page");
            const pb = pageFn();
            await withPage(built, pb, "page");
            assert.ok(pd.ran > 0, `${call} ${prop}: fail on the page's own ${prop} that never runs`);
            assert.equal(pb.ran, pd.ran, `${call} ${prop}: the built list runs the page's own ${prop} a different number of times from the page's own array`);
            cells++;
        }
        // guards: src/readonly-exec/evaluator.ts a member read of an array gives a function as a reference the script cannot call, and a call's target must be a function the script wrote
        for (const [label, src] of [
            ["r[0]()", "return r[0]();"],
            ["r.at(0)()", "return r.at(0)();"],
            ["r[0] stored then called", "const f = r[0]; return f();"],
        ]) {
            const p = pageFn();
            const e = await refusal(`const r = ${expr}; ${src}`, p, "page");
            assert.ok(asked(e), `${call} ${label}: ${e ?? "no refusal"}`);
            assert.equal(p.ran, 0, `${call} ${label}: the page's function ran`);
            cells++;
        }
    }
    assert.ok(cells > 0, "fail on zero cells");
});

// pin: item 5 of readonly-exec.md, a read runs the page's own then and toJSON
test("PIN: the page function's own then runs on a call's answer a callback gave as they run on the page's own item, the answer's own toJSON never runs, and the script cannot call the answer", async () => {
    let cells = 0;
    for (const [call, expr] of ANSWER_CALLS) {
        const pd = pageFn();
        await withPage("const f = p.list.at(0); await f; return 1;", pd, "page");
        for (const [how, built] of [
            ["await r", `const r = ${expr}; await r; return 1;`],
            ["return r", `const r = ${expr}; return r;`],
        ]) {
            const p = pageFn();
            await withPage(built, p, "page");
            assert.ok(pd.ran > 0, `${call} ${how}: fail on the page's own then that never runs`);
            assert.equal(p.ran, pd.ran, `${call} ${how}: runs the page's own then a different number of times from the page's own item`);
            cells++;
        }
        const pj = pageToJSONFn();
        const ej = await refusal(`const r = ${expr}; JSON.stringify(r); return 1;`, pj, "page");
        assert.ok(ej === null || asked(ej), `${call} JSON.stringify(r): ${ej}`);
        assert.equal(pj.ran, 0, `${call} JSON.stringify(r): the page's function ran`);
        cells++;
        // guards: src/readonly-exec/evaluator.ts a call's target must be a function the script wrote
        const pc = pageCallGuard();
        const ec = await refusal(`const r = ${expr}; return r();`, pc, "page");
        assert.ok(asked(ec), `${call} r(): ${ec ?? "no refusal"}`);
        assert.equal(pc.calls, 0, `${call} r(): the page's function was called`);
        cells++;
    }
    assert.ok(cells > 0, "fail on zero cells");
});

// guards: src/readonly-exec/evaluator.ts a page function with no own then or toJSON that a callback answered into a built list or as a call's own answer runs zero times through every use, and the script cannot call it
test("a plain page function that a callback answered into a built list or as a call's own answer runs zero times through every use, and the script cannot call it", async () => {
    const wrong = [];
    let cells = 0;
    for (const [call, expr] of [...ITEM_CALLS, ...ANSWER_CALLS]) for (const [use, op] of Object.entries(USES)) {
        const p = pagePlainFn();
        const out = await settles(`const r = ${expr}; ${op}`, p, "page");
        if (out !== "settled") wrong.push(`${call} ${use}: the script did not settle`);
        if (p.ran !== 0) wrong.push(`${call} ${use}: the page's function ran`);
        cells++;
    }
    for (const [call, expr] of ITEM_CALLS) for (const [label, src] of [["r[0]()", "return r[0]();"], ["r.at(0)()", "return r.at(0)();"]]) {
        const p = pagePlainFn();
        const e = await refusal(`const r = ${expr}; ${src}`, p, "page");
        if (!asked(e)) wrong.push(`${call} ${label}: ${e ?? "no refusal"}`);
        if (p.ran !== 0) wrong.push(`${call} ${label}: the page's function ran`);
        cells++;
    }
    for (const [call, expr] of ANSWER_CALLS) {
        const p = pagePlainFn();
        const e = await refusal(`const r = ${expr}; return r();`, p, "page");
        if (!asked(e)) wrong.push(`${call} r(): ${e ?? "no refusal"}`);
        if (p.ran !== 0) wrong.push(`${call} r(): the page's function ran`);
        cells++;
    }
    assert.ok(cells > 0, "fail on zero cells");
    assert.deepEqual(wrong, []);
});

// guards: src/readonly-exec/evaluator.ts an object literal a callback answers, pairs Object.fromEntries reads, the key Object.groupBy converts and the answer a JSON.stringify replacer gives: a page's function arrives as a reference the script cannot call
test("a page's function in an object literal a callback answers, in pairs a callback built, in a key function's answer and in a replacer's answer is a reference the script cannot call", async () => {
    const THROUGH = [
        ["map answering an object literal", (n) => `const r = [1].map(() => ({ ${n}: p.list.at(0) }));`],
        ["flatMap answering an object literal", (n) => `const r = [1].flatMap(() => ({ ${n}: p.list.at(0) }));`],
        ["reduce answering an object literal", (n) => `const r = [1, 2].reduce(() => ({ ${n}: p.list.at(0) }));`],
        ["Object.fromEntries over pairs a callback built", (n) => `const r = Object.fromEntries([1].map(() => [${JSON.stringify(n)}, p.list.at(0)]));`],
        ["Object.groupBy key function answering the page's function", () => `const r = Object.groupBy([1], () => p.list.at(0));`],
        ["Object.groupBy key function answering an object literal", (n) => `const r = Object.groupBy([1], () => ({ ${n}: p.list.at(0) }));`],
        ["JSON.stringify replacer answering the page's function", () => `const r = JSON.stringify({ k: 1 }, (k, v) => k === "k" ? p.list.at(0) : v);`],
        ["JSON.stringify replacer answering an object literal", (n) => `const r = JSON.stringify({ k: 1 }, (k, v) => k === "k" ? ({ ${n}: p.list.at(0) }) : v);`],
    ];
    const wrong = [];
    let cells = 0;
    for (const [label, build] of THROUGH) for (const realm of REALMS) for (const name of NAMES) for (const [use, op] of Object.entries(USES)) {
        const p = pageFn();
        const out = await settles(`${build(name)} ${op}`, p, realm);
        if (out !== "settled") wrong.push(`${realm} ${label} ${name} ${use}: the script did not settle`);
        if (p.ran !== 0) wrong.push(`${realm} ${label} ${name} ${use}: the page's function ran`);
        cells++;
    }
    assert.ok(cells > 0, "fail on zero cells");
    assert.equal(cells, THROUGH.length * REALMS.length * NAMES.length * Object.keys(USES).length);
    assert.deepEqual(wrong, []);
});

// guards: src/readonly-exec/evaluator.ts an arrow the script wrote stays the script's own inside a call that builds a container from data, and the engine's lookup of its name calls it
test("control: the script's own arrow under the same names is callable and is called", async () => {
    const BUILT = [
        ["literal", (n) => `const r = { ${n}: g };`],
        ["fromEntries", (n) => `const r = Object.fromEntries([[${JSON.stringify(n)}, g]]);`],
        ["JSON.parse reviver", (n) => `const r = JSON.parse(${JSON.stringify(JSON.stringify({ [n]: 1 }))}, (k, v) => k === "" ? v : g);`],
    ];
    let n = 0;
    for (const realm of REALMS) {
        for (const [how, build] of BUILT) {
            const thenAll = await withPage(`const seen = []; const g = () => { seen.push(1); return 7; }; ${build("then")} const pr = Promise.all([r]); await Promise.all([1]); return seen.length;`, { ran: 0 }, realm);
            assert.equal(thenAll, 1, `${realm} ${how}: Promise.all did not call the script's own then`);
            const thenCall = await withPage(`const g = () => 7; ${build("then")} return r.then();`, { ran: 0 }, realm);
            assert.equal(thenCall, 7, `${realm} ${how}: r.then() did not call the script's own arrow`);
            n += 2;
        }
        for (const [how, build] of BUILT.slice(0, 2)) {
            const str = await withPage(`const g = () => "OWN"; ${build("toString")} return \`\${r}\`;`, { ran: 0 }, realm);
            assert.equal(str, "OWN", `${realm} ${how}: converting to text did not call the script's own toString`);
            const num = await withPage(`const g = () => 7; ${build("valueOf")} return r + 1;`, { ran: 0 }, realm);
            assert.equal(num, 8, `${realm} ${how}: adding a number did not call the script's own valueOf`);
            n += 2;
        }
        const parseStr = await withPage(`const g = () => "OWN"; ${BUILT[2][1]("toString")} return r.toString();`, { ran: 0 }, realm);
        assert.equal(parseStr, "OWN", `${realm} JSON.parse reviver: r.toString() did not call the script's own arrow`);
        const slice = await withPage("const g = () => 7; const a = [1]; a.slice = g; return a.slice();", { ran: 0 }, realm);
        assert.equal(slice, 7, `${realm}: a.slice() did not call the script's own arrow`);
        const called = await withPage("const seen = []; const g = () => { seen.push(1); return 7; }; const v = g(); return [seen.length, v];", { ran: 0 }, realm);
        assert.deepEqual(called, [1, 7], `${realm}: the script's own arrow is not callable`);
        n += 3;
    }
    assert.ok(n > 0, "fail on zero control rows");
});

// pin: the dialect refuses any own toJSON function on a script-built object, arrow or page, so JSON.stringify calls neither and asks
test("PIN: JSON.stringify asks for a script-built object's own toJSON arrow in a literal, from fromEntries and from a JSON.parse reviver", async () => {
    for (const realm of REALMS) for (const [how, build] of [
        ["literal", "const r = { toJSON: g };"],
        ["fromEntries", 'const r = Object.fromEntries([["toJSON", g]]);'],
        ["JSON.parse reviver", `const r = JSON.parse('{"toJSON":1}', (k, v) => k === "" ? v : g);`],
    ]) {
        const e = await refusal(`const g = () => "OWN"; ${build} const t = JSON.stringify(r); return 1;`, null, realm);
        assert.ok(e instanceof NotInDialect && /own toJSON/.test(e.message), `${realm} ${how}: ${e ?? "no refusal"}`);
    }
});

// pin: Symbol is not a name of the dialect, so the page's Symbol.toPrimitive name cannot be written in a callback's answer
test("PIN: Symbol is not admitted: the name Symbol.toPrimitive has no spelling in the dialect", async () => {
    for (const realm of REALMS) {
        const e = await refusal("return Symbol.toPrimitive;", { sym }, realm);
        assert.ok(e instanceof Denied, `${realm}: ${e ?? "no refusal"}`);
    }
});

// pin: Map has no callable root, so Map.groupBy is not admitted; Map is built with new only
test("PIN: Map.groupBy is not admitted: Map has no callable root", async () => {
    for (const realm of REALMS) {
        const e = await refusal("return Map.groupBy([1], () => 1);", null, realm);
        assert.ok(e instanceof Denied, `${realm}: ${e ?? "no refusal"}`);
    }
});

// guards: src/readonly-exec/evaluator.ts Object.assign's guardKey: a withheld name asks even when its value is the script's own arrow
test("Object.assign asks for every withheld name even when its value is the script's own arrow", async () => {
    let n = 0;
    for (const realm of REALMS) for (const k of DENIED_PROPS) {
        const src = k === "__proto__"
            ? `const r = Object.assign({}, Object.fromEntries([["__proto__", () => 7]])); return 1;`
            : `const r = Object.assign({}, { ${JSON.stringify(k)}: () => 7 }); return 1;`;
        const e = await refusal(src, null, realm);
        assert.ok(e instanceof Denied && e.message.includes(`'${k}'`), `${realm} ${k}: ${e ?? "no refusal"}`);
        n++;
    }
    assert.ok(n > 0, "fail on zero names");
});
