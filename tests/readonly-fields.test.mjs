// readonly-fields.test.mjs — what the dialect puts under a name on an object the script built.
//
// A written field and `Object.assign` follow one rule: a key the dialect withholds asks, and a page's function arrives as a reference the
// script cannot call. A call that builds an object from data gives it each name as a plain field. A list keeps its items as they are, and
// the script reads a function among them as that reference. The first table decides every admitted call; the second walks every way a
// value reaches a variable against every way a field is written.
// A new way in inside a kind of syntax that already has a row (a parameter with a default, say) is not noticed,
// nor is a new call of a kind that `NO_CALLBACK` gives one reason for as a whole.
import { test } from "node:test";
import assert from "node:assert/strict";

const { evalReadonly, NotInDialect, Denied } = await import("../src/readonly-exec.ts");
const { BUILDS, KEEPS_MARK } = await import("../src/readonly-exec/result-marks.ts");
const { CONVERT } = await import("../src/readonly-exec/read-script.ts");
const { DENIED_PROPS } = await import("../src/readonly-exec/policy.ts");
const { asTable } = await import("../src/table/table-data.ts");

const REALMS = ["page", "worker"];
/** The value of `src` with `p`, which the script did not build, in scope. */
async function withPage(src, p, realm) {
    const ask = (js) => realm === "page" ? evalReadonly(`const p = document.p; ${js}`, { p }) : evalReadonly(`const p = await ml.models(); ${js}`, null, { models: async () => p }, undefined, { realm: "worker" });
    return (await ask(src)).value;
}
const asks = (e) => (e instanceof NotInDialect || e instanceof Denied) && !/is not available/.test(e.message);
/** A page's things, with the function `f` in each, and how often it ran. */
function page() {
    const p = { ran: 0 };
    const f = function () { p.ran++; return [7]; };
    Object.defineProperty(p, "throws", { get() { throw f; } });
    return Object.assign(p, { f, list: [f], two: [f, f], set: new Set([f]), map: new Map([["k", f]]), swapped: new Map([[f, 1]]), named: { slice: f }, pairs: [["slice", f]], nested: [[f]], sym: Symbol("s"),
        tables: Object.fromEntries([...DENIED_PROPS].map((k) => [`t_${k}`, asTable({ columns: [k], rows: [[1]] })])), bySymbol: { [Symbol.iterator]: f }, symbolPairs: [[Symbol.iterator, 1]] });
}

// --- every admitted call is in one class, or left out for a reason ---

const SETS = ["ObjectCtor.assign"];
/** A call that defines fields, and how it is given a name (`key`), a symbol and a function; null where its data can hold none. */
const DEFINES = {
    "ObjectCtor.fromEntries": { key: (k) => `Object.fromEntries([[${JSON.stringify(k)}, 1]])`, symbol: "Object.fromEntries(p.symbolPairs)", fn: "Object.fromEntries(p.pairs)" },
    // A group is an array, and what it holds are items.
    "ObjectCtor.groupBy": { key: (k) => `Object.groupBy([1], () => ${JSON.stringify(k)})`, symbol: "Object.groupBy([1], () => p.sym)", fn: null },
    // Text holds no symbol and no function; what a reviver answers may be one.
    "JSON.parse": { key: (k) => `JSON.parse(${JSON.stringify(JSON.stringify({ x: 1 }).replace("x", k))})`, symbol: null, fn: `JSON.parse('{"slice":1}', (k, v) => k === "" ? v : p.list.at(0))` },
    // A column's name is text, and a cell holds no function: `ml.table` refuses one.
    "table.records": { key: (k) => `p.tables[${JSON.stringify("t_" + k)}].records().at(0)`, symbol: null, fn: null },
};
/** A call whose result holds items, as an expression that answers a list with the page's function in it. */
const HOLDS = {
    "array.map": "p.list.map((x) => x)", "array.filter": "p.list.filter(() => true)", "array.slice": "p.list.slice()", "array.concat": "[].concat(p.list)", "array.flat": "p.nested.flat()",
    "array.flatMap": "p.nested.flatMap((x) => x)", "array.splice": "[...p.list].splice(0, 1)", "array.toSorted": "p.list.toSorted(() => 0)", "array.values": "[...p.list.values()]", "array.entries": "[...p.list.entries()].flat()",
    "array.sort": "[...p.list].sort(() => 0)", "array.reverse": "[...p.list].reverse()",
    "set.keys": "[...p.set.keys()]", "set.values": "[...p.set.values()]", "set.entries": "[...p.set.entries()].flat()",
    "map.keys": "[...p.swapped.keys()]", "map.values": "[...p.map.values()]", "map.entries": "[...p.map.entries()].flat()",
    "ObjectCtor.values": "Object.values({ k: p.list }).flat()", "ObjectCtor.entries": "Object.entries({ k: p.list }).flat(2)", "ArrayCtor.from": "Array.from(p.list)",
    "PromiseCtor.all": "(await Promise.all(p.list))", "PromiseCtor.allSettled": "(await Promise.allSettled(p.nested)).map((r) => r.value).flat()",
    "new.Array": "p.nested.map((x) => new Array(x)).flat(2)", "new.Set": "[...new Set(p.list)]", "new.Map": "[...new Map(p.pairs)].flat()", "call.Array": "p.nested.map((x) => Array(x)).flat(2)",
};
/** A call that asks for a page's function as an argument, so it never holds one. */
const REFUSES = {
    "array.push": "[].push(...p.list)", "array.unshift": "[].unshift(...p.list)", "array.fill": "[1].fill(...p.list)", "set.add": "new Set().add(...p.list)", "map.set": "p.list.map((x) => new Map().set(1, x))", "ArrayCtor.of": "Array.of(...p.list)",
};
/** Why a call is in no class, by kind and then by name: what it answers is never a container of the values it was given. */
const LEFT_OUT = {
    "*": "what a callback answered, or text", array: { keys: "numbers", forEach: "nothing", findIndex: "a place", findLastIndex: "a place", indexOf: "a place", lastIndexOf: "a place", some: "a truth", every: "a truth", includes: "a truth", join: "text" }, string: "text, or a list of texts", number: "text", regexp: "a list of texts, or a truth",
    date: "text or a number", set: { has: "a truth", delete: "a truth", clear: "nothing", forEach: "nothing" }, map: { set: "the map", has: "a truth", delete: "a truth", clear: "nothing", forEach: "nothing" }, element: "a DOM object, a list of them, or text", document: "a DOM object or a list of them",
    collection: "the page's nodes, which are no function", tokenlist: "texts", style: "text", console: "nothing", Math: "a number", JSON: { stringify: "text" }, ObjectCtor: { keys: "texts" }, ArrayCtor: { isArray: "a truth" },
    table: "cells, which hold no function: `ml.table` refuses one",
    DateCtor: "a number", NumberCtor: "a number or a truth", embedding: "numbers and the texts they belong to", ml: "the worker's own answer, a copy of data, or a table, whose calls have rows here", answer: "the run's answer, kept as texts",
    sh: "a promise of text", tasks: "a promise of text", vars: "a copy of stored data", fs: "what the session's files hold", fsnode: "a truth", view: "a promise of the worker's answer", effects: "a truth",
    new: { WeakSet: "its members cannot be listed", WeakMap: "its members cannot be listed", "*": "one value of its own kind, or the object it was given" }, call: "a primitive or a style",
};
const named = (kind, m) => `${kind}.${m}`;
const whyLeft = (kind, m) => { const w = Object.hasOwn(LEFT_OUT, kind) ? LEFT_OUT[kind] : undefined; return typeof w === "object" ? w[m] ?? w["*"] : w; };

test("every admitted call is in one class, or left out for a reason", () => {
    const all = [...Object.entries(BUILDS), ...Object.entries(KEEPS_MARK)].flatMap(([kind, t]) => Object.keys(t).map((m) => [kind, m]));
    assert.ok(all.length > 100);
    const items = Object.keys(ENTRIES["a call's result"]).filter((way) => way.includes(".") && !way.includes(" "));
    const classed = [...SETS, ...Object.keys(DEFINES), ...Object.keys(HOLDS), ...Object.keys(REFUSES), ...items];
    assert.equal(new Set(classed).size, classed.length, "in one class only");
    assert.deepEqual(all.filter(([kind, m]) => !classed.includes(named(kind, m)) && !whyLeft(kind, m)).map(([kind, m]) => named(kind, m)), []);
    // What builds a container is never left out by a kind's general reason alone unless that reason covers it.
    assert.deepEqual(classed.filter((c) => !all.some(([kind, m]) => named(kind, m) === c)), [], "a class names an admitted call");
});

// --- a call that sets, a call that defines, a call that holds ---

test("`Object.assign` asks for each key a written field asks for, and for a symbol, from the script's source and the page's", async () => {
    assert.ok(DENIED_PROPS.size > 0);
    for (const realm of REALMS) for (const target of ["[1, 2]", "{}"]) {
        for (const k of DENIED_PROPS) {
            const key = JSON.stringify(k), own = Object.defineProperty({}, k, { value: 1, enumerable: true });
            for (const src of [`const o = ${target}; o[${key}] = 1`, `Object.assign(${target}, p)`, `Object.assign(${target}, { a: 1 }, Object.fromEntries([[${key}, 1]]))`, `Object.assign(${target}, Object.fromEntries([[${key}, (x) => 1]]))`])
                await assert.rejects(withPage(src, own, realm), (e) => e instanceof Denied && e.message.includes(`'${k}'`), `${realm}: ${src}`);
        }
        const p = page();
        await assert.rejects(withPage(`return Object.assign(${target}, p.bySymbol)`, p, realm), (e) => asks(e) && /^Object\.assign from an object with a symbol key/.test(e.message));
        // A symbol that no copy takes is no reason to ask.
        assert.equal((await withPage(`return Object.assign(${target}, p)`, Object.defineProperty({ a: 1 }, p.sym, { value: 1 }), realm)).a, 1);
        const got = await withPage(`return Object.assign(${target}, p.named)`, p, realm);
        assert.equal(typeof got.slice, "function");
        assert.notEqual(got.slice, p.f);
        assert.equal(p.ran, 0);
    }
});

test("a call that builds an object from data defines each name as a plain field", async () => {
    let cells = 0;
    for (const realm of REALMS) for (const [call, { key, symbol, fn }] of Object.entries(DEFINES)) {
        if (key) for (const k of DENIED_PROPS) {
            const o = await withPage(`return ${key(k)}`, page(), realm), d = Object.getOwnPropertyDescriptor(o, k);
            assert.ok(d?.enumerable && "value" in d, `${call}: ${k}`);
            assert.equal(Array.isArray(o), false);
            assert.ok([null, Object.prototype].includes(Object.getPrototypeOf(o)), `${call}: ${k}`);
            await assert.rejects(withPage(`const o = ${key(k)}; return o[${JSON.stringify(k)}]`, page(), realm), Denied);
            await assert.rejects(withPage(`return Object.assign([1], ${key(k)})`, page(), realm), Denied);
            cells++;
        }
        if (symbol) { const p = page(); await assert.rejects(withPage(`return ${symbol}`, p, realm), (e) => asks(e) && e.message.includes(`${call.replace("ObjectCtor", "Object")} with a symbol key`), call); assert.equal(p.ran, 0); cells++; }
        if (fn) { const p = page(), o = await withPage(`return ${fn}`, p, realm); assert.equal(typeof o.slice, "function", call); assert.notEqual(o.slice, p.f, call); await assert.rejects(withPage(`return ${fn}.slice()`, p, realm), asks, call); assert.equal(p.ran, 0); cells++; }
    }
    assert.ok(cells > 0);
});

test("a list keeps a page's function as an item, and hands it to a named field as the reference", async () => {
    assert.ok(Object.keys(HOLDS).length > 0);
    const wrong = [];
    for (const realm of REALMS) for (const [call, list] of Object.entries(HOLDS)) {
        const p = page();
        const run = async (what, js, ok) => { try { const v = await withPage(js, p, realm); if (!ok(v)) wrong.push(`${realm} ${call}: ${what}`); } catch (e) { wrong.push(`${realm} ${call}: ${what}: ${e.message}`); } };
        const has = (v) => Object.values(v).some((x) => x === p.f);
        await run("holds the item", `const l = ${list}; return l`, has);
        await run("an item read by its index", `const l = ${list}; const o = {}; let i = 0; for (const x of l) { o["k" + i] = l[i]; i++; } return o`, (v) => !has(v));
        await run("Object.assign", `const l = ${list}; return Object.assign({}, l)`, (v) => !has(v));
        await run("a spread into a literal", `const l = ${list}; return { ...l }`, (v) => !has(v));
        await run("Object.fromEntries", `const l = ${list}; return Object.fromEntries(l.map((x, i) => ["k" + i, x]))`, (v) => !has(v));
        if (p.ran !== 0) wrong.push(`${realm} ${call}: the page's function ran`);
    }
    assert.deepEqual(wrong, []);
});

test("a call that would hold a page's function given as an argument asks for it", async () => {
    for (const realm of REALMS) for (const [call, js] of Object.entries(REFUSES)) { const p = page(); await assert.rejects(withPage(`return ${js}`, p, realm), asks, call); assert.equal(p.ran, 0, call); }
});

// --- however a value reached a variable, and however it is put under a name ---

/** Each admitted call that runs a callback, by what becomes of what the callback answers: put under a name ("named"), an item of a list
 *  ("item"), the call's own answer ("answer"), or nothing the script can take out again ("used"). `of` is the call, given the callback. */
const ANSWERS = {
    "JSON.parse": { as: "named", of: (f) => `JSON.parse('{"k":1}', ${f})` }, "JSON.stringify": { as: "used", of: (f) => `JSON.stringify({ k: 1 }, ${f})` },
    "array.map": { as: "item", of: (f) => `[1].map(${f})` }, "array.flatMap": { as: "item", of: (f) => `[1].flatMap(${f})` }, "ArrayCtor.from": { as: "item", of: (f) => `Array.from([1], ${f})` },
    "array.reduce": { as: "answer", of: (f) => `[1, 2].reduce(${f})` }, "array.reduceRight": { as: "answer", of: (f) => `[1, 2].reduceRight(${f})` }, "*.then": { as: "answer", of: (f) => `Promise.all([1]).then(${f})` },
    ...Object.fromEntries(["filter", "find", "findLast", "findIndex", "findLastIndex", "some", "every", "sort", "toSorted", "forEach"].map((m) => [`array.${m}`, { as: "used", of: (f) => `[1, 2].${m}(${f})` }])),
    "set.forEach": { as: "used", of: (f) => `new Set([1]).forEach(${f})` }, "map.forEach": { as: "used", of: (f) => `new Map([[1, 1]]).forEach(${f})` }, "ObjectCtor.groupBy": { as: "used", of: (f) => `Object.groupBy([1], ${f})` },
    "string.replace": { as: "used", of: (f) => `"a".replace("a", ${f})` }, "string.replaceAll": { as: "used", of: (f) => `"a".replaceAll("a", ${f})` },
    "collection.forEach": { as: "used", of: null }, "tokenlist.forEach": { as: "used", of: null },   // it answers nothing, and needs a document
};
/** What the calls of a kind below are called on. */
const ON = { array: "[1, 2]", string: '"aa"', regexp: "/a/", set: "new Set([1])", map: "new Map([[1, 1]])", ObjectCtor: "Object", ArrayCtor: "Array", PromiseCtor: "Promise", "*": "[1]", new: "new " };
/** The admitted calls that run no callback, by kind: every one of a kind (a reason), or each name with the arguments it takes. */
const NO_CALLBACK = {
    array: { slice: ["0", "1"], concat: ["[3]", "4"], flat: ["1"], splice: ["0", "1", "3"], keys: [], values: [], entries: [], at: ["0"], pop: [], shift: [], reverse: [], fill: ["1", "0", "1"], includes: ["1", "0"], indexOf: ["1", "0"], lastIndexOf: ["1", "0"], join: ["','"], push: ["3"], unshift: ["3"] },
    string: {
        split: ["'a'", "1"], match: ["/a/"], matchAll: ["/a/g"], substring: ["0", "1"], substr: ["0", "1"], toLowerCase: [], toUpperCase: [], trim: [], trimStart: [], trimEnd: [], startsWith: ["'a'", "0"], endsWith: ["'a'", "1"], padStart: ["4", "'b'"], padEnd: ["4", "'b'"],
        repeat: ["2"], charAt: ["0"], charCodeAt: ["0"], codePointAt: ["0"], normalize: ["'NFC'"], localeCompare: ["'b'", "'en'"], search: ["/a/"], includes: ["'a'", "0"], indexOf: ["'a'", "0"], lastIndexOf: ["'a'", "0"], slice: ["0", "1"], concat: ["'b'"], at: ["0"],
    },
    regexp: { exec: ["'a'"], test: ["'a'"] },
    set: { keys: [], values: [], entries: [], add: ["2"], has: ["1"], delete: ["1"], clear: [] }, map: { keys: [], values: [], entries: [], get: ["1"], set: ["1", "2"], has: ["1"], delete: ["1"], clear: [] },
    ObjectCtor: { keys: ["{ a: 1 }"], values: ["{ a: 1 }"], entries: ["{ a: 1 }"], fromEntries: ["[['a', 1]]"], assign: ["{}", "{ a: 1 }"] }, ArrayCtor: { of: ["1", "2"], isArray: ["[1]"] }, PromiseCtor: { all: ["[1]"], allSettled: ["[1]"] }, "*": { toString: ["10"] },
    new: { Set: ["[1]"], Map: ["[[1, 1]]"], WeakSet: ["[{}]"], WeakMap: ["[[{}, 1]]"], Array: ["1", "2"], Date: ["0", "1"], RegExp: ["'a'", "'g'"], Number: ["1"], String: ["1"], Boolean: ["1"], Error: ["'a'"], Object: ["{}"] },
    collection: { keys: [], values: [], entries: [], item: [], at: [] }, tokenlist: { keys: [], values: [], entries: [], contains: [], item: [] },   // these need a document, so they are named and not run
    table: { col: [], select: [], records: [], head: [], copy: [] },
    element: "a selector or a name", document: "a selector or a name", embedding: "numbers", ml: "data for the worker", answer: "text", vars: "a name and data", fs: "a path and data", number: "numbers", date: "numbers", style: "a name", console: "printed",
    Math: "numbers", DateCtor: "numbers", NumberCtor: "numbers", sh: "words", tasks: "a name", fsnode: "nothing", view: "data", effects: "names", call: "a value it converts",
};
/** Each place a value enters a script variable `x`, and the ways through it; `body` runs with `x` there. A way through a call is named by
 *  the call, so a call the dialect admits later is in no row here and fails the check below until it is given one. */
const ENTRIES = {
    "a callback's argument": {
        ...Object.fromEntries(["forEach", "map", "filter", "flatMap", "find", "findLast", "findIndex", "findLastIndex", "some", "every", "sort", "toSorted"].map((m) => [`array.${m}`, (body) => `[...p.two].${m}((x) => { ${body} return 1; })`])),
        "array.reduce": (body) => `p.two.reduce((n, x) => { ${body} return 1; })`, "array.reduceRight": (body) => `p.two.reduceRight((x) => { ${body} return 1; })`,
        "set.forEach": (body) => `p.set.forEach((x) => { ${body} })`, "map.forEach": (body) => `p.map.forEach((x) => { ${body} })`,
        "ArrayCtor.from": (body) => `Array.from(p.two, (x) => { ${body} return 1; })`, "ObjectCtor.groupBy": (body) => `Object.groupBy(p.two, (x) => { ${body} return 1; })`,
        "JSON.stringify": (body) => `JSON.stringify(p.list, (k, x) => { if (k === "") return x; ${body} return 1; })`,
        "a promise's then": (body) => `await Promise.all(p.list).then((l) => { const x = l.at(0); ${body} })`,
    },
    "a loop's item": { "a list": (body) => `for (const x of p.list) { ${body} }`, "a Set": (body) => `for (const x of p.set) { ${body} }`, "a Map's values": (body) => `for (const x of p.map.values()) { ${body} }`, "a pattern": (body) => `for (const [, x] of p.map) { ${body} }` },
    "a call's result": {
        ...Object.fromEntries(["find", "findLast"].map((m) => [`array.${m}`, (body) => `const x = p.list.${m}(() => true); ${body}`])), "array.at": (body) => `const x = p.list.at(0); ${body}`,
        ...Object.fromEntries(["pop", "shift"].map((m) => [`array.${m}`, (body) => `const x = [...p.list].${m}(); ${body}`])), ...Object.fromEntries(["reduce", "reduceRight"].map((m) => [`array.${m}`, (body) => `const x = p.list.${m}((a) => a); ${body}`])),
        "map.get": (body) => `const x = p.map.get("k"); ${body}`, "a built Map's get": (body) => `const x = new Map(p.pairs).get("slice"); ${body}`, "the script's own arrow": (body) => `const g = () => p.list.at(0); const x = g(); ${body}`,
        "a group's item": (body) => `Object.groupBy(p.list, () => "k").k.forEach((x) => { ${body} })`,
    },
    "what a callback answered": Object.fromEntries(Object.entries(ANSWERS).filter(([, { as }]) => as === "item" || as === "answer").map(([call, { as, of }]) => [call, (body) => `const r = await ${of("() => p.list.at(0)")}; const x = ${as === "item" ? "r.at(0)" : "r"}; ${body}`])),
    "an awaited value": { "Promise.all": (body) => `const x = (await Promise.all(p.list)).at(0); ${body}`, then: (body) => `const x = await Promise.all(p.list).then((l) => l.at(0)); ${body}` },
    "a spread argument": { "a list": (body) => `((x) => { ${body} })(...p.list)`, "a Set": (body) => `((x) => { ${body} })(...p.set)` },
    "what a catch is given": { "a getter's throw": (body) => `try { const y = p.throws; } catch (x) { ${body} }` },
    "a read": { "by name": (body) => `const x = p.f; ${body}`, "a pattern": (body) => `const [x] = p.list; ${body}`, "a parameter's pattern": (body) => `(([x]) => { ${body} })(p.list)` },
    "a value the script holds": { "an assignment": (body) => `let x = 1; x = p.list.at(0); ${body}`, "a conditional": (body) => `const x = p.ran === 0 ? p.list.at(0) : 1; ${body}`, "a logical": (body) => `const x = p.list.at(0) ?? 1; ${body}` },
};
/** Where each kind of syntax the reader names lets a value into a variable: an entry above, or in words why it lets none in. */
const SYNTAX = {
    ArrowFunctionExpression: ["a callback's argument", "a spread argument"], FunctionExpression: ["a callback's argument", "a spread argument"], ForOfStatement: ["a loop's item"], CallExpression: ["a call's result", "what a callback answered"], AwaitExpression: ["an awaited value"],
    TryStatement: ["what a catch is given"], MemberExpression: ["a read"], VariableDeclaration: ["a read", "a value the script holds"], AssignmentExpression: ["a value the script holds"], ConditionalExpression: ["a value the script holds"], LogicalExpression: ["a value the script holds"],
    Identifier: ["a value the script holds"], ArrayExpression: "a container: an item is read from it", ObjectExpression: "a container, and the table of stores", NewExpression: "a container: a value is read from it by a call",
    ParenthesizedExpression: "the expression inside", ChainExpression: "the expression inside", Literal: "the script's own text", TemplateLiteral: "text", UnaryExpression: "text, a number or a truth", BinaryExpression: "text, a number or a truth", UpdateExpression: "a number",
    Program: "statements", BlockStatement: "statements", ExpressionStatement: "a statement", IfStatement: "statements", ForStatement: "statements", WhileStatement: "statements", DoWhileStatement: "statements", SwitchStatement: "statements", ReturnStatement: "ends the arrow", BreakStatement: "a jump", ContinueStatement: "a jump",
    ForInStatement: "refused", ThrowStatement: "refused", LabeledStatement: "refused", FunctionDeclaration: "read as an arrow given a name, or refused", ThisExpression: "no name of the environment", SequenceExpression: "refused", TaggedTemplateExpression: "refused",
};
const ROUTES = Object.fromEntries(Object.entries(ENTRIES).flatMap(([entry, ways]) => Object.entries(ways).map(([way, route]) => [`${entry}, ${way}`, route])));
/** Each way a field named `k` of an object of the script's is given `x`; it leaves the object in `o`. */
const STORES = {
    "a written member": (k) => `o = {}; o.${k} = x;`, "a computed member": (k) => `o = {}; o[${JSON.stringify(k)}] = x;`, "a member of an array": (k) => `o = [1, 2]; o.${k} = x;`, "a logical assignment": (k) => `o = { ${k}: null }; o.${k} = o.${k} ?? x;`,
    "a literal's field": (k) => `o = { ${k}: x };`, "a shorthand field": (k) => `const ${k} = x; o = { ${k} };`, "a spread of a literal": (k) => `o = { ...{ ${k}: x } };`,
    "Object.assign": (k) => `o = Object.assign([1, 2], { ${k}: x });`, "Object.fromEntries": (k) => `o = Object.fromEntries([[${JSON.stringify(k)}, x]]);`,
    "JSON.parse": (k) => `o = JSON.parse('{"${k}":1}', (n, v) => n === "" ? v : x);`,
};
/** What a name is for: the script's own call of it, and what the engine looks it up for by itself. */
const NAMES = { slice: "o.slice()", toString: "`${o}`", valueOf: "+o", toJSON: "JSON.stringify(o)", then: "await o" };

test("every kind of syntax says where it lets a value into a variable, and every such place has a way through it", () => {
    const kinds = Object.keys(CONVERT);
    assert.ok(kinds.length > 30);
    assert.deepEqual(kinds.filter((k) => !Object.hasOwn(SYNTAX, k)), [], "a kind of syntax in no row");
    assert.deepEqual(Object.keys(SYNTAX).filter((k) => !kinds.includes(k)), [], "a row for no kind of syntax");
    const places = new Set(Object.values(SYNTAX).filter(Array.isArray).flat());
    assert.deepEqual([...places].sort(), Object.keys(ENTRIES).sort());
    assert.deepEqual(Object.entries(ENTRIES).filter(([, ways]) => Object.keys(ways).length === 0), []);
});

/** What became of `g`, which a callback answered, in the value `r` a call gave. */
function became(r, g) {
    if (r === g) return "answer";
    if (Array.isArray(r)) return r.includes(g) ? "item" : "used";
    return r !== null && typeof r === "object" && Object.values(r).includes(g) ? "named" : "used";
}

test("every admitted call runs no callback, or says what becomes of the callback's answer, and the table of fields has a way for it", async () => {
    const all = [...new Set([BUILDS, KEEPS_MARK].flatMap((t) => Object.entries(t).flatMap(([kind, calls]) => Object.keys(calls).map((m) => named(kind, m)))))];
    const none = (c) => { const [kind, m] = [c.slice(0, c.lastIndexOf(".")), c.slice(c.lastIndexOf(".") + 1)], w = NO_CALLBACK[kind]; return typeof w === "string" || Object.hasOwn(w ?? {}, m); };
    assert.ok(all.length > 100);
    assert.deepEqual(all.filter((c) => none(c) === Object.hasOwn(ANSWERS, c)), [], "a call in neither table, or in both");
    assert.deepEqual(Object.keys(ANSWERS).filter((c) => !all.includes(c)), [], "a row for no admitted call");
    // Each row is what the call does: the callback ran, and its answer, an arrow of the script's, is where the row says.
    const count = { named: 0, item: 0, answer: 0, used: 0 };
    for (const realm of REALMS) for (const [call, { as, of }] of Object.entries(ANSWERS)) {
        count[as]++;
        if (of === null) continue;
        // `groupBy` and a comparator convert the answer, and ask for an arrow: what ran is seen with a number.
        const ran = await withPage(`const seen = []; await ${of("() => { seen.push(1); return 1; }")}; return seen.length`, page(), realm);
        assert.ok(ran > 0, `${call}: the callback ran`);
        const got = await withPage(`const g = () => 1; const r = await ${of("() => g")}; return [[r], g]`, page(), realm).catch((e) => { if (!asks(e)) throw e; return [[null], 1]; });
        if (call === "JSON.parse") {   // the last answer is the whole value, so the callback answers the arrow for the name only
            const [o, g] = await withPage(`const g = () => 1; return [${of('(k, v) => k === "" ? v : g')}, g]`, page(), realm);
            assert.equal(became(o, g), as, call);
        } else assert.equal(became(got[0][0], got[1]), as, `${realm}: ${call}`);
    }
    for (const [as, n] of Object.entries(count)) assert.ok(n > 0, as);
    for (const [call, { as }] of Object.entries(ANSWERS)) {
        if (as === "named") assert.ok(Object.hasOwn(STORES, call), `${call}: a way of putting a value under a name`);
        if (as === "item" || as === "answer") assert.ok(Object.hasOwn(ENTRIES["what a callback answered"], call), call);
    }
});

/** A call and the place where a function stops it before it starts, and why: the place takes what a function is not. */
const STOPS = {
    "array.join, place 1": "a separator is text", "string.normalize, place 1": "one of four names", "new.RegExp, place 2": "the letters of its flags", "ObjectCtor.assign, place 1": "an object or a list the script built",
    ...Object.fromEntries(["ObjectCtor.fromEntries", "PromiseCtor.all", "PromiseCtor.allSettled", "new.Set", "new.Map", "new.WeakSet", "new.WeakMap"].map((c) => [`${c}, place 1`, "a list to walk"])),
};

test("a call listed as running no callback runs none, in whatever place it is given one", async () => {
    const wrong = [];
    const stopped = new Set();
    let ran = 0;
    for (const realm of REALMS) for (const [kind, on] of Object.entries(ON)) for (const [m, takes] of Object.entries(NO_CALLBACK[kind])) for (let at = 0; at <= takes.length; at++) {
        const given = [...takes]; given[at] = "f";
        const cell = `${named(kind, m)}, place ${at + 1}`, js = kind === "new" ? `new ${m}(${given})` : `${on}.${m}(${given})`;
        const end = await withPage(`const seen = []; const f = () => { seen.push(1); return 1; }; let end = "ended"; try { await ${js}; } catch (e) { end = "threw: " + e.message; } return [seen.length, end]`, page(), realm).catch((e) => { if (!asks(e)) throw e; return [0, `asked: ${e.message}`]; });
        if (end[0] === 0 && end[1] === "ended") ran++; else if (end[0] === 0 && Object.hasOwn(STOPS, cell)) stopped.add(cell); else wrong.push(`${realm} ${cell}: ${end.join(" ")}`);
    }
    assert.ok(ran > 100);
    assert.deepEqual(wrong, []);
    assert.deepEqual([...stopped].sort(), Object.keys(STOPS).sort(), "a row for a place that stops nothing");
});

test("every admitted call that hands a callback one of the page's values is a way through the table", () => {
    // What these hand over is a number, a text, a node or a list: `then` has a route by its own name.
    const other = { "JSON.parse": "what the text says", "string.replace": "text", "string.replaceAll": "text", "collection.forEach": "a node", "tokenlist.forEach": "text", "*.then": "what was awaited" };
    const ways = ENTRIES["a callback's argument"];
    assert.ok(Object.keys(ways).length > 10);
    assert.deepEqual(Object.keys(ANSWERS).filter((c) => Object.hasOwn(ways, c) === Object.hasOwn(other, c)), []);
});

/** Wait for a use to end, whatever it ends with, and no longer than a moment: a page's function awaited as `then` never answers. */
async function within(use) {
    let timer;
    await Promise.race([use.catch(() => {}), new Promise((done) => { timer = setTimeout(done, 50); })]);
    clearTimeout(timer);
}

test("a page's function under a name is the reference, however it reached the script and however it was stored", async () => {
    const ways = Object.entries(ROUTES), stores = Object.entries(STORES), wrong = [];
    assert.ok(ways.length > 0 && stores.length > 0);
    for (const realm of REALMS) for (const [way, route] of ways) for (const [how, store] of stores) for (const [name, use] of Object.entries(NAMES)) {
        const p = page(), cell = `${realm}: ${way}, ${how}, ${name}`, put = `let o = null; ${route(store(name))};`.replace(/\};$/, "}").replace(/;;$/, ";");
        try {
            const [o] = await withPage(`${put} return [o]`, p, realm);
            if (typeof o?.[name] !== "function" || o[name] === p.f) wrong.push(`${cell}: stored ${typeof o?.[name]}`);
        } catch (e) { if (name !== "toJSON" || !/^a value with its own toJSON/.test(e.message)) wrong.push(`${cell}: ${e.message}`); }   // such an object is not answered at all
        for (const js of [use, `o.${name}()`]) await within(withPage(`${put} const r = ${js}; return 1`, p, realm));
        if (p.ran !== 0) wrong.push(`${cell}: ran`);
    }
    assert.deepEqual(wrong, []);
});

test("an arrow of the script's stays the arrow under a name, and ordinary data is stored as it is", async () => {
    for (const realm of REALMS) {
        // A spread reads its source by name, where a function is the reference.
        for (const [how, store] of Object.entries(STORES)) { const [o, x] = await withPage(`const x = () => 41; let o = null; ${store("run")} return [o, x]`, page(), realm); assert.equal(o.run === x, how !== "a spread of a literal", how); }
        assert.equal(await withPage("const o = Object.assign({}, { valueOf: () => 41 }); return o + 1", page(), realm), 42);
        assert.deepEqual(await withPage("return Object.assign({ z: 0 }, p, null, undefined, 7, 'xy', { a: 3 })", { a: 1, b: { c: 2 } }, realm), { 0: "x", 1: "y", z: 0, a: 3, b: { c: 2 } });
        assert.deepEqual(await withPage("const a = [1, 2, 3]; return Object.assign(a, a, { length: 2 }, [9])", page(), realm), [9, 2]);
    }
});

// --- a symbol is no name a script writes ---

test("a symbol as a computed key asks, in a read, a write and a change, and nothing of the page runs", async () => {
    for (const realm of REALMS) for (const js of ["return p.list[p.sym]", "const o = {}; o[p.sym] = 1; return o", "const o = {}; o[p.sym] += 1; return o", "const o = {}; o[p.sym]++; return o", "return p.list?.[p.sym]", "return p.list[p.sym]()"]) {
        const p = page();
        await assert.rejects(withPage(js, p, realm), (e) => e instanceof NotInDialect && /^a symbol as a property key/.test(e.message), `${realm}: ${js}`);
        assert.equal(p.ran, 0);
    }
});
