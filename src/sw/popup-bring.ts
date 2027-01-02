// popup-bring.ts — "bring a session here" from the toolbar popup: which tab it means, the list for that tab, and the one move the list allows (MOVE_RUN.md).

import { defineState } from "../state-registry";
import { bringableSessions, bringHere } from "./bring-here";
import { originOf, type PopupBringList } from "./bring-order";
import { NOT_A_WEB_PAGE, type MoveOutcome } from "./move-run";
import { placementRefusal } from "./sw-privacy";

/** What the person reads when the tab, its site or the list is no longer the one they chose from. */
export const CHOOSE_AGAIN = "The tab changed, so no session was brought here. Choose again.";

/** What the last list was made for. `used`: a move with its token is being made, or was. */
let made: { token: string; tabId: number; site: string; used: boolean } | null = null;
defineState({
    id: "popup.bringList", scope: "browser", realm: "worker", audience: "human", lostOn: ["worker-eviction"],
    describe: "The tab and site the popup's last list of sessions to bring here was made for. The next move from the popup goes there or nowhere.",
    read: () => (made ? { tabId: made.tabId, site: made.site, used: made.used } : undefined),
});

/**
 * Whether a message came from the toolbar popup itself: our own id, in no tab, its address's path exactly `/popup.html`
 * (a query is not part of the path). A popup.html opened as a tab has a tab and is refused. One framed by another page of
 * ours could not be told apart, since the browser names a frame only for a sender in a tab; no page of ours frames it, and
 * it is not web-accessible, so no site can.
 * @param sender the message's sender, as the browser reports it
 */
export function isPopup(sender: chrome.runtime.MessageSender | undefined): boolean {
    if (!sender || sender.id !== chrome.runtime.id || sender.tab || sender.frameId) return false;
    if (typeof sender.url !== "string" || !sender.url.startsWith(chrome.runtime.getURL(""))) return false;
    try { return new URL(sender.url).pathname === "/popup.html"; } catch { return false; }
}

/** The tab the popup stands over: the active one of the last focused normal window, and its site. Null when there is none, or it shows no web page. */
async function shownTab(): Promise<{ tabId: number; url: string; site: string } | null> {
    const win = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => undefined);
    if (win?.id == null || win.type !== "normal") return null;
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    const url = tab?.url || "";
    return tab?.id != null && /^https?:/i.test(url) ? { tabId: tab.id, url, site: originOf(url) } : null;
}

/**
 * The sessions the popup may bring to the tab it stands over, and the token that lets it bring one. Each list ends the one before it.
 * @returns the list, or why there is none: a covered tab and a page no session can be on have neither list nor token
 */
export async function popupBringable(): Promise<PopupBringList | { refused: string }> {
    made = null;
    const tab = await shownTab();
    if (!tab) return { refused: NOT_A_WEB_PAGE };
    const covered = await placementRefusal(tab.tabId);
    if (covered) return { refused: covered };
    made = { token: crypto.randomUUID(), tabId: tab.tabId, site: tab.site, used: false };
    return { token: made.token, site: tab.site, sessions: bringableSessions(tab.tabId, tab.url) };
}

/**
 * Bring a session to the tab the popup's last list was made for, when the popup still stands over it and it still shows
 * the same site. The site goes with the move, so a tab that leaves it before the move is made gets nothing. A token serves
 * one move that is made or queued; a refused one leaves it good.
 * @param hash the session
 * @param token the list's
 * @returns moved, queued, or why not
 */
export async function popupBring(hash: string, token: unknown): Promise<MoveOutcome> {
    const list = made;
    if (!list || list.used || token !== list.token) return { refused: CHOOSE_AGAIN };
    list.used = true;
    let taken = false;
    try {
        const tab = await shownTab();
        if (made !== list || tab?.tabId !== list.tabId || tab.site !== list.site) return { refused: CHOOSE_AGAIN };
        const r = await bringHere(hash, list.tabId, list.site);
        taken = !("refused" in r);
        return r;
    } finally { list.used = taken; }
}
