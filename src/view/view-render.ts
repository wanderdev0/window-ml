// view-render.ts — the reference render: a checked template bound to a value, drawn as a tree of elements and text
// cells, each cell carrying the class the spec gives it (LITERAL, VERBATIM, ABSENT).
//
// docs/spec/PROVENANCE_TEMPLATES.md, "Value classes" and "The interpreter's proof obligation". It is the meaning of a
// template that the drawn view (slice 1's PR 7) puts on screen and the differential test holds against TSX's own emit
// (tests/view-render.test.mjs). Pure: it draws only a template level 2 accepted against this value, and throws on
// anything else, since drawing past a failed check is the bug the check exists to prevent.

import type { Chain, ViewAttr, ViewNode } from "./view-node";
import { resolveChain } from "./view-value";

/** A drawn cell: LITERAL text the model wrote, a VERBATIM leaf of the value (with its chain), or the ABSENT marker. */
export type DrawnCell =
    | { cls: "literal"; text: string }
    | { cls: "verbatim"; text: string; chain: string; scalar: "string" | "number" | "boolean" | "null" }
    | { cls: "absent"; chain: string };

/** A drawn attribute: LITERAL (a string the model wrote) or VERBATIM (a value's string, with its chain). */
export type DrawnAttr = { cls: "literal"; text: string } | { cls: "verbatim"; text: string; chain: string } | { cls: "absent"; chain: string };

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
 * @returns {Drawn} The drawn view.
 */
export function renderView(tree: ViewNode, data: unknown): Drawn {
    const env = new Map<string, unknown>([["data", data]]);
    const out = draw(tree, env);
    if (out.length !== 1) throw new Error("a view draws one root element");
    return out[0];
}

function resolve(chain: Chain, env: Map<string, unknown>): { v: unknown } | { absent: true } {
    if (!env.has(chain.root)) throw new Error(`${chain.text}: the root is not bound`);
    const r = resolveChain(env.get(chain.root), chain);
    if (!r.ok) throw new Error(`${chain.text}: ${r.why} (the level-2 check did not pass)`);
    return "absent" in r ? { absent: true } : { v: r.v };
}

function drawAttr(a: ViewAttr, env: Map<string, unknown>): DrawnAttr {
    if (a.k === "lit") return { cls: "literal", text: a.text };
    const r = resolve(a.chain, env);
    if ("absent" in r) return { cls: "absent", chain: a.chain.text };
    if (typeof r.v !== "string") throw new Error(`${a.chain.text}: not a string (the level-2 check did not pass)`);
    return { cls: "verbatim", text: r.v, chain: a.chain.text };
}

function draw(n: ViewNode, env: Map<string, unknown>): Drawn[] {
    switch (n.k) {
        case "lit": return [{ cls: "literal", text: n.text }];
        case "slot": {
            const r = resolve(n.chain, env);
            if ("absent" in r) return [{ cls: "absent", chain: n.chain.text }];
            const v = r.v;
            if (!(v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean"))
                throw new Error(`${n.chain.text}: not a scalar (the level-2 check did not pass)`);
            return [{ cls: "verbatim", text: scalarText(v), chain: n.chain.text, scalar: v === null ? "null" : typeof v as "string" | "number" | "boolean" }];
        }
        case "map": {
            const r = resolve(n.over, env);
            if ("absent" in r || !Array.isArray(r.v)) throw new Error(`${n.over.text}: not an array (the level-2 check did not pass)`);
            return r.v.flatMap(item => draw(n.body, new Map(env).set(n.param, item)));
        }
        case "el": {
            const attrs: Record<string, DrawnAttr> = {};
            for (const [k, a] of Object.entries(n.attrs)) attrs[k] = drawAttr(a, env);
            const children = n.children.flatMap(c => draw(c, env));
            // a root fragment lays its children out as a Stack does (view-compile.ts)
            return [{ name: n.name === "<>" ? "Stack" : n.name, attrs, children }];
        }
    }
}
