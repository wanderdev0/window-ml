// redteam-dialect-charge-typedarray.test.mjs — a typed array a host call is handed (`ml.dereference`, `new Uint8Array`)
// is charged by its elements in every call that reads or walks them: a walk at the expansion rate, a one-level call at
// its named, copied or hashed rate, at any depth and however the own `length` name hides it; an ArrayBuffer or DataView
// is one part; a RETURNED typed array over the walk's cap is still answered (it is serialised once, after the script);
// and Array.from judges a length, number or text, before the host builds anything, refusing one that is an object.
// Steps are counted here, never timed. Rows independent of tests/readonly-charges.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";

const { evalReadonly, NotInDialect } = await import("../src/readonly-exec.ts");
const { newCellMeter } = await import("../src/readonly-exec/evaluator.ts");
const { ResourceStop, EXPANDED_PARTS_PER_STEP, HOST_NAMED_ELEMENTS_PER_STEP, HOST_COPY_ELEMENTS_PER_STEP } = await import("../src/readonly-exec/limits.ts");

const N = 40_000;
const TYPED = { bytes: new Uint8Array(N), clamped: new Uint8ClampedArray(N), shorts: new Int16Array(N), floats: new Float64Array(N), bigints: new BigInt64Array(N) };
/** A value handed over UNCOPIED, as an `ml` member's answer is: `opts.globals` are cloned, which drops an own name. */
async function spendOn(v, js, stepBudget = 500 * 1_000_000) {
    const meter = newCellMeter();
    let error = null, value;
    try { ({ value } = await evalReadonly(`const v = await ml.dereference("a"); ${js}`, null, { dereference: async () => v }, undefined, { realm: "worker", meter, stepBudget })); } catch (e) { error = e; }
    return { steps: meter.steps?.used ?? 0, error, value };
}
/** Steps one call of `js` is charged over a script that does nothing, with `v` handed over uncopied. */
async function charged(v, js) {
    const none = await spendOn(v, "return 1;"), one = await spendOn(v, `${js}; return 1;`);
    return { steps: one.steps - none.steps, error: one.error, value: one.value };
}
async function spend(js, stepBudget = 500 * 1_000_000) {
    const meter = newCellMeter();
    let error = null, value;
    try { ({ value } = await evalReadonly(js, null, {}, undefined, { realm: "worker", meter, stepBudget })); } catch (e) { error = e; }
    return { steps: meter.steps?.used ?? 0, error, value };
}

// --- a call that walks its argument charges the typed array's elements ---

test("RED TEAM: a call that walks a typed array's argument is charged its elements, in any container and for every kind", async () => {
    const low = [];
    const walk = Math.floor(N / EXPANDED_PARTS_PER_STEP);
    for (const [kind, v] of Object.entries(TYPED)) for (const op of ["JSON.stringify(v)", "JSON.stringify([v])", "JSON.stringify({ a: { b: [v] } })", "console.log(v)", "Object.fromEntries([['a', v]])", "[v].flat()"]) {
        const { steps } = await charged(v, op);   // a BigInt array is refused by JSON.stringify after it was charged
        if (steps < walk) low.push(`${op} of ${kind}: ${steps} steps of ${walk} owed`);
    }
    assert.deepEqual(low, []);
});

test("RED TEAM: the same typed array held twice in one walked argument is charged twice", async () => {
    const { steps } = await charged(TYPED.bytes, "JSON.stringify([v, v])");
    assert.ok(steps >= 2 * Math.floor(N / EXPANDED_PARTS_PER_STEP), `${steps} steps for two references`);
});

// --- a one-level call charges the elements it takes ---

test("RED TEAM: a one-level call charges every kind of typed array the elements it takes", async () => {
    const low = [];
    for (const [kind, v] of Object.entries(TYPED)) for (const [op, rate] of [
        ["Object.keys(v)", HOST_NAMED_ELEMENTS_PER_STEP], ["Object.values(v)", HOST_NAMED_ELEMENTS_PER_STEP / 2],
        ["Object.entries(v)", HOST_NAMED_ELEMENTS_PER_STEP / 2], ["Object.assign({}, v)", HOST_NAMED_ELEMENTS_PER_STEP / 2],
        ["Object.assign([], v)", HOST_NAMED_ELEMENTS_PER_STEP / 2], ["await Promise.all(v)", HOST_NAMED_ELEMENTS_PER_STEP],
        ["await Promise.allSettled(v)", HOST_NAMED_ELEMENTS_PER_STEP / 2], ["[...v]", HOST_NAMED_ELEMENTS_PER_STEP],
    ]) {
        const { steps, error } = await charged(v, op);
        assert.equal(error, null, `${op} of ${kind}: ${error}`);
        const owed = Math.floor(N / rate);
        if (steps < owed) low.push(`${op} of ${kind}: ${steps} steps of ${owed} owed`);
    }
    assert.deepEqual(low, []);
});

test("RED TEAM: a typed array kept whole is one element, and one a host call would iterate is refused, never walked uncharged", async () => {
    for (const op of ["Array.of(v)", "[].concat(v)", "new Array(v)", "new Object(v)"]) {
        const { steps, error } = await charged(TYPED.bytes, op);
        assert.equal(error, null, `${op}: ${error}`);
        assert.ok(steps < 10, `${op}: ${steps} steps for a value kept whole`);
    }
    for (const op of ["Array.from(v)", "new Set(v)", "new Map(v)", "new WeakSet(v)", "new WeakMap(v)"]) {
        const { steps, error } = await charged(TYPED.bytes, op);
        assert.ok(error instanceof NotInDialect, `${op}: ${error ?? "walked its iterator"}`);
        assert.match(error.message, /an iterable the script did not build/);
        assert.ok(steps < Math.floor(N / HOST_COPY_ELEMENTS_PER_STEP), `${op}: ${steps} steps before it was refused`);
    }
});

test("RED TEAM: a typed array with its own `length` name is counted by its elements, never by that name", async () => {
    const hidden = Object.defineProperty(new Uint8Array(N), "length", { value: 1 });
    for (const [op, rate] of [
        ["JSON.stringify(v)", EXPANDED_PARTS_PER_STEP], ["await Promise.all(v)", HOST_NAMED_ELEMENTS_PER_STEP],
        ["await Promise.allSettled(v)", HOST_NAMED_ELEMENTS_PER_STEP / 2], ["Object.keys(v)", HOST_NAMED_ELEMENTS_PER_STEP],
        ["Object.values(v)", HOST_NAMED_ELEMENTS_PER_STEP / 2], ["Object.assign({}, v)", HOST_NAMED_ELEMENTS_PER_STEP / 2],
    ]) {
        const { steps, error } = await charged(hidden, op);
        assert.equal(error, null, `${op}: ${error}`);
        assert.ok(steps >= Math.floor(N / rate), `${op} with own length 1: ${steps} steps of ${Math.floor(N / rate)} owed`);
    }
});

// --- an ArrayBuffer and a DataView hold no elements a host call lists ---

test("RED TEAM: an ArrayBuffer and a DataView are one part each, since a host call lists nothing of them", async () => {
    for (const v of [new ArrayBuffer(N), new DataView(new ArrayBuffer(N))]) {
        for (const [op, out] of [["JSON.stringify(v)", "{}"], ["Object.keys(v).length", 0], ["Object.entries(v).length", 0], ["JSON.stringify([v])", "[{}]"]]) {
            const { steps, error } = await charged(v, op);
            assert.equal(error, null, `${op}: ${error}`);
            assert.equal((await spendOn(v, `return ${op};`)).value, out, op);
            assert.ok(steps < 10, `${op}: ${steps} steps for one part`);
        }
    }
});

// --- a returned typed array is not charged by its element ---

test("RED TEAM: a script that returns a typed array over the walk's cap is still answered, and a host call over it is refused", async () => {
    // pin: a returned value is serialised once, after the script has ended; a host call can be repeated in a loop.
    const big = new Uint8Array(5_000_001);
    const back = await spendOn(big, "return v;");
    assert.equal(back.error, null, String(back.error));
    assert.equal(back.value.length, 5_000_001);
    const inArray = await spendOn(big, "return [v];");
    assert.equal(inArray.error, null, String(inArray.error));
    assert.equal(inArray.value[0].length, 5_000_001);
    const walked = await spendOn(big, "JSON.stringify(v); return 1;");
    assert.ok(walked.error instanceof ResourceStop, `JSON.stringify of the returned array: ${walked.error ?? "answered"}`);
    const loop = await spendOn(new Uint8Array(100_000), "let i = 0; while (i < 1000) { i++; JSON.stringify(v); } return i;", 5_000);
    assert.ok(loop.error instanceof ResourceStop, `a loop of JSON.stringify over it: ${loop.error ?? loop.value + " rounds"}`);
});

// --- Array.from's length is judged before the host builds anything ---

test("RED TEAM: Array.from judges a length that is a number or text before anything is built, and refuses one that is an object", async () => {
    for (const length of ["1000001", '"1000001"', "Infinity", '"Infinity"']) {
        const r = await spend(`Array.from({ length: ${length} }); return 1;`);
        assert.ok(r.error instanceof ResourceStop, `length ${length}: ${r.error ?? "built"}`);
        assert.ok(r.steps < 10_000, `length ${length}: stopped after ${r.steps} steps`);
    }
    for (const [arg, n] of [["{ length: 1000000 }", 1_000_000], ['{ length: "1000000" }', 1_000_000], ["{ length: 3 }", 3], ['{ length: "3" }', 3], ["{ length: true }", 1], ["{ length: false }", 0], ["{ length: null }", 0], ["{ length: -1 }", 0], ["{}", 0]])
        assert.equal((await spend(`return Array.from(${arg}).length;`)).value, n, arg);
    for (const [kind, length] of [["object", "{ valueOf: () => 3 }"], ["array", "[3]"], ["String object", 'new String("3")'], ["function", "() => 3"]]) {
        const r = await spend(`Array.from({ length: ${length} }); return 1;`);
        assert.ok(r.error instanceof NotInDialect, `length ${kind}: ${r.error ?? "built"}`);
        assert.match(r.error.message, /Array\.from was given a length that is an object: write it as a number/, kind);
    }
});
