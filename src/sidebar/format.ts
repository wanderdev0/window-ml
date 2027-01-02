// Pure text/format helpers + the syntax highlighter for the debug sidebar:
// timestamps, truncation, safe markdown→HTML, hljs highlighting, JS beautify, and
// the code-gutter line splitter. Extracted from app.tsx; highlight.js language
// registration lives here so highlighting is self-contained.

import { MIDLINE_FENCE, replaceFences } from "./md-fence";
import hljs from "highlight.js/lib/core";
import json from "highlight.js/lib/languages/json";
import javascript from "highlight.js/lib/languages/javascript";
import typescript from "highlight.js/lib/languages/typescript";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import xml from "highlight.js/lib/languages/xml";
import cssLang from "highlight.js/lib/languages/css";
import mdLang from "highlight.js/lib/languages/markdown";
import { js_beautify } from "js-beautify/js/lib/beautify.js";
import { mermaidBlock, mermaidStatic } from "../mermaid/mermaid-block";
import type { NeutralMessage } from "../contract/contract-chat";
import type { Session, Status } from "./store";
import { PAGE_WORLD_HEAD } from "../agent/output-clip";
import { isNo } from "../agent/approval-outcome";
import { MATH_SPANS } from "../pointers/citation-mention";
import { typesetter } from "./typeset";
import { sameScript } from "./code/js-tokens";
import { hasLoneLineEnd } from "./code/line-ends";

for (const [name, lang] of [
    ["json", json], ["javascript", javascript], ["typescript", typescript], ["python", python],
    ["bash", bash], ["xml", xml], ["css", cssLang], ["markdown", mdLang],
] as const) hljs.registerLanguage(name, lang);

/** JSON, indented and capped — the raw view of anything structured. */
export const pretty = (v: unknown, max = 6000): string => {
    let s: string;
    try { s = typeof v === "string" ? v : JSON.stringify(v, null, 2); } catch { s = String(v); }
    return s.length > max ? s.slice(0, max) + `\n… (${s.length - max} more chars)` : s;
};
// Compact label that stays unambiguous past today: time-only for today, else a
// short date + time. The exact full stamp (with seconds) rides along on hover.
export const shortStamp = (ts?: number): string => {
    const d = new Date(ts || Date.now());
    if (d.toDateString() === new Date().toDateString())
        return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};
/** A full date + time, for a hover where the short stamp is ambiguous. */
export const fullStamp = (ts?: number): string =>
    new Date(ts || Date.now()).toLocaleString(undefined,
        { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
/** Cut to n characters with an ellipsis. */
export const truncate = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1).replace(/[\ud800-\udbff]$/, "") + "…" : s);
// One-line preview for a collapsed assistant reply: first non-empty line,
// truncated. `more` marks that content is hidden (so we show a trailing …).
export function collapsedPreview(s: string): { text: string; more: boolean } {
    const full = (s || "").trim();
    const first = full.split("\n").map(x => x.trim()).find(Boolean) || "";
    const text = truncate(first, 100);
    return { text, more: text !== full };
}
/** Escape for HTML. Every dynamic string reaching a `dangerouslySetInnerHTML` passes through this or
 *  through `markdown()`/`highlight()`, which escape too — a hostile tool result must never inject markup
 *  into a surface rendered at the extension's origin. */
export const escapeHtml = (s: string): string =>
    s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

// Strip markdown / HTML to plain text — for a SINGLE-LINE UI (the HUD caption pill) where a model that
// wraps its between-step narration in `**bold**`, `<b>`, backticks, headings, or a link would otherwise show
// the literal syntax. Not a parser: targeted replaces, whitespace-collapsed. (The detail view keeps rendered
// markdown; this is only for the plain pill.)
export function stripFormatting(s: string): string {
    return replaceFences(s || "", () => " ")
        .replace(/```[\s\S]*?```/g, " ")            // fenced code blocks
        .replace(/`([^`]+)`/g, "$1")                // inline code
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")  // links / images → their text
        .replace(/<[^>]+>/g, " ")                   // HTML tags
        .replace(/^\s{0,3}#{1,6}\s+/gm, "")         // headings
        .replace(/^\s{0,3}>\s?/gm, "")              // blockquotes
        .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")    // list markers
        .replace(/(\*\*|__)(.*?)\1/g, "$2")         // bold
        .replace(/(\*|_)(.*?)\1/g, "$2")            // italic
        .replace(/~~(.*?)~~/g, "$1")                // strikethrough
        .replace(/&(?:amp|lt|gt|quot|#39);/g, (m) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" }[m] || m))
        .replace(/\s+/g, " ")
        .trim();
}

// Minimal, SAFE markdown → HTML (escape first, then a small subset; fenced code
// is protected from inline formatting). Used via dangerouslySetInnerHTML.
export function highlight(code: string, lang?: string): string {
    try {
        if (lang === "text" || lang === "plain") return escapeHtml(code);   // opt out of auto-detect
        if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang }).value;
        return hljs.highlightAuto(code).value;
    } catch { return escapeHtml(code); }
}

/** `lang` when the highlighter knows it, else "text" (escaped, never auto-detected): for text whose language is only
 *  guessed from a file's name, where auto-detection would run over every row. */
export function languageOrText(lang: string | undefined): string {
    return lang && hljs.getLanguage(lang) ? lang : "text";
}

/** The last scripts reflowed: a block asks again at every draw, and each answer parses the script twice. */
const reflows = new Map<string, string>();   // state: cache

/**
 * Cramped JavaScript reflowed for reading (the model's exec source, mostly). The result has the script's own tokens, or it is
 * the script as written: where the parser does not read it, where the reflow is not the same script (code/js-tokens.ts), or
 * where a line ends at a character that is no line feed.
 * @param code the script
 */
export function beautifyJs(code: string): string {
    const had = reflows.get(code);
    if (had !== undefined) return had;
    let out = code;
    try {
        const shown = hasLoneLineEnd(code, "javascript") ? code : js_beautify(code, { indent_size: 2, end_with_newline: false, preserve_newlines: true, max_preserve_newlines: 2 });
        if (sameScript(code, shown)) out = shown;
    } catch { /* as written */ }
    if (reflows.size >= 64) reflows.delete(reflows.keys().next().value!);
    reflows.set(code, out);
    return out;
}

// Split highlight.js token HTML into one fragment per source line, reopening any
// tags that straddle a newline so every line stays valid HTML (for the gutter).
// The HTML holds elements with an end tag (hljs's spans, the <code> of a tip) and escaped text.
export function htmlLines(html: string): string[] {
    const lines: string[] = [];
    const open: string[] = [];   // stack of currently-open opening tags
    let cur = "";
    const startLine = () => { cur = open.join(""); };
    const pushLine = () => { lines.push(cur + open.map((tag) => `</${/^<(\w+)/.exec(tag)![1]}>`).reverse().join("")); };
    startLine();
    for (const tok of html.match(/<\w+[^>]*>|<\/\w+>|[^<]+/g) || []) {
        if (tok[0] === "<") {                                        // a tag, not text…
            if (tok[1] === "/") open.pop();                          // </…>
            else open.push(tok);                                     // <…>
            cur += tok;
        } else {                                                     // text run (may span newlines)
            const parts = tok.split("\n");
            for (let i = 0; i < parts.length; i++) {
                if (i > 0) { pushLine(); startLine(); }
                cur += parts[i];
            }
        }
    }
    pushLine();
    return lines;
}

/**
 * What a markdown link's tooltip says: WHERE it goes, because link text and destination are the two things markdown
 * lets disagree. The URL arrives HTML-escaped, so a cut never ends inside an entity (`&amp;`), and the scheme goes —
 * the host is what a reader checks.
 */
function linkTip(url: string): string {
    let where = url.replace(/^https?:\/\//, "");
    if (where.length > 80) where = where.slice(0, 80).replace(/&[#a-z0-9]*$/i, "") + "…";
    return `Opens ${where} in a new tab`;
}

/** {@link escapeHtml} undone, for a rule that reads what was written (one pass, so `&amp;lt;` is `&lt;`). */
const unescapeHtml = (s: string): string =>
    s.replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" }[e]!));

/** What may stand between a link's brackets, for every form {@link markdown} draws: no bracket, or a closed pair one level
 *  deep. So a label starts at its own `[`, and an unclosed one before it (`on [0, 1) see [docs](…)`) stays text. */
const LINK_LABEL = String.raw`((?:[^\[\]]|\[[^\[\]]*\])+)`;
/** Every form {@link markdown} draws as a link or a button, by name, in the order it looks for them. A new form goes HERE:
 *  tests/citation-mention.test.mjs reads this list, and holds that no citation is ever drawn inside one. */
export const DRAWN_LINKS = {
    msg: new RegExp(String.raw`(?<!!)\[${LINK_LABEL}\]\(msg:-([1-9][0-9]{0,2})\)`, "g"),
    address: new RegExp(String.raw`(?<!!)\[${LINK_LABEL}\]\(window-ml:([A-Za-z0-9_/-]+)\)`, "g"),
    file: new RegExp(String.raw`(?<!!)\[${LINK_LABEL}\]\((/files/(?:agent|attached)/[^\s()]+)\)`, "g"),
    web: new RegExp(String.raw`\[${LINK_LABEL}\]\((https?:\/\/[^)\s]+)\)`, "g"),
} as const;

/** Where one rendering of `src` starts to number what it sets aside: a random place whose leading digits `src` does not hold,
 *  so no text names a number of it. */
export function placeholderBase(src: string): number {
    let lead: number;
    do lead = 1e9 + crypto.getRandomValues(new Uint32Array(1))[0]!; while (src.includes(String(lead)));
    return lead * 1e6;   // under 2^53, with room for a million placeholders behind the same leading digits
}

/**
 * Model-written Markdown as escaped HTML: fenced code highlighted, tables, links with their destination as the tip.
 * `math: true` renders LaTeX ($…$, $$…$$, \(…\), \[…\]) with KaTeX. A ```mermaid fence is a diagram block from the
 * drawing cache (src/mermaid/); `diagrams` names a STATIC document's theme (the PDF), where a drawn fence is its image
 * alone and an undrawn one stays code. `links: false` leaves every link as the text it was written as (a code line's
 * gloss, whose writer read a tool's output: ruling 163); the default draws them.
 */
export function markdown(src: string, opts: { math?: boolean; diagrams?: "light" | "dark"; addr?: (address: string) => string | null; msg?: (n: number) => boolean; file?: (target: string) => { path: string; tip: string } | "label" | null; links?: boolean } = {}): string {
    const codeBlocks: string[] = [], codeSources: string[] = [];
    // The placeholders below are numbered from here, so no text can name one: a number outside a list is text somebody wrote.
    const base = placeholderBase(src);
    const from = (list: string[]) => (m: string, i: string): string => list[+i - base] ?? m;
    // Pull fenced code from the RAW source first (highlighted, not double-escaped),
    // stashed behind an ASCII placeholder restored at the end.
    // Fences are read line by line (md-fence.ts), so four backticks, tildes and a closing line of the same kind all hold;
    // a triple-backtick run in the MIDDLE of a line, which no CommonMark reader treats as a fence, still does here.
    const fence = (_: string, lang: string, code: string): string => {
        // A ```mermaid fence is a diagram: drawn already (the cache) or pending, for mermaid-client.ts to draw in place.
        // `diagrams` names a static document's theme: the drawing alone, from the cache, and nothing pending.
        codeBlocks.push(lang === "mermaid" ? (opts.diagrams ? mermaidStatic(code.replace(/\n$/, ""), opts.diagrams === "dark") : mermaidBlock(code.replace(/\n$/, "")))
            : `<pre class="code"><code class="hljs">${highlight(code.replace(/\n$/, ""), lang || undefined)}</code></pre>`);
        codeSources.push(`\`\`\`${lang ?? ""}\n${code.replace(/\n$/, "")}\n\`\`\``);
        return `\n@@CODE${base + codeBlocks.length - 1}@@\n`;
    };
    const stashed = replaceFences(src, (lang, code) => fence("", lang, code)).replace(MIDLINE_FENCE, fence);
    // Stash rendered math behind placeholders BEFORE escaping — KaTeX output is trusted HTML that must
    // NOT be re-escaped or mangled by the inline formatter. Display ($$…$$ / \[…\]) before inline
    // ($…$ / \(…\)). The inline-`$` guards (no space just inside, no trailing digit) skip currency.
    const maths: { source: string; tex: string; display: boolean }[] = [], mathBlocks: string[] = [];
    /** A piece of the text with each formula and fence set aside in it as its source again. */
    const asWritten = (t: string): string => t.replace(/@@MATH(\d+)@@/g, (m, i: string) => maths[+i - base]?.source ?? m).replace(/\n@@CODE(\d+)@@\n/g, (m, i: string) => codeSources[+i - base] ?? m);
    const found = !opts.math ? stashed : MATH_SPANS.reduce((s, { re, display }) => s.replace(re, (m, t: string) =>
        `@@MATH${base + maths.push({ source: asWritten(m), tex: asWritten(t), display }) - 1}@@`), stashed);
    // Drawn once all are found, in the order they stand in the text: a text's bounds go to its first formulas, so one that
    // is drawn stays drawn as the text grows. One that is not typeset is its source as code, delimiters included, and no
    // later pass reads it: a block where it has its lines to itself, in the sentence otherwise.
    const draw = typesetter();
    const mathed = found.replace(/@@MATH(\d+)@@/g, (m, i: string, at: number) => {
        const f = maths[+i - base];
        if (!f) return m;
        const html = draw(f.tex, f.display);
        const alone = (): boolean => {
            let a = at - 1, b = at + m.length;
            while (a >= 0 && found[a] !== "\n" && /\s/.test(found[a])) a--;
            while (b < found.length && found[b] !== "\n" && /\s/.test(found[b])) b++;
            return (a < 0 || found[a] === "\n") && (b === found.length || found[b] === "\n");
        };
        if (html === null && f.display && alone()) return `@@CODE${base + codeBlocks.push(`<pre class="code tex-source"><code class="hljs">${escapeHtml(f.source)}</code></pre>`) - 1}@@`;
        mathBlocks[+i - base] = html ?? `<code class="tex-source">${escapeHtml(f.source)}</code>`;
        return m;
    });
    const text = escapeHtml(mathed);
    // Recursively resolve emphasis so it NESTS: `**a _b_ c**` → <strong>a <em>b</em> c</strong>. Each match
    // re-runs emph on its own inner content, so an italic inside a bold (or vice-versa) still resolves — the old
    // flat passes left the inner literal. Bold (`**`/`__`) before italic (`*`/`_`) so `**` isn't eaten as two
    // `*`. `_`/`*` italic only at a WORD BOUNDARY (lookarounds), so snake_case / 2*3 / a_b don't become emphasis.
    const emph = (s: string): string => s
        .replace(/\*\*([\s\S]+?)\*\*/g, (_m, c: string) => `<strong>${emph(c)}</strong>`)
        .replace(/(?<![A-Za-z0-9_])__([\s\S]+?)__(?![A-Za-z0-9_])/g, (_m, c: string) => `<strong>${emph(c)}</strong>`)
        .replace(/(?<![*\w])\*(?!\s)([\s\S]+?)(?<!\s)\*(?![*\w])/g, (_m, c: string) => `<em>${emph(c)}</em>`)
        .replace(/(?<![_\w])_(?!\s)([\s\S]+?)(?<!\s)_(?![_\w])/g, (_m, c: string) => `<em>${emph(c)}</em>`);
    // `opts.addr` is given only for the MODEL'S OWN reply (docs/spec/LINKS.md, threat 4): a `window-ml:` link there
    // becomes a span with the button role (rule 4: a `<button>` is laid out as one box, so its label would not wrap with
    // the sentence) naming its address, which `onAddressClick` (links.ts) parses again and opens; `addr` says
    // whether it resolves here and with what tip, and null leaves the label. Inside a `>` quote, and everywhere
    // `addr` is absent (a tool's output, a description), it stays the text it was written as.
    const inline = (t: string, quoted = false): string => {
        // Stash inline code AND links FIRST, so the emphasis pass never mangles their contents — a `*`/`_`
        // inside `<code>` or a URL (e.g. `…/foo_bar_baz`) must stay literal. Link TEXT is still emph'd. (Content
        // is HTML-escaped upstream, so the stashed HTML is safe.)
        const spans: string[] = [];
        const stash = (html: string): string => { spans.push(html); return `@@IS${base + spans.length - 1}@@`; };
        // The span a placeholder names; one that names none is text somebody wrote, and stays as written.
        const span = from(spans);
        // A label's own stashed spans, put back before the label is stashed itself: a code span as code, a link or button
        // as its text, so no element of ours ever sits inside another.
        const putBack = (s: string): string => s.replace(/@@IS(\d+)@@/g, (m, i: string) => { const h = span(m, i); return h.startsWith("<code>") ? h : h.replace(/<[^>]*>/g, ""); });
        const staged = t
            .replace(/`([^`]+)`/g, (_, c: string) => stash(`<code>${c}</code>`))
            // `opts.msg` is given only for the model's own reply in its own session's transcript (LINKS.md, "Slice 3"): the
            // form is `msg:-N`, N from 1 to 999, whole. A button that msg-links.ts scrolls on, never an `<a>`, so no URL
            // handling can reach it; `msg` says whether N resolves, and false leaves the label. It runs BEFORE the link
            // passes and its label may hold one level of brackets (`LINK_LABEL`), so a link, a `window-ml:` link or an image written
            // inside the label is part of the label's TEXT, never an element inside the button.
            .replace(DRAWN_LINKS.msg, (m: string, txt: string, n: string) => {
                if (!opts.msg || quoted) return m;
                const label = emph(txt.replace(/@@IS(\d+)@@/g, span).replace(/<[^>]*>/g, ""));
                if (!opts.msg(+n)) return stash(label);
                return stash(`<span role="button" tabindex="0" class="md-link md-msg" data-msg="${n}">${label}</span>`);
            })
            .replace(DRAWN_LINKS.address, (m: string, txt: string, address: string) => {
                const tip = opts.addr && !quoted ? opts.addr(address) : null;
                if (tip === null) return opts.addr && !quoted ? emph(txt) : m;
                return stash(`<span role="button" tabindex="0" class="md-link md-addr tt" data-addr="${address}" data-tip="${escapeHtml(tip)}">${putBack(emph(txt))}</span>`);
            })
            // `opts.file` is given where `opts.msg` is (LINKS.md, "Slice 4a"): a `/files/` target file-links.ts accepts is a button
            // that opens the files panel at it. A target holding one of our own placeholders (code or math was drawn inside
            // it) stays text; a decoded name that spells one is written with its `@` escaped, so no later pass fills it in.
            .replace(DRAWN_LINKS.file, (m: string, txt: string, target: string) => {
                const f = opts.file && !quoted && !/@@[A-Z]+\d+@@/.test(target) ? opts.file(unescapeHtml(target)) : null;
                if (!f) return m;
                const label = putBack(emph(txt));
                if (f === "label") return stash(label);
                const attr = (s: string): string => escapeHtml(s).replace(/@/g, "&#64;");
                return stash(`<span role="button" tabindex="0" class="md-link md-file tt" data-file="${attr(f.path)}" data-tip="${attr(f.tip)}">${label}</span>`);
            })
            .replace(DRAWN_LINKS.web, (m: string, txt: string, url: string) => opts.links === false ? stash(putBack(m))
                : stash(`<a class="md-link tt" href="${url}" target="_blank" rel="noopener" data-tip="${linkTip(url)}">${putBack(emph(txt))}</a>`));
        return emph(staged).replace(/@@IS(\d+)@@/g, span);
    };
    // GFM table helpers. Cells are already-escaped `text` (never raw source), so
    // inline() on a cell is as safe as anywhere else. Leading/trailing pipes optional.
    const splitRow = (l: string): string[] => {
        let s = l.trim();
        if (s.startsWith("|")) s = s.slice(1);
        if (s.endsWith("|")) s = s.slice(0, -1);
        return s.split("|").map(c => c.trim());
    };
    const alignOf = (cell: string): string | null => {          // separator cell → alignment ("" = none), else null
        const m = cell.match(/^(:?)-+(:?)$/);
        if (!m) return null;
        return m[1] && m[2] ? "center" : m[2] ? "right" : m[1] ? "left" : "";
    };
    const isSep = (l: string): boolean => { const c = splitRow(l); return c.length > 0 && c.every(x => alignOf(x) !== null); };
    const cell = (c: string, tag: string, a: string | null, num = false) =>
        `<${tag}${num ? ` class="md-num"` : ""}${a ? ` style="text-align:${a}"` : ""}>${inline(c)}</${tag}>`;
    // A cell that is a NUMBER for alignment's sake: an optional sign and currency symbol, digits with `,`/`_`
    // thousands groups and a decimal part, then an optional `%` or a short unit (`ms`, `GB`, `5 ms`). No digit, no match.
    const NUMERIC_CELL = /^(?=[^0-9]*[0-9])[-+\u2212]?[$\u20ac\u00a3\u00a5]?(?:\d+(?:[,_]\d{3})*|\d*)(?:\.\d+)?(?:%|\s?[A-Za-z\u00b5\u00b0]{1,3}|[A-Za-z\u00b5\u00b0]{1,4})?$/;
    const indentOf = (l: string): number => (l.match(/^[ \t]*/)?.[0].replace(/\t/g, "  ").length ?? 0);
    // A list item: leading indent (nesting) + a `-`/`*`/`+` bullet OR an ordered `1.` / `1)` marker.
    const markerRe = /^([ \t]*)(?:[-*+]|\d+[.)])\s+(.*)$/;
    // Render a gathered list block. Each item OWNS its indented continuation lines (further paragraphs, display
    // math, nested lists) + any internal blank lines — so an item's extra content stays INSIDE its <li> instead
    // of flushing the list and restarting the numbering (the "every step shows 1." bug). Each item's content is
    // rendered RECURSIVELY (nesting falls out for free), dedented by the item's own content column. The lead
    // paragraph's <p> wrapper is stripped so a simple `1. text` stays `<li>text</li>` (and a `- a\n\n- b`
    // blank-separated list stays tight), matching how the old renderer output looked for the common case.
    const renderList = (block: string[], base: number): string => {
        type It = { ordered: boolean; offset: number; content: string[] };
        const items: It[] = [];
        for (const raw of block) {
            const m = raw.match(markerRe);
            if (m && indentOf(raw) === base) {                                  // a new sibling item at this level
                items.push({ ordered: /\d/.test(raw.trimStart()[0]), offset: raw.length - m[2].length, content: [m[2]] });
            } else if (items.length) {                                          // continuation of the current item
                const cur = items[items.length - 1];
                cur.content.push(raw.trim() === "" ? "" : raw.replace(new RegExp(`^[ \\t]{0,${cur.offset}}`), ""));
            }
        }
        const lis = items.map((it) => `<li>${renderBlocks(it.content).replace(/^<p>([\s\S]*?)<\/p>/, "$1")}</li>`).join("");
        return items[0]?.ordered ? `<ol>${lis}</ol>` : `<ul>${lis}</ul>`;
    };
    // The block-level renderer, factored out so a list item can recurse on its own content. Operates on the
    // ALREADY-escaped, math/code-STASHED lines (placeholders resolve once at the very end).
    const renderBlocks = (ls: string[]): string => {
        const out: string[] = [];
        for (let i = 0; i < ls.length; i++) {
            const line = ls[i].trimEnd();
            // Table = a pipe header row immediately followed by a separator row.
            if (line.includes("|") && i + 1 < ls.length && isSep(ls[i + 1])) {
                const aligns = splitRow(ls[i + 1]).map(alignOf);
                const headCells = splitRow(line);
                const rows: string[][] = [];
                i += 2;                                             // consume header + separator
                for (; i < ls.length && ls[i].includes("|"); i++) rows.push(splitRow(ls[i]));
                // A column is numeric when it has a body cell with content and every non-empty one is a number;
                // the header never counts. Computed here, so both renderers (panel, calm) can right-align it.
                const numeric = headCells.map((_, j) => {
                    const vals = rows.map(r => r[j] ?? "").filter(v => v !== "");
                    return vals.length > 0 && vals.every(v => NUMERIC_CELL.test(v));
                });
                const head = headCells.map((c, j) => cell(c, "th", aligns[j] || null, numeric[j])).join("");
                const body = rows.map(r => "<tr>" + r.map((c, j) => cell(c, "td", aligns[j] || null, numeric[j])).join("") + "</tr>");
                i--;                                                // step back onto the last consumed row (loop re-increments)
                out.push(`<div class="md-table-wrap"><table class="md-table"><thead><tr>${head}</tr></thead><tbody>${body.join("")}</tbody></table></div>`);
                continue;
            }
            const h = line.match(/^(#{1,6})\s+(.*)$/);
            const li = line.match(markerRe);
            if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { out.push("<hr>"); }   // thematic break
            else if (h) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); }
            else if (li) {
                // Gather the whole list block: sibling markers, deeper (nested) markers, indented continuation
                // lines, and internal blanks (kept only when the list actually continues past them).
                const b = indentOf(line);
                const block: string[] = [];
                let j = i;
                for (; j < ls.length; j++) {
                    const r = ls[j].trimEnd();
                    if (r.trim() === "") {
                        let k = j + 1; while (k < ls.length && ls[k].trim() === "") k++;
                        if (k < ls.length && (markerRe.test(ls[k]) ? indentOf(ls[k]) >= b : indentOf(ls[k]) > b)) { block.push(""); continue; }
                        break;   // a blank followed by a dedented non-list line ends the list
                    }
                    if (markerRe.test(r) ? indentOf(r) >= b : indentOf(r) > b) { block.push(r); continue; }
                    break;       // a dedented non-list line ends the list
                }
                i = j - 1;       // step back onto the last consumed line (the loop re-increments)
                out.push(renderList(block, b));
            }
            else if (/^\s{0,3}&gt;/.test(line)) {
                // Blockquote: gather consecutive `>` lines, strip the marker, split into paragraphs on a blank
                // quoted line, and inline each. (Nested lists/quotes inside a quote are rarer — inline is enough.)
                // The block loop runs on ESCAPED text, so the `>` marker is `&gt;` here.
                const q: string[] = [];
                for (; i < ls.length && /^\s{0,3}&gt;/.test(ls[i].trimEnd()); i++) q.push(ls[i].replace(/^\s{0,3}&gt;\s?/, ""));
                i--;   // step back onto the last quote line (the loop re-increments)
                const paras: string[] = []; let cur: string[] = [];
                for (const ql of q) { if (ql.trim()) cur.push(ql); else if (cur.length) { paras.push(cur.join(" ")); cur = []; } }
                if (cur.length) paras.push(cur.join(" "));
                out.push(`<blockquote>${paras.map(p => `<p>${inline(p, true)}</p>`).join("")}</blockquote>`);
            }
            else if (!line.trim()) { /* blank between top-level blocks — nothing to emit */ }
            else { out.push(`<p>${inline(line)}</p>`); }
        }
        return out.join("");
    };
    return renderBlocks(text.split("\n"))
        .replace(/@@MATH(\d+)@@/g, from(mathBlocks))
        .replace(/@@CODE(\d+)@@/g, from(codeBlocks));
}

// A ONE-LINE label rendered as markdown+math with the lone wrapping <p> stripped — for a caption / summary /
// header where a model may write inline `$…$` LaTeX (or `**bold**`) that must TYPESET, not show as literal
// syntax. markdown() escapes HTML, so the result is safe for dangerouslySetInnerHTML. Reused across the
// citation caption, the Show-work block header, etc. — one place so an inline-math label never regresses.
export const inlineMarkdown = (t: string): string => markdown(t || "", { math: true }).replace(/^<p>([\s\S]*)<\/p>\s*$/, "$1");

/** The most recent user message in a neutral transcript — what a session is titled and previewed by. */
export function lastUser(messages: NeutralMessage[]): string {
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === "user") { const c = messages[i].content; return typeof c === "string" ? c : pretty(c); }
    }
    return "";
}
/** One status for a whole session — pending if anything is still going, err if anything failed. */
export const rollupStatus = (s: Session): Status =>
    s.turns.some(t => t.status === "pending") ? "pending" : s.turns.some(t => t.status === "err") ? "err" : "ok";

/** The same renderer, unwrapped for a run of text that sits INSIDE a line rather than being its own
 *  paragraph (a margin note beside a line of code). One `<p>` is peeled off; anything with real block
 *  structure keeps it, since stripping only the opening tag would leave unbalanced markup. */
export function mdInline(src: string, addr?: (address: string) => string | null, opts: { links?: boolean } = {}): string {
    // MATH ON, like the answer renderer: a note about code is exactly where a formula belongs ("sums
    // $\\sum q_i$ per rep" says it once instead of in a sentence), and a `$…$` left unrendered in a
    // margin is worse than not offering it at all.
    const html = markdown(src, { math: true, addr, links: opts.links });
    const m = html.match(/^<p>((?:(?!<\/p>)[\s\S])*)<\/p>\s*$/);
    return m ? m[1] : html;
}

/** What a step says to a person when Stop landed on its call while it ran (`stoppedMidCall`): the panel, the chat page and
 *  both exports. */
export const STOPPED_CALL_NOTE = "The run was stopped while this call ran; its result was not waited for.";
/** The heading over the lines such a call had printed: the person saw them, the model was not given them. */
export const STOPPED_CALL_PRINTED = "Printed before Stop (not given to the model)";

/** Did this tool call FAIL, read off the model-facing result text. Biased toward "failed": a false
 *  positive withholds a citation token, a false negative would cite an ERROR as an answer. */
export const toolFailed = (result?: string): boolean => !!result && /^(Error:|Denied)/.test(result.startsWith(PAGE_WORLD_HEAD + "\n") ? result.slice(PAGE_WORLD_HEAD.length + 1) : result);

/** Whether a STEP is drawn and counted as a failed call (its dot, the folded row's count): its result says so, or its
 *  approval is a no. */
export const callFailed = (st: { result?: string; approval?: string }): boolean => toolFailed(st.result) || isNo(st.approval);
