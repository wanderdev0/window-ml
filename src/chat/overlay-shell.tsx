// overlay-shell.tsx — the chat page's full-window overlay: a dark backdrop, a top bar and a body, closed by Esc or a click on the backdrop.

import type { ComponentChildren } from "preact";
import { useEffect } from "preact/hooks";

/**
 * The shell every full-window view of the chat page shares (the image lightbox, the file preview): a dark backdrop over the
 * page, a top bar with the steps and the NAME at the left (when there is a name) and the controls at the right, and the body.
 * Esc or a click on the backdrop calls `onClose`, but not an Esc a menu or dialog over the overlay has already taken
 * (`defaultPrevented`); a click inside the bar or the body does not. With no `name` the controls float over the
 * body's top right corner, out of a picture's way, as the lightbox always drew them.
 *
 * @group chat
 * @gallery none a backdrop over the whole page; drawn by the file preview and the image lightbox
 * @param label the dialog's accessible name
 * @param name the file's name, shown at the left of the bar; absent, the bar is only its controls
 * @param steps a group at the left, before the name (the file preview's previous and next), so no name moves it; only with a `name`
 * @param controls the buttons at the right of the bar, before nothing: the caller puts Close last
 * @param onClose called by Esc and by a click on the backdrop
 * @param notice one line under the bar (a read that stopped short), plain text
 * @param below what else sits under the bar (the file preview's notes about an action); a click in it keeps the overlay open
 * @param cls a class of the caller's on the backdrop, to lay its own overlay out
 */
export function OverlayShell({ label, name, steps, controls, onClose, notice, below, cls, children }: { label: string; name?: ComponentChildren; steps?: ComponentChildren; controls: ComponentChildren; onClose: () => void; notice?: string | null; below?: ComponentChildren; cls?: string; children: ComponentChildren }) {
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) onClose(); };
        addEventListener("keydown", onKey);
        return () => removeEventListener("keydown", onKey);
    }, [onClose]);
    const named = name != null;
    return (
        <div class={`chat-lightbox${named ? " chat-overlay-named" : ""}${cls ? ` ${cls}` : ""}`} role="dialog" aria-label={label} onClick={onClose}>
            {named ? (
                <div class="chat-overlay-bar" onClick={(e) => e.stopPropagation()}>
                    {steps}
                    <span class="chat-overlay-name">{name}</span>
                    <div class="chat-overlay-ctl">{controls}</div>
                </div>
            ) : (
                <div class="chat-lightbox-bar" onClick={(e) => e.stopPropagation()}>{controls}</div>
            )}
            {notice ? <div class="chat-overlay-notice" onClick={(e) => e.stopPropagation()}>{notice}</div> : null}
            {below ? <div class="chat-overlay-notes" onClick={(e) => e.stopPropagation()}>{below}</div> : null}
            <div class={named ? "chat-overlay-body" : "chat-overlay-pic"} onClick={named ? (e) => e.stopPropagation() : undefined}>{children}</div>
        </div>
    );
}
