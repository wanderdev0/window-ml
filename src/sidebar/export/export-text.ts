// export-text.ts — what an export may write as Markdown and what it writes as text: the types the sink's verbs take, and the escaping of each.

import { visibleControlsLine } from "../../agent/security";

/** A piece of a line: text, or a code span holding text. */
export type Span = string | { code: string };

/** A line of an export: text from anywhere, which makes no markup, whole or in pieces. */
export type Text = string | readonly Span[];

/** Text the export writes as Markdown. Only {@link asMarkdown} makes one. */
export type Markdown = string & { readonly __markdown: true };

/** The pieces of a line, a plain string being one piece. */
export const spansOf = (t: Text): readonly Span[] => (typeof t === "string" ? [t] : t);

/** `text` as one Markdown code span: a delimiter one longer than its longest backtick run, and a space inside each end
 *  where the text starts or ends with a backtick (CommonMark), so the text cannot close the span. A code span is one
 *  line, so a line break is shown as its code point. Text with no backtick reads as a plain pair of backticks around it. */
export function codeSpan(text: string): string {
    const line = visibleControlsLine(text);
    let n = 1;
    for (const run of line.match(/`+/g) || []) n = Math.max(n, run.length + 1);
    const f = "`".repeat(n);
    const pad = /^`|`$/.test(line) ? " " : "";
    return `${f}${pad}${line}${pad}${f}`;
}

/** One string as Markdown that reads as that string: each character that could start markup gets a backslash. An
 *  underscore inside a word starts nothing and stays, so a file name reads as it is. */
function escaped(text: string): string {
    return visibleControlsLine(text)
        .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, "\\\\")
        .replace(/[`*[\]<~|]/g, "\\$&")
        .replace(/&(?=#?[a-z0-9]+;)/gi, "\\&")
        .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_")
        .replace(/#+\s*$/, "\\$&");
}

/**
 * A line as Markdown.
 * @param t the line
 * @param opens whether it opens a block, where a list, a heading or a quote could also start
 */
export function mdLine(t: Text, opens = false): string {
    const s = spansOf(t).map((p) => (typeof p === "string" ? escaped(p) : codeSpan(p.code))).join("");
    return opens ? s.replace(/^\s+/, "").replace(/^(?:[-+=>#]|\d+(?=[.)]))/, (m) => (/\d/.test(m) ? `${m}\\` : `\\${m}`)) : s;
}

/** A line as text with its code spans dropped: for a surface that has no Markdown. */
export const plainLine = (t: Text): string => spansOf(t).map((p) => visibleControlsLine(typeof p === "string" ? p : p.code)).join("");

/** A code fence's language word, cut to the characters a language's name has. */
export const fenceLang = (lang: string): string => lang.replace(/[^\p{L}\p{N}+\-#_.]/gu, "");

/** A fenced block whose fence is longer than any backtick run inside it, so the text cannot close it. */
export function fence(text: string, lang = ""): string {
    let n = 3;
    for (const run of text.match(/`+/g) || []) n = Math.max(n, run.length + 1);
    const f = "`".repeat(n);
    return `${f}${fenceLang(lang)}\n${text}\n${f}`;
}

/** What could open an HTML tag, comment or declaration. A `<` before anything else, and an address in angle brackets, stay. */
const TAG = /<(?!(?:https?:|mailto:)[^\s<>]*>)(?=\/?[a-z][a-z0-9:-]*(?:[\s/>]|$)|[!?])/gi;
const noTags = (s: string): string => s.replace(TAG, (_m, at: number) => (/(?:^|[^\\])(?:\\\\)*\\$/.test(s.slice(0, at)) ? "<" : "\\<"));

/** A line's tags escaped outside its code spans. `open`: a backtick run of an earlier line is still unmatched, so no span here is certain. */
function lineTags(line: string, open: boolean): { text: string; open: boolean } {
    const runs = [...line.matchAll(/`+/g)].map((m) => ({ at: m.index!, n: m[0].length }));
    if (open) return { text: noTags(line), open };
    let out = "", from = 0, i = 0, left = false;
    while (i < runs.length) {
        const a = runs[i];
        // A backslash before a run makes its first backtick text; what is then a span is not certain.
        if (/\\$/.test(line.slice(0, a.at))) { left = true; break; }
        const j = runs.findIndex((r, k) => k > i && r.n === a.n);
        if (j < 0) { left = true; i++; continue; }
        const end = runs[j].at + runs[j].n;
        out += noTags(line.slice(from, a.at)) + line.slice(a.at, end);
        from = end; i = j + 1;
    }
    return { text: out + noTags(line.slice(from)), open: left };
}

/**
 * Markdown with no HTML of its own: each tag outside code gets a backslash, and code stays byte for byte. Where a reader
 * could disagree about what is code (a fence that ends with the list it is in, a table cell), the tag is escaped.
 */
export function withoutTags(md: string): string {
    const lines = md.split("\n"), out: string[] = [];
    // A carriage return alone also ends a line, and these lines are split at line feeds only.
    const plain = !/\r(?!\n)/.test(md);
    let sure = plain, open = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const f = sure ? /^( *)(`{3,}|~{3,})([^\r]*)\r?$/.exec(line) : null;
        if (f && !(f[2][0] === "`" && f[3].includes("`"))) {
            const indent = f[1].length, close = new RegExp(`^ {0,${indent + 3}}${f[2][0]}{${f[2].length},}\\s*$`);
            let end = i + 1;
            while (end < lines.length && !close.test(lines[end]) && (!indent || !lines[end].trim() || /^ */.exec(lines[end])![0].length >= indent)) end++;
            // A line that only some readers close the fence at: what follows is not certain.
            const mixed = lines.slice(i + 1, end).some((l) => /^ *(?:`{3}|~{3})[`~]*\s*$/.test(l) && l.includes(f[2]));
            const closed = end < lines.length && close.test(lines[end]);
            if (!mixed && (indent ? closed && /^ */.exec(lines[end])![0].length === indent : true)) {
                out.push(...lines.slice(i, end + 1));
                i = end; open = false;
                continue;
            }
            sure = false;
        }
        if (!line.trim()) open = false;
        const cells = /\|/.test(line) && /`/.test(line) && lines.some((l) => /^[\s>]*\|?\s*:?-+:?\s*(\|[\s:|-]*)?$/.test(l) && l.includes("|"));
        const r = lineTags(line, open || !sure || cells);
        out.push(r.text);
        if (!cells) open = r.open;
        if (!line.trim()) open = false;
    }
    return out.join("\n");
}

/**
 * Take text as Markdown. For four things only: the model's answer, its thought, its reasoning, and the person's own
 * words. Everything else an export writes is {@link Text} or a code block. The Markdown file writes its HTML tags as text
 * ({@link withoutTags}); its headings and links are its own.
 * @param text one of those four
 */
export const asMarkdown = (text: string): Markdown => text as Markdown;
