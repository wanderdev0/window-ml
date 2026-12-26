// code-templates.ts — the unquoted JSX templates of a `code` descriptor, for drawing: where each string literal is in the
// code shown, and the source the model wrote with the label it is shown under. Shared by the code block and the export.

import { siteInFormatted } from "../../line-map";

/** A `code` descriptor's `templates` as stored: offsets of each string literal in the code that runs, and the model's source. */
export type Templates = { start: number; end: number; from: string }[] | undefined;

/** What a screen reader is told of the box round a template's literal, when there is one. */
const TEMPLATE_BOX_LABEL = "Template, turned into text";

/** Where one template's literal stands: 1-based lines, 0-based columns, the end exclusive. `i` is its place among
 *  {@link templateSources}, and `label` the accessible name of the control its box is. */
export interface TemplateSite { i: number; line: number; col: number; endLine: number; endCol: number; label: string }

/** The entries that have a source to show; anything else in a stored descriptor is nothing. */
const sourced = (templates: Templates) => (Array.isArray(templates) ? templates : []).filter((t) => typeof t?.from === "string");

/**
 * The templates' original sources, each under its title, numbered when there are several. A stored descriptor can come from
 * anywhere (a hub, an old build), so what is not a list of entries with a string source is nothing.
 * @param templates the descriptor's `templates`
 * @returns the title and source of each, in order
 */
export function templateSources(templates: Templates): { label: string; from: string }[] {
    const all = sourced(templates);
    return all.map(({ from }, i) => ({ label: all.length > 1 ? `Template ${i + 1} of ${all.length}, as the model wrote it` : "Template, as the model wrote it", from }));
}

/**
 * Where each template's literal stands in the code SHOWN. An offset pair out of range, or overlapping one before it, gives
 * no site, and neither does a reflow that changed more than whitespace.
 * @param text the code that runs, which the offsets index
 * @param shown the code as drawn (`displaySource`)
 * @param templates the descriptor's `templates`
 * @returns the sites, in the code's order
 */
export function templateSites(text: string, shown: string, templates: Templates): TemplateSite[] {
    const all = sourced(templates);
    const at = (offset: number) => { const head = text.slice(0, offset).split("\n"); return { line: head.length, col: head[head.length - 1].length }; };
    let last = 0;
    return all.map((t, i) => ({ ...t, i })).filter((t) => Number.isInteger(t.start) && Number.isInteger(t.end)).sort((a, b) => a.start - b.start).flatMap(({ start, end, i }) => {
        if (start < last || end <= start || end > text.length) return [];
        last = end;
        const s = at(start), e = at(end);
        const site = { line: s.line, col: s.col, endLine: e.line, endCol: e.col };
        const drawn = shown === text ? site : siteInFormatted(text, shown, site);
        return drawn ? [{ ...drawn, i, label: all.length > 1 ? `Template ${i + 1} of ${all.length}, turned into text` : TEMPLATE_BOX_LABEL }] : [];
    });
}

/**
 * The rows of the code shown that hold nothing but the blank space the rewrite put after a template that spanned several
 * lines (`placeKeeping`, src/sw/exec-source.ts), so the block can leave them out. The text itself keeps them, so line
 * numbers, marks and Copy are as before. A blank line the model wrote there is not one of them, and where the space after a
 * literal is not exactly what the rewrite writes, nothing is.
 * @param text the code that runs, which the offsets index
 * @param shown the code as drawn (`displaySource`)
 * @param templates the descriptor's `templates`
 * @returns 1-based lines of `shown`
 */
export function paddingRows(text: string, shown: string, templates: Templates): Set<number> {
    const out = new Set<number>(), sites = templateSites(text, shown, templates), all = sourced(templates), rows = shown.split("\n");
    for (const s of sites) {
        const { end, from } = all[s.i];
        const lines = from.split(/\r\n|[\n\r\u2028\u2029]/);
        const pad = "\n".repeat(lines.length - 1) + " ".repeat(lines[lines.length - 1].length);
        if (lines.length < 2 || text.slice(end, end + pad.length) !== pad || rows[s.endLine - 1].slice(s.endCol).trim()) continue;
        // The model's own blank lines: what follows the padding before the next token, less the break that ends the line.
        const own = Math.max(0, /^\s*/.exec(text.slice(end + pad.length))![0].split("\n").length - 2);
        let blank = 0;
        while (s.endLine + blank < rows.length && !rows[s.endLine + blank].trim()) blank++;
        for (let n = 1; n <= blank - Math.min(blank, own); n++) out.add(s.endLine + n);
    }
    return out;
}
