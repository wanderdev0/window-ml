// vars-said.ts — how a name in `ml.vars` and a list of changes to it are written in a sentence, for the worker and the offscreen document alike.

import { INVISIBLE } from "../agent/security";
import { type FakedForm, fakeServedText } from "../secret-fake";

const QUOTED_CHARS = 64;

/** How many names one sentence lists before it counts the rest. */
export const LISTED_NAMES = 20;

/** Characters JSON leaves raw that draw nothing, reorder what is around them, or break a line. */
export const UNSEEN = new RegExp(`[\\p{Cc}\\p{Cs}\\p{Zl}\\p{Zp}]|${INVISIBLE.source}`, "gu");

/**
 * A name as a sentence quotes it: a JSON string on one line, cut at 64 characters, with every character that is not
 * drawn, or that reorders its neighbours, written as its escape.
 * @param shown the name, already faked
 */
export function quoteName(shown: string): string {
    const chars = [...shown];
    const cut = chars.length > QUOTED_CHARS ? `${chars.slice(0, QUOTED_CHARS).join("")}…` : shown;
    return JSON.stringify(cut).replace(UNSEEN, (ch) => Array.from({ length: ch.length }, (_, i) => `\\u${ch.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""));
}

/**
 * What a buffer would change, for the sentence that says it was kept or lost: names as code sees them, quoted.
 * @param buffer the buffer
 * @param forms this moment's forms, or null when they cannot be read: counts are given then, never a name
 * @returns `set "a", "b", delete "old"`, or `2 names set, 1 deleted`
 */
export function changesSaid(buffer: { changes: ReadonlyMap<string, { op: "set" | "delete" }> }, forms: readonly FakedForm[] | null): string {
    const of = (op: "set" | "delete"): string[] => [...buffer.changes].flatMap(([name, w]) => (w.op === op ? [name] : []));
    const sets = of("set"), deletes = of("delete");
    if (!forms) return [sets.length ? `${sets.length} name${sets.length === 1 ? "" : "s"} set` : "", deletes.length ? `${deletes.length} deleted` : ""].filter(Boolean).join(", ");
    const list = (names: string[]): string => names.slice(0, LISTED_NAMES).map((n) => quoteName(fakeServedText(n, forms))).join(", ") + (names.length > LISTED_NAMES ? ` and ${names.length - LISTED_NAMES} more` : "");
    return [sets.length ? `set ${list(sets)}` : "", deletes.length ? `delete ${list(deletes)}` : ""].filter(Boolean).join(", ");
}
