// use-close.ts — keeping a body mounted for exactly as long as the surface animates it shut.
//
// A disclosure that unmounts its body the moment it closes has nothing left to animate, so it SNAPS while the
// same thing opening eases — which reads as two different controls rather than one. The way out is to hold the
// body until its closing animation has ended, and whether there is one is the SURFACE's business, not the component's:
// the panel and the overlay close in the same tick they always have, the reading view eases. So the surface
// declares it in CSS as a custom property on the element itself and the component asks the node, rather than
// carrying a number that drifts from the stylesheet the first time someone retunes the curve.

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";

/**
 * How long this surface says one of its own animations lasts, from a CSS custom property on the element
 * (`--astep-close-ms`, `--asst-close-ms`). A surface that declares nothing reads 0, which means "now".
 *
 * @param el the element carrying the property (the thing being animated)
 * @param prop the custom property's name, including the leading `--`
 * @returns the declared duration in milliseconds, or 0 when there is none to honour
 */
export function cssDurationMs(el: Element | null | undefined, prop: string): number {
    if (!el || typeof getComputedStyle !== "function") return 0;
    const ms = parseFloat(getComputedStyle(el).getPropertyValue(prop));
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** How long, in ms, past the declared duration a closing animation is waited for before the body is removed anyway. */
export const CLOSE_LATE_MS = 2000;

/** The CSS animations that are closing something at or under `el`: the finite `@keyframes` ones, not yet over, on an element that
 *  carries `.closing` or `.leaving`. Not a transition, not a Web Animation (the height ease, which is cancelled as a close
 *  begins), and not what else moves under a closing root (a spinner, a header's wash). */
function closingAnimations(el: Element): Animation[] {
    return el.getAnimations({ subtree: true }).filter((a) => {
        const on = (a.effect as KeyframeEffect | null)?.target;
        return "animationName" in a && a.playState !== "finished" && a.playState !== "idle"
            && !!(on?.classList.contains("closing") || on?.classList.contains("leaving"))
            && Number.isFinite(Number(a.effect?.getComputedTiming().endTime ?? 0));
    });
}

/** One close in progress: what to call when it completes, and the timer that completes it if nothing else does. */
type Closing = { thens: (() => void)[]; ms: number; timer: ReturnType<typeof setTimeout>; watched?: boolean };

/**
 * The closing half of a disclosure: a `closing` flag to put on the body (the stylesheet hangs the shrink off
 * it) and a `close` that flips the caller's own state once that animation has ended. With no declared
 * duration it calls straight through, so a surface that does not animate pays neither a timer nor a frame.
 *
 * The animation is waited for, not timed: it starts a few frames after the click on a busy page, and a body removed on the
 * clock went with height left. The declared duration alone decides only where there is nothing to wait for (no closing
 * animation, no Web Animations); one that never ends is given up on {@link CLOSE_LATE_MS} after it.
 * A second `close` during a close joins it; `cancel`, and unmounting, drop it without calling anything.
 *
 * @param ref the node the duration is declared on; what animates is it or a descendant, marked `.closing` or `.leaving`
 * @param prop the custom property naming the duration
 */
export function useCloseAnimation(ref: RefObject<HTMLElement>, prop = "--astep-close-ms"): {
    closing: boolean;
    close: (then: () => void) => void;
    cancel: () => void;
} {
    const [closing, setClosing] = useState(false);
    // state: ui — the close in progress, if any
    const run = useRef<Closing | null>(null);
    const drop = (): Closing | null => {
        const r = run.current;
        run.current = null;
        if (r) clearTimeout(r.timer);
        return r;
    };
    const finish = (): void => {
        const r = drop();
        if (!r) return;
        setClosing(false);
        r.thens.forEach((then) => then());
    };
    // After the render that put the class on: only now does the animation exist. The timer `close` set stands when there is none.
    useLayoutEffect(() => {
        const r = run.current, el = ref.current;
        if (!closing || !r || r.watched || !el?.getAnimations) return;
        r.watched = true;
        if (!closingAnimations(el).length) return;
        clearTimeout(r.timer);
        r.timer = setTimeout(finish, r.ms + CLOSE_LATE_MS);
        // A cancel is not an end: what is closing is read again, so one cancelled and started again is waited for.
        const wait = (): void => {
            if (run.current !== r) return;
            const left = closingAnimations(el);
            if (left.length) void Promise.allSettled(left.map((a) => a.finished)).then(wait);
            else finish();
        };
        wait();
    });
    useLayoutEffect(() => () => { drop(); }, []);
    return {
        closing,
        close(then) {
            if (run.current) { run.current.thens.push(then); return; }
            const ms = cssDurationMs(ref.current, prop);
            if (!ms) { then(); return; }
            run.current = { thens: [then], ms, timer: setTimeout(finish, ms) };
            setClosing(true);
        },
        cancel() { drop(); setClosing(false); },
    };
}
