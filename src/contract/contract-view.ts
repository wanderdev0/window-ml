// contract-view.ts — what compiling a view answers: the compiled record a step carries, or the errors.
//
// docs/spec/PROVENANCE_TEMPLATES.md, "The shape of the function" and "What the model gets back". Neither form carries a
// value of the bound output: the record is ids, the shape the template requires and the outline it draws; an error
// names a place in the template and a cause. A run's code gets them from `ml.view.compile` in an isolated exec (slice 1, PR 4).

/** A view that compiled: the record the step that compiled it carries, and what the answer prints. */
export interface ViewCompiled {
    /** The view's id, `@view:<id>`, minted by the worker from the run's hash and the step's sequence number. */
    view: string;
    /** The handle the view was compiled against, `@tool:<id>`. */
    handle: string;
    /** The name the compile was given, cleaned: the spelling an embed writes, `![caption](@view:<name>)`. Absent without one. */
    name?: string;
    /** Set when a name was given and is not kept: the fixed line saying to embed the view by its id. */
    note?: string;
    /** The shape the template reads, with the value's own kind at each leaf: `{ region: string, items: { sku: string }[] }`. */
    requires: string;
    /** The outline of what is drawn: components, `lit` for the template's own text, each slot as its chain, a count per iteration. */
    draws: string;
}

/** One error of a view that did not compile. `line` and `col` are 1-based in the template; 0 for an error about the handle. */
export interface ViewCompileError {
    line: number;
    col: number;
    text: string;
}

/** A view that did not compile: the first errors in position order, and how many more there were. */
export interface ViewNotCompiled {
    errors: ViewCompileError[];
    more: number;
}

/** What compiling a view answers. */
export type ViewCompileResult = ViewCompiled | ViewNotCompiled;

/**
 * A view a step compiled, as the step's saved record carries it (`AgentStep.views`): the view id, the template and the
 * handle as compiled, and the call's place within the step (0 for `compile_view`, the call's index in the cell for
 * `ml.view.compile`). Written by the worker's run host only, and only for a template the secret scrub leaves unchanged;
 * a page's events never carry it (event-admission.ts). The sidebar draws a `| view:` embed from it only when
 * `view` is what `viewId` mints from the run's hash, the step's seq, `n`, the template and the handle.
 */
export interface ViewRecord {
    view: string;
    template: string;
    handle: string;
    n: number;
    /** The name the compile was given, cleaned (view-name.ts): a second way for an embed to name this view, beside `view`,
     *  which is not minted from it. Absent without one, and on records saved before names existed (2026-12-22). */
    name?: string;
    /** When the record reached its step (epoch ms), on a view a DETACHED call compiled: the step was answered before the call
     *  ended, and the record came with the task's end (`agent-step-views`). A name counts from then. Absent otherwise. */
    arrived?: number;
}
