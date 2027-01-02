// page-session-map.ts — where the router meets a page's session namespace: a page's events indexed under its origin's keys in the order the tab sent them, and which hash, if any, a tab is handed for a session.

import { PAGE_KEY_PREFIX, pageSessionKeyCached } from "../session/page-session-key";
import type { SessionSummary } from "../session/session-host";
import { originOf } from "../site-access";

/** Each tab's events still being mapped, in order: the key is a WebCrypto digest, which is async, and the index must
 *  fold a tab's events in the order the tab sent them. */
const chains = new Map<number, Promise<void>>();   // state: plumbing

/**
 * Run `step` after every earlier step for the same tab, never alongside one. A step that throws ends only itself.
 * @param tabId the sending tab
 * @param step what to do with one event
 * @returns when this step has run
 */
export function inTabOrder(tabId: number, step: () => Promise<void> | void): Promise<void> {
    const next = (chains.get(tabId) ?? Promise.resolve()).then(step).catch(() => { /* one event's failure is its own */ });
    chains.set(tabId, next);
    void next.then(() => { if (chains.get(tabId) === next) chains.delete(tabId); });
    return next;
}

/**
 * Run `step` after the tab's events still being mapped, at once when none are: what ends or moves a tab's sessions (the
 * tab closed, its document went, it navigated) must land after the events the tab sent before it, or a start still being
 * mapped would reopen a session its page had already left.
 * @param tabId the tab
 * @param step what to do
 */
export function afterTabEvents(tabId: number, step: () => void): void {
    if (!chains.has(tabId)) { step(); return; }
    void inTabOrder(tabId, step);
}

/**
 * The hash a tab on `tabOrigin` is handed for a session, or undefined when the session is not that origin's to be named.
 * Fails closed: a row with no `origin` (a session the person started, or a row written before the field existed) is
 * never named to a page.
 *  - a page's own session (a `pg_` key) is named by the hash the page gave it, and only on the origin it was made on;
 *  - a run the worker hosts for a page keeps the page's hash as its id, named only on the origin that built it;
 *  - any other hash is named when the tab's origin has a page session under it (the page's own name for it).
 * @param tabOrigin the receiving tab's top-frame origin, from the browser; undefined names nothing
 * @param hash the session's id as the worker holds it
 * @param rowOf the session index's row for an id
 * @param builderOf the page builder's record for an id (page-route.ts), read when the index holds no row: an unsaved
 *  page chat's row does not outlive an eviction, and its builder record does
 * @returns the hash to send, or undefined to send nothing
 */
export async function pageHashFor(tabOrigin: string | undefined, hash: string, rowOf: (hash: string) => SessionSummary | undefined, builderOf?: (hash: string) => Promise<{ origin: string; rawHash?: string } | undefined>): Promise<string | undefined> {
    if (!tabOrigin || typeof hash !== "string") return undefined;
    /** The page's own name for a session filed under key `key`, when it is `tabOrigin`'s. */
    const rawOf = async (key: string): Promise<string | undefined> => {
        const row = rowOf(key);
        const rec = row ?? await builderOf?.(key);
        return rec?.origin === tabOrigin && typeof rec.rawHash === "string" ? rec.rawHash : undefined;
    };
    if (hash.startsWith(PAGE_KEY_PREFIX)) return rawOf(hash);
    if (rowOf(hash)?.origin === tabOrigin) return hash;
    return (await rawOf(await pageSessionKeyCached(tabOrigin, hash))) === hash ? hash : undefined;
}

/**
 * The top-frame origin a tab shows now, as the browser reports it; undefined for a tab that is gone or shows no web page.
 * @param tabId the tab
 * @returns its origin
 */
export async function tabOriginOf(tabId: number): Promise<string | undefined> {
    try { return originOf((await chrome.tabs.get(tabId))?.url) ?? undefined; } catch { return undefined; }
}

/** The answer to a page's START_RUN, RESUME_RUN or steer for a run the worker holds. */
export const WORKER_RUN_REFUSED = "Refused: this run was started from the extension, and only the extension can drive it.";

/** What a page's START_RUN is answered when it would create a run under an id of another shape than `shortHash` makes (sw-sessions.ts `newRunIdRefusal`). */
export const RUN_ID_SHAPE_REFUSED = "Refused: a run id must be the one window.ml makes (32 lowercase hexadecimal characters).";
