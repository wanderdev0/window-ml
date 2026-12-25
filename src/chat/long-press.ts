// long-press.ts — a finger resting on a row: timed, given up once it moves, and the click that may follow it told apart from a tap.
//
// The caller's handlers feed it the pointer events and ask `swallow` in their click handler. Preventing the touch
// `contextmenu`, which a long press also raises, is the caller's too: `touch` says whether to.
import { useLayoutEffect, useRef } from "preact/hooks";
import { LONG_PRESS_MS } from "./pin-reorder";

/** How far a resting finger may wander and still be a long press; past it the touch is a scroll. */
const PRESS_SLOP_PX = 8;

/**
 * Long press over rows named by a key.
 * @param onPress called with the key once a finger or a pen has rested on it for `LONG_PRESS_MS`
 * @returns `down` (with the key under the pointer, or null where a press does nothing), `move` and `end` for the other
 * pointer events, `swallow` (true once, for the click that follows a long press), `forget` (a key press ends that wait)
 * and `touch` (whether the last pointer down was a finger or a pen)
 */
export function useLongPress(onPress: (key: string) => void) {
    const touch = useRef(false);   // state: plumbing (whether the last pointer down was a finger or a pen)
    const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);   // state: plumbing (a finger resting on a row)
    const pressed = useRef(false);   // state: plumbing (a long press fired: the click that may follow it is not a tap)
    const act = useRef(onPress);   // state: plumbing (the latest handler, for a timer set in an earlier render)
    act.current = onPress;
    const end = () => { if (press.current) clearTimeout(press.current.timer); press.current = null; };
    useLayoutEffect(() => end, []);
    return {
        touch,
        down(e: { pointerType: string; clientX: number; clientY: number }, key: string | null) {
            touch.current = e.pointerType === "touch" || e.pointerType === "pen";
            pressed.current = false;
            end();
            if (!touch.current || key == null) return;
            press.current = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { press.current = null; pressed.current = true; act.current(key); }, LONG_PRESS_MS) };
        },
        move(e: { clientX: number; clientY: number }) {
            const p = press.current;
            if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP_PX) end();
        },
        end,
        swallow(): boolean {
            const was = pressed.current;
            pressed.current = false;
            return was;
        },
        forget() { pressed.current = false; },
    };
}
