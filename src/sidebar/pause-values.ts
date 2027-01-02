// pause-values.ts — the values of a paused call as a view or an export reads them off an ask: a stored or a hub's ask can carry anything there.

import { ASK_VALUES_MAX, askValuesOf, type AskValue } from "../ask-values";

/**
 * An ask's `values`, as plain data a view can draw: at most {@link ASK_VALUES_MAX} of them, and nothing for any other shape.
 * @param v what the ask carries
 * @returns fresh objects, or undefined for none
 */
export function pauseValuesOf(v: unknown): AskValue[] | undefined {
    const values = askValuesOf(v)?.slice(0, ASK_VALUES_MAX);
    return values?.length ? values : undefined;
}
