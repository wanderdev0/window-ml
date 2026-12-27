// answer-hold.ts — when an approval card's answers take a press: not for a moment after the card appears, is moved by anything but the person's own move, or was covered, and only a press that began on the same button.

// Every answer of every card drawn through ApprovalRow goes through one of these, so no button has a rule of its own. The
// length is the deck's (DECK_INPUT_HOLD_MS). The place is read AFTER each frame is drawn: what counts is where the person
// saw the button, and the transcript's follow puts a card back in the frame that moved it (pin-glide.ts, app.tsx).

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { DECK_INPUT_HOLD_MS } from "../../task-ask-deck";
import { coversAny, watchCovers } from "./answer-covers";

/** How far a button may stand from where it stood when the hold last started, in CSS px: layout rounds by less than this. */
export const HOLD_TOLERANCE_PX = 1;

/** How long after a wheel, a touch or a key a scroll is still taken for the person's; each scroll frame of theirs renews it. */
const GESTURE_MS = 150;

/** Where the answers stand: each button's own corner, the scroll offset of everything around the card, how tall that content is, and whether something of ours lies over a button. */
export interface AnswerPlace { at: ReadonlyMap<unknown, { x: number; y: number }>; scrolled: number; height: number; covered?: boolean }

/** One card's hold. `own` starts it open: the person moved to this card themselves. */
export interface AnswerHold {
    /** Read the place once more, after a frame was drawn. */
    sample(place: AnswerPlace, now: number): void;
    /** What covered the answers is gone, whether or not a frame was drawn while it was there. */
    uncovered(place: AnswerPlace, now: number): void;
    /** The person scrolls: a wheel, a finger, a key. */
    gesture(now: number): void;
    /** A pointer went down on a button: one that goes down while the answers are held begins nothing. */
    down(button: unknown, now: number): void;
    /** Whether a click on `button` answers. A keyboard press (`detail` 0) began on the button it is on. */
    accepts(button: unknown, detail: number, place: AnswerPlace, now: number): boolean;
    /** The ms left of the hold, 0 when the answers are open. */
    left(now: number): number;
}

/** Whether any button stands further than the tolerance from its anchor, or has none. */
function away(anchor: AnswerPlace["at"], at: AnswerPlace["at"]): boolean {
    for (const [b, p] of at) {
        const a = anchor.get(b);
        if (!a || Math.abs(p.x - a.x) > HOLD_TOLERANCE_PX || Math.abs(p.y - a.y) > HOLD_TOLERANCE_PX) return true;
    }
    return false;
}

/**
 * The hold of one card's answers. It starts when the card appears and starts again whenever a button stands more than
 * {@link HOLD_TOLERANCE_PX} from where it stood at the last start, however slowly it got there, counted from when it was
 * first seen where it now stands: the frame that confirms the move can come late. When the hold ends the
 * place is taken once more: a card's entrance may end a little off where the last start found it. The person's own scroll
 * carries the anchor along, unless the content changed height meanwhile: then the scroll may be the view following it.
 * While something of ours covers a button the answers take no press, and the hold starts when it is gone, whoever closed it.
 * @param now when the card appeared
 * @param own whether the person moved to this card themselves (the deck's arrows): no hold, and what its arrival still
 * moves without a pause is part of that move
 * @param onStart called at every start of the hold
 */
export function answerHold(now: number, own: boolean, onStart: () => void): AnswerHold {
    let since = own ? -Infinity : now, starts = 0;
    let anchor: Map<unknown, { x: number; y: number }> | undefined, last: AnswerPlace | undefined;
    let personUntil = -Infinity, grewAt = -Infinity;
    let off: { at: AnswerPlace["at"]; t: number } | undefined;   // the first sight of the answers off their place
    let rested = false;   // whether the place was taken once more since the hold ended
    let settling = own;   // the person's own move, until the card first stands still
    const born = now;
    let press: { button: unknown; starts: number } | undefined;
    const start = (t: number): void => { since = t; starts++; rested = false; settling = false; onStart(); };
    const take = (at: AnswerPlace["at"]): void => { anchor = new Map(at); off = undefined; };
    /** Once the hold is over, measure from where the card last stood in it. */
    const rest = (t: number): void => {
        if (rested || off || !last || t - since < DECK_INPUT_HOLD_MS) return;
        take(last.at);
        rested = true;
    };
    return {
        sample(place, t) {
            if (!anchor || !last) { take(place.at); last = place; return; }
            rest(t);
            if (last.covered && !place.covered) { last = place; take(place.at); start(t); return; }
            const ds = place.scrolled - last.scrolled;
            if (place.height !== last.height) grewAt = t;
            if (ds && t < personUntil && t - grewAt >= DECK_INPUT_HOLD_MS) {
                for (const [b, a] of anchor) anchor.set(b, { x: a.x, y: a.y - ds });
                personUntil = t + GESTURE_MS;
            }
            const moved = away(anchor, place.at);
            last = place;
            if (settling) {
                if (moved && t - born < DECK_INPUT_HOLD_MS) { take(place.at); return; }
                settling = false;
            }
            if (!moved) { off = undefined; return; }
            // Seen off its place twice running: once may be a change made after the frame was drawn, which the view has yet to follow.
            if (!off) { off = { at: place.at, t }; return; }
            const from = away(off.at, place.at) ? t : off.t;
            take(place.at);
            start(from);
        },
        uncovered(place, t) { last = place; take(place.at); start(t); },
        gesture(t) { personUntil = t + GESTURE_MS; },
        down(button, t) { press = last?.covered || t - since < DECK_INPUT_HOLD_MS ? undefined : { button, starts }; },
        accepts(button, detail, place, t) {
            const p = press;
            press = undefined;
            if (last?.covered || place.covered || t - since < DECK_INPUT_HOLD_MS) return false;
            rest(t);
            if (detail === 0) return true;
            if (!p || p.button !== button || p.starts !== starts) return false;
            // The person's own scroll since the last sample is no move of the card.
            const ds = last && t < personUntil && t - grewAt >= DECK_INPUT_HOLD_MS && place.height === last.height ? place.scrolled - last.scrolled : 0;
            return !anchor || !away(ds ? new Map([...anchor].map(([b, a]) => [b, { x: a.x, y: a.y - ds }])) : anchor, place.at);
        },
        left: (t) => Math.max(0, since + DECK_INPUT_HOLD_MS - t),
    };
}

/** Where a row's answers stand now, with the scroll and the height of everything they stand in. */
function placeOf(row: HTMLElement): AnswerPlace {
    const at = new Map<unknown, { x: number; y: number }>();
    for (const b of row.querySelectorAll(".appr-btn")) { const r = b.getBoundingClientRect(); at.set(b, { x: r.left, y: r.top }); }
    let scrolled = 0, height = 0;
    for (let n: Node | null = row.parentNode; n; n = n instanceof ShadowRoot ? n.host : n.parentNode) {
        if (n instanceof HTMLElement) { scrolled += n.scrollTop; height += n.scrollHeight; }
    }
    return { at, scrolled, height, covered: coversAny(row) };
}

/** The keys that scroll a view. */
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);

/** The answers dim when a hold starts and come back over its length. With reduced motion nothing is animated: `.appr-btn.hold` stays dim, then stands normal. */
function dim(row: HTMLElement): Animation[] {
    if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return [];
    return [...row.querySelectorAll<HTMLElement>(".appr-btn")].flatMap((b) => typeof b.animate === "function"
        ? [b.animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: DECK_INPUT_HOLD_MS, fill: "forwards" })] : []);
}

/**
 * The hold of a drawn row of answers: whether they are held now, and the gate each button's press goes through.
 * @param own the person moved to this card themselves
 * @returns `row`, the ref for the element that holds the buttons; `held`; `down` and `ok` for every answer button
 */
export function useAnswerHold(own: boolean): { row: { current: HTMLDivElement | null }; held: boolean; down: (e: Event) => void; ok: (e: MouseEvent) => boolean } {
    const row = useRef<HTMLDivElement | null>(null);
    const [held, setHeld] = useState(!own);
    const restart = useRef<() => void>(() => {});   // state: plumbing — what a start of the hold draws
    const hold = useRef<AnswerHold | null>(null);   // state: ui — this card's hold; a card drawn again starts held
    const seen = useRef<() => void>(() => {});   // state: plumbing — reads what went since the browser last said
    hold.current ??= answerHold(Date.now(), own, () => restart.current());
    useLayoutEffect(() => {
        const h = hold.current!, el = row.current!;
        let timer: ReturnType<typeof setTimeout> | undefined, shown: Animation[] = [], frame = 0, gone = false;
        const open = (): void => {
            const left = h.left(Date.now());
            if (left > 0) { timer = setTimeout(open, left); return; }
            setHeld(false);
            for (const a of shown) a.cancel();
            shown = [];
        };
        const start = (): void => {
            clearTimeout(timer);
            for (const a of shown) a.cancel();
            shown = dim(el);
            setHeld(true);
            open();
        };
        restart.current = start;
        if (h.left(Date.now()) > 0) start();
        const covers = watchCovers(el, () => h.uncovered(placeOf(el), Date.now()));
        seen.current = covers.now;
        // After the frame is drawn, not in it: a frame callback runs before the view follows what grew.
        const next = (): void => {
            setTimeout(() => {
                if (gone) return;
                h.sample(placeOf(el), Date.now());
                covers.look();
                frame = requestAnimationFrame(next);
            }, 0);
        };
        frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(next) : 0;
        const by = (e: Event): void => { if (e.isTrusted && (!("key" in e) || SCROLL_KEYS.has((e as KeyboardEvent).key))) h.gesture(Date.now()); };
        const kinds = ["wheel", "touchmove", "keydown"] as const;
        for (const k of kinds) window.addEventListener(k, by, { capture: true, passive: true });
        return () => {
            gone = true;
            covers.stop();
            clearTimeout(timer);
            if (frame) cancelAnimationFrame(frame);
            for (const a of shown) a.cancel();
            for (const k of kinds) window.removeEventListener(k, by, { capture: true });
        };
    }, []);
    return {
        row, held,
        down: (e) => { seen.current(); hold.current!.down(e.currentTarget, Date.now()); },
        ok: (e) => { seen.current(); return !!row.current && hold.current!.accepts(e.currentTarget, e.detail, placeOf(row.current), Date.now()); },
    };
}

/** Whether an approval card waits for an answer in `view`: the view then follows its bottom in the same frame, so the card keeps its place. */
export const answerWaits = (view: ParentNode): boolean => !!view.querySelector(".astep-approve:not(.task-ask-ghost):not(.closing) .appr-row");
