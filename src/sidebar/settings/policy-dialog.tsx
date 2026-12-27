// policy-dialog.tsx — the dialogs of Settings → Policies: a policy added or edited, and a hiding rule added.

// What a form holds starts from the values its caller gives and changes only by the person's input; nothing here reads a
// message. A refusal is shown in the card with what was typed kept.

import { useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { Dialog } from "../dialog";
import { VisibleText } from "../visible-text";
import { WarnCard } from "./settings-row";

/** What the policy form holds: what the policy does, what it applies to, its label and its rule. */
export interface PolicyValues { effect: "allow" | "deny" | "ask"; consumer: string; label: string; source: string }
/** What the hiding-rule form holds: what the rule does and the path or pattern it names. */
export interface HideRuleValues { effect: "hide" | "show"; pattern: string }

/** The consumers the add form offers, and what each is called. */
const CONSUMERS: [string, string][] = [["fetch", "fetches"], ["sh", "shell calls"], ["setting", "setting changes"], ["page", "page tools"]];
/** The name of a consumer an existing rule may have and the add form does not offer: a rule about attached files is one session's. */
const EDIT_ONLY: Record<string, string> = { "files-edit": "deleting attached files" };

/**
 * A dialog's confirming button. It answers a pointer only when the press began on it, so a press begun before the dialog
 * was drawn, or the second click of a double click on whatever opened it, does nothing; and a key held down presses it
 * no further.
 */
function ConfirmButton({ label, onConfirm }: { label: string; onConfirm: () => void }) {
    const pressed = useRef(false);
    return (
        <button type="button" class="btn primary"
            onPointerDown={() => { pressed.current = true; }}
            onKeyDown={(e) => { if (e.repeat) e.preventDefault(); }}
            onClick={(e) => {
                const began = pressed.current;
                pressed.current = false;
                // A click a key made counts no presses (detail 0).
                if (e.detail === 0 || (began && e.detail === 1)) onConfirm();
            }}>{label}</button>
    );
}

/** The card's foot and, above it, the refusal the last try met. */
function FormEnd({ error, errorTitle, confirm, onConfirm, onClose }: { error?: string; errorTitle: string; confirm: string; onConfirm: () => void; onClose: () => void }) {
    return (
        <>
            {error ? <WarnCard tone="red" title={errorTitle} role="alert" class="pol-refused"><VisibleText text={error} /></WarnCard> : null}
            <div class="chat-dialog-actions">
                <button type="button" class="btn" onClick={onClose}>Cancel</button>
                <ConfirmButton label={confirm} onConfirm={onConfirm} />
            </div>
        </>
    );
}

/** One labelled control of a dialog. */
const Field = ({ label, children }: { label: string; children: ComponentChildren }) => <label class="pol-field"><span>{label}</span>{children}</label>;

/**
 * The fields of a policy, for adding one or editing one, with their Cancel and confirming buttons. The rule is a text
 * box, so what it holds is drawn as text, whole, and scrolls when it is long.
 * @group settings
 * @gallery add {"title": "Add policy", "confirm": "Add", "errorTitle": "Problem: this policy was not added", "initial": {"effect": "allow", "consumer": "fetch", "label": "", "source": "(c) => c.kind === \"fetch\" && c.host === \"example.com\""}}
 * @gallery refused {"title": "Add policy", "confirm": "Add", "errorTitle": "Problem: this policy was not added", "error": "a policy needs an effect (allow, deny or ask), a label and its code", "initial": {"effect": "deny", "consumer": "fetch", "label": "", "source": "(c) => c.kind === \"fetch\" && c.host === \"docs.python.org\""}}
 * @gallery edit {"title": "Edit policy", "confirm": "Save", "errorTitle": "", "fixedConsumer": true, "initial": {"effect": "ask", "consumer": "sh", "label": "ask before any rm", "source": "(c) => c.argv[0] === \"rm\""}}
 * @param title the heading
 * @param confirm the confirming button's word
 * @param initial what the fields start with
 * @param fixedConsumer what it applies to cannot be changed (an edit)
 * @param error why the last try was refused
 * @param errorTitle the refusal card's title
 */
export function PolicyForm({ title, confirm, initial, fixedConsumer, error, errorTitle, onSubmit, onClose }: { title: string; confirm: string; initial: PolicyValues; fixedConsumer?: boolean; error?: string; errorTitle: string; onSubmit: (v: PolicyValues) => void; onClose: () => void }) {
    const [v, setV] = useState(initial);
    const set = (patch: Partial<PolicyValues>): void => setV((was) => ({ ...was, ...patch }));
    const consumers: [string, string][] = CONSUMERS.some(([c]) => c === v.consumer) ? CONSUMERS : [...CONSUMERS, [v.consumer, EDIT_ONLY[v.consumer] ?? v.consumer]];
    return (
        <div class="pol-form">
            <h2 id="pol-form-title">{title}</h2>
            <div class="pol-fields">
                <div class="pol-pair">
                    <Field label="What it does">
                        <select value={v.effect} onChange={(e: any) => set({ effect: e.target.value === "deny" || e.target.value === "ask" ? e.target.value : "allow" })}>
                            <option value="allow">allows</option>
                            {v.consumer !== "files-edit" || v.effect === "ask" ? <option value="ask" disabled={v.consumer === "files-edit"}>asks</option> : null}
                            <option value="deny">refuses</option>
                        </select>
                    </Field>
                    <Field label="Applies to">
                        <select value={v.consumer} disabled={fixedConsumer} onChange={(e: any) => set({ consumer: e.target.value })}>
                            {consumers.map(([c, name]) => <option key={c} value={c}>{name}</option>)}
                        </select>
                    </Field>
                </div>
                <Field label="Label"><input type="text" value={v.label} onInput={(e: any) => set({ label: e.target.value })} /></Field>
                <Field label="Rule"><textarea rows={3} spellcheck={false} value={v.source} onInput={(e: any) => set({ source: e.target.value })} /></Field>
            </div>
            <FormEnd error={error} errorTitle={errorTitle} confirm={confirm} onConfirm={() => onSubmit(v)} onClose={onClose} />
        </div>
    );
}

/**
 * The fields of a hiding rule for every session. The pattern wraps, so a long path is read whole; it holds one line.
 * @group settings
 * @gallery add {}
 * @gallery refused {"error": "a hiding rule needs a path or a pattern"}
 * @param error why the last try was refused
 */
export function HideRuleForm({ error, onSubmit, onClose }: { error?: string; onSubmit: (v: HideRuleValues) => void; onClose: () => void }) {
    const [effect, setEffect] = useState<HideRuleValues["effect"]>("hide");
    const [pattern, setPattern] = useState("");
    return (
        <div class="pol-form">
            <h2 id="pol-form-title">Add hiding rule for every session</h2>
            <div class="pol-fields">
                <Field label="What it does">
                    <select value={effect} onChange={(e: any) => setEffect(e.target.value === "show" ? "show" : "hide")}>
                        <option value="hide">hide</option>
                        <option value="show">show</option>
                    </select>
                </Field>
                <Field label="Path or pattern">
                    <textarea class="pol-path" rows={1} spellcheck={false} placeholder="/Users/me/proj/secrets/key-* or /files/agent/.env.local" value={pattern}
                        onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
                        onInput={(e: any) => { const one = e.target.value.replace(/[\r\n]+/g, ""); e.target.value = one; setPattern(one); }} />
                </Field>
            </div>
            <FormEnd error={error} errorTitle="Problem: this rule was not added" confirm="Add" onConfirm={() => onSubmit({ effect, pattern })} onClose={onClose} />
        </div>
    );
}

/**
 * {@link PolicyForm} as a modal card. Focus starts on the card, never on a button.
 * @group settings
 * @gallery none Draws its card into a host outside its own tile: see `PolicyForm` for the fields.
 */
export function PolicyDialog(props: Parameters<typeof PolicyForm>[0]) {
    return <Dialog onClose={props.onClose} labelledBy="pol-form-title" wide><PolicyForm {...props} /></Dialog>;
}

/**
 * {@link HideRuleForm} as a modal card. Focus starts on the card, never on a button.
 * @group settings
 * @gallery none Draws its card into a host outside its own tile: see `HideRuleForm` for the fields.
 */
export function HideRuleDialog(props: Parameters<typeof HideRuleForm>[0]) {
    return <Dialog onClose={props.onClose} labelledBy="pol-form-title"><HideRuleForm {...props} /></Dialog>;
}
