// sessions-drawer.tsx — the session list slid in over the open chat, for a narrow window with a mouse (the compact layout).
//
// A phone's list IS the previous screen, so its back arrow goes there. In a compact window the arrow does not navigate
// at all: it opens the list over the chat with a scrim behind it, so there is no history entry to come back to and
// nothing to land on but where the person was. Picking a session, Escape and the scrim close it.

import { useLayoutEffect, useRef } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { useDismiss } from "../sidebar/use-dismiss";

/** How long the slide takes, in ms; `.chat-drawer-layer` in chat.css animates for the same time. */
export const DRAWER_MS = 200;

/** What a Tab can land on inside the drawer. */
const FOCUSABLE = "button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/** The arrow that opens the drawer, which focus returns to when it closes. */
const arrowOf = (): HTMLElement | null => document.querySelector<HTMLElement>(".chat-head [data-show-sessions]");

/**
 * The drawer: a scrim and a panel over the page, from the left, `min(320px, 85vw)` wide.
 * @param open whether it is open; closing keeps it mounted for the slide out
 * @param onClose asked for by the scrim, Escape, and a click on a session row
 * @param children the list
 * @group chat
 * @gallery {"open":true,"children":{"$h":["p",{"style":"padding:16px"},"The session list goes here."]}}
 */
export function SessionsDrawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ComponentChildren }) {
    // Under reduced motion nothing slides, so nothing is kept on screen for a slide that will not play.
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const { show, closing } = useDismiss(open, reduced ? 0 : DRAWER_MS);
    const panel = useRef<HTMLDivElement>(null);
    const wasOpen = useRef(false);
    // Focus moves INTO the list when it opens (the open session's row, else the first control) and back to the arrow when it
    // closes, unless the person has already put it somewhere else (a click elsewhere, the session they picked).
    useLayoutEffect(() => {
        if (open && !wasOpen.current) {
            const el = panel.current?.querySelector<HTMLElement>(".chat-row.active") ?? panel.current?.querySelector<HTMLElement>(FOCUSABLE);
            el?.focus();
        }
        if (!open && wasOpen.current) {
            const at = document.activeElement;
            if (!at || at === document.body || panel.current?.contains(at) || !at.isConnected) arrowOf()?.focus();
        }
        wasOpen.current = open;
    }, [open, show]);
    // A layout effect, as the focus above is: the key has to work from the step that draws the list, not a frame later.
    useLayoutEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            // A menu or dialog open over the list gets the key first, as it does over a sheet (`useEscapeCloses`).
            if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".chat-menu:not(.leaving), .chat-dialog")) return;
            e.preventDefault();
            onClose();
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [open, onClose]);
    if (!show) return null;
    const trap = (e: KeyboardEvent) => {
        if (e.key !== "Tab" || !panel.current) return;
        const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
        if (!items.length) return;
        const first = items[0], last = items[items.length - 1], at = document.activeElement;
        if (e.shiftKey && (at === first || !panel.current.contains(at))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (at === last || !panel.current.contains(at))) { e.preventDefault(); first.focus(); }
    };
    return (
        <div class={`chat-drawer-layer${closing ? " closing" : ""}`}>
            <div class="chat-scrim" onClick={onClose} />
            <div ref={panel} class="chat-drawer" role="dialog" aria-modal="true" aria-label="Sessions" onKeyDown={trap}
                onClick={(e) => { if ((e.target as Element).closest?.("[data-session]")) onClose(); }}>
                {children}
            </div>
        </div>
    );
}
