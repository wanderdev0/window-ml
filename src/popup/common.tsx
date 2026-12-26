// common.tsx — what every part of the popup draws with: the message to the worker, the one status line and where it shows, a collapsible, a button with the panel's tooltip.

import type { ComponentChildren } from "preact";
import { signal } from "@preact/signals";
import { WarnCard } from "../sidebar/settings/settings-row";
import { IconCheck, IconCopy } from "../sidebar/icons";
import { useCopy } from "../sidebar/copy-hash";
import { cursorTipOn } from "../sidebar/ui-kit";

/** A worker's reply as the popup reads it: `data`, or `error` (the runtime's `lastError` is folded into it). */
export interface Reply<T> { data?: T; error?: string }

/**
 * Ask the worker, and never reject: a `lastError` and a thrown send both come back as `error`.
 * @param type the message's type
 * @param payload its payload, if it takes one
 * @returns the reply
 */
export function send<T = unknown>(type: string, payload?: unknown): Promise<Reply<T>> {
    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage({ type, ...(payload === undefined ? {} : { payload }) }, (res: Reply<T> | undefined) => {
                const failed = chrome.runtime.lastError?.message;
                resolve(failed !== undefined ? { error: failed } : res ?? {});
            });
        } catch (e: any) { resolve({ error: String(e?.message || e) }); }
    });
}

/** Where the line for what an action did is drawn: under the block whose control was used. */
export type StatusAt = "head" | "manage" | "conn" | "sheets" | "incognito" | "host" | "perms";

/** What the last action did. With a `title` it is drawn as a warning card; `address` gets a line of its own with a copy button, `note` sits under it. */
export interface Status { at: StatusAt; kind: "ok" | "err" | "warn" | "busy"; text: string; title?: string; address?: string; note?: string }

/** The one status line, wherever it was last said: a new one replaces it. */
export const status = signal<Status | null>(null);   // state: ui

/** Say what an action did. */
export const say = (at: StatusAt, kind: Status["kind"], text: string, more?: { title?: string; address?: string; note?: string }): void => {
    status.value = { at, kind, text, ...more };
};

/** An address to open by hand, with a button that copies it. */
function Address({ address }: { address: string }) {
    const { copied, copy } = useCopy();
    return (
        <div class="pm-addr">
            <code>{address}</code>
            <button type="button" class="icon-btn" aria-label={copied ? "Copied" : "Copy the address"} {...cursorTipOn("Copy the address")} onClick={() => copy(address)}>
                {copied ? <IconCheck /> : <IconCopy />}
            </button>
        </div>
    );
}

/**
 * A status slot under a block: empty until an action says something there.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 */
export function StatusLine({ at }: { at: StatusAt }) {
    const s = status.value?.at === at ? status.value : null;
    return (
        <div class={`pm-status${s ? (s.title ? " carded" : ` ${s.kind}`) : ""}`} data-status={at} data-kind={s?.kind} role="status">
            {!s ? null : s.title
                ? <WarnCard tone={s.kind === "err" ? "red" : "amber"} title={s.title} note={s.note}><span class="pm-msg">{s.text}</span>{s.address ? <Address address={s.address} /> : null}</WarnCard>
                : s.text}
        </div>
    );
}

/**
 * A block that eases open and shut; shut, nothing in it can be reached.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 */
export function Collapse({ open, children, id }: { open: boolean; children: ComponentChildren; id?: string }) {
    return <div id={id} class={`coll${open ? "" : " shut"}`} inert={!open}><div>{children}</div></div>;
}

/**
 * A link-like button inside a sentence, with the panel's tooltip when given one.
 * @group popup
 * @gallery none drawn with popup.html's own styles from the popup's signals; screenshot the built popup.
 */
export function LinkButton({ id, tip, onClick, children }: { id?: string; tip?: string; onClick: () => void; children: ComponentChildren }) {
    return <button type="button" id={id} class="st-link" {...(tip ? cursorTipOn(tip) : {})} onClick={onClick}>{children}</button>;
}

/** An arrow out of a box: this opens somewhere else. */
export const IconOpens = () => (
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" /></svg>
);
