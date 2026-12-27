// tools-wrapped.ts — marks a step's code toolbar once it has wrapped to a row of its own, so that row is never blank.

import { useLayoutEffect } from "preact/hooks";

/** Keeps `wrapped` on a step's head toolbar (`.astep-tools`) while it sits under the head rather than on its line, which
 *  CSS cannot ask. The stylesheet may change only how the marked toolbar is PAINTED: a change of size would move what is
 *  measured here. Without a ResizeObserver nothing is marked.
 *  @param step the `.astep` element
 *  @param on whether the step draws a toolbar now */
export function useToolsWrapped(step: { current: HTMLElement | null }, on: boolean): void {
    useLayoutEffect(() => {
        const root = step.current;
        if (!on || !root || typeof ResizeObserver === "undefined") return;
        const head = root.querySelector<HTMLElement>(":scope > .astep-head");
        const tools = root.querySelector<HTMLElement>(":scope > .astep-tools");
        if (!head || !tools) return;
        const mark = (): void => { tools.classList.toggle("wrapped", tools.offsetTop >= head.offsetTop + head.offsetHeight - 1); };
        const ro = new ResizeObserver(mark);
        for (const el of [root, head, tools]) ro.observe(el);
        mark();
        return () => ro.disconnect();
    }, [on]);
}
