// match-index.ts — which match of its selector a click or type acts on, for the card that states it and the page's words about it.

/**
 * The match a call's `index` names, counted from 0. A model may write the number as text or in a list, and the tools read
 * it as a number then too, so the card states that number.
 * @param index the call's `index`, as the model wrote it
 * @returns the match, 0 for none given and for a value that names no match
 */
export function matchIndex(index: unknown): number {
    let n: number;
    try { n = Number(index ?? 0); } catch { return 0; }   // an object that gives no number
    return Number.isInteger(n) && n > 0 ? n : 0;
}
