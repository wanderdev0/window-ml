// keep-place.ts — holding a reader's place in output that is replaced while they read it: the line in view, the selection, the current find match.

// A new read is the same output with lines gone from the front and lines added, and not always a plain tail of the old
// one: each stream of a call stands under a heading that counts, so the middle changes too. A place is therefore a LINE
// found again by its own text and the lines around it, never an offset carried over. Each lookup is one pass over the
// new lines.

/** How many lines on each side tell two lines with the same text apart. */
const CONTEXT = 8;
/** How many lines in view are remembered at most, and how many after a lost find match are asked where they went. */
const ANCHORS = 40;
/** What is drawn inside the output and is not its text: the times, the day dividers, line numbers, a tip's source. */
const NOT_OUTPUT = ".r-ts, .r-ts-day, .lno, .tt-pop";
/** The elements that are one line each, with no newline between them in the text. */
const LINE_ELEMENT = ".r-ts-row, .cline";

/**
 * Where `old[i]` is in `next`: the line with the same text whose neighbours agree for longest, the nearest to `i` among
 * equals; else a line that starts with it (the last line of a stream still being printed). -1 when it is gone.
 * @param old the lines that were drawn
 * @param i which of them
 * @param next the lines drawn now
 */
export function findLine(old: readonly string[], i: number, next: readonly string[]): number {
    const want = old[i];
    if (want === undefined) return -1;
    let best = -1, score = -1;
    for (let j = 0; j < next.length; j++) {
        const exact = next[j] === want;
        if (!exact && !(want && next[j].startsWith(want))) continue;
        let near = 0;
        for (let k = 1; k <= CONTEXT && k <= i && k <= j && old[i - k] === next[j - k]; k++) near++;
        for (let k = 1; k <= CONTEXT && i + k < old.length && j + k < next.length && old[i + k] === next[j + k]; k++) near++;
        const s = (exact ? 100 : 0) + near;
        if (s > score || (s === score && Math.abs(j - i) < Math.abs(best - i))) { best = j; score = s; }
    }
    return best;
}

/** The output's text as it is drawn under an element, with where each of its text nodes and lines begins. */
export interface ShownText { lines: string[]; starts: number[]; text: string; nodes: Text[]; at: Map<Node, number> }

/**
 * Read {@link ShownText} off the drawn output, whichever way it is drawn (a block, numbered lines, rows with times).
 * @param root the box that holds it
 */
export function shownText(root: Node): ShownText {
    const walker = (root.ownerDocument ?? document).createTreeWalker(root, 1 /* elements */ | 4 /* text */, {
        acceptNode: (n) => (n.nodeType === 1 && (n as Element).matches(NOT_OUTPUT) ? 2 /* reject, subtree and all */ : 1),
    });
    let text = "", rows = 0;
    const nodes: Text[] = [], at = new Map<Node, number>();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeType === 1) { if ((n as Element).matches(LINE_ELEMENT) && rows++) text += "\n"; continue; }
        at.set(n, text.length);
        nodes.push(n as Text);
        text += (n as Text).data;
    }
    const lines = text.split("\n"), starts: number[] = [];
    let from = 0;
    for (const l of lines) { starts.push(from); from += l.length + 1; }
    return { lines, starts, text, nodes, at };
}

/** The last index of ascending `xs` that is at most `x`, or 0. */
function lastAtMost(length: number, value: (i: number) => number, x: number): number {
    let lo = 0, hi = length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (value(mid) <= x) lo = mid; else hi = mid - 1; }
    return lo;
}

/** The text node and offset at a position of the shown text, or null when nothing is shown. */
function pointAt(s: ShownText, pos: number): [Text, number] | null {
    if (!s.nodes.length) return null;
    const n = s.nodes[lastAtMost(s.nodes.length, (i) => s.at.get(s.nodes[i])!, pos)];
    return [n, Math.max(0, Math.min(n.data.length, pos - s.at.get(n)!))];
}

/** The position of a DOM boundary point inside the box. */
function posOf(s: ShownText, node: Node, offset: number): number {
    const at = s.at.get(node);
    if (at !== undefined) return at + offset;
    const r = (node.ownerDocument ?? document).createRange();
    r.setStart(node, offset);
    for (const n of s.nodes) if (r.comparePoint(n, 0) >= 0) return s.at.get(n)!;
    return s.text.length;
}

/** A position as a line and a column. */
interface Spot { line: number; col: number }

const spotAt = (s: ShownText, pos: number): Spot => {
    const line = lastAtMost(s.starts.length, (i) => s.starts[i], pos);
    return { line, col: pos - s.starts[line] };
};

/** Where a remembered spot is in the new text, or -1 when its line is gone. */
function movedTo(old: ShownText["lines"], spot: Spot, now: ShownText): number {
    const j = findLine(old, spot.line, now.lines);
    return j < 0 ? -1 : now.starts[j] + Math.min(spot.col, now.lines[j].length);
}

/** Where line `i` is on the screen, or null where nothing can be measured. */
function lineRect(s: ShownText, i: number): DOMRect | null {
    const a = pointAt(s, s.starts[i]), b = pointAt(s, s.starts[i] + 1);
    if (!a || !b) return null;
    const r = document.createRange();
    r.setStart(a[0], a[1]);
    r.setEnd(b[0], b[1]);
    return r.getClientRects?.()[0] ?? null;
}

/** The selection as the box's own root knows it. */
const selectionOf = (box: HTMLElement): Selection | null =>
    (box.getRootNode() as { getSelection?: () => Selection | null }).getSelection?.() ?? box.ownerDocument.getSelection();

/** A reader's place in a box of output, taken before it is redrawn. */
export interface Place {
    lines: string[];
    /** the lines in view, from the top, each with its height from the box's top */
    anchors: { line: number; top: number }[];
    /** a selection with both ends in the box, and the text it covered */
    selection: { anchor: Spot; focus: Spot; text: string } | null;
    scrollTop: number;
}

/**
 * Note the reader's place in the box as it is drawn now.
 * @param box the scrolling box
 */
export function takePlace(box: HTMLElement): Place {
    const s = shownText(box);
    const anchors: Place["anchors"] = [];
    const boxTop = box.getBoundingClientRect().top;
    // Lines with text: an empty one has nothing to measure or to be told by.
    const full = s.lines.map((l, i) => (l.trim() ? i : -1)).filter((i) => i >= 0);
    if (full.length && typeof document.createRange().getClientRects === "function") {
        let lo = 0, hi = full.length - 1;
        while (lo < hi) { const mid = (lo + hi) >> 1; if ((lineRect(s, full[mid])?.bottom ?? 0) > boxTop + 1) hi = mid; else lo = mid + 1; }
        const boxBottom = box.getBoundingClientRect().bottom;
        for (const line of full.slice(lo, lo + ANCHORS)) {
            const r = lineRect(s, line);
            if (!r || r.top >= boxBottom) break;
            anchors.push({ line, top: r.top - boxTop });
        }
    }
    let selection: Place["selection"] = null;
    const sel = selectionOf(box);
    if (sel && !sel.isCollapsed && sel.anchorNode && sel.focusNode && box.contains(sel.anchorNode) && box.contains(sel.focusNode)) {
        const a = posOf(s, sel.anchorNode, sel.anchorOffset), f = posOf(s, sel.focusNode, sel.focusOffset);
        selection = { anchor: spotAt(s, a), focus: spotAt(s, f), text: s.text.slice(Math.min(a, f), Math.max(a, f)) };
    }
    return { lines: s.lines, anchors, selection, scrollTop: box.scrollTop };
}

/**
 * Put the reader back after the box was redrawn: at the end when `toEnd`, else with the line they were looking at at the
 * same height (the box is left where it was when none of those lines is still there), and with the selection on the same
 * text when the new output still holds it.
 * @param box the scrolling box
 * @param place what {@link takePlace} noted
 * @param toEnd the box follows its newest line
 */
export function restorePlace(box: HTMLElement, place: Place, toEnd: boolean): void {
    const s = shownText(box);
    if (toEnd) box.scrollTop = box.scrollHeight;
    else {
        box.scrollTop = place.scrollTop;
        for (const a of place.anchors) {
            const j = findLine(place.lines, a.line, s.lines);
            const r = j < 0 ? null : lineRect(s, j);
            if (!r) continue;
            box.scrollTop += r.top - box.getBoundingClientRect().top - a.top;
            break;
        }
    }
    if (!place.selection) return;
    const a = movedTo(place.lines, place.selection.anchor, s), f = movedTo(place.lines, place.selection.focus, s);
    if (a < 0 || f < 0 || s.text.slice(Math.min(a, f), Math.max(a, f)) !== place.selection.text) return;
    const from = pointAt(s, a), to = pointAt(s, f);
    if (from && to) selectionOf(box)?.setBaseAndExtent(from[0], from[1], to[0], to[1]);
}

/** The current find match, noted so it can be found again after a redraw. */
export interface MatchPlace extends Spot { lines: string[] }

/**
 * How a find over replaced output keeps its current match (render-panel.tsx `useFind`): the same match while the output
 * still holds its line, else the next one after where it was.
 */
export const keepMatch = {
    /** Note the current match. */
    note(root: HTMLElement, r: Range): MatchPlace {
        const s = shownText(root);
        return { lines: s.lines, ...spotAt(s, posOf(s, r.startContainer, r.startOffset)) };
    },
    /**
     * Which of `ranges` is the noted match now.
     * @returns its index; the next one's after where it was when it is gone
     */
    locate(root: HTMLElement, ranges: readonly Range[], was: MatchPlace): number {
        const s = shownText(root);
        let target = movedTo(was.lines, was, s);
        for (let k = 1; target < 0 && k <= ANCHORS; k++) target = movedTo(was.lines, { line: was.line + k, col: 0 }, s);
        const i = ranges.findIndex((r) => posOf(s, r.startContainer, r.startOffset) >= target);
        return i < 0 ? Math.max(0, ranges.length - 1) : i;
    },
};
