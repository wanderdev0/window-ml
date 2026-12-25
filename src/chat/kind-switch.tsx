// kind-switch.tsx — AGENT OR CHAT, as a two-way switch at the top of the start page: it decides what the rest of the
// page offers. Drawn only where both can be started (start-page.tsx).

import { IconAgent, IconChat } from "../sidebar/icons";
import type { StartKind } from "./new-session";

/** Each kind's word and glyph. The glyph tells the pair apart at a glance, and the same two marks are drawn wherever
 *  the kinds appear (the phone app's tabs too), so the pair means one thing across the product. */
const KINDS: Record<StartKind, { label: string; icon: () => preact.JSX.Element }> = {
    agent: { label: "Agent", icon: IconAgent },
    chat: { label: "Chat", icon: IconChat },
};

/**
 * The two-way Agent | Chat switch of the start page.
 * @group chat page, controls
 * @gallery {"value": "agent"}
 * @gallery chat {"value": "chat"}
 */
export function KindSwitch({ value, onChange }: { value: StartKind; onChange: (k: StartKind) => void }) {
    return (
        <div class="chat-seg chat-start-kind" role="radiogroup" aria-label="Kind">
            {(["agent", "chat"] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={value === k} class={`chat-seg-opt${value === k ? " on" : ""}`} onClick={() => onChange(k)}>
                    <span class="chat-start-kind-icon" aria-hidden="true">{KINDS[k].icon()}</span>{KINDS[k].label}
                </button>
            ))}
        </div>
    );
}
