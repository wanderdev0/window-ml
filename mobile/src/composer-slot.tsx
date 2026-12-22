// composer-slot.tsx — the phone's stack of items directly above the composer: the native half of the chat page's
// slot (src/chat/composer-slot.tsx), with the order shared (src/chat/slot-order.ts).

import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { slotTopDown, type SlotPlace } from "../../src/chat/slot-order";

/** One item the slot draws: its place (`SlotPlace`), whether it takes the full width (a row) or sits at the start
 *  (a chip), and what it draws. */
export interface NativeSlotItem extends SlotPlace {
    wide?: boolean;
    node: ReactNode;
}

/** The items above the composer, top to bottom in their fixed order (`slotTopDown`), order 1 on the box. Nothing
 *  while it holds nothing, so the composer sits where it always has. */
export function ComposerSlot({ items }: { items: readonly NativeSlotItem[] }) {
    if (!items.length) return null;
    return (
        <View style={s.slot}>
            {slotTopDown(items).map((it) => (
                <View key={it.key} style={it.wide ? s.wide : s.chip}>{it.node}</View>
            ))}
        </View>
    );
}

/** The composer slot's layout on the phone: a column above the box, a chip at its start, a row across its width. */
const s = StyleSheet.create({
    // The column directly above the box, order 1 at its bottom.
    slot: { gap: 6, marginBottom: 6 },
    // A chip, at the start of the row.
    chip: { alignSelf: "flex-start", maxWidth: "100%" },
    // A row across the slot's whole width.
    wide: { alignSelf: "stretch" },
});
