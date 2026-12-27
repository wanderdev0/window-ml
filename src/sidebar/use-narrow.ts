// use-narrow.ts — whether an element is narrower than a given width, measured on the element itself and re-read on resize.

import { useState, useLayoutEffect } from "preact/hooks";

/** Is this element narrower than `min` px? Measured on the element itself (a panel can be dragged to any width, and so
 *  can a docked bench), re-read on every resize. Unmeasurable (no layout, no ResizeObserver) reads as wide enough. */
export function useNarrow(el: { current: HTMLElement | null }, min: number): boolean {
    const [narrow, setNarrow] = useState(false);
    useLayoutEffect(() => {
        const node = el.current;
        if (!node) return;
        const read = (w: number): void => setNarrow(w > 0 && w < min);
        read(node.getBoundingClientRect().width);
        if (typeof ResizeObserver === "undefined") return;
        const ro = new ResizeObserver((es) => read(es[0]?.contentRect.width ?? node.getBoundingClientRect().width));
        ro.observe(node);
        return () => ro.disconnect();
    }, [min]);
    return narrow;
}
