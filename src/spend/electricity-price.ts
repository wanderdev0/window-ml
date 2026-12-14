// electricity-price.ts — the one place energy becomes money: the rate in effect at an instant (flat, two-rate, or an
// hourly dynamic price), the parser of the day-ahead spot body the dynamic price is read from, and P(h). Every caller
// that turns joules or watt-hours into a cost imports from here; no other file holds the formula
// (docs/spec/DYNAMIC_ELECTRICITY.md). Pure: it imports no chrome, no worker and no storage.

import type { ElectricityPrice } from "../contract";

/** The largest spot body read, in bytes: a larger one prices nothing and is not stored (DYNAMIC_ELECTRICITY.md, 10). */
export const MAX_SPOT_BODY_BYTES = 256 * 1024;

/** The most points one spot body may hold (a few days of quarters): a longer array prices nothing. */
export const MAX_SPOT_POINTS = 1000;

/** The price service's source holding the day-ahead spot body (the feed's JSON, unparsed). */
export const SPOT_SOURCE = "energy_charts_dayahead";

/** The only unit the spot parser accepts; any other prices nothing, and the unit is never guessed. */
export const SPOT_UNIT = "EUR / MWh";

/** The longest feed licence string shown; a longer one is cut to this many characters. */
export const MAX_LICENSE_CHARS = 200;

/** The ways a call's electricity can be priced; "auto" (the default, and a config without the setting) derives
 *  two-rate or flat from the off-peak price, as before the setting existed. */
export const ELECTRICITY_MODES = ["auto", "flat", "two-rate", "dynamic"] as const;

/** An `electricityMode` setting. */
export type ElectricityMode = (typeof ELECTRICITY_MODES)[number];

/** A quarter of an hour, in milliseconds: the spacing of the feed's points. */
const QUARTER_MS = 15 * 60_000;

/** One hour, in milliseconds. */
const HOUR_MS = 60 * 60_000;

/** A parsed spot body: each KNOWN hour's spot price per kWh, keyed by the hour's UTC-ms start instant, the span the
 * body covers (`[from, to)`, UTC ms), and the feed's licence string as outside text. An hour missing from `perKwh` is
 * unknown, whether a quarter of it was absent or it lies outside the span. */
export interface SpotSeries { perKwh: Map<number, number>; from: number; to: number; license: string }

/** Why a spot body priced nothing: a short slug, for the housekeeping line. */
export type SpotRefusal = "too-large" | "not-json" | "bad-shape" | "bad-unit" | "too-many-points" | "not-finite"
    | "misaligned" | "duplicate" | "bad-zone";

/** One minute formatter per zone; a zone this runtime does not know is held as null. */
const minuteFormat = new Map<string, Intl.DateTimeFormat | null>(); // state: cache

/** The local minute of the hour of `t` on `tz`'s clock, or null when `tz` is not a zone this runtime knows. */
function localMinute(t: number, tz: string): number | null {
    if (!minuteFormat.has(tz)) {
        try {
            minuteFormat.set(tz, new Intl.DateTimeFormat("en-US", { timeZone: tz, minute: "numeric" }));
        } catch {
            minuteFormat.set(tz, null);
        }
    }
    const parts = minuteFormat.get(tz)?.formatToParts(new Date(t));
    const m = Number(parts?.find((p) => p.type === "minute")?.value);
    return parts && Number.isInteger(m) ? m : null;
}

/**
 * Parses a day-ahead spot body (the feed's JSON: `unix_seconds`, `price`, `unit`, `license_info`) into hourly spot
 * prices per kWh on the contract's clock `tz`. Each hour is the unweighted mean of exactly its four quarters; an hour
 * with a quarter missing is left out (unknown), never a mean of three. Hours are keyed by UTC-ms start instant, so a
 * clock-change day has 23 or 25 of them. Per-MWh values are divided by 1000 here and nowhere else. A body over
 * `MAX_SPOT_BODY_BYTES` or `MAX_SPOT_POINTS`, with another unit, a non-finite price, a point off the quarter grid or a
 * duplicate point prices nothing: the answer is `{ refused }`.
 */
export function parseSpot(body: Uint8Array | string, tz: string): SpotSeries | { refused: SpotRefusal } {
    const size = typeof body === "string" ? new TextEncoder().encode(body).length : body.byteLength;
    if (size > MAX_SPOT_BODY_BYTES) return { refused: "too-large" };
    let doc: unknown;
    try {
        doc = JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body));
    } catch {
        return { refused: "not-json" };
    }
    if (!doc || typeof doc !== "object") return { refused: "bad-shape" };
    const { unix_seconds: secs, price, unit, license_info: license } = doc as Record<string, unknown>;
    if (!Array.isArray(secs) || !Array.isArray(price) || secs.length !== price.length) return { refused: "bad-shape" };
    if (unit !== SPOT_UNIT) return { refused: "bad-unit" };
    if (secs.length > MAX_SPOT_POINTS) return { refused: "too-many-points" };
    if (localMinute(0, tz) == null) return { refused: "bad-zone" };
    const quarters = new Map<number, number>();
    for (let i = 0; i < secs.length; i++) {
        const s = secs[i], p = price[i];
        if (typeof s !== "number" || typeof p !== "number" || !Number.isFinite(s) || !Number.isFinite(p)) return { refused: "not-finite" };
        const t = s * 1000;
        if (!Number.isInteger(t) || t % QUARTER_MS !== 0 || localMinute(t, tz)! % 15 !== 0) return { refused: "misaligned" };
        if (quarters.has(t)) return { refused: "duplicate" };
        quarters.set(t, p / 1000);
    }
    const perKwh = new Map<number, number>();
    for (const t of quarters.keys()) {
        if (localMinute(t, tz) !== 0) continue;
        const four = [t, t + QUARTER_MS, t + 2 * QUARTER_MS, t + 3 * QUARTER_MS].map((q) => quarters.get(q));
        if (four.every((v) => v != null)) perKwh.set(t, (four[0]! + four[1]! + four[2]! + four[3]!) / 4);
    }
    const starts = [...quarters.keys()];
    const from = starts.length ? Math.min(...starts) : 0, to = starts.length ? Math.max(...starts) + QUARTER_MS : 0;
    return { perKwh, from, to, license: typeof license === "string" ? license : "" };
}

/** The UTC-ms start of the hour holding `t` on `tz`'s clock (the instant its local minute was 0), or null for an
 * unknown zone. */
export function hourStart(t: number, tz: string): number | null {
    const m = localMinute(t, tz);
    if (m == null) return null;
    const start = Math.floor(t / 60_000) * 60_000 - m * 60_000;
    return start <= t && t - start < HOUR_MS ? start : null;
}

/**
 * The dynamic price per kWh of the hour starting at `start`: `P(h) = (1 + vat) · (spot(h) + addersPerKwh)`, or null
 * when the series has no price for that hour (unknown: unpriced, never zero and never a neighbour's price). Any finite
 * result counts, negative and zero included. A VAT outside `vatValid` prices nothing.
 */
export function dynamicPerKwh(series: SpotSeries, start: number, addersPerKwh: number, vat: number): number | null {
    const spot = series.perKwh.get(start);
    if (spot == null || !Number.isFinite(addersPerKwh) || !vatValid(vat)) return null;
    const p = (1 + vat) * (spot + addersPerKwh);
    return Number.isFinite(p) ? p : null;
}

/** True for a VAT rate a dynamic price may use: a fraction, 0 <= vat < 1. A percent stored as a whole number (37), a
 * negative or a non-number is refused, and prices nothing. */
export function vatValid(vat: unknown): vat is number {
    return typeof vat === "number" && Number.isFinite(vat) && vat >= 0 && vat < 1;
}

/** A stored VAT fraction as the percent the Settings field shows ("37" for 0.37), "" for 0 or a non-number; a stored
 * value out of range shows as it is (150 for 1.5), so the person sees what is refused. */
export function vatPercent(vat: unknown): string {
    return typeof vat === "number" && Number.isFinite(vat) && vat !== 0 ? String(Number((vat * 100).toPrecision(12))) : "";
}

/** The electricity settings that decide which shape a call's price takes. */
type ModeConfig = { electricityMode?: unknown; electricityOffPeakPerKwh?: unknown };

/** The shape a call's electricity price takes under the settings: the stored mode, and for "auto" (or none, or one
 * this code does not know) two-rate when an off-peak price is set, else flat, as before the setting existed. */
export function electricityMode(config: ModeConfig | null | undefined): Exclude<ElectricityMode, "auto"> {
    const m = config?.electricityMode;
    if (m === "flat" || m === "two-rate" || m === "dynamic") return m;
    const offPeak = Number(config?.electricityOffPeakPerKwh);
    return Number.isFinite(offPeak) && offPeak > 0 ? "two-rate" : "flat";
}

/** This device's IANA time zone, or "" when the runtime cannot say. */
export function deviceTz(): string {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; }
}

/** The clock a dynamic contract's hours are on: the `electricityTz` setting, or this device's zone when it is empty.
 * A zone this runtime does not know is kept as written: it prices nothing, never on the device's clock. */
export function contractTz(config: { electricityTz?: unknown } | null | undefined): string {
    return String(config?.electricityTz ?? "").trim() || deviceTz();
}

/** True when the settings set an electricity price: the one test the worker, the spend chip, the inbox and the bench's
 * runner make, so they never disagree about whether energy is priced. In dynamic mode a price is set when the zone is
 * named (adders and VAT of 0 are values); otherwise when `electricityPerKwh` is above 0. */
export function electricityPriceSet(config: ModeConfig & { electricityPerKwh?: unknown; electricityZone?: unknown } | null | undefined): boolean {
    if (electricityMode(config) === "dynamic") return String(config?.electricityZone ?? "").trim() !== "";
    const perKwh = Number(config?.electricityPerKwh);
    return Number.isFinite(perKwh) && perKwh > 0;
}

/**
 * The boundaries of `tz`'s clock hours strictly inside `(from, to)`, in order: where an energy interval is split so
 * each part is priced at its own hour's rate. None for a zone this runtime does not know.
 */
export function hourCuts(tz: string): (from: number, to: number) => number[] {
    return (from, to) => {
        const out: number[] = [];
        for (let b = hourStart(to, tz); b != null && b > from; b = hourStart(b - 1, tz)) if (b < to) out.unshift(b);
        return out;
    };
}

/** The attribution line for the spot prices a cost was priced from: the feed's own licence string, cut to
 * `MAX_LICENSE_CHARS`, or a fallback when the feed stated none. Outside text: draw it as plain text only. */
export function spotAttribution(license: string | null | undefined): string {
    const l = String(license ?? "").trim();
    if (!l) return "Hourly spot prices from the day-ahead feed your box serves; the feed stated no licence.";
    return `Hourly spot prices: ${[...l].length > MAX_LICENSE_CHARS ? [...l].slice(0, MAX_LICENSE_CHARS).join("") : l}`;
}

/** The cost of `Wh` watt-hours at `perKwh`: the form the bench's forecast prices energy in. */
export function costOfWh(Wh: number, perKwh: number): number {
    return (Wh / 1000) * perKwh;
}

/** The cost of `J` joules at `perKwh`: the form a call's measured energy is priced in. */
export function costOfJ(J: number, perKwh: number): number {
    return (J / J_PER_KWH) * perKwh;
}

/**
 * Whether a moment falls in a two-rate tariff's off-peak time: all weekend when `weekends`, and the "from-to" hours
 * ("23-7" wraps past midnight). Hours that do not parse mean no off-peak hours. The clock is `tz`'s (an IANA zone, as
 * a tariff records it), else this device's; a zone this runtime does not know falls back to the device's too.
 * @param at the moment
 * @param hours the off-peak hours, "from-to"
 * @param weekends whether Saturday and Sunday are off-peak all day
 * @param tz the time zone the hours are on
 */
export function isOffPeak(at: Date, hours: string, weekends: boolean, tz?: string): boolean {
    const { day, h } = clockIn(at, tz);
    if (weekends && (day === 0 || day === 6)) return true;
    const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(hours);
    if (!m) return false;
    const from = Number(m[1]) % 24, to = Number(m[2]) % 24;
    if (from === to) return false;
    return from < to ? h >= from && h < to : h >= from || h < to;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The weekday (0 = Sunday) and hour of a moment on `tz`'s clock, or the device's when there is none or it is unknown. */
function clockIn(at: Date, tz?: string): { day: number; h: number } {
    if (tz) {
        try {
            const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(at);
            const day = WEEKDAYS.indexOf(parts.find((p) => p.type === "weekday")?.value ?? "");
            const h = Number(parts.find((p) => p.type === "hour")?.value);
            if (day >= 0 && Number.isFinite(h)) return { day, h };
        } catch { /* an unknown zone: the device's clock */ }
    }
    return { day: at.getDay(), h: at.getHours() };
}

/** The joules in one kilowatt-hour. */
export const J_PER_KWH = 3.6e6;

/** The electricity rate (per kWh) at moment `t` (ms) under a call's recorded price: the tariff's half for that moment.
 *  Null for a dynamic price, whose rate is its hour's and needs the spot series (`dynamicPerKwh`). */
export function rateAt(price: ElectricityPrice | null | undefined, t: number): number | null {
    if (price?.dynamic) return null;
    const tariff = price?.tariff;
    if (tariff) return isOffPeak(new Date(t), tariff.offPeakHours, tariff.offPeakWeekends, tariff.tz) ? tariff.offPeakPerKwh : tariff.normalPerKwh;
    return price?.perKwh ?? null;
}
