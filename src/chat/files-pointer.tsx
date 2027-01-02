// files-pointer.tsx — the files panel's selection as a person drives it: clicks, a long press, a right click and keys, over files-selection's rules.
//
// The handlers are the panel body's, not each row's: a row carries its key in `data-sel` and, when it can open, listens
// for `OPEN_EVENT`. So the tree, the list and the grid share one click model, and the order a range or an arrow walks is
// the order the rows are drawn in.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ComponentChildren, JSX } from "preact";
import { hasGoToModifier, isMacPlatform } from "../sidebar/transcript/file-goto";
import { HIDE_EVENT, MENU_EVENT, SelectionMenu } from "./files-menu";
import { useLongPress } from "./long-press";
import { NO_SELECTION, arrowTarget, moveSelection, pruneSelection, rangeTo, selectOne, toggleKey, type ArrowKey, type Selection } from "./files-selection";

/** A row that can open listens for this; the panel's body sends it on a double click, a tap or Enter. */
const OPEN_EVENT = "onfp-open";

/** The props of a row that can open: `open` on a double click, a tap or Enter, and the mark that says it can. */
export const opensWith = (open: (() => void) | undefined) => (open ? { "data-opens": "", [OPEN_EVENT]: open } : {});

/** A place a key is text, not a command. */
const TEXT_FIELD = "input, textarea, select, [contenteditable]";
/** What holds a row and its `⋮`: the list's row itself, or in the tree and the grid the element around both. */
const ROW_WRAP = ".fp-lrow, .fp-tilewrap, .fp-row-wrap";
/** Parts of a row that act for themselves. */
const OWN_CONTROL = ".fp-more-btn, .fp-menu";
/** What in the files area is not empty space: a row and what holds it, a column header, a control, a field, a menu, a dialog. */
const NOT_EMPTY = `[data-sel], ${ROW_WRAP}, th, button, a, label, ${TEXT_FIELD}, .chat-menu, .chat-dialog`;
/** How far a press on empty space may wander and still be a click; past it, it was a drag. */
const CLICK_SLOP_PX = 8;
/** Something over the panel that Escape belongs to first. */
const OVER_THE_PANEL = ".chat-menu:not(.leaving), .chat-dialog, .chat-lightbox";

/** Draw no focus ring and no `⋮` on `row` until the next key press in the panel, a press on any row, or until it loses the focus (chat.css, `data-quiet`). */
function quiet(row: HTMLElement): void {
    row.setAttribute("data-quiet", "");
    row.addEventListener("blur", () => row.removeAttribute("data-quiet"), { once: true });
}
/** End `quiet` in `panel`: a row pressed again already has the focus, so no blur ends it. */
const endQuiet = (panel: HTMLElement | null): void => { for (const r of panel?.querySelectorAll("[data-quiet]") ?? []) r.removeAttribute("data-quiet"); };
/** An event's name without Preact's `on`. */
const eventName = (prop: string) => prop.slice(2);
/** Ask a row to open, or its `⋮` to act. */
const send = (el: Element, prop: string, detail?: unknown) => el.dispatchEvent(new (el.ownerDocument.defaultView!.CustomEvent)(eventName(prop), { detail }));
/** The `⋮` of a row, or null when it has none. */
const menuButtonOf = (row: Element) => row.closest(ROW_WRAP)?.querySelector(".fp-more-btn") ?? null;
/** The row a `⋮` belongs to: only the list nests the button inside its row. */
const rowOfButton = (button: Element) => { const w = button.closest<HTMLElement>(ROW_WRAP); return w?.matches("[data-sel]") ? w : w?.querySelector<HTMLElement>("[data-sel]") ?? null; };

/** What the selected rows offer beside hiding: each present only when every one of them offers it (rename and download: one row). */
export interface SelectionActs { rename?: () => void; move?: () => void; remove?: () => void; download?: () => void }

/** What the panel needs of the selection: the selected keys, how to clear them, the body's handlers, and the menu of several rows. */
export interface FilesSelection {
    selected: ReadonlySet<string>;
    clear(): void;
    /** the selected keys in the order the rows are drawn */
    ordered(): string[];
    onKeyDown(e: KeyboardEvent): void;
    bodyProps: Pick<JSX.HTMLAttributes<HTMLDivElement>, "onClick" | "onClickCapture" | "onDblClick" | "onContextMenu" | "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel">;
    menu: ComponentChildren;
}

/**
 * The selection of the rows drawn in `body`.
 *
 * One click selects, Cmd or Ctrl adds or removes, Shift selects the range, a double click opens. A finger taps to open
 * (a row that cannot open is selected) and holds to add or remove. A right click selects the row first and opens its
 * menu. Arrows move, Shift extends, Enter opens, Escape clears, and so does a click on empty space.
 *
 * @param body the element that holds the rows
 * @param scope what the selection belongs to (the session): a change of it starts with nothing selected
 * @param grid whether the rows are laid out in two directions
 * @param initial keys selected at first
 * @param actsFor what rows with these keys offer, for the menu of several and for F2 and Delete
 * @param onAct the person selected a row, cleared the selection, pressed Escape or clicked empty space
 */
export function useFilesSelection(body: { current: HTMLDivElement | null }, scope: string, grid: boolean, initial?: readonly string[], actsFor?: (keys: readonly string[]) => SelectionActs, onAct?: () => void): FilesSelection {
    const [held, setHeld] = useState<{ scope: string; sel: Selection }>(() => ({ scope, sel: initial ? { keys: new Set(initial), anchor: initial[0] ?? null } : NO_SELECTION }));   // state: ui (the selected rows of this panel; not kept)
    const [menuPos, setMenuPos] = useState<{ x: number; y: number; anchor: Element } | null>(null);   // state: ui (where the menu of several rows is open, and on what)
    const sel = held.scope === scope ? held.sel : NO_SELECTION;
    const latest = useRef({ sel, scope });   // state: plumbing (what a timer or a handler reads between renders)
    latest.current = { sel, scope };
    const put = (next: Selection) => { latest.current.sel = next; setHeld({ scope: latest.current.scope, sel: next }); };

    const rows = () => [...(body.current?.querySelectorAll<HTMLElement>("[data-sel]") ?? [])];
    const order = () => rows().map((r) => r.dataset.sel!);
    const ordered = () => order().filter((k) => latest.current.sel.keys.has(k));
    const rowAt = (t: EventTarget | null) => (t as Element | null)?.closest?.<HTMLElement>("[data-sel]") ?? null;
    const own = (t: EventTarget | null) => !!(t as Element | null)?.closest?.(OWN_CONTROL);
    const chevron = (t: EventTarget | null) => !!(t as Element | null)?.closest?.(".tri");

    // A row that left the screen (a refresh dropped it, its folder was closed) leaves the selection with it.
    useLayoutEffect(() => {
        const next = pruneSelection(latest.current.sel, order());
        if (next !== latest.current.sel) put(next);
    });
    const press = useLongPress((key) => { endQuiet(body.current); onAct?.(); put(toggleKey(latest.current.sel, key)); });
    const touch = press.touch;
    const down = useRef<{ x: number; y: number; empty: boolean } | null>(null);   // state: plumbing (where the pointer went down, and whether a click there may clear)
    // A menu closes on the press, before the click: whether one was open is read here.
    const emptyAt = (t: EventTarget | null) => !(t as Element).closest(NOT_EMPTY) && !document.querySelector(OVER_THE_PANEL);

    const bodyProps: FilesSelection["bodyProps"] = {
        onPointerDown: (e) => {
            const row = rowAt(e.target);
            down.current = { x: e.clientX, y: e.clientY, empty: emptyAt(e.target) };
            press.down(e, row && !own(e.target) && !chevron(e.target) ? row.dataset.sel! : null);
        },
        onPointerMove: press.move,
        onPointerUp: press.end,
        onPointerCancel: () => { down.current = null; press.end(); },
        // ⋮ on one of several selected rows is the selection's menu, as a right click there is: on touch, the only way to it.
        onClickCapture: (e) => {
            const button = (e.target as Element).closest?.(".fp-more-btn"), row = button && rowOfButton(button), now = latest.current.sel.keys;
            if (!row || now.size < 2 || !now.has(row.dataset.sel!)) return;
            e.preventDefault();
            e.stopPropagation();
            const r = button.getBoundingClientRect();
            setMenuPos({ x: r.left, y: r.bottom + 4, anchor: button });
        },
        onClick: (e) => {
            const row = rowAt(e.target), from = down.current;
            down.current = null;
            if (!row) {
                // Empty space, pressed and released there: a drag that ends here started somewhere else or moved.
                if (from && (!from.empty || Math.hypot(e.clientX - from.x, e.clientY - from.y) > CLICK_SLOP_PX)) return;
                if (!emptyAt(e.target)) return;
                onAct?.();
                if (!e.shiftKey && !hasGoToModifier(e)) { setMenuPos(null); put(NO_SELECTION); }
                return;
            }
            if (own(e.target)) return;
            if (press.swallow()) return;
            // The disclosure arrow is a control of its own: one click opens or closes, and nothing is selected.
            if (chevron(e.target) && row.classList.contains("fp-dir")) { send(row, OPEN_EVENT); return; }
            const key = row.dataset.sel!;
            endQuiet(body.current);
            onAct?.();
            // A tap opens. A row with nothing to open answers the tap by being selected. (A keyboard or assistive click has no `detail`.)
            if (touch.current && e.detail !== 0 && row.dataset.opens != null) { send(row, OPEN_EVENT); return; }
            row.focus?.({ preventScroll: true });
            const now = latest.current.sel;
            put(e.shiftKey ? rangeTo(now, order(), key) : hasGoToModifier(e) ? toggleKey(now, key) : selectOne(key));
        },
        onDblClick: (e) => {
            const row = rowAt(e.target);
            if (!row || own(e.target) || chevron(e.target) || touch.current || e.shiftKey || hasGoToModifier(e)) return;
            send(row, OPEN_EVENT);
        },
        onContextMenu: (e) => {
            const row = rowAt(e.target);
            if (!row || own(e.target)) return;
            // A long press raises this too; the press already did its work.
            if (touch.current) { e.preventDefault(); return; }
            const key = row.dataset.sel!;
            endQuiet(body.current);
            onAct?.();
            if (!latest.current.sel.keys.has(key)) put(selectOne(key));
            const at = { x: e.clientX, y: e.clientY };
            if (latest.current.sel.keys.size > 1) { e.preventDefault(); setMenuPos({ ...at, anchor: row }); return; }
            const button = menuButtonOf(row);
            if (button) { e.preventDefault(); send(button, MENU_EVENT, at); }
        },
    };

    const clear = () => {
        const at = rows().find((r) => r.dataset.sel === latest.current.sel.anchor);
        setMenuPos(null);
        put(NO_SELECTION);
        onAct?.();
        if (at) { at.focus?.({ preventScroll: true }); quiet(at); }
    };

    const onKeyDown = (e: KeyboardEvent) => {
        const t = e.target as HTMLElement;
        if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) endQuiet(body.current);
        if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || own(t) && e.key !== "Escape") return;
        touch.current = false;
        if (e.key === "Escape") {
            if (document.querySelector(OVER_THE_PANEL)) return;
            if (!latest.current.sel.keys.size) {
                // Nothing to clear: only the "go to" mark ends, and the press goes on to whatever is around the panel.
                const at = rowAt(t);
                if (at?.classList.contains("fp-target")) quiet(at);
                onAct?.();
                return;
            }
            // Stopped here, so the same press does not also leave a zoom or close a sheet around the panel.
            e.preventDefault();
            e.stopPropagation();
            clear();
            return;
        }
        // F2 and Delete, from anywhere in the panel that is not a text field and has nothing over it.
        if (e.key === "F2" || e.key === "Delete" || (e.key === "Backspace" && isMacPlatform())) {
            if (t.closest?.(TEXT_FIELD) || document.querySelector(OVER_THE_PANEL)) return;
            const acts = actsFor?.(ordered());
            const run = e.key === "F2" ? acts?.rename : acts?.remove;
            if (!run) return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) run();
            return;
        }
        const row = rowAt(t);
        if (row !== t && t !== body.current) return;
        if (e.key === "Enter") {
            if (!row) return;
            e.preventDefault();
            send(row, OPEN_EVENT);
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
            const all = rows();
            const from = row ? all.indexOf(row) : -1;
            const to = arrowTarget(all.map((r) => r.getBoundingClientRect()), from, e.key as ArrowKey, grid);
            const next = all[to];
            if (!next) return;
            e.preventDefault();
            next.focus?.();
            onAct?.();
            put(moveSelection(latest.current.sel, order(), row?.dataset.sel ?? null, next.dataset.sel!, e.shiftKey));
        }
    };

    const hideAll = () => rows().filter((r) => latest.current.sel.keys.has(r.dataset.sel!)).map(menuButtonOf);
    const buttons = menuPos ? hideAll() : [];
    const many = menuPos && sel.keys.size > 1 ? actsFor?.(ordered()) : undefined;
    const menu = menuPos && sel.keys.size > 1
        ? <SelectionMenu at={menuPos} anchor={menuPos.anchor} count={sel.keys.size} onClose={() => setMenuPos(null)} onMove={many?.move} onDelete={many?.remove}
            onHide={buttons.every((b) => b?.getAttribute("data-action") === "hide") ? () => { for (const b of buttons) send(b!, HIDE_EVENT); } : undefined} />
        : null;

    return { selected: sel.keys, clear, ordered, onKeyDown, bodyProps, menu };
}
