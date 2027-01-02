// ask-site.ts — the check on where a cell paused (`AskSite`), for every place it crosses from code that may be wrong or hostile.

import type { AskSite } from "./contract/contract-debug";
import { tokenizePy } from "./python/py-format";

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
 *  (the worker knows which member is asking), never anything the cell sent. `values` is what the cell reported of its
 *  variables (ask-values.ts), through `sentSiteOf`. */
export type SiteOfCall = AskSite & { call?: string; values?: { name: string; text: string }[]; at?: AskSite | null };

/**
 * A site kept only when its span, in the code the WORKER holds for the step, is a call of the member that is asking, read
 * by the code's TOKENS (`tokenizePy`, where a string, a comment and a dotted name are each one token): the span starts on
 * a name token equal to the member's written name, the next token past any spaces is `(`, and the span ends just after the
 * `)` that matches it, the depth counted over bracket tokens only. So a span inside a comment or any string (an f-string's
 * braces included), on a longer name (`xml.sh.run`, `obj.ml.sh.run`), on an alias (`run = ml.sh.run; run(...)`), on a name
 * written with spaced dots or a line continuation, or ending at an inner `)` is dropped; so is every span when the code
 * does not tokenize, no code is held or no member is named. The code is never read from the request. One walk over the
 * tokens, once per ask: linear in the code's length.
 *
 * Only a python_exec step's code reaches this (`cellCodeOf`); a JS site needs a JS rule, which goes to the coordinator first.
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
    const from = offset(span.line, span.col), to = offset(span.endLine, span.endCol);
    const toks = tokenizePy(code);
    if (!toks) return undefined;
    // Every character of the code is in exactly one token, so a token's offset is the length of the ones before it.
    let at = 0, k = 0;
    while (k < toks.length && at < from) at += toks[k++].text.length;
    if (at !== from || toks[k]?.kind !== "word" || toks[k].text !== site.call) return undefined;
    at += toks[k++].text.length;
    while (toks[k]?.kind === "space") at += toks[k++].text.length;
    if (toks[k]?.kind !== "op" || toks[k].text !== "(") return undefined;
    for (let depth = 0; k < toks.length; k++) {
        const t = toks[k];
        at += t.text.length;
        if (t.kind !== "op") continue;
        if ("([{".includes(t.text)) depth++;
        else if (")]}".includes(t.text) && --depth === 0) return t.text === ")" && at === to ? span : undefined;
    }
    return undefined;
}

/**
 * Where a cell is stopped, kept only when the code the WORKER holds has an `await` there: the span starts on that keyword
 * as a token (not in a string or a comment, not part of a longer name), ends where a token ends, and holds its brackets
 * whole. A call that waits in place has no `await`; then the span is the ask's own, already checked ({@link askSiteIn}).
 * RESIDUAL, as for the site: a cell can point the arrow at another `await` of its own code, and at nothing else.
 * @param code the step's code as the run recorded it
 * @param at what the cell's runtime said, or null when the cell is running or it could not tell
 * @param site the ask's own span, as `askSiteIn` kept it
 * @returns the span alone, or null: no arrow
 */
export function stoppedSiteIn(code: string | undefined, at: unknown, site: AskSite | undefined): AskSite | null {
    const span = askSiteOf(at);
    if (!span || typeof code !== "string") return null;
    if (site && span.line === site.line && span.col === site.col && span.endLine === site.endLine && span.endCol === site.endCol) return span;
    const lines = code.split("\n");
    if (span.line > lines.length || span.endLine > lines.length || span.col > lines[span.line - 1].length || span.endCol > lines[span.endLine - 1].length) return null;
    const offset = (line: number, col: number): number => lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + col;
    const from = offset(span.line, span.col), to = offset(span.endLine, span.endCol);
    const toks = tokenizePy(code);
    if (!toks) return null;
    let pos = 0, k = 0;
    while (k < toks.length && pos < from) pos += toks[k++].text.length;
    if (pos !== from || toks[k]?.text !== "await") return null;
    let depth = 0;
    const first = k;
    for (; k < toks.length && pos < to; k++) {
        const t = toks[k];
        pos += t.text.length;
        if (t.kind !== "op") continue;
        for (const c of t.text) if ("([{".includes(c)) depth++; else if (")]}".includes(c) && --depth < 0) return null;
    }
    return pos === to && depth === 0 && k > first + 1 ? span : null;
}

/**
 * The code a step's ask site is checked against: a python_exec step's `code` argument, and nothing for any other kind of
 * step, even one carrying a `code` argument, because `askSiteIn` reads Python. The worker's run host calls only this.
 * @param ev the step's last event as the run host keeps it
 * @returns the cell's code, or undefined
 */
export function cellCodeOf(ev: { tool?: unknown; arguments?: unknown } | undefined): string | undefined {
    if (ev?.tool !== "python_exec") return undefined;
    const c = (ev.arguments as { code?: unknown } | undefined)?.code;
    return typeof c === "string" ? c : undefined;
}
