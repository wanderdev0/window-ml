// dialog.tsx — THE ONE MODAL SHELL both surfaces use: a dimmed backdrop, a centred card, Escape and a click outside
// to leave.
//
// It exists because the third dialog was about to hand-roll the same three things a fourth time, and each copy is a
// place one of them can be forgotten — the resume form, before this, was not a dialog at all but a screen that
// REPLACED the transcript, so leaving it meant finding the ×.
//
// It lives HERE rather than in `src/chat/` because that argument only holds if everything that needs one can reach
// it: the DevTools panel loads `sidebar.css` and not `chat.css`, so a shell styled in the latter was unavailable to
// a surface that draws the same approval card — which is precisely where the fourth copy was about to be written.
// Its classes keep the `chat-` prefix; renaming them would touch every dialog for nobody's benefit.
//
// What it deliberately does NOT own is the buttons. A confirmation ends in Cancel/Delete, a rename in a submit, and
// the resume form's footer carries a sentence beside its button; a shell that insisted on a shape would be argued
// with by every one of them. It owns the frame and the ways out.

// THE CARD IS DRAWN OUT OF THE TREE IT WAS OPENED FROM. A modal is `position: fixed`, and a fixed box is placed against the
// nearest ancestor that makes a containing block (a transform, a filter, `contain`, `content-visibility`, `will-change`)
// and clipped by one that clips: mounted inside a transcript block, a card could be offset and cut off by whatever the
// block sat under, and each such ancestor was a bug for every dialog opened below it. So the card renders into a host
// appended to the ROOT the caller is in (the chat page's `.chat`, which carries its theme, else the document's body, or the shadow root the panel draws in), where nothing can
// sit between it and the viewport. The portal is Preact's own `render` into that host, not `preact/compat`'s
// `createPortal`, for the reason `panel-head.tsx` gives. Context does not cross it, so `Portal` hands on the one context a
// dialog's content reads: whether it is on an approval surface (visible-text.tsx).

import { render, type ComponentChildren } from "preact";
import { useContext, useRef, useLayoutEffect } from "preact/hooks";
import { ApprovalSurface } from "./visible-text";

/**
 * Draws its children into a host appended to the root the caller is in, outside the caller's own box, so a `position: fixed`
 * card is placed against the viewport (the comment above the imports). Every render of the caller draws them again.
 *
 * @gallery none Draws into a host outside its own tile.
 */
export function Portal({ children }: { children: ComponentChildren }) {
    const mark = useRef<HTMLSpanElement>(null);
    const host = useRef<HTMLDivElement | null>(null);
    const surface = useContext(ApprovalSurface);
    // Every render of the caller draws the children again into the host, so they follow the caller's state.
    useLayoutEffect(() => {
        const at = mark.current;
        if (!at) return;
        if (!host.current) {
            const root = at.getRootNode();
            // The chat page scopes its look (`--fs`, the calm sizes) to `.chat`, so the host goes inside that when there is one:
            // out of the prose and the transcript, but not out of the theme.
            const into = root instanceof ShadowRoot ? root : (at.closest(".chat") ?? at.ownerDocument.body ?? at.parentNode!);
            const div = at.ownerDocument.createElement("div");
            div.style.display = "contents";
            into.appendChild(div);
            host.current = div;
        }
        render(<ApprovalSurface.Provider value={surface}>{children}</ApprovalSurface.Provider>, host.current);
    });
    useLayoutEffect(() => () => {
        if (!host.current) return;
        render(null, host.current);
        host.current.remove();
        host.current = null;
    }, []);
    return <span ref={mark} hidden />;
}

/**
 * A modal card over the page.
 *
 * `onClose` is the ONE way out, called by Escape, by a click on the backdrop and by whatever the caller wires to it —
 * so a dialog can never be dismissed by a route this does not know about. The focus moves inside on open (to
 * `initialFocus` if given, else the card), because a modal whose focus is still on the page behind it reads to a
 * keyboard as a page that did not change.
 *
 * `labelledBy` is the id of the heading inside; `alert` makes it an `alertdialog` (a confirmation, not a form).
 *
 * @gallery none Draws its card into a host outside its own tile, and only a caller opens one: see it in place in CodeDiff's flow (`tests/gallery-flows/CodeDiff.mjs`, which opens the maximised view in this shell).
 */
export function Dialog(props: DialogProps) {
    return <Portal><DialogShell {...props} /></Portal>;
}

type DialogProps = {
    onClose: () => void;
    labelledBy: string;
    describedBy?: string;
    alert?: boolean;
    wide?: boolean;
    initialFocus?: { current: HTMLElement | null };
    children: ComponentChildren;
    onSubmit?: () => void;
};

/** The card itself: the backdrop, the focus move on open and the Escape listener. */
function DialogShell({ onClose, labelledBy, describedBy, alert, wide, initialFocus, children, onSubmit }: DialogProps) {
    const card = useRef<HTMLDivElement | HTMLFormElement>(null);
    // A LAYOUT effect, not a passive one: a passive effect runs a frame after the card is on the page, and an Escape pressed
    // in that frame was lost, while a control the person had already moved to had its focus taken back.
    useLayoutEffect(() => {
        (initialFocus?.current ?? card.current)?.focus();
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };   // taken: what is under the card stays open
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, []);
    const inner = {
        class: `chat-dialog${wide ? " wide" : ""}`,
        role: (alert ? "alertdialog" : "dialog") as "alertdialog" | "dialog",
        "aria-modal": true,
        "aria-labelledby": labelledBy,
        "aria-describedby": describedBy,
        tabIndex: -1,
    };
    return (
        <div class="chat-dialog-back" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
            {onSubmit
                ? <form {...inner} ref={card as { current: HTMLFormElement | null }} onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>{children}</form>
                : <div {...inner} ref={card as { current: HTMLDivElement | null }}>{children}</div>}
        </div>
    );
}
