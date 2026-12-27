// names-wire.ts — a survey's names between the worker and the page: what it is given, and what it says it left.

// docs/spec/ONE_EXECUTOR.md section 9. Lists of pairs, not maps: a name may be `__proto__`. What comes back is the page's
// word, so only a name the worker already expects is read from it, and each copy is rebuilt by `checkCopy` before it is kept.

import type { NameCopy, NoCopy } from "./name-copy";
import type { SurveyLeft, SurveyNames } from "../readonly-exec";

/** {@link SurveyNames} as it is sent to the page with a survey. `given` holds page data of that page's own site only. */
export interface NamesToPage { declared: string[]; given: [name: string, copy: NameCopy, isConst: boolean][]; deletes: string[] }

/** What the page's survey reports it left. */
export interface NamesFromPage { put: [string, NameCopy][]; not: [string, NoCopy][]; deleted: string[] }

/** A survey's names as sent. */
export const namesToPage = (n: SurveyNames): NamesToPage =>
    ({ declared: [...n.declared], given: [...n.given].map(([name, g]) => [name, g.copy, g.isConst]), deletes: [...n.deletes] });

/** The names a survey runs with in the page. */
export const namesInPage = (w: NamesToPage): SurveyNames =>
    ({ declared: w.declared, given: new Map(w.given.map(([name, copy, isConst]) => [name, { copy, isConst, home: false }])), deletes: w.deletes });

/** What a survey left, as the page reports it. */
export const leftFromPage = (l: SurveyLeft): NamesFromPage =>
    ({ put: Object.entries(l.put), not: Object.entries(l.not), deleted: [...l.deleted] });

/**
 * The page's report as the worker takes it: names it sent, and nothing else of what arrived.
 * @param raw what the envelope holds
 * @param sent the names the survey was given
 * @returns what it left, its copies still unchecked; undefined when it is no report
 */
export function readLeft(raw: unknown, sent: SurveyNames): SurveyLeft | undefined {
    const w = raw as Partial<Record<keyof NamesFromPage, unknown>> | null | undefined;
    if (!w || typeof w !== "object" || !Array.isArray(w.put) || !Array.isArray(w.not) || !Array.isArray(w.deleted)) return undefined;
    const mine = new Set([...sent.declared, ...sent.given.keys()]), left: SurveyLeft = { put: Object.create(null), not: Object.create(null), deleted: [] };
    for (const f of w.put) if (Array.isArray(f) && mine.has(f[0])) left.put[f[0]] = f[1] as NameCopy;
    for (const f of w.not) if (Array.isArray(f) && mine.has(f[0]) && !(f[0] in left.put)) left.not[f[0]] = f[1] === "large" ? "large" : "kind";
    left.deleted = sent.deletes.filter((n) => (w.deleted as unknown[]).includes(n));
    return left;
}
