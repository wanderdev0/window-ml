// view-returned.ts — which part of a step's output is the JSON its code returned, for the compile and the draw of a view over it.

import type { RenderDescriptor } from "../contract";

/**
 * The JSON a python_exec or exec step RETURNED, off its Out render's own `value`, where the model-facing result wraps it
 * in our lines (the tables a cell read, its printed output, why it asked): what a view over the step binds and draws.
 * Read from the field and never cut out of the result's text, which the cell's own prints can imitate. Only one whole
 * JSON object or array counts, only where the result the model read holds that value as far as it was shown it, and only
 * for a step the run host marked as made by the worker: a page can write both the render and the result of what it runs.
 * @param r the step's Out render
 * @param result the step's model-facing result
 * @param madeBy which side made the output (`AgentStep.madeBy`), as the worker's run host recorded it
 * @returns the JSON text, or undefined when the step returned none
 */
export function returnedJson(r: RenderDescriptor | undefined, result: string, madeBy: "worker" | "page" | undefined): string | undefined {
    if (madeBy !== "worker") return undefined;
    if (r?.type !== "python-out" && r?.type !== "exec-out") return undefined;
    if (r.error !== undefined || (r.type === "python-out" && (r.image || r.df || r.latex))) return undefined;
    const v = r.value;
    if (typeof v !== "string" || !/^\s*[[{]/.test(v)) return undefined;
    if (!result.includes(v.slice(0, r.valueSeen ?? v.length))) return undefined;
    try { JSON.parse(v); return v; } catch { return undefined; }
}
