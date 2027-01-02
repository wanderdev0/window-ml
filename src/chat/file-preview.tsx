// file-preview.tsx — the chat page's file overlay: the start of one file of a session's `/files/`, drawn over the page and dropped when it closes.

import { signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import type { CommandResult, FileListEntry, FilePreview, SessionKey, SheetPreview } from "../session/session-host";
import { formatBytes } from "../resource/resource-model";
import { IconBack, IconClose, IconForward, IconRows } from "../sidebar/icons";
import { cursorTipOn } from "../sidebar/ui-kit";
import { extOf, renderFile } from "../sidebar/transcript/file-renderers";
import { lnoWidth } from "../sidebar/code-block";
import type { ChatStore } from "./chat-store";
import { visibleControlsLine } from "../agent/security";
import { Name } from "../sidebar/visible-text";
import { OverlayShell } from "./overlay-shell";
import { ViewerActions } from "./file-viewer-actions";
import type { DirState } from "./files-tree";
import { SheetGrid, SheetNames, sheetNotice } from "./sheet-table";

/** Why an open overlay no longer shows its file: the next listing of its folder dropped the file or hid it from the model. */
export type PreviewGone = "gone" | "hidden";

/** The file the overlay is open for, or null. Only WHICH file: the bytes it read live in the overlay's own state and go with it. */
export interface OpenPreview {
    key: SessionKey; path: string; name: string; gone?: PreviewGone;
    /** the folder on disk the path is in, by name; absent, the session's files */
    mount?: string;
    /** the workbook sheet the person chose; absent, the runtime's default, as it is again for every file opened */
    sheet?: number;
}

/** The file the overlay shows, or null (closed). Never holds the file's text, and is never written to a store of any kind. */
export const filePreviewOpen = signal<OpenPreview | null>(null);   // state: ui (which file the overlay is open for; the bytes are the component's own)

/** How many file viewers are mounted on this page. A chip opens a file only where one is: an entry that draws the
 *  transcript without it (the phone app's embed) keeps plain chips. */
export const fileViewers = signal(0);   // state: plumbing (mounted overlays)

/** The control the open overlay was opened from, focused again when it closes; null where the opener named none. */
let returnTo: HTMLElement | null = null;   // state: ui (dropped on close)

/** The open path an action of the viewer's menu is changing, and the path it has just become: until a listing shows the new
 *  one, a listing without either says nothing about the file. */
let leaving: string | null = null, arriving: string | null = null;   // state: ui (dropped on close and when the action is answered)

/** One file the overlay can step to: its shown path and the name its row shows. */
export interface PreviewStep { path: string; name: string }

/** The previewable files of the open file's folder, in the order the panel draws them; the panel supplies it. `more`: the
 *  folder's listing has pages not read, so there may be further files. */
export const previewSteps = signal<{ key: SessionKey; mount?: string; items: readonly PreviewStep[]; more?: boolean } | null>(null);   // state: ui (paths and names the overlay steps through; dropped on close, never file bytes)

/** The folders whoever opened the file, or lists around it, has already read: what the viewer's `⋮` is decided from, so
 *  opening a file asks the runtime for no listing of its own. The files panel and a sent file's chip supply it. */
export const previewListing = signal<{ key: SessionKey; mount?: string; dirs: ReadonlyMap<string, DirState> } | null>(null);   // state: ui (listings the opener already holds; dropped on close, never file bytes)

/** Where `path` sits in `items` and what is on either side, or null when there is nothing to step: not listed, or alone. */
export function stepAround(items: readonly PreviewStep[], path: string): { at: number; total: number; prev?: PreviewStep; next?: PreviewStep } | null {
    const at = items.findIndex((s) => s.path === path);
    if (at < 0 || items.length < 2) return null;
    return { at, total: items.length, prev: items[at - 1], next: items[at + 1] };
}

/** The steps the open overlay offers now: none when closed, when its file is gone, or when the list is another session's. */
function openSteps(): (NonNullable<ReturnType<typeof stepAround>> & { more?: boolean }) | null {
    const open = filePreviewOpen.value, steps = previewSteps.value;
    if (!open || open.gone || steps?.key !== open.key || steps.mount !== open.mount) return null;
    const around = stepAround(steps.items, open.path);
    return around && { ...around, more: steps.more };
}

/** The fixed sentence for a file the next listing no longer offers. */
export const GONE_SENTENCE: Record<PreviewGone, string> = { gone: "This file is no longer listed.", hidden: "This file is hidden from the model now." };

/** Open the overlay for a file: replaces any file already open. @param name the file's name as the row shows it @param mount the folder on disk it is in, absent for the session's files @param from the control to focus on close; a step to another file keeps the one it was opened from */
export function openFilePreview(key: SessionKey, path: string, name: string, mount?: string, from?: HTMLElement): void {
    if (from) returnTo = from;
    const held = previewSteps.value;   // a list without this file is another folder's or session's
    if (held && (held.key !== key || held.mount !== mount || !held.items.some((s) => s.path === path))) previewSteps.value = null;
    const listed = previewListing.peek();
    if (listed && (listed.key !== key || listed.mount !== mount)) previewListing.value = null;
    filePreviewOpen.value = { key, path, name, ...(mount ? { mount } : {}) };
}

/** Close the overlay; its answer is dropped with it. */
export function closeFilePreview(): void {
    const to = returnTo;
    returnTo = null;
    leaving = arriving = null;
    filePreviewOpen.value = null;
    previewSteps.value = null;
    previewListing.value = null;
    if (to?.isConnected) to.focus();
}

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
export function noteListing(key: SessionKey, path: string, entry: FileListEntry | undefined, mount?: string): void {
    const cur = filePreviewOpen.value;
    if (!cur || cur.key !== key || cur.path !== path || cur.mount !== mount || path === leaving) return;
    if (path === arriving) { if (!entry) return; arriving = null; }
    const gone = goneAfterListing(entry);
    if (gone && cur.gone !== gone) filePreviewOpen.value = { ...cur, gone };
}

/**
 * The viewer's menu is about to rename, move or delete `from`, a shown path of session `key`: what it returns takes the
 * answer. A renamed or moved open file stays open under its new path; a deleted one gives way to the next, else the
 * previous, else the overlay closes. A refusal (`undefined`) changes nothing here.
 */
function actingOn(key: SessionKey, from: string): (to: string | null | undefined) => void {
    const open = filePreviewOpen.peek(), steps = openSteps();
    const path = open && open.key === key && !open.mount && (open.path === from || open.path.startsWith(`${from}/`)) ? open.path : null;
    if (path != null) leaving = path;
    return (to) => {
        if (path == null) return;
        leaving = null;
        const cur = filePreviewOpen.peek();
        if (to === undefined || !cur || cur.key !== key || cur.path !== path) return;   // refused, or the person moved on
        if (to === null) {
            const next = steps?.next ?? steps?.prev;
            if (next) openFilePreview(key, next.path, next.name); else closeFilePreview();
            return;
        }
        const now = to + path.slice(from.length);
        openFilePreview(key, now, now.slice(now.lastIndexOf("/") + 1));
        arriving = now;
    };
}

/** What the overlay holds of the file: only while it is open and only in the component. `asked` is the sheet the answer
 *  is for; `sheets` is a workbook's list, kept while another of its sheets loads. */
type Body = { id: string; sheets?: SheetPreview["sheets"] } & ({ s: "loading" } | { s: "refused"; message: string; asked?: number } | { s: "read"; data: FilePreview; asked?: number });

/** The raw half of the rendered/raw pill: angle brackets round a slash, in the stroke of the page's other 24-box icons. */
const IconCode = () => (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 5l-3 14" />
    </svg>
);

/** Where Left and Right already mean something: the arrows are left alone there. */
const OWN_ARROWS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="radiogroup"], .chat-sheet-names';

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
        <pre class="code numbered chat-preview-lines"><code class="hljs" style={lnoWidth(lines.length)}>
            {lines.map((l, i) => <span class="cline" key={i}><span class="lno">{i + 1}</span><span class="lcode">{l || " "}</span></span>)}
        </code></pre>
    );
}

/** The body of a read that succeeded: a rendered view when the registry draws one (with the rendered/raw switch in the bar), else the lines. */
function readBody(data: FilePreview, path: string, raw: boolean): { node: preact.ComponentChildren; rendered: boolean } {
    if (data.table) return { node: <SheetGrid table={data.table} />, rendered: false };
    if (data.text === undefined) return { node: <p class="chat-preview-note">{`Not a text file, ${formatBytes(data.size)}`}</p>, rendered: false };
    const ext = extOf(path);
    const drawn = renderFile(ext, { form: "whole text", text: data.text, ext, cut: data.stopped });
    if (drawn && !raw) return { node: <div class="chat-preview-rendered">{drawn}</div>, rendered: true };
    return { node: <NumberedLines text={data.text} />, rendered: !!drawn };
}

/**
 * The file overlay: previous, position and next (when its folder holds more than one previewable file) at the left of the bar,
 * then the open file's name; a rendered/raw switch (when a renderer draws the file), the file's `⋮` (the files panel row's
 * menu, where that offers anything) and Close at the right; and the body, which is one of loading, the runtime's refusal as plain text, the text (rendered or numbered lines), or
 * "Not a text file" with its size. A read that stopped at the runtime's bound says so in one line under the bar.
 * A workbook draws one sheet's cell values as a grid, under a row of its sheet names when it has more than one, and the
 * line under the bar always says what is not drawn.
 *
 * What it read lives in this component's state alone: closing it, opening another file, or a listing that no longer offers the
 * file drops it, and an answer for a file no longer open is discarded. Nothing is written to storage, a cache or a log.
 *
 * @group chat
 * @gallery none needs a ChatStore over a host that answers files.preview; see the file-preview-demo entry
 */
export function FilePreviewOverlay({ store }: { store: ChatStore }) {
    const open = filePreviewOpen.value;
    const [body, setBody] = useState<Body>({ s: "loading", id: "" });   // state: ui (the answer for the open file; dropped on close, on another file and on a listing that drops the file)
    const [raw, setRaw] = useState(false);   // state: ui (rendered or raw; rendered first)
    const gen = useRef(0);   // state: plumbing (which open an answer belongs to: a late one for a closed or replaced file is dropped)
    const id = open ? `${open.key}\u0000${open.mount ?? ""}\u0000${open.path}` : "";
    // a folder on disk that is no longer listed ends its file's text too, whether or not a panel is there to say so
    const gone: PreviewGone | null = open?.gone ?? (open?.mount && !store.filesRoots.value.get(open.key)?.includes(open.mount) ? "gone" : null);
    const asked = open?.sheet;
    useEffect(() => {
        const mine = ++gen.current;
        // the previous answer is dropped here, before the next one is asked for; a workbook keeps only its sheet names
        setBody((prev) => ({ s: "loading", id, sheets: prev.id === id && !gone ? prev.sheets : undefined }));
        setRaw(false);
        if (!open || gone) return;
        void store.filePreview(open.key, open.path, asked, open.mount).then((r: CommandResult<"files.preview">) => {
            if (gen.current !== mine) return;
            setBody((prev) => r.ok ? { s: "read", data: r.data, id, asked, sheets: r.data.table?.sheets } : { s: "refused", message: r.error.message, id, asked, sheets: prev.sheets });
        });
        return () => { gen.current++; };
    }, [id, asked, gone]);
    useEffect(() => {
        fileViewers.value = fileViewers.peek() + 1;
        return () => { fileViewers.value = fileViewers.peek() - 1; };
    }, []);
    // Two phases: a row of the panel behind keeps focus and takes arrows itself, so those are taken on the way down; every
    // other key on the way up, after whatever handles it first.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
            const around = openSteps();
            const target = e.target as Element | null;
            // a menu or a dialog over the overlay has the keys: no file changes under it
            if (!around || target?.closest?.(OWN_ARROWS) || scrollsSideways(target) || document.querySelector(".chat-overlay-named [role=menu], .chat-dialog")) return;
            e.preventDefault();
            e.stopPropagation();
            const to = e.key === "ArrowLeft" ? around.prev : around.next;
            // a held key is consumed but takes no step, so it asks for no file it only flashes past
            if (to && !e.repeat) openFilePreview(filePreviewOpen.value!.key, to.path, to.name, filePreviewOpen.value!.mount);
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
    const stepTo = (to: PreviewStep | undefined) => { if (to) openFilePreview(open.key, to.path, to.name, open.mount); };
    // an answer is drawn only for the file and sheet it was asked for: the render that opens another must not show the last one's
    const shown = gone ? null : body.id !== id || (body.s !== "loading" && body.asked !== open.sheet) ? ({ s: "loading", id } as Body) : body;
    const data = shown?.s === "read" ? shown.data : null;
    const view = data ? readBody(data, open.path, raw) : null;
    const sheets = !gone && body.id === id ? body.sheets : undefined;
    const cut = data?.table ? sheetNotice(data.table)
        : sheets && shown?.s === "loading" ? sheetNotice()
        : data?.stopped ? `Showing the first ${formatBytes(data.read)} of ${formatBytes(data.size)}` : null;
    const content = gone ? <p class="chat-preview-note" role="status">{GONE_SENTENCE[gone]}</p>
        : !shown || shown.s === "loading" ? <p class="chat-preview-note" role="status">Loading…</p>
        : shown.s === "refused" ? <p class="chat-preview-note" role="alert">{shown.message}</p>
        : view!.node;
    return (
        // keyed by what it lists: its tree, rename field and dialogs are one session's
        <ViewerActions key={`${open.key}\u0000${open.mount ?? ""}`} store={store} sessionKey={open.key} path={open.path} mount={open.mount} gone={!!gone} listed={previewListing}
            onListing={(path, entry) => noteListing(open.key, path, entry)} onSend={(from) => actingOn(open.key, from)}>{({ menu, field, notes }) => (
        <OverlayShell label={visibleControlsLine(`File ${open.name}`)} name={field ?? <Name text={open.name} />} onClose={closeFilePreview} notice={cut} below={notes}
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
                {/* its room is held where the file offers nothing, so the switch beside it does not move */}
                <span class="chat-overlay-more">{menu}</span>
                <button class="hbtn" aria-label="Close" {...cursorTipOn("Close (Esc)")} onClick={closeFilePreview}><IconClose /></button>
            </>}>
            {sheets ? (
                // one element across a sheet change, so the row of names keeps its scroll and its focus
                <div class="chat-sheet">
                    {sheets.length > 1 ? <SheetNames sheets={sheets} current={open.sheet ?? data?.table?.sheet ?? 0} onPick={(sheet) => { filePreviewOpen.value = { ...open, sheet }; }} /> : null}
                    {content}
                </div>
            ) : content}
        </OverlayShell>
        )}</ViewerActions>
    );
}
