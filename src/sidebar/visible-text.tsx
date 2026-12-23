// visible-text.tsx — draws text a model or a page wrote where a person approves, with every control, direction and invisible character shown as a marker in an element of its own.

// The class and the two written forms are src/agent/security.ts's. The element (`.ctl-mark`) is what tells a marker from
// the same words typed in an argument. Copy buttons, link addresses and selectors keep the exact text: only what is drawn
// goes through here.

import { markedParts, type MarkForm } from "../agent/security";

/**
 * Text with its control, direction and invisible characters shown, each in a `.ctl-mark` element.
 * @group approval
 * @gallery {"text": "refund\u202e all\u200b orders"}
 * @gallery inside JSON {"text": "{ \"no\u202ete\": \"a\u200bb\" }", "form": "json"}
 * @param text the exact text
 * @param form "prose" (`⟨U+202E⟩`, the default) or "json" (`\u202e`, inside JSON text)
 * @param line the surface is one line: a line feed and a tab are shown too
 */
export function VisibleText({ text, form = "prose", line = false }: { text: string; form?: MarkForm; line?: boolean }) {
    return <>{markedParts(text, form, line).map((p, i) => (p.mark ? <span key={i} class="ctl-mark">{p.text}</span> : p.text))}</>;
}

/**
 * The same for highlighted code: the text between the tags of an HTML string, never the tags. The marker is ASCII, `⟨`, `⟩`
 * and hex digits, so it needs no escaping. Applied LAST, after anything that counts columns of the source.
 * @param html highlighter output: tags and escaped text
 * @param form the written form
 */
export const visibleHtml = (html: string, form: MarkForm = "prose"): string =>
    html.replace(/<[^>]*>|[^<]+/g, (tok) => (tok[0] === "<" ? tok : markedParts(tok, form).map((p) => (p.mark ? `<span class="ctl-mark">${p.text}</span>` : p.text)).join("")));
