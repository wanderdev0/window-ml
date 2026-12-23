// group-box.tsx — a TAB GROUP as the chat page draws one, vertically: a header (colour dot, name, count, chevron) over
// the group's rows, with an arm in the group's colour running down beside them. The new-chat page's tab picker draws
// the browser's groups with it and the session list draws the person's session groups with it, so the two cannot drift.

import type { ComponentChildren } from "preact";
import { GROUP_COLOR } from "./tab-tree";

/**
 * One group: its header and its rows in one box, folding with the rows sliding shut. The rows stay mounted while folded
 * (so the fold animates) and are inert then: no pointer, no Tab key. `described` false draws only a rule instead of a
 * header (a runtime that reported the grouping but not the name or colour).
 *
 * @gallery {"color": "green", "title": "Fares", "label": "Fares, 2 sessions", "count": 2, "folded": false, "onToggle": null, "children": "Cheapest AMS to LIS fare / Fares, cited"}
 * @gallery {"color": "purple", "title": "Nightly boxes", "label": "Nightly boxes, 3 sessions, 1 running", "count": 3, "folded": true, "badge": "1 running", "onToggle": null, "children": "Nightly benchmark"}
 * @gallery {"color": "orange", "title": "A group name long enough that the header has to cut it with an ellipsis", "label": "long", "count": 12, "folded": false, "onToggle": null, "children": "rows"}
 * @gallery {"described": false, "title": "", "label": "", "count": 2, "folded": false, "onToggle": null, "children": "A group the runtime only reported as together"}
 */
export function GroupBox({ color, described = true, title, titleProps, label, count, folded, onToggle, badge, actions, headProps, boxProps, children }: {
    /** a browser colour name (`GROUP_COLOR`); unknown draws grey-faint */
    color?: string;
    described?: boolean;
    /** the name, drawn as a TEXT NODE: it may be person-written */
    title: string;
    /** spread on the title element: the cut-off tip (`cutTip`, or `cursorTipPlain` for text that is not ours) */
    titleProps?: Record<string, unknown>;
    /** the header button's accessible name */
    label: string;
    count: number;
    folded: boolean;
    onToggle: () => void;
    /** drawn after the count, still inside the header button: what a FOLDED group wants you to know */
    badge?: ComponentChildren;
    /** attributes of the header button itself (a context menu handler) */
    headProps?: Record<string, unknown>;
    /** controls beside the header (a menu button): siblings of it, since a button cannot hold a button */
    actions?: ComponentChildren;
    /** attributes of the box itself (`data-group`, a ref's target) */
    boxProps?: Record<string, unknown>;
    children: ComponentChildren;
}) {
    return (
        <div {...boxProps} class={`tp-grp${described ? "" : " plain"}${folded ? " folded" : ""}${boxProps?.class ? ` ${boxProps.class}` : ""}`}
            style={{ "--gc": described ? GROUP_COLOR[color ?? ""] ?? "var(--fg-faint)" : "var(--border)" }}>
            {described ? (
                <div class="tp-group-wrap">
                    <button type="button" class="tp-group" aria-expanded={!folded} aria-label={label} onClick={onToggle} {...headProps}>
                        <span class="tp-group-dot" aria-hidden="true" />
                        <span class="tp-group-title" {...titleProps}>{title}</span>
                        <span class="tp-group-n">{count}</span>
                        {badge}
                        <svg class="tp-group-caret" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                    </button>
                    {actions}
                </div>
            ) : (
                <div class="tp-group-rule" role="separator" />
            )}
            <div class="tp-grp-body" {...(folded ? { inert: true, "aria-hidden": true } : {})}>
                <div class="tp-grp-rows">{children}</div>
            </div>
        </div>
    );
}
