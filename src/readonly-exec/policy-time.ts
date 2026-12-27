// policy-time.ts — the one way a policy reads the time: `c.now` compared with a literal UTC instant.

// docs/spec/FILE_MANAGE.md, "The current time is a fact". `now` is no field of `c`, so every read but the compare is
// refused as any absent field is, with no list of forbidden forms to keep. The compare is found in the parsed source and
// rewritten to a `Clock` node before anything runs: the instants a rule names are then known from its text, which is what
// lets a card measure the rule at each of them, and a bad literal breaks the policy on every call.

import { NotInDialect, NOW_REFUSAL } from "./limits";
import { Parser, type Node } from "./parser";
import { tokenize } from "./tokenizer";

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

/** Whether a node reads a member written `.now`, on anything. */
const readsNow = (n: Node | undefined): boolean => n?.type === "Member" && n.computed !== true && n.prop === "now";

/**
 * Rewrite each `c.now <op> "<instant>"` of a parsed policy, either way round, to a `Clock` node (`obj`, `op`, `at`), in
 * place. Throws the one refusal for any other read written `.now`, and for a literal that is not an instant.
 * @param ast the policy's tree, which nothing else holds
 * @returns the same tree
 */
export function bindClock(ast: Node): Node {
    const walk = (n: unknown): void => {
        if (n === null || typeof n !== "object") return;
        if (Array.isArray(n)) { n.forEach(walk); return; }
        const b = n as Node;
        if (b.type === "Binary" && ORDER.has(b.op) && (readsNow(b.left) || readsNow(b.right))) {
            const [read, lit, op] = readsNow(b.left) ? [b.left, b.right, b.op] : [b.right, b.left, SWAP[b.op]];
            if (read.optional || lit?.type !== "Lit" || !isInstant(lit.value)) throw new NotInDialect(NOW_REFUSAL);
            for (const k of Object.keys(b)) delete b[k];
            Object.assign(b, { type: "Clock", obj: read.obj, op, at: lit.value });
        // `Date.now` is refused as any other read of `Date` is, in its own words.
        } else if (readsNow(b) && !(b.obj?.type === "Ident" && b.obj.name === "Date")) throw new NotInDialect(NOW_REFUSAL);
        for (const v of Object.values(b)) walk(v);
    };
    walk(ast);
    return ast;
}

/** One compare with the time, said from `c.now`'s side. */
export type ClockAtom = { cmp: string; at: string };

/** Every compare with the time in a policy's source, in order; none for a source that does not parse or reads the time otherwise. */
export function clockAtoms(source: string): ClockAtom[] {
    const out: ClockAtom[] = [];
    const walk = (n: unknown): void => {
        if (n === null || typeof n !== "object") return;
        if ((n as Node).type === "Clock") out.push({ cmp: (n as Node).op, at: (n as Node).at });
        for (const v of Object.values(n)) walk(v);
    };
    try { walk(bindClock(new Parser(tokenize(source)).parseProgram())); } catch { return []; }
    return out;
}

/** The instants a policy's source compares `c.now` with, in order, once each; none for a source that does not parse. */
export const policyInstants = (source: string): string[] => [...new Set(clockAtoms(source).map((a) => a.at))].sort();

/** The one instant from which a compare answers otherwise than before: T for `<` and `>=`, a second later for `<=` and `>`. */
const turnsAt = ({ cmp, at }: ClockAtom): string => cmp === "<" || cmp === ">=" ? at : policyNow(Date.parse(at) + 1000);

/**
 * The last instant at which a policy can hold: the earliest `c.now < T` or `c.now <= T` that its whole condition needs, or
 * undefined for one with no such bound. A bound inside an `||`, a `?:` or a function with statements is not one: the rest
 * may hold after it.
 * @param source the policy's source
 */
export function policyEnds(source: string): string | undefined {
    const ends: string[] = [];
    const needs = (n: Node, holds: boolean): void => {
        if (n.type === "Logical" && n.op === (holds ? "&&" : "||")) { needs(n.left, holds); needs(n.right, holds); }
        else if (n.type === "Unary" && n.op === "!") needs(n.arg, !holds);
        else if (n.type === "Clock" && n.op.startsWith(holds ? "<" : ">")) ends.push(n.at);
    };
    try {
        const last = (bindClock(new Parser(tokenize(source)).parseProgram()).body as Node[]).at(-1);
        if (last?.type === "ExprStmt" && last.expr.type === "Arrow" && last.expr.body.type === "ExprBody") needs(last.expr.body.expr, true);
    } catch { return undefined; }
    return ends.sort()[0];
}

/** Whether `now` stands to `at` as the compare says; both are {@link policyNow}'s form, whose text order is time order. */
export const clockIs = (now: string, op: string, at: string): boolean =>
    op === "<" ? now < at : op === "<=" ? now <= at : op === ">" ? now > at : now >= at;

/**
 * Why a source may not read the time as it does, or null: the one refusal, found by parsing alone. A source that does not
 * parse for another reason is not this function's to refuse.
 * @param source the policy's source
 */
export function clockRefusal(source: string): string | null {
    let ast: Node;
    try { ast = new Parser(tokenize(source)).parseProgram(); } catch { return null; }
    try { bindClock(ast); return null; } catch (e) { return e instanceof NotInDialect ? e.message : null; }
}

/** The most later instants a PROPOSED rule may name, past which it is refused, never sampled in part. A `setting` rule is
 *  tried on every value of every setting at each time, under one step budget of 1,000,000. Measured with
 *  two compares on every instant: at 3, one more condition spends 623,415 and three more 705,579; at 4, 992,118 and 1,102,484. */
export const laterMax = (consumer: string): number => consumer === "setting" ? 3 : 8;

/** The instants a rule names whose compare will still answer otherwise after `now`, in order, once each. */
export const laterInstants = (source: string, now: string): string[] =>
    [...new Set(clockAtoms(source).filter((a) => turnsAt(a) > now).map((a) => a.at))].sort();

/**
 * The times a rule is measured at (POLICIES.md, "A rule that reads the time"): `now`, and each later second from which
 * one of its compares answers otherwise. Between two of them no compare changes, so nothing else can.
 * @param source the policy's source
 * @param now the card's time
 */
export const measureTimes = (source: string, now: string): string[] => timesOver(clockAtoms(source), now);

/** {@link measureTimes} over the compares themselves, as a lifted tree holds them. */
export const timesOver = (atoms: readonly ClockAtom[], now: string): string[] =>
    [...new Set([now, ...atoms.map(turnsAt).filter((t) => t > now)])].sort();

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
