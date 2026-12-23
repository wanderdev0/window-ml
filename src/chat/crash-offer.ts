// crash-offer.ts — what the chat page offers under a session whose last turn a page crash ended: the line always, the Reload only on this browser's own copy of the row (MOVE_RUN.md, "A crash ends the turn").

import type { SessionSummary } from "../session/session-host";

/** What a Reload that was not sent answers: the session is not on a runtime whose worker holds its tab. */
export const CRASH_NOT_RELOADED = "The page was not reloaded.";

/** The crash offer under a session's last answer: `reload` is whether a working Reload is drawn beside the line. */
export interface CrashOffer { reload: boolean; }

/**
 * What a row's `crashed` field offers. A row the hub carries says `crashed: true` and names no tab, and the hub has no
 * command that reloads one, so a hub-hosted page draws the line with no Reload; a row from this browser's own worker
 * names the tab, which `RELOAD_CRASHED` reloads.
 * @param row the session's row
 * @param hubHosted whether the page reads its sessions through the hub (the phone app, the web build)
 * @returns the offer, or null when the session's last turn did not end on a crash
 */
export function crashOffer(row: Pick<SessionSummary, "crashed">, hubHosted: boolean): CrashOffer | null {
    const c = row.crashed;
    if (!c) return null;
    return { reload: !hubHosted && typeof c === "object" && Number.isInteger(c.tabId) };
}
