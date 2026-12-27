// card-focus-gate.ts — the shell's half of the worker's hold on the approval card's focus (sw/card-focus-hold.ts).

import { CARD_FOCUS_HOLD } from "../card-focus-name";
import { fromWorker } from "./shell-shot";

/** The shell's side of the holds, from {@link cardFocusGate}. */
export interface CardFocusGate {
    /** A port opened to this content script: held until it closes when it is the worker's hold, else not taken. */
    onConnect(port: chrome.runtime.Port): void;
    /** The card asks for the focus unprompted: whether to leave it where it is. */
    putOff(): boolean;
    /** Whether a hold is open: the worker is typing or clicking in this tab. */
    held(): boolean;
}

/**
 * Whether the card's own ask for the focus is followed. One hold per port, so two calls in one tab do not end each
 * other's. An ask put off is not kept: the app is told that it may ask, and knows whether an approval still waits.
 * @param onHeld told when the first hold begins and when the last one ends
 * @param mayAsk tells the app, when the last hold ends and an ask was put off under it
 */
export function cardFocusGate(mayAsk: () => void, onHeld: (held: boolean) => void = () => {}): CardFocusGate {
    const holds = new Set<chrome.runtime.Port>();   // state: ui — the worker's open holds, each gone with its port
    let asked = false;                              // state: ui — an ask was put off since the holds began
    return {
        onConnect(port) {
            if (port.name !== CARD_FOCUS_HOLD || !fromWorker(port.sender)) return;
            holds.add(port);
            if (holds.size === 1) onHeld(true);
            port.onDisconnect.addListener(() => {
                if (!holds.delete(port)) return;
                if (!holds.size) onHeld(false);
                if (holds.size || !asked) return;
                asked = false;
                mayAsk();
            });
            port.postMessage({ held: true });
        },
        putOff: () => { if (holds.size) asked = true; return holds.size > 0; },
        held: () => holds.size > 0,
    };
}
