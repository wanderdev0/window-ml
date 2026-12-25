// sh-unjudged.ts — which calls a proposed "sh" rule cannot be judged on, for its card: the values it tests as text without having shown they are there.

// A `.startsWith` or `.endsWith` on a missing value throws, so a deny or an ask rule puts that call to the person instead
// of refusing or matching it. The walk below follows the order the rule is evaluated in and keeps what is shown so far. It
// errs one way only: a value it cannot show to be there is reported, though no call may lack it.

import type { PolicyTree, TreeField } from "../readonly-exec/policy-lift";

/** The values a rule may test as text on a call that lacks them: places in argv, and fields of an effect's resource. */
export type Unjudged = { args: number[]; fields: string[] };

/** What is shown at one point of the walk: argv has at least `n` words, and the list element has these fields. `undefined` where no call arrives. */
type Shown = { n: number; has: readonly string[] } | undefined;

/** What holds on both of two ways to the same point. */
const either = (a: Shown, b: Shown): Shown => (!a ? b : !b ? a : { n: Math.min(a.n, b.n), has: a.has.filter((f) => b.has.includes(f)) });

/** The kind of resource that always has a field a text test can read. */
const KIND_OF: Readonly<Record<string, string>> = { path: "fs", host: "net" };

/** The values a tree tests as text that nothing before the test shows to be there, in the order of argv and of the first use. */
export function unjudgedOn(tree: PolicyTree): Unjudged {
    const args = new Set<number>(), fields = new Set<string>();
    /** What an equality with a constant shows: the argument, the field itself, or the fields every resource of that kind has. */
    const equal = (field: TreeField, values: readonly unknown[], s: NonNullable<Shown>): Shown => {
        if (!values.length) return undefined;
        const last = field.at(-1);
        if (field[0] === "argv" && typeof last === "number") return { ...s, n: Math.max(s.n, last + 1) };
        if (field[0] !== "@") return s;
        const at = field.slice(1, -1).join("."), named = Object.keys(KIND_OF).filter((f) => values.every((v) => v === KIND_OF[f]));
        return { ...s, has: [...s.has, ...(last === "kind" ? named : [String(last)]).map((f) => (at ? `${at}.${f}` : f))] };
    };
    /** A text test: reports the value unless it is shown, and shows it to what comes after. */
    const text = (field: TreeField, s: NonNullable<Shown>): Shown => {
        const last = field.at(-1);
        if (field[0] === "argv" && typeof last === "number") { if (s.n <= last) args.add(last); return { ...s, n: Math.max(s.n, last + 1) }; }
        // An argv word is there, and so is every path and folder of the call; only a resource may lack the field.
        if (field[0] !== "@" || field.length === 1) return s;
        const f = field.slice(1).join(".");
        if (!s.has.includes(f)) fields.add(String(last));
        return { ...s, has: [...s.has, f] };
    };
    /** What is shown after a node that was true, and after one that was false. */
    const go = (t: PolicyTree, s: Shown, list?: TreeField): { yes: Shown; no: Shown } => {
        if (!s) return { yes: undefined, no: undefined };
        switch (t.op) {
            case "all": case "any": {
                // The parts run while each is true (`all`) or false (`any`); any of them may end it.
                let on: Shown = s, ended: Shown;
                for (const x of t.of) { const r = go(x, on, list); [on, ended] = t.op === "all" ? [r.yes, either(ended, r.no)] : [r.no, either(ended, r.yes)]; }
                return t.op === "all" ? { yes: on, no: ended } : { yes: ended, no: on };
            }
            case "not": { const r = go(t.of, s, list); return { yes: r.no, no: r.yes }; }
            case "is": return { yes: equal(t.field, [t.value], s), no: s };
            case "oneOf": return { yes: equal(t.field, t.values, s), no: s };
            case "argCount": {
                const upTo = t.values.every((v, i) => v === i);
                return { yes: { ...s, n: Math.max(s.n, Math.min(...t.values)) }, no: upTo ? { ...s, n: Math.max(s.n, t.values.length) } : s };
            }
            case "startsWith": case "under": {
                // A regex on a missing value answers; one that is true read a value that is there (the marked `any` says where not).
                if (t.re) return { yes: equal(t.field, [undefined], s), no: s };
                const after = list?.[0] === "effects" || t.field[0] !== "@" ? text(t.field, s) : s;
                return { yes: after, no: after };
            }
            case "some": case "every": {
                const inside = go(t.test, { n: t.list[0] === "argv" ? Math.max(s.n, 1) : s.n, has: [] }, t.list);
                const ended = t.op === "some" ? inside.yes : inside.no, after = ended && { n: ended.n, has: s.has };
                return t.op === "some" ? { yes: after, no: s } : { yes: s, no: after };
            }
            default: return { yes: s, no: s };
        }
    };
    go(tree, { n: 0, has: [] });
    return { args: [...args].sort((a, b) => a - b), fields: [...fields] };
}
