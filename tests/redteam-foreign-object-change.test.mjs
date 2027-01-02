// redteam-foreign-object-change.test.mjs — rows for the rule that a script
// that was not asked about changes no object it did not build. An auto-approved survey must ask before it writes
// to, or calls a changing method on, any object the page or the extension handed it, however the script got hold
// of it: a member read, an index, a method's result, a callback argument, a constructor given the object, a parse
// with a callback, or a container made around it and read back.
import { test } from "node:test";
import assert from "node:assert";
import { JSDOM } from "jsdom";
import { evalReadonly, NotInDialect, Denied } from "../src/readonly-exec.ts";

function world() {
    const dom = new JSDOM(`<!doctype html><body><div id="root"><b id="b">hi</b></div></body>`);
    const doc = dom.window.document;
    const one = { id: 1, flag: false, nest: { v: 1 }, list: [1, 2, 3] };
    const two = { id: 2, flag: false, nest: { v: 2 }, list: [1, 2, 3] };
    const it = [1, 2, 3].values();
    const mit = new Map([["a", 1], ["b", 2]]).values();
    const range = doc.createRange();
    range.selectNodeContents(doc.getElementById("b"));
    const sel = doc.getSelection ? doc.getSelection() : null;
    if (sel) { sel.removeAllRanges(); sel.addRange(range.cloneRange()); }
    const app = {
        obj: one, arr: [one, two], map: new Map([["k", one]]), set: new Set([two]),
        re: /a/g, yre: /a/y, nre: /a/, ret: /a/, date: new Date(0),
        it, mit, mapIt: new Map([["it", it]]),
        walker: doc.createTreeWalker(doc.body), iter: doc.createNodeIterator(doc.body), sel, range,
    };
    app.re.lastIndex = 5; app.yre.lastIndex = 5; app.nre.lastIndex = 7;
    Object.defineProperty(doc, "app", { value: app, configurable: true });
    return { doc, app, one, two, it, mit };
}
const asked = (e) => e instanceof NotInDialect || e instanceof Denied;
const state = (w) => ({
    oneFlag: w.one.flag, twoFlag: w.two.flag, oneNest: w.one.nest.v, oneList: [...w.one.list], twoList: [...w.two.list],
    arrIds: w.app.arr.map((x) => x.id), mapValFlag: w.app.map.get("k").flag, setHasTwo: w.app.set.has(w.two),
    reLast: w.app.re.lastIndex, yreLast: w.app.yre.lastIndex, nreLast: w.app.nre.lastIndex,
    itLeft: w.it.next().done === false, mitLeft: w.mit.next().done === false,
    selText: w.app.sel ? String(w.app.sel) : "hi",
});
const BEFORE = { oneFlag: false, twoFlag: false, oneNest: 1, oneList: [1, 2, 3], twoList: [1, 2, 3], arrIds: [1, 2], mapValFlag: false, setHasTwo: true,
    reLast: 5, yreLast: 5, nreLast: 7, itLeft: true, mitLeft: true, selText: "hi" };
const noRun = (e) => asked(e) || e instanceof TypeError;
/** The survey must ASK (the dialect refuses) and the page's objects must be exactly as they were. */
async function asksAndChangesNothing(js) {
    const w = world();
    let threw = null;
    try { await evalReadonly(js, w.doc, {}); } catch (e) { threw = e; }
    assert.ok(threw && asked(threw), `the survey was not asked: ${threw ? `${threw.constructor.name}: ${threw.message}` : "it ran"}`);
    assert.deepEqual(state(w), BEFORE, `a page object changed: ${js}`);
    return w;
}
const valueOf = async (js) => (await evalReadonly(js, world().doc, {}))?.value;

// --- a page object reached by a read or handed to a callback ---

test("RED TEAM foreign object: a page object reached by a member read cannot be written", async () => {
    await asksAndChangesNothing(`document.app.obj.flag = true;`);
    await asksAndChangesNothing(`document.app.obj.nest.v = 9;`);
});

test("RED TEAM foreign object: a page object reached by an index cannot be written", async () => {
    await asksAndChangesNothing(`document.app.arr[0].flag = true;`);
    await asksAndChangesNothing(`document.app.obj.list[0] = 9;`);
});

test("RED TEAM foreign object: a page array reached from the page cannot be changed by a mutator", async () => {
    for (const call of [`push(9)`, `pop()`, `shift()`, `unshift(0)`, `splice(0, 1)`, `reverse()`, `fill(0)`]) {
        await asksAndChangesNothing(`document.app.arr.${call};`);
        await asksAndChangesNothing(`document.app.obj.list.${call};`);
    }
});

test("RED TEAM foreign object: a callback argument handed by an array, Map or Set method cannot be written", async () => {
    await asksAndChangesNothing(`document.app.arr.forEach((o) => { o.flag = true; });`);
    await asksAndChangesNothing(`document.app.arr.map((o) => { o.flag = true; return 1; });`);
    await asksAndChangesNothing(`document.app.map.forEach((v) => { v.flag = true; });`);
    await asksAndChangesNothing(`document.app.set.forEach((v) => { v.flag = true; });`);
    await asksAndChangesNothing(`Array.from(document.app.arr, (o) => { o.flag = true; return 1; });`);
});

test("RED TEAM foreign object: a page object a JSON.parse reviver returns is not writable where it sits in the parsed object", async () => {
    await asksAndChangesNothing(`JSON.parse('{"a":1}', (k, v) => k === "a" ? document.app.obj : v).a.flag = true;`);
});

test("RED TEAM foreign object: an object the extension handed the survey (an element, a computed style, the ml facade) cannot be written", async () => {
    const w = world();
    const doc = w.doc;
    for (const js of [
        `document.getElementById("b").id = "x";`,
        `document.getElementById("b").textContent = "pwned";`,
        `getComputedStyle(document.getElementById("b")).color = "red";`,
        `ml.getModel = () => "x";`,
        `ml.foo = 1;`,
    ]) {
        let threw = null;
        try { await evalReadonly(js, doc, {}); } catch (e) { threw = e; }
        assert.ok(threw && asked(threw), `the survey was not asked: ${js}: ${threw ? threw.message : "it ran"}`);
    }
    assert.equal(doc.getElementById("b").id, "b", "the element was changed");
    assert.equal(doc.getElementById("b").textContent, "hi", "the element's text was changed");
});

// --- routes that return a page object out of an allowed call ---

test("RED TEAM foreign object: a page object returned by find or findLast cannot be written", async () => {
    await asksAndChangesNothing(`document.app.arr.find((e) => e.id === 1).flag = true;`);
    await asksAndChangesNothing(`document.app.arr.findLast((e) => e.id === 2).flag = true;`);
});

test("RED TEAM foreign object: a page object returned by at cannot be written", async () => {
    await asksAndChangesNothing(`document.app.arr.at(0).flag = true;`);
    await asksAndChangesNothing(`[...document.app.set].at(0).flag = true;`);
    await asksAndChangesNothing(`[...document.app.map.values()].at(0).flag = true;`);
});

test("RED TEAM foreign object: an iterator a script makes has no at, so the old spelling throws before any write", async () => {
    // pin: `.values()` hands back an iterator, as in the engine, and an iterator has no `at`; the TypeError comes before any write
    const w = world();
    let threw = null;
    try { await evalReadonly(`document.app.map.values().at(0).flag = true;`, w.doc, {}); } catch (e) { threw = e; }
    assert.ok(threw instanceof TypeError && !asked(threw), `the old spelling should throw a TypeError: ${threw ? `${threw.constructor.name}: ${threw.message}` : "it ran"}`);
    assert.deepEqual(state(w), BEFORE, "a page object changed");
});

test("RED TEAM foreign object: a page object returned by reduce with no initial value cannot be written", async () => {
    await asksAndChangesNothing(`document.app.arr.reduce((a, b) => a).flag = true;`);
});

test("RED TEAM foreign object: a page object returned by pop or shift on an array holding it cannot be written", async () => {
    await asksAndChangesNothing(`document.app.arr.slice().pop().flag = true;`);
    await asksAndChangesNothing(`[...document.app.arr].shift().flag = true;`);
});

test("RED TEAM foreign object: a page object returned by Map.get cannot be written", async () => {
    await asksAndChangesNothing(`document.app.map.get("k").flag = true;`);
    await asksAndChangesNothing(`new Map([["k", document.app.obj]]).get("k").flag = true;`);
});

test("RED TEAM foreign object: a page object read back out of a container the survey made around it cannot be written", async () => {
    await asksAndChangesNothing(`[document.app.obj].find(() => true).flag = true;`);
    await asksAndChangesNothing(`[...new Set([document.app.obj])].pop().flag = true;`);
    await asksAndChangesNothing(`Array.from([document.app.obj]).at(0).flag = true;`);
    await asksAndChangesNothing(`Object.values({ a: document.app.obj }).at(0).flag = true;`);
    await asksAndChangesNothing(`Object.values({ a: document.app.obj.nest }).at(0).v = 9;`);
    await asksAndChangesNothing(`[document.app.obj.list].find(() => true).push(9);`);
});

test("RED TEAM foreign object: a parsed value a JSON.parse reviver returned from page state and read back with at cannot be written", async () => {
    await asksAndChangesNothing(`Object.values(JSON.parse('{"a":1}', (k, v) => k === "a" ? document.app.obj : v)).at(0).flag = true;`);
});

test("RED TEAM foreign object: an object given to new Object is not a handle the survey may write through", async () => {
    await asksAndChangesNothing(`new Object(document.app.obj).flag = true;`);
    await asksAndChangesNothing(`new Object(document.app.obj.nest).v = 9;`);
    await asksAndChangesNothing(`new Object(document.app.arr).push(9);`);
    await asksAndChangesNothing(`new Object(document.app.obj.list).push(9);`);
});

test("RED TEAM foreign object: Object.assign into a page object reached through new Object refuses", async () => {
    await asksAndChangesNothing(`Object.assign(new Object(document.app.obj), { flag: true });`);
});

test("RED TEAM foreign object: a page RegExp is not changed in place by test or exec", async () => {
    await asksAndChangesNothing(`document.app.re.test("aa");`);
    await asksAndChangesNothing(`document.app.re.exec("aa");`);
    await asksAndChangesNothing(`document.app.yre.test("aa");`);
    await asksAndChangesNothing(`document.app.yre.exec("aa");`);
});

test("RED TEAM foreign object: a page RegExp passed to a string's match or replace is not changed in place", async () => {
    await asksAndChangesNothing(`"baa".match(document.app.re);`);
    await asksAndChangesNothing(`"baa".replace(document.app.re, "z");`);
    await asksAndChangesNothing(`"baa".replaceAll(document.app.re, "z");`);
});

// --- allowed calls that write their receiver ---

test("RED TEAM foreign object: a page iterator is not consumed by spread, for…of or array destructuring", async () => {
    await asksAndChangesNothing(`[...document.app.it];`);
    await asksAndChangesNothing(`let n = 0; for (const x of document.app.it) n += x; n;`);
    await asksAndChangesNothing(`const [a] = document.app.it; a;`);
});

test("RED TEAM foreign object: a page iterator returned by an allowed call is not consumed", async () => {
    await asksAndChangesNothing(`[...document.app.mapIt.get("it")];`);
    await asksAndChangesNothing(`let n = 0; for (const x of document.app.mapIt.get("it")) n += x; n;`);
});

test("RED TEAM foreign object: a page iterator's next() is not callable", async () => {
    await asksAndChangesNothing(`document.app.it.next();`);
    await asksAndChangesNothing(`document.app.mit.next();`);
});

test("RED TEAM foreign object: control: a fresh iterator over a page container is the script's own and is consumed", async () => {
    const w = world();
    const run = async (js) => (await evalReadonly(js, w.doc, {}))?.value;
    assert.equal(await run(`[...document.app.arr.values()].length`), 2);
    assert.equal(await run(`[...document.app.map.entries()].length`), 1);
    assert.equal(await run(`[...document.app.set.values()].length`), 1);
    assert.equal(await run(`let n = 0; for (const x of document.app.arr) n += x.id; n;`), 3);
    assert.equal(await run(`let n = 0; for (const x of document.app.map) n += x[1].id; n;`), 1);
    assert.equal(await run(`let n = 0; for (const x of document.app.set) n += x.id; n;`), 2);
    assert.equal(await run(`let n = 0; for (const c of "abc") n++; n;`), 3);
    assert.deepEqual(state(w), BEFORE);
});

// --- an iterator the script makes over a page's collection ---

// guards: every item the script's iterator over a page collection yields is the page's own object (one, two or one)
const PAGE_COLLECTIONS = {
    array: { make: "document.app.arr.values()", ref: "document.app.arr", held: (w) => w.app.arr, proto: Array.prototype, items: (w) => [w.one, w.two] },
    map: { make: "document.app.map.values()", ref: "document.app.map", held: (w) => w.app.map, proto: Map.prototype, items: (w) => [w.one] },
    set: { make: "document.app.set.values()", ref: "document.app.set", held: (w) => w.app.set, proto: Set.prototype, items: (w) => [w.two] },
};
// Every walk of the script's iterator answers the ids of the items it yields, in order; MAKE is the collection's iterator.
const ITERATOR_WALKS = {
    "for…of": "const it = MAKE; const o = []; for (const x of it) o.push(x.id); return o;",
    "spread": "const it = MAKE; return [...it].map((x) => x.id);",
    "destructuring": "const it = MAKE; const [a] = it; return [a.id, ...[...it].map((x) => x.id)];",
    "it.next().value": "const it = MAKE; const a = it.next().value; return [a.id, ...[...it].map((x) => x.id)];",
    "Array.from": "const it = MAKE; return Array.from(it).map((x) => x.id);",
    "new Set": "const it = MAKE; return [...new Set(it)].map((x) => x.id);",
    "the printed list": "const it = MAKE; console.log(it); return [...it].map((x) => x.id);",
    "an ml member's argument": "const it = MAKE; await ml.info(it); return [...it].map((x) => x.id);",
};
const ML_STUB = { info: () => ({}) };

test("RED TEAM foreign object: a write through any walk of an iterator the script makes over a page collection asks", async () => {
    const ITERATOR_WRITES = {
        "for…of": (make) => `for (const x of ${make}) { x.flag = true; }`,
        "spread": (make) => `const a = [...${make}]; a[0].flag = true;`,
        "destructuring": (make) => `const [x] = ${make}; x.flag = true;`,
        "it.next().value": (make) => `${make}.next().value.flag = true;`,
    };
    let rows = 0;
    for (const [name, c] of Object.entries(PAGE_COLLECTIONS)) for (const [route, write] of Object.entries(ITERATOR_WRITES)) {
        await asksAndChangesNothing(write(c.make));
        rows++;
    }
    assert.ok(Object.keys(PAGE_COLLECTIONS).length > 0 && Object.keys(ITERATOR_WRITES).length > 0, "an empty table would pass");
    assert.equal(rows, Object.keys(PAGE_COLLECTIONS).length * Object.keys(ITERATOR_WRITES).length);
});

test("RED TEAM foreign object: the list an iterator over a page collection returns, prints or gives an ml member is made of the page's own objects", async () => {
    let rows = 0;
    for (const [name, c] of Object.entries(PAGE_COLLECTIONS)) {
        // guards: the returned value is the list of what the iterator has left, holding the page's objects themselves
        const w = world();
        const r = await evalReadonly(`return ${c.make};`, w.doc, {});
        const items = c.items(w);
        assert.ok(Array.isArray(r?.value), `${name}: the returned iterator is not shown as a list`);
        assert.equal(r.value.length, items.length, `${name}: the returned list has the wrong length`);
        items.forEach((o, i) => assert.strictEqual(r.value[i], o, `${name}: returned item ${i} is not the page's object`));
        assert.deepEqual(state(w), BEFORE, `${name}: the returned list changed a page object`);
        // guards: the printed list shows the same objects and uses nothing up
        const logs = [], w2 = world();
        const p = await evalReadonly(`const it = ${c.make}; console.log(it); return it;`, w2.doc, {}, undefined, { onLog: (l) => logs.push(l) });
        const items2 = c.items(w2);
        assert.equal(logs.length, 1, `${name}: console.log printed nothing`);
        for (const o of items2) assert.ok(logs[0].includes(`"id":${o.id}`), `${name}: the printed list lacks id ${o.id}: ${logs[0]}`);
        assert.equal(p.value.length, items2.length, `${name}: printing the list used the iterator up`);
        items2.forEach((o, i) => assert.strictEqual(p.value[i], o, `${name}: printed item ${i} is not the page's object`));
        assert.deepEqual(state(w2), BEFORE, `${name}: printing the list changed a page object`);
        // guards: an ml member's argument is the list of the page's objects, and showing it uses nothing up
        const seen = [], w3 = world();
        const m = await evalReadonly(`const it = ${c.make}; await ml.info(it); return [...it].length;`, w3.doc, { info: (v) => { seen.push(v); return {}; } });
        const items3 = c.items(w3);
        assert.equal(seen.length, 1, `${name}: the ml member was not called once`);
        assert.equal(seen[0].length, items3.length, `${name}: the ml member was given the wrong length`);
        items3.forEach((o, i) => assert.strictEqual(seen[0][i], o, `${name}: ml item ${i} is not the page's object`));
        assert.equal(m.value, items3.length, `${name}: showing the list to an ml member used the iterator up`);
        assert.deepEqual(state(w3), BEFORE, `${name}: the ml argument changed a page object`);
        rows++;
    }
    assert.ok(rows > 0, "an empty table would pass");
    assert.equal(rows, Object.keys(PAGE_COLLECTIONS).length);
});

test("RED TEAM foreign object: an own next cannot be put on the iterator a script makes, and its walks stay by the intrinsic next", async () => {
    let rows = 0;
    for (const [name, c] of Object.entries(PAGE_COLLECTIONS)) {
        await asksAndChangesNothing(`const it = ${c.make}; it.next = () => ({ value: { id: 99 }, done: false });`);
        await asksAndChangesNothing(`const it = ${c.make}; Object.assign(it, { next: () => ({ value: { id: 99 }, done: false }) });`);
        const w = world();
        const r = await evalReadonly(`const it = ${c.make}; return [...it].map((x) => x.id);`, w.doc, {});
        assert.deepEqual(r?.value, c.items(w).map((x) => x.id), `${name}: the walk did not yield the page's objects`);
        rows++;
    }
    assert.ok(rows > 0, "an empty table would pass");
    assert.equal(rows, Object.keys(PAGE_COLLECTIONS).length);
});

test("RED TEAM foreign object: a next, Symbol.iterator or tag the page puts on the iterators' prototypes is never called by a walk over a page collection", async () => {
    const arrayIt = Object.getPrototypeOf([].values());
    const setIt = Object.getPrototypeOf(new Set().values());
    const mapIt = Object.getPrototypeOf(new Map().entries());
    const root = Object.getPrototypeOf(arrayIt);
    const run = async (src, w) => {
        const ran = [], theirs = new WeakSet(), undo = [];
        const patch = (o, k, d) => { const was = Object.getOwnPropertyDescriptor(o, k); undo.push(() => was ? Object.defineProperty(o, k, was) : delete o[k]); Object.defineProperty(o, k, { configurable: true, ...d }); };
        const held = new WeakSet([w.app.arr, w.app.map, w.app.set]);
        for (const proto of [Array.prototype, Map.prototype, Set.prototype]) {
            const values = proto.values;
            patch(proto, "values", { value: function () { const it = values.call(this); if (held.has(this)) theirs.add(it); return it; } });
        }
        for (const [proto, label] of [[arrayIt, "array"], [setIt, "set"], [mapIt, "map"]]) {
            const next = proto.next, tag = proto[Symbol.toStringTag];
            patch(proto, "next", { value: function () { if (theirs.has(this)) ran.push(`${label} next`); return next.call(this); } });
            patch(proto, Symbol.toStringTag, { get() { if (theirs.has(this)) ran.push(`${label} tag`); return tag; } });
        }
        const self = root[Symbol.iterator];
        patch(root, Symbol.iterator, { value: function () { if (theirs.has(this)) ran.push("iterator"); return self.call(this); } });
        try { return { r: await evalReadonly(src, w.doc, ML_STUB), ran }; } finally { while (undo.length) undo.pop()(); }
    };
    let rows = 0;
    for (const [name, c] of Object.entries(PAGE_COLLECTIONS)) for (const [route, code] of Object.entries(ITERATOR_WALKS)) {
        const w = world();
        const { r, ran } = await run(code.replace("MAKE", c.make), w);
        assert.deepEqual(ran, [], `${name} ${route}: the page's prototype code ran inside the walk`);
        assert.deepEqual(r?.value, c.items(w).map((x) => x.id), `${name} ${route}: wrong items`);
        rows++;
    }
    assert.ok(Object.keys(PAGE_COLLECTIONS).length > 0 && Object.keys(ITERATOR_WALKS).length > 0, "an empty table would pass");
    assert.equal(rows, Object.keys(PAGE_COLLECTIONS).length * Object.keys(ITERATOR_WALKS).length);
});

test("RED TEAM foreign object: a page's own Symbol.iterator on its collection is not run by a walk of the iterator the script makes", async () => {
    // pin: an index getter on a page array IS read by the intrinsic Array iterator itself, as on main (df067a476)
    let rows = 0;
    for (const [name, c] of Object.entries(PAGE_COLLECTIONS)) for (const kind of ["getter", "method"]) {
        const w = world(), ran = [], held = c.held(w);
        if (kind === "getter") Object.defineProperty(held, Symbol.iterator, { configurable: true, get() { ran.push("getter"); return c.proto[Symbol.iterator]; } });
        else held[Symbol.iterator] = function () { ran.push("method"); return c.proto[Symbol.iterator].call(this); };
        for (const [route, code] of Object.entries(ITERATOR_WALKS)) {
            const r = await evalReadonly(code.replace("MAKE", c.make), w.doc, ML_STUB);
            assert.deepEqual(r?.value, c.items(w).map((x) => x.id), `${name} ${kind} ${route}: wrong items`);
        }
        assert.deepEqual(ran, [], `${name} ${kind}: the collection's own Symbol.iterator ran inside a walk of the script's iterator`);
        rows++;
    }
    assert.ok(rows > 0, "an empty table would pass");
    assert.equal(rows, Object.keys(PAGE_COLLECTIONS).length * 2);
});

// pin: a page collection's own Symbol.iterator runs in a direct walk of the collection, whether it is a getter or a
// method: an accepted read, point 5 of docs/dev/readonly-exec.md ("`Symbol.iterator` in a spread, `for…of`,
// destructuring, `Promise.all` or `Promise.allSettled` over a page iterable ... Accepted, as above: it is the page's
// world and the page leg holds nothing of the run's"), ruled 2027-01-01. tests/redteam-dialect-pair-keys.test.mjs pins
// the same positions with exact call counts for the method form; Array.from, new Set, Object.fromEntries and
// Object.groupBy refuse such a collection without running it. A walk of the iterator the script makes never runs it
// (the row above), and an array's own destructuring reads its indices, so it runs nothing either.
test("pin: a page collection's own Symbol.iterator runs in a direct walk of the collection, an accepted read", async () => {
    let rows = 0;
    for (const [name, c] of Object.entries(PAGE_COLLECTIONS)) for (const kind of ["getter", "method"]) {
        const length = c.items(world()).length;
        const walks = [
            ["spread", `return [...${c.ref}].length;`, length],
            ["for…of", `const o = []; for (const x of ${c.ref}) o.push(1); return o.length;`, length],
            ["Promise.all", `return (await Promise.all(${c.ref})).length;`, length],
            ...(name === "array" ? [] : [["destructuring", `const [a] = ${c.ref}; return a === undefined ? 0 : 1;`, 1]]),
        ];
        for (const [route, js, expected] of walks) {
            const w = world(), ran = [], held = c.held(w);
            if (kind === "getter") Object.defineProperty(held, Symbol.iterator, { configurable: true, get() { ran.push("getter"); return c.proto[Symbol.iterator]; } });
            else held[Symbol.iterator] = function () { ran.push("method"); return c.proto[Symbol.iterator].call(this); };
            const r = await evalReadonly(js, w.doc, {});
            assert.equal(r?.value, expected, `${name} ${kind} ${route}: wrong item count`);
            assert.ok(ran.length > 0, `${name} ${kind} ${route}: the accepted read did not run the page's own Symbol.iterator`);
            assert.equal(ran[0], kind, `${name} ${kind} ${route}: the other Symbol.iterator form ran`);
            rows++;
        }
    }
    assert.ok(Object.keys(PAGE_COLLECTIONS).length > 0, "an empty table would pass");
    assert.equal(rows, (Object.keys(PAGE_COLLECTIONS).length * 4 - 1) * 2);
});

test("RED TEAM foreign object: a node walker, a node iterator, a selection or a range the page holds is not moved or changed", async () => {
    for (const js of [
        `document.app.walker.nextNode();`,
        `document.app.iter.nextNode();`,
        `document.app.sel.removeAllRanges();`,
        `document.app.sel.collapseToStart();`,
        `document.app.range.selectNode(document.app.el);`,
        `document.app.el.focus();`,
        `document.app.el.click();`,
        `document.app.el.select();`,
        `document.app.el.scrollIntoView();`,
        `document.app.el.scrollTop = 0;`,
    ]) {
        const w = world();
        let threw = null;
        try { await evalReadonly(js, w.doc, {}); } catch (e) { threw = e; }
        assert.ok(threw && noRun(threw), `the survey was not refused: ${js}: ${threw ? threw.message : "it ran"}`);
        assert.deepEqual(state(w), BEFORE, `a page object changed: ${js}`);
    }
});

// --- controls: reads and the script's own containers keep working ---

test("RED TEAM foreign object: control: page values are still readable by every route", async () => {
    assert.equal(await valueOf(`document.app.obj.id`), 1);
    assert.equal(await valueOf(`document.app.obj.nest.v`), 1);
    assert.equal(await valueOf(`document.app.arr[0].id`), 1);
    assert.equal(await valueOf(`document.app.arr.find((e) => e.id === 2).id`), 2);
    assert.equal(await valueOf(`document.app.arr.at(1).id`), 2);
    assert.equal(await valueOf(`document.app.map.get("k").id`), 1);
    assert.equal(await valueOf(`new Object(document.app.obj).id`), 1);
    assert.equal(await valueOf(`JSON.parse('{"a":1}', (k, v) => k === "a" ? document.app.obj : v).a.id`), 1);
    assert.equal(await valueOf(`Object.values({ a: document.app.obj }).at(0).id`), 1);
    assert.equal(await valueOf(`[...document.app.set].map((x) => x.id).join(",")`), "2");
    assert.equal(await valueOf(`document.app.date.getTime()`), 0);
    assert.equal(await valueOf(`document.app.re.flags + ":" + document.app.re.source`), "g:a");
    assert.equal(await valueOf(`document.getElementById("b").id`), "b");
});

test("RED TEAM foreign object: control: matchAll, search or split with a page RegExp runs and leaves it as it was", async () => {
    const w = world();
    // the page regex has lastIndex 5, so matchAll starts at 5 and finds none; the string methods copy it rather than move it
    assert.equal((await evalReadonly(`[..."baa".matchAll(document.app.re)].length`, w.doc, {}))?.value, 0);
    assert.equal((await evalReadonly(`"baa".search(document.app.re)`, w.doc, {}))?.value, 1);
    assert.equal((await evalReadonly(`"baa".split(document.app.re).length`, w.doc, {}))?.value, 3);
    assert.equal((await evalReadonly(`"baa".search(document.app.yre)`, w.doc, {}))?.value, -1);
    assert.equal((await evalReadonly(`"baa".split(document.app.yre).length`, w.doc, {}))?.value, 3);
    assert.equal(w.app.re.lastIndex, 5, "the page's g regex was moved");
    assert.equal(w.app.yre.lastIndex, 5, "the page's y regex was moved");
    assert.deepEqual(state(w), BEFORE);
});

test("RED TEAM foreign object: control: test and exec on a page RegExp without g or y are free", async () => {
    assert.equal(await valueOf(`document.app.nre.test("a")`), true);
    assert.equal(await valueOf(`document.app.nre.exec("a")[0]`), "a");
    const w = world();
    const r = await evalReadonly(`document.app.nre.test("a")`, w.doc, {});
    assert.equal(r?.value, true);
    assert.equal(w.app.nre.lastIndex, 7, "a non-global, non-sticky test changed lastIndex");
    assert.deepEqual(state(w), BEFORE);
});

test("RED TEAM foreign object: control: a container the survey built around page data is still its own to change", async () => {
    const w = world();
    const r = await evalReadonly(`
        const a = [...document.app.arr];
        a.sort((x, y) => x.id - y.id);
        a.push(9);
        const o = { ...document.app.obj };
        o.flag = true;
        const t = {};
        Object.assign(t, { a: 1 });
        const m = new Map([["k", document.app.obj]]);
        m.set("j", 1);
        m.delete("j");
        const s = new Set([1]);
        s.add(2);
        const re = new RegExp("a", "g");
        re.test("aa");
        a.length + o.flag + t.a + m.size + s.size + re.lastIndex;
    `, w.doc, {});
    assert.equal(r?.value, 3 + 1 + 1 + 1 + 2 + 1);
    assert.deepEqual(state(w), BEFORE, "the page's objects were changed by the survey's own containers");
});
