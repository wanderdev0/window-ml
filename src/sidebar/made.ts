// made.ts — how what our UI sends came about: by a key or by the pointer, and when.

// The worker refuses a decision made by the kind of input it is itself sending to the tab (sw/trusted-window.ts), so every
// message of ours that decides something says what made it. That is read WHILE the event is handled: a handler that awaits
// something first takes `made()` before the await and passes it on, since by then another event may have come.

import { madeByEvent, type Made } from "../input-made";

/** The last key or press this window saw. A `submit`, `change`, `input` or `blur` event names no input of its own; it comes of this one. */
let last: Made | null = null;   // state: plumbing — the event being handled
const FOLLOWS = new Set(["submit", "change", "input", "blur", "focusout"]);

/** An event as {@link Made}, or null when no person's input made it. */
function of(e: Event): Made | null {
    const by = madeByEvent(e as Event & { detail?: unknown });
    // By the clock the worker reads, counted back from now: `performance.timeOrigin` is the clock at load, and falls behind
    // it when the computer sleeps or its time is set.
    return by ? { by, at: Math.round(Date.now() - (performance.now() - e.timeStamp)) } : null;
}

if (typeof window !== "undefined")
    for (const type of ["keydown", "keyup", "pointerdown", "pointerup", "click"]) window.addEventListener(type, (e) => { last = of(e); }, true);

/** What made the event being handled now; null outside one, which the worker takes as made by its own input while it sends any. */
export function made(): Made | null {
    const e = typeof window === "undefined" ? undefined : window.event;
    return !e ? null : FOLLOWS.has(e.type) ? last : of(e);
}

/**
 * The part of a message to the worker that says what made it: spread into it. Nothing outside an event, which the worker reads as unknown.
 * @param by what made it, when a handler took it before an await
 */
export const saysMade = (by: Made | null = made()): { made?: Made } => by ? { made: by } : {};

/** Give the host a message that decides something, with what made it: the host puts the same `made` on what it sends the worker. */
export const withMade = <T extends object>(message: T, by: Made | null = made()): T & { made?: Made } => ({ ...message, ...saysMade(by) });
