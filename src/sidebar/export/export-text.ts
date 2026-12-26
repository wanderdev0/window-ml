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

/** What could open an HTML tag, comment or declaration, with a backslash before it or not. A `<` before anything else,
 *  and an address in angle brackets, stay. */
const TAG = /\\?<(?!(?:https?:|mailto:)[^\s<>`]*>)(?=\/?[a-z][a-z0-9:-]*(?:[\s/>]|$)|[!?])/gi;
/** Text with no tag in it. As an entity, since a bare address right before a tag would take a backslash as its own. */
const noTags = (s: string): string => s.replace(TAG, "&lt;");

/** What ends by itself: a link whose address holds nothing odd, and an address with no backtick up to the next ASCII space,
 *  the only kind that ends one for every reader. A
 *  bracket that only looks like a link's, or is escaped, leaves the address in it bare, so such a link needs the space too. */
const WHOLE = /\]\((?![^)]*(?:\/\/|www\.))[^\s()<>"'`\\]*\)|(?:\]\([^\s()<>"'`\\]*\)|https?:\/\/|www\.)[^\s<`]*(?=[ \t\r\n])|(?<!\\)<(?:https?:|mailto:)[^\s<>`]*>/gi;
/** What could take a later backtick as its own: a link, an address, something in angle brackets. */
const TAKES = /\]\(|\]\[|:\/\/|www\.|<[a-z/!?]/i;

/** A piece of a line read for its code spans. */
interface Read { text: string; open: boolean }

/** A piece of a line, with its tags as text outside the spans that every reader takes as code. `open`: something in it, or
 *  before it, may still take a later backtick, so no later span on it or on the paragraph's next lines is certain.
 *  `after`: what follows the piece, a line's end where it has one. */
function spansRead(piece: string, open: boolean, after = ""): Read {
    const runs = [...piece.matchAll(/`+/g)].map((m) => ({ at: m.index!, n: m[0].length }));
    let out = "", from = 0;
    for (let i = 0; i < runs.length && !open; i++) {
        const a = runs[i], before = piece.slice(from, a.at), j = runs.findIndex((r, k) => k > i && r.n === a.n);
        // A backslash before a run makes its first backtick text.
        if (j < 0 || before.endsWith("\\") || TAKES.test(before.replace(WHOLE, ""))) { open = true; break; }
        const end = runs[j].at + runs[j].n;
        out += noTags(before) + piece.slice(a.at, end);
        from = end; i = j;
    }
    const rest = piece.slice(from);
    return { text: out + noTags(rest), open: open || TAKES.test((rest + after).replace(WHOLE, "")) };
}

/** A line read for its code spans. In a table each cell is read alone and out of one the line is read whole, so a span is
 *  certain only where both readings find it. */
function lineRead(line: string, open: boolean, table: boolean): Read {
    // Typeset text could hold a backtick, and a reader decides which dollar signs make some.
    if (line.includes("$") && line.includes("`")) open = true;
    if (!table || !line.includes("|")) return spansRead(line, open, "\n");
    if (line.includes("\\\\|")) open = true;
    const cells = line.split(/(?<!\\)\|/).map((c) => spansRead(c, open));
    return cells.some((c) => c.open) ? { text: noTags(line), open: true } : { text: cells.map((c) => c.text).join("|"), open: false };
}

/** Words with each lone carriage return, which ends a line for a reader, as a line feed. */
const feeds = (s: string): string => s.replace(/\r(?!\n)/g, "\n");
const FENCE_RUN = /`{3}|~{3}/, BLANK = /^[ \t\r]*$/;
/** The line under a table's head. */
const hasTable = (md: string): boolean => md.split("\n").some((l) => /[|:]/.test(l) && /^[\s>]*\|?\s*:?-+:?\s*(?:\|[\s:|-]*)?$/.test(l));
/** A reference's own line, `[name]: address`: an address or a name could take a fence or a backtick. */
const DEFINES = /(?:^|\n)[ \t>*+\-\d.)]*\[(?:\\[\s\S]|[^[\]\\])*\]:/;

/**
 * Read words for what every Markdown reader takes as code.
 * @param md the words, with no lone carriage return
 * @param table whether they hold a table
 * @returns the words with each tag outside such code as text; `sure`: each fence is one every reader finds, `fence`: the
 *   closing line of one still open at the end, `open`: a backtick run after the words might not open a span
 */
function read(md: string, table: boolean): { text: string; sure: boolean; fence: string; open: boolean } {
    const lines = md.split("\n"), out: string[] = [];
    let sure = !DEFINES.test(md), open = false;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const f = sure ? /^( {0,3})(`{3,}|~{3,})([^\r]*)\r?$/.exec(line) : null;
        if (f && !(f[2][0] === "`" && f[3].includes("`"))) {
            const indent = f[1].length, close = new RegExp(`^ {0,3}${f[2][0]}{${f[2].length},} *\\r?$`);
            let end = i + 1;
            while (end < lines.length && !close.test(lines[end]) && (!indent || BLANK.test(lines[end]) || /^ */.exec(lines[end])![0].length >= indent)) end++;
            const closed = end < lines.length && close.test(lines[end]);
            // A line that only some readers close the fence at: with a tab after it, or other fence characters.
            const mixed = lines.slice(i + 1, end).some((l) => /^ *(?:`{3}|~{3})[`~]*[ \t]*\r?$/.test(l) && l.includes(f[2]));
            // An indented fence may be a list item's, and ends with the item: certain only when closed at its own indent.
            if (!mixed && (!indent || (closed && /^ */.exec(lines[end])![0].length === indent))) {
                out.push(...lines.slice(i, end + 1));
                if (!closed) return { text: out.join("\n"), sure, fence: f[2], open: true };
                i = end; open = false;
                continue;
            }
        }
        // Any other run that could be a fence: a list item's own line, a quote, a deep indent, the middle of a line.
        if (FENCE_RUN.test(line)) sure = false;
        if (BLANK.test(line)) open = false;
        const r = lineRead(line, open || !sure, table);
        out.push(r.text);
        open = r.open;
    }
    return { text: out.join("\n"), sure, fence: "", open: open || !sure };
}

/**
 * Markdown with no HTML of its own, ending what it opens: each tag outside code is text, code every reader takes as code
 * stays byte for byte, and a fence still open at the end is closed. Where readers could part on a fence, the words stand in
 * a quote, which ends for each of them.
 */
export function withoutTags(md: string): string {
    const words = feeds(md), r = read(words, hasTable(words));
    if (r.fence) return `${r.text}\n${r.fence}`;
    return r.sure || !FENCE_RUN.test(words) ? r.text : r.text.split("\n").map((l) => `> ${l}`).join("\n");
}

/** What opens or closes a formula, which the print document reads before code. */
const FORMULA = /\$|\\[()[\]]/;

/**
 * Whether a value written as a code span can stand in the model's words and be one for every reader.
 * @param before the words it would follow, since the last block
 * @param after what would follow it
 * @param value the value
 * @param whole the whole answer, which says whether it holds a table
 */
export function spanStands(before: string, after: string, value: string, whole: string): boolean {
    const table = hasTable(feeds(whole));
    // A lone carriage return ends a line for some readers and not for the print document's.
    if (/[`\\]$|\r(?!\n)/.test(before) || after.startsWith("`")) return false;
    // A pipe splits a table's cell, and readers part on what is a table; the print document's reader knows spans of one
    // backtick only; and a formula from outside the value could end inside it.
    if (/[`|]/.test(value) || before.split(/\n[ \t\r]*\n/).at(-1)!.includes("``")) return false;
    if (FORMULA.test(value) && FORMULA.test(before + after + whole)) return false;
    const last = before.slice(before.lastIndexOf("\n") + 1);
    // The value's own line is not blank, whatever stands before it.
    return !read(`${before}x`, table).open && !TAKES.test(last.replace(WHOLE, ""));
}

/**
 * Take text as Markdown. For four things only: the model's answer, its thought, its reasoning, and the person's own
 * words. Everything else an export writes is {@link Text} or a code block. The Markdown file writes its HTML tags as text
 * ({@link withoutTags}); its headings and links are its own.
 * @param text one of those four
 */
export const asMarkdown = (text: string): Markdown => text as Markdown;
