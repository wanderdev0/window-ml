// visible-text.tsx — draws text a model or a page wrote where a person approves, with every control, direction and invisible character shown as a marker in an element of its own.

// The class and the two written forms are src/agent/security.ts's. The element (`.ctl-mark`) is what tells a marker from
// the same words typed in an argument. Copy buttons, link addresses and selectors keep the exact text: only what is drawn
// goes through here.

import { createContext } from "preact";
import { useContext } from "preact/hooks";
import { markedParts, visibleControls, visibleControlsLine, type MarkForm } from "../agent/security";

/**
 * Whether what is drawn here is something a person approves. A surface sets it round a renderer it shares with others (a
 * tool's own render of its input, a code block, a table), so the same renderer leaves an OUTPUT as it is.
 */
export const ApprovalSurface = createContext(false);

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

/**
 * Text of a shared renderer: marked inside an {@link ApprovalSurface}, as it is elsewhere.
 * @gallery none text alone, as `VisibleText` draws it, and only inside a surface that sets the context
 */
export function SurfaceText({ text, form, line }: { text: string; form?: MarkForm; line?: boolean }) {
    return useContext(ApprovalSurface) ? <VisibleText text={text} form={form} line={line} /> : <>{text}</>;
}

/** {@link SurfaceText} for a place that takes a string (a tooltip): the marker is text there, not an element. */
export function useSurfaceText(): (text: string, line?: boolean) => string {
    const on = useContext(ApprovalSurface);
    return (text, line) => (!on ? text : line ? visibleControlsLine(text) : visibleControls(text));
}

/** {@link visibleHtml} for a shared renderer: the HTML as it is outside an {@link ApprovalSurface}. */
export function useSurfaceHtml(): (html: string, form?: MarkForm) => string {
    const on = useContext(ApprovalSurface);
    return (html, form) => (on ? visibleHtml(html, form) : html);
}
