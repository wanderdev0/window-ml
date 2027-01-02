// settings-row.tsx — the two pieces every stored entry on a Settings page is drawn with: its header (the name on its own line with the buttons at the top right, the chips under it) and the warning card inside it.

import { toChildArray, type ComponentChildren } from "preact";
import { IconWarn } from "../icons";

/** What each effect's chip says, and which of the three tones it takes. */
const EFFECT_CHIP = { allow: ["allows", "allow"], ask: ["asks", "ask"], deny: ["refuses", "deny"], hide: ["hides", "deny"], show: ["shows", "allow"] } as const;

/**
 * The chip saying what a policy or a hiding rule does ("allows", "asks", "refuses", "hides", "shows"), in its tone.
 * @group settings
 * @gallery refuses {"effect": "deny"}
 */
export function EffectChip({ effect, ended }: { effect: keyof typeof EFFECT_CHIP; /** it does so no longer: the word stays, grey */ ended?: boolean }) {
    const [word, tone] = EFFECT_CHIP[effect];
    return <span class={`pol-effect pol-${ended ? "past" : tone}`}>{word}</span>;
}

/**
 * The top of a stored entry's row: the name on a line of its own that wraps, the buttons fixed at its top right so a long
 * name never moves them, and the chips together on the line below.
 * @group settings
 * @gallery {"name": "node scripts/a-very-long-generator-name/with/many/folders/gen.mjs", "chips": [{"$h": ["span", {"class": "pol-effect pol-deny"}, "Applies under the sandbox only"]}, {"$h": ["span", {"class": "pol-tag"}, "proposed by the model"]}], "actions": {"$h": ["button", {"class": "perm-x"}, "✕"]}}
 * @param name what the entry is called; outside text comes already marked (`VisibleText`)
 * @param actions its buttons
 * @param chips its chips; with none, no chip line is drawn
 */
export function RowHead({ name, actions, chips }: { name: ComponentChildren; actions?: ComponentChildren; chips?: ComponentChildren }) {
    return (
        <>
            <div class="row-head">
                <span class="pol-label row-name">{name}</span>
                {actions ? <div class="row-actions">{actions}</div> : null}
            </div>
            {toChildArray(chips).length ? <div class="row-chips">{chips}</div> : null}
        </>
    );
}

/**
 * A warning inside a Settings row: a tinted card under a short title, whose first word ("Problem" or "Warning") tells red
 * from amber without the colour.
 * @group settings
 * @gallery amber {"tone": "amber", "title": "Warning: this cannot be undone", "children": "Remove for good? It cannot be brought back.", "actions": {"$h": ["button", {"class": "test-btn"}, "Remove"]}}
 * @gallery red {"tone": "red", "title": "Problem: this policy is broken", "children": "Broken: unknown member c.kind. It decides nothing until fixed."}
 * @param tone red for what is wrong now, amber for what to watch
 * @param title the short title
 * @param children the sentences; each `WarnCard` body is one block
 * @param note a second, grey block under the first
 * @param actions buttons drawn inside the card
 * @param class extra classes on the card
 * @param role `alert` for a card that appears while the person is on the page, so a screen reader says it at once
 */
export function WarnCard({ tone, title, children, note, actions, class: cls = "", role }: { tone: "red" | "amber"; title: string; children: ComponentChildren; note?: ComponentChildren; actions?: ComponentChildren; class?: string; role?: "alert" }) {
    return (
        <div class={`warn-card warn-card-${tone}${cls ? ` ${cls}` : ""}`} role={role}>
            <div class="warn-head"><IconWarn /><span class="warn-title">{title}</span></div>
            <div class="warn-body">{children}</div>
            {note ? <div class="warn-body warn-note">{note}</div> : null}
            {actions ? <div class="pol-actions">{actions}</div> : null}
        </div>
    );
}
