// slot-order.ts — the order of the items in the composer slot, the stack directly above the composer, shared by the
// chat page and the phone app. Pure, with no imports, so the phone's Metro bundle can take it from here
// (mobile/metro.config.js watches src/chat).

/**
 * Each kind of item the composer slot holds, and its fixed place, counted OUTWARD from the composer: 1 sits on the
 * composer, a higher number above it. The number is the item's, never its index, so an item that appears grows the
 * slot upward and leaves every lower one where it was relative to the box.
 */
export const SLOT_ORDER = {
    /** the page a run with no tab will work on, and the way to pick one (TABLESS_RUN.md) */
    page: 1,
    /** a send the runtime has not confirmed, held for the person to send again, edit or discard (DRAFTS.md) */
    held: 2,
} as const;

/** One item in the composer slot: a stable `key`, its kind's place (`SLOT_ORDER`), and, among items of one kind,
 *  when it appeared (`at`, smaller is older; absent sorts as oldest). */
export interface SlotPlace {
    key: string;
    order: number;
    at?: number;
}

/**
 * The slot's items as they are drawn, TOP to bottom: the highest order first, so order 1 ends on the composer; among
 * items of one order the oldest first, so the newest of a kind is drawn nearest the composer and order 1 still never moves; then
 * by key, so equal items keep one order on every render. A key seen twice keeps its first item.
 */
export function slotTopDown<T extends SlotPlace>(items: readonly T[]): T[] {
    const seen = new Set<string>();
    const once = items.filter((it) => (seen.has(it.key) ? false : (seen.add(it.key), true)));
    return once.sort((a, b) => b.order - a.order || (a.at ?? -Infinity) - (b.at ?? -Infinity) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
