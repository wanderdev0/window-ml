// toast.tsx — the amber warning card that floats over the foot of a view for a few seconds, saying why something the person clicked did not happen.
//
// The card is drawn in a `ToastSlot`, a row of no height that the panel and the overlay put just above their composer:
// the card stands on it, over what is above, so nothing in the page moves and the composer is never under it, and it
// keeps clear of an approval card that is waiting. One note at a time.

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

/** An approval card that is waiting: a step's gate, an ask inside a running step, or the task deck's card, with buttons to press. */
const WAITING_CARD = ".astep-approve:not(.leaving):not(.closing):has(.appr-btn)";

/**
 * Stand the toast where it covers no part of a waiting approval card, so what is being approved can be read: at the foot,
 * else raised above the card. A card inside a step is the whole step, since the code above its buttons is part of what is
 * approved. With no room above it, at the top edge of the transcript, below any button that is there.
 * @param slot the row the toast stands on, beside the view's `.view`
 */
function clearOfApprovals(slot: HTMLElement): void {
    const box = slot.querySelector<HTMLElement>(".toast-box"), toast = box?.firstElementChild as HTMLElement | null | undefined;
    const view = slot.parentElement?.querySelector(":scope > .view");
    if (!box || !toast || !view) return;
    const foot = slot.getBoundingClientRect().top, tall = toast.offsetHeight + 16, seen = view.getBoundingClientRect();
    /** What of each element the transcript shows. */
    const shown = (selector: string, whole?: string) => [...view.querySelectorAll(selector)]
        .map((el) => ((whole && el.closest(whole)) || el).getBoundingClientRect())
        .map((r) => ({ top: Math.max(r.top, seen.top), bottom: Math.min(r.bottom, seen.bottom) })).filter((r) => r.bottom > r.top);
    const under = (rects: { top: number; bottom: number }[], top: number) => rects.filter((r) => r.bottom > top && r.top < top + tall);
    const cards = shown(WAITING_CARD, ".astep");
    let top = foot - tall;
    for (let hit = under(cards, top); hit.length && top > seen.top; hit = under(cards, top)) top = Math.min(...hit.map((r) => r.top)) - tall;
    if (top < seen.top) {
        const buttons = shown(".astep-approve:not(.leaving) .appr-btn");
        top = seen.top;
        for (let hit = under(buttons, top); hit.length; hit = under(buttons, top)) top = Math.max(...hit.map((r) => r.bottom));
        top = Math.min(top, foot - tall);   // never over the composer
    }
    box.style.bottom = `${foot - tall - top}px`;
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
        clearOfApprovals(el);
        // Not while the pointer is on it: it would move from under the pointer. It is placed again when that leaves.
        const place = () => { if (!el.querySelector(".toast:hover")) clearOfApprovals(el); };
        const left = () => clearOfApprovals(el);
        const toast = el.querySelector(".toast");
        toast?.addEventListener("pointerleave", left);
        around.addEventListener("scroll", place, true);
        window.addEventListener("resize", place);
        // A card arrives as new nodes, and then eases to its height.
        const changed = typeof MutationObserver === "undefined" ? null : new MutationObserver(place);
        changed?.observe(around, { childList: true, subtree: true });
        const sized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
        for (const child of around.querySelector(":scope > .view")?.children ?? []) sized?.observe(child);
        return () => {
            toast?.removeEventListener("pointerleave", left); around.removeEventListener("scroll", place, true);
            window.removeEventListener("resize", place); changed?.disconnect(); sized?.disconnect();
        };
    }, [current?.id]);
    return (
        <div ref={slot} class="toast-slot" role="status">
            {current ? <Toast key={current.id} text={current.text} onGone={() => { if (note.peek()?.id === current.id) hideToast(); }} /> : null}
        </div>
    );
}
