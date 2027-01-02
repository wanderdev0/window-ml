// sw-focus.ts — WHERE THE USER IS, read from the browser for `chat_metadata`: the focused window, if any, and its
// active tab. The rules about what a run may be told are `userFocusLine` (user-focus.ts); this only reads.

import { focusWhere, userFocusLine, type FocusDetail, type FocusSnapshot } from "./user-focus";
import type { CurrentFocus, CurrentSnapshot } from "../agent/current-context";
import { isLocalRuntime } from "./local-runtime";
import { getConfig } from "./sw-llm";
import { tabCovered } from "./sw-privacy";

/**
 * A tab's address. The browser withholds the address of an extension page (the chat page), so such a tab is looked up
 * among this extension's own open pages, by the page itself and not a frame inside it; "" when it is none of them.
 * @throws when the browser does not list them, so the tab may be the chat page or not
 */
async function tabUrl(t: chrome.tabs.Tab): Promise<string> {
    const url = t.url || t.pendingUrl;
    if (url) return url;
    const own = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] });
    return own.find((c) => c.tabId === t.id && c.frameId === 0)?.documentUrl ?? "";
}

/** The browser's focus right now. Never rejects: a browser that will not say is "nothing to report". */
export async function readFocus(): Promise<FocusSnapshot | null> {
    try {
        const w = await chrome.windows.getLastFocused({ populate: true });
        const at = Date.now();
        // `getLastFocused` answers with the last focused window even when another APPLICATION has focus; `focused`
        // is what says whether the user is in the browser at all.
        if (!w?.focused) return { browserFocused: false, at };
        const t = w.tabs?.find((x) => x.active);
        // A tab privacy mode covers (gate 6): the browser "would not answer", so the line reads as it does when focus is
        // unknown (none at all), and a covered tab cannot be told from no information.
        if (t?.id != null && await tabCovered(t.id)) return null;
        return {
            browserFocused: true,
            at,
            ...(t?.id != null ? { tab: { tabId: t.id, url: await tabUrl(t), title: t.title || "", incognito: !!w.incognito } } : {}),
        };
    } catch { return null; }
}

/**
 * The `user focus` line for a run, or null: nothing to say (the user is on the agent's tab), the setting is off, or
 * the browser would not answer. `agentTabId` is null for a run with no tab.
 */
export async function focusLineFor(runHash: string, agentTabId: number | null, detail: FocusDetail): Promise<string | null> {
    return userFocusLine(await allowedFocus(), { agentTabId, runHash, detail, ownsRuntime: isLocalRuntime, chatPageUrl: chrome.runtime.getURL("chat.html") });
}

/** The focus a run may be told of: null when the person turned `agentSeesFocus` off, a covered tab has it, or the
 *  browser would not answer. The one gate in front of the tool's line and `ml.current.focus`. */
async function allowedFocus(): Promise<FocusSnapshot | null> {
    const cfg = await getConfig().catch(() => null);
    return cfg && cfg.agentSeesFocus === false ? null : readFocus();
}

/** The member's name under `ml.current`: one constant, so a rename is one edit (the type checks it is a field). */
const CURRENT_FOCUS = "focus" satisfies keyof CurrentSnapshot;

/** Whether a script names `focus`: the browser is asked only then. */
export const namesFocus = (js: unknown): boolean => typeof js === "string" && new RegExp(`\\b${CURRENT_FOCUS}\\b`).test(js);

/**
 * The snapshot with `focus` added, on a copy, when `wanted` and there is a place to say; otherwise the snapshot as it
 * was, with no key and no word about why, so a covered tab reads as the run's own tab and as a silent browser do.
 * @param current the snapshot as the host made it
 * @param runHash the run's session hash
 * @param agentTabId the run's tab, or null for a run with none
 * @param wanted whether to ask the browser: a script that does not name `focus` costs no read
 */
export async function withFocus(current: CurrentSnapshot, runHash: string, agentTabId: number | null, wanted: boolean): Promise<CurrentSnapshot> {
    if (!wanted) return current;
    const where: CurrentFocus["where"] | null = focusWhere(await allowedFocus(), { agentTabId, runHash, ownsRuntime: isLocalRuntime, chatPageUrl: chrome.runtime.getURL("chat.html") });
    return where ? { ...current, [CURRENT_FOCUS]: { where } } : current;
}
