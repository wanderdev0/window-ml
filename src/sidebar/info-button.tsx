// info-button.tsx — THE `ⓘ` BESIDE A CHOICE: what picking it means, in the cursor tip on hover and, for a keyboard or
// a finger, on a press. The resume dialog ("What carries over") and the start page's "No tab" are the same control.

import { useRef } from "preact/hooks";
import { IconInfo } from "./icons";
import { cursorTip, cursorTipPlain } from "./ui-kit";

/**
 * The info control: `text` shows in the cursor tip while the pointer is over it. With no `onPress` a press puts that
 * tip up under the button (a tap, Enter, Space) and a second takes it down, as do Escape, leaving the button and a
 * press elsewhere. With `onPress` the caller says what a press does (`expanded`, `controls` say what it opens).
 * @group primitives, tooltips
 * @gallery {"label": "What carries over", "text": "The same run, not a new one: it keeps its hash and its history."}
 */
export function InfoButton({ label, text, expanded, controls, onPress }: {
    label: string; text: string; expanded?: boolean; controls?: string; onPress?: () => void;
}) {
    // Whether the tip now up is one a PRESS raised: a mouse's hover raises it too, and that press must keep it.
    const pressed = useRef(false);
    const wasUp = useRef(false);
    const up = (): boolean => pressed.current && cursorTip.value?.text === text;
    // The tip is raised and taken down through its own handlers, so this control writes nothing to the layer itself.
    const tip = cursorTipPlain(text);
    const down = (): void => { if (cursorTip.value?.text === text) tip.onPointerLeave(); pressed.current = false; };
    const show = (el: HTMLElement): void => {
        const r = el.getBoundingClientRect();
        tip.onPointerMove({ currentTarget: el, clientX: r.left + r.width / 2, clientY: r.bottom } as unknown as PointerEvent);
        pressed.current = true;
        // A finger gives a button no focus everywhere, so a press elsewhere is watched for as well as a blur.
        const away = (e: Event): void => {
            if (el.contains(e.target as Node)) return;
            el.ownerDocument.removeEventListener("pointerdown", away, true);
            down();
        };
        el.ownerDocument.addEventListener("pointerdown", away, true);
    };
    return (
        <button type="button" class="appr-info" aria-label={label} aria-description={text} aria-expanded={onPress ? expanded : undefined} aria-controls={controls}
            {...tip}
            onPointerDown={() => { wasUp.current = up(); }}
            onBlur={() => { if (!onPress) down(); }}
            // Escape on the button takes down the tip its press raised, at once: the layer's own listener is only there
            // after it has drawn.
            onKeyDown={(e: KeyboardEvent) => { if (e.key === "Escape" && up()) { e.preventDefault(); e.stopPropagation(); down(); } }}
            onClick={(e: MouseEvent) => {
                if (onPress) { onPress(); return; }
                // A click with no pointer behind it (Enter, Space) had no pointerdown to read.
                if (e.detail === 0 ? up() : wasUp.current) down(); else show(e.currentTarget as HTMLElement);
                wasUp.current = false;
            }}><IconInfo /></button>
    );
}
