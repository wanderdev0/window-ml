// composer-slot.tsx — the stack of items directly above the composer, in their fixed order (`slot-order.ts`).

import type { ComponentChildren } from "preact";
import { slotTopDown, type SlotPlace } from "./slot-order";

/** One item the composer slot draws: its place (`SlotPlace`), whether it takes the slot's full width (a row) or
 *  sits at its start (a chip), and what it draws. */
export interface SlotItem extends SlotPlace {
    wide?: boolean;
    node: ComponentChildren;
}

/**
 * THE ROW STACK ABOVE THE COMPOSER: chips and full-width rows that belong to what the person is about to send, each in
 * its kind's fixed place (`SLOT_ORDER`), order 1 on the box and the rest above it. A new item grows the slot upward,
 * so nothing nearer the composer moves. It draws nothing while it holds nothing.
 *
 * @group chat
 * @gallery rows only, as at desktop width with the chip beside send {"items":[{"key":"held-a","order":2,"at":1,"wide":true,"node":{"$h":["div",{},"A held send"]}}]}
 * @gallery a chip {"items":[{"key":"page","order":1,"node":{"$h":["span",{"class":"chat-pagepick"},"page: none ▾"]}}]}
 * @gallery a chip and two rows {"items":[{"key":"page","order":1,"node":{"$h":["span",{"class":"chat-pagepick"},"page: none ▾"]}},{"key":"held-b","order":2,"at":2,"wide":true,"node":{"$h":["div",{},"Newer held send, nearest the chip"]}},{"key":"held-a","order":2,"at":1,"wide":true,"node":{"$h":["div",{},"Older held send, on top"]}}]}
 */
export function ComposerSlot({ items }: { items: readonly SlotItem[] }) {
    if (!items.length) return null;
    return (
        <div class="composer-slot">
            {slotTopDown(items).map((it) => (
                <div key={it.key} class={`composer-slot-item${it.wide ? " wide" : ""}`} data-slot-order={it.order}>{it.node}</div>
            ))}
        </div>
    );
}
