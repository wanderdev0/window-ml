// compile-view-tool.ts — the `compile_view` tool: one call of `ml.view.compile`, for a model that writes tool calls rather than code.

// docs/spec/PROVENANCE_TEMPLATES.md, "The function form" and "The compile step". The tool checks its own argument shape,
// then hands the template and the one handle to the same compile the function reaches (sw-view-compile.ts,
// `compileView`), and answers with that result written as text (`compileAnswerText`): same arguments, same answer. The
// run host answers each call itself, for a run the worker built only, minted at the call's own step
// (sw-run-host.ts); the descriptor built here without a compile is what a preview or a run's assembly reads, and its
// `run` refuses. Not offered to any run yet: the `| view:` embed that draws a compiled view turns the offer on.

import type { MlTool } from "../contract/contract-agent";
import type { ViewCompileResult } from "../contract/contract-view";
import type { defineTool } from "../ml/ml-tool-factories";
import { compileAnswerText } from "../sw/sw-view-compile";
import { isTokenShape, TOOL_NAME_SRC } from "../pointers/token-id";

/** What the tool needs of the run host: the compile, bound to the run's held values and this call's place. */
export interface CompileViewDeps {
    compile(template: string, handle: string, name?: unknown): Promise<ViewCompileResult>;
}

/** The refusal for a `template` that is not text. */
export const COMPILE_VIEW_NO_TEMPLATE = "Error: compile_view needs template, the view's TSX text.";
/** The refusal for a `tokens` that is not a list of exactly one entry. */
export const COMPILE_VIEW_ONE_HANDLE = "Error: compile_view takes exactly one handle in tokens, e.g. tokens: [\"@tool:<id>\"].";
/** The refusal for an entry that is not one bare handle or tool-name alias: a non-string, a piped handle, a view id. */
export const COMPILE_VIEW_BARE_HANDLE = "Error: tokens[0] must be one @tool:<id> handle, as a step's result names it, or @tool:<tool name> for that tool's latest output, with no pipe; a @view: id is not a handle.";
/** The refusal for a call of a run a page started: the worker's values are never a page-built run's to compile against. */
export const COMPILE_VIEW_PAGE_RUN = "Error: compile_view is not available in a run a page started.";
/** The answer where the call cannot be placed: no step to mint its view at, or the descriptor's own `run`, which no call
 *  of a run the worker built reaches. Neither is a page's run, so neither says so. */
export const COMPILE_VIEW_NOT_RUN = "Error: compile_view could not be run for this call.";

const HANDLE = /^@tool:(\S+)$/;
/** A tool-name alias (`python_exec`): told from an id by shape, as `TokenStore.resolveRef` tells them apart. */
const ALIAS = new RegExp(`^${TOOL_NAME_SRC}$`);

/**
 * The template and the one handle a call names, or the refusal it answers. The handle is a minted id, or a tool's name
 * for its latest output, which the compile resolves to that output's id (`compileView`). Nothing is compiled for a
 * refused call.
 * @param {Record<string, unknown>} args The call's arguments.
 * @returns {{ template: string; handle: string } | { error: string }} What to compile, or the refusal.
 */
export function compileViewArgs(args: Record<string, unknown>): { template: string; handle: string } | { error: string } {
    const { template, tokens } = args;
    if (typeof template !== "string" || !template.trim()) return { error: COMPILE_VIEW_NO_TEMPLATE };
    if (!Array.isArray(tokens) || tokens.length !== 1) return { error: COMPILE_VIEW_ONE_HANDLE };
    const handle: unknown = tokens[0];
    const id = typeof handle === "string" ? HANDLE.exec(handle)?.[1] : undefined;
    if (typeof handle !== "string" || !id || !(isTokenShape(id) || ALIAS.test(id))) return { error: COMPILE_VIEW_BARE_HANDLE };
    return { template, handle };
}

/**
 * Build `compile_view`.
 * @param define the tool factory
 * @param deps the compile, from the run host for one call; absent for the descriptor a preview or an assembly reads
 * @returns the tool, never gated: it reads only what the run already holds and answers no value of it
 */
export function compileViewTool(define: typeof defineTool, deps?: CompileViewDeps): MlTool {
    return define({
        name: "compile_view",
        summary: "Compiles a view: a TSX template that shows values from one tool output, copied by the extension and marked as copied.",
        // The language is in its details (tool-details.ts), which withToolDetails points at or appends.
        description: "Compile a view: TSX showing values of one tool output, copied and marked by the extension. Compile before the answer that embeds it.",
        parameters: {
            type: "object",
            properties: {
                template: { type: "string", description: "e.g. ({ data }) => <Text>{data.name}</Text>" },
                tokens: { type: "array", items: { type: "string" }, description: "One @tool:<id> handle" },
                name: { type: "string", description: "Optional name to embed the view by, e.g. hotel-list" },
            },
            required: ["template", "tokens"],
        },
        run: async (args: Record<string, unknown>) => {
            const a = compileViewArgs(args);
            if ("error" in a) return a.error;
            if (!deps) return COMPILE_VIEW_NOT_RUN;
            return compileAnswerText(await deps.compile(a.template, a.handle, args.name));
        },
    });
}
