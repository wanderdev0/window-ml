// dialect-ops.mjs — every data operation of the read-only exec dialect as a script fragment, over a value large enough that the
// host's own work is what costs: the ONE list that notebooks/readonly/op-cost-bench.mjs times and tests/readonly-charges.test.mjs
// holds to the target. A method added to the dialect needs an entry here, or a reason in NOT_TIMED.

import { asTable } from "../../src/table/table-data.ts";
import { Embedding } from "../../src/ml/embedding.ts";

const pre = {
  array: 'const v = "x".repeat(900000).split("").fill(1);', strings: 'const v = "x".repeat(900000).split("").fill("abcdefgh");',
  string: 'const v = "abcdefgh ".repeat(800000);', set: 'const v = new Set(numsData);', map: 'const v = new Map(pairsData);', objs: 'const v = objsData;', obj: 'const v = objData;', ints: 'const v = intsData;', small: 'const v = smallData;', smallset: 'const v = new Set([1, 2, 3]);',
  table: 'const v = (await ml.dereference("@tool:a1b2c3d")).table;', embedding: 'const v = (await ml.dereference("@tool:a1b2c3d")).embedding; const c = nums20k.map((key) => ({ key, embedding: v }));',
};
const make = { nums: () => Array.from({ length: 300000 }, (_, i) => i), pairs: () => Array.from({ length: 200000 }, (_, i) => [i, i]), objs: () => Array.from({ length: 100000 }, (_, i) => ({ a: i, b: "x" })),
  obj: () => Object.fromEntries(Array.from({ length: 100000 }, (_, i) => ["k" + i, i])), ints: () => Object.fromEntries(Array.from({ length: 100000 }, (_, i) => [i, i])), small: () => Object.fromEntries(Array.from({ length: 100 }, (_, i) => ["k" + i, i])) };
export const DATA = Object.fromEntries(Object.entries(make).map(([k, f]) => [k + 'Data', f()]));
DATA.nums20k = Array.from({ length: 20_000 }, (_, i) => i);
const arr = { map: "v.map((x) => x)", filter: "v.filter((x) => x)", forEach: "v.forEach((x) => x)", reduce: "v.reduce((a, x) => a, 0)", reduceRight: "v.reduceRight((a, x) => a, 0)", find: "v.find((x) => x > 5)", findIndex: "v.findIndex((x) => x > 5)", findLast: "v.findLast((x) => x > 5)", findLastIndex: "v.findLastIndex((x) => x > 5)", some: "v.some((x) => x > 5)", every: "v.every((x) => x)", includes: "v.includes(9)", indexOf: "v.indexOf(9)", lastIndexOf: "v.lastIndexOf(9)", slice: "v.slice(1)", concat: "v.concat([1])", join: "v.join()", flat: "v.flat()", flatMap: "v.flatMap((x) => x)", sort: "v.sort()", reverse: "v.reverse()", at: "v.at(-1)", fill: "v.fill(2)", push: "v.push(1)", pop: "v.pop()", shift: "v.shift()", unshift: "v.unshift(1)", splice: "v.splice(0, 1)", keys: "[...v.keys()]", values: "[...v.values()]", entries: "[...v.entries()]" };
const str = { substring: "v.substring(1)", substr: "v.substr(1)", toLowerCase: "v.toLowerCase()", toUpperCase: "v.toUpperCase()", trim: "v.trim()", trimStart: "v.trimStart()", trimEnd: "v.trimEnd()", split: 'v.split(" ")', startsWith: 'v.startsWith("q")', endsWith: 'v.endsWith("q")', replace: 'v.replace("q", "z")', replaceAll: 'v.replaceAll("a", "z")', padStart: "v.padStart(9000000)", padEnd: "v.padEnd(9000000)", repeat: "v.repeat(1)", charAt: "v.charAt(5)", charCodeAt: "v.charCodeAt(5)", codePointAt: "v.codePointAt(5)", normalize: "v.normalize()", localeCompare: 'v.localeCompare(v + "a")', match: "v.match(/q/g)", matchAll: "v.matchAll(/q/g)", search: "v.search(/q/)", includes: 'v.includes("q")', indexOf: 'v.indexOf("q")', lastIndexOf: 'v.lastIndexOf("q")', slice: "v.slice(1)", concat: 'v.concat("a")', at: "v.at(5)" };
const coll = (m) => ({ has: "v.has(5)", get: "v.get(5)", add: "v.add(5)", set: "v.set(5, 1)", delete: "v.delete(5)", forEach: "v.forEach((x) => x)", keys: "[...v.keys()]", values: "[...v.values()]", entries: "[...v.entries()]", clear: "new Set([1]).clear()" })[m];
const ops = [];
const add = (name, p, op) => ops.push({ name, setup: pre[p], op: op.startsWith("const") ? `[1].forEach(() => { ${op}; })` : op });
for (const [m, op] of Object.entries(arr)) add("array." + m, "array", op);
for (const [m, op] of Object.entries(str)) add("string." + m, "string", op);
for (const [k, ms] of [["set", ["has", "add", "delete", "forEach", "keys", "values", "entries", "clear"]], ["map", ["has", "get", "set", "delete", "forEach", "keys", "values", "entries", "clear"]]]) for (const m of ms) add(k + "." + m, k, coll(m));
const more = [
    ["Object.keys(array)", "array", "Object.keys(v)"], ["Object.values(array)", "array", "Object.values(v)"], ["Object.entries(array)", "array", "Object.entries(v)"], ["Object.assign(array)", "array", "Object.assign({}, v)"], ["Object.assign(array into array)", "array", "Object.assign([], v)"],
    ["Object.keys(object)", "obj", "Object.keys(v)"], ["Object.values(object)", "obj", "Object.values(v)"], ["Object.entries(object)", "obj", "Object.entries(v)"], ["Object.assign(object)", "obj", "Object.assign({}, v)"],
    ["Object.assign(string)", "string", "Object.assign({}, v.slice(0, 900000))"], ["Object.keys(string)", "string", "Object.keys(v.slice(0, 900000))"], ["Object.entries(string)", "string", "Object.entries(v.slice(0, 900000))"],
    ["Object.fromEntries", "array", "Object.fromEntries(v.slice(0, 100000).map((x, i) => [i, x]))"], ["Object.fromEntries(entries)", "map", "Object.fromEntries(v)"],
    ["Object.groupBy", "array", "Object.groupBy(v, (x) => x)"], ["Object.groupBy(each its own)", "array", "Object.groupBy(v.slice(0, 100000), (x, i) => i)"], ["Object.groupBy(set)", "set", "Object.groupBy(v, (x) => x % 2)"],
    ["Array.from(array)", "array", "Array.from(v)"], ["Array.from(set)", "set", "Array.from(v)"], ["Array.from(map)", "map", "Array.from(v)"], ["Array.from(string)", "string", "Array.from(v.slice(0, 900000))"], ["Array.from({length})", "array", "Array.from({ length: 900000 })"], ["Array.of", "array", "Array.of(v)"], ["Array.isArray", "array", "Array.isArray(v)"], ["Array(n)", "array", "Array(900000)"], ["new Array(n)", "array", "new Array(900000)"],
    ["new Set(array)", "array", "new Set(v)"], ["new Set(objects)", "objs", "new Set(v)"], ["new Set(set)", "set", "new Set(v)"], ["new Set(string)", "string", "new Set(v)"], ["new Map(map)", "map", "new Map(v)"],
    ["JSON.stringify(array)", "array", "JSON.stringify(v)"], ["JSON.stringify(objects)", "objs", "JSON.stringify(v)"], ["JSON.stringify(object)", "obj", "JSON.stringify(v)"], ["JSON.stringify(string)", "string", "JSON.stringify(v.slice(0, 900000))"], ["JSON.parse", "string", 'JSON.parse("[" + "1,".repeat(900000) + "1]")'], ["JSON.parse(objects)", "string", `JSON.parse("[" + '{"a":1},'.repeat(100000) + "1]")`],
    ["spread array", "array", "[...v]"], ["spread set", "set", "[...v]"], ["spread object", "obj", "({ ...v })"], ["spread array into object", "array", "({ ...v })"], ["spread call", "array", "Math.max(...v.slice(0, 50000))"], ["destructure array", "array", "const [a, b] = v"], ["destructure rest", "array", "const [a, ...b] = v"], ["destructure set", "set", "const [a, b] = v"],
    ["String(array)", "array", "String(v)"], ["template", "array", "`${v}`"], ["array + string", "array", 'v + ""'], ["Number(string)", "string", "Number(v)"], ["parseInt", "string", "parseInt(v)"], ["string ===", "string", 'v === v.slice(0)'], ["string <", "string", 'v < v + "a"'], ["string +", "string", 'v + "a"'], ["string key", "string", "({})[v]"],
    ["array.sort(cmp)", "array", "v.sort((a, b) => a - b)"], ["array.toSorted", "array", "v.toSorted()"], ["array.toSorted(cmp)", "array", "v.toSorted((a, b) => a - b)"], ["strings.toSorted", "strings", "v.toSorted()"], ["strings.sort", "strings", "v.sort()"], ["strings.join", "strings", 'v.join("")'], ["strings.indexOf", "strings", 'v.indexOf("abcdefgi")'], ["array of arrays flat", "array", "[v.slice(0, 400000), v.slice(0, 400000)].flat()"], ["array.concat self", "array", "[].concat(v)"], ["length read", "array", "v.length"], ["index read", "array", "v[5]"],
    ["console.log(array)", "array", "console.log(v)"], ["console.log(string)", "string", "console.log(v)"], ["console.log(joined string)", "string", 'console.log(v + "a")'], ["console.log(two strings)", "string", "console.log(v, v)"], ["console.log(two joined strings)", "string", 'console.log(v + "a", v + "b")'], ["Promise.all", "array", "await Promise.all(v)"], ["Promise.allSettled", "array", "await Promise.allSettled(v)"], ["regexp.test", "string", "/q/.test(v)"], ["regexp.exec", "string", "/q/.exec(v)"], ["split chars", "string", 'v.slice(0, 900000).split("")'], ["matchAll many", "string", "v.slice(0, 900000).matchAll(/a/g)"], ["replace fn", "string", 'v.slice(0, 900000).replace(/a/g, (x) => x)'], ["new RegExp", "string", 'new RegExp("a")'], ["new Date", "array", "new Date(v)"],
];
for (const b of ["keys", "values", "entries"]) for (const p of ["ints", "small"]) more.push([`Object.${b}(${p})`, p, `Object.${b}(v)`]);
for (const p of ["ints", "small"]) more.push([`Object.assign(${p})`, p, "Object.assign({}, v)"]);
for (const [m, op] of Object.entries({ col: 'v.col("a")', select: 'v.select(["a", "b"])', records: "v.records()", head: "v.head(150000)", copy: "v.copy()" })) more.push(["table." + m, "table", op]);
more.push(["embedding.dot", "embedding", "v.dot(v)"], ["embedding.rank", "embedding", "v.rank(c)"]);
more.push(["BASE nothing", "small", "i"], ["BASE array.at", "small", "[1].at(0)"], ["BASE set.has small", "smallset", "v.has(5)"], ["BASE string.at", "small", '"abc".at(0)'], ["BASE i+i", "small", "i + i"]);
for (const [n, p, o] of more) add(n, p, o);
/** @type {{ name: string, setup: string, op: string }[]} each: run `setup` once, then `op` in a loop over its `v`. */
export const OPS = ops;

/** The `ml` the table and embedding rows read theirs from. Both are known by brand, so a run of another checkout's evaluator
 *  passes that checkout's own two makers. */
export function opsMl(makeTable = asTable, Emb = Embedding) {
    const rows = Array.from({ length: 150_000 }, (_, i) => [i, "x", i, i, i]);
    const table = makeTable({ columns: ["a", "b", "c", "d", "e"], rows, shape: [rows.length, 5], dtypes: { a: "int64", b: "str", c: "int64", d: "int64", e: "int64" } });
    const embedding = Emb.from(Array.from({ length: 1024 }, (_, i) => (i % 7) - 3));
    return { dereference: async () => ({ table, embedding }) };
}

/** What has no row, and why: a whole kind, a `kind.method`, or a constructor (`new X`) or root function. */
export const NOT_TIMED = {
    "*": "`then` and `toString` are applied by the evaluator or are the receiver kind's own row",
    number: "one number, constant work", date: "one date, constant work", Math: "constant work an argument; `spread call` times the arguments",
    fsnode: "one lookup of what the listing said the entry is; the listing was charged when it was read",
    NumberCtor: "constant work, but `parseInt` and `parseFloat` of a string, which `Number(string)` and `parseInt` time", DateCtor: "the clock, or one short string",
    element: "a page's object: jsdom's cost is not a browser's; the copy of a list is charged (`domArray`)", document: "as element", collection: "as element", tokenlist: "as element", style: "as element",
    "console.info": "the same recorder as console.log", "console.warn": "the same recorder as console.log", "console.error": "the same recorder as console.log", "console.debug": "the same recorder as console.log",
    "new WeakSet": "charged as new Set", "new WeakMap": "charged as new Map", "new Object": "hands its argument back", "new Number": "Number(string)", "new String": "String(array)",
    "new Boolean": "constant work", "new Error": "String(array)", Boolean: "constant work", parseFloat: "parseInt", isNaN: "Number(string)", isFinite: "Number(string)",
    getComputedStyle: "a page's object, as element",
};
