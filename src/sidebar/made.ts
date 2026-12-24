// made.ts — how what our UI sends came about: by a key or by the pointer, and when.

// The worker refuses a decision made by the kind of input it is itself sending to the tab (sw/trusted-window.ts), so every
// message of ours that decides something says what made it. That is read WHILE the event is handled: a handler that awaits
// something first takes `made()` before the await and passes it on, since by then another event may have come.

import { madeByEvent, type Made } from "../trusted-window-rules";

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
 * Send the worker a message that decides something, with what made it.
 * @param message the message
 * @param by what made it, when a handler took it before an await
 */
export function sendDecision<T = any>(message: Record<string, unknown>, by: Made | null = made()): Promise<T> {
    return chrome.runtime.sendMessage({ ...message, made: by }) as Promise<T>;
}

/**
 * Ask the worker whether a decision this frame carries out itself (a stored setting, a permission) may be the person's:
 * no while the worker is sending the tab the kind of input that made it. With no worker to answer none is being sent.
 * @param by what made it, when a handler took it before an await
 */
export async function mayDecide(by: Made | null = made()): Promise<boolean> { return !(await whyNotDecide(by)); }

/** As {@link mayDecide}, with the worker's words: why the decision is not taken, or undefined when it may be. */
export async function whyNotDecide(by: Made | null = made()): Promise<string | undefined> {
    try { return (await sendDecision<{ refused?: string } | undefined>({ type: "MAY_DECIDE" }, by))?.refused || undefined; } catch { return undefined; }
}

/** Give the host a message that decides something, with what made it: the host puts the same `made` on what it sends the worker. */
export const withMade = <T extends object>(message: T, by: Made | null = made()): T & { made: Made | null } => ({ ...message, made: by });

/**
 * A sessions port of this frame, whose commands say what made them and which sends the worker's mark straight back, behind
 * the commands it already carries.
 * @param port the port, just opened
 */
export function markedPort(port: chrome.runtime.Port): chrome.runtime.Port {
    port.onMessage.addListener((m: { type?: unknown; id?: unknown } | undefined) => { if (m?.type === "mark") port.postMessage({ type: "mark", id: m.id }); });
    return { ...port, postMessage: (m: { type?: unknown }) => port.postMessage(m?.type === "cmd" ? { ...m, made: made() } : m), disconnect: () => port.disconnect(), onMessage: port.onMessage, onDisconnect: port.onDisconnect };
}
