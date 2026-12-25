// input-made.ts — what made a decision in our own UI (a key or the pointer, and when), read off the event it answers.

// Apart from trusted-window-rules.ts because the chat page and the phone draw the same controls: they read what made an
// answer and carry none of the worker's list of messages.

/** What made a decision: a key, or the pointer. */
export type InputKind = "key" | "pointer";

/** How a message of our UI came about: the kind of the event it answers, and that event's time (ms since the epoch). */
export interface Made { by: InputKind; at: number }

/**
 * When an event happened (ms since the epoch), by the clock the worker reads: counted back from now, since
 * `performance.timeOrigin` is that clock at load and falls behind it when the computer sleeps or its time is set.
 * @param e the event
 */
export const eventAt = (e: { timeStamp: number }): number => Math.round(Date.now() - (performance.now() - e.timeStamp));

/**
 * The kind of the event a decision answers. A click a key made (Enter or Space on a button) is a key's: the browser gives
 * it no press count.
 * @param e the event, as the DOM hands it over
 * @returns the kind, or null for an event no person's input made
 */
export function madeByEvent(e: { type: string; detail?: unknown; isTrusted?: boolean }): InputKind | null {
    if (e.isTrusted === false) return null;
    if (/^key/.test(e.type)) return "key";
    if (e.type === "click") return Number(e.detail) > 0 ? "pointer" : "key";
    return /^(pointer|mouse|touch|aux|dbl|context|wheel|drag|drop)/.test(e.type) ? "pointer" : null;
}
