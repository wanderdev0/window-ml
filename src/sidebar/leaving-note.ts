// leaving-note.ts — a note that leaves by itself: it stays for a set time of being seen, waits while the pointer or the focus is on it, and collapses as it goes.

import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

/** Removal waits this much past the collapse, which starts a frame after the timer; a collapsed note has no height. */
const COLLAPSE_SLACK_MS = 60;

/** How long a {@link useLeavingNote} note stays, how it goes, and what it does then. */
export interface LeavingNote {
    /** how long it is on screen before it leaves by itself */
    ms: number;
    /** the least time it has left once the pointer and the focus are both out of it */
    afterHoldMs: number;
    /** how long it takes to open and to collapse */
    collapseMs: number;
    /** false keeps it until it is closed (a gallery example) */
    expires?: boolean;
    /** called once, when it has gone */
    onGone?: () => void;
    /** move the focus somewhere, for a note closed while the focus was in it; `from` is what had it before */
    refocus?: (note: HTMLElement, from: HTMLElement | null) => void;
}

/**
 * Give a note its time. `ref` is the note itself, inside a box that clips: the box's height is what collapses. Time is
 * counted only while the note is drawn in a visible document with neither the pointer nor the focus on it.
 * @returns `leaving` while it collapses, and `close` for its x
 */
export function useLeavingNote(ref: RefObject<HTMLElement>, opts: LeavingNote): { leaving: boolean; close: () => void } {
    const [leaving, setLeaving] = useState(false);   // state: ui (the note is collapsing)
    const latest = useRef(opts);   // state: plumbing (the latest callbacks, for timers set at mount)
    latest.current = opts;
    const close = useRef(() => {});   // state: plumbing (the x's way into the mount effect below)

    useLayoutEffect(() => {
        const el = ref.current!, box = el.parentElement!;
        const { ms, afterHoldMs, collapseMs, expires = true } = latest.current;
        const reduced = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
        // The box's height is animated, the note's margin inside it: what is around follows it frame by frame. Not a
        // `grid-template-rows: 1fr → 0fr` transition, under which an auto-height box and its row shrink at different rates.
        const slide = (opening: boolean) => {
            const shut = { height: "0px", opacity: 0 }, full = { height: `${box.getBoundingClientRect().height}px`, opacity: 1 };
            box.animate?.(opening ? [shut, full] : [full, shut], { duration: collapseMs, easing: "cubic-bezier(.4, 0, .2, 1)", fill: opening ? "none" : "forwards" });
        };
        if (!reduced()) slide(true);
        let left = ms, since: number | null = null, timer: ReturnType<typeof setTimeout> | undefined;
        let over = false, focused = false, going = false, gone = false;
        let from: HTMLElement | null = null;
        // Whether any of the note is drawn: a panel behind another tab of the dock stays mounted, `hidden`.
        let drawn = typeof IntersectionObserver === "undefined";
        const remove = () => { if (!gone) { gone = true; latest.current.onGone?.(); } };
        const stop = () => {
            if (since === null) return;
            clearTimeout(timer);
            left = Math.max(0, left - (Date.now() - since));
            since = null;
        };
        const leave = () => {
            if (going) return;
            stop();
            going = true;
            // No animation or transition event is waited for: none comes in a hidden tab or with motion reduced.
            if (reduced()) { remove(); return; }
            setLeaving(true);
            slide(false);
            timer = setTimeout(remove, collapseMs + COLLAPSE_SLACK_MS);
        };
        const tick = () => {
            if (going) return;
            if (!expires || !drawn || over || focused || document.visibilityState === "hidden") stop();
            else if (since === null) { since = Date.now(); timer = setTimeout(leave, left); }
        };
        const hold = (pointer: boolean, focus: boolean) => {
            const was = over || focused;
            over = pointer; focused = focus;
            if (was && !over && !focused) left = Math.max(left, afterHoldMs);
            tick();
        };
        const enter = () => hold(true, focused);
        const out = () => hold(false, focused);
        const focusIn = (e: FocusEvent) => {
            const before = e.relatedTarget as HTMLElement | null;
            if (before && !el.contains(before)) from = before;
            hold(over, true);
        };
        const focusOut = (e: FocusEvent) => { if (!el.contains(e.relatedTarget as Node | null)) hold(over, false); };
        // A move holds it too. After the pointer has gone from the sidebar's frame to the page, the browser still has it
        // where it was, so coming back to the same spot sends no enter (pointer-gone.ts replays only the leave).
        el.addEventListener("pointerenter", enter);
        el.addEventListener("pointermove", enter);
        el.addEventListener("pointerleave", out);
        el.addEventListener("focusin", focusIn);
        el.addEventListener("focusout", focusOut);
        document.addEventListener("visibilitychange", tick);
        const watch = drawn ? null : new IntersectionObserver((seen) => { drawn = seen[seen.length - 1].isIntersecting; tick(); });
        watch?.observe(el);
        close.current = () => {
            // The focus would leave with the note.
            if (el.contains(document.activeElement)) latest.current.refocus?.(el, from);
            leave();
        };
        tick();
        return () => {
            document.removeEventListener("visibilitychange", tick);
            watch?.disconnect();
            el.removeEventListener("pointerenter", enter);
            el.removeEventListener("pointermove", enter);
            el.removeEventListener("pointerleave", out);
            el.removeEventListener("focusin", focusIn);
            el.removeEventListener("focusout", focusOut);
            clearTimeout(timer);
            // Unmounted while collapsing: it was on its way out, so it does not come back.
            if (going) remove();
        };
    }, []);

    return { leaving, close: () => close.current() };
}
