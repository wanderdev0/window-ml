// citation-mention.ts — when a citation in a reply is only MENTIONED, and so stays the text it was written as.
//
// One rule for every token form and every reader of a reply (docs/spec/TOOL_TOKENS.md, "Token model"): inside code, or
// inside an outer `[…](` or `![…](`. It is judged on the text the renderer GETS, where each drawn citation is already cut
// out for a mark, so `markdown()` (src/sidebar/format.ts) never draws a link around one.

import { fencesOf, MIDLINE_FENCE, openFenceAt } from "../sidebar/md-fence";

type Range = [number, number];
/** What stands in for a set-aside character: no bracket, no delimiter and no space, as the renderer's own placeholders. */
const FILL = "\uE000";
const blank = (s: string): string => FILL.repeat(s.length);
/** `md` with each range (in order, none overlapping) set aside, every offset kept. */
const fill = (md: string, ranges: readonly Range[]): string => {
    let out = "", at = 0;
    for (const [a, b] of ranges) { out += md.slice(at, a) + FILL.repeat(b - a); at = b; }
    return out + md.slice(at);
};
/** `md` with its whole-line fences set aside, as `markdown()` first does, and their ranges. */
const withoutFences = (md: string): { rest: string; fences: Range[] } => {
    const fences = fencesOf(md).map((f): Range => [f.from, f.to]);
    return { rest: fill(md, fences), fences };
};

/** The character ranges of markdown CODE — fenced blocks and inline `` ` `` spans.
 *
 *  A citation inside code is being MENTIONED, not used: the model writes ``` `![example](@tool:abc1234)` ```
 *  to EXPLAIN the syntax, and rendering it swallows the explanation and shows the thing being described in
 *  place of the description. It is the rule the `@tool:` macro already follows in `exec` — a C macro does
 *  not expand inside a string or a comment — arrived at here from the other direction.
 *
 *  Fences are matched FIRST and their interior is skipped wholesale, because a fenced block may contain an
 *  odd number of backticks and pairing them across it would mark half the document as code. What a fence IS comes
 *  from the renderer's own reader (md-fence.ts), never a second pattern: a closer at least as long as its opener, a
 *  run opened mid-line. The one difference is a fence nothing closes: the renderer leaves a bare one as text, and here any
 *  runs to the end, so a citation shown in a block the model forgot to close stays prose, as it was while streaming.
 *  Inline spans honour the CommonMark run rule: a span opened with N backticks closes on the next run of exactly N.
 *
 *  A 4-SPACE INDENTED BLOCK IS DELIBERATELY NOT CODE HERE, because it is not code in the renderer either —
 *  `markdown()` emits an ordinary paragraph for it. This function exists to keep the citation parser and the
 *  text renderer agreeing about what code is, so calling an indented block code would leave an unexpanded
 *  `![x](@tool:…)` sitting in plain prose, which reads as a BROKEN citation rather than as an explanation.
 *  If the renderer ever grows indented-code support, this has to grow with it — `tests/answer-tokens` pins
 *  both halves of that coupling so the decision surfaces instead of drifting. */
export function codeRanges(md: string): Range[] {
    const { rest, fences: out } = withoutFences(md);
    let m: RegExpExecArray | null;
    for (const f of rest.matchAll(MIDLINE_FENCE)) out.push([f.index, f.index + f[0].length]);
    const left = rest.replace(MIDLINE_FENCE, blank).split("\n");
    const open = openFenceAt(left.map((l) => l.replace(/\r$/, "")));
    if (open) out.push([left.slice(0, open.at).reduce((n, l) => n + l.length + 1, 0), md.length]);
    const inFence = (i: number) => out.some(([a, b]) => i >= a && i < b);
    const tick = /`+/g;
    while ((m = tick.exec(md))) {
        if (inFence(m.index)) continue;
        const run = m[0].length, from = m.index;
        const close = new RegExp("(?<!`)`{" + run + "}(?!`)", "g");
        close.lastIndex = from + run;
        const c = close.exec(md);
        if (!c || inFence(c.index)) continue;         // unterminated → not a span; leave the rest alone
        out.push([from, c.index + run]);
        tick.lastIndex = c.index + run;
    }
    return out;
}

/** Is this offset inside markdown code? Shared by every pointer parser, so a citation the ANSWER renderer
 *  refuses to expand is one the PROSE renderer refuses to link — the two disagreeing would be worse than
 *  either behaviour on its own. */
export const inCode = (ranges: [number, number][], at: number): boolean =>
    ranges.some(([a, b]) => at >= a && at < b);

/** Each math form `markdown()` typesets, in the order it looks for them. One copy, read by the renderer and by the pairing below. */
export const MATH_SPANS: readonly { re: RegExp; display: boolean }[] = [
    { re: /\$\$([\s\S]+?)\$\$/g, display: true },
    { re: /\\\[([\s\S]+?)\\\]/g, display: true },
    { re: /\\\(([\s\S]+?)\\\)/g, display: false },
    // Single-$ inline math — the canonical Pandoc/KaTeX-auto-render DELIMITER rule, NOT a content sniff:
    // a `$` opens math when it's not escaped (`\$`), not part of `$$`, and NOT followed by a space; it
    // closes at the next `$` that is NOT preceded by a space and NOT followed by a digit (which rules out
    // "$5 or $10" currency and "$ x $"). Real renderers don't inspect the CONTENT (no "needs a `\`/`^`")
    // — so `$r = 2$`, `$y(x) = u(t)$`, `$y(x) =$` all typeset. The only cost is a rare prose span that
    // pairs two `$` around spaced text (e.g. `…($k)". …($k)`) rendering as math — an accepted edge case.
    { re: /(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, display: false },
];

/** `md` with what `markdown()` takes out before it looks for a link set aside, in its order: fences, math, inline code. The
 *  code spans are read within a table cell, within a line and over the lines of a quote (which the renderer joins): a bracket
 *  pair of any reading counts. */
function withoutCodeAndMath(md: string): string[] {
    // A fence opened within a line ends up on a line of its own, as the renderer puts it.
    let s = withoutFences(md).rest.replace(MIDLINE_FENCE, (f) => `\n${blank(f.slice(2))}\n`);
    for (const { re } of MATH_SPANS) s = s.replace(re, blank);
    return [/`[^`\n|]+`/g, /`[^`\n]+`/g, /`(?:[^`\n]|\n(?=[ \t]*>))+`/g].map((code) => s.replace(code, blank));
}
/** A line that ends a paragraph: blank, or a quote line holding only its one `>`. */
const endsParagraph = (line: string): boolean => !line.trim() || /^\s{0,3}>\s*$/.test(line);

/** The ranges between the brackets of every `[…](` in `md`, brackets paired within a paragraph. */
function outerRanges(md: string): Range[] {
    const out: Range[] = [];
    for (const s of withoutCodeAndMath(md)) pairBrackets(s, out);
    return out;
}
/** Adds to `out` the range between the brackets of each `[…](` in `s`, whose code and math are set aside. */
function pairBrackets(s: string, out: Range[]): void {
    let open: number[] = [], at = 0;
    for (const line of s.split("\n")) {
        if (endsParagraph(line)) open = [];
        else for (let i = 0; i < line.length; i++) {
            if (line[i] === "[") open.push(at + i);
            else if (line[i] === "]") { const o = open.pop(); if (o !== undefined && line[i + 1] === "(") out.push([o, at + i]); }
        }
        at += line.length + 1;
    }
}
/** For each candidate (in order), whether it stands inside one of `ranges`. */
function insideAny(spans: readonly Range[], ranges: Range[]): boolean[] {
    const by = [...ranges].sort((x, y) => x[0] - y[0]);
    let k = 0, far = -1;   // the furthest end among the ranges opened before this candidate
    return spans.map(([a, b]) => { while (k < by.length && by[k][0] < a) far = Math.max(far, by[k++][1]); return far >= b; });
}
/** How often the pairing is redone before the citations left are all taken as mentioned. */
const ROUNDS = 12;

/**
 * Which of a reply's citations are drawn; the others are mentioned, and stay prose. A citation kept as prose puts its own
 * brackets, `$` and backticks back into the text, which can pair differently, so the pairing is redone on the text as it
 * then stands until no drawn citation is inside an outer link. Past {@link ROUNDS} all that are left stay prose.
 * @param md the reply's Markdown
 * @param spans each citation's start and end offset, in order, none overlapping
 */
export function drawnCitations(md: string, spans: readonly Range[]): Set<Range> {
    const code = spans.length ? codeRanges(md) : [];
    let drawn = spans.filter(([a]) => !inCode(code, a));
    for (let round = 0; drawn.length; round++) {
        if (round === ROUNDS) return new Set();
        const inside = insideAny(drawn, outerRanges(fill(md, drawn)));
        if (!inside.includes(true)) break;
        drawn = drawn.filter((_, i) => !inside[i]);
    }
    return new Set(drawn);
}
