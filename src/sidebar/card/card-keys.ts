// card-keys.ts — whose key an Enter or a Space on the corner card is: a text box's, a focused control's, or the card's.

/** What takes typed text: Enter and Space are characters there. */
const TEXT_BOX = 'textarea, input:not([type=button], [type=submit], [type=reset], [type=checkbox], [type=radio], [type=range]), [contenteditable]:not([contenteditable="false"])';
/** What the browser presses, or a role that says it can be pressed. A region that only scrolls or pages is not one. */
const CONTROL = "button, a[href], summary, select, input, [role=button], [role=link], [role=menuitem], [role=tab], [role=switch], [role=checkbox]";

/**
 * Whose key this is, by what has the focus on the card.
 * @param e a keydown that reached the window
 * @returns `text` in a text box, `control` on a button or the like, `card` when neither has the focus
 */
export function keyOwner(e: KeyboardEvent): "text" | "control" | "card" {
    const at = e.target as Partial<Element> | null;
    // A key sent to the window itself has no element, so nothing on the card has the focus.
    if (typeof at?.closest !== "function") return "card";
    if (at.closest(TEXT_BOX)) return "text";
    return at.closest(CONTROL) ? "control" : "card";
}
