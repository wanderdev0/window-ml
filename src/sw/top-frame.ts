// top-frame.ts — a tab, its top frame and a message's document, as the browser reports them, each asked in one way that
// never throws. It imports nothing that loads the worker's stores, so any `sw-*` module may use it.

import { isNoTab } from "./no-tab";

/**
 * A tab's top frame as the browser reports it (`webNavigation.getFrame`), or null when it reports none: no such tab, no
 * webNavigation, or a no-tab run's {@link isNoTab} sentinel. Chrome checks the argument before it makes a promise, so a
 * tab id below 0 throws synchronously, and `Promise.resolve(getFrame(…)).catch` never sees it; every caller asks here.
 * @param tabId the tab
 * @returns the frame's details, or null
 */
export async function topFrame(tabId: number): Promise<{ documentId?: string; url?: string } | null> {
    if (isNoTab(tabId)) return null;
    try { return (await chrome.webNavigation?.getFrame?.({ tabId, frameId: 0 })) ?? null; } catch { return null; }
}

/**
 * A tab as the browser reports it (`tabs.get`), or null when it reports none: no such tab, or a no-tab run's
 * {@link isNoTab} sentinel. As with `getFrame`, Chrome checks the argument first (`tabId` minimum 0), so a tab id below 0
 * throws synchronously and `chrome.tabs.get(…).catch` never sees it; a run's tab is asked here.
 * @param tabId the tab
 * @returns the tab, or null
 */
export async function tabNow(tabId: number): Promise<chrome.tabs.Tab | null> {
    if (isNoTab(tabId)) return null;
    try { return (await chrome.tabs?.get?.(tabId)) ?? null; } catch { return null; }
}

/**
 * Where a stream frame goes: the document that sent the message, never another one its tab shows by then.
 * @param sender the browser's facts about who sent it
 * @returns the send's options, or null when the browser named no document: then no frame is sent
 */
export const toAsker = (sender: chrome.runtime.MessageSender): { documentId: string } | null => (typeof sender.documentId === "string" && sender.documentId ? { documentId: sender.documentId } : null);
