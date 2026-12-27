// card-acted.ts — whether the person has acted in the corner card since it got the focus: until then its keys accept nothing.

import { signal } from "@preact/signals";

/** Whether the person has acted in the card since it got the focus and the approval on it appeared. */
// state: ui — forgotten when the card loses the focus, at each new approval, and while the worker types or clicks here
export const cardActed = signal(false);
/** Whether the card's frame has the focus, so that a key reaches it at all. */
// state: ui — the frame's own focus, for the key hints
export const cardFocused = signal(false);
/** Whether the worker types or clicks in this tab (sw/card-focus-hold.ts): what arrives then is not the person's. */
// state: ui — the shell's word, set and lifted with the hold
export const cardInputHeld = signal(false);

/** The person moved to the card with the command shortcut, which the browser gives to the extension and no page can make. */
export function cardReached(): void { if (!cardInputHeld.value) cardActed.value = true; }

/** Start over: the next key accepts nothing until the person acts again. */
export function forgetActed(): void { cardActed.value = false; }

/**
 * Listen in the card's own frame for the person acting in it: a pointer pressed, or Tab. No other key is one, so that a
 * key pressed for the page's sake does not make the next one count. The loss of the focus forgets it, not its arrival,
 * which comes after the press that caused it.
 * @returns stops listening
 */
export function watchCardActs(): () => void {
    const act = (e: Event): void => {
        if (!e.isTrusted || cardInputHeld.value) return;
        const k = e as KeyboardEvent;
        if (e.type === "keydown" && (k.key !== "Tab" || k.ctrlKey || k.metaKey || k.altKey)) return;
        cardActed.value = true;
    };
    const lost = (): void => { cardFocused.value = false; forgetActed(); };
    const got = (): void => { cardFocused.value = true; };
    cardFocused.value = document.hasFocus();
    window.addEventListener("pointerdown", act, true);
    window.addEventListener("keydown", act, true);
    window.addEventListener("focus", got);
    window.addEventListener("blur", lost);
    return () => {
        window.removeEventListener("pointerdown", act, true);
        window.removeEventListener("keydown", act, true);
        window.removeEventListener("focus", got);
        window.removeEventListener("blur", lost);
    };
}
