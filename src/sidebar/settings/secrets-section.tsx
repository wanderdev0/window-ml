// secrets-section.tsx — the Settings "Secrets" page: the names of the values registered as secret, an add and a remove.

// SECRET_HANDLES.md, "The scrub as built": a value registered here is replaced by [REDACTED:NAME] wherever it would reach a
// script or the model. The worker answers names and a count only (`SECRET_REGISTRY`, src/sw/sw-secret-registry.ts), so
// this page holds no value: the add dialog (add-secret-dialog.tsx) holds the one being entered while it is open.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { secretAsked } from "./secret-asked";
import { entryRefusal, NAME_IS_A_VALUE, REGISTRY_MAX_ENTRIES, type UnreadableRegistry, type UnreadableWhy } from "../../secret-registry";
import { cursorTipOn, cursorTipPlain } from "../ui-kit";
import { VisibleText } from "../visible-text";
import { visibleControlsLine } from "../../agent/security";
import { saysMade } from "../made";
import { AddSecretDialog } from "./add-secret-dialog";
import { RowHead, WarnCard } from "./settings-row";

/** What the worker's `SECRET_REGISTRY` answers (`RegistryView`, src/sw/sw-secret-registry.ts): names and a count, never a value, and what cannot be read. */
export interface SecretsView { names: string[]; count: number; encrypted?: true; plain?: true; unreadable?: UnreadableRegistry }

/** Why some stored secrets cannot be read and what helps, for each reason the warning's first sentence does not cover. */
const WHY_UNREAD: Partial<Record<UnreadableWhy, string>> = {
    "key-missing": "The encryption key is missing from this browser, so these values cannot be recovered. Enter each one again, or remove it.",
    damaged: "These values are damaged and cannot be recovered. Enter each one again, or remove it.",
    "key-not-given": "The browser did not provide the encryption key. Restart the browser and check here again before you remove anything: the values may still be readable.",
};
/** The storage key the entries live under, re-read on change. Defined as SECRET_REGISTRY_KEY in src/sw/sw-secret-registry.ts (worker code, not imported into this bundle). */
const SECRETS_STORAGE_KEY = "ml_secret_registry";

/**
 * Ask the worker for the registered names (`SECRET_REGISTRY`), applying an add or remove first when one is given.
 * @param payload `{}` to read, or `{ op, name, value? }` to change and read
 * @returns the view after, or `{ error }` when the worker refused, or null when it could not be asked
 */
function askSecrets(payload: Record<string, unknown>): Promise<{ view?: SecretsView; error?: string } | null> {
    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage({ type: "SECRET_REGISTRY", payload, ...saysMade() }, (res: { data?: SecretsView; error?: string } | undefined) => {
                void chrome.runtime.lastError;
                if (res?.data) resolve({ view: { ...res.data, names: res.data.names ?? [], count: res.data.count ?? 0 } });
                else resolve(res?.error ? { error: res.error } : null);
            });
        } catch { resolve(null); }
    });
}

/**
 * The page's body: the registered names with a remove each, the count against the cap, and the button that opens the add dialog. When the worker
 * says part of the store cannot be read, it says so and offers the repairs: enter a name again, or remove.
 * @gallery {"initial": {"names": ["GITHUB_TOKEN", "DB_PASSWORD"], "count": 2, "encrypted": true}}
 * @gallery the key is gone {"initial": {"names": [], "count": 2, "encrypted": true, "unreadable": {"names": ["GITHUB_TOKEN", "DB_PASSWORD"], "unnamed": 0, "whole": false, "why": ["key-missing"]}}}
 * @gallery the key was not given {"initial": {"names": [], "count": 2, "encrypted": true, "unreadable": {"names": ["GITHUB_TOKEN", "DB_PASSWORD"], "unnamed": 0, "whole": false, "why": ["key-not-given"]}}}
 * @gallery some unreadable {"initial": {"names": ["GITHUB_TOKEN", "DB_PASSWORD"], "count": 5, "plain": true, "unreadable": {"names": ["STRIPE_KEY"], "unnamed": 2, "whole": false}}}
 * @gallery whole list unreadable {"initial": {"names": [], "count": 0, "unreadable": {"names": [], "unnamed": 0, "whole": true}}}
 * @gallery-flow the add dialog tests/gallery-flows/SecretsSectionBody.mjs {"initial": {"names": ["GITHUB_TOKEN", "DB_PASSWORD"], "count": 2, "encrypted": true}}
 * @gallery-flow the add dialog, adding tests/gallery-flows/SecretsSectionBody.mjs {"initial": {"names": ["GITHUB_TOKEN"], "count": 1, "encrypted": true}}
 * @gallery-flow the add dialog, refused tests/gallery-flows/SecretsSectionBody.mjs {"initial": {"names": ["GITHUB_TOKEN"], "count": 1, "encrypted": true}}
 * @group settings
 * @param initial the view to draw without asking the worker (the gallery's); absent asks it
 */
export function SecretsSectionBody({ initial }: { initial?: SecretsView }) {
    const [view, setView] = useState<SecretsView | null>(initial ?? null);
    // A refused change to show on the page: what the worker said, and the name when it was an add whose dialog had closed
    // ("" where the refusal is about the name itself, which is then not kept).
    const [err, setErr] = useState<{ text: string; added?: string } | null>(null);
    // The open add dialog and the name it starts with; `id` makes each opening a new one.
    const [adding, setAdding] = useState<{ name: string; id: number } | null>(null);
    const openings = useRef(0);   // state: ui — how many times the dialog was opened
    const opener = useRef<HTMLElement | null>(null);   // state: ui — the button the dialog was last opened from
    const addButton = useRef<HTMLButtonElement>(null);
    const [failed, setFailed] = useState(false);
    // The `unreadable` the "Remove for good?" question was asked about: any newer answer closes the question.
    const [asking, setAsking] = useState<UnreadableRegistry | null>(null);
    useEffect(() => {
        if (initial) return;
        const read = (): void => { void askSecrets({}).then((r) => { if (r?.view) setView(r.view); else setFailed(true); }); };
        read();
        const onChange = (changes: Record<string, unknown>, area?: string) => { if (area === "local" && SECRETS_STORAGE_KEY in changes) read(); };
        try { chrome.storage.onChanged.addListener(onChange); } catch { /* not an extension page */ }
        return () => { try { chrome.storage.onChanged.removeListener(onChange); } catch { /* ignore */ } };
    }, []);
    // A redaction pill's click (RedactedMark) names the secret it was for: scroll to its row, or say the name is gone. Read
    // once the names are known, then cleared, so a later visit to Secrets says nothing about it.
    const asked = secretAsked.value;
    const [gone, setGone] = useState<string | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!asked || !view) return;
        secretAsked.value = null;
        // An unreadable entry is still there; with the whole list or a nameless entry unreadable, the name may be too.
        const u = view.unreadable;
        if (!view.names.includes(asked) && !u?.names.includes(asked)) { setGone(u?.whole || u?.unnamed ? null : asked); return; }
        setGone(null);
        const row = listRef.current?.querySelector(`[data-secret-name="${CSS.escape(asked)}"]`);
        row?.scrollIntoView?.({ block: "center" });
        row?.classList.add("set-marked");   // its outline fades out by itself (sidebar.css)
    }, [asked, view]);
    // With the whole list unreadable there is nothing to add to: an open dialog closes.
    useLayoutEffect(() => { if (view?.unreadable?.whole) setAdding(null); }, [view]);
    // A closed dialog puts the focus back on what opened it, or on "Add secret" when that button has gone. It waits a task, so
    // a press outside the card has moved the focus first: what the person focused since keeps it.
    useLayoutEffect(() => {
        if (adding || !opener.current) return;
        const from = opener.current;
        const timer = setTimeout(() => {
            const add = addButton.current;
            if (!add) return;
            const at = (add.getRootNode() as Document | ShadowRoot).activeElement;
            if (at && at !== add.ownerDocument.body) return;
            (from.isConnected ? from : add).focus();
        }, 0);
        return () => clearTimeout(timer);
    }, [adding]);
    if (!view) return failed ? <WarnCard tone="red" title="Problem: this page could not load" role="alert">The stored secrets could not be read. Reload the extension.</WarnCard> : <div class="set-hint">Reading…</div>;
    const bad = view.unreadable;
    const send = (payload: Record<string, unknown>): void => {
        void askSecrets(payload).then((r) => {
            if (r?.view) { setView(r.view); setErr(null); }
            else setErr({ text: r?.error ?? "The extension could not be reached." });
        });
    };
    const refusalOf = (name: string, value: string): string | null => {
        // Every stored entry, as the worker counts them: an unreadable name is replaced, a nameless one takes a place.
        const known = [...new Set([...view.names, ...(bad?.names ?? [])])];
        const stored = Array.from({ length: Math.max(view.count, known.length) }, (_, i) => ({ name: known[i] ?? "", value: "" }));
        return entryRefusal(stored, { name, value });
    };
    const add = (name: string, value: string) => askSecrets({ op: "add", name, value }).then((r) => {
        if (r?.view) { setView(r.view); setErr(null); }
        return r;
    });
    const openAdd = (name: string, from: EventTarget | null): void => {
        opener.current = from as HTMLElement | null;
        setAdding({ name, id: ++openings.current });
    };
    const enterAgain = (n: string, from: EventTarget | null): void => {
        setErr(null);
        openAdd(n, from);
    };
    // Dropping what has no name asks once more, under the row: the button is gone while the question stands.
    const confirming = bad !== undefined && asking === bad;
    const dropButton = (label: string) => confirming ? null : <button class="test-btn" onClick={() => setAsking(bad ?? null)}>{label}</button>;
    const question = confirming ? (
        <WarnCard tone="amber" title="Warning: this cannot be undone" class="pol-confirm" actions={<>
            <button class="test-btn" onClick={() => { setAsking(null); send({ op: "drop-unreadable" }); }}>Remove</button>
            <button class="test-btn" onClick={() => setAsking(null)}>Cancel</button>
        </>}>Remove for good? {bad?.unnamed === 1 && !bad.whole ? "It" : "They"} cannot be brought back.</WarnCard>
    ) : null;
    const refusal = err ? (
        <WarnCard tone="red" title={err.added !== undefined ? "Problem: this secret was not added" : "Problem: removing failed"} class="secrets-err" role="alert">
            {err.added ? <><code><VisibleText text={err.added} line /></code>: </> : null}<VisibleText text={err.text} />
        </WarnCard>
    ) : null;
    return (
        <>
            {bad ? <WarnCard tone="red" title={bad.whole ? "Problem: no secret can be read" : "Problem: some secrets cannot be read"} class="secrets-unreadable" role="alert" note={view.plain && !bad.whole
                ? <div class="secrets-why">Your other secrets are not encrypted yet. They will be once you enter again or remove each one that cannot be read.</div> : null}>
                {bad.whole ? "The" : "Some"} stored secrets cannot be read. Until you fix this, messages checked for secrets are refused and tool results are withheld.
                {(bad.why ?? []).map((w) => (WHY_UNREAD[w] ? <div key={w} class="secrets-why">{WHY_UNREAD[w]}</div> : null))}
            </WarnCard> : null}
            <div class="set-note">The secret registry: values registered here are replaced by <code>[REDACTED:NAME]</code> wherever they would reach a script or the model, so a password or token you register is not shown to either. Only the names are shown on this page. {view.encrypted
                ? "The values are stored on this computer only, encrypted, never synced or backed up. A program that can read this browser's profile folder can still decrypt them."
                : "The values are stored on this computer only, never synced or backed up."}</div>
            {refusal}
            {gone ? <div class="set-hint secrets-gone">No secret is named <code>{gone}</code> now; it was removed after this run.</div> : null}
            {bad?.whole ? (
                <div class="pol-row secrets-whole">
                    <WarnCard tone="amber" title="Warning: the list cannot be read">{bad.why?.includes("newer")
                        ? "A newer version of the extension may have written these. Update the extension to keep them, or remove them all and enter them again."
                        : "The stored list of secrets is in a form this version does not know. A newer version may have written it: update the extension to keep them, or remove them all and enter them again."}</WarnCard>
                    {dropButton("Remove all")}
                    {question}
                </div>
            ) : (
                <>
                    <div class="set-hint secrets-count">{view.count} of {REGISTRY_MAX_ENTRIES} secrets registered.</div>
                    {view.names.length || bad ? (
                        <div class="pol-rows" ref={listRef}>
                            {view.names.map((n) => (
                                <div class="pol-row secrets-row" key={n} data-secret-name={n}>
                                    <RowHead name={<code><VisibleText text={n} line /></code>}
                                        actions={<button class="perm-x" aria-label={visibleControlsLine(`Remove the secret ${n}`)} {...cursorTipPlain(visibleControlsLine(`Remove the secret ${n}`))} onClick={() => { send({ op: "remove", name: n }); }}>✕</button>} />
                                </div>
                            ))}
                            {bad?.names.map((n) => (
                                <div class="pol-row secrets-row secrets-bad" key={`bad:${n}`} data-secret-name={n}>
                                    <RowHead name={<code><VisibleText text={n} line /></code>} actions={<>
                                        {bad.why?.includes("key-not-given") ? null : <button class="test-btn" onClick={(e) => enterAgain(n, e.currentTarget)}>Enter again</button>}
                                        <button class="test-btn" onClick={() => { send({ op: "remove", name: n }); }}>Remove</button>
                                    </>} chips={<span class="pol-tag row-chip-warn">Cannot be read</span>} />
                                </div>
                            ))}
                            {bad?.unnamed ? (
                                <div class="pol-row secrets-unnamed">
                                    <RowHead name={<>{bad.unnamed} more {bad.unnamed === 1 ? "has" : "have"} no readable name.</>}
                                        actions={dropButton(bad.unnamed === 1 ? "Remove it" : "Remove them")} />
                                    {question}
                                </div>
                            ) : null}
                        </div>
                    ) : <div class="set-hint">No secret registered.</div>}
                    <div class="pol-add"><button type="button" class="test-btn secrets-add" ref={addButton} onClick={(e) => openAdd("", e.currentTarget)}>Add secret</button></div>
                </>
            )}
            {adding && !bad?.whole ? <AddSecretDialog key={adding.id} startName={adding.name} refusal={refusalOf} add={add}
                onLateRefusal={(name, why) => setErr({ text: why, added: why === NAME_IS_A_VALUE ? "" : name })} onClose={() => setAdding(null)} /> : null}
        </>
    );
}
