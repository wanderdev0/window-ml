// files-actions.tsx — the files panel's RENAME, MOVE, DELETE and DOWNLOAD: what a row offers, what each sends, and the drag of rows onto a folder (docs/spec/FILE_MANAGE.md).
//
// The dialogs and the rename field are files-dialogs.tsx's; the commands are `files.delete`, `files.rename` and `files.read`. A command
// starts only from a person's gesture in the panel: a menu item, a selection bar button, a key, a confirm, or a drop of
// this panel's own rows. Nothing here reads a route, a link or a page's event, and nothing updates the list itself: the
// runtime's `files-changed` re-lists it.
//
// Paths are SHOWN names, as the commands resolve them; a label a person reads is the STORED name (`rowLabel`).

import { signal, type Signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { MANAGE_SENTENCE, isAgentPath, isAttachedFilePath } from "../session/files-manage";
import { READ_SENTENCE } from "../session/files-read";
import type { FileListEntry, SessionKey } from "../session/session-host";
import { parseSessionKey } from "../session/session-host";
import { IconClose } from "../sidebar/icons";
import { services } from "../sidebar/services";
import { cursorTipOn } from "../sidebar/ui-kit";
import { VisibleText } from "../sidebar/visible-text";
import type { ChatStore } from "./chat-store";
import { downloadName } from "./file-download";
import { FILE_DIALOG_SAYS, FilesDeleteDialog, FilesMoveDialog, type DeleteRow } from "./files-dialogs";
import { FileRowMenu, fileAction } from "./files-menu";
import type { DirState, FilesTree } from "./files-tree";
import { join, rowLabel, rowOf } from "./files-rows";

/** The open folders of the panel, by shown path. */
type Dirs = ReadonlyMap<string, DirState>;

/** Which actions a row offers. `download` is present only when offered. */
export interface Offer { rename: boolean; move: boolean; remove: boolean; download?: boolean }

/** A row that offers none of them. */
export const NO_OFFER: Offer = { rename: false, move: false, remove: false };

/** The parent of a shown path, `""` for a top-level one. */
const parentOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));

/**
 * What a row offers, decided in this one place. All of them need the `/files/` shelf, a page listed with `detail` and a name
 * no sibling shares (the commands resolve shown names). Rename, Move and Delete also need a runtime that manages files and a
 * path under `agent/`, and Rename and Move a row that is not hidden, since a hiding rule would not follow the new path.
 * One attached file, `attached/<handle>/<name>`, takes Delete too, hidden or not, and never Rename or Move.
 * Download needs a runtime that reads files and a FILE that is not hidden, anywhere on the shelf.
 */
export function rowActions(r: { mount?: string; detail: boolean; manageFiles: boolean; readFiles?: boolean; kind?: FileListEntry["kind"]; path: string; shared: boolean; hidden: boolean }): Offer {
    if (r.mount || !r.detail || r.shared) return NO_OFFER;
    const download = r.readFiles && r.kind === "file" && !r.hidden ? { download: true } : {};
    if (!r.manageFiles) return { ...NO_OFFER, ...download };
    if (r.kind !== "dir" && isAttachedFilePath(r.path)) return { ...NO_OFFER, remove: true, ...download };
    if (!isAgentPath(r.path)) return { ...NO_OFFER, ...download };
    return { rename: !r.hidden, move: !r.hidden, remove: true, ...download };
}

/** One row an action is about: its shown path, its entry, whether its page carried `detail`, and its selection key where
 *  that is not the path (a handle folder drawn as its file). */
export interface ActRow { path: string; entry: FileListEntry; detail: boolean; key?: string }

/** The row a selection key names among the open folders, or null: a shared name's key holds a NUL and names none. */
export function findRow(dirs: Dirs, key: string): ActRow | null {
    if (key.includes("\u0000")) return null;
    const dir = parentOf(key);
    const d = dirs.get(dir);
    const hits = d?.entries.filter((e) => join(dir, e.name) === key) ?? [];
    return hits.length === 1 ? { path: key, entry: hits[0]!, detail: d!.detail === true } : null;
}

/**
 * The row as it is DRAWN: a handle folder holding one file is drawn as that file (`rowOf`), so its row is about the file's
 * path. Only the tree draws an open folder as a folder.
 */
export function drawnRow(dirs: Dirs, key: string, asTree: boolean): ActRow | null {
    const row = findRow(dirs, key);
    if (!row) return null;
    const drawn = rowOf(dirs.get(parentOf(key))!, row.entry, asTree && dirs.has(key), false);
    return drawn.handle == null ? row : { path: join(key, drawn.entry.name), entry: drawn.entry, detail: row.detail };
}

/** What the row with this key offers. Rename, Move and Delete are about the row's own entry, Download about what it draws,
 *  and so is Delete where that is an attached file, which a person deletes by the row its handle folder is drawn as. */
export function offerAt(dirs: Dirs, key: string, can: { manage: boolean; read: boolean }, mount?: string, asTree = false): Offer {
    const offerOf = (row: ActRow) => rowActions({ mount, detail: row.detail, manageFiles: can.manage, readFiles: can.read, kind: row.entry.kind, path: row.path, shared: false, hidden: row.entry.hidden });
    const row = findRow(dirs, key), drawn = drawnRow(dirs, key, asTree);
    if (!row || !drawn) return NO_OFFER;
    const { rename, move, remove } = offerOf(row);
    const its = offerOf(drawn);
    return { rename, move, remove: remove || (its.remove && isAttachedFilePath(drawn.path)), ...(its.download ? { download: true } : {}) };
}

/** A row as its menu is asked for: what it draws, its stored path (null when not known), whether its page carried `detail`,
 *  and its selection key. */
export interface MenuRow { entry: FileListEntry; stored: string | null; detail: boolean; key: string }

/**
 * A row's `⋮`, or null where it offers nothing: the ONE place the files panel and the file viewer take their items from.
 * @param of the panel's or the viewer's tree and actions; `asTree` is whether open folders are drawn as folders
 */
export function rowMenu(of: { store: ChatStore; sessionKey: SessionKey; tree: FilesTree; mount?: string; acts: FileActs; asTree: boolean; tip?: boolean }, { entry, stored, detail, key }: MenuRow) {
    const { store, sessionKey, tree, mount, acts, asTree, tip } = of;
    const action = mount ? null : fileAction(entry, stored, detail);   // a hiding rule names a path under /files/
    const offer = offerAt(tree.dirs.value, key, acts, mount, asTree);
    return action || offer.remove || offer.download ? <FileRowMenu store={store} sessionKey={sessionKey} entry={entry} label={rowLabel(entry)} action={action} tip={tip}
        onRename={offer.rename ? () => acts.startRename(key) : undefined} onMove={offer.move ? () => acts.move([key]) : undefined} onDelete={offer.remove ? () => acts.remove([key]) : undefined}
        onDownload={offer.download ? () => acts.download(key, asTree) : undefined} /> : null;
}

/** The row a command for this key is sent for: the key's own, or the attached file its handle folder is drawn as. */
function commandRow(dirs: Dirs, key: string): ActRow {
    const drawn = drawnRow(dirs, key, false)!;
    return drawn.path !== key && isAttachedFilePath(drawn.path) ? { ...drawn, key } : findRow(dirs, key)!;
}

/** The rows a command is sent for: a row inside another of them that is a folder is covered by that folder. */
export function covering(rows: readonly ActRow[]): ActRow[] {
    return rows.filter((r) => !rows.some((o) => o.entry.kind === "dir" && r.path.startsWith(`${o.path}/`)));
}

/** A folder's stored path where its parent's page said it, for a sentence a person reads; else the shown path. */
export function storedFolder(dirs: Dirs, path: string): string {
    const open = dirs.get(path)?.stored;
    if (open != null) return open;
    const d = dirs.get(parentOf(path));
    const e = d?.entries.find((x) => join(parentOf(path), x.name) === path);
    return e && d!.stored != null ? join(d!.stored, rowLabel(e)) : path;
}

/** One page of a folder, as `ChatStore.listFiles` answers it. */
export type ListPage = (path: string, cursor?: string) => ReturnType<ChatStore["listFiles"]>;

/** Every entry of a folder, following `next` to the end, or null when a page failed or `stale` said to stop. */
export async function allEntries(list: ListPage, path: string, stale: () => boolean = () => false): Promise<FileListEntry[] | null> {
    const out: FileListEntry[] = [];
    let cursor: string | undefined;
    do {
        const r = await list(path, cursor);
        if (!r.ok || stale()) return null;
        out.push(...r.data.entries);
        cursor = r.data.next;
    } while (cursor);
    return out;
}

/**
 * The delete dialog's rows. A folder is walked to its end, sub-folders included, counting its files and hidden files that
 * are not selected rows themselves (a selected sub-folder is left to its own row). Null when a listing failed or the walk
 * went stale: the dialog must not open on a count that is not the truth.
 */
export async function countForDelete(rows: readonly ActRow[], list: ListPage, stale: () => boolean = () => false): Promise<DeleteRow[] | null> {
    const selected = new Set(rows.map((r) => r.path));
    const out: DeleteRow[] = [];
    for (const row of rows) {
        const name = rowLabel(row.entry);
        if (row.entry.kind !== "dir") { out.push({ name, kind: "file", hidden: row.entry.hidden ? 1 : 0, ...(isAttachedFilePath(row.path) ? { attached: true } : {}) }); continue; }
        let files = 0, hidden = 0;
        const todo = [row.path];
        while (todo.length) {
            const dir = todo.pop()!;
            const entries = await allEntries(list, dir, stale);
            if (!entries) return null;
            for (const e of entries) {
                const p = join(dir, e.name);
                if (selected.has(p)) continue;
                if (e.kind === "dir") todo.push(p);
                else { files++; if (e.hidden) hidden++; }
            }
        }
        out.push({ name, kind: "dir", files, hidden });
    }
    return out;
}

/**
 * The shown path of a folder typed by the names rows show (stored names), segment by segment; a segment no folder shows is
 * then matched against shown names. Null when there is no such folder, or two answer to it.
 */
export async function shownFolder(list: ListPage, typed: string): Promise<string | null> {
    let at = "";
    for (const seg of typed === "" ? [] : typed.split("/")) {
        const dirs = (await allEntries(list, at))?.filter((e) => e.kind === "dir");
        if (!dirs) return null;
        let hits = dirs.filter((e) => rowLabel(e) === seg);
        if (!hits.length) hits = dirs.filter((e) => e.name === seg);
        if (hits.length !== 1) return null;
        at = join(at, hits[0]!.name);
    }
    return at;
}

/** May files be moved INTO this shown path at all: `agent` or a folder under it. */
export const isTargetFolder = (path: string): boolean => path === "agent" || isAgentPath(path);

/** May these rows be dropped on this folder: a folder under `agent/` that is none of them, is inside none of them, and
 *  would take at least one of them somewhere else. */
export function canDrop(rows: readonly ActRow[], target: string): boolean {
    if (!isTargetFolder(target)) return false;
    if (rows.some((r) => r.entry.kind === "dir" && (target === r.path || target.startsWith(`${r.path}/`)))) return false;
    return rows.some((r) => parentOf(r.path) !== target);
}

/** What a rename of `row` to the typed name sends: the new path, nothing (`same`), or nothing because it is not a name. */
export function renameTarget(row: ActRow, typed: string): { to: string } | "same" | "bad" {
    if (typed === rowLabel(row.entry)) return "same";
    if (typed === "." || typed === ".." || typed.includes("/")) return "bad";
    const to = join(parentOf(row.path), typed);
    return to === row.path ? "same" : { to };
}

/** What a command was doing when it was refused. */
export type Doing = "rename" | "move" | "delete";

/**
 * The person-facing sentence for each refusal a command answers with, matched on the runtime's own constant
 * (FILE_MANAGE.md, "The person-facing strings"). Any other answer says the files could not be changed, or, for one row
 * of `several` acted on, that this one could not be.
 */
export function refusalSays(message: string, on: { name: string; folder: string }, doing: Doing, several: boolean): string {
    switch (message) {
        case MANAGE_SENTENCE.taken: return `A file or folder named ${on.name} is already in ${on.folder}.`;
        case MANAGE_SENTENCE.noFolder: return FILE_DIALOG_SAYS.noFolder(on.folder);
        case MANAGE_SENTENCE.hidden: return "Show this file before you rename it: the rule that hides it would not follow the new name.";
        case MANAGE_SENTENCE.name: return "A new file or folder name cannot hold a control character, a line separator or a text-direction character.";
        case MANAGE_SENTENCE.reserved: return "That name is reserved.";
        case MANAGE_SENTENCE.shared: return "That name could be read as another file's.";
        case MANAGE_SENTENCE.changed: return doing === "rename" ? "This file or folder was changed while you were renaming it. Try again." : "The files changed while this ran. Try again.";
        case MANAGE_SENTENCE.missing: return "This file or folder is no longer there.";
        case MANAGE_SENTENCE.inside: return "A folder cannot be moved into itself.";
        default: return several ? "It could not be changed." : UNAVAILABLE_SAYS;
    }
}

/** The sentence for a change that could not be made, and for a count that could not be taken. */
export const UNAVAILABLE_SAYS = "The session's files could not be changed.";

/** A row a command was refused for, and the sentence why. */
export interface Refused { row: ActRow; sentence: string }

/** A line about a refusal: the sentence, and the row's name where several rows were acted on (drawn as marked text). */
export interface ActNote { name?: string; sentence: string }

/** A save in which values were replaced: the file's shown name and which sentence says so. Nothing of its content. */
export interface MaskedSave { id: number; name: string; says: "masked" }

/** What a person is told after saving a file in which registered secret values were replaced. */
export const MASKED_SAYS = "Secret values in this file were replaced with placeholders in the saved copy.";

/**
 * A refusal or a failed read, as one line of the panel under the path bar. It stays until another action replaces it.
 *
 * @group chat
 * @gallery a refusal {"name": "out.json", "sentence": "The files changed while this ran. Try again."}
 */
export function PanelNote({ name, sentence }: { name?: string; sentence: string }) {
    return <div class="fp-path-err fp-act-note" role="alert">{noteText(name, sentence)}</div>;
}

/** A note's words, the name and the sentence both drawn as marked text. */
const noteText = (name: string | undefined, sentence: string) => <>{name != null ? <><bdi><VisibleText text={name} line /></bdi>: </> : null}<VisibleText text={sentence} line /></>;

/** How long a saved note is on screen before it leaves by itself. */
export const SAVED_NOTE_MS = 10_000;
/** The least time a saved note has left once the pointer and the focus are both out of it. */
export const SAVED_NOTE_AFTER_HOLD_MS = 4_000;
/** How long a saved note takes to open and to collapse. */
export const SAVED_NOTE_COLLAPSE_MS = 240;
/** How long after the panel mounts its empty live region gets the notes already there: a region that arrives with its
 *  text is often not announced. */
export const LIVE_REGION_DELAY_MS = 100;
/** Removal waits this much past the collapse, which starts a frame after the timer; a collapsed note has no height. */
const COLLAPSE_SLACK_MS = 60;

/**
 * The panel's card about a finished save: it can be closed, and leaves by itself after `SAVED_NOTE_MS` of being drawn in a
 * visible document, not counting while its panel is behind another tab, the pointer is over it or the focus is in it. It collapses, then calls `onDismiss`.
 *
 * @group chat
 * @gallery saved with secrets replaced {"name": "out.json", "sentence": "Secret values in this file were replaced with placeholders in the saved copy.", "expires": false}
 */
export function SavedNote({ name, sentence, onDismiss, expires = true }: { name: string; sentence: string; onDismiss?: () => void; expires?: boolean }) {
    const card = useRef<HTMLDivElement>(null);
    const [leaving, setLeaving] = useState(false);   // state: ui (the card is collapsing)
    const dismiss = useRef(onDismiss);   // state: plumbing (the latest callback, for timers set at mount)
    dismiss.current = onDismiss;
    const close = useRef(() => {});   // state: plumbing (the x's way into the mount effect below)

    useLayoutEffect(() => {
        const el = card.current!, box = el.parentElement!;
        const reduced = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
        // The box's height is animated, the card's margin inside it: the list below follows it frame by frame. Not a
        // `grid-template-rows: 1fr → 0fr` transition, under which this auto-height box and its row shrink at different rates.
        const slide = (opening: boolean) => {
            const shut = { height: "0px", opacity: 0 }, full = { height: `${box.getBoundingClientRect().height}px`, opacity: 1 };
            box.animate?.(opening ? [shut, full] : [full, shut], { duration: SAVED_NOTE_COLLAPSE_MS, easing: "cubic-bezier(.4, 0, .2, 1)", fill: opening ? "none" : "forwards" });
        };
        if (!reduced()) slide(true);
        let left = SAVED_NOTE_MS, since: number | null = null, timer: ReturnType<typeof setTimeout> | undefined;
        let over = false, focused = false, going = false, gone = false;
        // Whether any of the card is drawn: a panel behind another tab of the dock stays mounted, `hidden`.
        let drawn = typeof IntersectionObserver === "undefined";
        const remove = () => { if (!gone) { gone = true; dismiss.current?.(); } };
        const stop = () => {
            if (since === null) return;
            clearTimeout(timer);
            left = Math.max(0, left - (Date.now() - since));
            since = null;
        };
        const leave = () => {
            if (going) return;
            stop();
            going = true;
            // No animation or transition event is waited for: none comes in a hidden tab or with motion reduced.
            if (reduced()) { remove(); return; }
            setLeaving(true);
            slide(false);
            timer = setTimeout(remove, SAVED_NOTE_COLLAPSE_MS + COLLAPSE_SLACK_MS);
        };
        const tick = () => {
            if (going) return;
            if (!expires || !drawn || over || focused || document.visibilityState === "hidden") stop();
            else if (since === null) { since = Date.now(); timer = setTimeout(leave, left); }
        };
        const hold = (pointer: boolean, focus: boolean) => {
            const was = over || focused;
            over = pointer; focused = focus;
            if (was && !over && !focused) left = Math.max(left, SAVED_NOTE_AFTER_HOLD_MS);
            tick();
        };
        const enter = () => hold(true, focused);
        const out = () => hold(false, focused);
        const focusIn = () => hold(over, true);
        const focusOut = (e: FocusEvent) => { if (!el.contains(e.relatedTarget as Node | null)) hold(over, false); };
        el.addEventListener("pointerenter", enter);
        el.addEventListener("pointerleave", out);
        el.addEventListener("focusin", focusIn);
        el.addEventListener("focusout", focusOut);
        document.addEventListener("visibilitychange", tick);
        const watch = drawn ? null : new IntersectionObserver((seen) => { drawn = seen[seen.length - 1].isIntersecting; tick(); });
        watch?.observe(el);
        close.current = () => {
            // Focus leaving with the card goes to a row, as after the selection bar's clear button.
            if (el.contains(document.activeElement)) {
                const panel = el.closest(".fp");
                const row = panel?.querySelector<HTMLElement>('.fp-body [aria-selected="true"] [data-sel], .fp-body [data-sel][aria-selected="true"]') ?? panel?.querySelector<HTMLElement>(".fp-body [data-sel]");
                row?.focus({ preventScroll: true });
            }
            leave();
        };
        tick();
        return () => {
            document.removeEventListener("visibilitychange", tick);
            watch?.disconnect();
            el.removeEventListener("pointerenter", enter);
            el.removeEventListener("pointerleave", out);
            el.removeEventListener("focusin", focusIn);
            el.removeEventListener("focusout", focusOut);
            clearTimeout(timer);
            // Unmounted while collapsing: it was on its way out, so it does not come back.
            if (going) remove();
        };
    }, []);

    return <div class={`fp-card-slot${leaving ? " leaving" : ""}`}>
        <div ref={card} class="fp-path-err fp-act-note fp-act-info">
            <span class="fp-act-text">{noteText(name, sentence)}</span>
            <button class="hbtn fp-selbtn fp-note-x" aria-label="Dismiss" {...cursorTipOn("Dismiss")} onClick={() => close.current()}><IconClose /></button>
        </div>
    </div>;
}

/**
 * The saved notes' place in the panel: a polite live region that is always in the DOM, empty when there is no note, so that
 * a screen reader announces a card put into it. A card is mounted, and its time starts, only inside it.
 *
 * @group chat
 * @gallery none draws only its cards, after a delay; see SavedNote
 */
export function SavedNotes({ notes, onDismiss }: { notes: readonly MaskedSave[]; onDismiss?: (note: MaskedSave) => void }) {
    const [ready, setReady] = useState(false);   // state: ui (the region has been in the DOM long enough to announce)
    useLayoutEffect(() => {
        const t = setTimeout(() => setReady(true), LIVE_REGION_DELAY_MS);
        return () => clearTimeout(t);
    }, []);
    // Not atomic, which `status` is by default: one new card is not a reason to read the others again.
    return <div class="fp-saved" role="status" aria-live="polite" aria-atomic="false">
        {ready ? notes.map((n) => <SavedNote key={n.id} name={n.name} sentence={MASKED_SAYS} onDismiss={() => onDismiss?.(n)} />) : null}
    </div>;
}

/** Told before a rename, move or delete of `from` is sent; what it returns is told the answer: the new path, null for a
 *  delete, undefined for a refusal. */
export type OnSend = (from: string) => (to: string | null | undefined) => void;

type SendRename = (from: string, to: string) => Promise<{ ok: true } | { ok: false; message: string }>;
type SendDelete = (path: string) => Promise<{ ok: true } | { ok: false; message: string }>;

/** Move rows into `target`, one rename each and in order, leaving out a row already there; the refused ones are returned
 *  and the others stay moved. `folder` is the target as a person reads it. A row keeps its STORED name: a masked one is
 *  a name the runtime refuses. */
export async function moveRows(rows: readonly ActRow[], target: string, folder: string, send: SendRename): Promise<Refused[]> {
    const refused: Refused[] = [];
    for (const row of covering(rows)) {
        if (parentOf(row.path) === target) continue;
        const r = await send(row.path, join(target, rowLabel(row.entry)));
        if (!r.ok) refused.push({ row, sentence: refusalSays(r.message, { name: rowLabel(row.entry), folder }, "move", rows.length > 1) });
    }
    return refused;
}

/** Delete rows, one command each and in order; the refused ones are returned. */
export async function deleteRows(rows: readonly ActRow[], folderOf: (row: ActRow) => string, send: SendDelete): Promise<Refused[]> {
    const refused: Refused[] = [];
    for (const row of covering(rows)) {
        const r = await send(row.path);
        if (!r.ok) refused.push({ row, sentence: refusalSays(r.message, { name: rowLabel(row.entry), folder: folderOf(row) }, "delete", rows.length > 1) });
    }
    return refused;
}

/** The notes for refusals: each names its row when several were acted on. */
const notesFor = (refused: readonly Refused[], many: boolean): ActNote[] => refused.map((r) => ({ ...(many ? { name: rowLabel(r.row.entry) } : {}), sentence: r.sentence }));

/** The files being read for a Download, by session and shown path. Outside the panel: closing it does not end a read. */
const reading = new WeakMap<ChatStore, Set<string>>();   // state: plumbing (a second pick of a file being read sends nothing)

/** Tells one masked save's card from another's, so that each keeps its own clock. */
let maskedSaveId = 0;   // state: plumbing

/**
 * The notes about saves whose secret values were replaced, by session: in this page's memory only. Outside the panel, since
 * a save may finish after it closed. A session that is deleted or archived drops its own.
 */
const maskedSaves = new WeakMap<ChatStore, Map<SessionKey, Signal<readonly MaskedSave[]>>>();   // state: ui (kept until dismissed or expired, the session's next Download, or the session is gone)
function maskedOf(store: ChatStore, key: SessionKey): Signal<readonly MaskedSave[]> {
    let sessions = maskedSaves.get(store);
    if (!sessions) {
        const made = sessions = new Map<SessionKey, Signal<readonly MaskedSave[]>>();
        maskedSaves.set(store, made);
        // The signal is dropped whole: a save still being read writes to the old one, which nothing draws.
        store.onSessionGone((gone) => { const s = made.get(gone); made.delete(gone); if (s) s.value = []; });
    }
    const notes = sessions.get(key) ?? signal<readonly MaskedSave[]>([]);
    sessions.set(key, notes);
    return notes;
}

/** What the panel's body needs to offer and run the actions. */
export interface FileActs {
    /** the runtime manages files and the shelf is shown: rows may offer actions and folders may take a drop */
    manage: boolean;
    /** the runtime reads files out and the shelf is shown: a file may offer Download */
    read: boolean;
    /** the key of the row whose name is a text field */
    renaming: string | null;
    renameBusy: boolean;
    renameRefusal: string | null;
    /** the folder a drag of rows is over */
    dropOn: string | null;
    notes: readonly ActNote[];
    /** this session's saves in which secret values were replaced */
    masked: readonly MaskedSave[];
    dismissMasked(note: MaskedSave): void;
    /** the row an open dialog is about, so focus can go back to it */
    dialogFor: string | null;
    startRename(key: string): void;
    commitRename(typed: string): void;
    cancelRename(): void;
    move(keys: readonly string[]): void;
    remove(keys: readonly string[]): void;
    /** read the file the row with this key draws, and save it on the person's device */
    download(key: string, asTree: boolean): void;
    /** the selection changed: a count under way is for another one */
    selectionChanged(): void;
    /** the drag of rows; `start` returns false when these rows may not be moved */
    dragStart(keys: readonly string[], e: DragEvent): boolean;
    dragOver(target: string | null, e: DragEvent): void;
    dragLeave(): void;
    drop(target: string | null, e: DragEvent): void;
}

/** Acts that draw and do nothing: the gallery's. */
export function inertActs(over: Partial<FileActs> = {}): FileActs {
    const no = () => {};
    return { manage: true, read: true, renaming: null, renameBusy: false, renameRefusal: null, dropOn: null, notes: [], masked: [], dismissMasked: no, dialogFor: null, startRename: no, commitRename: no, cancelRename: no, move: no, remove: no, download: no, selectionChanged: no, dragStart: () => false, dragOver: no, dragLeave: no, drop: no, ...over };
}

/** The rows a drag under way carries, and the one data type that marks it as this panel's own. */
interface Drag { rows: ActRow[]; type: string }

/**
 * The panel's rename, move, delete and download: their state, and the dialogs to draw.
 *
 * A dragged row is held HERE, set at dragstart and cleared at dragend. A drop never reads a path from the event: it acts
 * only when a drag of this panel is under way AND the event carries that drag's own one-off data type, so a link, text, a
 * desktop file, a transcript element or another panel's row sends nothing.
 */
export function useFileActions({ store, sessionKey, tree, mount, onSend }: { store: ChatStore; sessionKey: SessionKey; tree: FilesTree; mount?: string; onSend?: OnSend }): { acts: FileActs; dialogs: ComponentChildren } {
    const [renaming, setRenaming] = useState<string | null>(null);   // state: ui (the row being renamed)
    const [renameBusy, setRenameBusy] = useState(false);   // state: ui (a rename is being sent)
    const [renameRefusal, setRenameRefusal] = useState<string | null>(null);   // state: ui (why the last rename was refused)
    const [moving, setMoving] = useState<{ rows: ActRow[]; refused: ActNote[] } | null>(null);   // state: ui (the open move dialog)
    const [deleting, setDeleting] = useState<{ rows: ActRow[]; counts: DeleteRow[]; refused: ActNote[] } | null>(null);   // state: ui (the open delete dialog)
    const [busy, setBusy] = useState(false);   // state: ui (a dialog's commands are being sent)
    const [notes, setNotes] = useState<readonly ActNote[]>([]);   // state: ui (refusals with no dialog or field to show in)
    const [dropOn, setDropOn] = useState<string | null>(null);   // state: ui (the folder a drag is over)
    const drag = useRef<Drag | null>(null);   // state: plumbing (the rows of the drag under way in this panel)
    const epoch = useRef(0);   // state: plumbing (which session's panel an answer is for)
    const walk = useRef(0);   // state: plumbing (the count under way: a newer one, or another selection, drops it)
    const dialog = useRef<object | null>(null);   // state: plumbing (which opening of a dialog an answer is for)
    const sending = useRef(false);   // state: plumbing (a second confirm before the redraw sends nothing)
    const naming = useRef<object | null>(null);   // state: plumbing (the rename being sent; a field closed meanwhile drops it)

    useLayoutEffect(() => () => {
        epoch.current++;
        walk.current++;
        drag.current = null;
        dialog.current = null;
        sending.current = false;
        naming.current = null;
        setRenaming(null); setRenameBusy(false); setRenameRefusal(null); setMoving(null); setDeleting(null); setBusy(false); setNotes([]); setDropOn(null);
    }, [sessionKey, tree]);

    const id = parseSessionKey(sessionKey);
    const manage = !mount && !!id && store.runtime(id.runtime)?.capabilities.manageFiles === true;
    const read = !mount && !!id && store.runtime(id.runtime)?.capabilities.readFiles === true;
    const list: ListPage = (path, cursor) => store.listFiles(sessionKey, path, cursor);
    /** The rows of these keys, when every one offers the action. */
    const rowsFor = (keys: readonly string[], action: "rename" | "move" | "remove"): ActRow[] | null => {
        const dirs = tree.dirs.value;
        if (!keys.length || !keys.every((k) => offerAt(dirs, k, { manage, read }, mount)[action])) return null;
        return keys.map((k) => commandRow(dirs, k));
    };
    const answer = (r: { ok: boolean; error?: { message: string } }) => (r.ok ? { ok: true as const } : { ok: false as const, message: r.error!.message });
    const sendRename: SendRename = async (from, to) => {
        const done = onSend?.(from);
        const r = answer(await store.send({ type: "files.rename", session: id!, from, to }, { quiet: true }));
        done?.(r.ok ? to : undefined);
        return r;
    };
    const sendDelete: SendDelete = async (path) => {
        const done = onSend?.(path);
        const r = answer(await store.send({ type: "files.delete", session: id!, path }, { quiet: true }));
        done?.(r.ok ? null : undefined);
        return r;
    };

    const cancelRename = () => { setRenaming(null); setRenameRefusal(null); setRenameBusy(false); naming.current = null; };
    const startRename = (key: string) => {
        if (!rowsFor([key], "rename")) return;
        cancelRename();
        walk.current++;
        setNotes([]);
        setRenaming(key);
    };
    const commitRename = async (typed: string) => {
        if (naming.current || renaming == null) return;
        const row = findRow(tree.dirs.value, renaming);
        if (!row || !id) { cancelRename(); return; }
        const t = renameTarget(row, typed);
        if (t === "same") { cancelRename(); return; }
        if (t === "bad") { setRenameRefusal(UNAVAILABLE_SAYS); return; }
        const at = epoch.current, mine = {};
        naming.current = mine;
        setRenameBusy(true);
        setRenameRefusal(null);
        const folder = storedFolder(tree.dirs.value, parentOf(row.path));
        const r = await sendRename(row.path, t.to);
        if (at !== epoch.current) return;
        const why = r.ok ? null : refusalSays(r.message, { name: typed, folder }, "rename", false);
        // The field was closed while this ran: a refusal is still said, in the panel.
        if (naming.current !== mine) { if (why) setNotes([{ sentence: why }]); return; }
        naming.current = null;
        setRenameBusy(false);
        if (why) setRenameRefusal(why); else setRenaming(null);
    };

    const closeDialog = () => { dialog.current = null; setMoving(null); setDeleting(null); setBusy(false); sending.current = false; };
    const move = (keys: readonly string[]) => {
        const rows = rowsFor(keys, "move");
        if (!rows) return;
        cancelRename();
        closeDialog();
        setNotes([]);
        walk.current++;
        dialog.current = {};
        setMoving({ rows, refused: [] });
    };
    const remove = async (keys: readonly string[]) => {
        const rows = rowsFor(keys, "remove");
        if (!rows) return;
        cancelRename();
        closeDialog();
        setNotes([]);
        const mine = ++walk.current;
        const counts = await countForDelete(rows, list, () => walk.current !== mine);
        if (walk.current !== mine) return;
        if (!counts) { setNotes([{ sentence: UNAVAILABLE_SAYS }]); return; }
        dialog.current = {};
        setDeleting({ rows, counts, refused: [] });
    };

    const download = async (key: string, asTree: boolean) => {
        const dirs = tree.dirs.value;
        if (!offerAt(dirs, key, { manage, read }, mount, asTree).download) return;
        const { path } = drawnRow(dirs, key, asTree)!;
        const busy = reading.get(store) ?? new Set<string>(), file = `${sessionKey}\n${path}`;
        if (busy.has(file)) return;
        reading.set(store, busy.add(file));
        setNotes([]);
        const masked = maskedOf(store, sessionKey);
        masked.value = [];
        const at = epoch.current;
        try {
            // Saved even when the panel has moved on: the person asked for this file.
            const got = await store.downloadFile(sessionKey, path);
            if ("error" in got) throw new Error(got.error);
            services().saveFile(downloadName(path), got.ok);
            // The SHOWN name, unaltered: the note draws it with its marks, where the saved name has `_` for some of them.
            if (got.masked) masked.value = [...masked.value, { id: ++maskedSaveId, name: path.slice(path.lastIndexOf("/") + 1), says: "masked" }];
        } catch {
            // One sentence for every failure (FILE_MANAGE.md, "The person-facing strings"), and only in the panel that asked.
            if (at === epoch.current) setNotes([{ sentence: READ_SENTENCE.unavailable }]);
        } finally { busy.delete(file); }
    };

    const confirmDelete = async () => {
        const d = deleting;
        if (!d || sending.current || !id) return;
        const at = epoch.current, mine = dialog.current;
        sending.current = true;
        setBusy(true);
        const refused = await deleteRows(d.rows, (row) => storedFolder(tree.dirs.value, parentOf(row.path)), sendDelete);
        if (at !== epoch.current) return;
        const lines = notesFor(refused, d.rows.length > 1);
        if (dialog.current !== mine) { setNotes(lines); return; }   // closed while the commands ran
        sending.current = false;
        setBusy(false);
        if (!refused.length) { closeDialog(); return; }
        // What is left to try again: the refused rows, and the rows inside them.
        const left = d.rows.map((r, i) => ({ r, i })).filter(({ r }) => refused.some((x) => r.path === x.row.path || r.path.startsWith(`${x.row.path}/`)));
        setDeleting({ rows: left.map((x) => x.r), counts: left.map((x) => d.counts[x.i]!), refused: lines });
    };

    const confirmMove = async (typed: string) => {
        const m = moving;
        if (!m || sending.current || !id) return;
        const at = epoch.current, mine = dialog.current;
        sending.current = true;
        setBusy(true);
        setMoving({ rows: m.rows, refused: [] });
        const target = await shownFolder(list, typed);
        let refused: Refused[] = [];
        let failed: ActNote | null = null;
        if (at !== epoch.current) return;
        // A dialog closed before the folder was found moves nothing.
        if (dialog.current !== mine) return;
        if (target == null) failed = { sentence: FILE_DIALOG_SAYS.noFolder(typed) };
        else if (!isTargetFolder(target)) failed = { sentence: UNAVAILABLE_SAYS };
        else refused = await moveRows(m.rows, target, typed, sendRename);
        if (at !== epoch.current) return;
        const lines = failed ? [failed] : notesFor(refused, m.rows.length > 1);
        if (dialog.current !== mine) { setNotes(lines); return; }
        sending.current = false;
        setBusy(false);
        if (!lines.length) { closeDialog(); return; }
        const left = failed ? m.rows : m.rows.filter((r) => refused.some((x) => r.path === x.row.path || r.path.startsWith(`${x.row.path}/`)));
        setMoving({ rows: left, refused: lines });
    };

    /** The folders inside what is typed in the move dialog, only `agent` and what is under it. */
    const complete = async (typed: string): Promise<readonly FileListEntry[] | null> => {
        const at = await shownFolder(list, typed);
        if (at == null || (at !== "" && !isTargetFolder(at))) return null;
        const entries = await allEntries(list, at);
        return at === "" ? entries?.filter((e) => e.name === "agent") ?? null : entries;
    };

    const endDrag = () => { drag.current = null; setDropOn(null); };
    /** The drag under way, when this event is it: the event must carry this drag's own type. */
    const ours = (e: DragEvent): Drag | null => {
        const d = drag.current;
        return d && e.dataTransfer && Array.from(e.dataTransfer.types ?? []).includes(d.type) ? d : null;
    };
    const dragStart = (keys: readonly string[], e: DragEvent): boolean => {
        endDrag();
        const rows = rowsFor(keys, "move");
        if (!rows || !e.dataTransfer) return false;
        const type = `application/x-wml-rows-${Math.random().toString(36).slice(2)}`;
        e.dataTransfer.setData(type, "1");
        e.dataTransfer.effectAllowed = "move";
        drag.current = { rows, type };
        // On the node itself: a row the list redrew mid-drag no longer bubbles to anything.
        (e.target as EventTarget).addEventListener("dragend", endDrag, { once: true });
        return true;
    };
    const dragOver = (target: string | null, e: DragEvent) => {
        const d = ours(e);
        if (!d) return;
        const to = target != null && canDrop(d.rows, target) ? target : null;
        if (to != null) { e.preventDefault(); e.dataTransfer!.dropEffect = "move"; }
        setDropOn(to);
    };
    const drop = async (target: string | null, e: DragEvent) => {
        const d = ours(e);
        if (!d) return;
        endDrag();
        if (target == null || !canDrop(d.rows, target) || !id) return;
        e.preventDefault();
        e.stopPropagation();
        const at = epoch.current;
        setNotes([]);
        const refused = await moveRows(d.rows, target, storedFolder(tree.dirs.value, target), sendRename);
        if (at === epoch.current) setNotes(notesFor(refused, d.rows.length > 1));
    };

    const masked = maskedOf(store, sessionKey);
    const acts: FileActs = {
        manage, read, renaming, renameBusy, renameRefusal, dropOn, notes,
        masked: masked.value, dismissMasked: (note) => { masked.value = masked.value.filter((n) => n !== note); },
        dialogFor: moving?.rows[0]?.path ?? deleting?.rows[0]?.key ?? deleting?.rows[0]?.path ?? null,
        startRename, commitRename: (typed) => void commitRename(typed), cancelRename,
        move, remove: (keys) => void remove(keys), download: (key, asTree) => void download(key, asTree),
        selectionChanged: () => { walk.current++; },
        dragStart, dragOver, dragLeave: () => setDropOn(null), drop: (t, e) => void drop(t, e),
    };
    const lineOf = (n: ActNote) => (n.name != null ? `${n.name}: ${n.sentence}` : n.sentence);
    const dialogs = <>
        {moving ? <FilesMoveDialog names={moving.rows.map((r) => rowLabel(r.entry))} complete={complete} busy={busy} refusal={moving.refused.length ? moving.refused.map(lineOf) : null}
            onMove={(folder) => void confirmMove(folder)} onClose={closeDialog} /> : null}
        {deleting ? <FilesDeleteDialog rows={deleting.counts} busy={busy} refusals={deleting.refused.map(lineOf)} onConfirm={() => void confirmDelete()} onClose={closeDialog} /> : null}
    </>;
    return { acts, dialogs };
}
