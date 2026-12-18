// hljs-tags.ts — the table from Lezer's highlight tags to highlight.js's class names, shared by the editor and the echoed lines.

import { tags as t, type Tag } from "@lezer/highlight";

/** Tags and the one class they are drawn in. */
export interface TagClass { tag: Tag | readonly Tag[]; class: string; }

/**
 * Token colours come from the Atom One stylesheet the sidebar already swaps on theme change (prefs.ts), by emitting the same
 * `hljs-*` class names highlight.js does instead of colours of our own. So the editor and a highlighted echoed line match every
 * rendered code block exactly, follow a light/dark switch with no work, and a future theme swap moves all of them together.
 */
export const HLJS_TAGS: readonly TagClass[] = [
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: "hljs-comment" },
    { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.self], class: "hljs-keyword" },
    { tag: [t.string, t.special(t.string), t.escape, t.regexp], class: "hljs-string" },
    { tag: [t.number, t.integer, t.float], class: "hljs-number" },
    { tag: [t.bool, t.null, t.atom], class: "hljs-literal" },
    { tag: [t.function(t.variableName), t.function(t.definition(t.variableName))], class: "hljs-title" },
    { tag: [t.standard(t.variableName), t.standard(t.name)], class: "hljs-built_in" },
    { tag: [t.className, t.definition(t.className)], class: "hljs-built_in" },
    { tag: [t.propertyName, t.attributeName], class: "hljs-attr" },
    { tag: [t.meta, t.annotation], class: "hljs-meta" },
    { tag: t.typeName, class: "hljs-type" },
    { tag: t.invalid, class: "hljs-deletion" },
];
