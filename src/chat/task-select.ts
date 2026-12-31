// task-select.ts — which rows of the tasks page are selected and the gestures that select them: a Ctrl or Cmd click, a long press, Ctrl or Cmd+Enter,
// and, while something is selected, a finger's tap.
//
// A selectable row carries its key in `data-sel`; the handlers are the page's, not each row's. All are capture handlers
// where a press must not reach the row's own buttons. The open detail is left alone: people select text in it.
// docs/spec/CHAT_PAGE.md, "Selecting rows".
import type { JSX } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { hasGoToModifier } from "../sidebar/transcript/file-goto";
import { cursorTip } from "../sidebar/ui-kit";
import { NO_SELECTION, pruneSelection, toggleKey, type Selection } from "./files-selection";
import { useLongPress } from "./long-press";

/** The key of the selectable row an event came from, or null: not on one, or inside its open detail. */
function rowKeyAt(t: EventTarget | null): string | null {
    const el = t as Element | null;
    if (el?.closest?.(".task-detail")) return null;
    return el?.closest?.<HTMLElement>("[data-sel]")?.dataset.sel ?? null;
}

/** Whether an event came from a row's own button or link, whose tap keeps its meaning. The summary is not one here: it
 *  opens its step, but while rows are selected a finger's tap on it selects, as it does anywhere else on the row. */
const onControl = (t: EventTarget | null) => !!(t as Element | null)?.closest?.("button:not(.task-go), a");

/**
 * The tasks page's row selection. A key that is no longer selectable leaves it for good, and `selected` never holds one,
 * so no frame draws a wrong count.
 * @param selectable the keys of the rows drawn that can be stopped
 * @returns the selected keys, `clear` (true when there was something to clear) and the handlers for the element holding the rows
 */
export function useTaskSelection(selectable: readonly string[]): {
    selected: ReadonlySet<string>;
    clear: () => boolean;
    rowProps: Pick<JSX.HTMLAttributes<HTMLDivElement>, "onClickCapture" | "onKeyDownCapture" | "onContextMenu" | "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel">;
} {
    const [held, setHeld] = useState<Selection>(NO_SELECTION);   // state: ui (the selected rows of the tasks page; not kept)
    const sel = pruneSelection(held, selectable);
    useLayoutEffect(() => { if (sel !== held) setHeld(sel); });
    const toggle = (key: string) => { cursorTip.value = null; setHeld((s) => toggleKey(s, key)); };
    const press = useLongPress(toggle);
    const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
    return {
        selected: sel.keys,
        clear: () => {
            if (!sel.keys.size) return false;
            setHeld(NO_SELECTION);
            return true;
        },
        rowProps: {
            onPointerDown: (e) => press.down(e, rowKeyAt(e.target)),
            onPointerMove: press.move,
            onPointerUp: press.end,
            onPointerCancel: press.end,
            onClickCapture: (e) => {
                const key = rowKeyAt(e.target);
                if (key == null) return;
                // The click a long press ends in: it did its work, so it presses nothing.
                if (press.swallow()) return stop(e);
                // A finger's tap does it too, once something is selected. A keyboard's click has no `detail`.
                const tap = press.touch.current && e.detail !== 0 && sel.keys.size > 0 && !onControl(e.target);
                if (!hasGoToModifier(e) && !tap) return;
                stop(e);
                toggle(key);
            },
            // Stopped at the key, so the focused button is not also clicked.
            onKeyDownCapture: (e) => {
                press.forget();
                const key = rowKeyAt(e.target);
                if (key == null || e.key !== "Enter" || !hasGoToModifier(e)) return;
                stop(e);
                if (!e.repeat) toggle(key);
            },
            // A long press raises this too.
            onContextMenu: (e) => { if (press.touch.current && rowKeyAt(e.target) != null) e.preventDefault(); },
        },
    };
}
