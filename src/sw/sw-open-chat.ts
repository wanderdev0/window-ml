// sw-open-chat.ts — open the chat page, or focus it where it is already open, at a view an extension surface names:
// the popup's two buttons and a `window-ml:` link on the HUD card (OPEN_CHAT_PAGE, docs/spec/LINKS.md).

import { parseAddress } from "../link-address";
import type { SessionsServerMessage } from "../session/session-server";

/**
 * The chat page's hash for an address an extension surface asked to open: `""` for none (the page as it opens), the
 * address as a hash where it is one a link resolves (`parseAddress`), or null to refuse. The URL is always ours,
 * `chat.html` and this hash: nothing the sender sends becomes a URL.
 * @param address what follows `window-ml:`, or absent for the page itself
 */
export function chatHashFor(address: unknown): string | null {
    if (address === undefined || address === "") return "";
    if (typeof address !== "string" || !parseAddress(address)) return null;
    return `#/${address}`;
}

/** What an extension surface sends to open the chat page at a file of a session: the session's hash and the path under
 *  `/files/`, as `OPEN_CHAT_PAGE`'s `payload.file`. */
export interface ChatFileTarget { hash: string; path: string }

/** The longest path a file target may carry, in characters: past it the request is refused, so nothing unbounded is held. */
const FILE_PATH_MAX = 4096;

/** A sender's `payload.file` as a target of ours, its two fields copied and nothing else, or null for any other shape. */
export function chatFileOf(file: unknown): ChatFileTarget | null {
    if (!file || typeof file !== "object") return null;
    const { hash, path } = file as Partial<ChatFileTarget>;
    if (typeof hash !== "string" || !hash || typeof path !== "string" || !path || path.length > FILE_PATH_MAX) return null;
    return { hash, path };
}

/**
 * The chat page's hash for the session of a file target (`#/s/<runtime:hash>`), or null to refuse a session this browser
 * does not list. The path is never part of it: a URL can end in browser history.
 * @param file the target, from `chatFileOf`
 * @param known whether this browser's session index lists a hash
 * @param runtime this browser's runtime id (`localRuntimeId`)
 */
export function chatFileHashFor(file: ChatFileTarget, known: (hash: string) => boolean, runtime: string): string | null {
    return known(file.hash) ? `#/s/${runtime}:${file.hash}` : null;
}

/** The file each opened chat tab is to be sent, until its page's port takes it or the tab closes. */
const heldFiles = new Map<number, ChatFileTarget>();   // state: plumbing — by tab id; lost with the worker, and then the page opens at the session only
/** The chat pages connected now, by port, each with its tab: where a held file can be sent at once. */
const chatPorts = new Map<chrome.runtime.Port, number>();   // state: plumbing — live ports, gone on disconnect

/** Send tab `tabId`'s held file down `port`, once. A port that is already gone leaves it held for the page's next one. */
function sendHeldFile(tabId: number, port: chrome.runtime.Port): boolean {
    const file = heldFiles.get(tabId);
    if (!file) return false;
    const frame: SessionsServerMessage = { type: "file", hash: file.hash, path: file.path };
    try { port.postMessage(frame); } catch { return false; }
    heldFiles.delete(tabId);
    return true;
}

/**
 * Note an attached `ml-sessions` port when it is the chat page's own (`chat.html`, the top document of a tab), and send
 * it the file held for its tab. Any other port, the sidebar's and the DevTools panel's included, is left alone.
 */
export function attachChatPort(port: chrome.runtime.Port): void {
    const s = port.sender, tabId = s?.tab?.id;
    if (tabId == null || s!.frameId || (s!.url ?? "").split(/[?#]/)[0] !== chrome.runtime.getURL("chat.html")) return;
    chatPorts.set(port, tabId);
    port.onDisconnect.addListener(() => { chatPorts.delete(port); });
    sendHeldFile(tabId, port);
}

/**
 * Hold the file the chat page in tab `tabId` is to open, and send it now if that page is connected: a page already open,
 * or a new one whose port came before `tabs.create` answered. A second hold for the tab replaces the first.
 */
export function holdChatFile(tabId: number, file: ChatFileTarget): void {
    heldFiles.set(tabId, file);
    for (const [port, id] of chatPorts) if (id === tabId && sendHeldFile(tabId, port)) return;
}

/** Forget the file held for a tab: the tab closed. */
export function dropChatFile(tabId: number): void { heldFiles.delete(tabId); }

/**
 * Open the chat page in a tab of its own, or focus it where it is already open, at `hash`. Focused rather than opened
 * twice: it is one view of this browser's sessions, and two of them would each hold their own port and scroll position.
 * @param hash from `chatHashFor` or `chatFileHashFor`
 * @returns the chat page's tab id, or undefined when the browser gave none
 */
export async function openChatPage(hash: string): Promise<number | undefined> {
    const url = chrome.runtime.getURL("chat.html");
    // This extension's own open tabs, by their document URL: an open chat puts its route in the hash (`chat.html#/…`),
    // and `chrome.tabs.query({ url })` matched only the bare URL, so it missed that page and opened a second one (a URL
    // pattern did not match it either).
    const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.TAB] });
    const open = contexts.find((c) => c.tabId >= 0 && (c.documentUrl ?? "").split("#")[0] === url);
    if (!open) return (await chrome.tabs.create({ url: url + hash }))?.id;
    // A hash-only change: the page reads it on `hashchange`, so it is not reloaded.
    await chrome.tabs.update(open.tabId, { active: true, ...(hash ? { url: url + hash } : {}) });
    // In another window, the tab is only active THERE; bring that window forward too.
    if (open.windowId >= 0) await chrome.windows.update(open.windowId, { focused: true });
    return open.tabId;
}
