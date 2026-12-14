// energy-stretch.ts — one stretch of a local runtime's generations as the worker watches it live: frames in (power
// readings, every client's gen.end), and out, at each of our generations' ends, each of our sessions' share so far as
// the record the page reads. The attribution is energy.ts's; this decides what it is run over and when a stretch ends.
//
// A stretch opens when one of our sessions sends a request and closes TAIL_MS + REST_MS after its last generation
// with no request of ours still out. A worker that dies inside it leaves the last record written `open`, which the next
// worker marks `cut` (docs/spec/SESSION_SUMMARY.md, "Energy and its cost").

import type { ElectricityPrice } from "../contract/contract-chat";
import type { WireFrame } from "../resource/events-wire";
import { attribute, genSpan, intervals, priceShare, pricePeriods, reading, REST_MS, TAIL_MS, type PeriodEntry, type Reading, type Span, type SpotFor } from "./energy";
import { costOfJ, dynamicPerKwh, hourCuts } from "./electricity-price";

/** What one session drew over one stretch, as stored: energy in J (`aboveJ` null when the rest was not found), the
 *  basis words' key (`BASIS_WORDS`), generation time, cost at the call's electricity price (null without one), and
 *  whether the stretch is still being watched (`open`) or was stopped inside (`cut`). A session that ran under a
 *  dynamic price also keeps its energy by clock hour (`periods`, by UTC-ms start, each with the price it was priced at
 *  and that price's spot body, or unpriced), the energy no price covers (`unpricedJ`), and the spot feed's licence
 *  string (`license`, outside text); `cost` is then the sum over priced energy. */
export interface StretchRecord {
    J: number; aboveJ: number | null; basis: string; ms: number; cost: number | null; currency: string | null; open: boolean; cut: boolean;
    periods?: Record<string, PeriodEntry>; unpricedJ?: number; license?: string | null;
}

/** Readings older than this before the stretch's first request are dropped: the server's ring, the most a fresh
 *  connection backfills, and so the most a rest baseline can be found in. */
const BEFORE_MS = 600_000;

/** True when a sample frame's compute carries a power reading: a GPU's board power or any power source. */
export function hasPower(frame: WireFrame): boolean {
    const c = frame.info?.compute;
    return !!c && ((c.supported_gpus ?? []).some((g) => Number.isFinite(g?.power?.draw_mw)) || (c.power_sources ?? []).length > 0);
}

/** One stretch. `write` stores a session's record; `now` is the wall clock (ms). */
export class EnergyStretch {
    /** The stretch's key in each session's records: the moment its first request was sent. */
    readonly id: string;
    readonly openedAt: number;
    /** Null until the first sample frame says whether this runtime reports power; false ends the stretch unwatched. */
    powered: boolean | null = null;
    private readings: Reading[] = [];
    private spans: Span[] = [];
    /** Each session's calls' prices, with when each took effect, in order; empty until a price is set. */
    private prices = new Map<string, [number, ElectricityPrice | null][]>();
    /** What each dynamically priced session's record said last: its hours keep the price they were given. */
    private last = new Map<string, StretchRecord>();
    private pending = new Map<string, number>();
    private lastEnd = 0;

    constructor(openedAt: number, private write: (session: string, id: string, rec: StretchRecord) => void, private spotFor: SpotFor = () => null) {
        this.openedAt = openedAt;
        this.id = String(openedAt);
    }

    /** One of our sessions sent a request. */
    requestStarted(session: string): void {
        if (!this.prices.has(session)) this.prices.set(session, []);
        this.pending.set(session, (this.pending.get(session) ?? 0) + 1);
    }

    /** The electricity price a session's call starting at `at` runs under. A flat or two-rate session is priced at its
     *  latest call's price, as before; once a call ran under a dynamic price, each hour is priced with the parameters
     *  of the latest call that started at or before it (`pricePeriods`). A call with no price set prices nothing. */
    setPrice(session: string, price: ElectricityPrice | null, at: number = this.openedAt): void {
        const list = this.prices.get(session) ?? [];
        list.push([at, price]);
        this.prices.set(session, list);
    }

    /** That request finished, answered or failed, at `t`. */
    requestEnded(session: string, t: number): void {
        const n = (this.pending.get(session) ?? 0) - 1;
        if (n > 0) this.pending.set(session, n); else this.pending.delete(session);
        this.lastEnd = Math.max(this.lastEnd, t);
    }

    /** When the stretch may close: TAIL_MS + REST_MS after its last generation or request of ours, or null while a
     *  request is still out. */
    closesAt(): number | null {
        return this.pending.size ? null : this.lastEnd + TAIL_MS + REST_MS;
    }

    /** Feed one frame, at its resolved wall clock. Returns true when it was one of our generations, after which the
     *  records have been written. */
    frame(frame: WireFrame, at: number): boolean {
        if (frame.kind === "sample") {
            if (this.powered == null) this.powered = hasPower(frame);
            if (this.powered && frame.info?.compute) {
                this.readings.push(reading(at, frame.info.compute, frame.ps?.models ?? null));
                const from = this.openedAt - BEFORE_MS;
                while (this.readings.length && this.readings[0].t < from) this.readings.shift();
            }
            return false;
        }
        if (frame.kind !== "gen.end") return false;
        const session = frame.hint?.session || null;
        // A generation of ours that ended before this stretch opened is an earlier stretch's, already counted: here it
        // only takes its share of the box, as a stranger's would.
        const ours = !!session && this.prices.has(session) && at >= this.openedAt;
        const span = genSpan({ at, session: ours ? session : null, model: frame.model || null, promptMs: frame.timings?.prompt_ms, evalMs: frame.timings?.eval_ms });
        if (!span) return false;
        this.spans.push(span);
        if (!ours) return false;
        this.lastEnd = Math.max(this.lastEnd, at);
        if (this.powered) this.record(true);
        return true;
    }

    /** Write every session's share so far: `open` until the close writes it complete. */
    record(open: boolean): void {
        // Split at the clock hours of every dynamic price in the stretch: an interval's energy is split for all the
        // sessions in it, and a flat or two-rate share priced at its midpoint is not split, so it prices as before.
        const tzs = new Set([...this.prices.values()].flatMap((l) => l.flatMap(([, p]) => (p?.dynamic ? [p.dynamic.tz] : []))));
        const cuts = tzs.size ? (from: number, to: number) => [...new Set([...tzs].flatMap((tz) => hourCuts(tz)(from, to)))].sort((a, b) => a - b) : undefined;
        const { sessions } = attribute(intervals(this.readings), this.spans, { cuts });
        const flat = tzs.size ? attribute(intervals(this.readings), this.spans).sessions : sessions;
        for (const [session, split] of sessions) {
            const list = this.prices.get(session);
            if (!list) continue;
            const dynamic = list.some(([, p]) => p?.dynamic);
            const share = dynamic ? split : flat.get(session) ?? split;
            const base = { J: share.J, aboveJ: share.aboveJ, basis: [...share.bases].sort().join(" / "), ms: Math.round(share.ms), open, cut: false };
            if (!dynamic) {
                const { cost, currency } = priceShare(share, list.length ? list[list.length - 1][1] : null);
                this.write(session, this.id, { ...base, cost, currency });
                continue;
            }
            const was = this.last.get(session);
            const priced = pricePeriods(share, list, this.spotFor, was?.periods);
            const rec: StretchRecord = { ...base, cost: priced.cost, currency: priced.currency, periods: priced.periods, unpricedJ: priced.unpricedJ, license: priced.license ?? was?.license ?? null };
            this.last.set(session, rec);
            this.write(session, this.id, rec);
        }
    }
}

/** A session's records after a worker start: every one still `open` was stopped inside, so it is marked `cut` (and is
 *  no longer open). Returns null when nothing changed. */
export function cutOpen(records: Record<string, StretchRecord>): Record<string, StretchRecord> | null {
    let changed = false;
    const out = Object.fromEntries(Object.entries(records).map(([id, r]) => {
        if (!r?.open) return [id, r];
        changed = true;
        return [id, { ...r, open: false, cut: true }];
    }));
    return changed ? out : null;
}

/**
 * A closed record's unpriced hours priced from a newer spot series, when it has them: each newly priced hour records
 * that body's hash, its cost is added, and no hour already priced changes. Returns null when nothing changed (no
 * unpriced hour, or none the series covers). A record still `open` is the live stretch's, and is left to it.
 */
export function repriceRecord(rec: StretchRecord, spotFor: SpotFor): StretchRecord | null {
    if (!rec?.periods || rec.open) return null;
    let added = 0, J = 0, changed = false, license: string | null = null;
    const periods: Record<string, PeriodEntry> = {};
    for (const [k, e] of Object.entries(rec.periods)) {
        periods[k] = e;
        if (e.perKwh != null) continue;
        const s = spotFor(e.tz);
        const p = s ? dynamicPerKwh(s.series, Number(k), e.addersPerKwh, e.vat) : null;
        if (p == null) continue;
        periods[k] = { ...e, perKwh: p, spot: s!.sha };
        added += costOfJ(e.J, p);
        J += e.J;
        changed = true;
        license = s!.series.license;
    }
    if (!changed) return null;
    return { ...rec, periods, cost: (rec.cost ?? 0) + added, unpricedJ: Math.max(0, (rec.unpricedJ ?? 0) - J), license: license ?? rec.license ?? null };
}
