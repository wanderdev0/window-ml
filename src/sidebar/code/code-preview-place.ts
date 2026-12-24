// code-preview-place.ts — where the template preview goes: beside its box, and never over a button that answers a gate.

/** A vertical span of the frame, in viewport px. */
export interface Band { top: number; bottom: number }

/** The tallest the preview is drawn, in px: longer templates scroll. */
export const PREVIEW_MAX_H = 420;
/** The least room on a side worth drawing into (the title and a few lines): below it, the preview lies over the code. */
export const PREVIEW_MIN_ROOM = 72;

/**
 * Where a preview of `size` goes for a box at `at` in a `view`, keeping clear of `keep` (the approval buttons' rows): below
 * the box if it fits there, else above if it fits, else on the side with more room, shorter and scrolling. With little
 * room on either side it takes the tallest free band, over the code. It never overlaps a band in `keep`. Pure.
 *
 * An argument that fills the frame leaves no side of the whole box free; with a `line` (the one the pointer is on) the
 * preview then goes beside that line instead, so it does not open under the pointer.
 * @param box the whole box
 * @param size the preview as measured, uncapped
 * @param view the frame's width and height
 * @param keep spans it must not cover
 * @returns its corner and the height to hold it to
 */
export function placePreview(box: Band & { left: number }, size: { w: number; h: number }, view: { w: number; h: number }, keep: Band[] = [], line: (Band & { left: number }) | null = null, gap = 4, pad = 8): { left: number; top: number; maxHeight: number } {
    const free: Band[] = [];
    let from = pad;
    for (const k of [...keep].sort((a, b) => a.top - b.top)) {
        if (k.top - gap > from) free.push({ top: from, bottom: Math.min(k.top - gap, view.h - pad) });
        from = Math.max(from, k.bottom + gap);
    }
    if (view.h - pad > from) free.push({ top: from, bottom: view.h - pad });
    const want = Math.min(size.h, PREVIEW_MAX_H);
    /** The free height below and above a box. */
    const rooms = (at: Band) => {
        const under = at.bottom + gap, over = at.top - gap;
        const lower = free.find((f) => f.top <= under && f.bottom > under), upper = free.find((f) => f.top < over && f.bottom >= over);
        return { under, over, below: lower ? lower.bottom - under : 0, above: upper ? over - upper.top : 0 };
    };
    const whole = rooms(box);
    const at = line && Math.max(whole.below, whole.above) < Math.min(want, PREVIEW_MIN_ROOM) ? line : box;
    const left = Math.min(Math.max(pad, at.left), Math.max(pad, view.w - size.w - pad));
    const { under, over, below, above } = rooms(at);
    const side = below >= want ? "below" : above >= want ? "above" : below >= above ? "below" : "above";
    const room = side === "below" ? below : above;
    if (room >= Math.min(want, PREVIEW_MIN_ROOM)) {
        const h = Math.min(want, room);
        return { left, top: side === "below" ? under : over - h, maxHeight: Math.min(PREVIEW_MAX_H, room) };
    }
    const best = free.filter((f) => f.bottom > f.top).sort((a, b) => (b.bottom - b.top) - (a.bottom - a.top))[0] ?? { top: pad, bottom: view.h - pad };
    const h = Math.min(want, best.bottom - best.top);
    return { left, top: Math.min(Math.max(under, best.top), best.bottom - h), maxHeight: Math.min(PREVIEW_MAX_H, best.bottom - best.top) };
}
