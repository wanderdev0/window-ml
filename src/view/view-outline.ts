// view-outline.ts — what a compile answers besides errors: the shape a template requires, and an outline of what it draws.
//
// docs/spec/PROVENANCE_TEMPLATES.md, "What the model gets back". Both are functions of the template's checked tree, so
// their size grows with the template and never with the data; neither carries a value. `requires` is printed in the
// `schema` stage's notation, with the template-only leaf kinds of the coordinator's ruling B (2026-12-05): `scalar`
// where a slot draws text, `url` at an `href` or `src`. The value's own kinds are the level-2 check's to print.

import { VIEW_MAX_ERRORS, VIEW_MAX_KEY_CHARS, VIEW_MAX_KEYS, type Chain, type ChainNeed, type ChainUse, type MapCount, type ViewError, type ViewNode } from "./view-node";

type Step = { t: "key"; key: string; opt: boolean } | { t: "idx"; opt: boolean } | { t: "each"; opt: boolean };
type At = { line: number; col: number };
type RNode =
    | { k: "obj"; props: Map<string, { n: RNode | null; opt: boolean }>; at: At }
    | { k: "arr"; el: RNode | null; at: At }
    | { k: "leaf"; need: "scalar" | "url"; at: At; path: string };

const IDENT_KEY = /^[A-Za-z_$][\w$]*$/;

/** A chain's path from `data`, through the `.map` scopes it is inside: keys, indices, and an "each" per iteration. */
function absSteps(chain: Chain, scope: { param: string; over: Chain }[]): Step[] {
    let steps: Step[] = [];
    if (chain.root !== "data") {
        const i = scope.map(s => s.param).lastIndexOf(chain.root);
        if (i < 0) return [];
        steps = [...absSteps(scope[i].over, scope.slice(0, i)), { t: "each", opt: false }];
    }
    for (const p of chain.parts) {
        if (p.optional && steps.length) steps[steps.length - 1] = { ...steps[steps.length - 1], opt: true };
        steps.push(typeof p.key === "number" ? { t: "idx", opt: false } : { t: "key", key: p.key, opt: false });
    }
    return steps;
}

/**
 * A chain's absolute path from `data` as one string, the same for every chain that reads the same place (`data.items`
 * then `item.price` and `data.items[0].price` differ: an "each" step is not an index). The level-2 check keys the
 * value's own kinds by it.
 *
 * @param {Chain} chain The chain.
 * @param {{ param: string, over: Chain }[]} scope The `.map` scopes it is inside, outermost first.
 * @returns {string} The path's key.
 */
export function stepsKey(chain: Chain, scope: { param: string; over: Chain }[]): string {
    return absSteps(chain, scope).map(s => s.t === "key" ? `.${JSON.stringify(s.key)}` : s.t === "idx" ? "[#]" : "[*]").join("");
}

const kindWord = (n: RNode): string => n.k === "obj" ? "an object" : n.k === "arr" ? "an array" : "a value";

/**
 * The shape a template requires of its data, from the chains it reads in admitted places, in the `schema` notation;
 * and an error for a path the template reads two incompatible ways (as a value here, as an object there).
 *
 * @param {ChainUse[]} uses The chains the level-1 check recorded.
 * @returns {{ text: string, errors: ViewError[] }} The shape, and any conflict found.
 */
export function requiresOf(uses: ChainUse[], leafKinds?: Map<string, string>): { text: string; errors: ViewError[] } {
    const errors: ViewError[] = [];
    const holder: { n: RNode | null } = { n: null };
    for (const u of uses) {
        if (u.need === "any") continue;
        const steps = absSteps(u.chain, u.scope);
        const need: ChainNeed = u.need;
        const at = { line: u.chain.line, col: u.chain.col };
        const conflict = (have: RNode, wanted: RNode["k"]) => errors.push({
            line: at.line, col: at.col, endLine: u.chain.endLine, endCol: u.chain.endCol, construct: "shape-conflict",
            text: `${u.chain.text} reads ${wanted === "obj" ? "an object" : wanted === "arr" ? "an array" : "a value"} where L${have.at.line}:${have.at.col} reads ${kindWord(have)}`,
        });
        // A slot is where a node hangs: the root, an object's key, an array's element. Walk the steps through slots,
        // creating each node as the kind its step needs, and stop at the first conflict.
        type Slot = { get(): RNode | null; set(n: RNode): void };
        let slot: Slot = { get: () => holder.n, set: n => { holder.n = n; } };
        let ok = true;
        for (const st of steps) {
            const wantK = st.t === "key" ? "obj" : "arr";
            let node = slot.get();
            if (!node) { node = wantK === "obj" ? { k: "obj", props: new Map(), at } : { k: "arr", el: null, at }; slot.set(node); }
            if (node.k !== wantK) { conflict(node, wantK); ok = false; break; }
            if (node.k === "obj" && st.t === "key") {
                const props = node.props;
                let entry = props.get(st.key);
                if (!entry) { entry = { n: null, opt: st.opt }; props.set(st.key, entry); }
                else entry.opt = entry.opt && st.opt;
                const e = entry;
                slot = { get: () => e.n, set: n => { e.n = n; } };
            } else if (node.k === "arr") {
                const a = node;
                slot = { get: () => a.el, set: n => { a.el = n; } };
            }
        }
        if (!ok) continue;
        const fresh: RNode = need === "array" ? { k: "arr", el: null, at } : { k: "leaf", need: need === "scalar" ? "scalar" : "url", at, path: stepsKey(u.chain, u.scope) };
        const have = slot.get();
        if (!have) slot.set(fresh);
        else if (have.k !== fresh.k) conflict(have, fresh.k);
        else if (have.k === "leaf" && fresh.k === "leaf" && have.need !== fresh.need) have.need = "url"; // a URL is a scalar string
    }
    return { text: holder.n ? render(holder.n, leafKinds) : "{}", errors };
}

/** The shape in the `schema` notation; with `leafKinds`, each leaf the value was checked at prints the value's kinds. */
function render(n: RNode | null, leafKinds?: Map<string, string>): string {
    if (!n) return "unknown";
    if (n.k === "leaf") return leafKinds?.get(n.path) ?? n.need;
    if (n.k === "arr") return `${n.el ? render(n.el, leafKinds) : "unknown"}[]`;
    if (!n.props.size) return "{}";
    const parts = [...n.props].map(([k, v]) => `${IDENT_KEY.test(k) ? k : JSON.stringify(k)}${v.opt ? "?" : ""}: ${render(v.n, leafKinds)}`);
    return `{ ${parts.join(", ")} }`;
}

/**
 * An iteration's count as the outline says it: `N` when every item was walked, else `n of N`, with `+` when N is a
 * lower bound.
 *
 * @param {MapCount} c The count.
 * @returns {string} The text inside the parentheses.
 */
export function countText(c: MapCount): string {
    return c.n === c.of && !c.atLeast ? `${c.of}` : `${c.n} of ${c.of}${c.atLeast ? "+" : ""}`;
}

/**
 * An outline of what a checked template draws: components, LITERAL text as `lit`, each slot as its chain, each
 * iteration as `<El> per <chain>`, with a count after the chain where `counts` gives one (the level-2 check's).
 *
 * @param {ViewNode} tree The checked tree.
 * @param {Map<ViewNode, MapCount>} [counts] Each iteration's items, by its node: `(N)`, or `(n of N)` past the cap,
 *   `(n of N+)` when an enclosing iteration was capped too.
 * @returns {string} The outline, one line.
 */
export function outlineOf(tree: ViewNode, counts?: Map<ViewNode, MapCount>): string {
    const head = (n: Extract<ViewNode, { k: "el" }>): string => {
        const a = n.attrs.href ?? n.attrs.src;
        if (n.name === "Link" || n.name === "Image") return `${n.name}(${a ? (a.k === "chain" ? a.chain.text : "lit") : ""})`;
        return n.name;
    };
    const inner = (n: Extract<ViewNode, { k: "el" }>): string | null => {
        if (n.name === "Image") return null;
        if (n.name === "Table") {
            const heads = n.children.filter(c => c.k === "el" && c.name === "Th").length;
            return `[${[`Th ${heads}`, ...n.children.slice(heads).map(one)].join("; ")}]`;
        }
        if (n.name === "Tr") return n.children.map(one).join(", ");
        const cells = n.name === "Text" || n.name === "Li" || n.name === "Link";
        const kids = n.children.map(one);
        if (cells) return kids.join(", ");
        return `[${kids.join("; ")}]`;
    };
    const one = (n: ViewNode): string => {
        switch (n.k) {
            case "lit": return "lit";
            case "slot": return n.chain.text;
            case "map": {
                const c = counts?.get(n);
                const b = n.body;
                const label = `${b.k === "el" ? head(b) : one(b)} per ${n.over.text}${c === undefined ? "" : ` (${countText(c)})`}`;
                const body = b.k === "el" ? inner(b) : null;
                return body === null || body === "" ? label : `${label}: ${body}`;
            }
            case "el": {
                // a cell is its content: one part as itself, several joined, so a row reads as its columns
                if (n.name === "Td") return n.children.map(one).join(" + ") || "empty";
                if (n.name === "Tr") return `Tr[${inner(n)}]`;
                const body = inner(n);
                if (body === null) return head(n);
                const cells = n.name === "Text" || n.name === "Li" || n.name === "Link";
                if (cells && n.name === "Link" && body === "") return head(n);
                return cells ? `${head(n)}[${body}]` : `${head(n)}${body}`;
            }
        }
    };
    return one(tree);
}

/**
 * The error lines of a compile that failed: a count, then one line per error up to the cap, then how many more.
 *
 * @param {ViewError[]} errors In position order.
 * @returns {string} `not compiled, N errors` and the lines.
 */
export function formatErrors(errors: ViewError[]): string {
    const head = `not compiled, ${errors.length} error${errors.length === 1 ? "" : "s"}`;
    const shown = errors.slice(0, VIEW_MAX_ERRORS).map(errorLine);
    const more = errors.length > VIEW_MAX_ERRORS ? [`+${errors.length - VIEW_MAX_ERRORS} more`] : [];
    return [head, ...shown, ...more].join("\n");
}

/**
 * One error's line in an answer: its place in the template and its text; an error about the handle (line 0) has no place.
 *
 * @param {{ line: number; col: number; text: string }} e The error.
 * @returns {string} `L3:12 <text>`, or the text alone.
 */
export function errorLine(e: { line: number; col: number; text: string }): string {
    return e.line ? `L${e.line}:${e.col} ${e.text}` : e.text;
}

/**
 * One key name as a key list shows it: as written when it is a plain identifier within VIEW_MAX_KEY_CHARS, else quoted,
 * and past the cap cut (never inside a surrogate pair) with how many code units were left out.
 *
 * @param {string} k The key.
 * @returns {string} `name`, `"a key"` or `"the first 64…"…(+N chars)`.
 */
export function formatKeyName(k: string): string {
    if (k.length <= VIEW_MAX_KEY_CHARS) return IDENT_KEY.test(k) ? k : JSON.stringify(k);
    let end = VIEW_MAX_KEY_CHARS;
    const c = k.charCodeAt(end - 1);
    if (c >= 0xd800 && c <= 0xdbff) end--;
    return `${JSON.stringify(k.slice(0, end))}…(+${k.length - end} chars)`;
}

/**
 * A key list for an error, capped: at most VIEW_MAX_KEYS names, then how many more, each name cut at VIEW_MAX_KEY_CHARS.
 * Key names can be data (an object keyed by email address, a hostile page's prompt), which is why the list and each name
 * are capped (the spec's red-team row "The compile answer as an oracle").
 *
 * @param {string[]} keys The keys at the failing level, in order.
 * @returns {string} `keys: a, b, c` or `keys: a, …, t, +3 more`.
 */
export function formatKeyList(keys: string[]): string {
    const shown = keys.slice(0, VIEW_MAX_KEYS).map(formatKeyName);
    const more = keys.length > VIEW_MAX_KEYS ? `, +${keys.length - VIEW_MAX_KEYS} more` : "";
    return keys.length ? `keys: ${shown.join(", ")}${more}` : "no keys";
}
