// function-surface-cost.mjs — the inputs of function-surface-cost.ipynb: each cloud model's recent past runs, re-priced at
// the price service's newest snapshot by the bench's own pricer, so the notebook never re-implements a price join.
//
//     USE_ENV=1 node --import tsx notebooks/bench/function-surface-cost.mjs <out.json> <scores.sqlite>...
//
// Reads recorded runs and prices only; it calls no model. The newest 20 runs of each model are kept (what the dry run
// averages when a task has no past run; `repeats` counts both halves of the sweep), each with its tokens and its cost, and the model's rates with the snapshot's time.

import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { latestPrices, pastRuns, repriced, RECENT } from "../../tests/e2e/bench/spend-predict.mjs";
import { resolveBackendFromEnv } from "../../tests/e2e/run-once.mjs";
import spec from "../../tests/e2e/bench/specs/function-surface.bench.ts";

const [out, ...files] = process.argv.slice(2);
const def = spec.default ?? spec;
const prices = await latestPrices((await resolveBackendFromEnv())?.priceSnapshotUrl ?? "");
if (!prices) throw new Error("no price snapshot: is PRICE_SNAPSHOT_URL set?");
/** A model the snapshot has no price for, and the one whose rates stand in: price lists put Gemini 4 Helium at Hydrogen's. */
const STAND_IN = { "litellm.google/gemini-4-helium": "litellm.google/gemini-4-hydrogen" };
const priceOf = (m) => { const p = prices.priceOf(m); return p.none && STAND_IN[m] ? prices.priceOf(STAND_IN[m]) : p; };
const history = pastRuns(files.map((f) => new DatabaseSync(f, { readOnly: true })));
const sum = (r, k) => r.calls.reduce((a, c) => a + (c.usage[k] ?? 0), 0);
const models = def.dimensions.model.map((model) => {
    const own = history.filter((r) => r.model === model);
    const exact = own.some((r) => !r.approx) ? own.filter((r) => !r.approx) : own;
    const runs = exact.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, RECENT);
    const p = priceOf(model);
    return { model, past: own.length, rates: p.rates ?? null, basis: p.basis ?? null, offPeak: p.offPeak ?? null, standIn: prices.priceOf(model).none ? STAND_IN[model] ?? null : null,
        runs: runs.map((r) => ({ at: r.at, task: r.task, calls: r.calls.length, prompt: sum(r, "promptTokens"), cached: sum(r, "cachedTokens"), completion: sum(r, "completionTokens"), cost: repriced(r, priceOf).cost })) };
});
writeFileSync(out, JSON.stringify({ pricesAt: prices.at, tasks: def.tasks.map((t) => t.id), arms: def.dimensions.functionSurface.length, repeats: 2 * def.repeats, models }, null, 2) + "\n");
