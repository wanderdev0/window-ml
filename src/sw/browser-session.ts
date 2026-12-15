// browser-session.ts — the one answer, per worker, to "is this a new browser session?": read from the
// `chrome.storage.session` mark, which outlives an eviction and never a restart, and shared by hydrate (sw-runs.ts) and the
// session index's restore (sw-sessions.ts `tabsOfThisBrowser`), so the restored runs and the restored rows agree; and the
// browser session's token, which a stored run's tab id is stamped with.

/**
 * The `chrome.storage.session` key a worker sets once it has started in this browser session. Privacy mode keeps its own
 * mark (sw-privacy.ts `PRIVACY_SESSION_KEY`) on purpose: it reads its mark lazily, at its first gate, and this one is read at
 * every worker start, so one mark would tell privacy "seen" after a worker that never ran its restart match.
 */
export const BROWSER_SEEN_KEY = "ml_sessions_browser_seen";

/**
 * The `chrome.storage.session` key holding this browser session's random token: what a stored run snapshot's tab id is
 * stamped with (sw-runs.ts `persistRun`), so a tab id from another browser session is void however the restore went.
 * Held in `storage.session` only; outside it only as a snapshot's stamp, compared for equality and never shown. Declared
 * `browser.sessionToken` beside that snapshot (sw-runs.ts), since this module is loaded once per worker in its tests.
 */
export const BROWSER_TOKEN_KEY = "ml_browser_token";

/** What a worker start found: `fresh`, a new browser session (or one that could not be told); `unread`, the mark's read failed. */
export interface BrowserSession {
    fresh: boolean;
    unread: boolean;
}

/** A new random token. */
const mint = (): string => {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
};

let answer: Promise<BrowserSession> | null = null;
let tokenAnswer: Promise<string> | null = null;   // state: browser.sessionToken — read once per worker; the token itself is in storage.session
let tokenKnown: string | undefined;   // state: browser.sessionToken — the same answer once it has settled, for a write that may not wait   // state: plumbing — read once per worker; the mark itself is in storage.session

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
 * This browser session's token (`BROWSER_TOKEN_KEY`), read once per worker and made once per browser session: what a
 * stored run snapshot's tab id is stamped with. A read that fails answers a token that is not stored, so it matches no
 * snapshot and every tab id they name is void (the safe side); a write that fails leaves the next worker to make another.
 * @returns the token, the same promise for every caller in this worker
 */
export function sessionToken(): Promise<string> {
    tokenAnswer ??= (async () => {
        let stored: unknown;
        try { stored = (await chrome.storage.session.get(BROWSER_TOKEN_KEY))?.[BROWSER_TOKEN_KEY]; } catch { return mint(); }
        if (typeof stored === "string" && /^[0-9a-f]{32}$/.test(stored)) return stored;
        const made = mint();
        try { await chrome.storage.session.set({ [BROWSER_TOKEN_KEY]: made }); } catch { /* the next worker makes another */ }
        return made;
    })().then((t) => (tokenKnown = t));
    return tokenAnswer;
}

/** {@link sessionToken} once it has settled in this worker, else undefined. */
export const sessionTokenNow = (): string | undefined => tokenKnown;

/**
 * Forget this worker's answer, as an eviction does: the next call reads the mark again. It writes nothing. Tests only, and
 * called only by the worker's eviction hook (`__mlEvictForTest`, background.ts), which must drop every piece of
 * per-worker memory to stay an eviction.
 */
export const __resetBrowserSessionForTest = (): void => { answer = null; tokenAnswer = null; tokenKnown = undefined; };
