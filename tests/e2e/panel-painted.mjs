// panel-painted.mjs — the pure decisions behind "the overlay sidebar is open AND its app has painted", for an e2e setup
// that compares a capture taken before an action with one taken after it (tests/e2e/review-look.spec.mjs).
//
// The panel's host (#ml-sb-host) starts at the shell's own 34-px tab, which paints the moment the slide-in ends. The app
// in the panel's iframe is transparent until it paints, so a gate that asks only "is something painted at the panel's
// left edge" passes on the tab alone: a capture then shows a 46-px strip (the tab and the body's shadow) where the next
// one shows the whole 408-px panel (262926 px apart in "the same pixels paint", 260640 = 362 × 720 outside "before").
// These two predicates are what the setup waits on instead; tests/panel-painted.test.mjs pins them.

/** Half a CSS px: a paint box measured from whole device pixels may round, but a box a whole pixel short is short. */
const EDGE_SLACK = 0.5;

/**
 * Whether a capture's paint box (CSS px, `{ left, top, width, height }`, null when nothing but page and mask painted)
 * covers the panel's rect (`{ x, y, w, h }`) on every edge: the app in the iframe has painted, not only the tab.
 * @param {{left:number, top:number, width:number, height:number} | null} box
 * @param {{x:number, y:number, w:number, h:number}} rect
 * @returns {boolean}
 */
export function spansPanel(box, rect) {
    if (!box || !rect) return false;
    return box.left <= rect.x + EDGE_SLACK
        && box.top <= rect.y + EDGE_SLACK
        && box.left + box.width >= rect.x + rect.w - EDGE_SLACK
        && box.top + box.height >= rect.y + rect.h - EDGE_SLACK;
}

/**
 * Whether two consecutive captures' counts of extension pixels agree, so neither caught the app mid-paint.
 * @param {number | null | undefined} a
 * @param {number | null | undefined} b
 * @returns {boolean}
 */
export function steadyCounts(a, b) {
    return Number.isFinite(a) && Number.isFinite(b) && a > 0 && a === b;
}
