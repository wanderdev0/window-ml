// typeset.ts — a formula as the HTML KaTeX draws it, for everything that shows one.
//
// A formula is typeset while it stays within fixed limits of length and expansion; otherwise its source is shown. This is
// the one module that calls KaTeX (tests/typeset.test.mjs reads the imports), so its limits and options hold wherever a
// formula is drawn. A formula may define commands (`\newcommand`, `\renewcommand`, `\providecommand`, a plain `\def`); they
// hold for the later formulas of the same text.

import katex from "katex";

/** The longest formula that is typeset, in characters. */
export const FORMULA_MAX_CHARS = 10_000;

/** The most tokens KaTeX may write while it expands the commands of one formula: a command's body with its arguments in it. */
export const FORMULA_MAX_TOKENS = 20_000;

/** The most characters of HTML one formula is drawn in, and the most elements that stand inside one another in it. */
export const FORMULA_HTML_CHARS = 1_500_000, FORMULA_DEPTH = 400;

/** The most characters of formulas typeset in one text; the formulas after them show their source. */
export const MESSAGE_FORMULA_CHARS = 20_000;

/** The most tokens the formulas of one text may write together, and the most characters of HTML they are drawn in; one that does not fit shows its source. */
export const MESSAGE_FORMULA_TOKENS = 40_000, MESSAGE_HTML_CHARS = 2_000_000;

/** The most formulas kept typeset, and the most characters of their HTML: either holds one text's formulas whole. */
export const KEPT_FORMULAS = 5000, KEPT_HTML_CHARS = 8_000_000;

/** KaTeX's commands that define a command in a way that is not counted here, and the two prefixes one may carry: a formula with one shows its source. */
export const DEFINING: ReadonlySet<string> = new Set(["gdef", "edef", "xdef", "let", "futurelet", "global", "long"]);

/** One token of KaTeX's, as far as this module reads it. */
type Token = { text: string };

/**
 * What a command's function is given by KaTeX: the stream of tokens it is expanding. This is the ONE place that names
 * KaTeX's unpublished methods, so its version is pinned in package.json; tests/typeset.test.mjs compares the count made
 * through them with KaTeX's own. A list of tokens is in stack order: the last one is read first.
 */
interface Expander {
    macros: { set(name: string, value: Command): void };
    isDefined(name: string): boolean;
    consumeSpaces(): void;
    popToken(): Token;
    pushToken(token: Token): void;
    pushTokens(tokens: Token[]): void;
    consumeArg(): { tokens: Token[] };
    consumeArgs(count: number): Token[][];
}

/** A command as a function: it reads its arguments from the stream and answers what stands in its place. */
type Command = (ctx: Expander) => string | { tokens: Token[]; numArgs: 0 };

/** The commands one text's formulas have defined so far. A new object for each formula that defines one. */
type Commands = Readonly<Record<string, Command>>;

/** What the formula being drawn may still write, and what it has written. */
let meter = { left: 0, used: 0 };   // state: plumbing (set by `draw` for the length of one call to KaTeX, which is synchronous)

/** Refuses a formula that would write `n` more tokens than it may, before any is copied. */
function afford(n: number): void { if (n > meter.left) throw new Error("the formula expands past its limit"); }

/** Stands before every formula: from here on, every token KaTeX puts back in its stream is counted, whoever wrote it. */
const START = "\\wml@start", start: Command = (ctx) => {
    const push = ctx.pushTokens;
    ctx.pushTokens = function (this: Expander, tokens) {
        afford(tokens.length);
        meter.left -= tokens.length;
        meter.used += tokens.length;
        push.call(this, tokens);
    };
    return "";
};

/** The commands made by {@link command}, to tell a formula's own from KaTeX's. */
const own = new WeakSet<Command>();   // state: plumbing (which functions are ours; an entry goes with its function)

/** A defined command: `body` with its arguments in the place of `#1` to `#9`, and `##` as `#`. One without parameters keeps a `#1` as it is, for a definition in its body, as KaTeX does. Its length is known before it is written. */
function command(body: Token[], count: number): Command {
    const made: Command = (ctx) => {
        const args = ctx.consumeArgs(count), parts: Token[][] = [];
        for (let i = body.length - 1; i >= 0; i--) {
            if (body[i].text !== "#") { parts.push([body[i]]); continue; }
            const next = body[--i], arg = next && /^[1-9]$/.test(next.text) ? args[+next.text - 1] : undefined;
            if (next && !count && next.text !== "#") { parts.push(body.slice(i, i + 2)); continue; }
            if (next?.text !== "#" && !arg) throw new Error("no such parameter");
            parts.push(arg ?? [next]);
        }
        afford(parts.reduce((n, p) => n + p.length, 0));
        return { tokens: parts.reverse().flat(), numArgs: 0 };
    };
    own.add(made);
    return made;
}

/** The name a definition gives, or a refusal: a command, which no brace, `$` or other special character is, and never {@link START}. */
function named(token: Token | undefined): string {
    if (!token || token.text === START || !/^(?:\\(?:[a-zA-Z@]+|[^{}])|~)$/.test(token.text)) throw new Error("not a command's name");
    return token.text;
}

/** `\newcommand{\name}[count]{body}`. A name that exists is defined again, as MathJax does; `keep` leaves it as it was. */
const newcommand = (keep: boolean): Command => (ctx) => {
    const at = ctx.consumeArg().tokens;
    const name = named(at.length === 1 ? at[0] : undefined);
    let body = ctx.consumeArg().tokens, count = 0;
    if (body.length === 1 && body[0].text === "[") {
        const digit = ctx.popToken().text;
        if (!/^[0-9]$/.test(digit) || ctx.popToken().text !== "]") throw new Error("not a number of parameters");
        count = +digit;
        body = ctx.consumeArg().tokens;
        if (body.length === 1 && body[0].text === "[") throw new Error("a default for a parameter is not taken");
    }
    if (!(keep && ctx.isDefined(name))) ctx.macros.set(name, command(body, count));
    return "";
};

/** `\def\name#1#2{body}`, with nothing between the parameters. */
const def: Command = (ctx) => {
    ctx.consumeSpaces();
    const name = named(ctx.popToken());
    let count = 0, token: Token;
    while ((token = ctx.popToken()).text === "#") if (ctx.popToken().text !== String(++count)) throw new Error("parameters out of order");
    if (token.text !== "{") throw new Error("text between parameters is not taken");
    ctx.pushToken(token);
    ctx.macros.set(name, command(ctx.consumeArg().tokens, count));
    return "";
};

/** What every formula finds defined beside KaTeX's own commands. */
const DEFINERS: Commands = { [START]: start, "\\newcommand": newcommand(false), "\\renewcommand": newcommand(false), "\\providecommand": newcommand(true), "\\def": def };

/** A text's commands before its first formula. */
const NONE: Commands = {};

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

/** How many elements stand inside one another in KaTeX's HTML, at most. */
function depthOf(html: string): number {
    let depth = 0, most = 0;
    for (const [tag] of html.matchAll(/<[^>]*>/g)) {
        if (tag[1] === "/") depth--;
        else if (!tag.endsWith("/>")) most = Math.max(most, ++depth);
    }
    return most;
}

/** Whether a formula uses one of {@link DEFINING}. An even run of backslashes is line breaks, so `\\let` is a word; with `\verb` in the formula, which takes any character as its delimiter, every such name counts. */
const defines = (tex: string): boolean => [...tex.matchAll(/(\\+)([a-zA-Z@]+)/g)].some((m) => (m[1].length % 2 === 1 || tex.includes("\\verb")) && DEFINING.has(m[2]));

/** A formula drawn: its HTML or null, the tokens it wrote, and the commands that hold after it. */
type Drawn = { html: string | null; used: number; after: Commands };

/** Each formula drawn lately as KaTeX answered it, the longest unused first: a streaming reply is drawn again at every update. */
const kept = new Map<string, Drawn>();   // state: cache (dies with the page; a formula not in it is typeset again)
let keptChars = 0;   // state: cache (the HTML characters in `kept`)

/** A number for each set of commands, for the keys of {@link kept}: the same formula under other commands is another formula. */
const ids = new WeakMap<Commands, number>([[NONE, 0]]);   // state: cache (an entry goes with its commands)
let lastId = 0;   // state: cache (the last number given)

/** Keeps a formula's drawing under `key`: asked for again, it is not made again while it is among the {@link KEPT_FORMULAS} latest. */
function keep(key: string, drawn: Drawn): Drawn {
    const had = kept.delete(key);
    kept.set(key, drawn);
    if (!had) keptChars += drawn.html?.length ?? 0;
    for (const [k, d] of kept) {
        if (k === key || (kept.size <= KEPT_FORMULAS && keptChars <= KEPT_HTML_CHARS)) break;
        kept.delete(k);
        keptChars -= d.html?.length ?? 0;
    }
    return drawn;
}

/** A formula under a text's commands, writing at most `left` tokens. A refusal for a smaller limit than every formula's own is not kept. */
function drawn(tex: string, display: boolean, commands: Commands, left: number): Drawn {
    const src = tex.trim(), refused = { html: null, used: 0, after: commands };
    if (src.length > FORMULA_MAX_CHARS || defines(src)) return refused;
    const key = `${ids.get(commands)}${display ? "D" : "I"}${src}`, had = kept.get(key);
    if (had) {
        keep(key, had);
        return had.used <= left ? had : refused;
    }
    const limit = Math.min(left, FORMULA_MAX_TOKENS), made = draw(src, display, commands, limit);
    return made.html === null && limit < FORMULA_MAX_TOKENS ? made : keep(key, made);
}

/**
 * A formula as HTML, or null where its source is to be shown: it is longer than {@link FORMULA_MAX_CHARS}, expands past
 * {@link FORMULA_MAX_TOKENS}, is drawn in more than {@link FORMULA_HTML_CHARS} or deeper than {@link FORMULA_DEPTH}, or
 * KaTeX does not take all of it.
 * @param tex the formula, without its delimiters
 * @param display on a line of its own, rather than in a sentence
 */
export const typeset = (tex: string, display: boolean): string | null => drawn(tex, display, NONE, FORMULA_MAX_TOKENS).html;

/** KaTeX's answer for a formula: no HTML where it does not take all of it within the limits, and then it defines nothing either. */
function draw(src: string, display: boolean, commands: Commands, limit: number): Drawn {
    const macros: Record<string, string | object> = { ...DEFINERS, ...commands };
    meter = { left: limit, used: 0 };
    let html: string | null = null;
    try {
        // `globalGroup`: a command defined outside every group is left in `macros`. Every expansion takes a token from the
        // stream, so there are never more of them than `maxExpand`.
        html = katex.renderToString(`${START} ${src}`, { displayMode: display, output: "html", trust: false, throwOnError: true, errorColor: REFUSED, maxExpand: FORMULA_MAX_CHARS + FORMULA_MAX_TOKENS + 1, maxSize: 50, macros, globalGroup: true });
        if (html.includes(REFUSED) || html.length > FORMULA_HTML_CHARS || !onlyDrawn(html) || depthOf(html) > FORMULA_DEPTH) html = null;
    } catch { /* its source is shown */ }
    const { used } = meter;
    if (html === null) return { html, used, after: commands };
    const defined = Object.entries(macros).filter((e): e is [string, Command] => own.has(e[1] as Command));
    if (defined.length === Object.keys(commands).length && defined.every(([name, made]) => commands[name] === made)) return { html, used, after: commands };
    const after = Object.fromEntries(defined);
    ids.set(after, ++lastId);
    return { html, used, after };
}

/**
 * The typesetter of ONE text, given its formulas in order: {@link typeset} with the commands the earlier ones defined,
 * until they add up to {@link MESSAGE_FORMULA_CHARS}, and null for every one after. One that does not fit in what is left
 * of the text's tokens or HTML is null, and defines nothing.
 */
export function typesetter(): (tex: string, display: boolean) => string | null {
    let left = MESSAGE_FORMULA_CHARS, room = MESSAGE_HTML_CHARS, tokens = MESSAGE_FORMULA_TOKENS, commands = NONE;
    return (tex, display) => {
        if (tex.length > FORMULA_MAX_CHARS || (left -= tex.length) < 0) return null;
        const { html, used, after } = drawn(tex, display, commands, tokens);
        tokens -= used;
        if (html === null || html.length > room) return null;
        room -= html.length;
        commands = after;
        return html;
    };
}
