// sw-view-compile.ts — the worker's side of compiling a view: resolve the handle the run names, under the run's own
// claim, to the value the worker holds, check the template against it at both levels, and mint the view's id.
//
// docs/spec/PROVENANCE_TEMPLATES.md, "Two levels", "What the model gets back" and "State". The value is read here and
// never leaves: the answer is ids, the required shape, the outline and errors, which carry kinds, key names and counts
// and no value. A handle the run does not hold (another session's, a forged one, a stored value the run's claim was
// refused) answers the one "unknown handle" text, so the answer is no oracle for what exists. Nothing is cached: the
// compiled tree and shape are recomputed from the source when needed, and the view id is derived, so this module keeps
// no state. Nothing a run can call reaches it yet (slice 1, PR 2): the function and the tool wire it in later PRs.

import type { TokenValue } from "../pointers/token-pipe";
import { isTokenShape } from "../pointers/token-id";
import { toolToken } from "../util";
import { checkTemplate } from "../view/view-compile";
import { checkAgainst } from "../view/view-value";
import { errorLine } from "../view/view-outline";
import { VIEW_MAX_ERRORS, type ViewError } from "../view/view-node";
import type { ViewCompileResult, ViewCompiled, ViewNotCompiled } from "../contract/contract-view";

/** What the worker reads a handle through: the run's own pointers, and the stored values the run holds. */
export interface HeldValues {
    /** The run's pointer under an id, or null when the run holds none (its store is the run's own; another run's is never asked). */
    pointer(id: string): TokenValue | null;
    /** The whole of a stored value the run holds; throws for one it does not hold or that is gone (`readStoredText`). */
    readStored(key: string): Promise<string>;
}

/** Where a view is minted: the run's hash, the step's sequence number, and the call's place within the step's cell. */
export interface ViewMint {
    runHash: string;
    seq: number;
    /** The call's index within the cell, 0 for the first, so two calls in one cell differ; 0 for the tool. */
    n: number;
}

const HANDLE = /^@tool:(\S+)$/;

/**
 * The view id for a mint: deterministic from the run's hash, the step's seq and the call's index in the cell, as a
 * pointer's id is from the run's hash and the step's seq, under a salt of its own so it is never a pointer's id.
 * @param {ViewMint} m Where the view is minted.
 * @returns {string} `@view:<id>`.
 */
export function viewId(m: ViewMint): string {
    return `@view:${toolToken(`${m.runHash}:view:${m.seq}`, m.n)}`;
}

/** The one text for a handle the run does not hold, whatever the reason. */
export function unknownHandle(handle: string): string {
    return `unknown handle ${handle}`;
}

/**
 * The value a handle names, for the run that names it: parsed JSON, or the error the answer carries. A stored whole is
 * read under the run's claim; a pointer that holds only its preview is read from the capture the run kept.
 * @param {string} handle The handle as the run wrote it.
 * @param {HeldValues} held The run's own pointers and stored values.
 * @returns {Promise<{ value: unknown } | { error: string }>} The value, or the error text, which carries no value.
 */
export async function resolveHandle(handle: string, held: HeldValues): Promise<{ value: unknown } | { error: string }> {
    const m = HANDLE.exec(handle);
    if (!m || !isTokenShape(m[1])) return { error: "a handle is one @tool:<id> string, as a step's result names it" };
    const p = held.pointer(m[1]);
    if (!p) return { error: unknownHandle(handle) };
    if (p.kind !== "json") return { error: `${handle} holds ${p.kind === "image" ? "an image" : p.kind}, not JSON; a view binds a JSON value in this version` };
    let text: string;
    if (p.value) {
        try { text = await held.readStored(p.value); }
        catch { return { error: unknownHandle(handle) }; }
    } else text = p.full ?? p.out;
    try { return { value: JSON.parse(text) }; }
    // The parser's message quotes the text it stopped at, which is the value: it is not passed on.
    catch { return { error: `${handle} does not hold one whole JSON value (its result was cut, or it is not JSON)` }; }
}

/**
 * Compile a template against a handle: both levels, in one answer. With an error about the handle, level 1's errors
 * still come back with it; level 2 runs only on a value the run holds.
 * @param {string} template The TSX text.
 * @param {string} handle The handle as the run wrote it.
 * @param {ViewMint} mint Where the view is minted.
 * @param {HeldValues} held The run's own pointers and stored values.
 * @returns {Promise<ViewCompileResult>} The compiled record, or the first errors and how many more.
 */
export async function compileView(template: string, handle: string, mint: ViewMint, held: HeldValues): Promise<ViewCompileResult> {
    const l1 = checkTemplate(template);
    const r = await resolveHandle(handle, held);
    if ("error" in r) return notCompiled([{ line: 0, col: 0, endLine: 0, endCol: 0, text: r.error }, ...l1.errors]);
    const l2 = checkAgainst(l1, r.value);
    if (l2.errors.length || l2.requires === undefined || l2.draws === undefined) return notCompiled(l2.errors);
    return { view: viewId(mint), handle, requires: l2.requires, draws: l2.draws };
}

function notCompiled(errors: ViewError[]): ViewNotCompiled {
    return {
        errors: errors.slice(0, VIEW_MAX_ERRORS).map(e => ({ line: e.line, col: e.col, text: e.text })),
        more: Math.max(0, errors.length - VIEW_MAX_ERRORS),
    };
}

/**
 * The answer as text, for the tool form: the compiled record's three lines, or the error lines.
 * @param {ViewCompileResult} r What compiling answered.
 * @returns {string} `compiled @view:<id> for @tool:<id>`, `requires …`, `draws …`; or `not compiled, N errors` and the lines.
 */
export function compileAnswerText(r: ViewCompileResult): string {
    if ("view" in r) return `compiled ${r.view} for ${r.handle}\nrequires ${r.requires}\ndraws ${r.draws}`;
    const total = r.errors.length + r.more;
    return [`not compiled, ${total} error${total === 1 ? "" : "s"}`, ...r.errors.map(errorLine), ...(r.more ? [`+${r.more} more`] : [])].join("\n");
}

/** Whether a result compiled. */
export const compiled = (r: ViewCompileResult): r is ViewCompiled => "view" in r;
