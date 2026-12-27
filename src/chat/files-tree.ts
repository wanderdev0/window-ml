// files-tree.ts — the open folders of one session's `/files/` (or one folder on disk), and the `files.list` requests that fill them.

import { batch, signal } from "@preact/signals";
import { MOUNT_SENTENCE } from "../session/files-mount-say";
import { type FileListEntry, type SessionKey, parseSessionKey } from "../session/session-host";
import type { ChatStore } from "./chat-store";
import type { PreviewStep } from "./file-preview";
import { parsePath, noSuchFolder } from "./files-path";
import { join, rowOf, canPreview, rowLabel, storedOf } from "./files-rows";
import { ThumbLoader, listedFiles } from "./files-thumbs";
import { type ListSort, sortItems } from "./files-views";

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

    /** Hold a folder another tree, or a press, has already listed, asking the runtime nothing; a later `relist` reads it again. */
    adopt(path: string, state: DirState): void {
        if (this.dead || state.loading || state.error) return;
        this.set(path, state);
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
        // One change: a listener must not find one folder loading while another still shows what was listed before.
        batch(() => { for (const path of this.dirs.value.keys()) {
            if (dirs && !dirs.includes(path)) continue;
            const d = this.dirs.value.get(path)!;
            const pages = Math.max(1, Math.ceil(d.entries.length / Math.max(1, this.pageSize.get(path) ?? d.entries.length)));
            this.set(path, { ...d, loading: true });
            void this.read(path, pages);
        } });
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
