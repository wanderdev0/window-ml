// sh-ways.ts — the ways a call can satisfy a lifted "sh" rule: sets of conditions, and a word that meets several at once (#2512).

import { CONSUMER_FIELDS, type PolicyTree, type TreeScalar, type FieldType, type TreeField } from "../readonly-exec/policy-lift";
import { evalTree, type TreeFacts } from "../readonly-exec/policy-tree";
import { randomLabel } from "./random-label";

/** The facts of one `ml.sh` call an "sh" policy may read, with their types. */
export const ROOT = CONSUMER_FIELDS.sh;

/** How many ways of satisfying a tree are read. */
export const WAYS_MAX = 64;   // state: fixed

/** One atom and whether it should hold. */
export type Literal = { atom: PolicyTree; want: boolean };

/** The alternatives one atom stands for, where which of them holds changes how a call is read: each word count, each
 *  option among an argv word's constants (the other words together), and each branch inside a `some`. */
function alternatives(t: PolicyTree, want: boolean): Literal[] {
    if (t.op === "argCount" && want) return t.values.map((n) => ({ atom: { ...t, values: [n] }, want }));
    if ((t.op === "oneOf" || t.op === "startsWith") && want && t.field[0] === "argv" && t.field[1] !== 0) {
        const all: readonly TreeScalar[] = t.values, isOption = (v: TreeScalar): boolean => typeof v === "string" && v.startsWith("-");
        const rest = all.filter((v) => !isOption(v)), sets = [...(rest.length ? [rest] : []), ...all.filter(isOption).map((v) => [v])];
        return sets.map((values) => ({ atom: { ...t, values } as PolicyTree, want }));
    }
    if (t.op === "some" && want || t.op === "every" && !want)
        return ways(t.test, want).map((set) => ({ atom: { op: "some", list: t.list, test: { op: "all", of: set.map((l): PolicyTree => (l.want ? l.atom : { op: "not", of: l.atom })) } }, want: true }));
    return [{ atom: t, want }];
}

/** Up to `WAYS_MAX` sets of atoms that together make the tree `want`: one branch of each `any`, every part of each `all`. */
export function ways(t: PolicyTree, want: boolean): Literal[][] {
    if (t.op === "not") return ways(t.of, !want);
    if (t.op !== "all" && t.op !== "any") return alternatives(t, want).map((l) => [l]).slice(0, WAYS_MAX);
    if ((t.op === "any") === want) return t.of.flatMap((x) => ways(x, want)).slice(0, WAYS_MAX);
    return t.of.reduce<Literal[][]>((acc, x) => {
        const w = ways(x, want);
        return acc.flatMap((a) => w.map((b) => [...a, ...b])).slice(0, WAYS_MAX);
    }, [[]]);
}

/** The values a field's type lists in full, or undefined for one that has no such list. */
export function domainOf(t: FieldType | undefined): TreeScalar[] | undefined {
    if (t?.t === "bool") return [false, true];
    if (t?.t === "enum") return [...t.values];
    if (t?.t !== "nullable") return undefined;
    const of = domainOf(t.of);
    return of && [...of, null];
}

/** The type of a fact, by its field. */
export const typeOf = (field: TreeField): FieldType | undefined => field.reduce<FieldType | undefined>((t, k) => (t?.t === "obj" ? t.fields[k] : undefined), ROOT);

/** Whether a literal on one field, or one that speaks of argv words, holds when that field or every word is `v`. */
export function holdsFor({ atom, want }: Literal, v: TreeScalar): boolean {
    // A quantifier's own element has a value only inside one.
    if ("field" in atom && atom.field[0] === "@") return holdsFor({ atom: { op: "some", list: ["argv"], test: atom }, want }, v);
    const [head, sub] = "field" in atom ? atom.field : ["argv", 0];
    const at = typeof sub === "number" ? Array.from({ length: sub + 1 }, () => v) : sub === undefined ? v : { [sub]: v };
    return evalTree(atom, { [head]: at } as unknown as TreeFacts, ROOT) === true === want;
}

/** Whether a literal speaks of every argv word. */
export const ofEveryWord = ({ atom, want }: Literal): boolean => (atom.op === "every" ? want : atom.op === "some" && !want) && "list" in atom && atom.list[0] === "argv";

/** No value satisfies the literals. */
export const NONE = Symbol("none");

/** Every string a tree compares a value with, wherever in it: a constant, or a prefix (`under` is its value and the prefix below it). */
export function constantsOf(t: PolicyTree): string[] {
    if (t.op === "all" || t.op === "any") return t.of.flatMap(constantsOf);
    if (t.op === "not") return constantsOf(t.of);
    if (t.op === "some" || t.op === "every") return constantsOf(t.test);
    if (t.op === "under") return [t.value, `${t.value}/`];
    const values: readonly TreeScalar[] = t.op === "is" ? [t.value] : t.op === "oneOf" || t.op === "startsWith" ? t.values : [];
    return values.filter((v): v is string => typeof v === "string");
}

/** `prefix` and a random word after it, whose first character no longer one of `constants` has there: it begins with
 *  `prefix`, and with none of the constants that go on from it. */
export function freshAfter(prefix: string, constants: readonly string[]): string {
    const taken = new Set(constants.filter((c) => c.startsWith(prefix)).map((c) => c.charCodeAt(prefix.length)));
    const word = randomLabel();
    if (!taken.has(word.charCodeAt(0))) return prefix + word;
    let code = 97;
    while (taken.has(code)) code++;
    return prefix + String.fromCharCode(code) + word;
}

/**
 * A value that satisfies every literal on ONE field or word together, constants the literals want first, then words
 * after the longest prefix they want, then the field's listed values, or every other value that can matter.
 *
 * {@link NONE} is a proof, since a way it is said of is not searched. The literals only compare a string with constants
 * and prefixes, so any string is told from no other by them than one of these: a constant itself, a fresh word after a
 * constant (the longest one the string begins with), or a fresh word. All of them are tried.
 * @param first a value to try before the others
 * @param open answer for literals that want nothing of the value too, in place of undefined
 * @returns the value, undefined when they only rule strings out, or {@link NONE} when they contradict each other
 */
export function solve(lits: readonly Literal[], domain?: readonly TreeScalar[], first?: string, open = false): TreeScalar | undefined | typeof NONE {
    if (!open && !domain && !lits.some((l) => l.want)) return undefined;
    if (!lits.length) return undefined;
    const held = lits.filter((l) => l.want).map((l) => l.atom);
    const exact = held.flatMap((a): readonly TreeScalar[] => (a.op === "is" ? [a.value] : a.op === "oneOf" ? a.values : []));
    const starts = held.flatMap((a) => (a.op === "startsWith" ? a.values : a.op === "under" ? [`${a.value}/`] : [])).sort((a, b) => b.length - a.length);
    const known = [...new Set(lits.flatMap((l) => constantsOf(l.atom)))].sort((a, b) => b.length - a.length);
    const rest = domain ?? [freshAfter("", known), ...known.flatMap((c) => [c, freshAfter(c, known)])];
    const got = [...(first !== undefined ? [first] : []), ...exact, ...starts.map((p) => freshAfter(p, known)), ...rest].find((v) => lits.every((l) => holdsFor(l, v)));
    return got === undefined ? NONE : got;
}
