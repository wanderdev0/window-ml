// file-renderers.ts — the one registry of file-type renderers (FILE_ATTACHMENTS.md, "File-type renderers for a cell's
// edits"): keyed by extension, each renderer declares the input forms it takes (`rows`, `whole text`) and whether it takes
// a cut text. Shared by the edits row and the preview; a renderer never learns which caller it has.

import type { VNode } from "preact";
import type { DiffRow } from "../../diff";
import { CSV_RENDERER } from "./csv-renderer";

/** The `rows` form: an entry's masked, collapsed diff rows and its stored `head` (absent when none was stored). */
export interface RowsInput { form: "rows"; rows: readonly DiffRow[]; head?: string }

/** The `whole text` form: masked text from the preview's reader, its extension, and whether it was cut at the bound. */
export interface WholeTextInput { form: "whole text"; text: string; ext: string; cut: boolean }

/** One input to a renderer. It carries no session key, path, step, surface or caller. */
export type RendererInput = RowsInput | WholeTextInput;

/** A renderer: pure, keyed by extension; returns null whenever it cannot draw its input truthfully (the line view is drawn). */
export interface FileRenderer {
    /** Lowercase extensions without the dot. */
    exts: readonly string[];
    /** The input forms it takes; an undeclared form draws its line view, with no switch. */
    forms: readonly RendererInput["form"][];
    /** Whether it takes a `whole text` input with `cut` set; one that does not draws the line view of a cut text. */
    takesCut: boolean;
    render(input: RendererInput): VNode | null;
}

/** Every renderer, in one list. */
export const FILE_RENDERERS: readonly FileRenderer[] = [CSV_RENDERER];

/** The lowercase extension of a path's last name, or "" (no dot). */
export function extOf(path: string): string { const m = /\.([A-Za-z0-9]+)$/.exec(path); return m ? m[1]!.toLowerCase() : ""; }

/**
 * The rendered view of one input for a file of extension `ext`, or null: no renderer declares that extension and form,
 * the text is cut and the renderer takes no cut text, or the renderer cannot draw it truthfully. Null means the caller
 * draws its line view, with no rendered|raw switch.
 * @param ext the file's extension, lowercase, without the dot
 * @param input the masked input, in one of the two forms
 */
export function renderFile(ext: string, input: RendererInput): VNode | null {
    const r = FILE_RENDERERS.find((x) => x.exts.includes(ext) && x.forms.includes(input.form));
    if (!r) return null;
    if (input.form === "whole text" && input.cut && !r.takesCut) return null;
    try { return r.render(input); } catch { return null; }
}
