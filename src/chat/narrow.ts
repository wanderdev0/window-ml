// narrow.ts — which of the chat page's three layouts a window gets (wide, compact, phone), as hooks every part of the page reads the same way.
//
// Lifted out of chat-app.tsx so a view drawn INSIDE the page (the extension's Settings, chat-ext.tsx) can pick its
// layout from the same breakpoint the page uses for its own panes, rather than a second number that drifts.

import { useState, useEffect } from "preact/hooks";

/** Below this width the page shows one pane at a time. */
export const NARROW_PX = 760;

/** WIDE: two panes. COMPACT: one pane at a time, drawn for a mouse or trackpad (a desktop browser's split view). PHONE: one pane at a time, drawn for a touch screen. */
export type Layout = "wide" | "compact" | "phone";

/**
 * Which layout a window gets, from what the browser reports. `touch` is the PRIMARY input, so a touch laptop (its primary
 * pointer is the trackpad) is not a phone, and a tablet in split view is.
 * @param f.narrow the window is `NARROW_PX` wide or less
 * @param f.coarse the primary pointer is coarse (`pointer: coarse`)
 * @param f.hoverNone the primary input cannot hover (`hover: none`)
 * @param f.native the page is the phone app's own shell, whatever its width
 */
export function layoutOf(f: { narrow: boolean; coarse: boolean; hoverNone: boolean; native?: boolean }): Layout {
    if (f.native) return "phone";
    if (!f.narrow) return "wide";
    return f.coarse && f.hoverNone ? "phone" : "compact";
}

/** Does this media query match now, following changes without a reload? One hook per query, so a window resized or a pointer switched is read as it happens. */
function useMedia(query: string): boolean {
    const [matches, setMatches] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
    useEffect(() => {
        if (typeof matchMedia !== "function") return;
        const mq = matchMedia(query);
        const on = () => setMatches(mq.matches);
        on();
        mq.addEventListener("change", on);
        return () => mq.removeEventListener("change", on);
    }, [query]);
    return matches;
}

/** Is the viewport narrow, so the page shows one pane at a time (compact or phone)? Follows resizes and rotation. */
export function useNarrow(): boolean {
    return useMedia(`(max-width: ${NARROW_PX}px)`);
}

/** The layout this window gets (`layoutOf`), following a resize or a change of the primary pointer. `native`: the phone app's shell. */
export function useLayout(native?: boolean): Layout {
    const narrow = useNarrow();
    const coarse = useMedia("(pointer: coarse)");
    const hoverNone = useMedia("(hover: none)");
    return layoutOf({ narrow, coarse, hoverNone, native });
}

/** Does this screen have NO hover (a phone, a tablet), so a tip that needs the pointer to rest on something would never
 *  show? Read once and followed, the way `useNarrow` is. A reason a control cannot be used stays on screen as text there. */
export function useNoHover(): boolean {
    const query = "(hover: none)";
    const [none, setNone] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
    useEffect(() => {
        if (typeof matchMedia !== "function") return;
        const mq = matchMedia(query);
        const on = () => setNone(mq.matches);
        mq.addEventListener("change", on);
        return () => mq.removeEventListener("change", on);
    }, []);
    return none;
}
