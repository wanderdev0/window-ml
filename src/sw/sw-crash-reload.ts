// sw-crash-reload.ts — the Reload offered beside a turn a page crash ended: reloads the one tab the session's `crashed` field names, for the chat page, the DevTools panel and the side panel only (MOVE_RUN.md, "A crash ends the turn").

/** What a sender outside the three surfaces that draw Reload is answered: the router's existing refusal of a message
 *  that only extension pages may send (background.ts, `SHELL_STATUS`). */
export const RELOAD_REFUSED = "Refused";

/** What a request for a session with no crashed tab is answered: the session is unknown, its turn did not end on a
 *  crash, or the crash is over (a load commit on the tab, the tab closed, the run moved). */
export const RELOAD_NO_CRASH = "This session has no crashed tab to reload.";

/** A `RELOAD_CRASHED` answer: `{ data: { ok: true } }` when the reload was asked (or one already was), else `{ error }`. */
export type ReloadCrashedAnswer = { data: { ok: true } } | { error: string };

/**
 * Serve one `RELOAD_CRASHED` request, `{ session: <hash> }`. FIRST PUSH: refuses every request with
 * {@link RELOAD_REFUSED}, so the red-team rows written against it fail first; the handler replaces it before review.
 * @param _payload the message's payload
 * @param _sender the browser's `sender` for the message
 * @returns the answer to send
 */
export async function reloadCrashed(_payload: unknown, _sender: chrome.runtime.MessageSender | undefined): Promise<ReloadCrashedAnswer> {
    return { error: RELOAD_REFUSED };
}
