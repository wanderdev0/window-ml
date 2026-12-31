// policy-date.ts — `Date` as a policy has it: one instant for the whole judgement, UTC only, and no answer that depends on the machine.

// docs/spec/POLICIES.md, "A rule that reads the time". The host's Date is never in a policy's reach. `Date` there is a
// frozen object made here, and so is every date it answers, so the evaluator's strict rule holds for both: what one lacks
// is a refusal. What JavaScript answers quietly and wrongly is refused too (a time read in the machine's zone, a day that
// does not exist, an invalid date), since a wrong time in a policy is a call allowed or a `deny` that never fires.

import { NotInDialect } from "./limits";

/** Every date made here, to its epoch milliseconds: the brand, and the value the operators use. */
const instants = new WeakMap<object, number>();   // state: cache

/** The epoch milliseconds of a policy's date, or undefined for any other value. */
export const dateMs = (v: unknown): number | undefined => v !== null && typeof v === "object" ? instants.get(v) : undefined;

/** The most characters a date's text has: a date, a time to the millisecond and an offset. */
const DATE_CHARS = 29;
/** A date, or a date and a time that says its zone. */
const DATE_TEXT = /^(\d{4})-(0[1-9]|1[0-2])-(\d\d)(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;

/** The UTC getters a policy's date has. */
const GETTERS = ["getUTCFullYear", "getUTCMonth", "getUTCDate", "getUTCDay", "getUTCHours", "getUTCMinutes", "getUTCSeconds", "getUTCMilliseconds"] as const;

/** Epoch milliseconds a Date can hold, or the refusal: an invalid date compares false with everything. */
function real(ms: number, what: string): number {
    if (!Number.isInteger(ms) || Number.isNaN(new Date(ms).getTime())) throw new NotInDialect(`${what} is not a time in whole milliseconds that a date can hold`);
    return ms + 0;   // a negative zero is the same instant as zero
}

/** How many days a month of a year has. `month` counts from 0. The calendar repeats every 400 years, so a year near the
 *  ends of what a Date can hold is asked as one that is not. */
function daysIn(year: number, month: number): number {
    return new Date(Date.UTC(2000 + year % 400, month + 1, 0)).getUTCDate();
}

/** The epoch milliseconds a date's text names. Only a form that means the same on every machine is read. */
function parsed(v: unknown, via: string): number {
    if (typeof v !== "string") throw new NotInDialect(`${via} was given ${v === null ? "null" : `a value of type ${typeof v}`}, not a date's text`);
    const m = v.length <= DATE_CHARS ? DATE_TEXT.exec(v) : null;
    if (!m) throw new NotInDialect(`${via} reads "YYYY-MM-DD", or a date and time that ends in Z or an offset, such as "2026-01-31T18:00:00Z"`);
    if (m[3] === "00" || Number(m[3]) > daysIn(Number(m[1]), Number(m[2]) - 1)) throw new NotInDialect(`${via} was given a day that does not exist: ${m[1]}-${m[2]}-${m[3]}`);
    return real(Date.parse(v), `the text given to ${via}`);
}

/** The most each part of `Date.UTC` after the year and month may be; the day's is the month's own length. */
const UTC_PARTS = [["day", 31], ["hour", 23], ["minute", 59], ["second", 59], ["millisecond", 999]] as const;

/** `Date.UTC(…)`: only parts that name the time they say. JavaScript reads the year 26 as 1926, drops a fraction, and
 *  rolls 30 February over to March. */
function utc(parts: unknown[]): number {
    if (parts.length < 1 || parts.length > 7 || !parts.every((p) => Number.isInteger(p))) throw new NotInDialect("Date.UTC takes one to seven whole numbers: year, month (0 to 11), day, hour, minute, second, millisecond");
    const [year, month = 0, ...rest] = parts as number[];
    if (year >= 0 && year <= 99) throw new NotInDialect(`Date.UTC reads the year ${year} as ${1900 + year}; write the year with four digits`);
    if (month < 0 || month > 11) throw new NotInDialect(`Date.UTC counts months from 0 (January) to 11 (December), and was given ${month}`);
    rest.forEach((p, i) => {
        const [name, most] = UTC_PARTS[i], min = i === 0 ? 1 : 0, max = i === 0 ? daysIn(year, month) : most;
        if (!(p >= min && p <= max)) throw new NotInDialect(`Date.UTC was given ${name} ${p}, which is not from ${min} to ${max}`);
    });
    return real(Date.UTC(year, month, ...rest), "what Date.UTC was given");
}

/** Own members no wholesale read lists (`Object.keys`, a spread), as a Date's are none of its own. */
const hidden = (members: Record<string, (...args: unknown[]) => unknown>): object =>
    Object.freeze(Object.defineProperties(Object.create(null), Object.fromEntries(Object.entries(members).map(([k, value]) => [k, { value }]))));

/** A policy's date for one instant. */
function dateAt(ms: number): object {
    const at = new Date(ms), text = () => at.toISOString(), time = () => ms;
    const o = hidden({ getTime: time, valueOf: time, toISOString: text, toJSON: text, ...Object.fromEntries(GETTERS.map((g) => [g, () => at[g]()])) });
    instants.set(o, ms);
    return o;
}

/**
 * `new Date(…)` in a policy: the judgement's instant for no argument, else the time one number or one text names.
 * @param args the evaluated arguments
 * @param clock the judgement's instant in epoch milliseconds, which marks the verdict as one that read the time
 */
export function newPolicyDate(args: readonly unknown[], clock: () => number): object {
    if (args.length === 0) return dateAt(clock());
    if (args.length > 1) throw new NotInDialect("new Date(year, month, …) is a local time, which differs between machines; use new Date(Date.UTC(year, month, …))");
    const [v] = args;
    return dateAt(dateMs(v) ?? (typeof v === "number" ? real(v, "the number given to new Date()") : parsed(v, "new Date()")));
}

/** `Date` itself in a policy: the judgement's instant, and the two pure readers of a time. */
export const policyDateRoot = (clock: () => number): object => hidden({
    now: clock,
    parse: (v) => parsed(v, "Date.parse"),
    UTC: (...parts) => utc(parts),
});

/** What a strict object of this module lacks, said for the person: undefined for any other object. */
export const dateLacks = (obj: object, key: string): string | undefined => instants.has(obj)
    ? `a date in a policy has no '${key}': it answers in UTC (getTime, toISOString, getUTCHours, …) and cannot be changed` : undefined;

/** The refusal for a member that finds a value by which object it is (`includes`, a Set's `has`). */
export const dateLookup = (via: string): string => `${via} asks whether two dates are one object; keep and look for their getTime()`;

/** The refusal for a conversion of a date other than to its number. */
export const dateConversion = (via: string): string => `${via} was given a date; use its getTime() for a number or its toISOString() for text`;

/** An operator with a date on either side: an ordering or a difference with another date or a number, as JavaScript
 *  answers it. The rest would make local-time text of the date, or ask which object it is. */
export function dateOperator(op: string, l: unknown, r: unknown): boolean | number {
    if (op === "===" || op === "!==") {
        if (l == null || r == null) return op === "!==";
        throw new NotInDialect(`${op} asks whether two dates are one object; compare their getTime()`);
    }
    if (op === "==" || op === "!=") throw new NotInDialect(`${op} asks whether two dates are one object; compare their getTime()`);
    if (op === "+") throw new NotInDialect("+ with a date makes local-time text; use getTime() or toISOString()");
    const a = dateMs(l) ?? l, b = dateMs(r) ?? r;
    if (typeof a !== "number" || typeof b !== "number" || Number.isNaN(a) || Number.isNaN(b)) throw new NotInDialect(`${op} with a date takes another date or a number`);
    switch (op) {
        case "<": return a < b; case ">": return a > b; case "<=": return a <= b; case ">=": return a >= b;
        case "-": if (Number.isFinite(a - b)) return a - b;
    }
    throw new NotInDialect(dateConversion(op));
}
