// view-node.ts — the view language's vocabulary, caps and node shapes: what a template may name, and what a checked one is.
//
// docs/spec/PROVENANCE_TEMPLATES.md is the authority: "The admitted node kinds", "The component vocabulary", "HTML
// elements" (the four classes of what is excluded) and "Slices" (slice 1 holds Stack, Row, Text, List, Li, Link and
// Image). Nothing here evaluates anything; it is the closed lists the parser and the level-1 check walk against.

import { RENDER_TABLE_ROWS } from "../table/table-data";

/** The longest template the parser reads, in characters. PROVISIONAL (the spec's "Caps"): past it, one error and no parse. */
export const VIEW_MAX_CHARS = 8000;

/** The deepest nesting of elements and `.map` bodies a template may have. PROVISIONAL (the spec's "Caps"). */
export const VIEW_MAX_DEPTH = 24;

/** How many errors a compile answer lists; the rest are counted. PROVISIONAL (the spec's "Caps"). */
export const VIEW_MAX_ERRORS = 10;

/** How many key names an error's key list names before it says how many more there are. PROVISIONAL (the spec's "Caps"). */
export const VIEW_MAX_KEYS = 20;

/** How many UTF-16 code units of one key name an error's key list shows before it cuts the name and counts the rest: a key
 *  can be a hostile page's text (a prompt), and the count cap alone would pass it whole. PROVISIONAL (the spec's "Caps"). */
export const VIEW_MAX_KEY_CHARS = 64;

/** How many items one `.map` walks and draws, in total over every place it iterates; past it the outline and the drawn
 *  view say "n of N". The same figure as `RENDER_TABLE_ROWS`, the rows of a value the panel draws for a person, which
 *  bounds the same thing; it also bounds the compile's walk, which stops here. PROVISIONAL (the spec's "Caps"). */
export const VIEW_MAX_ITEMS = RENDER_TABLE_ROWS;

/**
 * One `.map` node's count: `n` items walked (at most `VIEW_MAX_ITEMS`) of `of` at the places walked. `atLeast` when an
 * enclosing iteration was itself capped, so places past its cap were not visited and `of` is a lower bound.
 */
export interface MapCount { n: number; of: number; atLeast: boolean }

/** What a component's children may be: text and slots, other components, `Li` only, or nothing. */
export type ChildRule = "cells" | "blocks" | "items" | "none";

/** One component of the vocabulary: its children, its attributes, and which attribute takes a chain. */
export interface ComponentSpec {
    /** What may stand inside it. */
    children: ChildRule;
    /** Whether a `.map` may stand among its children (slice 1: `Stack` and `List`). */
    iterates: boolean;
    /** The attributes it takes besides `key`, each with what its value may be. */
    attrs: Record<string, "url" | "image" | "literal">;
    /** The attributes it cannot draw without. */
    required: string[];
}

/** SLICE 1's components, by name: the closed vocabulary a template's capitalised tags are checked against. */
export const VIEW_COMPONENTS: Readonly<Record<string, ComponentSpec>> = Object.freeze({
    Stack: { children: "blocks", iterates: true, attrs: {}, required: [] },
    Row: { children: "blocks", iterates: false, attrs: {}, required: [] },
    Text: { children: "cells", iterates: false, attrs: {}, required: [] },
    List: { children: "items", iterates: true, attrs: {}, required: [] },
    Li: { children: "cells", iterates: false, attrs: {}, required: [] },
    Link: { children: "cells", iterates: false, attrs: { href: "url" }, required: ["href"] },
    Image: { children: "none", iterates: false, attrs: { src: "image", alt: "literal" }, required: ["src"] },
});

/** The components of later slices, with the slice that brings each: named in the error instead of "unknown". */
export const VIEW_LATER_COMPONENTS: Readonly<Record<string, string>> = Object.freeze({
    Fields: "2", Field: "2", Stat: "2", Badge: "2", Table: "3", Th: "3", Tr: "3", Td: "3", Value: "10",
});

/** The HTML elements the spec admits from slice 2a, each with the slice-1 component that draws the same, where there is one. */
export const VIEW_HTML_LATER: Readonly<Record<string, string | null>> = Object.freeze(Object.fromEntries([
    ..."div span h1 h2 h3 h4 h5 h6 ol dl dt dd table thead tbody tfoot tr th td caption blockquote pre code strong em b i u s small sub sup br hr details summary"
        .split(" ").map(t => [t, null]),
    ["p", "Text"], ["ul", "List"], ["li", "Li"], ["a", "Link"], ["img", "Image"],
]));

/** The four classes of what breaks the guarantee (the spec's "HTML elements", rows a to d), each with its reason. */
export const VIEW_EXCLUDED_REASON: Readonly<Record<"a" | "b" | "c" | "d", string>> = Object.freeze({
    a: "a view runs and loads nothing",
    b: "a view cannot draw shapes or text of its own channel",
    c: "a slot stands only where text is drawn",
    d: "a view cannot reorder or hide drawn text",
});

/** The HTML elements excluded in every slice, by class (the spec's "HTML elements", rows a to d). */
export const VIEW_HTML_EXCLUDED: Readonly<Record<string, "a" | "b" | "c" | "d">> = Object.freeze(Object.fromEntries([
    ..."script iframe object embed form input button link meta base style audio video source".split(" ").map(t => [t, "a"]),
    ..."svg canvas math mark".split(" ").map(t => [t, "b"]),
    ..."title template option textarea noscript".split(" ").map(t => [t, "c"]),
    ["bdo", "d"],
]) as Record<string, "a" | "b" | "c" | "d">);

/** The attributes refused on every element in every slice, each with the advice its error gives. */
export const VIEW_REFUSED_ATTRS: Readonly<Record<string, string>> = Object.freeze({
    style: "a view controls arrangement, not look; the look is the person's stylesheet",
    className: "a view controls arrangement, not look; the look is the person's stylesheet",
    class: "a view controls arrangement, not look; the look is the person's stylesheet",
    id: "a view controls arrangement, not look; the look is the person's stylesheet",
    dangerouslySetInnerHTML: "a view draws text only",
    dir: "a view cannot reorder or hide drawn text",
    hidden: "a view cannot reorder or hide drawn text",
});

/** One step of a member chain: a key or an index, and whether it was reached through `?.`. */
export interface ChainPart {
    key: string | number;
    optional: boolean;
}

/** A member chain as the template wrote it: rooted at `data` or a `.map` parameter, then keys and indices. */
export interface Chain {
    /** `data`, or the name of an in-scope `.map` parameter. */
    root: string;
    parts: ChainPart[];
    /** The chain as written, normalised (`data.a?.b[0]`, `row["unit price"]`). */
    text: string;
    line: number;
    col: number;
    /** Just past the chain's last character (`ViewError`'s units). */
    endLine: number;
    endCol: number;
}

/** A node of a CHECKED template: an element, LITERAL text, a slot, or an iteration. */
export type ViewNode =
    | { k: "el"; name: string; attrs: Record<string, ViewAttr>; children: ViewNode[]; line: number; col: number }
    | { k: "lit"; text: string }
    | { k: "slot"; chain: Chain }
    | { k: "map"; over: Chain; param: string; index: string | null; body: ViewNode };

/** An attribute's value in a checked template: LITERAL text, or a chain (an `href` or `src` slot). */
export type ViewAttr = { k: "lit"; text: string } | { k: "chain"; chain: Chain };

/** What a chain must resolve to, which the level-2 check asks of the value: a scalar, an array, a URL, an image. */
export type ChainNeed = "scalar" | "array" | "url" | "image" | "any";

/** A chain the template reads, with what it needs, for the level-2 check (also from inside a refused construct). */
export interface ChainUse {
    chain: Chain;
    need: ChainNeed;
    /** The `.map` scopes the chain is inside, outermost first: each parameter name and the chain it iterates. */
    scope: { param: string; over: Chain }[];
}

/**
 * One error a compile answers, at a span of the template. Every position in the view language counts the same way:
 * lines from 1, split at LF, CRLF, a lone CR, U+2028 and U+2029; columns from 1 in UTF-16 code units, so a tab is one
 * column and a character outside the BMP is two. `line`/`col` is the span's first character and `endLine`/`endCol` the
 * position just past its last, so a span on one line is `endCol - col` units long; an empty span (`endCol === col` on
 * the same line) marks a place between characters, such as the end of the input.
 */
export interface ViewError {
    line: number;
    col: number;
    endLine: number;
    endCol: number;
    text: string;
    /** The refused construct as a short key (`toFixed`, `ternary`, `link-in-link`), for the bench's refusal counts. */
    construct?: string;
}

/** What the level-1 check answers: the errors, and the checked tree and chains when the template parsed. */
export interface Level1 {
    errors: ViewError[];
    /** The checked tree; present when there were no errors. */
    tree?: ViewNode;
    /** Every chain the template reads that the level-2 check can try, refused constructs included. */
    chains: ChainUse[];
    /** Each value-neutral form the check erased, by key in position order (`erased:paren`, `erased:as`,
     *  `erased:satisfies`, `erased:non-null`, `erased:param-type`, `erased:return-type`), counted by the bench beside
     *  the refusal keys. Absent when nothing was parsed. */
    erased?: string[];
    /** The shape the template requires, in the `schema` notation; present when there were no errors. */
    requires?: string;
    /** The outline of what it draws; present when there were no errors. */
    draws?: string;
}
