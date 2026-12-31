// redteam-dialect-charge-writes.test.mjs — a value a host call writes as JSON (`JSON.stringify`, `console.*`) or
// returns for the caller to serialise is entered by its own names for every kind of object, and the walk ends at a
// cycle where the consumer ends: `JSON.stringify` throws at the first one, a printed array is joined whole, and a
// cycle below a `toJSON`, a Set or a Map ends nothing. A replacer that leaves the cycle out lets the walk go on to
// the member after it. An array or a plain object carrying its own callable `toJSON` is refused, written or returned;
// on a Set, a Map, a typed array or an instance only the page or the host can have written one, so it is answered and
// its written text is charged (the pin row). A function carrying a `toJSON` is answered too, and the text it writes
// is charged once written. An indentation argument of `JSON.stringify` and an object's own key names are charged for
// the text they write before the call, a Number, Boolean or BigInt object is a leaf the walk goes on past even with a cycle, and a call that throws,
// is refused, or ends at a stop leaves nothing it foresaw counted as paid for the next call: a call inside another's
// replacer is charged its own text too. A `toJSON` on a prototype or an own enumerable getter is
// the page's code answering inside the serialising call (the pin rows: docs/dev/readonly-exec.md item 5, "Reads that
// run page code"). A typed array is charged its text as well as the walk, a returned one is judged by its own names
// too, and `console.log` of a page element a framework built is not stopped. Steps are counted here, never timed. Rows
// independent of tests/readonly-charges.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";

const { evalReadonly, NotInDialect, Denied } = await import("../src/readonly-exec.ts");
const { newCellMeter } = await import("../src/readonly-exec/evaluator.ts");
const { ResourceStop, STEP_BUDGET, EXPANDED_PARTS_PER_STEP, HOST_CHARS_PER_STEP } = await import("../src/readonly-exec/limits.ts");

const N = 1_600;
const BIG = Array.from({ length: N }, (_, i) => i);
let shared = [1]; for (let i = 0; i < 14; i++) shared = [shared, shared];
let past = [1]; for (let i = 0; i < 40; i++) past = [past, past];
const WALK_N = Math.floor(N / EXPANDED_PARTS_PER_STEP);
/** Steps a text of `n` characters owes, charged after it is written. */
const textOwed = (n) => Math.floor(n / HOST_CHARS_PER_STEP);
class Held { constructor(x) { this.data = x; } }
const refusedAtApproval = (e) => e instanceof NotInDialect || e instanceof Denied;

/** A value handed over UNCOPIED, as an `ml` member's answer is: `opts.globals` are cloned, which drops an own name. */
async function spendOn(v, js, stepBudget = 500 * 1_000_000) {
    const meter = newCellMeter();
    let error = null, value, logs;
    try { ({ value, logs } = await evalReadonly(`const v = await ml.dereference("a"); ${js}`, null, { dereference: async () => v }, undefined, { realm: "worker", meter, stepBudget })); } catch (e) { error = e; }
    return { steps: meter.steps?.used ?? 0, error, value, logs };
}
/** Steps one call of `js` is charged over a script that does nothing, with `v` handed over uncopied. */
async function charged(v, js) {
    const none = await spendOn(v, "return 1;"), one = await spendOn(v, `${js}; return 1;`);
    return { steps: one.steps - none.steps, error: one.error, value: one.value, logs: one.logs };
}
async function spend(js, stepBudget = 500 * 1_000_000) {
    const meter = newCellMeter();
    let error = null, value;
    try { ({ value } = await evalReadonly(js, null, {}, undefined, { realm: "worker", meter, stepBudget })); } catch (e) { error = e; }
    return { steps: meter.steps?.used ?? 0, error, value };
}

// --- a cycle ends the walk where the consumer ends ---

test("RED TEAM: a cycle after a large sibling charges what stringify reads before it throws, at any depth", async () => {
    // `bigFirst`: the large sibling is a member BEFORE the member that closes the cycle; otherwise it stands after it.
    const chain = (depth, bigFirst) => {
        const root = {};
        if (bigFirst) root.big = BIG;
        let cur = root;
        for (let i = 0; i < depth; i++) { const next = {}; cur.next = next; cur = next; }
        cur.back = root;
        if (!bigFirst) cur.big = BIG;
        return root;
    };
    const low = [];
    for (const depth of [0, 1, 3, 8]) {
        const before = await charged(chain(depth, true), "JSON.stringify(v)");
        if (before.error?.name !== "TypeError") low.push(`depth ${depth}, big first, JSON.stringify: ${before.error ?? "answered"}`);
        else if (before.steps < WALK_N) low.push(`depth ${depth}, big first, JSON.stringify: ${before.steps} steps of ${WALK_N}`);
        for (const op of ["JSON.stringify(v)", "console.log(v)"]) {
            const r = await charged(chain(depth, false), op);
            if (op === "console.log(v)" ? r.error !== null : r.error?.name !== "TypeError") low.push(`depth ${depth}, cycle first, ${op}: ${r.error ?? "answered"}`);
            else if (r.steps >= 50) low.push(`depth ${depth}, cycle first, ${op}: ${r.steps} steps for what is never read`);
        }
    }
    assert.deepEqual(low, []);
});

test("RED TEAM: a printed array is joined whole after stringify stops at a cycle, and stringify reads nothing after it", async () => {
    const cyc = {}; cyc.self = cyc;
    const cycleFirst = [cyc, BIG], bigFirst = [BIG, cyc];
    const printed = await charged(cycleFirst, "console.log(v)");
    assert.equal(printed.error, null, String(printed.error));
    assert.ok(printed.steps >= WALK_N, `console.log of [cycle, big]: ${printed.steps} steps`);
    const thrown = await charged(cycleFirst, "JSON.stringify(v)");
    assert.equal(thrown.error?.name, "TypeError", String(thrown.error));
    assert.ok(thrown.steps < 50, `JSON.stringify of [cycle, big]: ${thrown.steps} steps`);
    const readFirst = await charged(bigFirst, "JSON.stringify(v)");
    assert.equal(readFirst.error?.name, "TypeError", String(readFirst.error));
    assert.ok(readFirst.steps >= WALK_N, `JSON.stringify of [big, cycle]: ${readFirst.steps} steps`);
    const nested = await charged([[cyc, BIG]], "console.log(v)");
    assert.equal(nested.error, null, String(nested.error));
    assert.ok(nested.steps >= WALK_N, `console.log of [[cycle, big]]: ${nested.steps} steps`);
    // A self-referential array printed: the inner occurrence is joined empty, the sibling is joined whole and charged.
    const self = [BIG]; self.push(self);
    const joined = await charged(self, "console.log(v)");
    assert.equal(joined.error, null, String(joined.error));
    assert.ok(joined.steps >= WALK_N, `console.log of [big, self]: ${joined.steps} steps`);
});

test("RED TEAM: a replacer that leaves the cycle out lets the walk go on to the member after it", async () => {
    const v = {}; v.self = v; v.big = BIG;
    const skip = await charged(v, 'JSON.stringify(v, (k, x) => (k === "self" ? undefined : x))');
    assert.equal(skip.error, null, String(skip.error));
    assert.ok(skip.steps >= WALK_N, `a function replacer that drops the cycle: ${skip.steps} steps of ${WALK_N}`);
    const listed = await charged(v, 'JSON.stringify(v, ["big"])');
    assert.equal(listed.error, null, String(listed.error));
    assert.ok(listed.steps >= WALK_N, `a list replacer naming the member after the cycle: ${listed.steps} steps of ${WALK_N}`);
});

test("RED TEAM: a cycle among a Set's or a Map's members ends nothing: the own names written after it are charged", async () => {
    for (const make of [() => new Set(), () => new Map()]) {
        const v = make();
        if (v.add) v.add(v); else v.set(v, v);
        v.big = BIG;
        for (const op of ["JSON.stringify(v)", "console.log(v)"]) {
            const { steps, error } = await charged(v, op);
            assert.equal(error, null, `${op}: ${error}`);
            assert.ok(steps >= WALK_N, `${op}: ${steps} steps of ${WALK_N}`);
        }
    }
});

test("RED TEAM: a String object on the way is charged its characters, and the walk goes on past it to a large sibling", async () => {
    const v = { text: new String("ab"), big: BIG };
    for (const op of ["JSON.stringify(v)", "console.log(v)"]) {
        const r = await charged(v, op);
        assert.equal(r.error, null, `${op}: ${r.error}`);
        assert.ok(r.steps >= WALK_N, `${op}: ${r.steps} steps of ${WALK_N}`);
    }
    const L = 64_000;
    const long = await spend(`const t = new String("a".repeat(${L})); return JSON.stringify({ t }).length;`);
    assert.equal(long.error, null, String(long.error));
    assert.ok(long.steps >= textOwed(L), `${long.steps} steps for ${L} characters of a String object, ${textOwed(L)} owed`);
});

// --- an own callable toJSON asks where a script can write one ---

test("RED TEAM: an array or a plain object carrying its own callable toJSON is refused, written or returned", async () => {
    const kinds = { plain: () => ({}), nullPrototype: () => Object.create(null), array: () => [] };
    for (const [kind, make] of Object.entries(kinds)) {
        const v = make();
        Object.defineProperty(v, "toJSON", { value: () => BIG, enumerable: true, configurable: true, writable: true });
        for (const op of ["JSON.stringify(v)", "JSON.stringify([v])", "JSON.stringify({ inner: v })", "console.log(v)", "console.log({ inner: v })"]) {
            const r = await charged(v, op);
            assert.ok(refusedAtApproval(r.error), `${op} of ${kind} with its own toJSON: ${r.error ?? `${r.steps} steps, answered`}`);
        }
        const back = await spendOn(v, "return v;");
        assert.ok(refusedAtApproval(back.error), `return of ${kind} with its own toJSON: ${back.error ?? "answered"}`);
    }
});

// pin: docs/dev/readonly-exec.md item 5, "Reads that run page code". The dialect writes a property only on an array or
// a plain object the script built, so an own callable `toJSON` on a Set, a Map, a typed array or an instance is the
// page's or the host's code. It is answered, and the text the call writes after it is charged once written, at one step
// per HOST_CHARS_PER_STEP characters; a returned value is answered, its text written outside any budget.
test("PIN: an own callable toJSON on a Set, Map, typed array or instance is answered, and its written text is charged", async () => {
    const kinds = {
        set: () => new Set([1]), map: () => new Map([[1, 2]]), instance: () => new Held(1),
        typed: () => new Uint8Array(4), typedEmpty: () => new Uint8Array(0), regexp: () => /a/, error: () => new Error("e"),
        buffer: () => new ArrayBuffer(8), date: () => new Date(0),
    };
    const text = "x".repeat(16_000);
    for (const [kind, make] of Object.entries(kinds)) {
        const v = make();
        Object.defineProperty(v, "toJSON", { value: () => text, enumerable: true, configurable: true, writable: true });
        for (const op of ["JSON.stringify(v)", "JSON.stringify([v])", "JSON.stringify({ inner: v })", "console.log(v)", "console.log({ inner: v })"]) {
            const r = await charged(v, op);
            assert.equal(r.error, null, `${op} of ${kind} with its own toJSON: ${r.error}`);
            assert.ok(r.steps >= textOwed(text.length), `${op} of ${kind}: ${r.steps} steps for ${text.length} characters written, ${textOwed(text.length)} owed`);
        }
        const back = await spendOn(v, "return v;");
        assert.equal(back.error, null, `return of ${kind} with its own toJSON: ${back.error}`);
    }
});

test("RED TEAM: an own toJSON that is not callable is a plain member, not a refusal", async () => {
    const v = Object.assign(new Set([1]), { toJSON: 1 });
    const r = await spendOn(v, "return JSON.stringify(v);");
    assert.equal(r.error, null, String(r.error));
    assert.equal(r.value, '{"toJSON":1}');
});

// --- JSON.stringify's indentation is written text too ---

test("RED TEAM: JSON.stringify with an indentation is charged for the text it writes, before the call", async () => {
    let nested = [1]; for (let i = 0; i < 600; i++) nested = [nested];
    for (const gap of [10, 100, "0123456789", "0123456789abcdef", 2]) {
        const owed = textOwed(JSON.stringify(nested, null, gap).length);
        const js = typeof gap === "string" ? `JSON.stringify(v, null, ${JSON.stringify(gap)})` : `JSON.stringify(v, null, ${gap})`;
        const r = await charged(nested, js);
        assert.equal(r.error, null, `${js}: ${r.error}`);
        assert.ok(r.steps >= owed, `${js}: ${r.steps} steps for ${owed} owed`);
    }
    const thrower = Object.assign(function t() {}, { toJSON() { throw new Error("boom"); } });
    const owed = textOwed(JSON.stringify(nested, null, 10).length);
    const r = await spendOn({ n: nested, t: thrower }, "try { JSON.stringify([v.n, v.t], null, 10); } catch (e) {} return 1;");
    assert.equal(r.error, null, String(r.error));
    assert.ok(r.steps >= owed, `a call that throws at its end: ${r.steps} steps for ${owed} owed`);
});

// --- an object's own key names are written text too ---

test("RED TEAM: a key name written as JSON is charged before the call, so a call that throws at its end has paid for it", async () => {
    const key = "k".repeat(64_000);
    const kinds = {
        plain: () => ({ [key]: 1 }),
        nested: () => ({ a: { b: { [key]: 1 } } }),
        set: () => Object.assign(new Set([1]), { [key]: 1 }),
        map: () => Object.assign(new Map([[1, 2]]), { [key]: 1 }),
        instance: () => Object.assign(new Held(1), { [key]: 1 }),
    };
    for (const [kind, make] of Object.entries(kinds)) {
        const o = make();
        const owed = textOwed(JSON.stringify(o).length);
        const r = await charged(o, "JSON.stringify(v)");
        assert.equal(r.error, null, `${kind}: ${r.error}`);
        assert.ok(r.steps >= owed, `${kind}: ${r.steps} steps for a key name of ${owed} owed`);
    }
    const list = Array.from({ length: 10 }, () => ({ [key]: 1 }));
    const owed = textOwed(JSON.stringify(list).length);
    const thrower = Object.assign(function t() {}, { toJSON() { throw new Error("boom"); } });
    for (const [name, v] of [["a BigInt at the end", [...list, 1n]], ["a throwing toJSON at the end", [...list, thrower]]]) {
        for (const op of ["JSON.stringify(v.v)", "console.log(v.v)"]) {
            const r = await spendOn({ v }, `try { ${op}; } catch (e) {} return 1;`);
            assert.equal(r.error, null, `${name}, ${op}: ${r.error}`);
            assert.ok(r.steps >= owed, `${name}, ${op}: ${r.steps} steps for key names of ${owed} owed`);
        }
    }
});

// --- a Number, Boolean or BigInt object is a leaf to the walk ---

test("RED TEAM: a cycle under a Number, Boolean or BigInt object ends no charge: the walk goes on to the large sibling after it", async () => {
    for (const [kind, make] of Object.entries({ number: () => Object(1), newNumber: () => new Number(1), boolean: () => Object(true), newBoolean: () => new Boolean(false) })) {
        const boxed = make(); boxed.self = boxed;
        const r = await charged({ n: boxed, big: BIG }, "JSON.stringify(v)");
        assert.equal(r.error, null, `${kind}: ${r.error}`);
        assert.ok(r.steps >= WALK_N, `${kind} with a self cycle: ${r.steps} steps of ${WALK_N}`);
    }
    const bigint = Object(1n); bigint.self = bigint;
    const r = await charged({ n: bigint, big: BIG }, "JSON.stringify(v)");
    assert.equal(r.error?.name, "TypeError", `a BigInt object: ${r.error ?? "answered"}`);
    assert.ok(r.steps >= WALK_N, `a BigInt object: ${r.steps} steps of ${WALK_N}`);
    // Told by the intrinsics, not by a tag: an object on Number.prototype that only claims the tag is walked by its names.
    const fake = { [Symbol.toStringTag]: "Number", big: BIG };
    Object.setPrototypeOf(fake, Number.prototype);
    const tagged = await charged(fake, "JSON.stringify(v)");
    assert.equal(tagged.error, null, String(tagged.error));
    assert.ok(tagged.steps >= WALK_N, `a Number tag on a plain object: ${tagged.steps} steps of ${WALK_N}`);
    // The same cycle under a plain object ends the walk where stringify throws, before the sibling is read.
    const plain = {}; plain.self = plain;
    const threw = await charged({ n: plain, big: BIG }, "JSON.stringify(v)");
    assert.equal(threw.error?.name, "TypeError", String(threw.error));
    assert.ok(threw.steps < 50, `a plain object's cycle: ${threw.steps} steps`);
});

// --- a function carrying a toJSON ---

test("RED TEAM: a function carrying a toJSON is answered, and the text it writes is charged once written", async () => {
    const text = "x".repeat(16_000);
    const fn = Object.assign(function f() { return 1; }, { toJSON: () => text });
    for (const v of [{ f: fn }, [fn], { a: { f: fn } }]) for (const op of ["JSON.stringify(v)", "console.log(v)"]) {
        const r = await charged(v, op);
        assert.equal(r.error, null, `${op}: ${r.error}`);
        assert.ok(r.steps >= textOwed(text.length), `${op}: ${r.steps} steps for ${text.length} characters written, ${textOwed(text.length)} owed`);
    }
    const small = Object.assign(function f() { return 1; }, { toJSON: () => "small" });
    const answered = await spendOn({ f: small }, "JSON.stringify(v); return 1;");
    assert.equal(answered.error, null, `a short answer: ${answered.error}`);
});

// --- a call that ends leaves nothing counted as paid ---

test("RED TEAM: a JSON.stringify that throws leaves the next call's written text charged its own length", async () => {
    const text = "x".repeat(16_000);
    const fn = Object.assign(function f() { return 1; }, { toJSON: () => text });
    const thrower = Object.assign(function t() {}, { toJSON() { throw new Error("boom"); } });
    let nested = [1]; for (let i = 0; i < 100; i++) nested = [nested];
    const v = { pair: [nested, thrower], fnObj: { f: fn } };
    const thrown = await spendOn(v, "try { JSON.stringify(v.pair, null, 10); } catch (e) {} return 1;");
    assert.equal(thrown.error, null, String(thrown.error));
    for (const write of ["JSON.stringify(v.fnObj)", "console.log(v.fnObj)"]) {
        const wrote = await spendOn(v, `try { JSON.stringify(v.pair, null, 10); } catch (e) {} ${write}; return 1;`);
        assert.equal(wrote.error, null, String(wrote.error));
        const delta = wrote.steps - thrown.steps;
        assert.ok(delta >= textOwed(text.length), `${write} after a call that threw: ${delta} steps for ${textOwed(text.length)} owed`);
    }
});

test("RED TEAM: a call refused for its arguments leaves the finalizer's next call charged its own text", async () => {
    const text = "x".repeat(16_000);
    const fn = Object.assign(function f() { return 1; }, { toJSON: () => text });
    const bad = Object.assign({}, { toJSON: function () { return 1; } });
    const v = { ok: { s: text }, bad, fnObj: { f: fn } };
    const base = await spendOn(v, "try { console.log(v.ok, v.bad); } finally { } return 1;");
    assert.ok(refusedAtApproval(base.error), `the refused one: ${base.error ?? "answered"}`);
    const dec = await spendOn(v, "try { console.log(v.ok, v.bad); } finally { console.log(v.fnObj); } return 1;");
    assert.ok(refusedAtApproval(dec.error), `the refusal still reaches the caller: ${dec.error ?? "answered"}`);
    const delta = dec.steps - base.steps;
    assert.ok(delta >= textOwed(text.length), `the finalizer's call after a refused one: ${delta} steps for ${textOwed(text.length)} owed`);
});

test("RED TEAM: a walk that throws part-way leaves the next call's written text charged its own length", async () => {
    const text = "x".repeat(16_000);
    const fn = Object.assign(function f() { return 1; }, { toJSON: () => text });
    const arr = [1, 2, 3];
    Object.defineProperty(arr, 1, { get() { throw new Error("boom"); }, enumerable: true, configurable: true });
    const v = { ok: { s: text }, arr, fnObj: { f: fn } };
    const caught = await spendOn(v, "try { console.log(v.ok, v.arr); } catch (e) {} return 1;");
    assert.equal(caught.error, null, String(caught.error));
    const wrote = await spendOn(v, "try { console.log(v.ok, v.arr); } catch (e) {} console.log(v.fnObj); return 1;");
    assert.equal(wrote.error, null, String(wrote.error));
    const delta = wrote.steps - caught.steps;
    assert.ok(delta >= textOwed(text.length), `console.log after a walk that threw: ${delta} steps for ${textOwed(text.length)} owed`);
});

test("RED TEAM: a write made inside another call is charged its own text, not the outer call's foreseen walk", async () => {
    const text = "x".repeat(16_000);
    const fn = Object.assign(function f() { return 1; }, { toJSON: () => text });
    const v = { big: { s: text }, fnObj: { f: fn } };
    const plain = await spendOn(v, 'JSON.stringify(v.big, (k, x) => (k === "s" ? undefined : x)); return 1;');
    assert.equal(plain.error, null, String(plain.error));
    for (const write of ["JSON.stringify(v.fnObj)", "console.log(v.fnObj)"]) {
        const inner = await spendOn(v, `JSON.stringify(v.big, (k, x) => { if (k === "s") { ${write}; return undefined; } return x; }); return 1;`);
        assert.equal(inner.error, null, String(inner.error));
        const delta = inner.steps - plain.steps;
        assert.ok(delta >= textOwed(text.length), `${write} inside a replacer: ${delta} steps for ${textOwed(text.length)} owed`);
    }
});

// A stop or a budget refusal mid-call (a ResourceStop) runs no finalizer, is never resumed, and the evaluator is
// discarded with the attempt, so no later call in that evaluation exists to see a figure the call foresaw.

// --- a returned value is judged by every own name ---

test("RED TEAM: a value returned for the caller to serialise is judged by every own name, a typed array's included", async () => {
    const kinds = {
        plain: (big) => ({ big }), set: (big) => Object.assign(new Set([1]), { big }), map: (big) => Object.assign(new Map([[1, 2]]), { big }),
        instance: (big) => Object.assign(new Held(1), { big }), regexp: (big) => Object.assign(/a/, { big }), error: (big) => Object.assign(new Error("e"), { big }),
        buffer: (big) => Object.assign(new ArrayBuffer(8), { big }), date: (big) => Object.assign(new Date(0), { big }),
        typedEmpty: (big) => Object.assign(new Uint8Array(0), { big }), typed: (big) => Object.assign(new Uint8Array(4), { big }),
    };
    for (const [kind, make] of Object.entries(kinds)) {
        const over = await spendOn(make(past), "return v;");
        assert.ok(over.error instanceof ResourceStop, `return of ${kind} with an own name past the cap: ${over.error ?? "answered"}`);
        const under = await spendOn(make(shared), "return v;");
        assert.equal(under.error, null, `return of ${kind} under the cap: ${under.error}`);
    }
    // pin: JSON.stringify unboxes a boxed String before listing names, so an own name on one is never written: answered.
    const boxed = await spendOn(Object.assign(new String("ab"), { big: past }), "return v;");
    assert.equal(boxed.error, null, `return of a boxed String: ${boxed.error}`);
});

// --- the text of a typed array ---

test("RED TEAM: the text of a typed array is charged its elements in every way a call writes it, and no path writes it uncharged", async () => {
    const typed = { bytes: new Uint8Array(N), floats: new Float64Array(N), bigints: new BigInt64Array(N) };
    const low = [];
    for (const [kind, v] of Object.entries(typed)) {
        for (const [op, owed] of [["v.toString()", WALK_N], ["console.log(v)", 2 * WALK_N], ["JSON.stringify(v)", 2 * WALK_N], ["JSON.stringify({ a: v })", 2 * WALK_N], ["console.log([v])", 2 * WALK_N]]) {
            const r = await charged(v, op);
            // JSON.stringify refuses a BigInt after the walk has charged it.
            const expected = kind === "bigints" && op.startsWith("JSON.stringify") ? "TypeError" : null;
            if ((r.error?.name ?? null) !== expected) { low.push(`${op} of ${kind}: ${r.error ?? "answered"}`); continue; }
            if (r.steps < owed) low.push(`${op} of ${kind}: ${r.steps} steps of ${owed} owed`);
        }
    }
    assert.deepEqual(low, []);
    for (const [kind, v] of Object.entries(typed)) for (const op of ["String(v)", "new String(v)", "'' + v", "`${v}`", "[v].join()", "[v].toString()", "v.toLocaleString()"]) {
        const r = await charged(v, op);
        assert.ok(refusedAtApproval(r.error) || (r.error === null && r.steps >= WALK_N), `${op} of ${kind}: ${r.error ?? `${r.steps} steps, text produced`}`);
    }
});

// --- an element a framework built is logged, not stopped ---

test("RED TEAM: console.log of an element a framework built is not stopped: its cycle ends the serialisation and the log is the element's name", async () => {
    const { JSDOM } = await import("jsdom");
    const { window } = new JSDOM(`<div id="a"><span>x</span></div>`);
    const el = window.document.getElementById("a");
    const fiber = { stateNode: el, child: { return: null, memoizedProps: { big: BIG } } };
    fiber.child.return = { return: fiber, big: BIG };
    el.__reactFiber$abc = fiber;
    const meter = newCellMeter();
    let error = null, logs = [];
    try { ({ logs } = await evalReadonly(`console.log(document.getElementById("a")); return 1;`, window.document, {}, undefined, { realm: "page", meter })); } catch (e) { error = e; }
    assert.equal(error, null, String(error));
    assert.ok((meter.steps?.used ?? 0) < 50, `${meter.steps?.used} steps`);
    assert.deepEqual(logs, ["[object HTMLDivElement]"]);
});

// --- pins: the accepted limit of reads that run page code ---

// pin: docs/dev/readonly-exec.md item 5, "Reads that run page code". A `toJSON` on a prototype and an own enumerable
// getter are the page's code answering inside the serialising call, so no walk sees what they return first. The text
// the call writes is charged after it is written, at one step per HOST_CHARS_PER_STEP characters, so a loop ends by
// the budget; ONE call, or the return of a value, may hand over something enormous.

test("PIN: a toJSON on a prototype is not walked first: its text is charged after it is written, a loop ends by the budget, and one return is answered", async () => {
    class Answers { toJSON() { return shared; } }
    class Twice extends Answers {}
    for (const proto of [Answers.prototype, Twice.prototype]) {
        const v = Object.create(proto);
        const text = JSON.stringify(v).length;
        for (const op of ["JSON.stringify(v)", "console.log(v)"]) {
            const r = await charged(v, op);
            assert.equal(r.error, null, `${op}: ${r.error ?? ""}`);
            assert.ok(r.steps >= textOwed(text), `${op}: ${r.steps} steps for ${text} characters written, ${textOwed(text)} owed`);
        }
    }
    const v = Object.create(Answers.prototype);
    const ANSWER = "x".repeat(2_000);
    const modest = Object.create({ toJSON() { return ANSWER; } });
    const loop = await spendOn(modest, "let i = 0; while (i < 200000) { i++; JSON.stringify(v); } return i;", STEP_BUDGET);
    assert.ok(loop.error instanceof ResourceStop, `a loop: ${loop.error ?? `${loop.value} rounds`}`);
    const back = await spendOn(v, "return v;");
    assert.equal(back.error, null, `a return: ${back.error ?? ""}`);
});

test("PIN: an own enumerable getter is not walked first: its text is charged after it is written, and one call is answered", async () => {
    const v = {};
    Object.defineProperty(v, "big", { enumerable: true, get: () => shared });
    const text = JSON.stringify(v).length;
    for (const op of ["JSON.stringify(v)", "console.log(v)"]) {
        const r = await charged(v, op);
        assert.equal(r.error, null, `${op}: ${r.error ?? ""}`);
        assert.ok(r.steps >= textOwed(text), `${op}: ${r.steps} steps for ${text} characters written, ${textOwed(text)} owed`);
    }
    const back = await spendOn(v, "return v;");
    assert.equal(back.error, null, `a return: ${back.error ?? ""}`);
});
