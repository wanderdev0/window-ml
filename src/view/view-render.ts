// view-render.ts — the reference render: a checked template bound to a value, drawn as a tree of elements and text
// cells, each cell carrying the class the spec gives it (LITERAL, VERBATIM, ABSENT).
//
// docs/spec/PROVENANCE_TEMPLATES.md, "Value classes" and "The interpreter's proof obligation". It is the meaning of a
// template that the drawn view (slice 1's PR 7) puts on screen and the differential test holds against TSX's own emit
// (tests/view-render.test.mjs). Pure: it draws only a template level 2 accepted against this value, and throws on
// anything else, since drawing past a failed check is the bug the check exists to prevent.

import { VIEW_MAX_ITEMS, type Chain, type ViewAttr, type ViewNode } from "./view-node";
import { resolveChain } from "./view-value";
import type { Totals } from "./view-table";
import { pointerOriginClass } from "../tools/tool-registry";

/** Where a COMPUTED leaf came from: the step whose cell returned the bound value. Every field is read from the worker's
 *  state or the stored step, never from the template or the value; a field that is not known is absent. */
export interface ComputedFrom { tool?: string; step?: number; seq?: number }

/** The origin of the bound value, which decides the class of every leaf and attribute drawn from it: VERBATIM only for
 *  a direct tool call's output (`pointerOriginClass`), COMPUTED for anything else. */
export type ViewOrigin = { cls: "verbatim" } | { cls: "computed"; from?: ComputedFrom };

/** The origin a draw takes when its caller does not know one: COMPUTED, the weaker form, never a mark that was not earned. */
export const UNKNOWN_ORIGIN: ViewOrigin = Object.freeze({ cls: "computed" as const });

/**
 * The origin of a value held under a pointer of this tool: the ONE place compile and draw turn a tool name into a class.
 * @param {unknown} tool The tool the stored step names.
 * @param {{ step?: number; seq?: number }} [at] The step, for a COMPUTED origin's tip and click.
 * @returns {ViewOrigin} VERBATIM for a direct call's output (`pointerOriginClass`), otherwise COMPUTED carrying where it came from.
 */
export function viewOriginOf(tool: unknown, at: { step?: number; seq?: number } = {}): ViewOrigin {
    if (pointerOriginClass(tool) === "direct") return { cls: "verbatim" };
    return { cls: "computed", from: { ...(typeof tool === "string" && tool ? { tool } : {}), ...(at.step !== undefined ? { step: at.step } : {}), ...(at.seq !== undefined ? { seq: at.seq } : {}) } };
}

/** A drawn cell: LITERAL text the model wrote, a VERBATIM or COMPUTED leaf of the value (with its chain), the ABSENT marker, or the
 *  renderer's own CAPPED note where an iteration drew `drawn` of this place's `of` items (`drawn` may be 0). */
export type DrawnCell =
    | { cls: "literal"; text: string }
    | { cls: "capped"; chain: string; drawn: number; of: number }
    | { cls: "verbatim"; text: string; chain: string; scalar: "string" | "number" | "boolean" | "null" }
    | { cls: "computed"; text: string; chain: string; scalar: "string" | "number" | "boolean" | "null"; from?: ComputedFrom }
    | { cls: "absent"; chain: string };

/** A drawn attribute: LITERAL (a string the model wrote), VERBATIM (a value's string, with its chain) or COMPUTED (the
 *  same, from a value the run's code made). */
export type DrawnAttr =
    | { cls: "literal"; text: string }
    | { cls: "verbatim"; text: string; chain: string }
    | { cls: "computed"; text: string; chain: string; from?: ComputedFrom }
    | { cls: "absent"; chain: string };

/** A drawn element: a component of the vocabulary, its drawn attributes, and its children in order. */
export interface DrawnEl { name: string; attrs: Record<string, DrawnAttr>; children: Drawn[] }

/** A node of a drawn view. */
export type Drawn = DrawnEl | DrawnCell;

/**
 * A scalar drawn as its JSON text (the spec's "A scalar is drawn as its JSON text"): a string as itself, a number as
 * JSON writes it (`19.50` parsed draws `19.5`), `null`, `true`, `false`.
 *
 * @param {string | number | boolean | null} v The scalar.
 * @returns {string} Its drawn text.
 */
export function scalarText(v: string | number | boolean | null): string {
    return typeof v === "string" ? v : JSON.stringify(v);
}

/**
 * Draw a checked template against the value level 2 accepted it for.
 *
 * @param {ViewNode} tree The checked tree (`checkTemplate(...).tree`).
 * @param {unknown} data The value bound as `data`.
 * @param {ViewOrigin} [origin] Where the value came from; COMPUTED when not given, so a caller that does not know draws no VERBATIM mark.
 * @param {Totals} [totals] The true length of each array that holds only its source's first part, as the check was given it.
 * @returns {Drawn} The drawn view.
 */
export function renderView(tree: ViewNode, data: unknown, origin: ViewOrigin = UNKNOWN_ORIGIN, totals?: Totals): Drawn {
    const env = new Map<string, unknown>([["data", data]]);
    const out = draw(tree, env, new Map([["data", ""]]), new Map(), origin, totals);
    if (out.length !== 1) throw new Error("a view draws one root element");
    return out[0];
}

function resolve(chain: Chain, env: Map<string, unknown>): { v: unknown } | { absent: true } {
    if (!env.has(chain.root)) throw new Error(`${chain.text}: the root is not bound`);
    const r = resolveChain(env.get(chain.root), chain);
    if (!r.ok) throw new Error(`${chain.text}: ${r.why} (the level-2 check did not pass)`);
    return "absent" in r ? { absent: true } : { v: r.v };
}

function drawAttr(a: ViewAttr, env: Map<string, unknown>, origin: ViewOrigin): DrawnAttr {
    if (a.k === "lit") return { cls: "literal", text: a.text };
    const r = resolve(a.chain, env);
    if ("absent" in r) return { cls: "absent", chain: a.chain.text };
    if (typeof r.v !== "string") throw new Error(`${a.chain.text}: not a string (the level-2 check did not pass)`);
    return origin.cls === "verbatim" ? { cls: "verbatim", text: r.v, chain: a.chain.text }
        : { cls: "computed", text: r.v, chain: a.chain.text, ...(origin.from ? { from: origin.from } : {}) };
}

/** Each `.map` node's share of VIEW_MAX_ITEMS: how many it has handed out, and how many each place got. */
type Budget = Map<ViewNode, { used: number; byPlace: Map<string, number> }>;

/**
 * How many items a `.map` node draws at one place: the walk's own allotment (view-value.ts `checkAgainst`), which takes
 * items in document order until the node has VIEW_MAX_ITEMS in all, each place once. A place is the binding of the
 * iterated chain's root (`data` is one place, each item a `.map` drew is another), never the array's identity: the
 * same array at two places counts twice, as the walk counts it, and a place drawn again (a chain from `data` inside an
 * outer iteration) draws the same items again.
 */
function allot(budget: Budget, n: ViewNode, place: string, length: number): number {
    let b = budget.get(n);
    if (!b) budget.set(n, b = { used: 0, byPlace: new Map() });
    const had = b.byPlace.get(place);
    if (had !== undefined) return had;
    const take = Math.min(length, VIEW_MAX_ITEMS - b.used);
    b.used += take;
    b.byPlace.set(place, take);
    return take;
}

/** `places` maps each bound root (`data`, a `.map` parameter) to the place of its binding, beside `env`. */
function draw(n: ViewNode, env: Map<string, unknown>, places: Map<string, string>, budget: Budget, origin: ViewOrigin, totals?: Totals): Drawn[] {
    switch (n.k) {
        case "lit": return [{ cls: "literal", text: n.text }];
        case "slot": {
            const r = resolve(n.chain, env);
            if ("absent" in r) return [{ cls: "absent", chain: n.chain.text }];
            const v = r.v;
            if (!(v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean"))
                throw new Error(`${n.chain.text}: not a scalar (the level-2 check did not pass)`);
            const scalar = v === null ? "null" : typeof v as "string" | "number" | "boolean";
            return [origin.cls === "verbatim" ? { cls: "verbatim", text: scalarText(v), chain: n.chain.text, scalar }
                : { cls: "computed", text: scalarText(v), chain: n.chain.text, scalar, ...(origin.from ? { from: origin.from } : {}) }];
        }
        case "map": {
            const r = resolve(n.over, env);
            if ("absent" in r || !Array.isArray(r.v)) throw new Error(`${n.over.text}: not an array (the level-2 check did not pass)`);
            const at = places.get(n.over.root) ?? "";
            const take = allot(budget, n, at, r.v.length);
            const drawn = r.v.slice(0, take).flatMap((item, k) =>
                draw(n.body, new Map(env).set(n.param, item), new Map(places).set(n.param, `${at}/${n.over.text}#${k}`), budget, origin, totals));
            const of = totals?.get(r.v) ?? r.v.length;
            // never the cap drawn as the whole: a place cut, or skipped once the node's cap was spent, says so here
            return take < of ? [...drawn, { cls: "capped", chain: n.over.text, drawn: take, of }] : drawn;
        }
        case "el": {
            const attrs: Record<string, DrawnAttr> = {};
            for (const [k, a] of Object.entries(n.attrs)) attrs[k] = drawAttr(a, env, origin);
            const children = n.children.flatMap(c => draw(c, env, places, budget, origin, totals));
            // a root fragment lays its children out as a Stack does (view-compile.ts)
            return [{ name: n.name === "<>" ? "Stack" : n.name, attrs, children }];
        }
    }
}
