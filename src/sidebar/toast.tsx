// toast.tsx — the amber warning card that floats over the foot of a view for a few seconds, saying why something the person clicked did not happen.
//
// The card is drawn in a `ToastSlot`, a row of no height that each surface puts just above its composer: the card stands
// on it, over what is above, so nothing in the page moves and the composer is never under it. One note at a time.

import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { IconClose } from "./icons";
import { useLeavingNote } from "./leaving-note";
import { WarnCard } from "./settings/settings-row";

/** How long a toast is on screen before it leaves by itself. */
export const TOAST_MS = 6000;
/** The least time a toast has left once the pointer and the focus are both out of it. */
export const TOAST_AFTER_HOLD_MS = 3000;
/** How long a toast takes to open and to collapse. */
const TOAST_COLLAPSE_MS = 240;

/** The note on show, or null; `id` tells a second one of the same words from the first. */
const note = signal<{ id: number; text: string } | null>(null);   // state: ui (one-shot: set by a refused click, cleared when the card goes)
let shown = 0;   // state: plumbing (the counter that makes two notes of one sentence two cards)

/** Put `text` in the view's toast, in place of the one there. */
export function showToast(text: string): void { note.value = { id: ++shown, text }; }
/** Take the toast away at once. */
export function hideToast(): void { note.value = null; }

/**
 * The card itself, with its x: it leaves after `TOAST_MS`, waits while the pointer or the focus is on it, and collapses.
 * @param text drawn as text
 * @param onGone called when it has left
 * @param expires false keeps it until closed (the gallery)
 * @group primitives
 * @gallery refused {"text": "This file can't be opened: its session was not saved, or it was deleted.", "expires": false}
 */
export function Toast({ text, onGone, expires = true }: { text: string; onGone?: () => void; expires?: boolean }) {
    const card = useRef<HTMLDivElement>(null);
    const { close } = useLeavingNote(card, { ms: TOAST_MS, afterHoldMs: TOAST_AFTER_HOLD_MS, collapseMs: TOAST_COLLAPSE_MS, expires, onGone,
        refocus: (_note, from) => from?.isConnected && from.focus({ preventScroll: true }) });
    return (
        <div class="toast-box">
            <div ref={card} class="toast">
                <WarnCard tone="amber" title="Warning">{text}</WarnCard>
                <button class="hbtn toast-x" aria-label="Dismiss" onClick={close}><IconClose /></button>
            </div>
        </div>
    );
}

/**
 * Raise the card while it would lie over an approval's buttons: they are at the foot of the transcript, where it stands.
 * @param slot the row the card stands on
 */
function clearOfButtons(slot: HTMLElement): void {
    const box = slot.querySelector<HTMLElement>(".toast-box"), card = box?.firstElementChild as HTMLElement | null | undefined;
    if (!box || !card || card.matches(":hover")) return;
    const foot = slot.getBoundingClientRect().top, tall = card.offsetHeight + 16;
    const buttons = [...(slot.parentElement?.querySelectorAll(".appr-btn") ?? [])].map((b) => b.getBoundingClientRect()).filter((r) => r.height);
    let lift = 0;
    for (;;) {
        const under = buttons.filter((r) => r.bottom > foot - lift - tall && r.top < foot - lift);
        if (!under.length) break;
        lift = foot - Math.min(...under.map((r) => r.top));
    }
    box.style.bottom = `${lift}px`;
}

/**
 * Where a view's toast stands: a row of no height, put just above the view's composer. Its live region is always in the
 * page, so a card put into it is read out.
 * @group primitives
 * @gallery none draws only the card showToast puts in it; see Toast
 */
export function ToastSlot() {
    const slot = useRef<HTMLDivElement>(null);
    const current = note.value;
    // A view that goes takes its note with it: the next view does not show it again.
    useEffect(() => hideToast, []);
    useLayoutEffect(() => {
        const el = slot.current!, around = el.parentElement;
        if (!current || !around) return;
        const place = () => clearOfButtons(el);
        place();
        around.addEventListener("scroll", place, true);
        window.addEventListener("resize", place);
        const changed = typeof MutationObserver === "undefined" ? null : new MutationObserver(place);
        changed?.observe(around, { childList: true, subtree: true });
        return () => { around.removeEventListener("scroll", place, true); window.removeEventListener("resize", place); changed?.disconnect(); };
    }, [current?.id]);
    return (
        <div ref={slot} class="toast-slot" role="status">
            {current ? <Toast key={current.id} text={current.text} onGone={() => { if (note.peek()?.id === current.id) hideToast(); }} /> : null}
        </div>
    );
}
