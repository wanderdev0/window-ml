// electricity-dynamic.test.mjs — a dynamic (hourly spot) price, from the settings to the per-period record
// (docs/spec/DYNAMIC_ELECTRICITY.md, sections 2, 3, 4 and 6): the mode and its "auto" default, the VAT bound, the
// contract clock, the split at period boundaries, each hour priced at its own P(h), an unknown hour left unpriced, and
// the attribution's cap. Every price is an invented figure.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    contractTz, deviceTz, dynamicPerKwh, electricityMode, electricityPriceSet, hourCuts, MAX_LICENSE_CHARS, parseSpot, rateAt,
    spotAttribution, vatPercent, vatValid, SPOT_UNIT,
} from "../src/spend/electricity-price.ts";
import { attribute, hasDynamicPart, pricePeriods, priceShare } from "../src/spend/energy.ts";

const Q = 15 * 60_000, H = 60 * 60_000;
const close = (got, want, msg) => assert.ok(Math.abs(got - want) <= 1e-12, `${msg}: ${got} vs ${want}`);

/** A feed body of `n` quarters from UTC ms `start`, the i-th priced `priceOf(i)` per MWh. */
const body = (start, n, priceOf = () => 100, license = "CC BY 4.0 (invented test body)") => JSON.stringify({
    license_info: license, unix_seconds: Array.from({ length: n }, (_, i) => (start + i * Q) / 1000),
    price: Array.from({ length: n }, (_, i) => priceOf(i)), unit: SPOT_UNIT,
});

// A zone with clock changes, chosen for its dates only. The DST rows need it to be NOT this device's zone, so the
// contract clock is what decides the hours.
const TZ = "America/New_York";
const OFF_DEVICE = deviceTz() !== TZ;
const SPRING_DAY = Date.UTC(2026, 2, 8, 5);    // 2026-03-08 00:00 EST; 02:00 does not exist
const AUTUMN_DAY = Date.UTC(2026, 10, 1, 4);   // 2026-11-01 00:00 EDT; 01:00 happens twice

/** A dynamic price as a call records it. */
const dyn = (over = {}) => ({ perKwh: null, currency: "EUR", dynamic: { zone: "ZZ", tz: TZ, granularity: "1h", addersPerKwh: 0.1, vat: 0.2, spot: "a".repeat(64), ...over } });
/** A spot lookup over one parsed body. */
const spotOf = (text, sha = "b".repeat(64)) => (tz) => { const series = parseSpot(text, tz); return "refused" in series ? null : { sha, series }; };
/** A share whose pieces are `[t, J, aboveJ]`. */
const share = (at) => ({ J: at.reduce((a, [, J]) => a + J, 0), aboveJ: 0, tailJ: 0, scopes: {}, bases: new Set(["gpu"]), ms: 0, at });

// --- the mode, and "a price is set" ---

test("mode: a config without the key, or 'auto', derives two-rate from an off-peak price and flat otherwise, as before", () => {
    assert.equal(electricityMode({}), "flat");
    assert.equal(electricityMode({ electricityOffPeakPerKwh: 0.2 }), "two-rate");
    assert.equal(electricityMode({ electricityMode: "auto", electricityOffPeakPerKwh: 0 }), "flat");
    assert.equal(electricityMode({ electricityMode: "auto", electricityOffPeakPerKwh: 0.2 }), "two-rate");
    assert.equal(electricityMode({ electricityMode: "bogus", electricityOffPeakPerKwh: 0.2 }), "two-rate", "an unknown word reads as auto");
    for (const m of ["flat", "two-rate", "dynamic"]) assert.equal(electricityMode({ electricityMode: m, electricityOffPeakPerKwh: 0.2 }), m);
    assert.equal(electricityMode(null), "flat");
});

test("a price is set: in dynamic mode when the zone is named, whatever the flat price; otherwise a flat price above 0", () => {
    assert.equal(electricityPriceSet({ electricityMode: "dynamic", electricityZone: "ZZ", electricityPerKwh: 0 }), true, "adders and VAT of 0 are values");
    assert.equal(electricityPriceSet({ electricityMode: "dynamic", electricityZone: "  ", electricityPerKwh: 0.3 }), false, "no zone: not set, even with a flat price");
    assert.equal(electricityPriceSet({ electricityMode: "dynamic" }), false);
    assert.equal(electricityPriceSet({ electricityMode: "flat", electricityZone: "ZZ", electricityPerKwh: 0 }), false, "a zone does not price a flat contract");
    assert.equal(electricityPriceSet({ electricityPerKwh: 0.3 }), true, "a config without the mode key prices exactly as before");
});

// --- the VAT bound: a fraction, 0 <= vat < 1 ---

test("VAT: 0 and 0.99 are fractions; 1, 37 (a percent stored as is), a negative and NaN are refused", () => {
    for (const v of [0, 0.2, 0.99]) assert.equal(vatValid(v), true, String(v));
    for (const v of [1, 37, -0.1, NaN, Infinity, "0.2", null, undefined]) assert.equal(vatValid(v), false, String(v));
});

test("adders that are not a finite number price nothing; a finite one, negative included, prices", () => {
    const series = parseSpot(body(Date.UTC(2026, 5, 10, 14), 4, () => 100), "UTC"), h = Date.UTC(2026, 5, 10, 14);
    // null would price as adders of 0 and "5" as 0.1 + "5" = "0.15": only the guard refuses them; NaN and the infinities
    // are refused by the result's own check too.
    for (const a of [NaN, Infinity, -Infinity, null, undefined, "5"]) assert.equal(dynamicPerKwh(series, h, a, 0), null, String(a));
    close(dynamicPerKwh(series, h, -0.02, 0), 0.08, "a negative adder is a value");
});

test("VAT: a refused value prices nothing, every hour of it, and a valid one prices at (1 + vat)(spot + adders)", () => {
    const text = body(Date.UTC(2026, 5, 10, 14), 4, () => 100);   // 0.10 per kWh
    const at = [[Date.UTC(2026, 5, 10, 14, 30), 3.6e6, 0]];      // 1 kWh
    for (const vat of [1, 37, -0.5, NaN]) {
        const p = pricePeriods(share(at), [[0, dyn({ vat })]], spotOf(text));
        assert.equal(p.cost, null, `vat ${vat} prices nothing`);
        close(p.unpricedJ, 3.6e6, `vat ${vat}: the energy is kept, unpriced`);
    }
    for (const [vat, want] of [[0, 0.2], [0.99, 1.99 * 0.2]]) close(pricePeriods(share(at), [[0, dyn({ vat })]], spotOf(text)).cost, want, `vat ${vat}`);
});

test("VAT: the Settings field shows the stored fraction as a percent, and a stored value out of range as it is", () => {
    assert.equal(vatPercent(0.37), "37");
    assert.equal(vatPercent(0.07), "7");
    assert.equal(vatPercent(0), "");
    assert.equal(vatPercent(NaN), "");
    assert.equal(vatPercent(1.5), "150", "the person sees what is refused");
});

// --- the contract clock ---

test("contract clock: empty is this device's zone; a set zone is kept as written, an unknown one too, never swapped for the device's", () => {
    assert.equal(contractTz({}), deviceTz());
    assert.equal(contractTz({ electricityTz: "  " }), deviceTz());
    assert.equal(contractTz({ electricityTz: " Asia/Kolkata " }), "Asia/Kolkata");
    assert.equal(contractTz({ electricityTz: "Not/AZone" }), "Not/AZone");
});

test("contract clock: an unknown zone prices nothing (bad-zone), and its energy is unpriced, not priced on the device's clock", () => {
    assert.deepEqual(parseSpot(body(Date.UTC(2026, 5, 10, 14), 4), "Not/AZone"), { refused: "bad-zone" });
    const at = [[Date.UTC(2026, 5, 10, 14, 30), 3.6e6, 0]];
    const p = pricePeriods(share(at), [[0, dyn({ tz: "Not/AZone" })]], spotOf(body(Date.UTC(2026, 5, 10, 14), 4)));
    assert.equal(p.cost, null);
    assert.deepEqual(p.periods, {}, "no period: the zone's clock is unknown");
    close(p.unpricedJ, 3.6e6, "the energy stays, unpriced");
});

test("contract clock, a 23-hour day not on this device's clock: 01:xx and 03:xx are adjacent hours, each its own price", { skip: !OFF_DEVICE && "this device is in the test's zone" }, () => {
    const one = SPRING_DAY + H, three = SPRING_DAY + 2 * H;   // 01:00 EST, then 03:00 EDT one real hour later
    const text = body(one, 8, (i) => (i < 4 ? 100 : 300));
    const p = pricePeriods(share([[one + 30 * 60_000, 3.6e6, 0], [three + 30 * 60_000, 3.6e6, 0]]), [[0, dyn({ addersPerKwh: 0, vat: 0 })]], spotOf(text));
    assert.deepEqual(Object.keys(p.periods).map(Number), [one, three]);
    close(p.periods[one].perKwh, 0.1, "01:00");
    close(p.periods[three].perKwh, 0.3, "03:00");
    assert.deepEqual(hourCuts(TZ)(one + 50 * 60_000, three + 10 * 60_000), [three], "one cut between them, at 03:00 EDT");
});

test("contract clock, a 25-hour day not on this device's clock: the repeated 01:00 is two periods with two prices", { skip: !OFF_DEVICE && "this device is in the test's zone" }, () => {
    const first = AUTUMN_DAY + H, second = AUTUMN_DAY + 2 * H;   // 01:00 EDT, then 01:00 EST
    const text = body(first, 8, (i) => (i < 4 ? 100 : -40));
    const p = pricePeriods(share([[first + 60_000, 3.6e6, 0], [second + 60_000, 3.6e6, 0]]), [[0, dyn({ addersPerKwh: 0, vat: 0 })]], spotOf(text));
    assert.deepEqual(Object.keys(p.periods).map(Number), [first, second]);
    close(p.cost, 0.1 - 0.04, "a negative hour pays back");
});

// --- the split at a period boundary ---

/** One interval, 10:59:50 to 11:00:10 UTC, at 100 W, wholly one session's. */
function straddling() {
    const from = Date.UTC(2026, 5, 10, 14, 59, 50), to = from + 20_000;
    const iv = { from, to, J: { gpu: 2000 }, gpuBy: null, place: null };
    return { from, to, ivs: [iv], spans: [{ from: from - 1000, to: to + 1000, session: "s", model: "m" }] };
}

test("split: an interval straddling an hour is split by time, each part at its midpoint; its energy sums to the whole", () => {
    const { from, ivs, spans } = straddling();
    const cut = Date.UTC(2026, 5, 10, 15);
    const at = attribute(ivs, spans, { cuts: hourCuts(TZ) }).sessions.get("s").at;
    assert.equal(at.length, 2);
    assert.deepEqual(at.map(([t]) => t), [(from + cut) / 2, (cut + from + 20_000) / 2]);
    close(at[0][1] + at[1][1], 2000, "the parts sum to the whole");
    close(at[0][1], 1000, "10 s of 20 s");
});

test("split: each part is priced at its own hour, so a sign change across the boundary is not one sign for the whole", () => {
    const { ivs, spans } = straddling();
    const text = body(Date.UTC(2026, 5, 10, 14), 8, (i) => (i < 4 ? 200 : -200));
    const s = attribute(ivs, spans, { cuts: hourCuts(TZ) }).sessions.get("s");
    const p = pricePeriods(s, [[0, dyn({ addersPerKwh: 0, vat: 0 })]], spotOf(text));
    close(p.cost, (1000 / 3.6e6) * 0.2 + (1000 / 3.6e6) * -0.2, "half at +0.20, half at -0.20");
});

test("split: without cuts a share is exactly what it was, piece for piece (a flat or two-rate price is not split)", () => {
    const { ivs, spans } = straddling();
    const before = attribute(ivs, spans).sessions.get("s");
    assert.deepEqual(attribute(ivs, spans, { cuts: () => [] }).sessions.get("s").at, before.at);
    assert.equal(before.at.length, 1);
    assert.equal(priceShare(before, { perKwh: 0.3, currency: "EUR" }).cost, (2000 / 3.6e6) * 0.3);
});

// --- each hour at its own price ---

test("an hour the body does not cover is unpriced: energy only, not zero, not the neighbour's price", () => {
    const h = Date.UTC(2026, 5, 10, 14);
    const p = pricePeriods(share([[h + 60_000, 3.6e6, 0], [h + H + 60_000, 7.2e6, 0]]), [[0, dyn()]], spotOf(body(h, 4)));
    close(p.periods[h].perKwh, 1.2 * (0.1 + 0.1), "the covered hour");
    assert.equal(p.periods[h + H].perKwh, null);
    assert.equal(p.periods[h + H].spot, null);
    close(p.unpricedJ, 7.2e6, "the uncovered hour's energy");
    close(p.cost, 1.2 * 0.2, "the cost is the priced hour's only");
    assert.equal(hasDynamicPart(p), true);
    assert.equal(hasDynamicPart(pricePeriods(share([[h + H + 60_000, 1, 0]]), [[0, dyn()]], spotOf(body(h, 4)))), false, "nothing priced: no dynamic part");
});

test("a zero price prices as zero and a negative one as negative: a share is not 'no price' because of them", () => {
    const h = Date.UTC(2026, 5, 10, 14);
    for (const [mwh, want] of [[0, 0], [-300, -0.3]]) {
        const p = pricePeriods(share([[h + 60_000, 3.6e6, 0]]), [[0, dyn({ addersPerKwh: 0, vat: 0 })]], spotOf(body(h, 4, () => mwh)));
        assert.notEqual(p.cost, null);
        close(p.cost, want, `spot ${mwh} per MWh`);
    }
});

test("an hour priced before keeps its price and its body's hash; an hour left unpriced takes the newer body's", () => {
    const h = Date.UTC(2026, 5, 10, 14);
    const at = share([[h + 60_000, 3.6e6, 0], [h + H + 60_000, 3.6e6, 0]]);
    const first = pricePeriods(at, [[0, dyn()]], spotOf(body(h, 4, () => 100), "1".repeat(64)));
    const later = pricePeriods(at, [[0, dyn()]], spotOf(body(h, 8, () => 500), "2".repeat(64)), first.periods);
    assert.deepEqual([later.periods[h].perKwh, later.periods[h].spot], [first.periods[h].perKwh, "1".repeat(64)], "the priced hour is frozen");
    close(later.periods[h + H].perKwh, 1.2 * (0.5 + 0.1), "the unpriced hour takes the newer body");
    assert.equal(later.periods[h + H].spot, "2".repeat(64));
    assert.equal(later.unpricedJ, 0);
});

test("parameters changing mid-session: each hour uses the latest call that started at or before its start, and names them", () => {
    const h = Date.UTC(2026, 5, 10, 14);
    const prices = [[h - 1000, dyn({ addersPerKwh: 0.1, vat: 0.2 })], [h + H + 10 * 60_000, dyn({ addersPerKwh: 0.3, vat: 0 })]];
    const p = pricePeriods(share([[h + 60_000, 3.6e6, 0], [h + H + 50 * 60_000, 3.6e6, 0], [h + 2 * H + 60_000, 3.6e6, 0]]), prices, spotOf(body(h, 12)));
    assert.deepEqual([p.periods[h].addersPerKwh, p.periods[h].vat], [0.1, 0.2]);
    assert.deepEqual([p.periods[h + H].addersPerKwh, p.periods[h + H].vat], [0.1, 0.2], "a call at 15:10 does not reprice the hour that began at 15:00");
    assert.deepEqual([p.periods[h + 2 * H].addersPerKwh, p.periods[h + 2 * H].vat], [0.3, 0]);
    close(p.cost, 1.2 * 0.2 + 1.2 * 0.2 + 0.4, "each hour at its own parameters");
});

test("a session that switched from flat to dynamic: the flat part at its rate, the dynamic hours at theirs, summed", () => {
    const h = Date.UTC(2026, 5, 10, 14);
    const prices = [[h - 10 * H, { perKwh: 0.5, currency: "EUR" }], [h + H, dyn({ addersPerKwh: 0, vat: 0 })]];
    const p = pricePeriods(share([[h + 60_000, 3.6e6, 0], [h + H + 60_000, 3.6e6, 0]]), prices, spotOf(body(h, 8)));
    assert.deepEqual(Object.keys(p.periods).map(Number), [h + H], "only the dynamic hour is a period");
    close(p.cost, 0.5 + 0.1, "flat 1 kWh at 0.50 plus 1 kWh at 0.10");
});

test("rateAt answers null for a dynamic price: its recorded perKwh is never used to price energy", () => {
    assert.equal(rateAt({ ...dyn(), perKwh: 0.3 }, Date.UTC(2026, 5, 10, 14)), null);
    assert.equal(priceShare(share([[0, 3.6e6, 0]]), { ...dyn(), perKwh: 0.3 }).cost, null);
});

// --- the attribution ---

test("attribution: the feed's licence string after the fixed words; the fallback when it stated none", () => {
    assert.equal(spotAttribution("CC BY 4.0 (invented)"), "Hourly spot prices: CC BY 4.0 (invented)");
    for (const none of ["", "   ", null, undefined]) assert.equal(spotAttribution(none), "Hourly spot prices from the day-ahead feed your box serves; the feed stated no licence.");
});

test("attribution: a licence string over the cap is cut to MAX_LICENSE_CHARS characters, never mid-character", () => {
    assert.equal(MAX_LICENSE_CHARS, 200);
    const prefix = "Hourly spot prices: ";
    assert.equal(spotAttribution("x".repeat(200)), prefix + "x".repeat(200), "exactly at the cap is whole");
    assert.equal(spotAttribution("x".repeat(201)), prefix + "x".repeat(200));
    const shown = spotAttribution("🔌".repeat(300)).slice(prefix.length);
    assert.equal([...shown].length, 200);
    assert.ok([...shown].every((c) => c === "🔌"), "no half of a surrogate pair");
});
