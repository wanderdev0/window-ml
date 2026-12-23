// UPGRADE (docs/spec/DYNAMIC_ELECTRICITY.md, section 7): flat and two-rate prices give the figures the code before
// electricity-price.ts gave. tests/fixtures/electricity/before-pr1.json is what that code produced, captured on its
// unchanged tree; this recomputes the same inputs with today's code and asserts every figure is the same, to the bit:
// the per-call price records the worker wrote, the rate at a moment, a share's cost, the bench's runEnergy and its
// energyForecast. The bench reads these through tests/e2e/bench/, so a change here is a change to its pages.
process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const before = JSON.parse(readFileSync(new URL("./fixtures/electricity/before-pr1.json", import.meta.url), "utf8"));

// --- the same figures as before ---

const { figures } = await import("./fixtures/electricity/before-pr1.mjs");
const now = JSON.parse(JSON.stringify(await figures()));

for (const part of ["records", "rates", "priced", "bench", "settings"])
    test(`UPGRADE: ${part} for flat and two-rate prices are what the old code gave`, () => {
        assert.ok(Object.keys(before[part]).length > 0, "the fixture holds figures");
        assert.deepEqual(now[part], before[part]);
    });

// The forecast is not a record: PR 2 repaired the two-rate one (the old code priced the rest of a sweep wholly at now's
// rate), as ruled. A flat forecast is what it was, to the bit; a two-rate one keeps every energy figure and now prices
// by period on the forecast's clock, which these inputs give no pace for, so it has no cost.
test("UPGRADE: a flat, zero or unset forecast is what the old code gave; a two-rate one keeps its energy and drops the now's-rate cost", () => {
    const keys = Object.keys(before.forecast);
    assert.ok(keys.length >= 8);
    for (const k of keys) {
        // The prices with a tariff (before-pr1.mjs): every other one, flat, 0 or none, is unchanged.
        if (!/^(twoRateUtc|twoRateZone|wrapless)@/.test(k)) { assert.deepEqual(now.forecast[k], before.forecast[k], k); continue; }
        const energyOnly = (f) => ({ ...f, remainingCost: null, perKwh: null, paced: false, pace: null, unpricedWh: null,
            models: Object.fromEntries(Object.entries(f.models).map(([m, v]) => [m, { ...v, remainingCost: null, unpricedWh: null }])) });
        assert.ok(before.forecast[k].remainingCost > 0, `${k}: the old code priced it at now's rate`);
        assert.deepEqual(now.forecast[k], energyOnly(before.forecast[k]), k);
    }
});
