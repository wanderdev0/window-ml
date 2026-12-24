// code-templates.ts — the unquoted JSX templates of a `code` descriptor, for drawing: where each string literal is in the
// code shown, and the source the model wrote with the label it is shown under. Shared by the panel and the export.

import { siteInFormatted } from "../../line-map";

/** A `code` descriptor's `templates` as stored: offsets of each string literal in the code that runs, and the model's source. */
type Templates = { start: number; end: number; from: string }[] | undefined;

/** Where one template's literal stands: 1-based lines, 0-based columns, the end exclusive. */
export interface TemplateSite { line: number; col: number; endLine: number; endCol: number; label: string }

/** What a screen reader is told of the box round a template's literal. */
export const TEMPLATE_BOX_LABEL = "Template, read as a string";

/**
 * The templates' original sources, each under its label, numbered when there are several. A stored descriptor can come from
 * anywhere (a hub, an old build), so what is not a list of entries with a string source is nothing.
 * @param templates the descriptor's `templates`
 * @returns the label and source of each, in order
 */
export function templateSources(templates: Templates): { label: string; from: string }[] {
    const froms = (Array.isArray(templates) ? templates : []).flatMap((t) => (typeof t?.from === "string" ? [t.from] : []));
    return froms.map((from, i) => ({ label: froms.length > 1 ? `Template ${i + 1} of ${froms.length}, as the model wrote it` : "Template, as the model wrote it", from }));
}

/**
 * Where each template's literal stands in the code SHOWN. An offset pair out of range, or overlapping one before it, gives
 * no box, and neither does a reflow that changed more than whitespace.
 * @param text the code that runs, which the offsets index
 * @param shown the code as drawn (`displaySource`)
 * @param templates the descriptor's `templates`
 * @returns the sites, in the code's order
 */
export function templateSites(text: string, shown: string, templates: Templates): TemplateSite[] {
    if (!Array.isArray(templates)) return [];
    const at = (offset: number) => { const head = text.slice(0, offset).split("\n"); return { line: head.length, col: head[head.length - 1].length }; };
    let last = 0;
    return templates.filter((t) => Number.isInteger(t?.start) && Number.isInteger(t?.end)).sort((a, b) => a.start - b.start).flatMap(({ start, end }) => {
        if (start < last || end <= start || end > text.length) return [];
        last = end;
        const s = at(start), e = at(end);
        const site = { line: s.line, col: s.col, endLine: e.line, endCol: e.col };
        const drawn = shown === text ? site : siteInFormatted(text, shown, site);
        return drawn ? [{ ...drawn, label: TEMPLATE_BOX_LABEL }] : [];
    });
}
