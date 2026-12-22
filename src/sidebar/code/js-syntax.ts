// js-syntax.ts — what the Lezer JavaScript parser says about a line of text: its highlighted runs and the names it declares.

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

/** The most names a list holds, the same bound the completion list has. */
const MAX_DECLARED = 50;

/**
 * The names the text DECLARES, in text order and each once: `const`/`let`/`var` bindings (destructured ones too), `for…of` and
 * `for…in` bindings, function names and parameters, arrow parameters, `catch` parameters. Read from the parser's tree
 * (`VariableDefinition` nodes) and nothing else: no value is evaluated and none is looked up. A property key, a string or a
 * comment that merely looks like a declaration is not one.
 * @param code the text
 * @param caret where the caret is; a declaration it touches is the name being TYPED, so it is left out
 */
export function declaredNames(code: string, caret = -1): string[] {
    const out = new Set<string>();
    parser.parse(code).iterate({
        enter(node) {
            if (node.name !== "VariableDefinition" || out.size >= MAX_DECLARED) return;
            if (caret >= node.from && caret <= node.to) return;
            out.add(code.slice(node.from, node.to));
        },
    });
    return [...out];
}
