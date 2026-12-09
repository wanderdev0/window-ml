// The spot parser and P(h) of src/spend/electricity-price.ts (docs/spec/DYNAMIC_ELECTRICITY.md, sections 2, 5, 10 and
// 11): the hourly mean of exactly four quarters, hours keyed by UTC start instant so a clock-change day has 23 or 25,
// the one divide by 1000, the unit checked never guessed, the size and point caps, and every price an invented figure.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSpot, dynamicPerKwh, hourStart, MAX_SPOT_BODY_BYTES, MAX_SPOT_POINTS, SPOT_UNIT } from "../src/spend/electricity-price.ts";

// A zone with clock changes, chosen for its dates only; nothing here is anyone's contract.
const TZ = "America/New_York";
const Q = 15 * 60_000, H = 60 * 60_000;
const close = (got, want, msg) => assert.ok(Math.abs(got - want) <= 1e-12, `${msg}: ${got} vs ${want}`);

/** A feed body of `n` quarters from UTC ms `start`, the i-th priced `priceOf(i)` per MWh. */
const body = (start, n, priceOf = (i) => 40 + i, extra = {}) => JSON.stringify({
    license_info: "CC BY 4.0 (invented test body)",
    unix_seconds: Array.from({ length: n }, (_, i) => (start + i * Q) / 1000),
    price: Array.from({ length: n }, (_, i) => priceOf(i)),
    unit: SPOT_UNIT,
    ...extra,
});

// Local midnights in TZ: a 24-hour day, the 23-hour spring day and the 25-hour autumn day.
const PLAIN_DAY = Date.UTC(2026, 5, 10, 4);    // 2026-06-10 00:00 EDT
const SPRING_DAY = Date.UTC(2026, 2, 8, 5);    // 2026-03-08 00:00 EST, clocks go forward at 02:00
const AUTUMN_DAY = Date.UTC(2026, 10, 1, 4);   // 2026-11-01 00:00 EDT, clocks go back at 02:00

// --- the hourly mean ---

test("spot(h) is the unweighted mean of the hour's four quarters, per kWh: the feed's per-MWh values divided by 1000 once", () => {
    const quarters = [100, 120, 80, 60];
    const s = parseSpot(body(PLAIN_DAY, 4, (i) => quarters[i]), TZ);
    assert.ok(!("refused" in s));
    assert.deepEqual([...s.perKwh.keys()], [PLAIN_DAY]);
    close(s.perKwh.get(PLAIN_DAY), 0.09, "mean of 100, 120, 80 and 60 per MWh");
});

test("a missing quarter makes the hour unknown, never a mean of three; the hours either side stay known", () => {
    const text = JSON.parse(body(PLAIN_DAY, 12));
    text.unix_seconds.splice(5, 1);
    text.price.splice(5, 1);
    const s = parseSpot(JSON.stringify(text), TZ);
    assert.deepEqual([...s.perKwh.keys()], [PLAIN_DAY, PLAIN_DAY + 2 * H]);
    assert.equal(dynamicPerKwh(s, PLAIN_DAY + H, 0, 0), null);
});

test("an hour missing its LAST quarter is unknown too: every one of the four is checked", () => {
    const text = JSON.parse(body(PLAIN_DAY, 8));
    text.unix_seconds.splice(3, 1);
    text.price.splice(3, 1);
    assert.deepEqual([...parseSpot(JSON.stringify(text), TZ).perKwh.keys()], [PLAIN_DAY + H]);
});

test("an hour whose quarters start mid-hour is unknown: only an hour starting at local minute 0 is a period", () => {
    const s = parseSpot(body(PLAIN_DAY + Q, 8), TZ);
    assert.deepEqual([...s.perKwh.keys()], [PLAIN_DAY + H]);
});

// --- days of 23 and 25 hours ---

test("a 96-point day parses to 24 hourly periods", () => {
    assert.equal(parseSpot(body(PLAIN_DAY, 96), TZ).perKwh.size, 24);
});

test("a 92-point day (clocks forward) parses to 23 hourly periods, each keyed by its UTC start instant", () => {
    const s = parseSpot(body(SPRING_DAY, 92), TZ);
    assert.equal(s.perKwh.size, 23);
    const keys = [...s.perKwh.keys()];
    assert.ok(keys.every((k, i) => k === SPRING_DAY + i * H), "the keys are 23 consecutive hours by instant");
});

test("a 100-point day (clocks back) parses to 25 periods, the repeated local hour as two keys with their own prices", () => {
    const s = parseSpot(body(AUTUMN_DAY, 100), TZ);
    assert.equal(s.perKwh.size, 25);
    const label = (t) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(new Date(t));
    const ones = [...s.perKwh.keys()].filter((k) => label(k) === "01");
    assert.equal(ones.length, 2, "local 01:00 occurs twice");
    assert.equal(ones[1] - ones[0], H);
    assert.notEqual(s.perKwh.get(ones[0]), s.perKwh.get(ones[1]));
});

test("in a zone with a half-hour offset an hour starts where the LOCAL minute is 0, not the UTC one", () => {
    const start = Date.UTC(2026, 5, 10, 18, 30);   // 00:00 in Asia/Kolkata (+05:30)
    const s = parseSpot(body(start, 8), "Asia/Kolkata");
    assert.deepEqual([...s.perKwh.keys()], [start, start + H]);
    assert.equal(hourStart(start + 40 * 60_000, "Asia/Kolkata"), start);
});

// --- outside the body ---

test("a period outside the body's unix_seconds is unpriced, never extrapolated and never the last known value", () => {
    const s = parseSpot(body(PLAIN_DAY, 96), TZ);
    assert.equal(dynamicPerKwh(s, PLAIN_DAY - H, 0.1, 0.2), null, "the hour before");
    assert.equal(dynamicPerKwh(s, PLAIN_DAY + 24 * H, 0.1, 0.2), null, "the hour after (tomorrow not yet published)");
    assert.equal(s.from, PLAIN_DAY);
    assert.equal(s.to, PLAIN_DAY + 24 * H);
});

// --- P(h) ---

test("P(h) = (1 + vat) · (spot(h) + adders)", () => {
    const s = parseSpot(body(PLAIN_DAY, 4, () => 90), TZ);
    close(dynamicPerKwh(s, PLAIN_DAY, 0.1, 0.2), 1.2 * (0.09 + 0.1), "P");
});

test("a negative and a zero P are prices, not 'no price'", () => {
    const neg = parseSpot(body(PLAIN_DAY, 4, () => -150), TZ);
    close(dynamicPerKwh(neg, PLAIN_DAY, 0.05, 0.25), 1.25 * (-0.15 + 0.05), "negative P");
    const zero = parseSpot(body(PLAIN_DAY, 4, () => -50), TZ);
    assert.equal(dynamicPerKwh(zero, PLAIN_DAY, 0.05, 0), 0);
});

// --- bounds: a body that breaks one prices nothing ---

test("a body whose unit is not the expected one prices nothing; the unit is never guessed", () => {
    for (const unit of ["EUR / kWh", "EUR/MWh", "USD / MWh", "", undefined, 1000])
        assert.deepEqual(parseSpot(body(PLAIN_DAY, 4, undefined, { unit }), TZ), { refused: "bad-unit" }, String(unit));
});

test("a body over MAX_SPOT_BODY_BYTES prices nothing; one at the cap parses", () => {
    const base = body(PLAIN_DAY, 4);
    const pad = (n) => base.slice(0, -1) + ',"x":"' + "a".repeat(n) + '"}';
    const atCap = pad(0);
    const fill = MAX_SPOT_BODY_BYTES - new TextEncoder().encode(atCap).length;
    assert.equal(new TextEncoder().encode(pad(fill)).length, MAX_SPOT_BODY_BYTES);
    assert.ok(!("refused" in parseSpot(pad(fill), TZ)));
    assert.deepEqual(parseSpot(pad(fill + 1), TZ), { refused: "too-large" });
    assert.deepEqual(parseSpot(new TextEncoder().encode(pad(fill + 1)), TZ), { refused: "too-large" }, "as bytes");
});

test("the size cap counts BYTES, not characters: a string under the cap in characters but over it in UTF-8 prices nothing", () => {
    const base = body(PLAIN_DAY, 4);
    const pad = (n) => base.slice(0, -1) + ',"x":"' + "é".repeat(n) + '"}';
    const n = Math.ceil((MAX_SPOT_BODY_BYTES - pad(0).length) / 2) + 1;
    assert.ok(pad(n).length <= MAX_SPOT_BODY_BYTES && new TextEncoder().encode(pad(n)).length > MAX_SPOT_BODY_BYTES);
    assert.deepEqual(parseSpot(pad(n), TZ), { refused: "too-large" });
});

test("a body of more than MAX_SPOT_POINTS points prices nothing; one of exactly that many parses", () => {
    assert.ok(!("refused" in parseSpot(body(PLAIN_DAY, MAX_SPOT_POINTS), TZ)));
    assert.deepEqual(parseSpot(body(PLAIN_DAY, MAX_SPOT_POINTS + 1), TZ), { refused: "too-many-points" });
});

test("a price that is not a finite number prices nothing: null, a string, or an exponent past the double range", () => {
    for (const bad of ["null", '"90"', "1e999"]) {
        const text = body(PLAIN_DAY, 4).replace(/"price":\[\d+/, `"price":[${bad}`);
        assert.deepEqual(parseSpot(text, TZ), { refused: "not-finite" }, bad);
    }
});

test("a point off the quarter grid prices nothing", () => {
    const text = JSON.parse(body(PLAIN_DAY, 4));
    text.unix_seconds[2] += 7 * 60;
    assert.deepEqual(parseSpot(JSON.stringify(text), TZ), { refused: "misaligned" });
    text.unix_seconds[2] = text.unix_seconds[1] + 0.5;
    assert.deepEqual(parseSpot(JSON.stringify(text), TZ), { refused: "misaligned" });
});

test("a duplicate point prices nothing, even with the same price", () => {
    const text = JSON.parse(body(PLAIN_DAY, 4));
    text.unix_seconds.push(text.unix_seconds[0]);
    text.price.push(text.price[0]);
    assert.deepEqual(parseSpot(JSON.stringify(text), TZ), { refused: "duplicate" });
});

test("a body that is not the feed's shape prices nothing", () => {
    assert.deepEqual(parseSpot("not json", TZ), { refused: "not-json" });
    assert.deepEqual(parseSpot("[]", TZ), { refused: "bad-shape" });
    assert.deepEqual(parseSpot("null", TZ), { refused: "bad-shape" });
    assert.deepEqual(parseSpot(body(PLAIN_DAY, 4, undefined, { price: [1, 2] }), TZ), { refused: "bad-shape" }, "lengths differ");
});

test("a contract zone this runtime does not know prices nothing, never the device's clock", () => {
    assert.deepEqual(parseSpot(body(PLAIN_DAY, 4), "Not/AZone"), { refused: "bad-zone" });
    assert.equal(hourStart(PLAIN_DAY, "Not/AZone"), null);
});

test("the licence string is kept as text, and a body without one parses with an empty licence", () => {
    assert.equal(parseSpot(body(PLAIN_DAY, 4), TZ).license, "CC BY 4.0 (invented test body)");
    assert.equal(parseSpot(body(PLAIN_DAY, 4, undefined, { license_info: { html: "<b>x</b>" } }), TZ).license, "");
});
