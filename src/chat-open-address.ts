// chat-open-address.ts — how the extension's chat page opens a `window-ml:` link's view: by setting its own address.

import { addressHash } from "./sidebar/links";
import { fillPolicyDraft, showPolicy } from "./sidebar/settings/settings";
import type { PanelRoute } from "./link-address";

/**
 * Open the view a `window-ml:` link names on the chat page, by setting the page's hash, which its router reads like any other address (LINKS.md).
 * The same address twice changes nothing, so it is read again by hand.
 * @param route the resolved view
 * @param win the page's window
 */
export function openChatAddress(route: PanelRoute, win: Pick<Window, "location" | "dispatchEvent"> = window): void {
    // The card's literals are page-written: they reach the Settings form here, never the address.
    if (route.newPolicy) fillPolicyDraft(route.newPolicy);
    // The policy to show reaches the Settings view here too: an address names none.
    showPolicy(route.policy, route.edit);
    const hash = addressHash(route);
    if (win.location.hash === hash) win.dispatchEvent(new HashChangeEvent("hashchange"));
    else win.location.hash = hash;
}
