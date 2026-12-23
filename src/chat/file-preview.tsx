// file-preview.tsx — the chat page's file overlay: the start of one file of a session's `/files/`, drawn over the page and dropped when it closes.

import { signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import type { CommandResult, FileListEntry, FilePreview, SessionKey } from "../session/session-host";
import { formatBytes } from "../resource/resource-model";
import { IconBack, IconClose, IconForward, IconRows } from "../sidebar/icons";
import { cursorTipOn } from "../sidebar/ui-kit";
import { extOf, renderFile } from "../sidebar/transcript/file-renderers";
import type { ChatStore } from "./chat-store";
import { OverlayShell } from "./overlay-shell";

/** Why an open overlay no longer shows its file: the next listing of its folder dropped the file or hid it from the model. */
export type PreviewGone = "gone" | "hidden";

/** The file the overlay is open for, or null. Only WHICH file: the bytes it read live in the overlay's own state and go with it. */
export interface OpenPreview { key: SessionKey; path: string; name: string; gone?: PreviewGone }

/** The file the overlay shows, or null (closed). Never holds the file's text, and is never written to a store of any kind. */
export const filePreviewOpen = signal<OpenPreview | null>(null);   // state: ui (which file the overlay is open for; the bytes are the component's own)

/** One file the overlay can step to: its shown path and the name its row shows. */
export interface PreviewStep { path: string; name: string }

/** The previewable files of the open file's folder, in the order the panel draws them; the panel supplies it. `more`: the
 *  folder's listing has pages not read, so there may be further files. */
export const previewSteps = signal<{ key: SessionKey; items: readonly PreviewStep[]; more?: boolean } | null>(null);   // state: ui (paths and names the overlay steps through; dropped on close, never file bytes)

/** Where `path` sits in `items` and what is on either side, or null when there is nothing to step: not listed, or alone. */
export function stepAround(items: readonly PreviewStep[], path: string): { at: number; total: number; prev?: PreviewStep; next?: PreviewStep } | null {
    const at = items.findIndex((s) => s.path === path);
    if (at < 0 || items.length < 2) return null;
    return { at, total: items.length, prev: items[at - 1], next: items[at + 1] };
}

/** The steps the open overlay offers now: none when closed, when its file is gone, or when the list is another session's. */
function openSteps(): (NonNullable<ReturnType<typeof stepAround>> & { more?: boolean }) | null {
    const open = filePreviewOpen.value, steps = previewSteps.value;
    if (!open || open.gone || steps?.key !== open.key) return null;
    const around = stepAround(steps.items, open.path);
    return around && { ...around, more: steps.more };
}

/** The fixed sentence for a file the next listing no longer offers. */
export const GONE_SENTENCE: Record<PreviewGone, string> = { gone: "This file is no longer listed.", hidden: "This file is hidden from the model now." };

/** Open the overlay for a file: replaces any file already open. @param name the file's name as the row shows it */
export function openFilePreview(key: SessionKey, path: string, name: string): void {
    const held = previewSteps.value;   // a list without this file is another folder's or session's
    if (held && (held.key !== key || !held.items.some((s) => s.path === path))) previewSteps.value = null;
    filePreviewOpen.value = { key, path, name };
}

/** Close the overlay; its answer is dropped with it. */
export function closeFilePreview(): void { filePreviewOpen.value = null; previewSteps.value = null; }

/**
 * Whether the listing still lets the overlay show `path`: `entry` is what the current listing of its folder shows there.
 * Called each time the folder's listing settles; a file that left the listing, or is hidden now, ends the overlay's text.
 * @param entry the entry the listing shows at the open path, or undefined when it shows none
 * @returns the reason the overlay must drop its text, or undefined to keep it
 */
export function goneAfterListing(entry: FileListEntry | undefined): PreviewGone | undefined {
    if (!entry) return "gone";
    return entry.hidden ? "hidden" : undefined;
}

/** Mark the open overlay as no longer showing its file, once; a listing that agrees with it changes nothing. */
export function noteListing(key: SessionKey, path: string, entry: FileListEntry | undefined): void {
    const cur = filePreviewOpen.value;
    if (!cur || cur.key !== key || cur.path !== path) return;
    const gone = goneAfterListing(entry);
    if (gone && cur.gone !== gone) filePreviewOpen.value = { ...cur, gone };
}

/** What the overlay holds of the file: only while it is open and only in the component. */
type Body = { s: "loading" } | { s: "refused"; message: string; id: string } | { s: "read"; data: FilePreview; id: string };

/** The raw half of the rendered/raw pill: angle brackets round a slash, in the stroke of the page's other 24-box icons. */
const IconCode = () => (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 5l-3 14" />
    </svg>
);

/** Where Left and Right already mean something: the arrows are left alone there. */
const OWN_ARROWS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="radiogroup"]';

/** Whether `el`, inside the overlay's body, is in something that scrolls sideways: Left and Right are its to scroll with. */
function scrollsSideways(el: Element | null): boolean {
    const body = el?.closest?.(".chat-overlay-body");
    for (let e = body ? el : null; e; e = e === body ? null : e.parentElement) {
        if (e.scrollWidth > e.clientWidth && /auto|scroll/.test(getComputedStyle(e).overflowX)) return true;
    }
    return false;
}

/** The text as numbered lines in monospace, the markup the panel's code blocks use; plain text only, never highlighted or parsed. */
function NumberedLines({ text }: { text: string }) {
    const lines = text.split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    return (
        <pre class="code numbered chat-preview-lines"><code class="hljs">
            {lines.map((l, i) => <span class="cline" key={i}><span class="lno">{i + 1}</span><span class="lcode">{l || " "}</span></span>)}
        </code></pre>
    );
}

/** The body of a read that succeeded: a rendered view when the registry draws one (with the rendered/raw switch in the bar), else the lines. */
function readBody(data: FilePreview, path: string, raw: boolean): { node: preact.ComponentChildren; rendered: boolean } {
    if (data.text === undefined) return { node: <p class="chat-preview-note">{`Not a text file, ${formatBytes(data.size)}`}</p>, rendered: false };
    const ext = extOf(path);
    const drawn = renderFile(ext, { form: "whole text", text: data.text, ext, cut: data.stopped });
    if (drawn && !raw) return { node: <div class="chat-preview-rendered">{drawn}</div>, rendered: true };
    return { node: <NumberedLines text={data.text} />, rendered: !!drawn };
}

/**
 * The file overlay: the open file's name at the left of the bar; previous, position and next (when its folder holds more than one
 * previewable file), then a rendered/raw switch (when a renderer draws the file) and Close at the right; and the body, which is one of loading, the runtime's refusal as plain text, the text (rendered or numbered lines), or
 * "Not a text file" with its size. A read that stopped at the runtime's bound says so in one line under the bar.
 *
 * What it read lives in this component's state alone: closing it, opening another file, or a listing that no longer offers the
 * file drops it, and an answer for a file no longer open is discarded. Nothing is written to storage, a cache or a log.
 *
 * @group chat
 * @gallery none needs a ChatStore over a host that answers files.preview; see the file-preview-demo entry
 */
export function FilePreviewOverlay({ store }: { store: ChatStore }) {
    const open = filePreviewOpen.value;
    const [body, setBody] = useState<Body>({ s: "loading" });   // state: ui (the answer for the open file; dropped on close, on another file and on a listing that drops the file)
    const [raw, setRaw] = useState(false);   // state: ui (rendered or raw; rendered first)
    const gen = useRef(0);   // state: plumbing (which open an answer belongs to: a late one for a closed or replaced file is dropped)
    const id = open ? `${open.key}\u0000${open.path}` : "";
    const gone = open?.gone ?? null;
    useEffect(() => {
        const mine = ++gen.current;
        setBody({ s: "loading" });   // the previous file's answer is dropped here, before the next one is asked for
        setRaw(false);
        if (!open || gone) return;
        void store.filePreview(open.key, open.path).then((r: CommandResult<"files.preview">) => {
            if (gen.current !== mine) return;
            setBody(r.ok ? { s: "read", data: r.data, id } : { s: "refused", message: r.error.message, id });
        });
        return () => { gen.current++; };
    }, [id, gone]);
    // Two phases: a row of the panel behind keeps focus and takes arrows itself, so those are taken on the way down; every
    // other key on the way up, after whatever handles it first.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            const around = openSteps();
            const target = e.target as Element | null;
            if (!around || target?.closest?.(OWN_ARROWS) || scrollsSideways(target)) return;
            e.preventDefault();
            e.stopPropagation();
            const to = e.key === "ArrowLeft" ? around.prev : around.next;
            // a held key is consumed but takes no step, so it asks for no file it only flashes past
            if (to && !e.repeat) openFilePreview(filePreviewOpen.value!.key, to.path, to.name);
        };
        const behind = (e: Event) => !!(e.target as Element | null)?.closest?.(".fp");
        const down = (e: KeyboardEvent) => { if (behind(e)) onKey(e); };
        const up = (e: KeyboardEvent) => { if (!behind(e)) onKey(e); };
        addEventListener("keydown", down, true);
        addEventListener("keydown", up);
        return () => { removeEventListener("keydown", down, true); removeEventListener("keydown", up); };
    }, []);
    const around = openSteps();
    if (!open) return null;
    const stepTo = (to: PreviewStep | undefined) => { if (to) openFilePreview(open.key, to.path, to.name); };
    // an answer is drawn only for the file it was asked for: the render that opens another file must not show the last one's text
    const shown = open.gone ? null : body.s !== "loading" && body.id !== id ? ({ s: "loading" } as Body) : body;
    const data = shown?.s === "read" ? shown.data : null;
    const view = data ? readBody(data, open.path, raw) : null;
    const cut = data?.stopped ? `Showing the first ${formatBytes(data.read)} of ${formatBytes(data.size)}` : null;
    return (
        <OverlayShell label={`File ${open.name}`} name={open.name} onClose={closeFilePreview} notice={cut}
            steps={around ? (
                <div class="chat-preview-steps">
                    <button class="hbtn" aria-label="Previous file" disabled={!around.prev} {...cursorTipOn("Previous file (←)")} onClick={() => stepTo(around.prev)}><IconBack /></button>
                    <span class="chat-preview-pos" style={{ minWidth: `${String(around.total).length * 2 + (around.more ? 5 : 4)}ch` }}>{`${around.at + 1} of ${around.total}${around.more ? "+" : ""}`}</span>
                    <button class="hbtn" aria-label="Next file" disabled={!around.next} {...cursorTipOn("Next file (→)")} onClick={() => stepTo(around.next)}><IconForward /></button>
                </div>
            ) : null}
            controls={<>
                {view?.rendered ? (
                    <div class="chat-seg chat-preview-seg" role="radiogroup" aria-label="View">
                        <button class={`chat-seg-opt${raw ? "" : " on"}`} role="radio" aria-checked={!raw} aria-label="Rendered view" {...cursorTipOn("Rendered view")} onClick={() => setRaw(false)}><IconRows /></button>
                        <button class={`chat-seg-opt${raw ? " on" : ""}`} role="radio" aria-checked={raw} aria-label="Raw text" {...cursorTipOn("Raw text")} onClick={() => setRaw(true)}><IconCode /></button>
                    </div>
                ) : around ? (
                    // the switch's room, held empty so previous and next do not move from one file to another
                    <div class="chat-seg chat-preview-segroom" aria-hidden="true"><span class="chat-seg-opt"><IconRows /></span><span class="chat-seg-opt"><IconCode /></span></div>
                ) : null}
                <button class="hbtn" aria-label="Close" {...cursorTipOn("Close (Esc)")} onClick={closeFilePreview}><IconClose /></button>
            </>}>
            {open.gone ? <p class="chat-preview-note" role="status">{GONE_SENTENCE[open.gone]}</p>
                : !shown || shown.s === "loading" ? <p class="chat-preview-note" role="status">Loading…</p>
                : shown.s === "refused" ? <p class="chat-preview-note" role="alert">{shown.message}</p>
                : view!.node}
        </OverlayShell>
    );
}
