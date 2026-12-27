// policy-tree.ts — a lifted policy tree's meaning: its verdict over a call's facts, and the predicate and sentence rendered from it.

// The tree is what `liftPolicy` (policy-lift.ts) makes of a source in the analysable fragment (docs/spec/POLICIES.md,
// "The tree, ruled 2026-10-21"). `renderPredicate` writes it back as a source that lifts to the SAME tree and judges
// as the original did, so a proposal can store that source instead of the model's text; `renderSentence` says it in
// words for a card. Slice 1 of #2512: the sh proposal (slice 2) is the first product reader.

import type { EffectSet } from "../effects";
import { clockIs, isInstant, localInstant, type ClockAtom } from "./policy-time";
import { CONSUMER_FIELDS, PAIR, liftPolicy, type FieldType, type LiftConsumer, type PolicyTree, type TreeField, type TreeScalar } from "./policy-lift";

// --- the field types, by path ---

/** What `c.effects` holds, field by field, as the tree reads it. */
const EFFECT_FIELDS: Readonly<Record<string, FieldType>> = {
    unknown: { t: "bool" },
    pairs: { t: "list", elem: PAIR },
    reads: { t: "list", elem: (PAIR as Extract<FieldType, { t: "obj" }>).fields.res },
    writes: { t: "list", elem: (PAIR as Extract<FieldType, { t: "obj" }>).fields.res },
};

/**
 * The type at a field path under `t`: a number after argv is an argv element, `"@"` is the current list element of
 * type `elem`. A nullable field is its base type unless `nullable` asks for the wrapper.
 */
export function typeAt(t: FieldType, path: TreeField, elem?: FieldType, nullable = false): FieldType {
    let cur: FieldType = t;
    for (const seg of path) {
        if (seg === "@") { if (!elem) throw new Error("a list element outside a quantifier"); cur = elem; continue; }
        if (typeof seg === "number") { cur = { t: "str" }; continue; }
        if (cur.t === "nullable") cur = cur.of;
        const next: FieldType | undefined = cur.t === "effects" ? EFFECT_FIELDS[seg] : cur.t === "obj" ? cur.fields[seg] : undefined;
        if (!next) throw new Error(`no field ${seg}`);
        cur = next;
    }
    return cur.t === "nullable" && !nullable ? cur.of : cur;
}

// --- the evaluator ---

/** A call's facts as the policy realm gives them to a policy: `effects` is the effect set's view. */
export type TreeFacts = { readonly [k: string]: unknown };

/** The value at a field path, `undefined` where it is missing. */
function valueAt(c: TreeFacts, path: TreeField, elem: unknown): unknown {
    let cur: unknown = c;
    for (const seg of path) {
        if (seg === "@") { cur = elem; continue; }
        if (cur === null || cur === undefined) return undefined;
        cur = (cur as Record<string | number, unknown>)[seg];
    }
    return cur;
}

/** One evaluation's record of whether it read a fact that is `null` (unknown), and the instant it is made at. */
type Reads = { nullSeen: boolean; now?: string };

/** {@link valueAt}, noting a read of `null`. */
function readAt(c: TreeFacts, path: TreeField, elem: unknown, reads: Reads): unknown {
    const v = valueAt(c, path, elem);
    if (v === null) reads.nullSeen = true;
    return v;
}

/** What a tree answers for a call its rule cannot be judged on: the stored source calls a text method on a value the call does not have, so it throws there. `null`, so a caller that only asks whether the tree holds reads no. */
export const UNJUDGED = null;
/** Thrown inside {@link walk} for {@link UNJUDGED}, so whatever would have been read next is not. One object: it carries nothing. */
const STOP = new Error("a text test of a missing value");

/** The text a prefix test reads. A regex (`re`) has no match in a missing value; a method on one stops the walk. */
function textAt(v: unknown, re: true | undefined): string | undefined {
    if (typeof v === "string") return v;
    if (re) return undefined;
    throw STOP;
}

/** A tree's value at the facts, with no closure of its own (a rule's check walks it tens of thousands of times), inside the list element `elem` of type `elemType` when in a quantifier. */
function walk(tree: PolicyTree, c: TreeFacts, root: FieldType, reads: Reads, elem?: unknown, elemType?: FieldType): boolean {
    switch (tree.op) {
        case "all": for (const t of tree.of) if (!walk(t, c, root, reads, elem, elemType)) return false; return true;
        case "any": for (const t of tree.of) if (walk(t, c, root, reads, elem, elemType)) return true; return false;
        case "not": return !walk(tree.of, c, root, reads, elem, elemType);
        case "is": return readAt(c, tree.field, elem, reads) === tree.value;
        case "oneOf": { const v = readAt(c, tree.field, elem, reads); for (const x of tree.values) if (x === v) return true; return false; }
        case "startsWith": { const v = textAt(readAt(c, tree.field, elem, reads), tree.re); if (v !== undefined) for (const p of tree.values) if (v.startsWith(p)) return true; return false; }
        case "under": {
            const v = textAt(readAt(c, tree.field, elem, reads), tree.re);
            if (v === undefined) return false;
            return typeAt(root, tree.field, elemType).t === "host" ? v.endsWith("." + tree.value) : v.startsWith(tree.value + "/");
        }
        case "argCount": return tree.values.includes((c.argv as readonly unknown[]).length);
        case "some": case "every": {
            const list = readAt(c, tree.list, elem, reads) as readonly unknown[];
            const et = typeAt(root, tree.list, elemType);
            const inner: FieldType = et.t === "argv" ? { t: "str" } : (et as Extract<FieldType, { t: "list" }>).elem;
            // The answer that ends the walk: a `some` stops at the first true, an `every` at the first false.
            const stop = tree.op === "some";
            for (const x of list) {
                if (x === null) reads.nullSeen = true;
                if (walk(tree.test, c, root, reads, x, inner) === stop) return stop;
            }
            return !stop;
        }
        case "has": return (c.effects as EffectSet).has(tree.effect as never, tree.kind as never);
        case "uses": return (c.effects as EffectSet).uses(tree.name);
        case "unknown": return (c.effects as EffectSet).unknown;
        // With no instant given the source breaks, as it does on a missing text.
        case "time": if (reads.now === undefined) throw STOP; return clockIs(reads.now, tree.cmp, tree.at);
        default: throw new Error(`unknown node ${(tree as { op: string }).op}`);
    }
}

/**
 * The tree as it stands at one instant: every time atom replaced by what it answers then. What is derived or probed of the
 * result reads no time, so nothing that walks a tree has to know the atom.
 * @param tree the tree
 * @param now the instant
 */
export function treeAt(tree: PolicyTree, now: string): PolicyTree {
    switch (tree.op) {
        case "time": return clockIs(now, tree.cmp, tree.at) ? { op: "all", of: [] } : { op: "any", of: [] };
        case "all": case "any": return { ...tree, of: tree.of.map((t) => treeAt(t, now)) };
        case "not": return { op: "not", of: treeAt(tree.of, now) };
        default: return tree;
    }
}

/** The compares with the time a tree holds. */
export const treeClocks = (t: PolicyTree): ClockAtom[] => t.op === "time" ? [t] : t.op === "all" || t.op === "any" ? t.of.flatMap(treeClocks) : t.op === "not" ? treeClocks(t.of) : [];

/** {@link walk}, a stop told as an outcome. */
function outcome(tree: PolicyTree, c: TreeFacts, root: FieldType, reads: Reads): boolean | typeof UNJUDGED {
    try { return walk(tree, c, root, reads); } catch (e) { if (e === STOP) return UNJUDGED; throw e; }
}

/** A tree's value over facts as the policy realm gives them, or {@link UNJUDGED} where the source it is written as throws; `root` is the consumer's type (`CONSUMER_FIELDS`). */
export function evalTree(tree: PolicyTree, c: TreeFacts, root: FieldType, now?: string): boolean | typeof UNJUDGED {
    return outcome(tree, c, root, { nullSeen: false, now });
}

/**
 * Whether a tree FIRES over facts with this effect: its value, except that an ALLOW whose evaluation read a fact that
 * is `null` (unknown) does not fire, the realm's rule (POLICIES.md, the tree's ruling of 2026-10-21). The reads are the
 * ones the evaluation makes, in its order: `all`/`any` short-circuit as `&&`/`||` do, so a null the source never
 * reached is not read here either. A call it cannot be judged on is no opinion for an ALLOW, and {@link UNJUDGED} for a
 * deny and an ask, which put it to the person.
 */
export function treeVerdict(tree: PolicyTree, c: TreeFacts, root: FieldType, effect: string, now?: string): boolean | typeof UNJUDGED {
    const reads: Reads = { nullSeen: false, now };
    const v = outcome(tree, c, root, reads);
    if (v === UNJUDGED) return effect === "allow" ? false : v;
    return v && !(effect === "allow" && reads.nullSeen);
}

// --- the predicate ---

/** Refuse to write a tree no source of the fragment lifts to. */
const unwritable = (why: string): never => { throw new Error(`a tree that cannot be written as a source: ${why}`); };

/** What {@link renderPredicate} throws for a constant with a character that is not visible: the one refusal the rule's author can repair, so a caller tells it apart. It quotes nothing. */
export class UnseenConstant extends Error {
    constructor() { super("a tree that cannot be written as a source: a constant with a character that is not visible"); }
}

/** A character drawn as nothing, as a line break or as a change of text order, other than the three the dialect can escape. */
const UNSEEN = /(?![\n\r\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Refuse a constant holding an {@link UNSEEN} character: the dialect has no `\u`, so it could only be written raw, where a reader cannot see it. */
function seen(s: string): string {
    if (UNSEEN.test(s)) throw new UnseenConstant();
    return s;
}

/** A string in the dialect's own escapes, which read `\n`, `\t`, `\r` and `\<c>` as `<c>`, and nothing else; refused if {@link seen} refuses it. */
function quote(s: string): string {
    seen(s);
    return '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t") + '"';
}

/** A constant as a literal of the dialect: a string, a non-negative decimal, a boolean or null. */
function literal(v: TreeScalar): string {
    if (typeof v === "string") return quote(v);
    if (typeof v === "number") return /^\d+(\.\d+)?$/.test(String(v)) ? String(v) : unwritable(`the number ${v} is not a literal of the dialect`);
    if (typeof v === "boolean" || v === null) return String(v);
    return unwritable(`the constant ${String(v)}`);
}

/** A field as the expression reading it: from `c`, or from the quantifier's element `x` after `"@"`. */
function fieldExpr(path: TreeField): string {
    const [head, ...rest] = path[0] === "@" ? path : ["c", ...path];
    let out = head === "@" ? "x" : String(head);
    for (const seg of rest) {
        if (typeof seg === "number") out += `[${seg}]`;
        else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) out += "." + seg;
        else unwritable(`the field name ${JSON.stringify(seg)}`);
    }
    return out;
}

/** A literal regex body matching `s` exactly: every character the lifter reads as syntax, escaped. */
function regexText(s: string): string {
    if (s.includes("\n")) unwritable("a line break in a prefix written as a regex");
    return seen(s).replace(/[\\^$.*+?()[\]{}|/]/g, (ch) => "\\" + ch);
}

/** A prefix test as the regex it was written as: one prefix bare, several as alternatives. */
const regexTest = (prefixes: readonly string[], field: TreeField): string =>
    `/^${prefixes.length === 1 ? regexText(prefixes[0]) : `(?:${prefixes.map(regexText).join("|")})`}/.test(${fieldExpr(field)})`;

/** Write one node; `elemType` is set inside a quantifier, whose element is `x`. */
function write(t: PolicyTree, root: FieldType, elemType?: FieldType): string {
    const w = (x: PolicyTree): string => write(x, root, elemType);
    switch (t.op) {
        case "all": case "any": {
            // One regex that also matches a missing argument: the regex says both halves.
            if (t.op === "any" && t.re) { const p = t.of[1]; return p?.op === "startsWith" ? w(p) : unwritable("a marked alternative without its regex"); }
            const [unit, join] = t.op === "all" ? ["true", " && "] : ["false", " || "];
            if (t.of.length === 0) return unit;
            // One part is written beside the unit, which the lifter drops: `(true && p)` lifts to all[p], `p` to p.
            return `(${(t.of.length === 1 ? [unit, w(t.of[0])] : t.of.map(w)).join(join)})`;
        }
        case "not": return `!(${w(t.of)})`;
        case "is": return `${fieldExpr(t.field)} === ${literal(t.value)}`;
        case "oneOf": return `[${t.values.map(literal).join(", ")}].includes(${fieldExpr(t.field)})`;
        case "startsWith":
            if (t.values.length === 0) return unwritable("a prefix test with no prefix");
            if (t.re) return regexTest(t.values, t.field);
            return t.values.length === 1 ? `${fieldExpr(t.field)}.startsWith(${quote(t.values[0])})` : unwritable("several prefixes in one method call");
        case "under": {
            const ty = typeAt(root, t.field, elemType).t;
            if (t.re) return ty === "path" || ty === "url" ? regexTest([t.value + "/"], t.field) : unwritable(`a regex on a ${ty}`);
            if (ty === "host") return t.value ? `${fieldExpr(t.field)}.endsWith(${quote("." + t.value)})` : unwritable("a host below nothing");
            if (ty === "path" && (t.value === "" || t.value.startsWith("/"))) return `${fieldExpr(t.field)}.startsWith(${quote(t.value + "/")})`;
            if (ty === "url" && /^[a-z][a-z0-9+.-]*:\/\/[^/?#@\\]+\/(?:[^?#]*\/)?$/.test(t.value + "/")) return `${fieldExpr(t.field)}.startsWith(${quote(t.value + "/")})`;
            return unwritable(`below ${JSON.stringify(t.value)} on a ${ty}`);
        }
        case "argCount": {
            const v = t.values;
            if (v.length === 1 && Number.isInteger(v[0]) && v[0] >= 0) return `c.argv.length === ${v[0]}`;
            // argv[k] is undefined exactly when there are at most k arguments.
            if (v.length > 1 && v.every((n, i) => n === i)) return `c.argv[${v.length - 1}] === undefined`;
            return unwritable(`the argument counts ${JSON.stringify(v)}`);
        }
        case "some": case "every": {
            if (elemType) return unwritable("a quantifier inside a quantifier");
            const lt = typeAt(root, t.list);
            const inner: FieldType = lt.t === "argv" ? lt : lt.t === "list" ? lt.elem : unwritable(`a quantifier over ${t.list.join(".")}`);
            return `${fieldExpr(t.list)}.${t.op}((x) => ${write(t.test, root, inner)})`;
        }
        case "has": return `c.effects.has(${quote(t.effect)}${t.kind === undefined ? "" : ", " + quote(t.kind)})`;
        case "uses": return `c.effects.uses(${quote(t.name)})`;
        case "unknown": return "c.effects.unknown";
        case "time": return isInstant(t.at) ? `c.now ${t.cmp} ${quote(t.at)}` : unwritable("a time that is no instant");
        default: return unwritable(`the node ${JSON.stringify((t as { op: unknown }).op)}`);
    }
}

/** A tree as text with every object's keys in one order and an absent key the same as an undefined one, so two trees compare by what they hold. */
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(",")}]`
    : v && typeof v === "object" ? `{${Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`
        : JSON.stringify(v) ?? "undefined";

/**
 * The source a tree is written back as: one arrow `(c) => …` in the fragment, which lifts to this same tree and judges
 * every call as the source it was lifted from. Throws on a tree no source of the fragment lifts to: the source written
 * is lifted for `consumer` and must give the tree back, so the lifter's own rules (field types, nesting, where `@` and
 * an argument count may stand) decide, not a second copy of them.
 */
export function renderPredicate(tree: PolicyTree, consumer: LiftConsumer): string {
    const src = `(c) => ${write(tree, CONSUMER_FIELDS[consumer])}`;
    const back = liftPolicy(src, consumer);
    if (!back.tree) return unwritable(`its source does not lift (${back.why})`);
    if (canon(back.tree) !== canon(tree)) return unwritable("its source lifts to a different tree");
    return src;
}

// --- the sentence ---

/** A field's name in the sentence: its path as the predicate reads it, `it` for the element itself. */
function fieldWords(path: TreeField): string {
    const rest = path[0] === "@" ? path.slice(1) : path;
    if (rest.length === 0) return "it";
    return rest.map((s, i) => (typeof s === "number" ? `[${s}]` : WORD.test(s) ? (i ? "." : "") + s : `[${data(s)}]`)).join("");
}

/** A name the sentence prints as a word: a field, an effect or a kind the lifter makes. Any other is quoted as data. */
const WORD = /^[A-Za-z][A-Za-z0-9_-]*$/;

/** A name as a word when it is one, else quoted as data. */
const word = (s: string): string => (WORD.test(s) ? s : data(s));

/** What one element of a list is called. */
function elementWords(list: TreeField): string {
    const names: Record<string, string> = {
        argv: "argument", paths: "path", secrets: "secret", "env.set": "variable set", "effects.pairs": "effect",
        "effects.reads": "resource read", "effects.writes": "resource written",
    };
    return names[list.join(".")] ?? `entry of ${fieldWords(list)}`;
}

/** A constant as quoted data on one line: JSON, with every code point JSON leaves raw that is a control, a format
 *  character (bidi controls included) or a line or paragraph separator written as its `\u` escape too. */
const data = (v: TreeScalar): string => JSON.stringify(v).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (ch) => [...Array(ch.length).keys()].map((i) => "\\u" + ch.charCodeAt(i).toString(16).padStart(4, "0")).join(""));

/** Constants as quoted data, joined `a, b or c`. */
function valuesWords(vs: readonly TreeScalar[]): string {
    const q = vs.map(data);
    return q.length <= 1 ? (q[0] ?? "nothing") : `${q.slice(0, -1).join(", ")} or ${q.at(-1)}`;
}

/** A bound on the time, in the person's own time zone. */
const timeWords = (until: boolean, at: string): string => `${until ? "until" : "from"} ${localInstant(at)}`;

/** Say one node; `nested` wraps a compound in parentheses so the reader can tell where it ends. */
function say(t: PolicyTree, nested: boolean): string {
    switch (t.op) {
        case "all": case "any": {
            const one = t.op === "any" && t.re ? t.of[1] : undefined;
            if (one?.op === "startsWith") {
                // One regex that a missing argument matches too. An empty prefix is every text, so the argument does not matter at all.
                const s = `${one.values.includes("") ? `${fieldWords(one.field)} is anything` : say(one, false)}, or is missing`;
                return nested ? `(${s})` : s;
            }
            if (t.of.length === 0) return t.op === "all" ? "always" : "never";
            if (t.of.length === 1) return say(t.of[0], nested);
            const s = t.of.map((x) => say(x, true)).join(t.op === "all" ? ", and " : ", or ");
            return nested ? `(${s})` : s;
        }
        case "not": {
            const x = t.of;
            if (x.op === "is") return `${fieldWords(x.field)} is not ${data(x.value)}`;
            if (x.op === "oneOf") return `${fieldWords(x.field)} is none of ${valuesWords(x.values)}`;
            if (x.op === "time") return timeWords(!x.cmp.startsWith("<"), x.at);
            return `not (${say(x, false)})`;
        }
        case "is": return `${fieldWords(t.field)} is ${data(t.value)}`;
        case "oneOf": return `${fieldWords(t.field)} is one of ${valuesWords(t.values)}`;
        case "startsWith": return `${fieldWords(t.field)} starts with ${valuesWords(t.values)}`;
        case "under": return `${fieldWords(t.field)} is below ${data(t.value)}`;
        case "argCount": {
            const v = t.values;
            const n = v.length === 1 ? v[0] : Math.max(...v);
            return `there ${n === 1 ? "is" : "are"} ${v.length === 1 ? "exactly" : "at most"} ${n} argument${n === 1 ? "" : "s"}`;
        }
        case "some": case "every": {
            const noun = elementWords(t.list);
            if (t.test.op === "all" && t.test.of.length === 0) return t.op === "some" ? `there is some ${noun}` : `every ${noun} has: anything`;
            return `${t.op === "some" ? "some" : "every"} ${noun} has: ${say(t.test, true)}`;
        }
        case "has": return `its effects include ${word(t.effect)}${t.kind === undefined ? "" : ` on ${word(t.kind)}`}`;
        case "uses": return `it uses the secret ${data(t.name)}`;
        case "unknown": return "its effects are unknown";
        case "time": return timeWords(t.cmp.startsWith("<"), t.at);
        default: return `an unknown node`;
    }
}

/** The tree in words, one line, every constant quoted as data (a line break in one is its `\n` escape). */
export function renderSentence(tree: PolicyTree, _consumer: LiftConsumer): string {
    return say(tree, false);
}
