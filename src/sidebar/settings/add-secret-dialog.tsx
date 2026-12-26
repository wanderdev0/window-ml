// add-secret-dialog.tsx — the dialog that adds a value to the secret registry: a name, the value, and what the add said.

// The value lives in this component's state and its input, and leaves once, in the `add` message (SECRET_HANDLES.md). Every
// way of closing empties the field first. Closing does not cancel an add that is running: a refusal that arrives afterwards
// goes to the page, with the name and no value.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Dialog } from "../dialog";
import { SecretInput } from "../secret-input";
import { VisibleText } from "../visible-text";
import { WarnCard } from "./settings-row";

/**
 * The "Add secret" dialog. Add is checked by `refusal` first and sends through `add`; a success closes the dialog, and a
 * refusal is shown in it with both fields as they were, the value hidden. Enter in either field adds.
 *
 * @group settings
 * @gallery none Draws its card outside its own tile: see it opened in SecretsSectionBody's flow (`tests/gallery-flows/SecretsSectionBody.mjs`).
 * @param startName the name to fill in; with one, the value field takes the focus
 * @param refusal why the form's own check refuses an entry, or null
 * @param add sends the entry to the worker; null when it could not be asked
 * @param onLateRefusal told of an add refused after the dialog closed
 * @param onClose takes the dialog away. Only the first render's is called by Escape, so it must read nothing that changes.
 */
export function AddSecretDialog({ startName, refusal, add, onLateRefusal, onClose }: {
    startName: string;
    refusal: (name: string, value: string) => string | null;
    add: (name: string, value: string) => Promise<{ view?: unknown; error?: string } | null>;
    onLateRefusal: (name: string, why: string) => void;
    onClose: () => void;
}) {
    const [name, setName] = useState(startName);
    const [value, setValue] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [hides, setHides] = useState(0);   // how many times Add was pressed: each one hides a shown value
    const running = useRef(false);   // state: ui — an add is out, read before the next render
    const open = useRef(true);   // state: ui — false once closed, so a late answer goes to the page
    const body = useRef<HTMLDivElement>(null);
    // The input is emptied directly: it is taken off the page before a render could empty it.
    const empty = (): void => {
        open.current = false;
        const field = body.current?.querySelector<HTMLInputElement>(".secrets-value");
        if (field) field.value = "";
        setValue("");
    };
    const close = (): void => { empty(); onClose(); };
    useLayoutEffect(() => empty, []);
    const initialFocus = useMemo(() => ({
        get current(): HTMLElement | null { return body.current?.querySelector<HTMLElement>(startName ? ".secrets-value" : ".secrets-name") ?? null; },
    }), []);
    const submit = (): void => {
        if (running.current) return;
        setHides((n) => n + 1);
        const why = refusal(name, value);
        if (why) { setError(why); return; }
        running.current = true;
        setBusy(true);
        setError(null);
        const sentName = name;
        void add(sentName, value).then((r) => {
            const failed = r?.view ? null : r?.error ?? "The extension could not be reached.";
            if (!open.current) { if (failed) onLateRefusal(sentName, failed); return; }
            if (!failed) { close(); return; }
            running.current = false;
            setBusy(false);
            setError(failed);
        });
    };
    // There is no <form>, so Enter is taken here: a person's own press, not a held key or an input method's.
    const onKeyDown = (e: KeyboardEvent): void => {
        if (e.key !== "Enter" || !e.isTrusted || e.repeat || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        submit();
    };
    // `autocomplete="off"` on both fields: the value belongs to another service, so neither a generated nor a saved password fits.
    return (
        <Dialog onClose={close} labelledBy="add-secret-h" describedBy="add-secret-p" initialFocus={initialFocus}>
            <div ref={body}>
                <h2 id="add-secret-h">Add secret</h2>
                <p id="add-secret-p">The name is A-Z, 0-9 and _, up to 40 characters; a name already registered is replaced.</p>
                <div class="chat-dialog-form">
                    <div>
                        <label class="chat-dialog-label" for="add-secret-name">Name</label>
                        <input type="text" id="add-secret-name" class="chat-dialog-field secrets-name" placeholder="GITHUB_TOKEN" autocomplete="off" spellcheck={false}
                            value={name} onInput={(e: any) => setName(e.target.value)} onKeyDown={onKeyDown} />
                    </div>
                    <div>
                        <label class="chat-dialog-label" for="add-secret-value">Value</label>
                        <SecretInput id="add-secret-value" class="chat-dialog-field secrets-value" placeholder="value" autocomplete="off" spellcheck={false}
                            value={value} onInput={(e: any) => setValue(e.target.value)} onKeyDown={onKeyDown} hides={hides} />
                    </div>
                    {error ? <WarnCard tone="red" title="Problem: this secret was not added" class="secrets-err" role="alert"><VisibleText text={error} /></WarnCard> : null}
                </div>
                <div class="chat-dialog-actions">
                    {busy ? <span class="cspin" role="status" aria-label="Adding" /> : null}
                    <button type="button" class="btn" onClick={close}>Cancel</button>
                    <button type="button" class="btn primary" disabled={busy} onClick={submit}>Add</button>
                </div>
            </div>
        </Dialog>
    );
}
