// split-divider.tsx — the drag handle between two stacked panes that share one column, and the gesture that sizes them.

import { followDrag } from "./drag";

/** The least share of the column either pane keeps: a pane you cannot get back is not a smaller pane, it is a lost one. */
export const SPLIT_MIN = 0.15;

/**
 * The DIVIDER between two panes stacked in one flex column (`.bench-split`): the Python bench's script over its output,
 * the Run state panel's console over its entries and state. Drag it and `onRatio` gets the TOP pane's share of the
 * column, 0.15..0.85, which the caller keeps and gives the panes as `flex-grow`. A RATIO, not a pixel height, so a
 * shorter window cannot eat the other pane. `onEnd` runs once when the drag is over, to persist the ratio.
 */
export function SplitDivider({ label, onRatio, onEnd }: { label: string; onRatio: (top: number) => void; onEnd?: () => void }) {
    const onDown = (e: PointerEvent) => {
        const host = (e.currentTarget as HTMLElement).parentElement;
        if (!host) return;
        followDrag(e, (ev) => {
            const b = host.getBoundingClientRect();
            if (b.height <= 0) return;
            onRatio(Math.max(SPLIT_MIN, Math.min(1 - SPLIT_MIN, (ev.clientY - b.top) / b.height)));
        }, onEnd);
    };
    return <div class="bench-div" role="separator" aria-label={label} aria-orientation="horizontal" onPointerDown={onDown}><i class="bench-div-pill" aria-hidden="true" /></div>;
}
