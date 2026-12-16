// ask-site.ts — the check on where a cell paused (`AskSite`), for every place it crosses from code that may be wrong or hostile.

import type { AskSite } from "./contract/contract-debug";

/** The furthest line a site may name: past it the number is a mistake or an attack, and a card is not drawn that far down. */
export const ASK_SITE_MAX_LINE = 100_000;
/** The furthest column a site may name. */
export const ASK_SITE_MAX_COL = 1_000_000;

/**
 * A site as the worker accepts it: four whole numbers, lines from 1 and columns from 0, within the limits, the end not before
 * the start. Anything else is not a site, and its call is made as if it had none: the site is a hint, so a bad one is never a
 * reason to refuse the call.
 * @param v what arrived (a request's `site`)
 * @returns a fresh object of exactly the four numbers, or undefined
 */
export function askSiteOf(v: unknown): AskSite | undefined {
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    const { line, col, endLine, endCol } = v as Record<string, unknown>;
    const whole = (n: unknown, min: number, max: number): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= max;
    if (!whole(line, 1, ASK_SITE_MAX_LINE) || !whole(endLine, 1, ASK_SITE_MAX_LINE) || !whole(col, 0, ASK_SITE_MAX_COL) || !whole(endCol, 0, ASK_SITE_MAX_COL)) return undefined;
    if (endLine < line || (endLine === line && endCol < col)) return undefined;
    return { line, col, endLine, endCol };
}

/** The members whose calls raise an ask, by the name a cell writes. */
export type PausedCall = "ml.sh.run" | "ml.sh.read" | "ml.sh.put" | "ml.fetch" | "ml.table";

/** A site as a member hands it to the ask: the span, and the call it says it is the span of. `call` is the member's own
 *  (the worker knows which member is asking), never anything the cell sent. */
export type SiteOfCall = AskSite & { call?: string };

/**
 * A site kept only when its span, in the code the WORKER holds for the step, is a call of the member that is asking, by that
 * member's written name: the name, optional whitespace (Python allows it before the parenthesis), `(`, and the span ends at a
 * `)`. A span on an alias (`run = ml.sh.run; run(...)`), a comment, a string, another call or another member is dropped, and
 * so is any span when no code is held or no member is named. The code is never read from the request.
 *
 * RESIDUAL, and only that: with two calls of the same member in a cell, the cell can still point at the other one. The
 * card's arguments are what the person approves; the marks only show where.
 * @param code the step's code as the run recorded it, or undefined when the worker does not hold it
 * @param site what the member handed over
 * @returns the span alone, or undefined
 */
export function askSiteIn(code: string | undefined, site: SiteOfCall | undefined): AskSite | undefined {
    const span = askSiteOf(site);
    if (!span || typeof code !== "string" || typeof site?.call !== "string") return undefined;
    const lines = code.split("\n");
    if (span.line > lines.length || span.endLine > lines.length) return undefined;
    if (span.col > lines[span.line - 1].length || span.endCol > lines[span.endLine - 1].length) return undefined;
    const offset = (line: number, col: number) => lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + col;
    const text = code.slice(offset(span.line, span.col), offset(span.endLine, span.endCol));
    const name = site.call.replace(/[.]/g, "\\.");
    return new RegExp(`^${name}\\s*\\(`).test(text) && text.endsWith(")") ? span : undefined;
}
