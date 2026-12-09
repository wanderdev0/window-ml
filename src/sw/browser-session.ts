// browser-session.ts — the one answer, per worker, to "is this a new browser session?": read from the
// `chrome.storage.session` mark, which outlives an eviction and never a restart, and shared by hydrate (sw-runs.ts) and the
// session index's restore (sw-sessions.ts `tabsOfThisBrowser`), so the restored runs and the restored rows agree.

/**
 * The `chrome.storage.session` key a worker sets once it has started in this browser session. Privacy mode keeps its own
 * mark (sw-privacy.ts `PRIVACY_SESSION_KEY`) on purpose: it reads its mark lazily, at its first gate, and this one is read at
 * every worker start, so one mark would tell privacy "seen" after a worker that never ran its restart match.
 */
export const BROWSER_SEEN_KEY = "ml_sessions_browser_seen";

/** What a worker start found: `fresh`, a new browser session (or one that could not be told); `unread`, the mark's read failed. */
export interface BrowserSession {
    fresh: boolean;
    unread: boolean;
}

let answer: Promise<BrowserSession> | null = null;   // state: plumbing — read once per worker; the mark itself is in storage.session

/**
 * Whether this worker started in a new browser session (TABLESS_RUN.md, "A run live when the browser restarted"). Read
 * once and marked once per worker; every caller gets the same answer. A read that fails answers a new session: for runs,
 * that restores them with no tab, the safe side. A write that fails is not retried: the next worker reads "new" again,
 * since no reader concludes "seen" from a mark that was never written.
 * @returns the answer, the same promise for every caller in this worker
 */
export function browserSession(): Promise<BrowserSession> {
    answer ??= (async () => {
        let seen = false, unread = false;
        try { seen = (await chrome.storage.session.get(BROWSER_SEEN_KEY))?.[BROWSER_SEEN_KEY] === true; } catch { unread = true; }
        try { await chrome.storage.session.set({ [BROWSER_SEEN_KEY]: true }); } catch { /* the next worker reads "new" again */ }
        return { fresh: !seen, unread };
    })();
    return answer;
}

/**
 * Forget this worker's answer, as an eviction does: the next call reads the mark again. It writes nothing. Tests only, and
 * called only by the worker's eviction hook (`__mlEvictForTest`, background.ts), which must drop every piece of
 * per-worker memory to stay an eviction.
 */
export const __resetBrowserSessionForTest = (): void => { answer = null; };
