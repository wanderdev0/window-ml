// person-field.ts — whether the page's focus is in a field the person is using: an approval card does not take the focus from one.

// Every doubt counts as the person's: a card that leaves the focus where it is can still be clicked, or reached with the
// command shortcut, while text typed into a card that took the focus is gone.

/** Elements with the focus that take no text: a button, a link, a media player. Anything not named here may take some. */
const NO_TEXT = 'button, a[href], summary, video, audio, input:is([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio], [type=range], [type=image], [type=file], [type=color])';
/** What holds a document of its own: the keys pressed in it are not heard here. */
const FRAMES = "iframe, frame, object, embed, fencedframe";
/** What says that the person is at the element that has the focus. `keyup`: Tab moves the focus between the two. */
const SIGNS = ["keydown", "keyup", "compositionstart", "input", "paste", "pointerup"] as const;

/** The watch on the page's fields, from {@link personField}. */
export interface PersonField {
    /** An event of the person's was seen. */
    saw(type: string): void;
    /** Whether the element that has the focus is one the person is using, or may be. */
    theirs(): boolean;
}

/**
 * Remembers the last element the person used: the one that had the focus at an event of theirs. It is never cleared,
 * only replaced, so a field that loses the focus for a moment is still theirs when it comes back.
 * @param active the page's focused element, null when it has none
 * @param held whether the worker is typing or clicking in this tab: its events are trusted ones too, and not the person's
 */
export function personField(active: () => Element | null, held: () => boolean): PersonField {
    let used: WeakRef<Element> | undefined;   // state: ui — the last element the person used
    let down = false;                         // state: ui — a pointer of the person's is down
    const root = (el: Element): boolean => el === el.ownerDocument.body || el === el.ownerDocument.documentElement;
    return {
        saw(type) {
            if (type === "pointerup" || type === "pointercancel") down = false;
            if (held()) return;
            if (type === "pointerdown") { down = true; return; }   // the focus moves after it
            if (type === "pointercancel" || (type === "focusin" && !down)) return;
            const el = active();
            if (el) used = new WeakRef(el);
        },
        theirs() {
            const el = active();
            if (!el || (root(el) && !(el as HTMLElement).isContentEditable && el.ownerDocument.designMode !== "on")) return false;
            if (el.matches(NO_TEXT)) return false;
            return el.matches(FRAMES) || used?.deref() === el;
        },
    };
}

/** Feed `field` the person's own events in this page, before the page's listeners have them. */
export function watchPersonField(field: PersonField): void {
    const on = (e: Event): void => { if (e.isTrusted) field.saw(e.type); };
    for (const type of [...SIGNS, "pointerdown", "pointercancel", "focusin"]) window.addEventListener(type, on, { capture: true, passive: true });
}
