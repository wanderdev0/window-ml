// answer-covers.ts — what of ours can lie over an approval card's answers: the one list of the windows, menus and popovers that count as a cover.

// An approval card's answers ignore a press for a moment after anything that covered them is gone (answer-hold.ts). A new
// layer goes into one of the two lists: tests/card-answer-covers.test.mjs reads the stylesheets and fails for one that is in neither.

/** The layers that cover the answers they lie over, as selectors: a modal window by its backdrop, any other by its own box. */
export const COVERS = [
    ".chat-dialog-back", ".chat-lightbox", ".ctx-backdrop",
    ".ctx-menu", ".menu", ".chat-row-menu", ".chat-menu-flyout", ".chat-gear-menu", ".chat-head-menu", ".sb-head-menu", ".chat-plus-menu", ".fp-menu", ".fp-path-list", ".dock-popup",
    ".model-pick-menu", ".cmp-model-menu", ".card-export-menu", ".bench-env", ".rstate-complete", ".tp-pop", ".tpl-pop", ".fold-pop.open", ".hc-card",
    ".chat-drawer-layer", ".chat-rail", ".chat-dock.max", ".chat-dock.full", ".chat-notices",
] as const;

/** Each of `layers` with the one reason they share. */
const because = (why: string, ...layers: string[]): Record<string, string> => Object.fromEntries(layers.map((l) => [l, why]));

/** The other layers of the stylesheets, each with why it covers no answer. */
export const NO_COVERS: Readonly<Record<string, string>> = {
    ...because("no press reaches it (pointer-events: none; `.fold-pop` until it is open), so none falls through where it was", ".rc-tip", ".rc-tip.rc-tip-kb", ".tt-layer", ".vram-rowtip", ".dock-ghost", ".chat-start-field", ".fold-pop"),
    ...because("off the screen, for printing", ".printframe", ".bk-print"),
    ...because("inside its own chart or grid", ".rc-gap", ".rc-snapdot", ".rc-cross", ".rc-brush", ".rc-hoverspan", ".rc-rule", ".rc-predict", ".rc-grid", ".rc-grid-step", ".rc-kvfill", ".rc-boxwall"),
    ...because("inside its own table, code block or drawing", ".r-df-table thead th", ".r-df-resize", ".r-df-table .r-df-idx", ".chat.calm .r-df > .r-df-bar", ".r-find", ".r-outcorner", ".code-tools", ".code-find", ".mmd-tools"),
    ...because("inside its own field, row or tab bar", ".card-reply-send", ".card-steer-send", ".aturn-head", ".fold-rail", ".tp-grp::before", ".tp-grp.drop-over::after", ".dock-edge", ".chat-more-corner"),
    ...because("over the transcript for as long as it is scrolled there: the person's own scroll is no cover", ".prompt-pin-row", ".fade-edges::before", ".fade-edges::after"),
    ...because("inside the lightbox, which is a cover", ".chat-lightbox-bar"),
};

/** What is drawn over this frame from outside its document (the shell's menu, the host's image viewer), by name: whoever draws one says when it opens and closes. */
const outside = new Set<string>();   // state: ui (a reload of the frame loses it with the card it lay over)
const closing = new Set<() => void>();   // state: plumbing (the drawn cards' own listeners, each taken off as its card goes)

/** Something drawn over this frame from outside opened or closed. Its closing is told to every drawn card, seen open or not. */
export function coverOutside(name: string, open: boolean): void {
    if (open) { outside.add(name); return; }
    outside.delete(name);
    for (const f of [...closing]) f();
}

/** The layers of `doc` that count as a cover, wherever they lie. */
const layersOf = (doc: Document): NodeListOf<HTMLElement> => doc.querySelectorAll<HTMLElement>(COVERS.join(","));

/** Whether `el` lies over one of `buttons`. */
function over(el: Element, buttons: readonly DOMRect[]): boolean {
    const c = el.getBoundingClientRect();
    return !!c.width && !!c.height && buttons.some((b) => c.left < b.right && b.left < c.right && c.top < b.bottom && b.top < c.bottom);
}

/** Whether something of ours lies over an answer of `row`. A layer the row itself is in is no cover of it. */
export function coversAny(row: HTMLElement): boolean {
    if (outside.size) return true;
    let buttons: DOMRect[] | undefined;
    for (const el of layersOf(row.ownerDocument)) {
        if (!el.contains(row) && over(el, buttons ??= answersOf(row))) return true;
    }
    return false;
}

/** Where the answers of `row` stand. */
const answersOf = (row: HTMLElement): DOMRect[] => [...row.querySelectorAll(".appr-btn")].map((b) => b.getBoundingClientRect());

/**
 * Tells `gone` when a layer that lay over an answer of `row` is gone, from the document's own changes: no frame has to be
 * drawn while the layer is up. A layer nobody saw beside the answers counts as one that lay over them.
 * @returns `look`, to be called after each drawn frame: it notes which layers stand beside the answers; `now`, to be
 * called before a press is judged: it reads the changes the browser has not reported yet; and `stop`
 */
export function watchCovers(row: HTMLElement, gone: () => void): { look: () => void; now: () => void; stop: () => void } {
    const doc = row.ownerDocument, Observer = doc.defaultView?.MutationObserver;
    let up = new Set<Element>(), beside = new WeakSet<Element>();
    const layers = (): Set<Element> => new Set([...layersOf(doc)].filter((el) => !el.contains(row)));
    const look = (): void => {
        up = layers();
        if (!up.size) return;
        const buttons = answersOf(row);
        for (const el of up) if (over(el, buttons)) beside.delete(el); else beside.add(el);
    };
    look();
    const all = COVERS.join(",");
    const changed = (list: MutationRecord[]): void => {
        const now = layers(), left = new Set<Element>([...up].filter((el) => !now.has(el)));
        // One that came and went since the last change is in no list of ours, only among the nodes taken out.
        for (const m of list) for (const n of m.removedNodes) {
            if (n.nodeType !== 1 || n.contains(row)) continue;
            const el = n as Element;
            for (const c of [...(el.matches(all) ? [el] : []), ...el.querySelectorAll(all)]) if (!now.has(c)) left.add(c);
        }
        up = now;
        if ([...left].some((el) => !beside.has(el))) gone();
    };
    const eyes = Observer ? new Observer(changed) : null;
    eyes?.observe(doc, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
    closing.add(gone);
    return { look, now: () => { const list = eyes?.takeRecords(); if (list?.length) changed(list); }, stop: () => { eyes?.disconnect(); closing.delete(gone); } };
}
