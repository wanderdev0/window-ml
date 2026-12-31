// spend-fold.ts — a run's late sub-call total (`agent-spend`) put on its recorded steps, for every reader of a run's events.

import type { SubcallUsage } from "../contract/contract-debug";

/**
 * Put a run's whole sub-call total on its steps, where every reader looks for it: on the last step, where the chip reads
 * the total, and on every row recorded after that one, so the latest record by time (the JSON export's reading) says the
 * same.
 * @param steps the run's recorded steps, in order
 * @param total the run's total so far, never the part that was added
 * @returns the new list, or null when nothing changes: no step, or a total that is not higher (a replay of an older one)
 */
export function foldSpend<S extends { ts?: number; subUsage?: SubcallUsage }>(steps: readonly S[], total: SubcallUsage | undefined): S[] | null {
    const last = steps.length - 1;
    if (last < 0 || !total || !(total.calls > Math.max(0, ...steps.map((x) => x.subUsage?.calls ?? 0)))) return null;
    const since = steps[last]!.ts ?? 0;
    return steps.map((s, i) => (i === last || (s.ts ?? 0) >= since ? { ...s, subUsage: total } : s));
}
