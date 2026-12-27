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

/** The instants a policy's source compares `c.now` with, in order, once each; none for a source that does not parse. */
export function policyInstants(source: string): string[] {
    const out = new Set<string>();
    const walk = (n: unknown): void => {
        if (n === null || typeof n !== "object") return;
        if ((n as Node).type === "Clock") out.add((n as Node).at);
        for (const v of Object.values(n)) walk(v);
    };
    try { walk(bindClock(new Parser(tokenize(source)).parseProgram())); } catch { return []; }
    return [...out].sort();
}
