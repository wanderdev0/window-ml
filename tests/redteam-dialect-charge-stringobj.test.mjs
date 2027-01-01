// redteam-dialect-charge-stringobj.test.mjs — a String object is a string the read-only dialect hands to host calls
// (`new String(t)`, `ml.dereference`'s text): what a host reads out of one must be charged like the primitive, so a whole
// budget of any one operation stays under the stated target (docs/dev/readonly-exec.md, "Halting"). Steps are counted
// here, never timed; the owed figures come from the measured CPU cost of one call of the same operation on the same text.

import { test } from "node:test";
import assert from "node:assert/strict";

const { evalReadonly } = await import("../src/readonly-exec.ts");
const { newCellMeter } = await import("../src/readonly-exec/evaluator.ts");
const { STEP_BUDGET, ResourceStop } = await import("../src/readonly-exec/limits.ts");

/** Seconds of CPU a whole budget of any one operation may take on the machine that was measured. */
const TARGET_SECONDS = 10;
const ml = { dereference: async () => ({}) };
const CHARS = 900_000;
const TEXT = "abcdefgh ".repeat(CHARS / 9);
const globals = { s: new String(TEXT), t: TEXT };

/** Microseconds one call took on the measured machine (M-series laptop, CPU time, best of three, 2026-12-27). */
const COSTS = {
  "Object.assign({}, s)": 98_500,
  "Promise.all(s)": 120_900,
  "Promise.allSettled(s)": 300_000,
  "Object.keys(s)": 58_100,
  "Object.values(s)": 85_900,
  "Object.entries(s)": 183_800,
  "Object.keys(t)": 69_000,
  "Object.values(t)": 98_400,
};
/** The steps one call must be charged for a whole budget of it to stay under the target. */
const owed = (us) => Math.ceil(us * STEP_BUDGET / (TARGET_SECONDS * 1e6));

const loop = (op, n) => `let i = 0; while (i < ${n}) { i++; ${op}; } return 1;`;
async function steps(js, stepBudget = 500 * STEP_BUDGET) {
    const meter = newCellMeter();
    let error = null;
    try { await evalReadonly(js, null, ml, undefined, { realm: "worker", globals, meter, stepBudget }); } catch (e) { error = e; }
    return { steps: meter.steps?.used, error };
}
/** Steps one call of `op` is charged: a loop of three less a loop of none, over three. */
async function perCall(op) {
    const none = await steps(loop(op, 0)), three = await steps(loop(op, 3));
    assert.equal(none.error, null, String(none.error));
    assert.equal(three.error, null, String(three.error));
    return (three.steps - none.steps) / 3;
}

// --- what a host reads out of a String object is charged ---

test("a whole budget of a one-level read of a String object stays under the target", async () => {
    const dear = [];
    for (const [op, us] of Object.entries(COSTS)) {
        const charged = await perCall(op);
        if (charged < owed(us)) dear.push(`${op}: charged ${charged} steps a call, ${owed(us)} owed (cost ${us} us)`);
    }
    assert.deepEqual(dear, []);
});

test("a loop that reads a String object with Object.assign or Promise.all is stopped by the budget, not run for hours", async () => {
    // 900,000 own index properties read and written by the host (Object.assign) or iterated into a promise each
    // (Promise.all): about 0.1 s of CPU a call on the measured machine. A budget of 5,000 steps is far above what the
    // loop's own code spends for two calls and far below what two calls owe.
    for (const op of ["Object.assign({}, s)", "await Promise.all(s)"]) {
        const r = await steps(`let n = 0; while (n < 2) { n++; ${op}; } return n;`, 5_000);
        assert.ok(r.error instanceof ResourceStop, `${op}: the loop finished: ${r.error ?? r.steps + " steps"}`);
    }
});
