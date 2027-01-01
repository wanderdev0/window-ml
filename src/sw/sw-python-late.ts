// sw-python-late.ts — a detached cell's result, formatted by the service worker that did not start the cell.

// A cell's result normally becomes a task's text through python_exec's own formatter (python-tool.ts `format`), a closure the
// worker that sent the cell holds. A worker started since (the old one was evicted while the cell ran) has no such closure,
// so the result it fetches from the offscreen document (`PY_RESULT`) is read here, plainly: the output cap the tool uses,
// then the value or the error, with a sentence saying the formatting is the plain one. Each clip cuts where the scrub the
// text crosses next says (sw-scrub.ts `cutSnapshot`), so a registered value the cap would split is cut off whole, and
// nothing of the stdout is trimmed, so a value that ends in whitespace is kept whole for that scrub. The tool's casts, its table notes and
// the panel's render are not available; the model reads what the cell printed and returned.

import { clipOut, type RawCut } from "../dom/dom";
import { OUTPUT_CAP } from "../contract/contract-pointers";
import { cutTraceback } from "../python/py-traceback";
import { PY_LEFT_MANY, PY_LEFT_RESTARTED } from "../python/py-left";
import type { TaskOutcome } from "./sw-tasks";

/** The sentence a plainly formatted result ends with. */
export const PLAIN_NOTE = "(formatted after the service worker restarted: casts and table notes were not applied.)";

/**
 * A raw cell result as a task's outcome, by the plain rules.
 * @param r the offscreen document's answer for the cell (`{ ok, stdout, value, error, render }`)
 * @param cut where each clip may cut ({@link RawCut}); absent, the plain cap, which can split a registered value
 */
export function plainPyOutcome(r: unknown, cut?: RawCut): TaskOutcome {
    const x = (r && typeof r === "object" ? r : {}) as { ok?: unknown; stdout?: unknown; value?: unknown; error?: unknown; errorPieces?: unknown; render?: unknown; names?: unknown; left?: unknown; leftMany?: unknown };
    // Beside the text, never in it: which names the cell set, for its step (sw-step-names.ts).
    const names = x.names !== undefined ? { names: x.names } : {};
    const end = `${PLAIN_NOTE}${x.left === true ? `\n\n${PY_LEFT_RESTARTED}` : x.leftMany === true ? `\n\n${PY_LEFT_MANY}` : ""}`;
    const cap = OUTPUT_CAP.python_exec.default;
    const stdout = typeof x.stdout === "string" ? clipOut(x.stdout, cap, cut) : "";
    // Never trimmed: a stdout that already ends in a line break gets one more, the blank line before what follows.
    const pre = stdout.trim() ? `stdout:\n${stdout}${stdout.endsWith("\n") ? "\n" : "\n\n"}` : "";
    if (x.ok === false) return { status: "failed", result: null, text: `${pre}Python error: ${cutTraceback(String(x.error ?? "unknown error"), x.errorPieces, cap, cut)}\n${end}`, ...names };
    const v = x.value;
    const image = typeof v === "string" && /^data:image\//.test(v) && (x.render === "img" || x.render === "figure") ? v : undefined;
    const body = image ? "Returned an image."
        : v === undefined || v === null ? "(no value returned)"
            : clipOut(typeof v === "string" ? v : (() => { try { return JSON.stringify(v) ?? String(v); } catch { return String(v); } })(), cap, cut);
    return { status: "done", result: null, text: `${pre}${body}\n${end}`, ...(image ? { image } : {}), ...names };
}
