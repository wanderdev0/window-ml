// after-animations.ts — run something when an element's own animations have finished, not after a timer guessed at their length.
//
// A timer counts from the click; an animation counts from the first frame it is drawn in. On a loaded machine (a long frame, a busy
// CI runner) the two drift apart, and a timer as long as the animation, or shorter, ends it partway: an element unmounted half
// folded, the box under it jumping by what was left. Replaces the fixed beat the approval card left on (220 ms under a 400 ms fold)
// and the HUD card's frost class cleared at 900 ms of a 1.1 s animation.

/** How long, in ms, between two looks of the stall check: an animation whose time has not moved between two drawn frames that far apart has stopped. */
export const ANIMATION_STALL_MS = 1000;
/** How many cancels are followed by another look before the element is let go: a box whose animation is cancelled and restarted on every frame would otherwise be held for ever, its time never standing still for the stall check. */
export const CANCEL_LOOKS_MAX = 5;

/**
 * Call `then` once every finite animation running on `el` itself (not its subtree) has finished or stopped advancing.
 * With none (reduced motion, a surface that does not animate it, a DOM with no Web Animations) it calls through at once. A CANCEL is
 * not an end: a close cancelled partway would take its box away at whatever height it had. After one, the element's own animations
 * are read again on the next drawn frame (so a cancel and a restart in one style change read as the restart) and waited on if any
 * runs; with none running, `then` is called then, as with none at the start. After {@link CANCEL_LOOKS_MAX} cancels, or
 * when the document is hidden or the element detached at the cancel, `then` is called at once. The stall
 * check is for an animation that will never finish: it lets go when the document is or becomes hidden (a tab that draws nothing:
 * a frame already asked for would not come until the tab is shown again, so `visibilitychange` lets go at once), or when no
 * animation's time or state has changed between two looks at least {@link ANIMATION_STALL_MS} apart. Each look is taken in a
 * `requestAnimationFrame` callback, so two looks always lie on different drawn frames: a long main-thread task, however long,
 * cannot make a running animation read as stopped, since `currentTime` read inside a task is the time of the last drawn frame. It
 * never cuts one that is running. An infinite animation (a spinner, a pulse) is not waited for.
 *
 * @param el the element whose own animations are waited for; null calls straight through
 * @param then what to do once they are over; called at most once
 * @returns a cancel, after which `then` is never called
 */
export function afterOwnAnimations(el: Element | null | undefined, then: () => void, stallMs = ANIMATION_STALL_MS): () => void {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame: number | undefined;
    const raf = globalThis.requestAnimationFrame?.bind(globalThis);
    const doc = globalThis.document;
    const hidden = (): boolean => doc?.hidden === true;
    const onVisibility = (): void => { if (hidden()) done(); };
    const stop = (): void => {
        live = false; clearTimeout(timer); if (frame != null) globalThis.cancelAnimationFrame?.(frame);
        doc?.removeEventListener?.("visibilitychange", onVisibility);
    };
    const done = (): void => { if (live) { stop(); then(); } };
    const finite = (): Animation[] => (el?.getAnimations?.() ?? []).filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming?.().endTime ?? 0)));
    let anims = finite();
    if (!anims.length) { done(); return stop; }
    doc?.addEventListener?.("visibilitychange", onVisibility);
    const at = (): string => anims.map((a) => `${a.playState}:${a.currentTime}`).join();
    let seen: string | undefined;
    const look = (): void => {   // in a frame callback: the animations' times are this frame's
        frame = undefined;
        if (!live) return;
        const now = at();
        if (now === seen) return done();
        seen = now;
        timer = setTimeout(next, stallMs);
    };
    // A hidden document runs no frame callback, so it is asked before one is requested. With no frames at all (a DOM without
    // them) the look is taken here.
    const next = (): void => { timer = undefined; if (hidden()) done(); else if (raf) frame = raf(look); else look(); };
    // A wait follows the animations read last. A new one starts only from `reread`, after the one before it was rejected, so no two
    // are ever pending at once.
    let cancels = 0;
    const follow = (): void => { void Promise.all(anims.map((a) => a.finished)).then(done, cancelled); };
    // The drawn frame after a cancel: wait on what runs on the element now (a restarted close), or let it go.
    const reread = (): void => {
        frame = undefined;
        if (!live) return;
        const running = finite().filter((a) => a.playState === "running");
        if (!running.length) return done();
        anims = running; seen = undefined;
        follow(); next();
    };
    const cancelled = (): void => {
        if (!live) return;
        if (++cancels > CANCEL_LOOKS_MAX || hidden() || (el as Element).isConnected === false) return done();
        // The look chain stops here and `reread` starts a fresh one: two chains would share `seen`, and the second look of a frame
        // would read the restarted close as standing still.
        if (frame != null) globalThis.cancelAnimationFrame?.(frame);
        clearTimeout(timer); frame = timer = undefined;
        if (raf) frame = raf(reread); else reread();
    };
    follow();
    next();
    return stop;
}
