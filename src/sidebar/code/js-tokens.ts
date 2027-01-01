// js-tokens.ts — whether a reflow of a script is still that script: its tokens, its comments, and where a statement ends with no semicolon written.

import { tokTypes, type Comment, type Token } from "acorn";
import { markedParts } from "../../agent/security";
import { EXEC_PARSE, pointerParser } from "../../pointers/pointer-macro";

/** What the parser `exec`'s scripts go through reads in a script, a `@tool:` pointer included. */
export interface ScriptRead {
    tokens: Token[];
    /** each comment, with how many tokens stand before it */
    comments: { block: boolean; text: string; after: number }[];
    /** how many tokens stand before each semicolon the language puts in by itself */
    semicolons: number[];
    /** false where the parser refused the script: what it read before that stands */
    whole: boolean;
}

/** Read a script as `exec` runs it, the body of an async function. */
export function readTokens(code: string): ScriptRead {
    const out: ScriptRead = { tokens: [], comments: [], semicolons: [], whole: false };
    // The parser reads one token ahead: a comment and an inserted semicolon are placed by offset, once the tokens are in.
    const seen: Comment[] = [], semis: number[] = [];
    try {
        pointerParser().parse(code, { ...EXEC_PARSE, onToken: out.tokens, onComment: seen, onInsertedSemicolon: (at) => { semis.push(at); } });
        out.whole = true;
    } catch { /* not a script this parser reads */ }
    // The end of the file is no token: it stands one blank further on in a text that ends with a line end.
    if (out.tokens[out.tokens.length - 1]?.type === tokTypes.eof) out.tokens.pop();
    const before = (offset: number): number => { let lo = 0, hi = out.tokens.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (out.tokens[mid].end <= offset) lo = mid + 1; else hi = mid; } return lo; };
    out.comments = seen.map((c) => ({ block: c.type === "Block", text: c.value, after: before(c.start) }));
    out.semicolons = semis.map(before);
    return out;
}

/** A comment's text without what a formatter moves: the blanks at each end of its lines. */
const commentText = (text: string): string => text.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/^[ \t]+|[ \t]+$/g, "")).join("\n");

/** The marked characters of `text`, in order. A carriage return that reaches this is half of a line end. */
const marksIn = (text: string): string => markedParts(text).filter((p) => p.mark && p.text !== "⟨U+000D⟩").map((p) => p.text).join("");

/** A script as one string that two scripts share only when they are the same program with the same comments. Null where it does not parse. */
function scriptKey(code: string): string | null {
    const read = readTokens(code);
    if (!read.whole) return null;
    return JSON.stringify([
        read.tokens.map((t) => [t.type.label, code.slice(t.start, t.end).replace(/\r\n/g, "\n")]),
        read.comments.map((c) => [c.block, commentText(c.text), c.after]),
        read.semicolons,
        // A marked character between two tokens is white space to the parser, and it stays between those two.
        [...read.tokens, null].map((t, i) => marksIn(code.slice(read.tokens[i - 1]?.end ?? 0, t?.start ?? code.length))),
    ]);
}

/**
 * Whether `reflowed` is `code` with only its white space moved: the same tokens, the same comments between the same tokens, a
 * statement ending wherever one ended, and every marked character kept between the same tokens. False where either does not parse.
 * @param code the script
 * @param reflowed what a formatter made of it
 */
export function sameScript(code: string, reflowed: string): boolean {
    if (code === reflowed) return true;
    const key = scriptKey(code);
    return key !== null && key === scriptKey(reflowed);
}
