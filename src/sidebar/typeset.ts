// typeset.ts — a formula as the HTML KaTeX draws it, for everything that shows one.
//
// A formula is typeset only when it is short and defines no command; otherwise its source is shown. This is the one module
// that calls KaTeX (tests/typeset.test.mjs reads the imports), so its bounds and options hold wherever a formula is drawn.

import katex from "katex";

/** The longest formula that is typeset, in characters. */
export const FORMULA_MAX_CHARS = 2000;

/** The most characters of formulas typeset in one text; the formulas after them show their source. */
export const MESSAGE_FORMULA_CHARS = 4000;

/** The most characters of HTML the formulas of one text are drawn in; one that does not fit shows its source. */
export const MESSAGE_HTML_CHARS = 500_000;

/** The most formulas kept typeset, and the most characters of their HTML: either holds one text's formulas whole. */
export const KEPT_FORMULAS = 5000, KEPT_HTML_CHARS = 8_000_000;

/** KaTeX's commands that define a command, and the two prefixes one may carry. */
export const DEFINING: ReadonlySet<string> = new Set(["def", "gdef", "edef", "xdef", "let", "futurelet", "newcommand", "renewcommand", "providecommand", "global", "long"]);

/** The colour KaTeX is told to write a command it refuses in. No formula names it, so its presence says one was refused. */
const REFUSED = "#c0dead";

/** What KaTeX's HTML is made of: its elements with the attributes it sets, whose values hold no character reference. */
const TAG = /<\/(?:span|svg|path|line)>|<(?:span|svg|path|line)((?: (?:class|style|aria-hidden|xmlns|width|height|viewBox|preserveAspectRatio|d|x1|x2|y1|y2|stroke-width)=(?:"[^"<>&]*"|'[^'<>&]*'))*)\s*\/?>/g;

/** Whether HTML holds only what KaTeX draws a formula with: no other element or attribute, and no address in a style. */
export function onlyDrawn(html: string): boolean {
    let ok = true;
    const text = html.replace(TAG, (_m, attrs: string | undefined) => { if (attrs && /url\(|expression\(|\\/i.test(attrs)) ok = false; return ""; });
    return ok && !/[<>]/.test(text);
}

/** Whether a formula uses a command that defines one. An even run of backslashes is line breaks, so `\\def` is a word; with `\verb` in the formula, which takes any character as its delimiter, every such name counts. */
const defines = (tex: string): boolean => [...tex.matchAll(/(\\+)([a-zA-Z@]+)/g)].some((m) => (m[1].length % 2 === 1 || tex.includes("\\verb")) && DEFINING.has(m[2]));

/** Each formula drawn lately as KaTeX answered it, the longest unused first: a streaming reply is drawn again at every update. */
const kept = new Map<string, string | null>();   // state: cache (dies with the page; a formula not in it is typeset again)
let keptChars = 0;   // state: cache (the HTML characters in `kept`)

/** What `make` answers for `key`, kept: asked again, it is not made again while it is among the {@link KEPT_FORMULAS} latest. */
function keep(key: string, make: () => string | null): string | null {
    const had = kept.has(key), html = had ? kept.get(key)! : make();
    kept.delete(key);
    kept.set(key, html);
    if (!had) keptChars += html?.length ?? 0;
    for (const [k, h] of kept) {
        if (k === key || (kept.size <= KEPT_FORMULAS && keptChars <= KEPT_HTML_CHARS)) break;
        kept.delete(k);
        keptChars -= h?.length ?? 0;
    }
    return html;
}

/**
 * A formula as HTML, or null where its source is to be shown: it is longer than {@link FORMULA_MAX_CHARS}, defines a
 * command, or KaTeX does not take all of it.
 * @param tex the formula, without its delimiters
 * @param display on a line of its own, rather than in a sentence
 */
export function typeset(tex: string, display: boolean): string | null {
    const src = tex.trim();
    if (src.length > FORMULA_MAX_CHARS || defines(src)) return null;
    return keep((display ? "D" : "I") + src, () => draw(src, display));
}

/** KaTeX's HTML of a formula, or null where it does not take all of it. */
function draw(src: string, display: boolean): string | null {
    try {
        const html = katex.renderToString(src, { displayMode: display, output: "html", trust: false, throwOnError: true, errorColor: REFUSED, maxExpand: 1000, maxSize: 50, macros: {} });
        return !html.includes(REFUSED) && onlyDrawn(html) ? html : null;
    } catch { return null; }
}

/**
 * The typesetter of ONE text: {@link typeset} until the text's formulas add up to {@link MESSAGE_FORMULA_CHARS}, and null
 * for every one after.
 */
export function typesetter(): (tex: string, display: boolean) => string | null {
    let left = MESSAGE_FORMULA_CHARS, room = MESSAGE_HTML_CHARS;
    return (tex, display) => {
        if (tex.length > FORMULA_MAX_CHARS || (left -= tex.length) < 0) return null;
        const html = typeset(tex, display);
        if (html === null || html.length > room) return null;
        room -= html.length;
        return html;
    };
}
