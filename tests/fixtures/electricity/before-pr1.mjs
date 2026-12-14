// before-pr1.mjs — the flat and two-rate figures the code before electricity-price.ts produced, recomputed by today's
// code: the per-call price records (electricityForCall), rateAt, priceShare over shares, the bench's runEnergy over a box
// log crossing an off-peak boundary, its energyForecast and priceFromSettings. `before-pr1.json` is `figures()` run
// ONCE on the unchanged tree (TZ=UTC); tests/electricity-upgrade.test.mjs asserts today's code gives the same. Every
// figure is invented.
//   TZ=UTC node --import tsx -e 'import("./tests/fixtures/electricity/before-pr1.mjs").then(async (m) => console.log(JSON.stringify(await m.figures(), null, 2)))'
import path from "node:path";
import os from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { priceShare } from "../../../src/spend/energy.ts";
import { rateAt } from "../../../src/spend/electricity-price.js";
import { electricityForCall } from "../../../src/sw/sw-prices.ts";
import { runEnergy } from "../../e2e/bench/electricity.mjs";
import { energyForecast, priceFromSettings } from "../../e2e/bench/spend-predict.mjs";
import { openBoxLog, logFrames } from "../../e2e/bench/box-stream.mjs";

// A Monday; 23:00 UTC is the off-peak start of the two-rate tariff below.
const BOUNDARY = Date.UTC(2026, 9, 5, 23, 0);
const prices = {
    flat: { perKwh: 0.27, currency: "EUR" },
    twoRateUtc: { perKwh: 0.31, currency: "EUR", rate: "normal", tariff: { normalPerKwh: 0.31, offPeakPerKwh: 0.12, offPeakHours: "23-7", offPeakWeekends: false, tz: "UTC" } },
    twoRateZone: { perKwh: 0.31, currency: "EUR", rate: "normal", tariff: { normalPerKwh: 0.31, offPeakPerKwh: 0.12, offPeakHours: "19-7", offPeakWeekends: true, tz: "America/New_York" } },
    wrapless: { perKwh: 0.31, currency: "EUR", rate: "normal", tariff: { normalPerKwh: 0.31, offPeakPerKwh: 0.12, offPeakHours: "1-6", offPeakWeekends: false, tz: "UTC" } },
    zeroFlat: { perKwh: 0, currency: "EUR" },
    none: null,
};

/** Every figure, as plain JSON-able data. */
export async function figures() {
    // The per-call records and the runner's settings take the DEVICE's clock and zone, so the figures hold only on UTC.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone !== "UTC" && zone !== "Etc/UTC") throw new Error(`figures() needs TZ=UTC, not ${zone}`);
    // The per-call records the worker wrote (TokenUsage.electricity), from settings, at a normal and an off-peak moment.
    const configs = {
        flat: { electricityPerKwh: 0.27, electricityCurrency: "eur" },
        twoRate: { electricityPerKwh: 0.31, electricityCurrency: "EUR", electricityOffPeakPerKwh: 0.12, electricityOffPeakHours: "23-7", electricityOffPeakWeekends: false },
        unset: {},
        zero: { electricityPerKwh: 0 },
    };
    const records = {};
    for (const [k, c] of Object.entries(configs))
        for (const [w, at] of [["normal", BOUNDARY - 60_000], ["offPeak", BOUNDARY + 60_000]])
            records[`${k}@${w}`] = electricityForCall(c, new Date(at)) ?? null;

    // Shares as attribute() makes them: pieces [t, J, aboveJ] either side of the boundary.
    const shares = {
        acrossBoundary: { aboveJ: 2.4e6, at: [[BOUNDARY - 10_000, 1.8e6, 1.2e6], [BOUNDARY + 10_000, 1.8e6, 1.2e6]] },
        noRest: { aboveJ: null, at: [[BOUNDARY - 5_000, 7.2e5, null], [BOUNDARY + 5_000, 3.6e5, null]] },
        negativeAbove: { aboveJ: 0, at: [[BOUNDARY - 5_000, 3.6e5, -1e5]] },
        weekend: { aboveJ: 1e6, at: [[Date.UTC(2026, 9, 3, 12), 3.6e6, 1e6]] },
    };
    const priced = {};
    for (const [s, share] of Object.entries(shares))
        for (const [p, price] of Object.entries(prices)) priced[`${s}|${p}`] = priceShare(share, price);
    const rates = {};
    for (const [p, price] of Object.entries(prices))
        for (const t of [BOUNDARY - 1, BOUNDARY, Date.UTC(2026, 9, 3, 12), Date.UTC(2026, 9, 6, 0, 30)]) rates[`${p}@${t}`] = rateAt(price, t);

    // The bench's runEnergy over a box log whose generation crosses the boundary (the test file's profile).
    const gpu = (...w) => ({ supported_gpus: w.map((x) => ({ power: { draw_mw: x * 1000, limit_mw: 600_000 } })) });
    const profile = (t) => (t >= 60_000 && t <= 64_000 ? 450 : t > 64_000 && t <= 70_000 ? 150 : 50);
    const t0 = BOUNDARY - 62_000;
    const dir = mkdtempSync(path.join(os.tmpdir(), "elec-before-"));
    const db = await openBoxLog(path.join(dir, "box.sqlite"));
    const runs = Object.keys(prices).map((p, i) => ({ run: String(i).repeat(32), price: prices[p], name: p }));
    const frames = Array.from({ length: 121 }, (_, i) => [t0 + i * 1000, { v: 1, kind: "sample", info: { compute: gpu(profile(i * 1000)) } }]);
    runs.forEach((r, i) => frames.push([t0 + 64_000 + i, { v: 1, kind: "gen.end", model: "m", timings: { prompt_ms: 1000, eval_ms: 3000 }, hint: { session: `wml-${r.run}` } }]));
    logFrames(db, frames.map(([at, frame]) => ({ frame, at, serverAt: at, box: "box1" })));
    const bench = Object.fromEntries([...runEnergy(db, runs.map(({ run, price }) => ({ run, price })))].map(([run, e]) => [runs.find((r) => r.run === run).name, e]));
    db.close();
    rmSync(dir, { recursive: true, force: true });

    // energyForecast: the rest of a sweep priced at now's rate (the known wrong PR 2 repairs), at a normal and an off-peak now.
    const pred = [{ Wh: 3.5, basis: "item" }, { Wh: 1.25, basis: "model" }, null, { Wh: 2, basis: "task" }];
    const forecast = {};
    for (const [p, price] of Object.entries(prices))
        for (const [w, now] of [["normal", BOUNDARY - 60_000], ["offPeak", BOUNDARY + 60_000]])
            forecast[`${p}@${w}`] = energyForecast(pred, { stateOf: (i) => (i === 3 ? "done" : "todo"), spentOf: (i) => (i === 0 ? { Wh: 0.5 } : null), modelOf: (i) => (i % 2 ? "b" : "a"), price, now });
    const settings = {};
    for (const [k, b] of Object.entries({ flat: { electricityPerKwh: 0.27 }, twoRate: { electricityPerKwh: 0.31, electricityOffPeakPerKwh: 0.12, electricityOffPeakHours: "23-7" }, unset: {} }))
        settings[k] = priceFromSettings(b);

    return { records, rates, priced, bench, forecast, settings };
}
