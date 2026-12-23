// view-name.ts — the name a model may give a view it compiles, to embed it by beside its id.

// docs/spec/PROVENANCE_TEMPLATES.md, "A view's name". A name is only a handle: it is on the step's record beside the id,
// nothing is minted from it, and a reference in an answer goes through the same cleaning before it is looked up. It can
// be computed from a page's text (`ml.view.compile` runs in a cell), so what is kept is a-z, 0-9, `_` and `-` alone.

import { isTokenShape, isTokenValid } from "../pointers/token-id";

/** The longest name kept; a longer one is cut, never refused. */
export const VIEW_NAME_MAX = 60;
/** The most of a written name the cleaning reads. */
const READ_MAX = 4096;

/** The refusal for a name with the form of a view's id. */
export const VIEW_NAME_IS_ID = "a view's name cannot have the form of an id (7 hex characters); choose another";
/** The refusal for a name that holds none of a name's characters. */
export const VIEW_NAME_EMPTY = "a view's name uses a-z, 0-9, _ and -; this one has none of them";

/** What a compile answers when a name was given and is not kept: no reason, and no part of the name. */
export const VIEW_NAME_NOT_KEPT = "no name was kept, embed it by its id";

/** The spelling of a view reference in an answer, id or name, before {@link isViewRef} checks it. */
export const VIEW_REF_SRC = "[A-Za-z0-9_-]{1,200}";

/**
 * A name as it is kept and looked up: lower case, each run of whitespace one `-`, every other character dropped, cut to
 * `VIEW_NAME_MAX`, with no `-` at either end.
 * @param {string} raw The name as written.
 * @returns {string} The cleaned name, or "" when nothing of it is left.
 */
export function cleanViewName(raw: string): string {
    const trim = (s: string): string => s.replace(/^-+/, "").replace(/-+$/, "");
    return trim(trim(raw.slice(0, READ_MAX).toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_-]/g, "")).slice(0, VIEW_NAME_MAX));
}

/**
 * The name a compile was given: cleaned, or the fixed refusal, which never quotes it. Absent, null and blank text are no
 * name, as a model fills an optional argument it does not use.
 * @param {unknown} raw The argument.
 * @returns {{ name?: string } | { error: string }} The name to keep, none, or the refusal.
 */
export function viewNameOf(raw: unknown): { name?: string } | { error: string } {
    if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) return {};
    const name = typeof raw === "string" || typeof raw === "number" ? cleanViewName(String(raw)) : "";
    if (!name) return { error: VIEW_NAME_EMPTY };
    return isTokenShape(name) ? { error: VIEW_NAME_IS_ID } : { name };
}

/**
 * Whether a reference in an answer can name a view. It is cleaned first; what then has an id's form is an id, so one
 * written in upper case is that id, and one with a wrong check character names nothing, since no view may take it as a name.
 * @param {string} ref The reference, without `@view:` or `view:`.
 * @returns {boolean} Whether it is a reference.
 */
export function isViewRef(ref: string): boolean {
    const name = cleanViewName(ref);
    return !!name && (isTokenShape(name) ? isTokenValid(name) : true);
}
