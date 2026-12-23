// files-selection.ts — which rows of the files panel are selected: the pure rules behind a click, Shift-click, the arrows and a refresh.
//
// A row is named by a KEY: its shown path, which is what survives a re-list, a re-sort and a change between the tree,
// the list and the grid. The order rows are drawn in is the caller's (it reads it off the screen), so nothing here
// knows about views or sorting.

/** The selected rows, and the row a range starts from (the last one clicked without Shift). */
export interface Selection {
    keys: ReadonlySet<string>;
    anchor: string | null;
}

/** Nothing selected. */
export const NO_SELECTION: Selection = { keys: new Set(), anchor: null };

/**
 * The keys of one folder's entries, in listing order. A name held by one entry is its path. A name two entries share
 * also carries the size, the time and which of the alike it is, so a refresh that drops one of them never hands its
 * selection to the other: a name that stops or starts being shared simply leaves the selection.
 */
export function rowKeys(dir: string, entries: readonly { name: string; size: number; mtimeMs?: number }[]): string[] {
    const names = new Map<string, number>();
    for (const e of entries) names.set(e.name, (names.get(e.name) ?? 0) + 1);
    const seen = new Map<string, number>();
    return entries.map((e) => {
        const path = dir ? `${dir}/${e.name}` : e.name;
        if (names.get(e.name) === 1) return path;
        const alike = `${path}\u0000${e.size}\u0000${e.mtimeMs ?? ""}`;
        const n = seen.get(alike) ?? 0;
        seen.set(alike, n + 1);
        return `${alike}\u0000${n}`;
    });
}

/** `key` alone: a plain click. */
export const selectOne = (key: string): Selection => ({ keys: new Set([key]), anchor: key });

/** `key` added, or removed when it was in: a Cmd or Ctrl click, a long press. The next range starts there. */
export function toggleKey(sel: Selection, key: string): Selection {
    const keys = new Set(sel.keys);
    if (!keys.delete(key)) keys.add(key);
    return { keys, anchor: key };
}

/** The rows from the anchor to `key` in the drawn `order`, and nothing else; `key` alone when there is no anchor on screen. */
export function rangeTo(sel: Selection, order: readonly string[], key: string): Selection {
    const a = sel.anchor == null ? -1 : order.indexOf(sel.anchor);
    const b = order.indexOf(key);
    if (a < 0 || b < 0) return selectOne(key);
    return { keys: new Set(order.slice(Math.min(a, b), Math.max(a, b) + 1)), anchor: sel.anchor };
}

/** The selection after the arrows go from row `from` to row `to`: `to` alone, or with Shift the range up to it. */
export function moveSelection(sel: Selection, order: readonly string[], from: string | null, to: string, extend: boolean): Selection {
    if (!extend) return selectOne(to);
    const anchor = sel.anchor != null && order.includes(sel.anchor) && sel.keys.size > 0 ? sel.anchor : from;
    return rangeTo({ keys: sel.keys, anchor }, order, to);
}

/** The selection without the rows no longer drawn (vanished in a refresh, or inside a folder just closed); `sel` itself when all are. */
export function pruneSelection(sel: Selection, order: readonly string[]): Selection {
    const drawn = new Set(order);
    const kept = [...sel.keys].filter((k) => drawn.has(k));
    const anchor = sel.anchor != null && drawn.has(sel.anchor) ? sel.anchor : null;
    if (kept.length === sel.keys.size && anchor === sel.anchor) return sel;
    return { keys: new Set(kept), anchor };
}

/** An arrow key the files panel moves by. */
export type ArrowKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/**
 * Where an arrow goes from row `from`, as an index, or `from` when there is nowhere to go. `boxes` are the rows' places
 * on screen in drawn order. In one column (the tree, the list) Up and Down step by one and Left and Right do nothing;
 * in a `grid` Left and Right step by one, and Up and Down go to the nearest tile of the line above or below. From no row
 * (`from` -1) any arrow goes to the first.
 */
export function arrowTarget(boxes: readonly { top: number; left: number }[], from: number, key: ArrowKey, grid: boolean): number {
    if (from < 0 || from >= boxes.length) return boxes.length ? 0 : -1;
    const step = (d: number) => Math.max(0, Math.min(boxes.length - 1, from + d));
    const vertical = key === "ArrowUp" || key === "ArrowDown";
    const sign = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
    if (!grid) return vertical ? step(sign) : from;
    if (!vertical) return step(sign);
    const here = boxes[from]!;
    let best = from, bestLine = Infinity, bestSide = Infinity;
    boxes.forEach((b, i) => {
        const line = (b.top - here.top) * sign;
        if (line <= 1) return;
        const side = Math.abs(b.left - here.left);
        if (line < bestLine - 1 || (line <= bestLine + 1 && side < bestSide)) { best = i; bestLine = line; bestSide = side; }
    });
    return best;
}
