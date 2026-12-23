// view-value.ts — the view language's level 2: a level-1 result checked against the value it would draw, and the
// value's own kinds and counts for the compile answer.
//
// docs/spec/PROVENANCE_TEMPLATES.md, "Two levels", "Compile versus fallback" and "The interpreter's proof obligation".
// Every chain the level-1 check recorded is resolved against the value, through the `.map` scopes it is inside, over
// OWN keys only: an object's own JSON keys, an array's indices. What comes back to the model is shape only (kinds, key
// names, counts, item positions), never a value. Pure: the worker hands in the value it resolved from a handle.

import {
    VIEW_MAX_ITEMS, VIEW_MAX_KEY_CHARS, type Chain, type ChainNeed, type ChainUse, type Level1, type MapCount, type ViewError, type ViewNode,
} from "./view-node";
import { formatKeyList, outlineOf, requiresOf, stepsKey } from "./view-outline";
import { chainText, isHttpUrl } from "./view-compile";
import type { Totals } from "./view-table";

/** One place a chain's root stands: the value there, and where it came from (`item 3 of data.items`), for an error. */
interface Binding { v: unknown; where: string }

/** The bindings of one `.map` parameter, capped, with what they were taken from. */
interface Walked { list: Binding[]; of: number; atLeast: boolean }

/** What a chain resolved to at one binding: a value, ABSENT through an optional link, or why it failed. */
type Resolved = { ok: true; v: unknown } | { ok: true; absent: true } | { ok: false; why: string };

/** What the level-2 check answers. */
export interface Level2 {
    /** Level 1's errors and level 2's, in position order. */
    errors: ViewError[];
    /** Each `.map` node's items over every place it iterates (a nested iteration counts its items in all). */
    counts: Map<ViewNode, MapCount>;
    /** The required shape with the value's own kind at each leaf; present when there are no errors. */
    requires?: string;
    /** The outline with each iteration's count; present when there are no errors. */
    draws?: string;
}

/** The kind word of a JSON value, as an error names it: "a string", "an object", "null". */
export function kindOf(v: unknown): string {
    if (v === null) return "null";
    if (Array.isArray(v)) return "an array";
    switch (typeof v) {
        case "string": return "a string";
        case "number": return "a number";
        case "boolean": return "a boolean";
        case "undefined": return "nothing";
        case "object": return isPlainObject(v) ? "an object" : "a value that is not JSON";
        default: return "a value that is not JSON";
    }
}

/** The kind as the `requires` line prints it, in the `schema` notation: `string`, `number`, `boolean`, `null`. */
function leafKind(v: unknown): string {
    if (v === null) return "null";
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return typeof v;
    return Array.isArray(v) ? "array" : "object";
}

/** A JSON object: an object whose prototype is Object.prototype or null (what JSON.parse makes), never an array. */
function isPlainObject(v: unknown): v is Record<string, unknown> {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
    const p = Object.getPrototypeOf(v);
    return p === Object.prototype || p === null;
}

/** An image the output carries: an http(s) URL the worker fetches, or a `data:image/` URL in the value. */
export function isImageRef(v: unknown): boolean {
    return typeof v === "string" && (isHttpUrl(v) || /^data:image\/[a-z0-9.+-]+[;,]/i.test(v));
}

/** For a table's row read by position (`r[1]`, as a cell array is read in code): the same cell by its column's name, or
 *  "" where there is no such column, its name is too long to print whole, or what is read is the table itself. */
function byName(cur: object, chain: Chain, k: number, columns?: readonly unknown[]): string {
    if (chain.root === "data" && !k) return "";
    const at = chain.parts[k].key, name = typeof at === "number" ? columns?.[at] : undefined;
    if (typeof name !== "string" || name.length > VIEW_MAX_KEY_CHARS || !Object.hasOwn(cur, name)) return "";
    return `; a row is read by column name: ${chainText(chain.root, [...chain.parts.slice(0, k), { key: name, optional: false }])}`;
}

/**
 * Resolve one chain from one binding of its root, over own keys only. An object's key must be its own (`__proto__`
 * and `constructor` are keys only where the JSON wrote them); an array takes an index below its length and nothing
 * else (`.length` is computation, slice 6).
 */
function resolveFrom(b: Binding, chain: Chain, totals?: Totals, columns?: readonly unknown[]): Resolved {
    let cur: unknown = b.v;
    let path = chain.root;
    for (let k = 0; k < chain.parts.length; k++) {
        const p = chain.parts[k];
        if (p.optional && (cur === null || cur === undefined)) return { ok: true, absent: true };
        // a link followed by `?.` may be missing: `data.discount?.amount` draws ABSENT where there is no discount
        const mayLack = chain.parts[k + 1]?.optional === true;
        const step = typeof p.key === "number" ? `${path}[${p.key}]` : `${path}.${p.key}`;
        if (Array.isArray(cur)) {
            if (typeof p.key === "number") {
                const total = totals?.get(cur) ?? cur.length;
                // past the rows held but inside the source: never ABSENT, since the row exists
                if (p.key >= cur.length && p.key < total) return { ok: false, why: `${path} holds its first ${cur.length} of ${total} rows; ${step} is past them` };
                if (p.key >= cur.length) return mayLack ? { ok: true, absent: true } : { ok: false, why: `${path} has ${total} item${total === 1 ? "" : "s"}; ${step} is past the end` };
                cur = cur[p.key];
            } else if (p.key === "length") {
                return { ok: false, why: `${step} is not in the view language; it counts the items` };
            } else return { ok: false, why: `${path} is an array; it has no key ${JSON.stringify(p.key)}` };
        } else if (isPlainObject(cur)) {
            const key = String(p.key);
            if (!Object.hasOwn(cur, key)) return mayLack ? { ok: true, absent: true }
                : { ok: false, why: `${path} has no key ${JSON.stringify(key)}; ${formatKeyList(Object.keys(cur))}${byName(cur, chain, k, columns)}` };
            cur = cur[key];
        } else {
            return { ok: false, why: `${path} is ${kindOf(cur)}; it has no ${typeof p.key === "number" ? `item [${p.key}]` : `key ${JSON.stringify(p.key)}`}` };
        }
        path = step;
    }
    return { ok: true, v: cur };
}

/**
 * Resolve a chain from the value its root is bound to: the value, ABSENT, or why it failed (the level-2 check's rules,
 * for a renderer that draws only what level 2 accepted).
 *
 * @param {unknown} rootValue The value bound to the chain's root.
 * @param {Chain} chain The chain.
 * @returns {{ ok: true, v: unknown } | { ok: true, absent: true } | { ok: false, why: string }} What it resolved to.
 */
export function resolveChain(rootValue: unknown, chain: Chain): Resolved {
    return resolveFrom({ v: rootValue, where: "" }, chain);
}

/** Why a resolved value does not fit what its place needs, or null when it fits. */
function misfit(text: string, need: ChainNeed, v: unknown): string | null {
    switch (need) {
        case "any": return null;
        case "array": return Array.isArray(v) ? null : `${text} is ${kindOf(v)}; .map needs an array`;
        case "scalar":
            return v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean"
                ? null : `${text} is ${kindOf(v)}; a slot draws a string, a number, a boolean or null`;
        case "url":
            return typeof v === "string" && isHttpUrl(v) ? null
                : typeof v === "string" ? `${text} is a string that is not an http(s) URL; href needs one` : `${text} is ${kindOf(v)}; href needs an http(s) URL`;
        case "image":
            return isImageRef(v) ? null
                : typeof v === "string" ? `${text} is a string that is neither an http(s) URL nor a data:image URL; src needs one` : `${text} is ${kindOf(v)}; src needs an image URL`;
    }
}

/**
 * The level-2 check of a template against a value: every chain the level-1 check recorded is resolved at every place
 * its root stands, and its kind checked against what its place needs. One error per chain (its first failing place),
 * at the chain's span, merged with level 1's errors in position order.
 *
 * @param {Level1} l1 The level-1 result (refused or not: level 2 runs over the chains it could read).
 * @param {unknown} value The value bound as `data`, as JSON parsed it or a table's rows as objects (view-table.ts).
 * @param {Totals} [totals] The true length of each array that holds only its source's first part.
 * @returns {Level2} The errors; with none, the shape with the value's kinds and the outline with counts.
 */
export function checkAgainst(l1: Level1, value: unknown, totals?: Totals): Level2 {
    const errors: ViewError[] = [];
    const memo = new Map<string, Walked>();
    // only a table has totals; its columns, in order, name the cell a positional read meant
    const columns = totals && isPlainObject(value) && Array.isArray(value.columns) ? value.columns as unknown[] : undefined;
    /** Every binding of a chain's root: `data` once, a `.map` parameter once per item of every place it iterates, up to
     *  VIEW_MAX_ITEMS in all, in document order (the order renderView draws them in). */
    const walk = (use: { chain: Chain; scope: ChainUse["scope"] }): Walked => {
        if (use.chain.root === "data") return { list: [{ v: value, where: "" }], of: 1, atLeast: false };
        const i = use.scope.map(s => s.param).lastIndexOf(use.chain.root);
        if (i < 0) return { list: [], of: 0, atLeast: false };
        const over = use.scope[i].over;
        const key = `${i}|${over.line}:${over.col}|${over.text}`;
        const hit = memo.get(key);
        if (hit) return hit;
        const outer = walk({ chain: over, scope: use.scope.slice(0, i) });
        const list: Binding[] = [];
        let of = 0;
        for (const b of outer.list) {
            const r = resolveFrom(b, over, totals);
            if (!r.ok || "absent" in r || !Array.isArray(r.v)) continue; // the iterated chain's own use reports it
            of += totals?.get(r.v) ?? r.v.length;
            for (let k = 0; k < r.v.length && list.length < VIEW_MAX_ITEMS; k++) list.push({ v: r.v[k], where: `item ${k} of ${over.text}${b.where ? ` in ${b.where}` : ""}` });
        }
        const out = { list, of, atLeast: outer.atLeast || outer.list.length < outer.of };
        memo.set(key, out);
        return out;
    };
    const rootBindings = (use: { chain: Chain; scope: ChainUse["scope"] }): Binding[] => walk(use).list;
    const kinds = new Map<string, Set<string>>();
    for (const use of l1.chains) {
        let failed: string | null = null;
        for (const b of rootBindings(use)) {
            const r = resolveFrom(b, use.chain, totals, columns);
            const why = !r.ok ? r.why : "absent" in r ? null : misfit(use.chain.text, use.need, r.v);
            if (why) { failed = b.where ? `${why} (in ${b.where})` : why; break; }
            if (r.ok && !("absent" in r) && use.need !== "any" && use.need !== "array") {
                const k = stepsKey(use.chain, use.scope);
                const set = kinds.get(k) ?? new Set<string>();
                set.add(leafKind(r.v));
                kinds.set(k, set);
            }
        }
        if (failed) {
            const c = use.chain;
            errors.push({ line: c.line, col: c.col, endLine: c.endLine, endCol: c.endCol, text: failed, construct: "level-2" });
        }
    }
    const all = [...l1.errors, ...errors].sort((a, b) => a.line - b.line || a.col - b.col);
    const counts = new Map<ViewNode, MapCount>();
    if (l1.tree) countMaps(l1.tree, [], counts, walk);
    if (all.length || !l1.tree) return { errors: all, counts };
    const leafKinds = new Map([...kinds].map(([k, s]) => [k, [...s].sort().join(" | ")]));
    return { errors: all, counts, requires: requiresOf(l1.chains, leafKinds).text, draws: outlineOf(l1.tree, counts) };
}

/** Count each `.map` node's items over every place it iterates, as far as the cap walked them. */
function countMaps(n: ViewNode, scope: ChainUse["scope"], counts: Map<ViewNode, MapCount>,
    walk: (u: { chain: Chain; scope: ChainUse["scope"] }) => Walked): void {
    if (n.k === "map") {
        const inner = [...scope, { param: n.param, over: n.over }];
        const w = walk({ chain: { ...n.over, root: n.param, parts: [] }, scope: inner });
        counts.set(n, { n: w.list.length, of: w.of, atLeast: w.atLeast });
        countMaps(n.body, inner, counts, walk);
    } else if (n.k === "el") for (const c of n.children) countMaps(c, scope, counts, walk);
}
