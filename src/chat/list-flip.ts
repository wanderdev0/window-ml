// list-flip.ts — rows that CHANGE SECTION glide to their new place instead of jumping there. When a session leaves a
// group, a group is dissolved, or a session moves between its group, Pinned and "Needs you", every row below the change
// slides from where it was to where it is, on the list's shared easing (`SETTLE_MS`, `EASE` of pin-reorder.ts), and a
// dissolved group's header fades away where it stood.
//
// A FLIP: the rows' places are measured after each render, and when the next render has moved a session to another
// section (its `home` differs) each row that is still there is animated from its old place to its new one with the
// Web Animations API. A pure re-sort by recency changes no home and animates nothing. A drag that has just been
// dropped has already moved the rows by hand, so it calls {@link suppressFlip} and the next render is not animated.

import { useLayoutEffect, useRef, type MutableRef } from "preact/hooks";
import { SETTLE_MS } from "./pin-reorder";

const EASE = "cubic-bezier(.2, .8, .2, 1)";
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// state: ui (the next render is one a drag or a keyboard move has already animated)
let suppressed = false;

/** The next render of the list is not animated here: the rows were moved by hand and are already where they land. */
export function suppressFlip(): void { suppressed = true; }

/** Let every glide in `box` arrive now: a drag measures the list at rest, and a row still gliding would be measured mid-way. */
export function finishGlides(box: HTMLElement): void {
    for (const a of box.getAnimations({ subtree: true })) if (!("animationName" in a) && !("transitionProperty" in a)) a.finish();
}

/** A header that may be dissolved: its element as last drawn, and where it stood. */
interface Head { el: HTMLElement; top: number; left: number; width: number; height: number }
interface Seen { rows: Map<string, number>; homes: Map<string, string>; heads: Map<string, Head> }

/**
 * Glide the rows of `scroll` after a render in which some session changed `homes` (session key to the section that
 * draws it). Call it on every render of the list, with the homes that render drew.
 */
export function useListFlip(scroll: MutableRef<HTMLElement | null>, homes: ReadonlyMap<string, string>): void {
    const seen = useRef<Seen | null>(null);
    useLayoutEffect(() => {
        const box = scroll.current;
        if (!box) return;
        const base = box.getBoundingClientRect().top - box.scrollTop;
        const rows = new Map<string, number>();
        const els = new Map<string, HTMLElement>();
        for (const r of box.querySelectorAll<HTMLElement>(".chat-row-wrap")) {
            const key = r.querySelector<HTMLElement>(".chat-row[data-session]")?.dataset.session;
            // A row inside a folded group is clipped and inert: nothing to see, nothing to animate. The first copy wins
            // (a session waiting on you is drawn twice).
            if (!key || rows.has(key) || r.closest("[inert]")) continue;
            rows.set(key, r.getBoundingClientRect().top - base);
            els.set(key, r);
        }
        const heads = new Map<string, Head>();
        for (const g of box.querySelectorAll<HTMLElement>(".tp-grp[data-group]")) {
            const h = g.querySelector<HTMLElement>(".tp-group-wrap");
            if (!h) continue;
            const b = h.getBoundingClientRect(), c = box.getBoundingClientRect();
            heads.set(g.dataset.group!, { el: h, top: b.top - base, left: b.left - c.left, width: b.width, height: b.height });
        }
        const before = seen.current;
        seen.current = { rows, homes: new Map(homes), heads };
        const skip = suppressed;
        suppressed = false;
        if (!before || skip || reduced()) return;
        const moved = [...homes].some(([k, h]) => before.homes.has(k) && before.homes.get(k) !== h);
        if (!moved) return;
        for (const [key, el] of els) {
            const was = before.rows.get(key);
            const d = was == null ? 0 : was - rows.get(key)!;
            if (Math.abs(d) > 1) el.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], { duration: SETTLE_MS, easing: EASE });
        }
        // A dissolved group's header fades where it stood, on a copy: the real one is gone with its group.
        for (const [id, h] of before.heads) {
            if (heads.has(id)) continue;
            const ghost = h.el.cloneNode(true) as HTMLElement;
            ghost.setAttribute("aria-hidden", "true");
            ghost.setAttribute("inert", "");
            Object.assign(ghost.style, { position: "absolute", top: `${h.top}px`, left: `${h.left}px`, width: `${h.width}px`, height: `${h.height}px`, pointerEvents: "none", margin: "0" });
            box.appendChild(ghost);
            const done = () => ghost.remove();
            ghost.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-4px)" }], { duration: SETTLE_MS, easing: EASE }).onfinish = done;
            setTimeout(done, SETTLE_MS + 100);
        }
    });
}
