// press-hold.ts — holding a scroller still while a pointer is down in it, so what was pressed is still under the pointer when its click is dispatched.
//
// A transcript that follows its bottom moves by a line whenever a line arrives. A press whose release lands on another
// element is no click: the browser sends it to their common ancestor. So the follow asks `at()` and does not scroll
// while it answers a number. Every way a press can end is listened for on the window, as drag.ts does, since a release
// that never arrives would leave the follow off. followDrag itself is not used: it prevents the default of the press,
// which would take the click and text selection with it.

/** How long a hold outlasts the release of a finger or a pen whose click has not come, in ms. A tap's click is usually
 *  there within a few; nothing says that none will come. */
export const TAP_CLICK_MS = 500;

/** What {@link holdWhilePressed} returns. */
export interface PressHold {
    /** where the scroller stood when the press began, or null when nothing is held */
    at(): number | null;
    /** stop listening, and forget a press without releasing it */
    off(): void;
}

/**
 * Watch `el` for presses. A press stops a smooth scroll that is running; the hold lasts until the release's click has
 * been dispatched, and then `release` is called once.
 * @param el the scroller
 * @param release called when a hold is over, for scrolling what arrived during it
 * @param follows whether the follow goes on under a press on `target`: there the follow is what keeps it in place
 */
export function holdWhilePressed(el: HTMLElement, release: () => void, follows: (target: EventTarget | null) => boolean = () => false): PressHold {
    let top: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const endings = ["pointerup", "pointercancel", "lostpointercapture", "contextmenu", "pointermove"] as const;
    const unlisten = (): void => {
        for (const type of endings) window.removeEventListener(type, end, true);
        window.removeEventListener("blur", end);
        window.removeEventListener("click", clicked, true);
    };
    const over = (): void => { unlisten(); top = null; release(); };
    // The click is being dispatched now: the hold ends once it has been.
    const clicked = (): void => { clearTimeout(timer); timer = setTimeout(over); };
    const end = (e: Event): void => {
        // A move with no button down: the release happened where we never heard of it.
        if (e.type === "pointermove" && (e as PointerEvent).buttons !== 0) return;
        unlisten();
        // A mouse's click follows its pointerup in the same task. A tap's is sent by the browser on its own, later, and
        // goes to whatever stands at the point by then.
        const type = (e as PointerEvent).pointerType;
        if (e.type === "pointerup" && (type === "touch" || type === "pen")) {
            window.addEventListener("click", clicked, true);
            timer = setTimeout(over, TAP_CLICK_MS);
        } else timer = setTimeout(over);
    };
    const stand = (at: number): void => el.scrollTo?.({ top: at, behavior: "instant" });
    const press = (e: Event): void => {
        if (follows(e.target)) return;
        clearTimeout(timer);
        unlisten();
        const found = top = el.scrollTop;
        // An instant scroll to where it already is ends a smooth one in flight. The compositor can still be a frame
        // further on than the page was told, so the next frame puts the scroller back where the press found it.
        stand(found);
        window.requestAnimationFrame?.(() => { if (top === found && el.scrollTop > found) stand(found); });
        for (const type of endings) window.addEventListener(type, end, true);
        window.addEventListener("blur", end);
    };
    el.addEventListener("pointerdown", press, true);
    return {
        at: () => top,
        off: () => { clearTimeout(timer); top = null; unlisten(); el.removeEventListener("pointerdown", press, true); },
    };
}
