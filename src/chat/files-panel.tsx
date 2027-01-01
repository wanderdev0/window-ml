// files-panel.tsx — the session's files as a tree, a list or a grid, in a panel of the chat page's dock
// (docs/spec/FILE_ATTACHMENTS.md, "The files panel" and "The file browser shows the mounts").
//
// The BASE is what any file browser shows: a name, a size, a time and a kind per row, folders that open. It reads
// nothing of ours. Everything specific to window.ml is an ANNOTATION laid on a row by `RowNotes` (hidden, read-only,
// "the model sees this as <name>"), kept apart so that removing one never changes the base row.
//
// Listing is lazy: a directory is asked for (`files.list`, one page) when the person opens it, and dropped when they
// close it, so a closed directory holds nothing and reopening it asks again. Whether the panel is open is remembered
// per device and never moved by an attach: the session menu's Files row counts it instead. The panel is a Dock panel (dock.tsx,
// id "files"): the tab bar, the close and the resize are the dock's, the toggle between views goes into the bar at its right end, and
// the list and the grid
// show one folder (`cwd`) of the same open directories the tree shows, and a path bar (files-path.tsx) goes to a folder
// by name.
import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import type { FileListEntry, SessionKey } from "../session/session-host";
import { parseSessionKey } from "../session/session-host";
import { formatBytes } from "../resource/resource-model";
import { IconBack, IconChevron, IconFile, IconForward, IconJumpUp } from "../sidebar/icons";
import { shortStamp, fullStamp } from "../sidebar/format";
import { cursorTipOn, cursorTipPlain } from "../sidebar/ui-kit";
import { PanelHead } from "../sidebar/panel-head";
import { fileGoTo, takeFileGoTo } from "../sidebar/transcript/file-goto";
import type { ChatStore } from "./chat-store";
import type { PlatformPrefs } from "./platform";
import { FileRowMenu, FileShowConfirm, fileAction } from "./files-menu";
import { labelPath, rowLabel, rowOf, IconFolder, truncated, RowNotes, join, storedOf, canPreview, dragProps, GO_TO_SENTENCE, mountLabel, type RowExtra, type RowExtras } from "./files-rows";
import { PanelNote, SavedNotes, findRow, inertActs, isTargetFolder, offerAt, useFileActions, type FileActs } from "./files-actions";
import { FileRenameField } from "./files-dialogs";
import { Name, VisibleText } from "../sidebar/visible-text";
import { visibleControlsLine } from "../agent/security";
import { MOUNT_SENTENCE } from "../session/files-mount-say";
import { RENEWALS_APART_MS, RENEWALS_MAX } from "./files-roots";
import { startHistory, visit, replaceAt, goBack, goForward } from "./files-history";
import { PathBar, noSuchFolder, parsePath } from "./files-path";
import { filePreviewOpen, noteListing, openFilePreview, previewSteps, type PreviewStep } from "./file-preview";
import { ThumbLoader, listedFiles, type ThumbSource } from "./files-thumbs";
import { GridView, ListView, ModeToggle, SelectedName, SelectionBar, FILES_MODES, sortItems, type FilesMode, type ListSort } from "./files-views";
import { rowKeys } from "./files-selection";
import { useFilesSelection, opensWith, type SelectionActs } from "./files-pointer";

/** The preference key the panel's open state is remembered under, on this device. */
export const FILES_OPEN_KEY = "view.files";

/** Is the files panel open? Remembered per device (`loadFilesOpen`); an attach never changes it. */
export const filesOpen = signal<boolean>(false);   // state: ui (remembered per device in the platform prefs)
let prefsRef: PlatformPrefs | null = null;          // state: plumbing (where `setFilesOpen` writes; set once per page)

/** Read the remembered state and keep writing to the same prefs. The page calls it before its first render. */
export function loadFilesOpen(prefs: PlatformPrefs): void {
    if (prefsRef === prefs) return;
    prefsRef = prefs;
    filesOpen.value = prefs.get<boolean>(FILES_OPEN_KEY) === true;
    const m = prefs.get<string>(FILES_MODE_KEY);
    filesMode.value = (FILES_MODES as readonly string[]).includes(m ?? "") ? m as FilesMode : "tree";
}

/** The preference key the panel's view (tree, list or grid) is remembered under, on this device. */
export const FILES_MODE_KEY = "view.filesMode";

/** How the panel draws its folder: the tree, a list or a grid. Remembered per device (`loadFilesOpen`). */
export const filesMode = signal<FilesMode>("tree");   // state: ui (remembered per device in the platform prefs)

/** Pick the view, and remember which. */
export function setFilesMode(m: FilesMode): void {
    filesMode.value = m;
    prefsRef?.set(FILES_MODE_KEY, m);
}

/** Open or close the panel, and remember which. */
export function setFilesOpen(on: boolean): void {
    filesOpen.value = on;
    prefsRef?.set(FILES_OPEN_KEY, on);
}

/** What one open directory holds: the entries of the pages read so far, the cursor of the next, and what is under way. */
export interface DirState {
    entries: readonly FileListEntry[];
    /** the cursor of the next page; absent on the last */
    next?: string;
    loading: boolean;
    /** why the last request failed, in the runtime's words */
    error?: string;
    /** the directory's STORED path, session-relative, when every step to it was listed with `detail`; null when not */
    stored?: string | null;
    /** whether every page read was listed with `detail` (this browser's own pages): what the hide and show menu needs */
    detail?: boolean;
}

/** The open directories of one session, by shown path (`""` is the root), and the requests that fill them. */
export class FilesTree {
    /** Open directories only: a closed one holds nothing, so it is asked for again when opened. */
    readonly dirs = signal<ReadonlyMap<string, DirState>>(new Map());
    private readonly gens = new Map<string, number>();

    /** The grid's thumbnails of this session's files: asked lazily for the entries of the open folders, held while their folder
     *  is open, and dropped with this tree (the session or the runtime changed). */
    readonly thumbs: ThumbLoader;

    /** @param mount the mount listed (absent: the `/files/` shelf) */
    constructor(private readonly store: ChatStore, readonly key: SessionKey, readonly mount?: string) {
        const id = parseSessionKey(key);
        this.thumbs = new ThumbLoader({
            lane: id?.runtime ?? key,
            capable: () => !!id && store.runtime(id.runtime)?.capabilities.fileThumbnails === true,
            listed: (p) => this.entryAt(p),
            ask: (p) => store.fileThumbnail(key, p, mount),
        });
    }

    /** The file the CURRENT listing of an open folder shows at a shown path (a handle folder's one file included), or undefined. */
    entryAt(path: string): FileListEntry | undefined {
        const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
        const grand = parent.slice(0, Math.max(0, parent.lastIndexOf("/")));
        for (const dir of parent === "" ? [""] : [parent, grand]) {
            const d = this.dirs.value.get(dir);
            const e = d && listedFiles(dir, d.entries).get(path);
            if (e) return e;
        }
        return undefined;
    }

    /**
     * What the CURRENT, settled listing says of the file at a shown path, for an open file overlay: `{ entry }` (undefined when the
     * listing no longer shows it), or null when no listing of its folder has settled to judge by (the folder is closed, loading,
     * failed, or the file may be on a page not read).
     */
    listingOf(path: string): { entry: FileListEntry | undefined } | null {
        const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
        const grand = parent.slice(0, Math.max(0, parent.lastIndexOf("/")));
        let d = this.dirs.value.get(parent);
        if (!d && parent !== "") {
            // a one-file handle folder is never opened: its file is listed by the folder around it
            const g = this.dirs.value.get(grand);
            if (g?.entries.some((e) => e.name === parent.slice(grand.length + (grand ? 1 : 0)) && e.only)) d = g;
        }
        if (!d || d.loading || d.error) return null;
        const entry = this.entryAt(path);
        if (!entry && d.next) return null;
        return { entry };
    }

    /**
     * The files the overlay can step through from the file at `path`: the previewable rows of the folder that draws it, in
     * drawn order. null when no listing of that folder can say, undefined while it is being listed.
     *
     * @param view `cwd`, the folder the list or grid shows (absent: the tree draws), and the list's `sort`
     * @returns the files, and `more` when the folder has pages not read
     */
    stepsFor(path: string, view: { cwd?: string; sort?: ListSort }): { items: PreviewStep[]; more: boolean } | null | undefined {
        const dirs = this.dirs.value;
        const tree = view.cwd === undefined;
        const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
        const grand = parent.slice(0, Math.max(0, parent.lastIndexOf("/")));
        // a one-file handle folder's file is drawn by the folder around it, unless the handle folder is itself on show
        const g = parent !== "" && (tree ? !dirs.has(parent) : view.cwd !== parent) ? dirs.get(grand) : undefined;
        const handled = g?.entries.some((e) => join(grand, e.name) === parent && rowOf(g, e, false, false).handle != null);
        const dir = handled ? grand : parent;
        const d = dirs.get(dir);
        if (!d || d.error) return null;
        if (d.loading) return undefined;
        const names = new Map<string, number>();
        for (const e of d.entries) names.set(e.name, (names.get(e.name) ?? 0) + 1);
        const rows = d.entries.map((e, i) => ({ i, e, ...rowOf(d, e, tree && dirs.has(join(dir, e.name)), false) }));
        const items = (view.sort ? sortItems(rows, view.sort.key, view.sort.dir) : rows)
            .filter((r) => canPreview(r.entry, r.handle == null && names.get(r.e.name)! > 1))
            .map((r) => ({ path: r.handle != null ? join(join(dir, r.e.name), r.entry.name) : join(dir, r.e.name), name: rowLabel(r.entry) }));
        return { items, more: !!d.next };
    }

    private set(path: string, state: DirState | null): void {
        const next = new Map(this.dirs.value);
        if (state) next.set(path, state); else next.delete(path);
        this.dirs.value = next;
        if (state) this.thumbs.reconcile(path, state.entries); else this.thumbs.dropFolder(path);
    }

    /** Open a directory and ask for its first page. Already open: nothing.
     *  @param stored its stored path when the parent's page said it ("" for the root), else null */
    open(path: string, stored: string | null = path === "" ? "" : null): void {
        if (this.dead || this.dirs.value.has(path)) return;
        this.set(path, { entries: [], loading: true, stored });
        void this.read(path, 1);
    }

    /** Close a directory and everything open under it. */
    close(path: string): void {
        if (path === "") return;
        const next = new Map(this.dirs.value);
        const gone: string[] = [];
        for (const p of [...next.keys()]) if (p === path || p.startsWith(`${path}/`)) { next.delete(p); this.gens.delete(p); gone.push(p); }
        this.dirs.value = next;
        for (const p of gone) this.thumbs.dropFolder(p);
    }

    toggle(path: string, stored: string | null = null): void {
        if (this.dirs.value.has(path)) this.close(path); else this.open(path, stored);
    }

    /** Ask for the page after the last one read. */
    more(path: string): void {
        const d = this.dirs.value.get(path);
        if (!d || d.loading || !d.next) return;
        this.set(path, { ...d, loading: true, error: undefined });
        void this.read(path, 0, d);
    }

    /** List again: the named open directories, or every open one when `dirs` is absent. A directory that is closed is
     *  left alone. It reads back as many pages as were held, so the list does not shrink under the person. */
    relist(dirs?: readonly string[]): void {
        for (const path of this.dirs.value.keys()) {
            if (dirs && !dirs.includes(path)) continue;
            const d = this.dirs.value.get(path)!;
            const pages = Math.max(1, Math.ceil(d.entries.length / Math.max(1, this.pageSize.get(path) ?? d.entries.length)));
            this.set(path, { ...d, loading: true });
            void this.read(path, pages);
        }
    }

    private readonly pageSize = new Map<string, number>();

    /** Let go of every open directory, and of any request still out. */
    clear(): void { this.dirs.value = new Map(); this.thumbs.clear(); }

    private dead = false;   // state: plumbing (set once, by `retire`)

    /** Whether this tree was replaced: what it listed is of a root's old token. */
    get retired(): boolean { return this.dead; }

    /** Drop everything, and open nothing more: a walk down the folders still under way must not list anything into it. */
    retire(): void { this.dead = true; this.clear(); }

    /** The state of `path` once it is not loading; undefined if it is not open (it was closed meanwhile). */
    private settled(path: string): Promise<DirState | undefined> {
        return new Promise((resolve) => {
            let off: (() => void) | undefined, done = false;
            off = this.dirs.subscribe((m) => {
                const d = m.get(path);
                if (d && d.loading) return;
                done = true; off?.(); resolve(d);
            });
            if (done) off();
        });
    }

    /**
     * An open folder's listing, paged until it shows `name`, has no page left, or a page fails (its `error`).
     * @param path the open folder, as a shown path
     * @param name the shown name looked for
     * @param live whether the listing is still wanted: once it is not, no further page is asked for
     * @param typed look for the name a row shows (its stored one) instead
     * @returns the settled listing, or undefined when the folder is not open
     */
    async find(path: string, name: string, live: () => boolean = () => true, typed = false): Promise<DirState | undefined> {
        for (;;) {
            const d = await this.settled(path);
            if (!live() || !d || d.error || !d.next || d.entries.some((e) => (typed ? rowLabel(e) : e.name) === name)) return d;
            this.more(path);
        }
    }

    /**
     * Open every folder down to `path` (shown names, one `files.list` per folder, paging to find a name), so the tree shows
     * it expanded and a view can list it. It only lists: a path that is not a folder of the session's files (see
     * `parsePath`), one that does not exist, a file, or a name two entries share, answers with the sentence for why not
     * and asks for nothing outside the session's files.
     * Once `live` says the request is no longer wanted, no further folder is opened and no further page read.
     * `typed` is a path a person wrote: a name in it is the one the rows show (a masked folder's stored name), else a
     * shown name. The answer's `path` is the shown path either way.
     */
    async reveal(path: string, live: () => boolean = () => true, typed = false): Promise<{ ok: true; path: string } | { ok: false; message: string }> {
        const p = parsePath(path);
        const fail = (message: string) => ({ ok: false as const, message });
        if (p == null) return fail(noSuchFolder(path));
        this.open("");
        let cur = "";
        for (const seg of p === "" ? [] : p.split("/")) {
            const d = await this.find(cur, seg, live, typed);
            if (!live()) return fail("");   // nobody reads it: the caller asks `live` first
            if (!d) return fail(noSuchFolder(p));
            if (d.error) return fail(d.error);
            const labelled = typed ? d.entries.filter((e) => rowLabel(e) === seg) : [];
            const hits = labelled.length ? labelled : d.entries.filter((e) => e.name === seg);
            if (hits.length === 0) return fail(noSuchFolder(p));
            const name = hits[0].name;   // what a listing resolves: two entries that show it cannot be told apart
            if (hits.length > 1 || d.entries.filter((e) => e.name === name).length > 1) return fail(`Two entries are named “${seg}”, so it cannot be opened`);
            if (hits[0].kind !== "dir") return fail(`“${seg}” is a file, not a folder`);
            this.open(join(cur, name), storedOf(d, hits[0]));
            cur = join(cur, name);
        }
        const last = await this.settled(cur);
        if (!last) return fail(noSuchFolder(p));
        if (last.error) return fail(last.error);
        return { ok: true, path: cur };
    }

    /** Read `pages` pages from the start (`from` absent), or the one page after `from`'s cursor; a stale answer, from a
     *  request a later one replaced or a directory closed meanwhile, is dropped. */
    private async read(path: string, pages: number, from?: DirState, again = false): Promise<void> {
        const gen = (this.gens.get(path) ?? 0) + 1;
        this.gens.set(path, gen);
        let entries: FileListEntry[] = from ? [...from.entries] : [];
        let cursor = from?.next;
        let detail = from ? from.detail !== false : true;
        for (let i = 0; i < Math.max(1, pages); i++) {
            const r = await this.store.listFiles(this.key, path, cursor, this.mount);
            if (this.gens.get(path) !== gen || !this.dirs.value.has(path)) return;
            if (!r.ok) {
                // A cursor the runtime no longer takes (it restarted): the folder is listed again from its start, once,
                // with as many pages as the person would have held.
                if (!again && cursor !== undefined && r.error.code === "invalid" && r.error.message === MOUNT_SENTENCE.cursor) {
                    const size = this.pageSize.get(path) || from?.entries.length || 1;
                    return this.read(path, from ? Math.ceil(from.entries.length / size) + 1 : pages, undefined, true);
                }
                const was = this.dirs.value.get(path)!;
                this.set(path, { ...was, entries: from ? was.entries : entries, loading: false, error: r.error.message || "Could not list this folder" });
                return;
            }
            if (!from && i === 0) this.pageSize.set(path, r.data.entries.length || this.pageSize.get(path) || 1);
            entries = entries.concat(r.data.entries);
            detail &&= r.data.detail === true;
            cursor = r.data.next;
            if (!cursor) break;
        }
        const was = this.dirs.value.get(path);
        this.set(path, { entries, ...(cursor ? { next: cursor } : {}), loading: false, stored: was?.stored ?? null, detail });
    }
}

/** How many files the session menu's Files row says, and the words for it: with only `attached` known it never presents that as the
 *  total, so the name says "attached". */
export function filesLabel(count: { attached: number; agent?: number }): { n: number; text: string } {
    const n = count.agent == null ? count.attached : count.attached + count.agent;
    const noun = (k: number) => (k === 1 ? "file" : "files");
    return { n, text: count.agent == null ? `${n} attached ${noun(n)}` : `${n} ${noun(n)}` };
}

/** Whether the session menu offers its Files row: the runtime has given the session a file count (it answers `files.list` as unsupported, or has not answered yet, otherwise). */
export function filesButtonShown(store: ChatStore, sessionKey: SessionKey): boolean {
    return !!store.filesCount.value.get(sessionKey);
}

/** One row of any file browser: the kind's icon (and a chevron for a folder), the name, the size, the time. `handle`: the
 *  row is a one-file handle folder drawn as its file, and the folder's name follows the file's, dim. */
function BaseRow({ entry, open, shared, onToggle, notes, parentReadonly, menu, handle, marked, onPeek, sel, extra }: { extra?: RowExtra; sel: string; onPeek?: () => void; marked?: boolean; entry: FileListEntry; open: boolean; shared: boolean; onToggle: () => void; notes: boolean; parentReadonly: boolean; menu?: ComponentChildren; handle?: string }) {
    const dir = entry.kind === "dir";
    const label = rowLabel(entry);
    const body = <>
        {dir ? <span class={`tri${open ? " open" : ""}`} aria-hidden="true"><IconChevron /></span> : <span class="tri-gap" aria-hidden="true" />}
        <span class="fp-kind" aria-hidden="true">{dir ? <IconFolder /> : <IconFile />}</span>
        {extra?.field ?? <span class="fp-name" {...cursorTipPlain(visibleControlsLine(label), { delayMs: 500, onlyIf: truncated })}><Name text={label} /></span>}
        {handle != null ? <span class="fp-handle" {...cursorTipPlain(visibleControlsLine(`In attached/${handle}/`))}><Name text={handle} /></span> : null}
        {notes ? <RowNotes entry={entry} parentReadonly={parentReadonly} /> : null}
        <span class="fp-size">{dir ? "" : formatBytes(entry.size)}</span>
        <span class="fp-time" {...cursorTipPlain(entry.mtimeMs ? fullStamp(entry.mtimeMs) : "No time")}>{entry.mtimeMs ? shortStamp(entry.mtimeMs) : "—"}</span>
    </>;
    // A folder whose shown name two entries share cannot be opened: the runtime refuses the path rather than guess.
    // Every row can be selected, so every row takes focus; what a click does is the panel's (files-pointer.tsx), which
    // asks a row to open through `opensWith`.
    const open_ = opensWith(dir ? (shared ? undefined : onToggle) : onPeek);
    const over = extra?.over ? " fp-drop" : "";
    // While its name is a field a folder's row is no button: a button may not hold one.
    const row = dir && extra?.field ? <div class="fp-row fp-dir" data-sel={sel}>{body}</div>
        : dir && shared ? <div class="fp-row fp-dir fp-shared" data-sel={sel} tabIndex={0} aria-disabled="true" {...cursorTipOn("Two entries share this name")}>{body}</div>
        : dir ? <button class={`fp-row fp-dir${over}`} data-sel={sel} aria-expanded={open} {...open_} {...dragProps(extra)}>{body}</button>
        : <div class={`fp-row fp-file${handle != null ? " fp-one" : ""}${marked ? " fp-target" : ""}`} data-sel={sel} tabIndex={0} {...open_} {...dragProps(extra)}>{body}</div>;
    // The menu sits beside the row, never inside it: a folder's row is a button, and a button holds no other.
    return menu ? <div class="fp-row-wrap">{row}{menu}</div> : row;
}

/** What draws a row's menu, given the row, its stored path (null when not known), whether its page carried `detail`, and its selection key. */
export type RowMenuFor = (entry: FileListEntry, stored: string | null, detail: boolean, key: string) => ComponentChildren;

/** One open directory's rows, then a "more" row, a loading row or what went wrong. Rows are keyed by position in the
 *  list: two entries may share a shown name. */
function Level({ dirs, path, onToggle, onMore, notes, readonly = false, menuFor, target, onPreview, selected, extras }: { extras?: RowExtras; selected: ReadonlySet<string>; onPreview?: (path: string, entry: FileListEntry) => void; target?: string; dirs: ReadonlyMap<string, DirState>; path: string; onToggle: (p: string, stored: string | null) => void; onMore: (p: string) => void; notes: boolean; readonly?: boolean; menuFor?: RowMenuFor }) {
    const d = dirs.get(path);
    if (!d) return null;
    const names = new Map<string, number>();
    for (const e of d.entries) names.set(e.name, (names.get(e.name) ?? 0) + 1);
    const keys = rowKeys(path, d.entries);
    return (
        <ul class="fp-level" role={path ? "group" : "tree"} aria-label={path ? undefined : "Files"} aria-multiselectable={path ? undefined : "true"}>
            {d.entries.map((e, i) => {
                const p = join(path, e.name);
                const open = e.kind === "dir" && dirs.has(p);
                // A handle folder holding one file is drawn as that file (`rowOf`): its row, notes and menu, on the file's path.
                const r = rowOf(d, e, open, readonly);
                if (r.handle != null) {
                    return (
                        <li key={i} role="treeitem" data-path={p} aria-selected={selected.has(keys[i]!)}>
                            <BaseRow sel={keys[i]!} entry={r.entry} open={false} shared={false} onToggle={() => {}} notes={notes} parentReadonly={r.parentReadonly} handle={r.handle}
                                onPeek={onPreview && canPreview(r.entry, false) ? () => onPreview(join(p, r.entry.name), r.entry) : undefined}
                                menu={menuFor?.(r.entry, r.stored, d.detail === true, keys[i]!)} />
                        </li>
                    );
                }
                return (
                    <li key={i} role="treeitem" data-path={p} aria-expanded={e.kind === "dir" ? open : undefined} aria-selected={selected.has(keys[i]!)}>
                        <BaseRow sel={keys[i]!} extra={extras?.(keys[i]!, e)} entry={e} open={open} shared={(names.get(e.name) ?? 0) > 1} onToggle={() => onToggle(p, r.stored)} notes={notes} parentReadonly={readonly}
                            onPeek={onPreview && canPreview(e, (names.get(e.name) ?? 0) > 1) ? () => onPreview(p, e) : undefined}
                            menu={menuFor?.(e, r.stored, d.detail === true, keys[i]!)} marked={target === p} />
                        {open ? <Level dirs={dirs} path={p} onToggle={onToggle} onMore={onMore} notes={notes} readonly={e.readonly} menuFor={menuFor} target={target} onPreview={onPreview} selected={selected} extras={extras} /> : null}
                    </li>
                );
            })}
            {d.loading ? <li class="fp-status" role="presentation">Loading…</li> : null}
            {!d.loading && d.error ? <li class="fp-status fp-error" role="alert"><VisibleText text={d.error} line /></li> : null}
            {!d.loading && !d.error && d.entries.length === 0 ? <li class="fp-status" role="presentation">Nothing here yet</li> : null}
            {!d.loading && d.next ? <li role="presentation"><button class="fp-more" onClick={() => onMore(path)}>More…</button></li> : null}
        </ul>
    );
}

/** The panel's back and forward: whether each has a folder to go to, and what a click does. */
export interface FilesNav { canBack: boolean; canForward: boolean; onBack: () => void; onForward: () => void }

/** Whether the row or tile `el` draws its name cut: a tile says so itself (`data-fit`), any other row by its ellipsis. */
const nameCut = (el: HTMLElement): boolean => el.dataset.fit === "cut" || truncated(el);

/** The name the row keyed `key` draws, or null when no open folder holds it. `asTree`: an open folder is drawn as a folder. */
function drawnName(dirs: ReadonlyMap<string, DirState>, key: string, asTree: boolean): string | null {
    const path = key.split("\u0000")[0]!, parent = parentOf(path), d = dirs.get(parent);
    const e = d?.entries[rowKeys(parent, d.entries).indexOf(key)];
    return d && e ? rowLabel(rowOf(d, e, asTree && dirs.has(path), false).entry) : null;
}

/**
 * The name to show whole below the rows, or null: the one selected row's, for a finger (`touch`), while the row cuts it.
 * A change of `place` (the view, the folder shown) puts it away until the selection changes.
 */
function useCutName(body: { current: HTMLDivElement | null }, selected: ReadonlySet<string>, touch: boolean, place: string): string | null {
    const made = useRef<{ selected: ReadonlySet<string>; place: string | null }>({ selected, place });   // state: ui (the view and folder the selection was made in)
    if (made.current.selected !== selected) made.current = { selected, place };
    else if (made.current.place !== place) made.current.place = null;
    const key = touch && selected.size === 1 && made.current.place === place ? [...selected][0]! : null;
    const [cut, setCut] = useState<string | null>(null);   // state: ui (the selected row measured as cut)
    const rowOfKey = () => [...body.current?.querySelectorAll<HTMLElement>("[data-sel]") ?? []].find((r) => r.dataset.sel === key);
    useLayoutEffect(() => {
        const el = body.current;
        if (key == null || !el) { setCut(null); return; }
        const measure = () => { const name = rowOfKey()?.querySelector<HTMLElement>(".fp-name"); setCut(name && nameCut(name) ? key : null); };
        measure();
        // A tile fits its name after this runs, and a new width cuts another length.
        const seen = new MutationObserver(measure);
        seen.observe(el, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-fit"] });
        const sized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
        sized?.observe(el);
        return () => { seen.disconnect(); sized?.disconnect(); };
    });
    const shown = key != null && cut === key ? key : null;
    // The strip takes its height from the foot of the rows: a row it would cover is scrolled clear of it, once.
    useLayoutEffect(() => {
        const el = body.current, row = shown == null ? null : rowOfKey(), strip = el?.nextElementSibling as HTMLElement | null;
        if (!el || !row || !strip) return;
        const b = el.getBoundingClientRect(), r = row.getBoundingClientRect(), over = r.bottom - b.bottom;
        if (over > 0 && r.top < b.bottom + strip.offsetHeight) el.scrollTop += Math.min(Math.ceil(over), r.top - b.top);
    }, [shown]);
    return shown;
}

/** The panel's body for one mode: the path bar, then the tree, or the list or grid of `cwd`. It holds which rows are selected. */
function FilesBody({ onSort, dirs, mode, cwd, mount, roots, onMount, onMode, nav, onGo, onOpen, onUp, complete, onPathEnd, onToggle, onMore, menuFor, editing, thumbs, target, note, onPreview, scope = "", initial, acts, request = 0, onAct }: {
    /** rename, move, delete and the drag of rows; absent, rows have none of them */
    acts?: FileActs;
    /** what the selection belongs to: the session. Another one starts with nothing selected. */
    scope?: string;
    /** rows selected at first, by key (the gallery's) */
    initial?: readonly string[];
    onPreview?: (path: string, entry: FileListEntry) => void; thumbs?: ThumbSource; target?: string; note?: ComponentChildren;
    /** which "go to" `target` answers: a later one for the same path is brought into view and focused again */
    request?: number;
    /** the person acted on the selection or the empty space, which ends the "go to" mark */
    onAct?: () => void;
    onSort?: (sort: ListSort) => void;
    dirs: ReadonlyMap<string, DirState>; mode: FilesMode; cwd: string; mount?: string; roots?: readonly string[]; onMount?: (mount: string | undefined) => void; onMode?: (m: FilesMode) => void; nav?: FilesNav;
    onGo?: (path: string, typed?: boolean) => Promise<string | null>; onOpen?: (path: string, stored: string | null) => void; onUp?: () => void;
    complete?: (parent: string) => Promise<readonly FileListEntry[] | null>; onPathEnd?: () => void;
    onToggle: (path: string, stored: string | null) => void; onMore: (path: string) => void; menuFor?: RowMenuFor; editing?: string;
}) {
    const body = useRef<HTMLDivElement>(null);
    // Changing folder in the list or the grid clears the selection because its rows leave the screen; another session's rows can
    // have the same paths, so that one is the `scope`.
    /** What every one of these rows offers; the selection bar, the menu of several and F2 and Delete all ask here. */
    const actsFor = (keys: readonly string[]): SelectionActs => {
        if (!acts || !keys.length) return {};
        const offers = keys.map((k) => offerAt(dirs, k, acts, mount, mode === "tree"));
        return {
            ...(keys.length === 1 && offers[0]!.rename ? { rename: () => acts.startRename(keys[0]!) } : {}),
            ...(offers.every((o) => o.move) ? { move: () => acts.move(keys) } : {}),
            ...(offers.every((o) => o.remove) ? { remove: () => acts.remove(keys) } : {}),
            ...(keys.length === 1 && offers[0]!.download ? { download: () => acts.download(keys[0]!, mode === "tree") } : {}),
        };
    };
    const sel = useFilesSelection(body, scope, mode === "grid", initial, actsFor, onAct);
    useLayoutEffect(() => { acts?.selectionChanged(); }, [sel.selected]);
    // A finger holds a row to select it, so rows are draggable only for a pointer that is not one.
    const fine = !globalThis.matchMedia?.("(pointer: coarse)").matches;
    const takesDrop = (path: string): boolean => !!acts?.manage && !mount && isTargetFolder(path);
    const extras: RowExtras = (key, entry) => {
        if (!acts) return {};
        const offer = offerAt(dirs, key, acts, mount);
        const row = acts.renaming === key ? findRow(dirs, key) : null;
        return {
            ...(row && offer.rename ? { field: <FileRenameField name={rowLabel(row.entry)} kind={row.entry.kind} busy={acts.renameBusy} refusal={acts.renameRefusal} onCommit={acts.commitRename} onCancel={acts.cancelRename} /> } : {}),
            ...(offer.move && fine && !row ? { drag: true } : {}),
            ...(entry.kind === "dir" && !key.includes("\u0000") && takesDrop(key) ? { drop: key } : {}),
            ...(acts.dropOn === key ? { over: true } : {}),
        };
    };
    // A rename field or a dialog that closes gives the focus back to its row, where the keys go on working.
    const home = acts?.renaming ?? acts?.dialogFor ?? null;
    const wasHome = useRef<string | null>(null);   // state: plumbing (the row the field or dialog just closed was about)
    useLayoutEffect(() => {
        const was = wasHome.current;
        wasHome.current = home;
        const at = document.activeElement;
        if (was == null || home != null || (at && at !== document.body)) return;
        [...body.current?.querySelectorAll<HTMLElement>("[data-sel]") ?? []].find((r) => r.dataset.sel === was)?.focus({ preventScroll: true });
    }, [home]);
    const dropAt = (e: DragEvent): string | null => (e.target as Element).closest?.<HTMLElement>("[data-drop]")?.dataset.drop ?? null;
    const dragOn = acts ? {
        onDragStart: (e: DragEvent) => {
            const key = (e.target as Element).closest?.<HTMLElement>("[data-sel]")?.dataset.sel;
            if (key == null) return;
            if (!acts.dragStart(sel.selected.has(key) ? sel.ordered() : [key], e)) e.preventDefault();
        },
        onDragOver: (e: DragEvent) => acts.dragOver(dropAt(e), e),
        onDragLeave: (e: DragEvent) => { if (!(e.currentTarget as Element).contains(e.relatedTarget as Node | null)) acts.dragLeave(); },
        onDrop: (e: DragEvent) => acts.drop(dropAt(e), e),
    } : {};
    const bar = sel.selected.size ? actsFor([...sel.selected].sort()) : {};
    // A folder on disk is read-only as a whole, which the menu that picks it says: its rows carry no padlock each.
    const view = { d: dirs.get(cwd), path: cwd, readonly: !!mount, onOpen: onOpen ?? (() => undefined), onMore, menuFor, thumbs, target, onPreview, selected: sel.selected, extras };
    const whole = useCutName(body, sel.selected, !fine, `${mode}\u0000${mount ?? ""}\u0000${mode === "tree" ? "" : cwd}`);
    const wholeName = whole == null ? null : drawnName(dirs, whole, mode === "tree");
    const seen = useRef<string | undefined>(undefined);   // state: plumbing (the "go to" already scrolled to and focused)
    // A "go to" row is brought into view and focused once, when it is first drawn, in whichever view shows it.
    useEffect(() => {
        if (target === undefined) { seen.current = undefined; return; }
        const asked = `${request} ${target}`;
        if (seen.current === asked) return;
        const el = body.current?.querySelector<HTMLElement>(".fp-target");
        if (!el) return;
        seen.current = asked;
        el.scrollIntoView?.({ block: "nearest" });
        el.focus?.();
    });
    return <div class="fp" aria-label="Files panel" role="region" onKeyDown={sel.onKeyDown} {...dragOn}>
        <PanelHead><div class="fp-headctl">
            <div class="fp-nav" role="group" aria-label="History">
                <button class="fp-navbtn hbtn" aria-label="Back" disabled={!nav?.canBack} {...cursorTipOn("Back")} onClick={nav?.onBack}><IconBack /></button>
                <button class="fp-navbtn hbtn" aria-label="Forward" disabled={!nav?.canForward} {...cursorTipOn("Forward")} onClick={nav?.onForward}><IconForward /></button>
            </div>
            <ModeToggle mode={mode} onMode={onMode} />
        </div></PanelHead>
        <PathBar cwd={cwd} cwdText={labelPath(dirs, cwd)} mount={mount} roots={roots} onMount={onMount} onGo={onGo} complete={complete} onEnd={onPathEnd} editing={editing} note={note}
            takesDrop={takesDrop} dropOn={acts?.dropOn}
            trailing={sel.selected.size ? <SelectionBar n={sel.selected.size} onClear={sel.clear} onMove={bar.move} onDelete={bar.remove} onDownload={bar.download} /> : null} />
        {acts?.notes.map((n, i) => <PanelNote key={i} {...n} />)}
        <SavedNotes notes={acts?.masked ?? []} onDismiss={acts?.dismissMasked} />
        {mode !== "tree" && cwd !== "" ? (
            <button class="fp-up" aria-label="Up to the parent folder" {...cursorTipOn("Up to the parent folder")} onClick={onUp}><IconJumpUp /><span>Up</span></button>
        ) : null}
        <div class="fp-body" data-mode={mode} ref={body} {...sel.bodyProps}>
            {mode === "tree" ? <Level dirs={dirs} path="" readonly={!!mount} onToggle={onToggle} onMore={onMore} notes menuFor={menuFor} target={target} onPreview={onPreview} selected={sel.selected} extras={extras} />
                : mode === "list" ? <ListView {...view} onSort={onSort} /> : <GridView {...view} />}
        </div>
        {wholeName != null ? <SelectedName key={whole} name={wholeName} /> : null}
        {sel.menu}
    </div>;
}

/**
 * The panel as drawn: a path bar and the files, as a tree, a list of one folder or a grid of it, with the toggle between
 * them in the dock's tab bar at its right end (drawn in place where there is no dock). `dirs` holds the open directories by shown path (`""` the root);
 * `cwd` is the folder the list, the grid and the path bar are in.
 *
 * @group chat
 * @gallery tree {"dirs": {"": {"entries": [{"name": "attached", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}, {"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "archive", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}]}, "attached": {"entries": [{"name": "3fa91c2", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}, {"name": "9b20e11", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}, {"name": "c41d7a0", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}], "next": "3"}, "attached/9b20e11": {"entries": [{"name": "upload-1.txt", "realName": "quarterly report.txt", "kind": "file", "size": 880, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}]}, "agent": {"entries": [{"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 4096, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}, {"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "old", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "old", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}}}
 * @gallery list view {"mode": "list", "cwd": "agent", "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}, "agent": {"entries": [{"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100000000, "hidden": true, "readonly": false}, {"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "photo.png", "kind": "file", "size": 90000, "mtimeMs": 1795100060000, "hidden": false, "readonly": true}]}}}
 * @gallery grid view {"mode": "grid", "cwd": "agent", "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}, "agent": {"entries": [{"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100000000, "hidden": true, "readonly": false}, {"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "photo.png", "kind": "file", "size": 90000, "mtimeMs": 1795100060000, "hidden": false, "readonly": true}, {"name": "report.pdf", "kind": "file", "size": 90000, "mtimeMs": 1795100060000, "hidden": false, "readonly": true}, {"name": "run.py", "kind": "file", "size": 900, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}]}}}
 * @gallery closed folders {"dirs": {"": {"entries": [{"name": "attached", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}, {"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}}}
 * @gallery one-file handle folders {"dirs": {"": {"entries": [{"name": "attached", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}]}, "attached": {"entries": [{"name": "3fa91c2", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true, "only": {"name": "report.pdf", "kind": "file", "size": 482113, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}}, {"name": "9b20e11", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true, "only": {"name": "upload-1.txt", "kind": "file", "size": 880, "mtimeMs": 1795100000000, "hidden": false, "readonly": true, "realName": "quarterly report.txt"}}, {"name": "c41d7a0", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true, "only": {"name": "keys.env", "kind": "file", "size": 96, "mtimeMs": 1795100000000, "hidden": true, "readonly": true}}, {"name": "d02e5f1", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": true}]}}}
 * @gallery back enabled {"mode": "list", "cwd": "agent", "nav": {"canBack": true, "canForward": false}, "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}, "agent": {"entries": [{"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}}}
 * @gallery back and forward enabled {"mode": "tree", "cwd": "agent", "nav": {"canBack": true, "canForward": true}, "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}}}
 * @gallery loading {"dirs": {"": {"entries": [], "loading": true}}}
 * @gallery failed {"dirs": {"": {"entries": [], "error": "The runtime is unreachable"}}}
 * @gallery one selected {"selected": ["agent/out.json"], "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}, "agent": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "run.py", "kind": "file", "size": 900, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}]}}}
 * @gallery several selected {"mode": "list", "cwd": "agent", "selected": ["agent/plots", "agent/data.csv", "agent/out.json"], "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}, "agent": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100000000, "hidden": true, "readonly": false}, {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "run.py", "kind": "file", "size": 900, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}]}}}
 * @gallery actions on the selection {"mode": "list", "cwd": "agent", "manage": true, "selected": ["agent/plots", "agent/out.json"], "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "detail": true}, "agent": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "detail": true}}}
 * @gallery renaming in the tree {"manage": true, "renaming": "agent/out.json", "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "detail": true}, "agent": {"entries": [{"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "run.py", "kind": "file", "size": 900, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}], "detail": true}}}
 * @gallery renaming in the list {"mode": "list", "cwd": "agent", "manage": true, "renaming": "agent/plots", "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "detail": true}, "agent": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "detail": true}}}
 * @gallery renaming in the grid {"mode": "grid", "cwd": "agent", "manage": true, "renaming": "agent/out.json", "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "detail": true}, "agent": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "detail": true}}}
 * @gallery a drop target {"mode": "list", "cwd": "agent", "manage": true, "dropOn": "agent/plots", "selected": ["agent/out.json"], "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "detail": true}, "agent": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}], "detail": true}}}
 * @gallery grid selection {"mode": "grid", "cwd": "agent", "selected": ["agent/plots", "agent/out.json"], "dirs": {"": {"entries": [{"name": "agent", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}]}, "agent": {"entries": [{"name": "plots", "kind": "dir", "size": 0, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "data.csv", "kind": "file", "size": 2048, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "out.json", "kind": "file", "size": 700, "mtimeMs": 1795100000000, "hidden": false, "readonly": false}, {"name": "run.py", "kind": "file", "size": 900, "mtimeMs": 1795100060000, "hidden": false, "readonly": false}]}}}
 */
export function FilesPanelView({ dirs, mode = "tree", cwd = "", mount, roots, onMount, onMode, nav, onGo, onOpen, onUp, complete, onPathEnd, onToggle, onMore, menuFor, thumbs, target, note, onPreview, scope, selected, acts, manage, renaming, dropOn, onSort, request, onAct }: {
    /** which "go to" `target` answers */
    request?: number;
    /** the person acted on the selection or the empty space */
    onAct?: () => void;
    /** rename, move, delete and the drag of rows */
    acts?: FileActs;
    /** draw the actions with nothing behind them, with this row renamed or this folder under a drag (the gallery's) */
    manage?: boolean; renaming?: string; dropOn?: string;
    /** what the selection belongs to (the session): another one starts with nothing selected */
    scope?: string;
    /** rows selected at first, each by its shown path (the gallery's) */
    selected?: readonly string[];
    /** a file row or tile opens the file overlay through this, with the file's shown path; absent, a file does not open */
    onPreview?: (path: string, entry: FileListEntry) => void;
    /** the shown path of the row a "go to" asked for: marked, scrolled into view and focused once */
    target?: string;
    /** a sentence under the path bar (a "go to" that found no one file to mark, a folder on disk that went) */
    note?: ComponentChildren;
    /** told the list view's order, on mount and on each change */
    onSort?: (sort: ListSort) => void;
    /** where the grid gets its thumbnails; absent, the grid draws icons only */
    thumbs?: ThumbSource;
    dirs: Record<string, Partial<DirState> & { entries: readonly FileListEntry[] }>;
    /** the view; the tree when absent */
    mode?: FilesMode; onMode?: (m: FilesMode) => void;
    /** the history buttons at the left of the tab bar's slot; absent, both are disabled */
    nav?: FilesNav;
    /** the folder the list, the grid and the path bar are in (`""` the root) */
    cwd?: string;
    /** the mount `cwd` is in (absent: the shelf), which names the breadcrumbs' root */
    mount?: string;
    /** the session's folders on disk, by name: with any, the root segment picks between them and the shelf */
    roots?: readonly string[];
    onMount?: (mount: string | undefined) => void;
    onGo?: (path: string, typed?: boolean) => Promise<string | null>; onOpen?: (path: string, stored: string | null) => void; onUp?: () => void;
    complete?: (parent: string) => Promise<readonly FileListEntry[] | null>; onPathEnd?: () => void;
    onToggle?: (path: string, stored: string | null) => void; onMore?: (path: string) => void;
    /** each row's menu; absent, rows have none */
    menuFor?: RowMenuFor;
}) {
    const map: ReadonlyMap<string, DirState> = new Map(Object.entries(dirs).map(([k, v]) => [k, { loading: false, ...v } as DirState]));
    return <FilesBody dirs={map} mode={mode} cwd={cwd} mount={mount} roots={roots} onMount={onMount} onMode={onMode} nav={nav} onGo={onGo} onOpen={onOpen} onUp={onUp} complete={complete} onPathEnd={onPathEnd} scope={scope} initial={selected} onSort={onSort}
        acts={acts ?? (manage ? inertActs({ renaming: renaming ?? null, dropOn: dropOn ?? null }) : undefined)}
        onToggle={onToggle ?? (() => undefined)} onMore={onMore ?? (() => undefined)} menuFor={menuFor} thumbs={thumbs} target={target} request={request} onAct={onAct} note={note} onPreview={onPreview} />;
}

/** Where the view is: a mount (absent is the `/files/` shelf, else a folder on disk by name) and a shown path inside it. */
export interface FilesLocation { mount?: string; path: string }

export { mountLabel };

/** The parent of a shown path (`""` for a top-level folder and for the root). */
const parentOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));

/**
 * Go to `folder`, or, where it does not exist, to the nearest folder above it that does (the root at the last). A folder
 * that could not be listed for another reason is not climbed past: whether it exists is not known.
 * @param go the panel's own navigation: null when it worked, else the sentence for why not
 * @param folder the folder asked for, as a shown path
 * @param live whether this is still the request to answer: once it is not, nothing more is listed or moved
 * @returns the folder listed, or `msg`, why none was
 */
async function goToNearest(go: (path: string, live: () => boolean) => Promise<string | null>, folder: string, live: () => boolean): Promise<{ at: string; msg?: string }> {
    for (let at = folder; ; at = parentOf(at)) {
        const msg = await go(at, live);
        if (!msg || !live()) return { at };
        if (at === "" || msg !== noSuchFolder(at)) return { at, msg };
    }
}

/** The panel for one session: its files, listing the root when it opens and following the runtime's `files-changed`. The
 *  tree, the list and the grid read one `FilesTree`; a second, unseen one lists the folders a typed path completes against,
 *  so typing never expands the tree.
 *
 *  A session with folders on disk (`ChatStore.filesRoots`) can show one of them in place of its files, by name and
 *  read-only. A root listed again under a new token is another listing: the tree is replaced, and the folders that were
 *  open are opened in the new one.
 *
 * @group chat
 * @gallery none needs a ChatStore over a host that lists files; drawn as FilesPanelView */
export function FilesPanel({ store, sessionKey }: { store: ChatStore; sessionKey: SessionKey }) {
    const [mount, setMount] = useState<string | undefined>(undefined);   // state: ui (the folder on disk the views are in, by name; absent, the session's files)
    const [renewal, setRenewal] = useState(0);   // state: ui (how many times the shown root was listed under a new token: each makes new trees)
    const [hist, setHist] = useState(startHistory);   // state: ui (the folders this panel has been in, for Back and Forward; per panel, not kept)
    const loc: FilesLocation = { mount, path: hist.at };
    const cwd = loc.path;
    /** Navigate to a folder: it joins the history. */
    const setCwd = (path: string) => { setGone(null); setHist((h) => visit(h, path)); };
    const tree = useMemo(() => new FilesTree(store, sessionKey, loc.mount), [store, sessionKey, loc.mount, renewal]);
    const probe = useMemo(() => new FilesTree(store, sessionKey, loc.mount), [store, sessionKey, loc.mount, renewal]);
    const roots = store.filesRoots.value.get(sessionKey);
    const [target, setTarget] = useState<string | undefined>(undefined);   // state: ui (the shown path a "go to" marks, until the person acts in the panel)
    const [request, setRequest] = useState(0);   // state: ui (how many "go to"s have marked a row, so the same path is focused again)
    const [note, setNote] = useState<string | null>(null);   // state: ui (why a "go to" marked nothing, under the path bar)
    const [gone, setGone] = useState<string | null>(null);   // state: ui (the folder on disk that was shown and is listed no more, said under the path bar)
    const restore = useRef<{ open: readonly string[] } | null>(null);   // state: plumbing (the folders to open again in the tree that replaces a renewed root's)
    const renewals = useRef({ n: 0, at: 0 });   // state: plumbing (renewals in a row, and when the last one was)
    const shown = useRef({ tree, mount });   // state: plumbing (what the renewal listener reads between renders)
    shown.current = { tree, mount };
    /** Show the session's files (undefined) or a folder on disk, at its top, with a history of its own. */
    const chooseMount = (to: string | undefined) => {
        restore.current = null;
        renewals.current = { n: 0, at: 0 };
        setMount(to); setHist(startHistory()); setGone(null); setNote(null); setTarget(undefined);
    };
    useLayoutEffect(() => {
        if (mount === undefined || roots?.includes(mount)) return;
        chooseMount(undefined);
        setGone(mount);
    }, [mount, roots]);
    // Listed under a new token: nothing of the old listing stays, whatever is still on its way is dropped.
    useLayoutEffect(() => store.onRootRenewed((key, name) => {
        const cur = shown.current;
        if (key !== sessionKey || name !== cur.mount) return;
        const now = Date.now(), had = now - renewals.current.at < RENEWALS_APART_MS ? renewals.current.n : 0;
        if (had >= RENEWALS_MAX) return;
        renewals.current = { n: had + 1, at: now };
        const open = new Set(restore.current?.open);
        for (const p of cur.tree.dirs.value.keys()) if (p) open.add(p);
        restore.current = { open: [...open].sort() };   // a folder sorts before what is in it
        cur.tree.retire();
        setTarget(undefined);
        setRenewal((n) => n + 1);
    }), [store, sessionKey]);
    const mode = filesMode.value;
    useEffect(() => {
        tree.open("");
        const off = store.onFilesChanged((k, c) => { if (k === sessionKey) tree.relist(c.dirs); });
        return () => { off(); tree.close(""); tree.clear(); probe.clear(); };
    }, [tree]);
    // The list and the grid draw one open folder: make sure `cwd` is open (the tree may have closed it), or fall back to the root.
    useEffect(() => {
        if (mode === "tree" || cwd === "" || restore.current) return;   // a renewed root's folders are opened below
        let live = true;
        void tree.reveal(cwd).then((r) => { if (live && !tree.retired && !r.ok) setHist((h) => replaceAt(h, "")); });
        return () => { live = false; };
    }, [mode, cwd, tree]);
    // A renewed root: open again what was open and is still there, then stay where the person was, or go to the nearest
    // folder above it that is left. A folder that is gone is not asked for, so it draws nothing.
    useEffect(() => {
        const want = restore.current;
        if (!want) return;
        const live = () => restore.current === want && !tree.retired;
        void (async () => {
            for (const p of want.open) {
                await tree.reveal(p, live);
                if (!live()) return;
            }
            let at = cwd;
            while (at !== "") {
                const r = await tree.reveal(at, live);
                if (!live()) return;
                if (r.ok || tree.dirs.value.has(at)) break;   // open with an error of its own: it is there
                at = parentOf(at);
            }
            restore.current = null;
            if (at !== cwd) setHist((h) => (h.at === cwd ? replaceAt(h, at) : h));
            // An open file whose folder did not come back is listed no more.
            const open = filePreviewOpen.peek();
            if (open && !tree.dirs.value.has(parentOf(open.path))) noteListing(sessionKey, open.path, undefined, tree.mount);
        })();
    }, [tree]);
    const { acts, dialogs } = useFileActions({ store, sessionKey, tree, mount: loc.mount });
    const menuFor: RowMenuFor = (e, stored, detail, key) => {
        const action = loc.mount ? null : fileAction(e, stored, detail);   // a hiding rule names a path under /files/
        const offer = offerAt(tree.dirs.value, key, acts, loc.mount, mode === "tree");
        return action || offer.remove || offer.download ? <FileRowMenu store={store} sessionKey={sessionKey} entry={e} label={rowLabel(e)} action={action}
            onRename={offer.rename ? () => acts.startRename(key) : undefined} onMove={offer.move ? () => acts.move([key]) : undefined} onDelete={offer.remove ? () => acts.remove([key]) : undefined}
            onDownload={offer.download ? () => acts.download(key, mode === "tree") : undefined} /> : null;
    };
    /** Go to a folder: open the way to it, make it the view's folder, and in the tree scroll it into view. */
    const go = async (path: string, live?: () => boolean, typed = false): Promise<string | null> => {
        const r = await tree.reveal(path, live, typed);
        if (tree.retired || (live && !live())) return null;   // a later "go to" is being answered, or the root was renewed: this moves nothing
        if (!r.ok) return r.message;
        const p = r.path;
        setCwd(p);
        if (filesMode.value === "tree") {
            (globalThis.requestAnimationFrame ?? setTimeout)(() => {
                const el = [...document.querySelectorAll<HTMLElement>(".fp [data-path]")].find((x) => x.dataset.path === p);
                el?.scrollIntoView?.({ block: "nearest" });
            });
        }
        return null;
    };
    /** Back or Forward: move the history; in the tree also open the way to the folder and scroll it into view. */
    const step = (to: string | undefined, move: typeof goBack) => {
        if (to === undefined) return;
        setGone(null);
        setHist(move);
        if (filesMode.value !== "tree") return;
        void tree.reveal(to).then((r) => {
            if (r.ok) (globalThis.requestAnimationFrame ?? setTimeout)(() => [...document.querySelectorAll<HTMLElement>(".fp [data-path]")].find((x) => x.dataset.path === to)?.scrollIntoView?.({ block: "nearest" }));
        });
    };
    // An edits row asked for a file (file-goto.ts): one `go` to its folder, then mark the one entry that shows that name.
    const hash = parseSessionKey(sessionKey)?.hash ?? sessionKey;
    useEffect(() => {
        let asked = 0;   // the newest request; an answer to an older one, or one after the panel left, is dropped
        const answer = async (path: string): Promise<void> => {
            const mine = ++asked, live = () => mine === asked;
            setTarget(undefined);
            setNote(null);
            setGone(null);
            const parent = parentOf(path), name = path.slice(parent.length + (parent ? 1 : 0));
            // a folder on the way that failed to list is asked for again, so a second click is a second try
            tree.relist([...tree.dirs.value].filter(([p, d]) => d.error && (p === "" || p === parent || parent.startsWith(`${p}/`))).map(([p]) => p));
            const { at, msg } = await goToNearest(go, parent, live);
            if (!live()) return;
            if (msg) { setNote(msg); return; }
            if (at !== parent) { setNote(GO_TO_SENTENCE.missing(name)); return; }
            const d = await tree.find(parent, name, live);   // the file may be past the folder's first page
            if (!live()) return;
            const same = (d?.entries ?? []).filter((e) => e.name === name);
            if (same.length === 1) {
                setTarget(path);
                setRequest((n) => n + 1);
                if (previewOn() && canPreview(same[0]!, false)) openFilePreview(sessionKey, path, rowLabel(same[0]!));
            }
            else setNote(same.length ? GO_TO_SENTENCE.shared(name) : d?.error ?? GO_TO_SENTENCE.missing(name));
        };
        const off = fileGoTo.subscribe((asking) => {   // runs now (a request made before this panel mounted) and on each request
            // a "go to" is about the session's files: in a folder on disk, show those first and leave the request to them
            if (tree.mount !== undefined) { if (asking?.hash === hash) chooseMount(undefined); return; }
            const req = takeFileGoTo(hash);
            if (req) void answer(req.path);
        });
        return () => { asked++; off(); };
    }, [hash, tree]);
    const nav: FilesNav = {
        canBack: hist.back.length > 0, canForward: hist.forward.length > 0,
        onBack: () => step(hist.back[hist.back.length - 1], goBack), onForward: () => step(hist.forward[0], goForward),
    };
    const complete = async (parent: string): Promise<readonly FileListEntry[] | null> => {
        const r = await probe.reveal(parent, undefined, true);
        return r.ok ? probe.dirs.value.get(r.path)?.entries ?? null : null;
    };
    // The file overlay opens from a file row only for a runtime that lists `filePreview`.
    const idOf = parseSessionKey(sessionKey);
    const previewOn = (): boolean => !!idOf && store.runtime(idOf.runtime)?.capabilities.filePreview === true;
    const onPreview = previewOn() ? (p: string, e: FileListEntry) => openFilePreview(sessionKey, p, rowLabel(e), loc.mount) : undefined;
    // While the overlay is open, each settled listing of its folder is what it may still show: a file the listing dropped, or hides, ends its text.
    useEffect(() => tree.dirs.subscribe(() => {
        const cur = filePreviewOpen.value;
        if (!cur || cur.key !== sessionKey || cur.mount !== tree.mount) return;
        const l = tree.listingOf(cur.path);
        if (l) noteListing(sessionKey, cur.path, l.entry, tree.mount);
    }), [tree, sessionKey]);
    // What the overlay can step to: again on each settled listing, each file it opens, and a change of view or sort.
    const [listSort, setListSort] = useState<ListSort | undefined>(undefined);   // state: ui (the list view's order, as it last reported it)
    useEffect(() => {
        const supply = () => {
            const cur = filePreviewOpen.value;
            if (!cur || cur.key !== sessionKey || cur.mount !== tree.mount || !previewOn()) return;
            const steps = tree.stepsFor(cur.path, { cwd: mode === "tree" ? undefined : cwd, sort: mode === "list" ? listSort : undefined });
            if (steps !== undefined) previewSteps.value = { key: sessionKey, ...(tree.mount ? { mount: tree.mount } : {}), items: steps?.items ?? [], more: steps?.more };
        };
        const offs = [tree.dirs.subscribe(supply), filePreviewOpen.subscribe(supply)];
        return () => offs.forEach((off) => off());
    }, [tree, sessionKey, mode, cwd, listSort]);
    // A list never outlives the listing it came from: the panel closing or moving to another session drops it.
    useEffect(() => () => { previewSteps.value = null; }, [tree]);
    const onToggle = (p: string, stored: string | null) => {
        tree.toggle(p, stored);
        // An expand or collapse in the tree moves the path bar's folder but is not a navigation: Back skips it.
        setHist((h) => replaceAt(h, tree.dirs.value.has(p) ? p : parentOf(p)));
    };
    return <>
        <FilesPanelView scope={loc.mount ? `${sessionKey}\u0000${loc.mount}\u0000${renewal}` : sessionKey} dirs={Object.fromEntries(tree.dirs.value)} mode={mode} mount={loc.mount} roots={roots} onMount={chooseMount} onMode={setFilesMode} nav={nav} cwd={cwd} onGo={(p, typed) => go(p, undefined, typed)} complete={complete} onPathEnd={() => probe.clear()}
            onOpen={(p, stored) => { tree.open(p, stored); setCwd(p); }} onUp={() => setCwd(parentOf(cwd))}
            onToggle={onToggle} onMore={(p) => tree.more(p)} menuFor={menuFor} thumbs={tree.thumbs} target={target} request={request} onAct={() => setTarget(undefined)} note={gone !== null ? <><Name text={gone} /> is not available now</> : note} onPreview={onPreview} acts={acts} onSort={setListSort} />
        <FileShowConfirm />
        {dialogs}
    </>;
}
