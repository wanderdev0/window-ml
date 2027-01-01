// refused-at.ts — the checks on where a dialect refusal stands in a cell (`AskWhy.at`), for the worker that stores it and every surface that reads it.

import type { AskWhy, RefusedAt } from "./contract/contract-debug";
import { ASK_SITE_MAX_COL, ASK_SITE_MAX_LINE } from "./ask-site";

/** The one cause whose reason can have a place in the cell: a policy, a setting or an earlier cell has none. */
const PLACED_CAUSE = "outside-dialect";

/**
 * A refusal's place by its shape alone: a whole line from 1, and the three other numbers all or none, the end after the
 * start. For a surface, which reads a stored event or one from a hub and may not hold the cell's own text.
 * @param v what was read
 * @returns a fresh object of exactly those numbers, or undefined
 */
export function refusedAtOf(v: unknown): RefusedAt | undefined {
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    const { line, col, endLine, endCol } = v as Record<string, unknown>;
    const whole = (n: unknown, min: number, max: number): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
    if (!whole(line, 1, ASK_SITE_MAX_LINE)) return undefined;
    if (col === undefined && endLine === undefined && endCol === undefined) return { line };
    if (!whole(col, 0, ASK_SITE_MAX_COL) || !whole(endLine, 1, ASK_SITE_MAX_LINE) || !whole(endCol, 0, ASK_SITE_MAX_COL)) return undefined;
    if (endLine < line || (endLine === line && endCol <= col)) return undefined;
    return { line, col, endLine, endCol };
}

/**
 * A refusal's place held to the code: its shape ({@link refusedAtOf}), its lines in the code and its columns in their lines.
 * @param code the cell's text as the model wrote it, from the worker's own record
 * @param v the place the refusal gave
 * @returns the place, or undefined when it does not fit
 */
export function refusedAtIn(code: unknown, v: unknown): RefusedAt | undefined {
    const at = refusedAtOf(v);
    if (!at || typeof code !== "string") return undefined;
    const lines = code.split("\n");
    if (at.line > lines.length) return undefined;
    if (at.endLine === undefined || at.endCol === undefined || at.col === undefined) return at;
    if (at.endLine > lines.length || at.col > lines[at.line - 1].length || at.endCol > lines[at.endLine - 1].length) return undefined;
    return at;
}

/**
 * A call's reason with its place checked, or without one: only `outside-dialect` has a place, and only one that passes
 * `check` stays. The reason itself is never dropped for a bad place.
 * @param why the reason
 * @param check {@link refusedAtOf} where the cell's text is not at hand, or {@link refusedAtIn} on it
 * @returns the reason; the same object when it carries no `at`
 */
export function whyWithPlace(why: AskWhy, check: (v: unknown) => RefusedAt | undefined): AskWhy {
    if (!("at" in why)) return why;
    const { at: said, ...rest } = why;
    const at = why.cause === PLACED_CAUSE ? check(said) : undefined;
    return at ? { ...rest, at } : rest;
}

/**
 * A call's reason as the loop that holds the call gives it to the gate: a place stays only where it fits the script.
 * @param name the tool
 * @param args the call's arguments as the model wrote them: an exec's script is its `js`, a Python cell's its `code`
 * @param why the reason, or none
 * @returns the reason with its place checked ({@link refusedAtIn})
 */
export function whyOfCall(name: string, args: Record<string, unknown>, why: AskWhy | undefined): AskWhy | undefined {
    return why && whyWithPlace(why, (at) => refusedAtIn(name === "exec" ? args.js ?? args.code : args.code, at));
}

/** The place a surface may mark for a step's stored reason (a hub's event can carry anything), or undefined. */
export function refusedPlaceOf(why: unknown): RefusedAt | undefined {
    if (!why || typeof why !== "object") return undefined;
    const { cause, at } = why as { cause?: unknown; at?: unknown };
    return cause === PLACED_CAUSE ? refusedAtOf(at) : undefined;
}

/** Where a registered secret's value was, in a text the scrub masked. */
const MASK = "[REDACTED:";

/**
 * What a surface marks in the text it DRAWS: the span, or the lines alone. The columns count in the cell's own text, so
 * they stand only while nothing before the span's end was masked on its lines; otherwise its lines are marked whole.
 * @param drawn the cell's text as the surface holds it, before any reflow
 * @param v the stored place
 * @returns the place to mark (`endLine` with no columns: whole lines), or undefined for no mark
 */
export function refusalMarkIn(drawn: string, v: unknown): { line: number; endLine: number; col?: number; endCol?: number } | undefined {
    const at = refusedAtOf(v);
    const lines = drawn.split("\n");
    if (!at || at.line > lines.length) return undefined;
    if (at.col === undefined || at.endLine === undefined || at.endCol === undefined) return { line: at.line, endLine: at.line };
    const endLine = Math.min(at.endLine, lines.length);
    // A span that ends at a line's column 0 holds nothing of that line.
    const whole = { line: at.line, endLine: at.endCol === 0 && endLine > at.line ? endLine - 1 : endLine };
    if (at.endLine > lines.length || at.col > lines[at.line - 1].length || at.endCol > lines[at.endLine - 1].length) return whole;
    for (let n = at.line; n <= at.endLine; n++) {
        const k = lines[n - 1].indexOf(MASK);
        if (k >= 0 && (n < at.endLine || k < at.endCol)) return whole;
    }
    return { line: at.line, col: at.col, endLine: at.endLine, endCol: at.endCol };
}
