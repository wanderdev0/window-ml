// sw-crash-reload.ts — the Reload offered beside a turn a page crash ended: reloads the one tab the session's `crashed` field names, for the chat page, the DevTools panel and the side panel only (MOVE_RUN.md, "A crash ends the turn").

import { claimReload, crashedTabOf, reloadDone } from "./sw-crash-rows";
import { recordRunLog } from "./sw-run-log";

/** What a sender outside the three surfaces that draw Reload is answered: the router's existing refusal of a message
 *  that only extension pages may send (background.ts, `SHELL_STATUS`). */
export const RELOAD_REFUSED = "Refused";

/** What a request for a session with no crashed tab is answered: the session is unknown, its turn did not end on a
 *  crash, or the crash is over (a load commit on the tab, the tab closed, the run moved). */
export const RELOAD_NO_CRASH = "This session has no crashed tab to reload.";

/** A `RELOAD_CRASHED` answer: `{ data: { ok: true } }` when the reload was asked (or one already was), else `{ error }`. */
export type ReloadCrashedAnswer = { data: { ok: true } } | { error: string };

/**
 * Whether a sender is one of the three surfaces that draw Reload: the chat page as the top document of its own tab, or
 * the panel app (sidebar.html) in no tab at all, which is where the DevTools panel and the side panel frame it. The
 * same app framed into a web page's tab (the in-page overlay) is not one: its tab is the web page's, and that page is
 * the one that crashed, so the overlay has nothing left to draw a Reload in. Anything else is refused.
 * @param sender the browser's `sender` for the message
 * @returns whether the sender may ask for a reload
 */
export function mayReload(sender: chrome.runtime.MessageSender | undefined): boolean {
    const ours = chrome.runtime.getURL("");
    if (!sender || sender.id !== chrome.runtime.id) return false;
    if (typeof sender.url !== "string" || !sender.url.startsWith(ours)) return false;
    let path: string;
    try { path = new URL(sender.url).pathname; } catch { return false; }
    if (path === "/chat.html") return sender.frameId === 0 && typeof sender.tab?.url === "string" && sender.tab.url.startsWith(ours);
    if (path === "/sidebar.html") return !sender.tab;
    return false;
}

/**
 * Serve one `RELOAD_CRASHED` request, `{ session: <hash> }` (other keys ignored): reload the tab the session's
 * `crashed` field names. A sender outside the three surfaces is refused; a session whose row names no crashed tab is
 * answered {@link RELOAD_NO_CRASH}; a second ask before the load commits reloads nothing more.
 * @param payload the message's payload
 * @param sender the browser's `sender` for the message
 * @returns the answer to send
 */
export async function reloadCrashed(payload: unknown, sender: chrome.runtime.MessageSender | undefined): Promise<ReloadCrashedAnswer> {
    if (!mayReload(sender)) return { error: RELOAD_REFUSED };
    const session = (payload as { session?: unknown } | null | undefined)?.session;
    if (typeof session !== "string") return { error: RELOAD_NO_CRASH };
    const tabId = crashedTabOf(session);
    if (tabId === undefined) return { error: RELOAD_NO_CRASH };
    if (!claimReload(tabId)) return { data: { ok: true } };
    recordRunLog(session, { subsystem: "crash", kind: "reload", detail: { session } });
    try { await chrome.tabs.reload(tabId); } catch (e) { reloadDone(tabId); return { error: String((e as Error)?.message || e) }; }
    return { data: { ok: true } };
}

