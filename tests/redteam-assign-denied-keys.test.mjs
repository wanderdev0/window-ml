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

// guards: src/readonly-exec/evaluator.ts Object.assign writes no source key onto a script-built target, so Symbol.species stays the script's own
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
