// tab-strip.tsx — the strip of tabs over a pane: the Python bench's output sections, the Run state panel's entries and state.

import type { ComponentChildren } from "preact";

/** One tab: its id, the word on it, and whether it is marked as a failure. */
export interface StripTab { id: string; label: string; err?: boolean }

/**
 * The TAB STRIP of a pane under a `.bench-div` divider: one button per tab, the selected one underlined, a failure
 * marked. `children` follow the tabs, for a control that belongs to the pane rather than being a tab (the bench's
 * timestamps toggle) or a placeholder label while there are no tabs yet.
 */
export function TabStrip({ tabs, active, onPick, children }: { tabs: StripTab[]; active: string | undefined; onPick: (id: string) => void; children?: ComponentChildren }) {
    return (
        <div class="bench-tabs" role="tablist">
            {tabs.map((x) => (
                <button key={x.id} role="tab" aria-selected={x.id === active}
                    class={`bench-tab${x.id === active ? " on" : ""}${x.err ? " err" : ""}`}
                    onClick={() => onPick(x.id)}>{x.label}</button>
            ))}
            {children}
        </div>
    );
}
