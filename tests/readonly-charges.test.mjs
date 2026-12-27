// readonly-charges.test.mjs — what one call of the read-only exec dialect is charged against what it costs (docs/dev/readonly-exec.md,
// "Halting"): every data operation, listed once in tests/fixtures/dialect-ops.mjs and timed by notebooks/readonly/op-cost-bench.mjs,
// must charge enough steps that a whole budget of it stays under the target. Steps are counted here, never timed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPS, DATA, NOT_TIMED, opsMl } from "./fixtures/dialect-ops.mjs";

const { evalReadonly } = await import("../src/readonly-exec.ts");
const { newCellMeter } = await import("../src/readonly-exec/evaluator.ts");
const { METHODS_BY_KIND, SAFE_CONSTRUCTORS, CALLABLE_ROOTS, kindOf, isSet, isMap, isStringObject, isRegExpObject } = await import("../src/readonly-exec/policy.ts");
const { STEP_BUDGET, ResourceStop, HOST_NAMED_ELEMENTS_PER_STEP, HOST_HASH_ELEMENTS_PER_STEP } = await import("../src/readonly-exec/limits.ts");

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
