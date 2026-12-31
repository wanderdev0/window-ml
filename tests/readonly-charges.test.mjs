// readonly-charges.test.mjs — what one call of the read-only exec dialect is charged against what it costs (docs/dev/readonly-exec.md,
// "Halting"): every data operation, listed once in tests/fixtures/dialect-ops.mjs and timed by notebooks/readonly/op-cost-bench.mjs,
// must charge enough steps that a whole budget of it stays under the target. Steps are counted here, never timed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { OPS, DATA, NOT_TIMED, opsMl } from "./fixtures/dialect-ops.mjs";

const { evalReadonly } = await import("../src/readonly-exec.ts");
const { takeCopy } = await import("../src/readonly-exec/name-copy.ts");
const { formatReadonlyExec } = await import("../src/agent/approval.ts");
const { newCellMeter } = await import("../src/readonly-exec/evaluator.ts");
const { METHODS_BY_KIND, SAFE_CONSTRUCTORS, CALLABLE_ROOTS, kindOf, isSet, isMap, isStringObject, isRegExpObject } = await import("../src/readonly-exec/policy.ts");
const { NotInDialect, STEP_BUDGET, ResourceStop, HOST_NAMED_ELEMENTS_PER_STEP, HOST_HASH_ELEMENTS_PER_STEP } = await import("../src/readonly-exec/limits.ts");

/** Seconds of CPU a whole budget of any one operation may take on the machine that was measured (the doc's figure). */
const TARGET_SECONDS = 10;
/** Microseconds of CPU one call of each operation took there, written by the bench. */
const COSTS = JSON.parse(readFileSync(new URL("./fixtures/dialect-op-costs.json", import.meta.url), "utf8")).us;

const ml = opsMl();
/** The steps a script spends, and how it ended. */
async function spend(js, opts = {}) {
    const meter = newCellMeter();
    // Only the values the script names: handing over all of them takes longer than most scripts here.
    const globals = Object.fromEntries(Object.entries(DATA).filter(([name]) => js.includes(name)));
    let error = null, value;
    try { ({ value } = await evalReadonly(js, null, ml, undefined, { realm: "worker", globals, meter, ...opts })); } catch (e) { error = e; }
    return { steps: meter.steps?.used, error, value };   // no steps: refused before it ran
}
const loop = ({ setup, op }, n) => `${setup} let i = 0; while (i < ${n}) { i++; ${op}; } return 1;`;

// --- every operation, against its measured cost ---

test("every operation charges enough steps that a whole budget of it stays under the target", async () => {
    const dear = [], setups = new Map();
    for (const o of OPS) {
        assert.equal(typeof COSTS[o.name], "number", `${o.name} has no measured cost: run notebooks/readonly/op-cost-bench.mjs`);
        // The steps one call must be charged. The budget ends there, so a dear operation is stopped as soon as it has shown them.
        const owed = Math.ceil(COSTS[o.name] * STEP_BUDGET / (TARGET_SECONDS * 1e6));
        if (!setups.has(o.setup)) setups.set(o.setup, (await spend(loop({ setup: o.setup, op: "0" }, 0))).steps);
        const none = setups.get(o.setup), one = await spend(loop(o, 1), { stepBudget: none + owed });
        if (one.error instanceof ResourceStop && (one.error.kind === "steps" || one.error.kind === "steps-left")) continue;
        assert.equal(one.error, null, `${o.name}: ${one.error}`);
        const charged = one.steps - none;
        if (charged < owed) dear.push(`${o.name}: ${charged} steps of the ${owed} owed`);
    }
    assert.deepEqual(dear, []);
});

test("every method, constructor and root function of the dialect has a row or a stated reason", () => {
    const names = OPS.map((o) => o.name);
    const timed = (n) => names.some((x) => x === n || x.startsWith(n + "("));
    const missing = [];
    for (const [kind, methods] of Object.entries(METHODS_BY_KIND)) {
        if (Object.hasOwn(NOT_TIMED, kind)) continue;
        for (const m of methods) { const n = `${kind.replace(/Ctor$/, "")}.${m}`; if (!timed(n) && !(n in NOT_TIMED)) missing.push(n); }
    }
    for (const c of Object.keys(SAFE_CONSTRUCTORS)) if (!timed(`new ${c}`) && !(`new ${c}` in NOT_TIMED)) missing.push(`new ${c}`);
    for (const r of CALLABLE_ROOTS) if (!timed(r) && !(r in NOT_TIMED)) missing.push(r);
    assert.deepEqual(missing, []);
});

// --- every kind of argument a one-level call reads ---

/** {@link spend} with `v` handed over UNCOPIED, as an `ml` member's answer is: `opts.globals` are cloned, which drops the
 *  names put on a Set or a Date and refuses a Proxy. */
async function spendOn(v, js) {
    const meter = newCellMeter();
    let error = null, value;
    try { ({ value } = await evalReadonly(`const v = await ml.dereference("a"); ${js}`, null, { dereference: async () => v }, undefined, { realm: "worker", meter })); } catch (e) { error = e; }
    return { steps: meter.steps?.used, error, value };
}

const KIND_N = 40_000;
const named = (o) => { for (let i = 0; i < KIND_N; i++) o["k" + i] = i; return o; };
/** One value of every kind a one-level call can be handed, each with KIND_N names or elements at its top level. */
const KINDS = {
    text: "abcdefgh".repeat(KIND_N / 8), boxedText: new String("abcdefgh".repeat(KIND_N / 8)), boxedTextWithNames: named(new String("ab")),
    array: Array.from({ length: KIND_N }, (_, i) => i), arrayWithNames: named([1]), object: named({}), nullPrototype: named(Object.create(null)),
    set: new Set(Array.from({ length: KIND_N }, (_, i) => i)), map: new Map(Array.from({ length: KIND_N }, (_, i) => [i, i])),
    setWithNames: named(new Set([1])), mapWithNames: named(new Map([[1, 2]])), dateWithNames: named(new Date(0)), regexpWithNames: named(/a/),
    instance: named(new (class Shape {})()), typedArray: new Uint8Array(KIND_N), arguments: (function () { return arguments; })(...Array.from({ length: KIND_N }, (_, i) => i)),
};
/** The kinds that hold KIND_N ELEMENTS and no names of their own: a call that lists names finds none. */
const NO_NAMES = new Set(["set", "map"]);
/** The kinds an iterating call takes KIND_N elements out of; it refuses, or finds one or two elements in, the rest. */
const ITERATED = ["text", "boxedText", "array", "set", "map"];

test("a call that lists names charges every kind of argument the names it has", async () => {
    const low = [];
    for (const [kind, v] of Object.entries(KINDS)) for (const [op, rate] of [["Object.keys(v)", 8], ["Object.values(v)", 4], ["Object.entries(v)", 4], ["Object.assign({}, v)", 4]]) {
        const none = await spendOn(v, "return 1;"), one = await spendOn(v, `${op}; return 1;`);
        assert.equal(one.error, null, `${op} of ${kind}: ${one.error}`);
        const owed = NO_NAMES.has(kind) ? 0 : KIND_N / rate;
        if (one.steps - none.steps < owed) low.push(`${op} of ${kind}: ${one.steps - none.steps} of ${owed}`);
    }
    assert.deepEqual(low, []);
});

test("a call that iterates its argument charges every kind the elements it takes", async () => {
    const low = [];
    for (const kind of ITERATED) for (const [op, rate] of [["Array.from(v)", 128], ["await Promise.all(v)", 8], ["await Promise.allSettled(v)", 4], ["new Set(v)", kind === "map" ? 8 : 32]]) {
        const v = KINDS[kind], none = await spend("return 1;", { globals: { v } }), one = await spend(`${op}; return 1;`, { globals: { v } });
        assert.equal(one.error, null, `${op} of ${kind}: ${one.error}`);
        if (one.steps - none.steps < KIND_N / rate) low.push(`${op} of ${kind}: ${one.steps - none.steps} of ${KIND_N / rate}`);
    }
    for (const length of [KIND_N, `"${KIND_N}"`]) {
        const none = await spend("return 1;"), one = await spend(`Array.from({ length: ${length} }); return 1;`);
        assert.equal(one.error, null, String(one.error));
        if (one.steps - none.steps < 2 * KIND_N / 128) low.push(`Array.from of { length: ${length} }: ${one.steps - none.steps}`);
    }
    assert.deepEqual(low, []);
});

test("a String object is charged like the text it holds, by every one-level call", async () => {
    for (const op of ["Object.keys(v)", "Object.values(v)", "Object.entries(v)", "Object.assign({}, v)", "Array.from(v)", "Array.of(v)", "[].concat(v)", "await Promise.all(v)", "await Promise.allSettled(v)", "new Set(v)", "new Array(v)", "new Object(v)"]) {
        const [text, boxed] = [await spend(`${op}; return 1;`, { globals: { v: KINDS.text } }), await spend(`${op}; return 1;`, { globals: { v: KINDS.boxedText } })];
        assert.ok(boxed.steps >= text.steps, `${op}: ${boxed.steps} steps of a String object, ${text.steps} of its text`);
    }
});

test("a call that keeps an object whole is charged one call: it reads none of its names, and neither does the charge", async () => {
    for (const kind of ["object", "nullPrototype", "instance"]) for (const op of ["Array.of(v)", "[].concat(v)", "new Array(v)", "new Object(v)"]) {
        const v = new Proxy(KINDS[kind], { ownKeys() { throw new Error("listed"); } });
        const plain = await spendOn(KINDS[kind], `${op}; return 1;`), none = await spendOn(KINDS[kind], "return 1;");
        assert.ok(plain.steps - none.steps < 10, `${op} of ${kind}: ${plain.steps - none.steps} steps`);
        assert.equal((await spendOn(v, `${op}; return 1;`)).error, null, `${op} of ${kind} listed its names`);
    }
});

test("Array.from judges a length of every type before the host builds anything", async () => {
    const over = 1_000_001;
    for (const length of [String(over), `"${over}"`, "Infinity", '"Infinity"']) {
        const r = await spend(`Array.from({ length: ${length} }); return 1;`);
        assert.equal(r.error?.name, "ResourceStop", `length ${length}: ${r.error}`);
        assert.ok(r.steps < 10_000, `length ${length}: stopped after ${r.steps} steps`);
    }
    assert.equal((await spend(`return Array.from({ length: 1000000 }).length;`)).value, 1_000_000);
    assert.equal((await spend(`return Array.from({ length: "1000000" }).length;`)).value, 1_000_000);
});

for (const [kind, length] of [["object", "{ valueOf: () => 3 }"], ["array", "[3]"], ["String object", 'new String("3")'], ["function", "() => 3"]])
    test(`Array.from refuses a length that is an object: ${kind}`, async () => {
        // The host converts it itself, so it is refused whatever it would come to, a small one included.
        const { error } = await spend(`Array.from({ length: ${length} }); return 1;`);
        assert.equal(error?.name, "Error", String(error));
        assert.match(error.message, /Array\.from was given a length that is an object: write it as a number/);
    });

test("Array.from takes a length that is a number, text, true, false, null or missing", async () => {
    for (const [arg, n] of [["{ length: 3 }", 3], ['{ length: "3" }', 3], ["{ length: true }", 1], ["{ length: false }", 0], ["{ length: null }", 0], ["{ length: undefined }", 0], ["{ length: -1 }", 0], ["{}", 0]])
        assert.equal((await spend(`return Array.from(${arg}).length;`)).value, n, arg);
});

test("Promise.all and allSettled charge a page's token list the elements they take", async () => {
    const { window } = new JSDOM(`<i id="a" class="${Array.from({ length: 4000 }, (_, i) => "c" + i).join(" ")}"></i>`);
    const steps = async (js) => { const meter = newCellMeter(); await evalReadonly(js, window.document, ml, undefined, { realm: "page", meter }); return meter.steps.used; };
    const none = await steps(`document.getElementById("a").classList; return 1;`);
    for (const [op, rate] of [["all", 8], ["allSettled", 4]]) {
        const some = await steps(`await Promise.${op}(document.getElementById("a").classList); return 1;`);
        assert.ok(some - none >= 4000 / rate, `${op}: ${some - none} steps`);
    }
});

test("counting the names of an argument reads none of them", async () => {
    let ran = 0;
    for (const base of [new String("ab"), new Set([1]), new Date(0), new (class Shape {})(), new Uint8Array(4)]) {
        const v = Object.defineProperty(base, "got", { enumerable: true, get() { ran++; return 1; } });
        assert.equal((await spendOn(v, "return Object.keys(v).length;")).error, null);
    }
    assert.equal(ran, 0);
});

// --- a typed array, in every call that takes one ---

const TYPED = { bytes: new Uint8Array(KIND_N), clamped: new Uint8ClampedArray(KIND_N), shorts: new Int16Array(KIND_N), floats: new Float64Array(KIND_N), bigints: new BigInt64Array(KIND_N) };
const chargeOf = async (op, v) => {
    const none = await spend("return 1;", { globals: { v } }), one = await spend(`${op}; return 1;`, { globals: { v } });
    return { steps: one.steps - none.steps, error: one.error };
};

test("a host call that walks its argument charges a typed array's elements, at any depth", async () => {
    const low = [];
    for (const [kind, v] of Object.entries(TYPED)) for (const op of ["JSON.stringify(v)", "JSON.stringify([v])", "JSON.stringify({ a: { b: [v] } })", "console.log(v)", "Object.fromEntries([['a', v]])", "[v].flat()"]) {
        const { steps } = await chargeOf(op, v);   // a bigint cannot be stringified: the call throws after it was charged
        if (steps < KIND_N / 16) low.push(`${op} of ${kind}: ${steps}`);
    }
    assert.deepEqual(low, []);
    // One array held twice is walked twice.
    const { steps } = await chargeOf("JSON.stringify([v, v])", TYPED.bytes);
    assert.ok(steps >= 2 * KIND_N / 16, `twice: ${steps}`);
});

test("a one-level call charges a typed array the elements it takes, and one that takes none one call", async () => {
    const low = [];
    for (const [kind, v] of Object.entries(TYPED)) {
        for (const [op, rate] of [["Object.keys(v)", 8], ["Object.values(v)", 4], ["Object.entries(v)", 4], ["Object.assign({}, v)", 4], ["Object.assign([], v)", 4], ["await Promise.all(v)", 8], ["await Promise.allSettled(v)", 4], ["[...v]", 1], ["({ ...v })", 1], ["Array.of(...v)", 1]]) {
            const { steps, error } = await chargeOf(op, v);
            assert.equal(error, null, `${op} of ${kind}: ${error}`);
            if (steps < KIND_N / rate) low.push(`${op} of ${kind}: ${steps} of ${KIND_N / rate}`);
        }
        // Kept whole: nothing of it is read.
        for (const op of ["Array.of(v)", "[].concat(v)", "new Array(v)", "new Object(v)"]) assert.ok((await chargeOf(op, v)).steps < 10, `${op} of ${kind}`);
        // Never reaches the host: the script did not build it.
        for (const op of ["Array.from(v)", "new Set(v)", "new Map(v)", "new WeakSet(v)", "new WeakMap(v)"]) assert.match(String((await chargeOf(op, v)).error?.message), /an iterable the script did not build/, `${op} of ${kind}`);
    }
    assert.deepEqual(low, []);
});

test("an ArrayBuffer and a DataView have no elements a host call lists, and are charged one part", async () => {
    for (const v of [new ArrayBuffer(KIND_N), new DataView(new ArrayBuffer(KIND_N))])
        for (const [op, out] of [["JSON.stringify(v)", "{}"], ["Object.keys(v).length", 0], ["Object.entries(v).length", 0], ["JSON.stringify([v])", "[{}]"]]) {
            const r = await spend(`return ${op};`, { globals: { v } });
            assert.equal(r.value, out, op);
            assert.ok(r.steps < 20, `${op}: ${r.steps}`);
        }
});

test("a typed array whose own names hide its length is counted by its elements", async () => {
    const v = Object.defineProperty(new Uint8Array(KIND_N), "length", { value: 1 });
    const { steps, error } = await spendOn(v, "JSON.stringify(v); return 1;");
    assert.equal(error, null, String(error));
    assert.ok(steps >= KIND_N / 16, `${steps} steps`);
});

test("a script that returns a typed array over the size a host call may walk is still answered", async () => {
    // pin: a returned value is not charged by the element. It is serialised once, after the script has ended, so no loop
    // repeats it, and `formatReadonlyExec` cuts the text to OUTPUT_CAP.exec before the model reads it. A host call can be
    // repeated in a loop, so there the elements are charged and the walk's size limit applies.
    const v = new Uint8Array(5_000_001);
    const back = await spend("return v;", { globals: { v } });
    assert.equal(back.error, null, String(back.error));
    assert.equal(back.value.length, 5_000_001);
    assert.equal((await spend("JSON.stringify(v); return 1;", { globals: { v } })).error?.name, "ResourceStop");
});

// --- a value written as JSON, whatever kind of object it is ---

const WRITES = ["JSON.stringify(v)", "JSON.stringify([v])", "console.log(v)"];
class Held { constructor(data) { this.data = data; } }
/** As `chargeOf`, on the value itself: a global is cloned, which drops a Set's own names and an instance's class. */
const chargeOn = async (op, v) => {
    const none = await spendOn(v, "return 1;"), one = await spendOn(v, `${op}; return 1;`);
    return { steps: one.steps - none.steps, error: one.error };
};

test("a call that writes JSON charges the own names of every kind of object, as a plain object's", async () => {
    const plain = named({}), low = [];
    const kinds = { set: named(new Set([1])), map: named(new Map([[1, 2]])), instance: named(new Held(1)), typed: named(new Uint8Array(4)), regexp: named(/a/), buffer: named(new ArrayBuffer(8)), error: named(new Error("e")) };
    for (const op of WRITES) {
        const owed = (await chargeOn(op, plain)).steps;
        assert.ok(owed >= KIND_N / 8, `${op} of a plain object: ${owed}`);
        for (const [kind, v] of Object.entries(kinds)) { const { steps } = await chargeOn(op, v); if (steps < owed) low.push(`${op} of ${kind}: ${steps} of ${owed}`); }
    }
    assert.deepEqual(low, []);
});

test("a value held by a Set, a Map, an instance or a typed array is walked at the size it is written at", async () => {
    let shared = [1]; for (let i = 0; i < 14; i++) shared = [shared, shared];
    let past = [1]; for (let i = 0; i < 40; i++) past = [past, past];
    for (const make of [() => new Held(0), () => new Set(), () => new Map(), () => new Uint8Array(2)]) for (const op of WRITES) {
        const owed = (await chargeOn(op, { data: shared })).steps, { steps, error } = await chargeOn(op, Object.assign(make(), { data: shared }));
        assert.equal(error, null, `${op}: ${error}`);
        assert.ok(steps >= owed, `${op}: ${steps} of ${owed}`);
    }
    // Past what one value may expand to, it is refused, handed over or returned.
    for (const js of ["JSON.stringify(v); return 1;", "return v;"]) assert.equal((await spendOn(new Held(past), js)).error?.name, "ResourceStop", js);
});

test("an object that leads back to itself costs what is read before the cycle, unless a toJSON on the way answers for it", async () => {
    const state = Array.from({ length: KIND_N }, (_, i) => i);
    const back = new Held(1); back.fiber = { node: back, state };
    const { steps } = await chargeOn("console.log(v)", back);
    assert.ok(steps < 50, `${steps} steps`);
    class Answers extends Held { toJSON() { return state; } }
    const own = new Answers(1); own.fiber = { node: own, state };
    assert.ok((await chargeOn("console.log(v)", own)).steps >= KIND_N / 16);
});

test("a cycle before a large sibling: what the consumer reads after it is charged, and what it never reads is not", async () => {
    const big = Array.from({ length: KIND_N }, (_, i) => i), at = async (op, v) => (await chargeOn(op, v)).steps;
    const held = () => { const v = new Held(0); v.data = v; v.big = big; return v; };
    const list = () => { const v = []; v.push(v, big); return v; };
    const inner = () => { const o = {}; o.self = o; return [o, big]; };
    // stringify throws at the cycle, whatever the value is.
    for (const make of [held, list, inner]) { const r = await chargeOn("JSON.stringify(v)", make()); assert.equal(r.error?.name, "TypeError", make.name); assert.ok(r.steps < 50, `${make.name}: ${r.steps}`); }
    // A print goes on to `String(v)`: an array is joined whole, an object is its name.
    assert.ok(await at("console.log(v)", held()) < 50);
    for (const make of [list, inner]) assert.ok(await at("console.log(v)", make()) >= KIND_N / 16, make.name);
    // stringify reads no member of a Set or a Map, so a cycle among them ends nothing: their own names come after it.
    for (const v of [new Set(), new Map()]) { v.add ? v.add(v) : v.set(v, v); v.big = big; for (const op of WRITES) assert.ok(await at(op, v) >= KIND_N / 16, op); }
    // One that stringify has already left has no say in a later cycle: stringify throws there.
    const after = new Held(0); after.s = new Set([1]); after.self = after; after.big = big;
    const r = await chargeOn("JSON.stringify(v)", after);
    assert.equal(r.error?.name, "TypeError"); assert.ok(r.steps < 50, `${r.steps}`);
});

test("a call inside another's replacer is charged for its own text, and leaves the outer one's charge as it was", async () => {
    const text = "x".repeat(KIND_N * 8);
    class Answers { toJSON() { return text; } }
    // The outer walk has charged a text as long as the one the inner call writes: neither pays for the other.
    const v = { long: text, inner: new Answers() };
    const nested = "JSON.stringify(v.long, (k, x) => { JSON.stringify(v.inner); return x; })";
    const alone = (await chargeOn("JSON.stringify(v.long, (k, x) => x)", v)).steps;
    const { steps, error } = await chargeOn(nested, v);
    assert.equal(error, null, String(error));
    assert.ok(steps - alone >= text.length / 64, `${steps} against ${alone}`);
    assert.ok(steps - alone < 1.5 * text.length / 64, `${steps} against ${alone}`);
});

test("what the page's own code hands over to be written is charged once it is written", async () => {
    const text = "x".repeat(KIND_N * 8);
    class Answers { toJSON() { return text; } }
    const got = Object.defineProperty({}, "got", { enumerable: true, get: () => text });
    for (const v of [new Answers(), got, [new Answers()], { a: got }]) for (const op of WRITES) {
        const { steps, error } = await chargeOn(op, v);
        assert.equal(error, null, String(error));
        assert.ok(steps >= text.length / 64, `${op}: ${steps}`);
    }
});

test("an own toJSON asks where a script can write one; on another kind of object its text is charged", async () => {
    const text = "x".repeat(KIND_N * 8);
    for (const make of [() => ({}), () => [], () => Object.create(null)]) for (const js of [...WRITES.map((op) => `${op}; return 1;`), "return v;"]) {
        const { error } = await spendOn(Object.assign(make(), { toJSON: () => 1 }), js);
        assert.ok(error instanceof NotInDialect, `${js}: ${error}`);
    }
    for (const make of [() => new Set(), () => new Map(), () => new Uint8Array(2), () => new Held(1)]) for (const op of WRITES) {
        const { steps, error } = await chargeOn(op, Object.assign(make(), { toJSON: () => text }));
        assert.equal(error, null, String(error));
        assert.ok(steps >= text.length / 64, `${op}: ${steps}`);
    }
});

test("a returned value is judged by all its own names", async () => {
    let past = [1]; for (let i = 0; i < 40; i++) past = [past, past];
    assert.equal((await spendOn(Object.assign(new Uint8Array(4), { past }), "return v;")).error?.constructor.name, "ResourceStop");
});

test("a value that reaches the worker or an isolated script carries no getter and no prototype", async () => {
    const text = "x".repeat(KIND_N);
    class Answers { toJSON() { return text; } }
    const got = Object.defineProperty({}, "got", { enumerable: true, get: () => text });
    // The worker's copy: the instance is a plain object, and what the getter answered is data the walk sees.
    const none = await spend('return JSON.stringify(v);', { globals: { v: new Answers() } });
    assert.equal(none.value, "{}", String(none.error));
    const seen = await spend("JSON.stringify(v); return 1;", { globals: { v: got } });
    assert.ok(seen.steps >= KIND_N / 64, `${seen.steps}`);
    assert.equal((await spend("return v.toJSON === undefined;", { globals: { v: new Answers() } })).value, true);
    // An isolated script is given a kept name as a copy, and neither has one.
    for (const v of [new Answers(), got, [new Answers()], { a: got }]) assert.equal(takeCopy(v, 1 << 20).why, "kind");
});

test("a value that leads back to itself is written with a replacer that changes nothing, and answers as without it", async () => {
    const seen = [], host = JSON.stringify, loop = { big: [1, 2] }; loop.self = loop;
    const under = async (js, v) => {
        seen.length = 0;
        JSON.stringify = function (...a) { seen.push(typeof a[1]); return host.apply(this, a); };
        try { return await spendOn(v, js); } finally { JSON.stringify = host; }
    };
    for (const v of [loop, [loop], [[1, 2], loop]]) {
        const { value, error } = await under("let e = 0; try { JSON.stringify(v); } catch (x) { e = x.name; } return e;", v);
        assert.equal(error, null, String(error)); assert.equal(value, "TypeError"); assert.deepEqual(seen, ["function"]);
        assert.equal((await under("console.log(v); return 1;", v)).error, null); assert.deepEqual(seen, ["function"]);
    }
    // One that holds no cycle is written as the script wrote the call, and a Set's members are not read: its text is the host's.
    assert.equal((await under("return JSON.stringify(v, null, 1);", { a: [1] })).value, host({ a: [1] }, null, 1)); assert.deepEqual(seen, ["object"]);
    const set = new Set(), holds = { a: 1, set }; set.add(holds);
    assert.equal((await under("return JSON.stringify(v, null, 1);", holds)).value, host(holds, null, 1));
    // The script's own replacer stays the one that is used, and may leave the cycle out.
    assert.equal((await under('return JSON.stringify(v, ["big"]);', loop)).value, host(loop, ["big"]));
    assert.equal((await under('return JSON.stringify(v, (k, x) => k === "self" ? 0 : x);', loop)).value, '{"big":[1,2],"self":0}');
    // What the callers write after the script has ended goes the same way.
    seen.length = 0; JSON.stringify = function (...a) { seen.push(typeof a[1]); return host.apply(this, a); };
    try { assert.equal(formatReadonlyExec(loop, []).result, "[object Object]"); } finally { JSON.stringify = host; }
    assert.ok(seen.includes("function") && !seen.includes("undefined"), seen.join());
});

test("a replacer that may leave a cycle out does not end the charge at it", async () => {
    const v = {}; v.self = v; v.big = Array.from({ length: KIND_N }, (_, i) => i);
    for (const op of ['JSON.stringify(v, ["big"])', 'JSON.stringify(v, (k, x) => k === "self" ? 0 : x)']) {
        const { steps, error } = await chargeOn(op, v);
        assert.equal(error, null, String(error));
        assert.ok(steps >= KIND_N / 16, `${op}: ${steps}`);
    }
});

test("writing a value as JSON is priced without running its getters", async () => {
    let ran = 0;
    for (const base of [new Set([1]), new Held(1), new Uint8Array(4)]) {
        const v = Object.defineProperty(base, "got", { enumerable: true, get() { ran++; return 1; } });
        assert.equal((await spendOn(v, "return JSON.stringify(v).length > 0;")).error, null);
    }
    assert.equal(ran, 3);   // the host's own read, once each
});

test("the text of a typed array is charged its elements, and a Map taken apart its pairs", async () => {
    for (const [kind, v] of Object.entries(TYPED)) { const { steps, error } = await chargeOn("v.toString()", v); assert.equal(error, null, `${kind}: ${error}`); assert.ok(steps >= KIND_N / 16, `${kind}: ${steps}`); }
    for (const op of ["const [a] = v", "const [...a] = v"]) { const { steps, error } = await chargeOn(op, KINDS.map); assert.equal(error, null, `${op}: ${error}`); assert.ok(steps >= KIND_N / 8, `${op}: ${steps}`); }
});

// --- a raised charge, attacked ---

const REPRICED = ["Array(900000)", "new Array(900000)", "Object.assign({}, objData)", "Object.entries(objData)", "Promise.allSettled(numsData)", "numsData.entries()", "[1].forEach(() => { const [a, ...b] = numsData; })", "new Set(numsData)", "console.log(text)"];

test("a script cannot catch the stop, nor run anything after it", async () => {
    for (const op of REPRICED) {
        const js = `const text = "ab".repeat(400000); let n = 0; while (n >= 0) { n++; try { ${op}; } catch (e) { n = -5; } finally { n = n < 0 ? -5 : n; } } return "went on";`;
        const r = await spend(js, { stepBudget: 60_000 });
        assert.ok(r.error instanceof ResourceStop, `${op}: ${r.error ?? r.value}`);
    }
});

test("the same value handed over many times in one call is charged each time", async () => {
    const once = await spend("Object.assign({}, objData); return 1;"), four = await spend("Object.assign({}, objData, objData, objData, objData); return 1;");
    assert.ok(four.steps > 3.9 * once.steps, `${four.steps} against ${once.steps}`);
    const spread = await spend("[...numsData, ...numsData]; return 1;");
    assert.ok(spread.steps >= 2 * DATA.numsData.length, String(spread.steps));
});

test("the charge runs no getter of its source, and a Proxy that hides its keys from it is charged for what comes back", async () => {
    let ran = 0;
    const got = { get a() { ran++; return 1; } };
    let asked = 0;
    const all = Array.from({ length: 80_000 }, (_, i) => "k" + i);
    const liar = new Proxy({}, { ownKeys: () => (asked++ === 0 ? [] : all), getOwnPropertyDescriptor: () => ({ value: 1, enumerable: true, configurable: true }) });
    const page = { dereference: async () => ({ got, liar }) };
    const meter = newCellMeter();
    await evalReadonly(`const v = (await ml.dereference("@tool:a1b2c3d")).got; Object.keys(v); return 1;`, null, page, undefined, { realm: "worker", meter });
    assert.equal(ran, 0, "listing the names ran the getter");
    await evalReadonly(`const v = (await ml.dereference("@tool:a1b2c3d")).liar; return Object.keys(v).length;`, null, page, undefined, { realm: "worker", meter });
    assert.ok(asked >= 1);
    assert.ok(meter.steps.used >= all.length / 128, `${meter.steps.used} steps for ${all.length} names`);
});

test("Array(n) is refused, thrown or built as before, whatever n is", async () => {
    assert.ok((await spend("return Array(1000000000).length;")).error instanceof ResourceStop);
    for (const n of ["-1", "1.5", "0 / 0"]) assert.ok((await spend(`return Array(${n}).length;`)).error instanceof RangeError, n);
    assert.equal((await spend("return Array(3).length;")).value, 3);
    assert.equal((await spend('return Array("5").length;')).value, 1);
    assert.equal((await spend("return Object.entries({ a: 1 })[0][1];")).value, 1);
});

test("an object read by name is charged by its members, however small the call", async () => {
    const r = await spend("Object.entries(objData); return 1;");
    assert.ok(r.steps >= Object.keys(DATA.objData).length / HOST_NAMED_ELEMENTS_PER_STEP, String(r.steps));
});

test("a table method is charged by the cells it builds, a row that takes none counting as one", async () => {
    const v = 'const v = (await ml.dereference("@tool:a1b2c3d")).table; ';
    const none = (await spend(`${v}return 1;`)).steps, rows = 150_000, columns = 5;
    for (const [op, cells] of [["v.copy()", rows * columns], ["v.records()", rows * columns], ['v.select(["a", "b"])', rows * 2], ["v.select([])", rows], ['v.col("a")', rows]]) {
        const r = await spend(`${v}${op}; return 1;`);
        assert.equal(r.error, null, op);
        assert.ok(r.steps - none >= Math.floor(cells / HOST_HASH_ELEMENTS_PER_STEP), `${op}: ${r.steps - none} steps for ${cells} cells`);
    }
    const looped = await spend(`${v}let n = 0; while (n >= 0) { n++; try { v.copy(); } catch (e) {} }`, { stepBudget: 60_000 });
    assert.ok(looped.error instanceof ResourceStop && looped.steps >= 60_000, String(looped.error));
});

// --- what a receiver is, remembered ---

test("the remembered kind is the object's own, whatever is done to it afterwards", () => {
    const made = { set: new Set([1]), map: new Map([[1, 2]]), date: new Date(0), regexp: /a/g, string: new String("ab") };
    for (const [kind, o] of Object.entries(made)) {
        assert.equal(kindOf(o), kind);
        for (const proto of [Set.prototype, Map.prototype, Date.prototype, RegExp.prototype, String.prototype, null]) {
            Object.setPrototypeOf(o, proto);
            Object.defineProperty(o, Symbol.toStringTag, { value: "Map", configurable: true });
            assert.equal(kindOf(o), kind, `${kind} given another prototype`);
        }
    }
    // The other way round: an object asked while plain, then dressed as each class, is still none of them.
    for (const C of [Set, Map, Date, RegExp, String]) {
        const o = {};
        assert.equal(isSet(o) || isMap(o) || isStringObject(o) || isRegExpObject(o), false);
        Object.setPrototypeOf(o, C.prototype);
        assert.equal(isSet(o) || isMap(o) || isStringObject(o) || isRegExpObject(o), false, `dressed as ${C.name}`);
        assert.ok(![ "set", "map", "date", "regexp", "string" ].includes(kindOf(o)), `dressed as ${C.name}`);
    }
});

test("a Proxy around a Set is no Set, before and after the Set was asked, and none of its traps run for the brand", () => {
    const traps = new Proxy({}, { get(_t, name) { return () => { throw new Error(`trap ${String(name)} ran`); }; } });
    const s = new Set([1]);
    assert.equal(isSet(new Proxy(s, traps)), false);
    assert.equal(isSet(s), true);
    assert.equal(isSet(new Proxy(s, traps)), false);
});

test("an answer reached with the stack used up is not remembered", async () => {
    // Where a real stack ends moves with the machine, so the Map test's own accessor throws what an exhausted stack throws.
    const size = Object.getOwnPropertyDescriptor(Map.prototype, "size");
    let out = false, policy;
    Object.defineProperty(Map.prototype, "size", { ...size, get() { if (out) throw new RangeError("Maximum call stack size exceeded"); return size.get.call(this); } });
    try { policy = await import("../src/readonly-exec/policy.ts?own-map-size"); } finally { Object.defineProperty(Map.prototype, "size", size); }
    const m = new Map();
    out = true;
    assert.equal(policy.isMap(m), false);
    out = false;
    assert.equal(policy.isMap(m), true);
});

test("an indentation is written too: a JSON text with one is charged by its length", async () => {
    let deep = [1]; for (let i = 0; i < 600; i++) deep = [deep];
    const length = JSON.stringify(deep, null, 10).length;
    for (const op of ["JSON.stringify(v, null, 10)", 'JSON.stringify(v, null, "          ")']) {
        const { steps, error } = await chargeOn(op, deep);
        assert.equal(error, null, String(error));
        assert.ok(steps >= length / 64, `${op}: ${steps} for ${length} characters`);
    }
});

test("a cycle under a number or a boolean object ends no charge, and a function's toJSON is charged by its text", async () => {
    const big = Array.from({ length: KIND_N }, (_, i) => i), text = "x".repeat(KIND_N * 8);
    for (const make of [() => Object(1), () => Object(true)]) {
        const v = { n: make() }; v.n.self = v.n; v.big = big;
        const { steps, error } = await chargeOn("JSON.stringify(v)", v);
        assert.equal(error, null, String(error));
        assert.ok(steps >= KIND_N / 16, `${steps}`);
        // One that throws at the end is charged by the walk alone: no text is written that could be charged after it.
        v.last = 1n;
        const thrown = await chargeOn("try { JSON.stringify(v); } catch (e) {} const done = 1", v);
        assert.equal(thrown.error, null, String(thrown.error));
        assert.ok(thrown.steps >= KIND_N / 16, `${thrown.steps}`);
    }
    const { steps, error } = await chargeOn("JSON.stringify(v)", { f: Object.assign(() => 1, { toJSON: () => text }) });
    assert.equal(error, null, String(error));
    assert.ok(steps >= text.length / 64, `${steps}`);
});

test("an indentation is charged before the call, so one that throws at the end has paid for it", async () => {
    let deep = [1]; for (let i = 0; i < 600; i++) deep = [deep];
    const v = [deep, 1n], owed = JSON.stringify(deep, null, 10).length / 64;
    for (const gap of ["10", "99", '"          "', '"a long word, cut to ten"']) {
        const { steps, error } = await chargeOn(`try { JSON.stringify(v, null, ${gap}); } catch (e) {} const done = 1`, v);
        assert.equal(error, null, String(error));
        assert.ok(steps >= owed, `${gap}: ${steps} of ${owed}`);
    }
    // None is written for what the host takes as no indentation.
    for (const gap of ["0", "-1", '""', "null", "true"]) assert.ok((await chargeOn(`try { JSON.stringify(v, null, ${gap}); } catch (e) {} const done = 1`, v)).steps < 200, gap);
    // One whole text past the character bound is stopped before it is built.
    let wide = Array.from({ length: 20_000 }, () => 1); for (let i = 0; i < 600; i++) wide = [wide];
    assert.equal((await chargeOn("JSON.stringify(v, null, 10)", wide)).error?.constructor.name, "ResourceStop");
});

test("text is charged once: a string's by the walk before the call, a number's digits when they are written", async () => {
    const digits = Array.from({ length: KIND_N }, (_, i) => i + 0.123456789012), words = ["x".repeat(KIND_N * 16)];
    for (const op of WRITES) {
        const n = await chargeOn(op, digits), w = await chargeOn(op, words);
        assert.ok(n.steps >= JSON.stringify(digits).length / 64, `${op}: ${n.steps}`);
        assert.ok(w.steps >= KIND_N / 4 && w.steps < KIND_N / 4 * 1.2, `${op}: ${w.steps}`);
    }
});

test("an object that says it is a number, and is none, is walked", async () => {
    const v = { [Symbol.toStringTag]: "Number", big: Array.from({ length: KIND_N }, (_, i) => i) };
    Object.setPrototypeOf(v, Number.prototype);
    for (const op of WRITES) assert.ok((await chargeOn(op, v)).steps >= KIND_N / 16, op);
});

test("a key name is written text too: charged before the call, so one that throws at the end has paid for it", async () => {
    const o = { ["k".repeat(KIND_N * 16)]: 1 }, list = Array.from({ length: 10 }, () => o), owed = JSON.stringify(list).length / 64;
    for (const [js, v] of [["JSON.stringify(v)", list], ["console.log(v)", list], ["try { JSON.stringify(v); } catch (e) {} const done = 1", [...list, 1n]]]) {
        const { steps, error } = await chargeOn(js, v);
        assert.equal(error, null, String(error));
        assert.ok(steps >= owed && steps < owed * 1.2, `${js}: ${steps} of ${owed}`);
    }
});
