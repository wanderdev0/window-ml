// top-frame.ts — a tab, and its top frame, as the browser reports them, each asked in one way that never throws.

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
