// session-policies.ts — the extension pages' side of a session's policies for the summary page's Access tab: the read
// (`POLICIES` `{ op: "session" }`) and the worker's empty signal that a policy changed. Read-only: nothing here writes one.

import type { PolicyRow } from "../sw/sw-policy-view";
import { POLICIES_CHANGED } from "../policies-changed";

/**
 * One session's policies as the worker reads them.
 * @param hash the session's bare hash
 * @returns the rows, or null when the worker did not answer or refused: unknown, never "none"
 */
export function readSessionPolicies(hash: string): Promise<PolicyRow[] | null> {
    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage({ type: "POLICIES", payload: { op: "session", hash } }, (resp: { data?: { rows?: PolicyRow[] } } | undefined) => {
                resolve(!chrome.runtime.lastError && Array.isArray(resp?.data?.rows) ? resp.data.rows : null);
            });
        } catch { resolve(null); }
    });
}

/**
 * Call `fn` after any policy changed. The signal carries nothing, so the caller reads again.
 * @param fn what to call
 * @returns the unsubscribe
 */
export function onPoliciesChanged(fn: () => void): () => void {
    const heard = (msg: { type?: unknown } | undefined, sender: chrome.runtime.MessageSender): boolean => {
        if (sender.id !== chrome.runtime.id || sender.tab) return false;   // the service worker's word only
        if (msg?.type === POLICIES_CHANGED) fn();
        return false;
    };
    chrome.runtime.onMessage.addListener(heard);
    return () => chrome.runtime.onMessage.removeListener(heard);
}
