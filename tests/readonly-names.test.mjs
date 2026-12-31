// readonly-names.test.mjs — names that last across execs, as a read-only script meets them: the copy of a value
// (src/readonly-exec/name-copy.ts), what a survey may do with an earlier exec's name, and `delete name`.

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { buildCopy, checkCopy, copyBytes, takeCopy } from "../src/readonly-exec/name-copy.ts";
import { Denied, evalReadonly, NeedsPage, NotInDialect, ResourceStop } from "../src/readonly-exec.ts";
import { ISOLATED_KIT_SOURCE } from "../src/isolated-kit.gen.ts";
import { scriptNames } from "../src/sw/js-names.ts";

const MAX = 256 * 1024;
const copy = (v, max = MAX) => { const c = takeCopy(v, max); assert.ok("copy" in c, `no copy: ${c.why}`); return c.copy; };
const why = (v, max = MAX) => takeCopy(v, max).why;
/** Over the wire, checked, and rebuilt: what a later script holds. */
const trip = (v) => buildCopy(checkCopy(JSON.parse(JSON.stringify(copy(v)))));
const refused = (e) => (e instanceof NotInDialect || e instanceof Denied) && !(e instanceof NeedsPage);

/** Run a survey with earlier names: `home` an approved exec's, `data` a read-only exec's. */
async function survey(js, { home = {}, data = {}, consts = [], ml, realm = "worker", opts = {} } = {}) {
    const s = scriptNames(js), given = new Map();
    for (const [set, isHome] of [[home, true], [data, false]])
        for (const [name, v] of Object.entries(set)) if (s.uses.includes(name)) given.set(name, { copy: copy(v), home: isHome, isConst: consts.includes(name) });
    const names = { declared: s.declared.map((d) => d.name), given, deletes: [...Object.keys(home), ...Object.keys(data)] };
    const out = { names };
    try { out.value = (await evalReadonly(js, null, ml, undefined, { realm, names, ...opts })).value; } catch (e) { out.error = e; }
    out.left = names.left && { put: Object.fromEntries(Object.entries(names.left.put).map(([k, c]) => [k, buildCopy(c)])), not: { ...names.left.not }, deleted: names.left.deleted };
    return out;
}

// --- a value as a copy ---

test("plain data comes back as it was: numbers JSON has no word for, holes, a match's fields, null prototypes, dates, maps, sets, bytes", () => {
    const m = /b(.)/.exec("abc"), bare = Object.assign(Object.create(null), { a: 1 });
    const v = { s: "é\"\\", n: [NaN, Infinity, -Infinity, -0, 1.5], u: undefined, big: 12n, holes: [1, , 3], d: new Date(5), bad: new Date(NaN),
        map: new Map([[{ k: 1 }, [2]], ["x", null]]), set: new Set([1, "1"]), f: new Float64Array([1.5, -0]), buf: new Uint8Array([0, 255]).buffer, m, bare, constructor: 1 };
    assert.deepStrictEqual(trip(v), v);
    assert.equal(1 in trip([1, , 3]), false);
});

test("a shared part stays shared, a cycle stays a cycle, a deep value is copied, and one too deep to be told from a Proxy has no copy", () => {
    const part = [1], v = { a: part, b: part }; v.self = v;
    const w = trip(v);
    assert.equal(w.a, w.b); assert.equal(w.self, w);
    const nest = (levels) => { let v = []; for (let i = 0; i < levels; i++) v = [v]; return v; };
    let n = 0; for (let x = trip(nest(1000)); x.length; x = x[0]) n++;
    assert.equal(n, 1000);
    assert.equal(why(nest(20_000)), "kind", "no copy, and nothing thrown");
});

test("`__proto__` as a key is data: it sets no prototype", () => {
    const w = trip(JSON.parse('{"__proto__":{"polluted":1}}'));
    assert.equal(Object.getPrototypeOf(w), Object.prototype); assert.equal(w.polluted, undefined); assert.ok(Object.hasOwn(w, "__proto__"));
});

test("a value that is not all plain data has no copy, and none of its code runs", () => {
    let ran = 0;
    const run = () => { ran++; return 1; };
    class Row { x = 1; }
    const cases = [() => 1, Symbol("s"), new Row(), { get a() { return run(); } }, { set a(_) { run(); } }, [{ f: run }], Promise.resolve(1), new WeakMap(), /x/, new Error("e"),
        new (class extends Array {})(), new (class extends Map {})(), Object.assign(new Date(0), { x: 1 }), Object.assign(new Uint8Array(1), { x: 1 }), { [Symbol.toPrimitive]: run }, Object.defineProperty({}, "h", { value: 1 }),
        Object.create(Map.prototype), Object.create(Uint8Array.prototype), new String("s"), new Proxy({}, { ownKeys() { throw { get why() { throw 1; } }; } })];
    for (const [i, v] of cases.entries()) assert.equal(why(v), "kind", `case ${i}`);
    assert.equal(why({ toJSON: run, then: run }), "kind");
    assert.equal(ran, 0);
});

test("a Proxy has no copy, wherever it sits; the plain value it stands for has one", () => {
    const at = { a: 1 }, wraps = { "the value": (v) => v, "a field": (v) => ({ v }), "an array": (v) => [v], "a Map's value": (v) => new Map([["k", v]]), "a Set": (v) => new Set([v]) };
    for (const [where, wrap] of Object.entries(wraps)) {
        assert.equal(why(wrap(new Proxy(at, {}))), "kind", `${where}: no traps`);
        assert.equal(why(wrap(new Proxy([1], { get: (t, k) => t[k] }))), "kind", `${where}: a list with a trap`);
        assert.deepEqual(buildCopy(copy(wrap(at))), wrap(at), `${where}: control`);
    }
});

test("the bound ends the walk: a long string, a huge sparse array, bytes, many small parts", () => {
    const sparse = []; sparse[4e9] = 1;
    for (const v of ["x".repeat(MAX + 1), sparse, new Uint8Array(MAX), Array.from({ length: 1e5 }, () => ({}))]) assert.equal(why(v), "large");
    assert.equal(why("abc", 5), "large");
    assert.ok(copyBytes(copy("é")) > copyBytes(copy("e")));
});

test("the isolated world's kit carries the taker and the builder, and they work in a realm with nothing but the language", () => {
    const realm = vm.createContext({ btoa, atob, TextEncoder, TextDecoder });
    const json = vm.runInContext(`${ISOLATED_KIT_SOURCE}; JSON.stringify(__mlIsoKit.takeCopy({ a: [1, new Map([["k", new Date(3)]])], b: new Uint16Array([7]) }, 1e5).copy)`, realm);
    assert.deepStrictEqual(buildCopy(checkCopy(JSON.parse(json))), { a: [1, new Map([["k", new Date(3)]])], b: new Uint16Array([7]) });
    assert.equal(vm.runInContext(`__mlIsoKit.buildCopy(${json}).a[1].get("k").getTime()`, realm), 3);
});

// --- a copy that is the page's word ---

test("what is no copy is refused whole: unknown nodes and constructors, a reference outside the table, an index as a field", () => {
    const ok = { v: 1, r: ["r", 0], n: [{ t: "a", i: [1] }] };
    assert.ok(checkCopy(ok));
    const bad = [null, 1, {}, { ...ok, v: 2 }, { ...ok, r: ["r", 1] }, { ...ok, r: ["r", -1] }, { ...ok, r: ["r", "0"] }, { ...ok, r: { toString: "x" } }, { ...ok, r: ["h"] }, { ...ok, r: ["b", "1n"] }, { ...ok, r: ["n", "7"] },
        ...[{ t: "f" }, { t: "b", k: "Function", i: "" }, { t: "b", k: "constructor", i: "" }, { t: "b", k: "Float64Array", i: "AAAA" }, { t: "b", k: "Uint8Array", i: "*" }, { t: "a", i: [1], x: [["4294967294", 1]] },
            { t: "a", i: [1], x: [["length", 1e9]] }, { t: "o", e: [[1, 1]] }, { t: "o", e: "ab" }, { t: "m", e: [1] }, { t: "d", i: "0" }, null].map((n) => ({ ...ok, n: [n] }))];
    for (const [i, c] of bad.entries()) assert.equal(checkCopy(c), null, `case ${i}`);
    assert.deepEqual(checkCopy({ ...ok, extra: 1, n: [{ t: "a", i: [1], evil: 1 }] }), ok);
});

test("each string and key is passed through the text rule, and nothing else is", () => {
    const c = checkCopy(copy({ "k-secret": ["a secret", new Map([["secret", 1]])], n: 1 }), (s) => s.replaceAll("secret", "fake"));
    assert.deepStrictEqual(buildCopy(c), { "k-fake": ["a fake", new Map([["fake", 1]])], n: 1 });
});

// --- what a survey leaves ---

test("a survey leaves its top-level data by copy; a block's own name, a function and an unreached name are not kept", async () => {
    const r = await survey("const a = [1, 2]; let b = a.map((x) => x * 2); const f = (x) => x; if (a.length) { const inner = 1; } b");
    assert.deepEqual(r.left, { put: { a: [1, 2], b: [2, 4] }, not: { f: "kind" }, deleted: [] });
    const cut = await survey("const a = 1; null.at(0); const c = 2");
    assert.ok(cut.error instanceof TypeError);
    assert.deepEqual(cut.left.put, { a: 1 });
});

test("a survey that is refused leaves nothing, and one that ran out of steps leaves what it had set", async () => {
    const no = await survey("const a = 1; rows.push(2); a.constructor", { data: { rows: [1] } });
    assert.ok(refused(no.error)); assert.equal(no.left, undefined);
    const page = await survey("const a = 1; document.title");
    assert.ok(page.error instanceof NeedsPage); assert.equal(page.left, undefined);
    const spent = await survey("const a = 1; let i = 0; while (i < 1000000000) { i++; }", { opts: { stepBudget: 500 } });
    assert.ok(spent.error instanceof ResourceStop); assert.equal(spent.left.put.a, 1);
});

test("a read-only exec's name may be changed in place, by an alias too; an unchanged one is not written again", async () => {
    const r = await survey("const alias = rows; alias.push(3); seen.add('x'); n += 1; keep.length", { data: { rows: [1, 2], seen: new Set(), n: 1, keep: [9] } });
    assert.equal(r.value, 1);
    assert.deepEqual(r.left.put, { alias: [1, 2, 3], rows: [1, 2, 3], seen: new Set(["x"]), n: 2 });
    assert.ok(refused((await survey("n = 2", { data: { n: 1 }, consts: ["n"] })).error));
});

// --- ADVERSARIAL: an approved exec's name ---

test("ADVERSARIAL: no write reaches an approved exec's name, through a part, an alias, a derived list, a Map or a Set", async () => {
    const home = { rows: [{ a: [1] }], o: { p: { q: 1 } }, m: new Map([["k", [1]]]), s: new Set([1]), n: 1 };
    for (const js of ["rows.push(1)", "rows[0] = 1", "rows[0].a[0] = 2", "rows.sort()", "rows.length = 0", "const x = rows; x.pop()", "rows.filter((r) => true)[0].a.push(1)", "rows.map((r) => r)[0].a = 1",
        "const [first] = rows; first.a = 1", "const { p } = o; p.q = 2", "o.p.q++", "Object.assign(o, { z: 1 })", "Object.assign(o.p, { z: 1 })", "m.set('k', 1)", "m.get('k').push(1)", "m.clear()", "s.add(2)", "s.delete(1)",
        "for (const r of rows) r.a = 1", "rows.forEach((r) => { r.a.push(1); })", "n = 2", "n++", "n += 1", "rows = []", "((r) => { r[0].a = 1; })(rows)", "try { rows.push(1) } catch (e) {} 1"]) {
        const r = await survey(js, { home });
        assert.ok(refused(r.error), js); assert.equal(r.left, undefined, js);
    }
    // The control: the same names read, and a list of the survey's own changed.
    const ok = await survey("const mine = rows.slice(); mine.push(1); [mine.length, o.p.q, m.get('k')[0], s.has(1), n]", { home });
    assert.deepEqual(ok.value, [2, 1, 1, true, 1]);
    assert.deepEqual(Object.keys(ok.left.put), ["mine"]);
});

test("ADVERSARIAL: a kept value reaches no realm object: a denied key in it is refused, a method of it is inert", async () => {
    const home = { o: JSON.parse('{"__proto__":{"x":1},"constructor":{"y":1}}'), rows: [1] };
    for (const js of ["o.__proto__", "o.constructor", "o['const' + 'ructor']", "rows.constructor", "rows.map.constructor", "const f = rows.push; f(1)", "rows['__pro' + 'to__']"]) assert.ok(refused((await survey(js, { home })).error), js);
    // A name never stands in front of the environment's.
    assert.equal((await survey("Math.max(1, 2)", { data: { Math: { max: 7 } } })).value, 2);
});

// --- `delete name` ---

test("delete drops an earlier exec's name, an approved one's too, and the name is gone for the rest of the script", async () => {
    const r = await survey("delete rows; delete el; 1", { data: { rows: [1] }, home: { el: 1 } });
    assert.equal(r.value, 1); assert.deepEqual(r.left, { put: {}, not: {}, deleted: ["rows", "el"] });
    assert.ok(refused((await survey("rows.push(1); delete rows; rows", { data: { rows: [1] } })).error));
    assert.deepEqual((await survey("rows.push(1); delete rows; 1", { data: { rows: [1] } })).left, { put: {}, not: {}, deleted: ["rows"] });
});

test("ADVERSARIAL: delete reaches nothing but a kept name: no member, no global, no binding of the script's, and it cannot be hidden", async () => {
    const data = { rows: [{ a: 1 }], o: { k: 1 } };
    for (const js of ["delete o.k", "delete rows[0]", "delete rows[0].a", "delete o['k']", "delete o?.k", "delete Math", "delete document", "delete ml", "delete console", "delete undefined", "delete gone", "delete (() => 1)()", "delete 1",
        "delete Object.prototype.toString", "delete delete o", "delete -o", "const x = 1; delete x", "((rows) => { delete rows; })(1)", "[1].map((o) => delete o)", "try { delete gone } catch (e) {} 1", "const { a = delete o.k } = {}"]) {
        const r = await survey(js, { data });
        assert.ok(refused(r.error), js); assert.equal(r.left, undefined, js);
    }
    // Without a part in the run's names there is nothing to delete.
    await assert.rejects(evalReadonly("delete rows", null, undefined, undefined, { realm: "worker" }), refused);
});

test("ADVERSARIAL: deleting while the value is iterated, and in a loop, still ends", async () => {
    const r = await survey("let n = 0; for (const x of rows) { delete rows; n++; } n", { data: { rows: [1, 2, 3] } });
    assert.equal(r.value, 3);
    assert.ok(refused((await survey("for (const x of rows) rows.push(x)", { data: { rows: [1] } })).error));
    assert.ok((await survey("while (delete rows) {}", { data: { rows: [1] }, opts: { stepBudget: 1000 } })).error instanceof ResourceStop);
});

test("ADVERSARIAL: a small copy with shared parts meets the same expansion bound as a value the script built", async () => {
    let d = [1]; for (let i = 0; i < 40; i++) d = [d, d];
    for (const js of ["JSON.stringify(d).length", "String(d).length", "d"]) {
        const e = (await survey(js, { home: { d } })).error;
        assert.ok(e instanceof ResourceStop || refused(e), js);
    }
});
