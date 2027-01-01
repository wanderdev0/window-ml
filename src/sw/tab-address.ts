// tab-address.ts — tells a caller each address a tab's top frame moves to while it works on that tab (a script running there, a screenshot being taken).

type NavEvent = { addListener(fn: (d: { tabId: number; frameId: number; url: string }) => void): void };

// state: plumbing — who is told of a tab's new address, while an exec runs or a screenshot is taken
const addressWatchers = new Set<(tabId: number, url: string) => void>();

// state: plumbing — the browser's events already listened to: one listener each, for every caller
const heardEvents = new WeakSet<NavEvent>();

/**
 * Tell `onUrl` each address the tab's top frame moves to, a change without a new document included, until the returned
 * function is called.
 */
export function watchAddress(tabId: number, onUrl: (url: string) => void): () => void {
    const nav = globalThis.chrome?.webNavigation;
    for (const e of [nav?.onCommitted, nav?.onHistoryStateUpdated, nav?.onReferenceFragmentUpdated] as (NavEvent | undefined)[]) {
        if (!e || heardEvents.has(e)) continue;
        heardEvents.add(e);
        e.addListener((d) => { if (d.frameId === 0) for (const w of [...addressWatchers]) w(d.tabId, d.url); });
    }
    const watcher = (id: number, url: string): void => { if (id === tabId) onUrl(url); };
    addressWatchers.add(watcher);
    return () => { addressWatchers.delete(watcher); };
}
