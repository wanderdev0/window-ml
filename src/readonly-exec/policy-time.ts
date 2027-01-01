// policy-time.ts — what a policy's text says about the time it reads: for the card, the policies page and the tree, never for a judgement.

// docs/spec/POLICIES.md, "A rule that reads the time". To a policy `c.now` is a string like any other fact, and the
// evaluator answers it (evaluator.ts `instantRead`). This module reads the SOURCE: which compares with a literal instant it
// holds, so a card can measure the rule at each of them, and whether it reads the time in any other way, so a card that
// cannot says so. It fails toward "in another way": every form by which the evaluator could answer `now` is one or the other
// (tests/policy-time.test.mjs pairs the two).

import { readPolicy, type Node } from "./read-script";

const ORDER = new Set(["<", "<=", ">", ">="]);   // state: fixed
/** `<literal> < c.now` said from `c.now`'s side. */
const SWAP: Readonly<Record<string, string>> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };   // state: fixed

/** An instant as policies write it: UTC, to the second, `YYYY-MM-DDTHH:MM:SSZ`.
 * @param ms the time in epoch milliseconds, now by default */
export const policyNow = (ms: number = Date.now()): string => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/** Whether a value is an instant in {@link policyNow}'s form that exists (2026-02-31 does not). */
export function isInstant(v: unknown): v is string {
    if (typeof v !== "string" || v.length !== 20 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v)) return false;
    const ms = Date.parse(v);
    return Number.isFinite(ms) && policyNow(ms) === v;
}

/** One compare with the time, said from `c.now`'s side. */
export type ClockAtom = { cmp: string; at: string };

/** Whether a node reads a member written `.now`, on anything. */
const readsNow = (n: Node | undefined): boolean => n?.type === "Member" && n.computed !== true && n.prop === "now";

/**
 * A compare (`<`, `<=`, `>`, `>=`) of `<name>.now` with a literal instant, either way round, or undefined for any other node.
 * @param n the node
 * @param name the name the call is bound to, which is the only object a compare is recognised on
 */
export function instantCompare(n: Node, name: string | undefined): ClockAtom | undefined {
    if (n.type !== "Binary" || !ORDER.has(n.op)) return undefined;
    const [read, lit, cmp] = readsNow(n.left) ? [n.left, n.right, n.op] : [n.right, n.left, SWAP[n.op]];
    if (name === undefined || !readsNow(read) || read.optional || read.obj?.type !== "Ident" || read.obj.name !== name) return undefined;
    return lit?.type === "Lit" && isInstant(lit.value) ? { cmp, at: lit.value } : undefined;
}

/** The policy's own function: the arrow its source ends in, or undefined for a source that ends in anything else. */
const policyFn = (ast: Node): Node | undefined => {
    const last = (ast.body as Node[]).at(-1);
    return last?.type === "ExprStmt" && last.expr?.type === "Arrow" ? last.expr : undefined;
};

/** The name a policy's function gives the call, or undefined for one that gives it none (a pattern, no parameter). */
const callName = (fn: Node | undefined): string | undefined => typeof fn?.params?.[0] === "string" ? fn.params[0] : undefined;

/** What a source says of the time: its compares with a literal instant, in order, and whether it can read the time in any other way. */
export type ClockScan = { atoms: ClockAtom[]; other: boolean };

/** Every child of a node, and the node itself, in source order. */
function walk(n: unknown, visit: (n: Node) => boolean | void): void {
    if (n === null || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) walk(x, visit); return; }
    if (typeof (n as Node).type === "string" && visit(n as Node) === false) return;
    for (const v of Object.values(n)) walk(v, visit);
}

/** Whether a callee is `Date.parse` or `Date.UTC`, written so. */
const pureDateCall = (f: Node | undefined): boolean => f?.type === "Member" && f.computed !== true && f.optional !== true && (f.prop === "parse" || f.prop === "UTC") && f.obj?.type === "Ident" && f.obj.name === "Date";

/**
 * Read a policy's source for the time (POLICIES.md, "A rule that reads the time", the table of forms). `other` is set by a
 * read written `.now` that is not such a compare, a pattern that takes `now`, the key `"now"`, and a key computed at run
 * time on what may be the call: on the call's own name, or on anything once the call was bound, passed or spread
 * elsewhere, since a name for it can then be any name. `Date` sets it too, in every form that can give the clock: the name
 * anywhere but in `Date.parse(…)` and `Date.UTC(…)`, and every `new Date` but one with exactly one written argument. A source that does not parse reads nothing.
 * @param source the policy's source
 */
export function clockScan(source: string): ClockScan {
    let ast: Node;
    try { ast = readPolicy(source); } catch { return { atoms: [], other: false }; }
    const fn = policyFn(ast), name = callName(fn);
    // A function whose parameter is a pattern of names, or which has none, binds the call to nothing. A pattern's rest is a copy
    // of the call: it has no `now`, but is followed no better than any other name for it.
    let escapes = !fn || (name === undefined && fn.params.length > 0 && (fn.params[0]?.type !== "ObjectPattern" || !!fn.params[0].rest));
    // Reading a member of the call keeps it where it is; its name anywhere else may hand it on.
    const mark = (n: Node): boolean | void => {
        if (n.type === "Member" && n.obj?.type === "Ident" && n.obj.name === name) { walk(n.prop, mark); return false; }
        if (n.type === "Ident" && n.name === name) escapes = true;
    };
    if (name !== undefined) walk(ast, mark);
    const atoms: ClockAtom[] = [];
    let other = false;
    walk(ast, function read(n): boolean | void {
        const atom = instantCompare(n, name);
        if (atom) { atoms.push(atom); return false; }
        if (n.type === "Ident" && n.name === "Date") other = true;
        if (n.type === "New" && n.ctor === "Date" && (n.args.length !== 1 || n.args[0].type === "Spread")) other = true;
        // `Date.parse(…)` and `Date.UTC(…)` read their arguments and no clock.
        if (n.type === "Call" && n.optional !== true && pureDateCall(n.callee)) { walk(n.args, read); return false; }
        if (n.type === "ObjectPattern" && n.keys.includes("now")) other = true;
        if (n.type !== "Member") return;
        if (!n.computed) { if (n.prop === "now") other = true; return; }
        if (n.prop?.type === "Lit") { if (String(n.prop.value) === "now") other = true; return; }
        if (escapes || (n.obj?.type === "Ident" && n.obj.name === name)) other = true;
    });
    return { atoms, other };
}

/** The instants a policy's source compares `c.now` with, in order, once each; none for a source that does not parse. */
export const policyInstants = (source: string): string[] => [...new Set(clockScan(source).atoms.map((a) => a.at))].sort();

/** The one instant from which a compare answers otherwise than before: T for `<` and `>=`, a second later for `<=` and `>`. */
const turnsAt = ({ cmp, at }: ClockAtom): string => cmp === "<" || cmp === ">=" ? at : policyNow(Date.parse(at) + 1000);

/**
 * The first instant at which a policy can no longer hold: the earliest at which a `c.now < T` or `c.now <= T` that its whole
 * condition needs turns false, or undefined for one with no such bound. A bound inside an `||`, a `?:` or a function with
 * statements is not one: the rest may hold after it.
 * @param source the policy's source
 */
export function policyEnds(source: string): string | undefined {
    const ends: string[] = [];
    let name: string | undefined;
    const needs = (n: Node, holds: boolean): void => {
        const atom = instantCompare(n, name);
        if (atom) { if (atom.cmp.startsWith(holds ? "<" : ">")) ends.push(turnsAt(atom)); }
        else if (n.type === "Logical" && n.op === (holds ? "&&" : "||")) { needs(n.left, holds); needs(n.right, holds); }
        else if (n.type === "Unary" && n.op === "!") needs(n.arg, !holds);
    };
    try {
        const fn = policyFn(readPolicy(source));
        name = callName(fn);
        if (fn?.body.type === "ExprBody") needs(fn.body.expr, true);
    } catch { return undefined; }
    return ends.sort()[0];
}

/** Whether `now` stands to `at` as the compare says; both are {@link policyNow}'s form, whose text order is time order. */
export const clockIs = (now: string, op: string, at: string): boolean =>
    op === "<" ? now < at : op === "<=" ? now <= at : op === ">" ? now > at : now >= at;

/** The most later instants a proposed rule is measured at; a rule that names more is measured at the card's time, and the
 *  card says so. A `setting` rule is tried on every value of every setting at each time, under one step budget of
 *  1,000,000; one that spends it is measured at the card's time too. Measured with two compares on every instant: at 3, one more condition spends 893,709 and three more 982,239;
 *  at 4, 1,446,900 and 1,548,080. One compare on one instant spends 39,441. */
export const laterMax = (consumer: string): number => consumer === "setting" ? 3 : 8;

/** The instants a rule compares the time with whose compare will still answer otherwise after `now`, in order, once each. */
export const laterInstants = (source: string, now: string): string[] => laterOf(clockScan(source).atoms, now);
const laterOf = (atoms: readonly ClockAtom[], now: string): string[] => [...new Set(atoms.filter((a) => turnsAt(a) > now).map((a) => a.at))].sort();

/** When a rule is measured: the times, the later instants it names, and `unmeasured` when what it covers at other times is
 *  not known, so `times` is the card's time alone. */
export type MeasureTimes = { times: string[]; later: string[]; unmeasured?: true };

/**
 * The times a rule is measured at (POLICIES.md, "A rule that reads the time"): `now`, and each later second from which
 * one of its compares answers otherwise. Between two of them no compare changes, so nothing else can. A rule that can
 * read the time in another way, or names more later instants than {@link laterMax}, is measured at `now` and is `unmeasured`.
 * @param source the policy's source
 * @param now the card's time
 * @param consumer what the rule judges, which sets the limit
 */
export function timesOf(source: string, now: string, consumer: string): MeasureTimes {
    const { atoms, other } = clockScan(source);
    return other ? { times: [now], later: [], unmeasured: true } : timesFor(atoms, now, consumer);
}

/** {@link timesOf} over the compares themselves, as a lifted tree holds them. */
export function timesFor(atoms: readonly ClockAtom[], now: string, consumer: string): MeasureTimes {
    const later = laterOf(atoms, now);
    if (later.length > laterMax(consumer)) return { times: [now], later: [], unmeasured: true };
    return { times: [...new Set([now, ...atoms.map(turnsAt).filter((t) => t > now)])].sort(), later };
}

/**
 * An instant for a person: the local time, with the date when it is not today's (`31 Jan 2026, 18:00`), and the seconds
 * only when there are any.
 * @param at the instant
 * @param o the zone (the machine's by default), the time that decides which day is today, and `date` to say the date always
 */
export function localInstant(at: string, o: { timeZone?: string; now?: string; date?: boolean } = {}): string {
    const zone = o.timeZone ? { timeZone: o.timeZone } : {};
    const day = (ms: number): string => new Intl.DateTimeFormat("en-GB", { ...zone, day: "numeric", month: "short", year: "numeric" }).format(ms);
    const ms = Date.parse(at), today = o.now ? Date.parse(o.now) : Date.now();
    const time = new Intl.DateTimeFormat("en-GB", { ...zone, hour: "2-digit", minute: "2-digit", ...(ms % 60_000 ? { second: "2-digit" } : {}), hourCycle: "h23" }).format(ms);
    return o.date || day(ms) !== day(today) ? `${day(ms)}, ${time}` : time;
}

/**
 * The card's fixed line for a rule whose answer changes later, or nothing for one that names no later instant.
 * @param later the instants, from a breadth
 */
export const laterLine = (later: readonly string[]): string | undefined => later.length
    ? `What this rule covers changes with time, at ${later.map((t) => localInstant(t, { date: true })).join("; ")}. This card counts what it covers now and at any of those times.` : undefined;

/** The card's fixed line for a rule measured at the card's time alone, though what it covers may change. */
export const UNMEASURED_LINE = "This rule reads the time in a way this card does not measure. What it covers was counted now only, and may be more or less later.";

/** The card's line on the time, from what a breadth was measured at: one of the two, or nothing for a rule that does not change. */
export const timeLine = (t: Pick<MeasureTimes, "later" | "unmeasured">): string | undefined => t.unmeasured ? UNMEASURED_LINE : laterLine(t.later);
