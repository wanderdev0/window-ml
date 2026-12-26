// card-focus-hold.ts — while the worker sends a trusted click or type, an approval card that appears in the tab does not take the keyboard from the page.

import { CARD_FOCUS_HOLD } from "../card-focus-name";
import { CLICK_HIDE_ACK_MS } from "./sw-cdp";
import { noteRunMechanic } from "./sw-runs";

/**
 * Ask the tab's shell not to follow the card's own ask for the focus until the returned function is called. The hold is a
 * port and lasts as long as it is open, so it also ends with the worker or the document. It changes only what the card
 * asks unprompted: where the focus is stays read before every character (sw-cdp.ts `cdpKeyType`), held or not.
 * @param tabId the tab the click or type goes to
 * @returns ends the hold; call it in a `finally`. It resolves once the shell answered, at once when the tab has none, and
 *   after {@link CLICK_HIDE_ACK_MS} when none answered: the call then goes on, and the run's log says which it was
 */
export async function holdCardFocus(tabId: number): Promise<() => void> {
    let port: chrome.runtime.Port | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = await new Promise<"held" | "no-shell" | "no-answer">((done) => {
        timer = setTimeout(() => done("no-answer"), CLICK_HIDE_ACK_MS);
        try {
            port = chrome.tabs.connect(tabId, { name: CARD_FOCUS_HOLD, frameId: 0 });
            port.onMessage.addListener((m: { held?: unknown } | undefined) => { if (m?.held === true) done("held"); });
            port.onDisconnect.addListener(() => { void chrome.runtime.lastError; done("no-shell"); });
        } catch { done("no-shell"); }
    });
    clearTimeout(timer);
    if (answer !== "held") noteRunMechanic(tabId, { subsystem: "input", kind: "card-focus-hold", reason: answer, detail: { tab: tabId } });
    return () => port?.disconnect();
}
