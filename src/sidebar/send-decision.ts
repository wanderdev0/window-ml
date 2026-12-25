// send-decision.ts — how the extension's own frames give the worker a decision, or ask it whether they may carry one out.

// Apart from made.ts because these calls reach `chrome.*`: the shared session views go through `services()` for them.

import type { Made } from "../input-made";
import { made, saysMade } from "./made";

/**
 * Send the worker a message that decides something, with what made it.
 * @param message the message
 * @param by what made it, when a handler took it before an await
 */
export function sendDecision<T = any>(message: Record<string, unknown>, by: Made | null = made()): Promise<T> {
    return chrome.runtime.sendMessage({ ...message, ...saysMade(by) }) as Promise<T>;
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

/**
 * A sessions port of this frame, whose commands say what made them and which sends the worker's mark straight back, behind
 * the commands it already carries.
 * @param port the port, just opened
 */
export function markedPort(port: chrome.runtime.Port): chrome.runtime.Port {
    port.onMessage.addListener((m: { type?: unknown; id?: unknown } | undefined) => { if (m?.type === "mark") port.postMessage({ type: "mark", id: m.id }); });
    return { ...port, postMessage: (m: { type?: unknown }) => port.postMessage(m?.type === "cmd" ? { ...m, ...saysMade() } : m), disconnect: () => port.disconnect(), onMessage: port.onMessage, onDisconnect: port.onDisconnect };
}
