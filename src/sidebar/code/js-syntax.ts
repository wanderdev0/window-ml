// js-syntax.ts — what the Lezer JavaScript parser says about a line of text: its highlighted runs.

import { highlightTree, tagHighlighter } from "@lezer/highlight";
import { parser } from "@lezer/javascript";
import { HLJS_TAGS } from "./hljs-tags";

const highlighter = tagHighlighter(HLJS_TAGS);

/** One run of a highlighted text: the characters, and the `hljs-*` classes that colour them (empty for plain text). */
export interface JsRun { text: string; cls: string; }

/**
 * JavaScript text split into runs by the Lezer parser's tokens, in the code blocks' own `hljs-*` classes. The runs
 * concatenate to exactly the input, and each is TEXT: a caller renders it as a text node, never as markup. Any text parses (the
 * parser recovers from errors), so a half-typed line still comes back whole.
 * @param code the text to colour
 */
export function highlightJs(code: string): JsRun[] {
    const runs: JsRun[] = [];
    let at = 0;
    highlightTree(parser.parse(code), highlighter, (from, to, cls) => {
        if (from > at) runs.push({ text: code.slice(at, from), cls: "" });
        runs.push({ text: code.slice(from, to), cls });
        at = to;
    });
    if (at < code.length) runs.push({ text: code.slice(at), cls: "" });
    return runs;
}
