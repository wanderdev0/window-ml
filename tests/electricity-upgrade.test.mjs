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

for (const part of ["records", "rates", "priced", "bench", "forecast", "settings"])
    test(`UPGRADE: ${part} for flat and two-rate prices are what the old code gave`, () => {
        assert.ok(Object.keys(before[part]).length > 0, "the fixture holds figures");
        assert.deepEqual(now[part], before[part]);
    });
