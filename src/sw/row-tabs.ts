// row-tabs.ts — which tab each session row came to name in THIS browser session (`ml_row_tabs` in storage.session), so a
// row restored from disk keeps its tab id only when this browser session gave it: an id from before a restart, from an
// archive or a backup, or left on disk by a write-back that never landed, names another tab now or none.

import { defineState } from "../state-registry";
import type { SessionSummary } from "../session/session-host";

/** The `chrome.storage.session` key: `{ [session hash]: tab id }`, a hash and an id only. */
export const ROW_TABS_KEY = "ml_row_tabs";

defineState({
    id: "session.rowTabs", scope: "browser", realm: "worker", audience: "never", lostOn: ["browser-restart"],
    describe: "Which tab each session row came to name in this browser session, so a row restored from disk keeps a tab id only when this browser session gave it.",
});

let copy: Record<string, number> | null = null;   // state: session.rowTabs — the worker's copy of the map in storage.session
let loading: Promise<Record<string, number> | null> | null = null;   // state: plumbing — the one read per worker
let writes: Promise<void> = Promise.resolve();   // state: plumbing — the writes, one after another

/** A map as stored: only string keys with a positive integer id. */
const parse = (v: unknown): Record<string, number> =>
    v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, id]) => Number.isInteger(id) && (id as number) > 0)) as Record<string, number> : {};

/**
 * The map as this browser session holds it, read once per worker; null when it cannot be read, which keeps no row's tab.
 * @returns the map, or null
 */
export function rowTabsNow(): Promise<Record<string, number> | null> {
    loading ??= (async () => {
        try {
            copy = parse((await chrome.storage.session.get(ROW_TABS_KEY))?.[ROW_TABS_KEY]);
            return copy;
        } catch { return null; }
    })();
    return loading;
}

/**
 * Record the tab a row's page names now (the session index's `onPageTab`), or that it names none.
 * @param hash the session
 * @param tabId the tab, or undefined
 */
export function noteRowTab(hash: string, tabId: number | undefined): void {
    writes = writes.then(async () => {
        const held = await rowTabsNow();
        if (!held) return;   // unreadable: nothing is kept on restore anyway
        if (tabId === undefined ? !(hash in held) : held[hash] === tabId) return;
        const next = { ...held };
        if (tabId === undefined) delete next[hash]; else next[hash] = tabId;
        copy = next;
        loading = Promise.resolve(next);
        await chrome.storage.session.set({ [ROW_TABS_KEY]: next });
    }).catch(() => { /* a lost write voids that row's tab at the next restore: the safe side */ });
}

/**
 * Rows from disk with each `page.tabId` this browser session did not give that row dropped (a missing or unequal entry).
 * @param rows the stored rows
 * @param held the map ({@link rowTabsNow}); null keeps none
 * @returns the rows, each copied only when its tab id is dropped
 */
export function keepOwnTabs<R extends { summary: SessionSummary }>(rows: readonly R[], held: Record<string, number> | null): R[] {
    return rows.map((r) => {
        const page = r.summary.page;
        if (page?.tabId == null || held?.[r.summary.id?.hash] === page.tabId) return r;
        const { tabId: _void, ...rest } = page;
        return { ...r, summary: { ...r.summary, page: rest } };
    });
}

/** Forget this worker's copy, as an eviction does. Tests only (`__mlEvictForTest`). */
export const __resetRowTabsForTest = (): void => { copy = null; loading = null; writes = Promise.resolve(); };
