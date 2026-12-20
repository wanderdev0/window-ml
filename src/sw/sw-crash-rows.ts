// sw-crash-rows.ts — the `crashed` field on a session's row (`SessionSummary.crashed`): set when a page crash ended its turn, cleared by the next turn, a move, a load commit on the tab and the tab closing, and told to that tab's DevTools and side panels as an `agent-crashed` event (MOVE_RUN.md, "A crash ends the turn").

import type { DebugAgentCrashed } from "../contract/contract-debug";
import type { SessionServer } from "../session/session-server";
import { postToFeedPorts, setFeedInitEvents } from "./sw-debug";

let server: SessionServer | null = null;   // state: plumbing
/** Tabs whose Reload was asked and whose load has not committed yet: a second ask reloads nothing more. */
const reloading = new Set<number>();   // state: plumbing

/**
 * Claim a tab's Reload: true the first time, false while one already asked has not committed.
 * @param tabId the crashed tab
 * @returns whether to reload it now
 */
export function claimReload(tabId: number): boolean {
    if (reloading.has(tabId)) return false;
    reloading.add(tabId);
    return true;
}

/**
 * Forget a tab's asked reload: it failed, its load committed, it closed, or a crash was recorded on it again.
 * @param tabId the tab
 */
export function reloadDone(tabId: number): void { reloading.delete(tabId); }

/**
 * The event that tells a tab's panels what a session's row now says. It carries the state, so a panel needs nothing
 * kept: `crashed: true` with the tab, or `crashed: false`.
 * @param hash the session's hash
 * @param tabId the crashed tab, or undefined for the clear
 * @returns the event
 */
function crashEvent(hash: string, tabId: number | undefined): DebugAgentCrashed {
    return { kind: "agent-crashed", id: hash, ts: Date.now(), save: false, session: { hash, turn: 0 }, crashed: tabId !== undefined, ...(tabId !== undefined ? { tabId } : {}) };
}

/** The tab a session's row says crashed, or undefined. */
function crashedTab(hash: string): number | undefined {
    const c = server?.index.list().find((r) => r.id.hash === hash)?.crashed;
    return c && typeof c === "object" ? c.tabId : undefined;
}

/**
 * Record that a page crash on `tabId` ended the session's turn: the row says so, and the tab's open panels are told.
 * @param hash the session's hash (the run's id)
 * @param tabId the tab whose page crashed
 */
export function markCrashed(hash: string, tabId: number): void {
    if (!server) return;
    reloadDone(tabId);
    const was = crashedTab(hash);
    if (!server.crashed(hash, { tabId })) return;
    if (was !== undefined && was !== tabId) postToFeedPorts(was, crashEvent(hash, undefined));
    postToFeedPorts(tabId, crashEvent(hash, tabId));
}

/**
 * Clear a session's crash: its row no longer offers a Reload, and the panels of the tab it named drop the line.
 * @param hash the session's hash
 */
export function clearCrashed(hash: string): void {
    if (!server) return;
    const was = crashedTab(hash);
    if (was === undefined || !server.crashed(hash, null)) return;
    postToFeedPorts(was, crashEvent(hash, undefined));
}

/**
 * Clear every session whose crash names `tabId`: a load committed there, or the tab closed.
 * @param tabId the tab
 */
function clearTab(tabId: number): void {
    reloadDone(tabId);
    if (!server) return;
    for (const r of server.index.list()) {
        if (r.crashed && typeof r.crashed === "object" && r.crashed.tabId === tabId) clearCrashed(r.id.hash);
    }
}

/**
 * The tab a crashed session's row names, for the Reload: undefined when the row names none.
 * @param hash the session's hash
 * @returns the tab, or undefined
 */
export function crashedTabOf(hash: string): number | undefined {
    return crashedTab(hash);
}

/**
 * Wire the field: a commit in a tab's top frame and the tab closing clear the crashes naming it, a row whose run now
 * shows another tab (a move) is cleared, and a panel that connects to a tab is sent each crash naming it. Called
 * once, by the module that owns the server.
 * @param s the session server
 */
export function bindCrashRows(s: SessionServer): void {
    server = s;
    setFeedInitEvents((tabId) => s.index.list()
        .filter((r) => r.crashed && typeof r.crashed === "object" && r.crashed.tabId === tabId)
        .map((r) => crashEvent(r.id.hash, tabId)));
    // A move: the run's row names a tab other than the one that crashed. Its next turn would clear it too; the move
    // clears it now, so the old tab's panels drop the line as the run leaves.
    s.watch({
        index: (u) => {
            if (u.type !== "upsert") return;
            const c = u.session.crashed, tab = u.session.page?.tabId;
            if (c && typeof c === "object" && tab != null && tab !== c.tabId) clearCrashed(u.session.id.hash);
        },
        stream: () => undefined,
    });
    if (typeof chrome === "undefined") return;
    chrome.webNavigation?.onCommitted?.addListener((d) => { if (d.frameId === 0) clearTab(d.tabId); });
    chrome.tabs?.onRemoved?.addListener((tabId) => clearTab(tabId));
}
