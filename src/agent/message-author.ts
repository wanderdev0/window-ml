// message-author.ts — who wrote a user-role message of a run's history: the worker's own mark, kept out of the public
// message type, since no page, no backend and no model is given it.

import type { NeutralMessage } from "../contract/contract-chat";

/** A message of a worker's live or stored history. `by` stands on a user-role message no person or page sent: a task's
 *  result, a notice, a tool's images. Worker code alone sets it; a message without it reads as a person's or a page's turn,
 *  which is what a history stored before the mark existed holds. */
export interface AuthoredMessage extends NeutralMessage { by?: "worker" }

/** Whether a message is a turn a person or a page sent, which only that turn's own scrub rewrites. */
export const isSentTurn = (m: AuthoredMessage): boolean => m.role === "user" && m.by !== "worker";

/** A message as anyone outside the worker is given it, without the mark. */
export function withoutAuthor(m: AuthoredMessage): NeutralMessage {
    if (!("by" in m)) return m;
    const { by: _by, ...rest } = m;
    return rest;
}

/**
 * A history a sender supplies, with who wrote each user message decided from the worker's own record: one whose text is a
 * turn the worker holds as sent is that turn, and any other counts as the worker's, so an unknown message is masked. The
 * mark a sender supplies decides nothing.
 * @param supplied the sender's messages
 * @param held what the worker holds of the run; empty for a run it holds nothing of
 * @returns the messages, marked
 */
export function authoredFrom(supplied: readonly NeutralMessage[], held: readonly AuthoredMessage[]): AuthoredMessage[] {
    const sent = new Set(held.filter(isSentTurn).map((m) => m.content));
    return supplied.map((m) => {
        const own = withoutAuthor(m);
        return own.role === "user" && !(typeof own.content === "string" && sent.has(own.content)) ? { ...own, by: "worker" } : own;
    });
}
