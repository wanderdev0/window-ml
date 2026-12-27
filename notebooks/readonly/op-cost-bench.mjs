// op-cost-bench.mjs — CPU time and steps of one call of every data operation of the read-only exec dialect
// (tests/fixtures/dialect-ops.mjs), as JSON for op-cost.ipynb and tests/fixtures/dialect-op-costs.json.
//
//     node --import tsx notebooks/readonly/op-cost-bench.mjs [--root <another checkout>] [--only 'a|b'] [--part 0/4] > out.json
//
// `--root` times that checkout's evaluator with this checkout's list. CPU time, not wall time: the machine is shared.

import { OPS, DATA, opsMl } from "../../tests/fixtures/dialect-ops.mjs";

const flag = (name) => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
const root = flag("--root") ?? new URL("../..", import.meta.url).pathname;
const only = flag("--only")?.split("|");
const [part, parts] = (flag("--part") ?? "0/1").split("/").map(Number);
const { evalReadonly } = await import(`${root}/src/readonly-exec.ts`);
const { STEP_BUDGET } = await import(`${root}/src/readonly-exec/limits.ts`);
const { newCellMeter } = await import(`${root}/src/readonly-exec/evaluator.ts`);
const ml = opsMl((await import(`${root}/src/table/table-data.ts`)).asTable, (await import(`${root}/src/ml/embedding.ts`)).Embedding);

/** Run `op` n times after its setup: CPU microseconds and steps, whole. */
async function run({ setup, op }, n) {
    const meter = newCellMeter();
    const c = process.cpuUsage();
    await evalReadonly(`${setup} let i = 0; while (i < ${n}) { i++; ${op}; } return 1;`, null, ml, undefined, { realm: "worker", stepBudget: 500 * STEP_BUDGET, globals: DATA, meter });
    const d = process.cpuUsage(c);
    return { us: d.user + d.system, steps: meter.steps.used };
}

/** The cheapest of three runs: a busy machine only ever adds to one. */
async function best(o, n, first) {
    let b = first ?? await run(o, n);
    for (let k = 0; k < 2; k++) { const r = await run(o, n); if (r.us < b.us) b = r; }
    return b;
}

const rows = [];
for (const [i, o] of OPS.entries()) {
    if (i % parts !== part) continue;
    if (only && !only.includes(o.name)) continue;
    try {
        await run(o, 1);
        const base = await best(o, 0);
        // Four times as many until a fifth of a second is the operation's own: one call can be lost in the set-up's noise. An
        // operation charged so much that the raised budget ends first is timed at the last count that fitted.
        let n = 4, many = await run(o, n);
        while (many.us - base.us < 200_000 && n < 300_000 && (many.steps - base.steps) * 4 < 400 * STEP_BUDGET) many = await run(o, n *= 4);
        many = await best(o, n, many);
        const us = Math.max(0, many.us - base.us) / n, steps = (many.steps - base.steps) / n;
        rows.push({ name: o.name, us: +us.toPrecision(4), steps: +steps.toFixed(2), budgetSeconds: +(us / steps * STEP_BUDGET / 1e6).toPrecision(3) });
    } catch (e) { rows.push({ name: o.name, error: String(e.message).slice(0, 160) }); }
}
console.log(JSON.stringify({ node: process.version, budget: STEP_BUDGET, rows }, null, 2));
