// pin-glide.ts — how the transcript FOLLOWS ITS BOTTOM while content arrives: a short glide instead of a jump.
//
// The pane keeps the newest text in view by scrolling to the end whenever its content grows (chat-app.tsx). Done in
// one frame, every new line of a streaming reply moves the whole transcript up by a line height at once, which reads
// as the page twitching under words that are otherwise fading in gently (streaming-md.tsx). So a SMALL growth is
// followed with a short ease-out instead, retargeted from wherever it is when the content grows again mid-glide.
//
// A LARGE one still jumps: a session drawn for the first time, a reply that landed whole, anything over half the
// view. Gliding there would scroll the reader through text they did not ask to see, slowly. And reduced motion jumps.
// So does any growth while `still` says so (an approval card waits: it keeps its place, and its buttons do not move under a pointer).

/** How long one glide takes. Short enough that a line arriving every few hundred ms is never chased for long. */
export const GLIDE_MS = 140;

/** Ease-out cubic: fast at first, settling at the end, so the new line is in view almost at once. */
export const easeOut = (x: number): number => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3;

/** Whether a growth of `delta` px in a view `clientHeight` tall is followed by gliding (rather than jumping). */
export const glides = (delta: number, clientHeight: number): boolean => delta > 0 && delta <= clientHeight / 2;

/** A follower for one scroller: `follow()` brings it to its bottom, gliding when the distance is small; `stop()`
 *  abandons a glide in flight (the reader took over, or a pointer went down) and says whether there was one. */
export function pinGlide(el: HTMLElement, opts: { reduced?: () => boolean; still?: () => boolean; raf?: (f: FrameRequestCallback) => number; caf?: (id: number) => void; now?: () => number } = {}) {
    const raf = opts.raf ?? ((f: FrameRequestCallback) => requestAnimationFrame(f));
    const caf = opts.caf ?? ((id: number) => cancelAnimationFrame(id));
    const now = opts.now ?? (() => performance.now());
    const reduced = opts.reduced ?? (() => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
    // state: plumbing (the glide in flight for this scroller; dies with the pane)
    let frame = 0, from = 0, start = 0, wrote = 0;
    const end = (): number => el.scrollHeight - el.clientHeight;
    const step = (): void => {
        // SOMETHING ELSE SCROLLED since the last frame (a citation jumping up the transcript, a reveal): the glide
        // gives way rather than dragging the view back down, which it would otherwise do on every remaining frame.
        if (Math.abs(el.scrollTop - wrote) > 1) { frame = 0; return; }
        const x = (now() - start) / GLIDE_MS;
        el.scrollTop = from + (end() - from) * easeOut(x);
        wrote = el.scrollTop;
        frame = x < 1 ? raf(step) : 0;
    };
    return {
        follow(): void {
            const delta = end() - el.scrollTop;
            if (delta <= 0) return;
            if (reduced() || opts.still?.() || !glides(delta, el.clientHeight)) { if (frame) caf(frame); frame = 0; el.scrollTop = el.scrollHeight; return; }
            // Retarget from where it is now, on a fresh clock: the target is always read live, so content that grows
            // again mid-glide is followed without a second loop.
            from = wrote = el.scrollTop;
            start = now();
            if (!frame) frame = raf(step);
        },
        stop(): boolean { const was = frame !== 0; if (was) caf(frame); frame = 0; return was; },
    };
}

/**
 * Whether a gesture on `target` keeps the transcript following its bottom through the content change it causes: a tap on the
 * RUNNING step (opening its output) or on an approval card's button (answering it). Asked AT the gesture, never later:
 * answering takes the card out of the page, and a node that has left it no longer says what it was inside, so a check made
 * when the result arrived read the click as someone leaving the bottom and the follow stopped there.
 */
export const keepsFollow = (target: Element | null | undefined): boolean => !!target?.closest(".astep.pending, .astep-approve");

/**
 * Whether a press OPENED something, asked of the pressed control itself: call it AT the press (before the activation),
 * and call what it returns once the click has been drawn. A control says its state with `aria-expanded`, as a
 * `<summary>` of a `<details>`, or, for one whose press only ever adds content, with `data-discloses`. Null for a press on
 * anything else: a link, plain text, a control of a popup (`aria-haspopup`), which covers the transcript and grows
 * nothing. Never judged by height: a link can sit in the reply that is streaming.
 */
export function watchOpen(target: Element | null | undefined): (() => boolean) | null {
    const control = target?.closest("[aria-expanded], [data-discloses], summary");
    if (!control || control.hasAttribute("aria-haspopup")) return null;
    if (control.hasAttribute("data-discloses")) {
        // It has no state to read, so its click is what opened something: a press released off it opens nothing.
        let clicked = false;
        control.addEventListener("click", () => { clicked = true; }, { once: true });
        return () => clicked;
    }
    const details = control.tagName === "SUMMARY" ? control.parentElement as HTMLDetailsElement : null;
    const isOpen = (): boolean => details ? details.open : control.getAttribute("aria-expanded") === "true";
    // A closed control that has left the page was replaced by what it opened (a folded output).
    return isOpen() ? () => false : () => !control.isConnected || isOpen();
}
